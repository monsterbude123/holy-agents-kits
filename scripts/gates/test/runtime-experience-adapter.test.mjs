import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runRuntimeExperienceCheck, runtimeExperienceOptions } from "../harness-check.mjs";
import {
  CHECK_SCRIPT,
  SKILL_NAME,
  checkerResult,
  doctorRuntimeExperience,
  readKitsIdentity,
  runRuntimeExperience,
  validateEvidence,
  validateSkillLayout,
} from "../runtime-experience-adapter.mjs";

const TEST_REF = "f".repeat(40);
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ADAPTER_PATH = fileURLToPath(new URL("../runtime-experience-adapter.mjs", import.meta.url));

function createKitRoot() {
  const root = mkdtempSync(join(tmpdir(), "kits-runtime-experience-"));
  const skillDir = join(root, "skills", SKILL_NAME);
  mkdirSync(join(skillDir, "references"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "0.30.7" }), "utf8");
  writeFileSync(join(skillDir, "SKILL.md"), "---\nname: runtime-experience\n---\n", "utf8");
  writeFileSync(join(skillDir, "references", "provenance.md"), "adopted\n", "utf8");
  writeFileSync(join(skillDir, "LICENSE"), "MIT License\n", "utf8");
  return root;
}

function cleanGit(ref = TEST_REF, status = "") {
  return (_command, args) => {
    if (args.includes("rev-parse")) return { status: 0, stdout: `${ref}\n`, stderr: "" };
    if (args.includes("--porcelain")) return { status: 0, stdout: status, stderr: "" };
    return { status: 2, stdout: "", stderr: "" };
  };
}

function snapshotTree(root) {
  const records = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      const relative = full.slice(root.length).replace(/^[\\/]/, "");
      const stat = lstatSync(full);
      const record = { path: relative, modified: stat.mtimeMs };
      if (entry.isDirectory()) visit(full);
      else record.content = readFileSync(full, "base64");
      records.push(record);
    }
  };
  visit(root);
  return records;
}

test("Kits identity accepts the current commit without pinning an external ref", () => {
  const root = createKitRoot();
  try {
    const result = readKitsIdentity(root, { git: cleanGit() });
    assert.equal(result.ok, true);
    assert.deepEqual(result.identity, { source_kind: "kits", version: "0.30.7", ref: TEST_REF });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Kits identity rejects a modified Runtime Experience skill", () => {
  const root = createKitRoot();
  try {
    const result = readKitsIdentity(root, { git: cleanGit(TEST_REF, " M skills/runtime-experience/SKILL.md\n") });
    assert.equal(result.ok, false);
    assert.equal(result.code, "provenance.dirty");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local skill validation runs from the Kits root and reports Kits ownership", () => {
  const root = createKitRoot();
  try {
    let invocation;
    const result = runRuntimeExperience({
      root,
      git: cleanGit(),
      spawn: (command, args, options) => {
        invocation = { command, args, options };
        return { status: 0, stdout: "validated\n", stderr: "" };
      },
    });
    assert.equal(invocation.command, process.execPath);
    assert.deepEqual(invocation.args, [join(root, CHECK_SCRIPT), SKILL_NAME]);
    assert.equal(invocation.options.cwd, root);
    assert.equal(result.outcome, "passed");
    assert.equal(result.owner, "kits");
    assert.equal(result.validator, `${CHECK_SCRIPT} ${SKILL_NAME}`);
    assert.equal(result.ref, TEST_REF);
    assert.equal(result.stdout, "validated\n");
    assert.equal(JSON.stringify(result).includes(root), false);
    assert.equal(validateEvidence(result).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local validator preserves failure and unavailable execution states", () => {
  const root = createKitRoot();
  try {
    const cases = [
      { runner: { status: 1, stdout: "", stderr: "failed" }, outcome: "failure", state: "ran", code: 1 },
      { runner: { status: null, error: { code: "ETIMEDOUT" }, stderr: "timeout" }, outcome: "unavailable", state: "killed", code: 2 },
      { runner: { status: null, error: { code: "ENOENT" }, stderr: "missing" }, outcome: "unavailable", state: "spawn_error", code: 2 },
    ];
    for (const item of cases) {
      const result = runRuntimeExperience({ root, git: cleanGit(), spawn: () => item.runner });
      assert.equal(result.outcome, item.outcome);
      assert.equal(result.run_state, item.state);
      assert.equal(result.exit_code, item.code);
      assert.equal(validateEvidence(result).ok, true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("incomplete local skill layout is unavailable", () => {
  const root = createKitRoot();
  try {
    rmSync(join(root, "skills", SKILL_NAME, "LICENSE"));
    const layout = validateSkillLayout(root);
    assert.equal(layout.ok, false);
    assert.equal(layout.code, "component.missingFiles");
    const result = runRuntimeExperience({ root, git: cleanGit(), spawn: () => assert.fail("validator must not run") });
    assert.equal(result.outcome, "unavailable");
    assert.equal(result.code, "component.missingFiles");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("disabled check does not invoke the validator", () => {
  const root = createKitRoot();
  try {
    const result = runRuntimeExperience({
      root,
      git: cleanGit(),
      disabled: true,
      spawn: () => assert.fail("disabled check must not spawn"),
    });
    assert.equal(result.outcome, "disabled");
    assert.equal(result.run_state, "skipped");
    assert.equal(result.exit_code, 0);
    assert.deepEqual(result.writes, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evidence rejects missing required fields", () => {
  const result = checkerResult({ run: () => ({ outcome: "passed", owner: "kits", run_state: "ran", exit_code: 0 }) });
  assert.equal(result.outcome, "failure");
  assert.equal(result.code, "evidence.missing");
  assert.deepEqual(validateEvidence(result).missing, ["validator", "component_version", "source_kind", "version", "ref", "evidence"]);
});

test("read-only doctor checks only local skill files and does not mutate them", () => {
  const root = createKitRoot();
  try {
    const before = snapshotTree(root);
    const result = doctorRuntimeExperience(root);
    assert.equal(result.outcome, "passed");
    assert.equal(result.owner, "kits");
    assert.equal(result.exit_code, 0);
    assert.deepEqual(result.writes, []);
    assert.equal(JSON.stringify(result).includes(root), false);
    assert.deepEqual(snapshotTree(root), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("read-only doctor reports missing skill files without exposing the root", () => {
  const root = createKitRoot();
  try {
    rmSync(join(root, "skills", SKILL_NAME, "references", "provenance.md"));
    const result = doctorRuntimeExperience(root);
    assert.equal(result.outcome, "unavailable");
    assert.equal(result.exit_code, 2);
    assert.deepEqual(result.missing, [`skills/${SKILL_NAME}/references/provenance.md`]);
    assert.deepEqual(result.writes, []);
    assert.equal(JSON.stringify(result).includes(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Harness leaves the optional checker closed by default", () => {
  const root = createKitRoot();
  try {
    assert.equal(runRuntimeExperienceCheck({}, root), null);
    assert.deepEqual(runtimeExperienceOptions({}, root), { root, disabled: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Harness opt-in and disable switches keep Kits-local semantics", () => {
  const root = createKitRoot();
  try {
    const overrides = {
      git: cleanGit(),
      spawn: () => ({ status: 0, stdout: "validated", stderr: "" }),
    };
    const enabled = runRuntimeExperienceCheck({ RUNTIME_EXPERIENCE_CHECK: "1" }, root, overrides);
    assert.equal(enabled.outcome, "passed");
    assert.equal(enabled.owner, "kits");

    const disabled = runRuntimeExperienceCheck({ RUNTIME_EXPERIENCE_DISABLED: "1" }, root, overrides);
    assert.equal(disabled.outcome, "disabled");
    assert.equal(disabled.run_state, "skipped");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Harness doctor uses the local read-only skill check", () => {
  const root = createKitRoot();
  try {
    const result = runRuntimeExperienceCheck({ RUNTIME_EXPERIENCE_DOCTOR: "1" }, root);
    assert.equal(result.outcome, "passed");
    assert.equal(result.mode, "doctor");
    assert.deepEqual(result.writes, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor CLI emits redacted structured evidence", () => {
  const root = createKitRoot();
  try {
    const cli = spawnSync(process.execPath, [ADAPTER_PATH, "--doctor", "--root", root], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(cli.status, 0);
    const result = JSON.parse(cli.stdout);
    assert.equal(result.owner, "kits");
    assert.equal(result.mode, "doctor");
    assert.deepEqual(result.writes, []);
    assert.equal(cli.stdout.includes(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
