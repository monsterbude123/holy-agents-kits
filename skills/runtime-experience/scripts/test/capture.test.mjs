import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureEvent, readEvents } from "../capture.mjs";
import { computeProjectIdentity } from "../identity.mjs";
import { readProjectData, writeProjectData } from "../identity-store.mjs";

function projectFixture(t, name = "project") {
  const base = fs.mkdtempSync(join(os.tmpdir(), "rx-capture-"));
  const projectRoot = join(base, name);
  fs.mkdirSync(projectRoot);
  fs.mkdirSync(join(projectRoot, ".runtime-experience"));
  const identity = computeProjectIdentity({ projectRoot, gitRemote: null });
  fs.writeFileSync(
    join(projectRoot, ".runtime-experience", "project-instance.json"),
    `${JSON.stringify({ formatVersion: 1, identity }, null, 2)}\n`,
  );
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return { projectRoot, gitRemote: null, expectedProjectId: identity.projectId };
}

function capture(project, overrides = {}) {
  return captureEvent({
    ...project,
    enabled: true,
    source: "tool",
    kind: "tool_failure",
    severity: "error",
    payload: { command: "check", message: "failed" },
    entry_id: null,
    provenance: { collected_by: "cli", transport: "text" },
    ...overrides,
  });
}

function snapshot(root) {
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map((entry) => {
    const path = join(root, entry.name);
    return [entry.name, entry.isDirectory() ? snapshot(path) : fs.readFileSync(path)];
  });
}

test("same fingerprint merges occurrence data and preserves the first Event and provenance", (t) => {
  const project = projectFixture(t);
  const first = capture(project, {
    ts: "2027-01-01T00:00:00.000Z",
    provenance: { collected_by: "cli", transport: "text", tool: "shell", session_id: "first" },
  });
  const duplicate = capture(project, {
    ts: "2027-01-01T00:01:00.000Z",
    source: " tool ",
    kind: " tool_failure ",
    severity: " error ",
    payload: { message: "failed", command: "check" },
    provenance: { collected_by: "hook:PostToolUse", transport: "payload", tool: "other", session_id: "second" },
  });

  assert.equal(first.status, "captured");
  assert.equal(duplicate.status, "merged");
  assert.equal(duplicate.count, 2);
  assert.equal(duplicate.last_ts, "2027-01-01T00:01:00.000Z");
  assert.deepEqual(duplicate.event, first.event);
  assert.deepEqual(Object.keys(first.event), [
    "id", "ts", "source", "kind", "severity", "payload", "fingerprint", "entry_id", "provenance",
  ]);
  assert.deepEqual(first.event.provenance, {
    collected_by: "cli",
    transport: "text",
    hook_event: null,
    tool: "shell",
    session_id: "first",
    turn_id: null,
    trace_id: null,
  });

  const store = readEvents(project);
  assert.equal(store.events.length, 1);
  assert.deepEqual(store.occurrences[first.event.fingerprint], {
    count: 2,
    last_ts: "2027-01-01T00:01:00.000Z",
  });
});

test("distinct fingerprints append without removing historical Events", (t) => {
  const project = projectFixture(t);
  const first = capture(project);
  const second = capture(project, { payload: { command: "test", message: "failed" } });
  const duplicate = capture(project, { ts: "2027-01-01T00:01:00.000Z" });
  const store = readEvents(project);

  assert.equal(first.status, "captured");
  assert.equal(second.status, "captured");
  assert.equal(duplicate.status, "merged");
  assert.deepEqual(store.events.map((event) => event.id), [first.event.id, second.event.id]);
  assert.equal(store.occurrences[first.event.fingerprint].count, 2);
  assert.equal(store.occurrences[second.event.fingerprint].count, 1);
});

test("null provenance remains valid across Event capture and store reads", (t) => {
  const project = projectFixture(t);
  const first = capture(project, { provenance: null });
  const second = capture(project, { payload: { command: "test", message: "failed" } });

  assert.equal(first.status, "captured");
  assert.equal(first.event.provenance, null);
  assert.equal(second.status, "captured");
  assert.deepEqual(readEvents(project).events, [first.event, second.event]);
});

test("identity mismatch and missing identity reject reads and prevent writes", (t) => {
  const project = projectFixture(t);
  assert.throws(() => readEvents({ ...project, gitRemote: "https://example.invalid/other" }), /does not match/);

  const missing = projectFixture(t, "missing-identity");
  fs.rmSync(join(missing.projectRoot, ".runtime-experience", "project-instance.json"));
  assert.throws(() => readEvents(missing), /project identity is missing or unsafe/);
  assert.throws(() => writeProjectData({
    ...missing,
    relativePath: "events/store.json",
    content: "{}\n",
  }), /project identity is missing or unsafe/);
});

test("missing and nonexistent project roots reject reads and prevent capture writes", (t) => {
  assert.throws(() => readEvents(), /project root must be an absolute path/);

  const missingRootCapture = capture({});
  assert.equal(missingRootCapture.status, "error");
  assert.equal(missingRootCapture.event, null);
  assert.equal(missingRootCapture.diagnostic_id, null);

  const nonexistent = projectFixture(t, "nonexistent-root");
  fs.rmSync(nonexistent.projectRoot, { recursive: true });
  assert.throws(() => readEvents(nonexistent), { code: "ENOENT" });

  const nonexistentRootCapture = capture(nonexistent);
  assert.equal(nonexistentRootCapture.status, "error");
  assert.equal(nonexistentRootCapture.event, null);
  assert.equal(nonexistentRootCapture.diagnostic_id, null);
  assert.equal(fs.existsSync(nonexistent.projectRoot), false);
});

test("project-local stores remain isolated", (t) => {
  const source = projectFixture(t, "source");
  const other = projectFixture(t, "other");
  capture(source);

  assert.equal(readEvents(source).events.length, 1);
  assert.deepEqual(readEvents(other), { formatVersion: 1, events: [], occurrences: {} });
});

test("disabled capture performs no writes while prior Events remain readable", (t) => {
  const project = projectFixture(t);
  const before = snapshot(join(project.projectRoot, ".runtime-experience"));
  const disabledWithoutData = captureEvent({ ...project, enabled: false });
  assert.equal(disabledWithoutData.status, "disabled");
  assert.deepEqual(snapshot(join(project.projectRoot, ".runtime-experience")), before);

  const first = capture(project);
  const beforeDisabledCall = snapshot(join(project.projectRoot, ".runtime-experience"));
  const disabledWithData = captureEvent({ ...project, enabled: false });
  assert.equal(disabledWithData.status, "disabled");
  assert.deepEqual(snapshot(join(project.projectRoot, ".runtime-experience")), beforeDisabledCall);
  assert.deepEqual(readEvents(project).events, [first.event]);
});

test("internal capture failure writes an independent diagnostic and leaves the Event store untouched", (t) => {
  const project = projectFixture(t);
  writeProjectData({ ...project, relativePath: "events/store.json", content: "{bad json\n" });
  const before = readProjectData({ ...project, relativePath: "events/store.json" });

  const result = capture(project);
  assert.equal(result.status, "error");
  assert.equal(result.blocking, false);
  assert.equal(result.event, null);
  assert.equal(result.error.code, "capture.internal_error");
  assert.equal(readProjectData({ ...project, relativePath: "events/store.json" }), before);
  const diagnostic = JSON.parse(readProjectData({
    ...project,
    relativePath: `capture-diagnostics/${result.diagnostic_id}.json`,
  }));
  assert.equal(diagnostic.code, "capture.internal_error");
  assert.equal(diagnostic.message, "Event capture failed; no Event was written.");
});

test("Event and diagnostics data can stay git-clean under a project-local ignore rule", (t) => {
  const project = projectFixture(t);
  fs.writeFileSync(join(project.projectRoot, ".gitignore"), ".runtime-experience/data/\n");
  execFileSync("git", ["init", "--quiet"], { cwd: project.projectRoot, stdio: "pipe" });
  execFileSync("git", ["add", ".gitignore", ".runtime-experience/project-instance.json"], {
    cwd: project.projectRoot,
    stdio: "pipe",
  });
  execFileSync("git", [
    "-c", "user.name=RX Fixture",
    "-c", "user.email=rx-fixture@example.invalid",
    "commit", "--quiet", "-m", "sanitized project fixture",
  ], { cwd: project.projectRoot, stdio: "pipe" });
  const before = execFileSync("git", ["status", "--porcelain"], { cwd: project.projectRoot, encoding: "utf8" });

  capture(project);
  const after = execFileSync("git", ["status", "--porcelain"], { cwd: project.projectRoot, encoding: "utf8" });
  assert.equal(before, "");
  assert.equal(after, "");
  assert.equal(execFileSync("git", ["check-ignore", "--quiet", ".runtime-experience/data/events/store.json"], {
    cwd: project.projectRoot,
    stdio: "pipe",
  }).toString(), "");
});
