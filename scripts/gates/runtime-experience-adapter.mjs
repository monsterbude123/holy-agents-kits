#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const SKILL_NAME = "runtime-experience";
export const SKILL_REL = `skills/${SKILL_NAME}`;
export const CHECK_SCRIPT = "scripts/check-skill.mjs";
export const VALIDATOR = `${CHECK_SCRIPT} ${SKILL_NAME}`;

const REQUIRED_FILES = [
  `${SKILL_REL}/SKILL.md`,
  `${SKILL_REL}/references/provenance.md`,
  `${SKILL_REL}/LICENSE`,
];

function resolveRoot(root) {
  return path.resolve(root || process.cwd());
}

function readKitVersion(root) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version ? pkg.version : null;
  } catch {
    return null;
  }
}

function runGit(git, root, args) {
  try {
    return git("git", ["-C", root, ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch {
    return { status: 2, stdout: "", stderr: "" };
  }
}

export function readKitsIdentity(root, { git = spawnSync } = {}) {
  const dir = resolveRoot(root);
  const identity = {
    source_kind: "kits",
    version: readKitVersion(dir) || "unknown",
    ref: null,
  };
  if (identity.version === "unknown") {
    return { ok: false, code: "provenance.versionMissing", message: "无法读取 Kits package.json 版本", identity };
  }

  const rev = runGit(git, dir, ["rev-parse", "HEAD"]);
  const ref = String(rev?.stdout || "").trim().toLowerCase();
  if (rev?.error || rev?.status !== 0 || !/^[0-9a-f]{40}$/.test(ref)) {
    return { ok: false, code: "provenance.missing", message: "无法读取 Kits 仓库 commit", identity };
  }
  identity.ref = ref;

  const status = runGit(git, dir, ["status", "--porcelain", "--", SKILL_REL]);
  if (status?.error || status?.status !== 0) {
    return { ok: false, code: "provenance.unreadable", message: "无法读取 Runtime Experience 技能状态", identity };
  }
  if (String(status.stdout || "").trim() !== "") {
    return { ok: false, code: "provenance.dirty", message: "Runtime Experience 技能有未提交变更", identity };
  }
  return { ok: true, identity };
}

export function validateSkillLayout(root) {
  const dir = resolveRoot(root);
  const missing = REQUIRED_FILES.filter((relative) => {
    try {
      return !statSync(path.join(dir, relative)).isFile();
    } catch {
      return true;
    }
  });
  return missing.length === 0
    ? { ok: true }
    : { ok: false, code: "component.missingFiles", message: "Runtime Experience 技能文件不完整", missing };
}

function evidenceBase({ version = "unknown", ref = null, runState, exitCode, detail }) {
  return {
    owner: "kits",
    validator: VALIDATOR,
    component_version: version,
    source_kind: "kits",
    version,
    ref,
    run_state: runState,
    exit_code: exitCode,
    evidence: {
      marker: REQUIRED_FILES[0],
      working_directory: "<kits>",
      source_kind: "kits",
      version,
      ref,
      detail: detail || "",
    },
  };
}

function unavailable(message, identity = {}, extra = {}) {
  return {
    outcome: "unavailable",
    ...evidenceBase({ ...identity, runState: "unavailable", exitCode: 2, detail: message }),
    ...extra,
  };
}

export function doctorRuntimeExperience(root = process.cwd()) {
  const layout = validateSkillLayout(root);
  const ok = layout.ok;
  return {
    outcome: ok ? "passed" : "unavailable",
    owner: "kits",
    validator: "runtime-experience-adapter.mjs#doctor",
    mode: "doctor",
    run_state: ok ? "ran" : "unavailable",
    exit_code: ok ? 0 : 2,
    code: ok ? "component.files.valid" : layout.code,
    message: ok ? "只读 Runtime Experience 技能检查通过" : layout.message,
    evidence: { marker: REQUIRED_FILES[0], required_files: REQUIRED_FILES, working_directory: "<kits>" },
    writes: [],
    ...(layout.missing ? { missing: layout.missing } : {}),
  };
}

export function runRuntimeExperience(opts = {}) {
  const root = resolveRoot(opts.root);
  const identityResult = readKitsIdentity(root, { git: opts.git });
  if (!identityResult.ok) return unavailable(identityResult.message, identityResult.identity, { code: identityResult.code });

  const layout = validateSkillLayout(root);
  if (!layout.ok) return unavailable(layout.message, identityResult.identity, { code: layout.code, missing: layout.missing });

  if (opts.disabled) {
    return {
      outcome: "disabled",
      ...evidenceBase({ ...identityResult.identity, runState: "skipped", exitCode: 0, detail: "disabled: local skill validator was not called" }),
      writes: [],
    };
  }

  const spawn = opts.spawn || spawnSync;
  const runner = spawn(process.execPath, [path.join(root, CHECK_SCRIPT), SKILL_NAME], {
    cwd: root,
    encoding: "utf8",
    timeout: opts.timeoutMs,
    stdio: "pipe",
  });
  const stdout = String(runner.stdout || "");
  const stderr = String(runner.stderr || "");
  const runState = runner.error
    ? (runner.error.code === "ETIMEDOUT" ? "killed" : "spawn_error")
    : "ran";
  const exitCode = typeof runner.status === "number" ? runner.status : 2;
  const outcome = runState !== "ran" ? "unavailable" : (exitCode === 0 ? "passed" : "failure");
  return {
    outcome,
    ...evidenceBase({
      ...identityResult.identity,
      runState,
      exitCode,
      detail: runState === "ran" ? "Kits skill validator result" : stderr || "Kits skill validator did not run",
    }),
    stdout,
    stderr,
    writes: [],
  };
}

export function validateEvidence(result) {
  const required = result?.mode === "doctor"
    ? ["owner", "validator", "run_state", "exit_code", "evidence"]
    : ["owner", "validator", "component_version", "source_kind", "version", "ref", "run_state", "exit_code", "evidence"];
  const missing = required.filter((key) => result == null || result[key] === undefined || (key !== "ref" && result[key] === null));
  return { ok: missing.length === 0, missing };
}

export function checkerResult(opts = {}) {
  const result = typeof opts.run === "function" ? opts.run() : runRuntimeExperience(opts);
  const evidence = validateEvidence(result);
  if (!evidence.ok) {
    return { ...result, outcome: "failure", code: "evidence.missing", message: `Harness evidence 缺少：${evidence.missing.join(", ")}` };
  }
  return result;
}

if (process.argv[1] && path.basename(process.argv[1]) === path.basename(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf("--root");
  const root = rootIndex >= 0 ? args[rootIndex + 1] : process.cwd();
  const result = args.includes("--doctor")
    ? doctorRuntimeExperience(root)
    : checkerResult({ root, disabled: process.env.RUNTIME_EXPERIENCE_DISABLED === "1" });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.exit_code ?? (result.outcome === "passed" || result.outcome === "disabled" ? 0 : 2);
}
