import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  computeProjectIdentity,
  normalizeGitRemote,
  normalizeProjectRoot,
} from "../identity.mjs";
import {
  confirmIdentityMigration,
  initializeProjectInstance,
  planIdentityMigration,
  readProjectData,
  writeProjectData,
} from "../identity-store.mjs";

function fixtureRoots() {
  const base = fs.mkdtempSync(join(os.tmpdir(), "rx-identity-"));
  const source = join(base, "source-project");
  const moved = join(base, "moved-project");
  const clone = join(base, "clone-project");
  fs.mkdirSync(source);
  fs.mkdirSync(moved);
  fs.mkdirSync(clone);
  return { base, source, moved, clone };
}

function snapshotDirectory(root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(root, entry.name);
    files.push([entry.name, entry.isDirectory() ? snapshotDirectory(path) : fs.readFileSync(path)]);
  }
  return files;
}

test("project roots normalize across separators and Windows drive casing", () => {
  assert.equal(normalizeProjectRoot("C:\\Work\\Repo\\"), "windows:c:/work/repo");
  assert.equal(normalizeProjectRoot("c:/work/repo"), "windows:c:/work/repo");
  assert.equal(normalizeProjectRoot("\\\\SERVER\\Share\\Repo"), "windows://server/share/repo");
  assert.equal(normalizeProjectRoot("/work//repo/../repo/"), "posix:/work/repo");
  assert.throws(() => normalizeProjectRoot("relative/project"), /absolute path/);
});

test("Git remotes drop credentials and normalize protocol, host, suffix, query, and fragment", () => {
  const secretRemote = "https://build-user:s3cr3t@GitHub.COM/Org/Repo.git?token=hidden#private";
  const normalized = normalizeGitRemote(secretRemote);
  assert.equal(normalized, "https://github.com/Org/Repo");
  assert.equal(normalizeGitRemote("git@github.com:Org/Repo.git"), "ssh://github.com/Org/Repo");
  assert.equal(normalizeGitRemote("ssh://other:password@GITHUB.com:22/Org/Repo.git/"), "ssh://github.com/Org/Repo");
  assert.equal(normalizeGitRemote(null), null);
  assert.equal(JSON.stringify(computeProjectIdentity({ projectRoot: "/safe/root", gitRemote: secretRemote })).includes("s3cr3t"), false);
  assert.equal(JSON.stringify(computeProjectIdentity({ projectRoot: "/safe/root", gitRemote: secretRemote })).includes("hidden"), false);
});

test("same project is stable while moved roots and clones get distinct identities", () => {
  const original = computeProjectIdentity({ projectRoot: "C:\\Work\\Repo", gitRemote: "git@github.com:Org/Repo.git" });
  const sameProject = computeProjectIdentity({ projectRoot: "c:/work/repo/.", gitRemote: "ssh://git@github.com/Org/Repo" });
  const movedRoot = computeProjectIdentity({ projectRoot: "C:\\Archive\\Repo", gitRemote: "git@github.com:Org/Repo.git" });
  const clone = computeProjectIdentity({ projectRoot: "C:\\Work\\Repo-Clone", gitRemote: "git@github.com:Org/Repo.git" });
  assert.equal(original.projectId, sameProject.projectId);
  assert.notEqual(original.projectId, movedRoot.projectId);
  assert.notEqual(original.projectId, clone.projectId);
});

test("identity-checked data access rejects missing, forged, mismatched, and cross-project access", (t) => {
  const { base, source, clone } = fixtureRoots();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sourceIdentity = initializeProjectInstance({ projectRoot: source, gitRemote: "https://github.com/Org/Repo.git" });
  writeProjectData({ projectRoot: source, gitRemote: "https://github.com/Org/Repo", relativePath: "entries/legacy.json", content: "legacy payload" });
  assert.equal(readProjectData({ projectRoot: source, gitRemote: "https://github.com/Org/Repo", relativePath: "entries/legacy.json" }), "legacy payload");

  const forged = JSON.parse(fs.readFileSync(join(source, ".runtime-experience", "project-instance.json"), "utf8"));
  forged.identity.projectId = "rxp1-forged";
  fs.writeFileSync(join(source, ".runtime-experience", "project-instance.json"), `${JSON.stringify(forged)}\n`);
  assert.throws(() => writeProjectData({ projectRoot: source, gitRemote: "https://github.com/Org/Repo", relativePath: "entries/new.json", content: "x" }), /forged or inconsistent/);

  const instancePath = join(source, ".runtime-experience", "project-instance.json");
  fs.writeFileSync(instancePath, `${JSON.stringify({ ...forged, identity: sourceIdentity })}\n`);
  assert.throws(() => readProjectData({ projectRoot: source, gitRemote: "https://github.com/Other/Repo", relativePath: "entries/legacy.json" }), /does not match/);
  assert.throws(() => readProjectData({ projectRoot: source, gitRemote: "https://github.com/Org/Repo", expectedProjectId: "rxp1-another", relativePath: "entries/legacy.json" }), /requested project identity/);
  assert.throws(() => readProjectData({ projectRoot: source, gitRemote: "https://github.com/Org/Repo", relativePath: "../../clone/.runtime-experience/data/entries/legacy.json" }), /safe project-relative/);

  fs.rmSync(instancePath);
  assert.throws(() => writeProjectData({ projectRoot: source, relativePath: "entries/new.json", content: "x" }), /missing or unsafe/);
  assert.throws(() => readProjectData({ projectRoot: source, relativePath: "entries/legacy.json" }), /missing or unsafe/);

  initializeProjectInstance({ projectRoot: clone, gitRemote: "https://github.com/Org/Repo.git" });
  const cloneIdentity = computeProjectIdentity({ projectRoot: clone, gitRemote: "https://github.com/Org/Repo" });
  assert.notEqual(sourceIdentity.projectId, cloneIdentity.projectId);
  assert.throws(() => readProjectData({ projectRoot: clone, gitRemote: "https://github.com/Org/Repo", expectedProjectId: sourceIdentity.projectId, relativePath: "entries/legacy.json" }), /requested project identity/);
});

test("migration plan is read-only and unconfirmed migration makes no writes", (t) => {
  const { base, source, moved } = fixtureRoots();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  initializeProjectInstance({ projectRoot: source, gitRemote: "git@github.com:Org/Repo.git" });
  writeProjectData({ projectRoot: source, gitRemote: "git@github.com:Org/Repo.git", relativePath: "entries/old.json", content: "old data" });
  fs.cpSync(join(source, ".runtime-experience"), join(moved, ".runtime-experience"), { recursive: true });

  const beforePlan = snapshotDirectory(join(moved, ".runtime-experience"));
  const plan = planIdentityMigration({ projectRoot: moved, gitRemote: "git@github.com:Org/Repo.git" });
  assert.deepEqual(snapshotDirectory(join(moved, ".runtime-experience")), beforePlan);
  assert.throws(() => readProjectData({ projectRoot: moved, gitRemote: "git@github.com:Org/Repo.git", relativePath: "entries/old.json" }), /does not match/);
  assert.throws(() => confirmIdentityMigration(plan, { projectRoot: moved, gitRemote: "git@github.com:Org/Repo.git", confirmed: false }), /explicit confirmation/);
  assert.throws(() => confirmIdentityMigration(plan, { projectRoot: moved, gitRemote: "git@github.com:Org/Repo.git", confirmed: true, atomicRenameVerified: false }), /verified local atomic-rename filesystem/);
  assert.deepEqual(snapshotDirectory(join(moved, ".runtime-experience")), beforePlan);
  assert.equal(readProjectData({ projectRoot: source, gitRemote: "git@github.com:Org/Repo.git", relativePath: "entries/old.json" }), "old data");
});

test("confirmed migration rebinds moved project data and injected rename failure preserves old data", (t) => {
  const { base, source, moved } = fixtureRoots();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  initializeProjectInstance({ projectRoot: source, gitRemote: "https://github.com/Org/Repo.git" });
  writeProjectData({ projectRoot: source, gitRemote: "https://github.com/Org/Repo", relativePath: "entries/old.json", content: "old data" });
  fs.cpSync(join(source, ".runtime-experience"), join(moved, ".runtime-experience"), { recursive: true });

  const plan = planIdentityMigration({ projectRoot: moved, gitRemote: "https://github.com/Org/Repo" });
  const instancePath = join(moved, ".runtime-experience", "project-instance.json");
  const beforeFailure = fs.readFileSync(instancePath);
  const directoryBeforeFailure = snapshotDirectory(join(moved, ".runtime-experience"));
  const rename = fs.renameSync;
  fs.renameSync = () => { throw new Error("injected rename failure"); };
  try {
    assert.throws(
      () => confirmIdentityMigration(plan, { projectRoot: moved, gitRemote: "https://github.com/Org/Repo", confirmed: true, atomicRenameVerified: true }),
      /injected rename failure/,
    );
  } finally {
    fs.renameSync = rename;
  }
  assert.deepEqual(fs.readFileSync(instancePath), beforeFailure);
  assert.deepEqual(snapshotDirectory(join(moved, ".runtime-experience")), directoryBeforeFailure);
  assert.equal(readProjectData({ projectRoot: source, gitRemote: "https://github.com/Org/Repo", relativePath: "entries/old.json" }), "old data");
  assert.deepEqual(fs.readdirSync(join(moved, ".runtime-experience")).sort(), ["data", "project-instance.json"]);

  const migrated = confirmIdentityMigration(plan, { projectRoot: moved, gitRemote: "https://github.com/Org/Repo", confirmed: true, atomicRenameVerified: true });
  assert.equal(migrated.projectId, plan.toProjectId);
  assert.equal(readProjectData({ projectRoot: moved, gitRemote: "https://github.com/Org/Repo", expectedProjectId: migrated.projectId, relativePath: "entries/old.json" }), "old data");
});
