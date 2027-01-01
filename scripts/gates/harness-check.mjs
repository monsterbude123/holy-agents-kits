#!/usr/bin/env node
// reuse-check: node:child_process node:fs node:path
// harness-check —— 统一门禁编排器：八个固定检查器 + 可选 Runtime Experience 检查器 → 一份结构化报告（stdout）。
//
// 报告里的 file 一律是**仓根相对路径**且真实存在（能直接打开定位）；
// line 是该文件内的 1 基行号，0 表示「整文件级问题」（计数类，行数在 message 里）。
//
// 可测性（issue #113 工程项 2）：聚合语义从「没人守卫的主流程」抽出为导出纯面
// runChecker / aggregate——scripts/gates/test/gates.test.mjs 用夹具假检查器
// 断言「spawn 失败 / 超时被杀 / 启动后主动 exit 2」三态的 overall 退出码（0/0/1）。
// 主入口用 argv[1] 路径判定，测试 import 本模块不会误触发整门。
import { readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { resolveBash, probeBash } from "../run-bash.mjs";
import { checkerResult as runtimeExperienceChecker, doctorRuntimeExperience } from "./runtime-experience-adapter.mjs";

const ROOT = process.cwd();
const STANDARD_PATH = "scripts/gates/standards.json";

export function runtimeExperienceOptions(env = process.env, root = ROOT, overrides = {}) {
  return {
    root,
    disabled: env.RUNTIME_EXPERIENCE_DISABLED === "1",
    ...overrides,
  };
}

export function runRuntimeExperienceCheck(env = process.env, root = ROOT, overrides = {}) {
  const doctor = env.RUNTIME_EXPERIENCE_DOCTOR === "1";
  const enabled = Boolean(doctor || env.RUNTIME_EXPERIENCE_CHECK === "1" || env.RUNTIME_EXPERIENCE_DISABLED === "1");
  if (!enabled) return null;
  const options = runtimeExperienceOptions(env, root, overrides);
  if (doctor) return doctorRuntimeExperience(options.root);
  return runtimeExperienceChecker(options);
}

// 路径归一：反斜杠 → /，去掉 ./ 前缀
const slash = (p) => String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");

/**
 * 跑一个检查器进程。返回 { stdout, stderr, status, run_state }。
 * run_state 三态：ran（启动并退出）/ killed（超时被杀）/ spawn_error（没跑起来）。
 * opts.timeoutMs 可注入（测试用小超时；门禁默认 5 分钟硬超时，挂死不拖死整门）。
 */
export function runChecker(cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let killed = false;
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => { killed = true; child.kill(); }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, status: code === null ? 2 : code, run_state: killed ? "killed" : "ran" });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ stdout: "", stderr: `spawn 失败: ${e.message}`, status: 2, run_state: "spawn_error" });
    });
  });
}

/**
 * 聚合语义（#88 定型，本函数是它的守卫对象）：
 *   - exit 2 且 run_state ≠ ran（spawn 失败 / 超时被杀 / bash 不合格 env）= 没跑起来，环境性缺失
 *     → 计 warn 级 checker.unavailable（可见不静默），不算失败；否则零 error 仍 overall=1，
 *       npm run check 的 && 链断在第一环，check-skill-graph 与 check-vendor 永远不跑。
 *   - run_state = ran 且非 0（含 .sh 契约里「启动后主动 exit 2 = 真失败」）→ 照旧拦。
 *   - schemaFailed（validate_skill 输出解析不了）= 检查没产出可信结果 → 拦。
 * 注意：会就地给不可用检查器 push warn issue（主流程与测试共用）。
 */
export function aggregate(checkers, schemaFailed) {
  for (const c of checkers) {
    if (c.exit_code === 2 && c.run_state !== "ran") {
      c.issues.push({
        file: "scripts/gates/harness-check.mjs",
        line: 0,
        level: "warn",
        code: "checker.unavailable",
        message: c.run_state === "env"
          ? `${c.name} 未执行：${c.stderr}`
          : `${c.name} 未能执行（${c.run_state === "killed" ? "超时被杀" : "spawn 失败"}）——环境性缺失，非检查失败${c.stderr ? `；stderr: ${c.stderr}` : ""}`,
      });
    }
  }
  const ok = !schemaFailed && checkers.every((c) => c.exit_code === 0 || (c.exit_code === 2 && c.run_state !== "ran"));
  return { ok, overall_exit_code: ok ? 0 : 1 };
}

async function main() {
  const standard = JSON.parse(readFileSync(STANDARD_PATH, "utf8"));
  const maxLines = standard.components.skill_md.max_lines;

  // bash 定位见 scripts/run-bash.mjs 的说明（Windows 上 PATH 里的 bash 是 WSL 的，
  // 里面没有 node 也没有 /c 挂载，跑 .sh 必然失败）
  const BASH = resolveBash();
  // #88：解析出的 bash 还要**合格**——PATH 兜底可能拿到 WSL bash（跑 .sh 必挂、exit 2），
  // 探测 uname=MINGW/MSYS 才算 Git Bash。不合格时三个 .sh 检查器不 spawn、直接标 unavailable——
  // 这样「启动后主动 exit 2 = 真失败」的语义才能保住（走到脚本时 bash 一定是合格的）。
  const bashProbe = probeBash(BASH);

  // 六个检查器互不依赖——并发跑（曾串行 19.9s，其中 bash 全仓扫描 18.5s；
  // 并行后墙钟 = 最慢一个 ≈ 10.5s）。rename-sync 是窗口型（缺省 HEAD~1..HEAD）：
  // 提交后/CI 时点复扫最后一笔；pre-commit 时点扫的是上一笔 = ratchet 兕底
  // （不许踩着有残留的基线继续提交）；暂存期拦截由审核窗口补。
  const pyArgs = [
    "skills/skill-creator-v2/scripts/validate_skill.py",
    "--all", "--root", ".", "--json", "--max-lines", String(maxLines),
  ];
  const vibeArgs = ["skills/vibe-coding-standards/scripts/validate_vibe_docs.sh", "."];
  const deadArgs = ["skills/vibe-coding-standards/templates/check-dead-refs.sh"];
  const hygArgs = ["skills/human-docs/scripts/check-doc-hygiene.sh", "."];
  const renArgs = ["scripts/gates/rename-sync.mjs"];
  const excArgs = ["scripts/gates/exceptions-fresh.mjs"];
  // #195：python stdout 编码兜底守卫（cp1252 控制台崩溃那类）
  // #194：导入期写 os.environ 守卫（同进程环境污染那类）
  const pyEncArgs = ["scripts/gates/python-stdout-encoding.mjs"];
  const impEnvArgs = ["scripts/gates/import-env-guard.mjs"];
  const applied = {
    validate_skill_argv: ["python", ...pyArgs],
    vibe_argv: [BASH, ...vibeArgs],
    dead_refs_argv: [BASH, ...deadArgs],
    doc_hygiene_argv: [BASH, ...hygArgs],
    rename_sync_argv: ["node", ...renArgs],
    exceptions_fresh_argv: ["node", ...excArgs],
    python_stdout_encoding_argv: ["node", ...pyEncArgs],
    import_env_guard_argv: ["node", ...impEnvArgs],
  };

  // The Kits-owned optional capability check is opt-in. Set
  // RUNTIME_EXPERIENCE_CHECK=1 to run its local Skill validator.
  const runtimeResult = runRuntimeExperienceCheck();
  const runtimeEnabled = runtimeResult !== null;
  if (runtimeEnabled) {
    applied.runtime_experience_argv = [
      "node",
      "scripts/gates/runtime-experience-adapter.mjs",
      ...(process.env.RUNTIME_EXPERIENCE_DOCTOR === "1" ? ["--doctor"] : []),
    ];
  }

  // 三个 .sh 检查器共用同一把 bash 合格性闸：不合格不 spawn，合成 unavailable 结果。
  const runShell = (args) =>
    bashProbe.ok ? runChecker(BASH, args) : Promise.resolve({ stdout: "", stderr: bashProbe.reason, status: 2, run_state: "env" });
  const [r1, r2, r3, r4, r5, r6, r7, r8] = await Promise.all([
    runChecker("python", pyArgs),
    runShell(vibeArgs),
    runShell(deadArgs),
    runShell(hygArgs),
    runChecker("node", renArgs),
    runChecker("node", excArgs),
    runChecker("node", pyEncArgs),
    runChecker("node", impEnvArgs),
  ]);
  let reports = [];
  let schemaFailed = false;
  try {
    const j = JSON.parse(r1.stdout);
    reports = Array.isArray(j.reports) ? j.reports : [];
    schemaFailed = Boolean(j.failed);
  } catch {
    reports = [];
    schemaFailed = true;
  }

  // python 侧的 file 是「相对 skill 目录」的路径 ⇒ 拼上 skill 目录才是仓根相对路径
  const pyIssues = [];
  const passed = [];
  for (const rep of reports) {
    const skillDir = slash(rep.skill);
    const issues = Array.isArray(rep.issues) ? rep.issues : [];
    if (rep.error) {
      pyIssues.push({
        file: skillDir ? `${skillDir}/SKILL.md` : "SKILL.md",
        line: 0,
        level: "error",
        code: "skill.parse",
        message: rep.error,
      });
      continue;
    }
    for (const i of issues) {
      const rel = slash(i.file);
      let file = rel;
      if (rel && !/^\//.test(rel) && !/^[A-Za-z]:\//.test(rel) && skillDir) {
        file = `${skillDir}/${rel}`;
      }
      pyIssues.push({
        file,
        line: typeof i.line === "number" ? i.line : 0,
        level: i.level,
        code: i.code,
        message: i.message,
      });
    }
    if (issues.filter((i) => i.level === "error").length === 0) passed.push(skillDir);
  }

  // 两个 shell 检查器的输出已是「文件:行 → 目标」形态：按行解析出 file/line
  function parseShellIssues(text) {
    const out = [];
    for (const line of text.split("\n")) {
      const m = line.match(/^(?:WARN|FAIL|死引用)\s+(\S+?):(\d+)\s*(.*)$/);
      if (!m) continue;
      out.push({ file: slash(m[1]), line: Number(m[2]), message: line.trim() });
    }
    return out;
  }

  // rename-sync 违规行（stderr）：`  <file>:<line>  [kind] <needle>  <行文本>`
  function parseRenameIssues(text) {
    const out = [];
    for (const line of text.split("\n")) {
      const m = line.match(/^\s{2}(\S+?):(\d+)\s+\[([a-z]+)\]\s+(\S+)\s*(.*)$/);
      if (!m) continue;
      out.push({ file: slash(m[1]), line: Number(m[2]), message: `旧名「${m[4]}」残留（${m[3]}）：${m[5] || line.trim()}` });
    }
    return out;
  }

  // exceptions-fresh 违规行（stderr）：`  <file>:<line>  [exc.<code>] <说明>`
  function parseExcIssues(text) {
    const out = [];
    for (const line of text.split("\n")) {
      const m = line.match(/^\s{2}(\S+?):(\d+)\s+\[(exc\.[a-z-]+)\]\s+(.*)$/);
      if (!m) continue;
      out.push({ file: slash(m[1]), line: Number(m[2]), message: `${m[3]}：${m[4]}` });
    }
    return out;
  }

  // 通用方括号码形态（`  <file>:<line>  [code] <说明>`）：python-stdout-encoding / import-env-guard
  function parseGateIssues(text) {
    const out = [];
    for (const line of text.split("\n")) {
      const m = line.match(/^\s{2}(\S+?):(\d+)\s+\[([a-z][a-z0-9.\-]*)\]\s+(.*)$/);
      if (!m) continue;
      out.push({ file: slash(m[1]), line: Number(m[2]), message: `${m[3]}：${m[4]}` });
    }
    return out;
  }

  const checkers = [
    { name: "validate_skill", exit_code: r1.status, run_state: r1.run_state, issues: pyIssues, stderr: (r1.stderr || "").slice(0, 200) },
    { name: "validate_vibe_docs", exit_code: r2.status, run_state: r2.run_state, issues: parseShellIssues(r2.stdout), stderr: (r2.stderr || "").slice(0, 200) },
    { name: "check_dead_refs", exit_code: r3.status, run_state: r3.run_state, issues: parseShellIssues(r3.stdout), stderr: (r3.stderr || "").slice(0, 200) },
    { name: "check_doc_hygiene", exit_code: r4.status, run_state: r4.run_state, issues: parseShellIssues(r4.stdout), stderr: (r4.stderr || "").slice(0, 200) },
    { name: "rename_sync", exit_code: r5.status, run_state: r5.run_state, issues: parseRenameIssues((r5.stderr || "") + (r5.stdout || "")), stderr: (r5.stderr || "").slice(0, 200) },
    { name: "exceptions_fresh", exit_code: r6.status, run_state: r6.run_state, issues: parseExcIssues((r6.stderr || "") + (r6.stdout || "")), stderr: (r6.stderr || "").slice(0, 200) },
    { name: "python_stdout_encoding", exit_code: r7.status, run_state: r7.run_state, issues: parseGateIssues((r7.stderr || "") + (r7.stdout || "")), stderr: (r7.stderr || "").slice(0, 200) },
    { name: "import_env_guard", exit_code: r8.status, run_state: r8.run_state, issues: parseGateIssues((r8.stderr || "") + (r8.stdout || "")), stderr: (r8.stderr || "").slice(0, 200) },
  ];
  if (runtimeResult) {
    checkers.push({
      name: "runtime_experience",
      exit_code: runtimeResult.exit_code,
      run_state: runtimeResult.run_state,
      issues: runtimeResult.outcome === "failure"
        ? [{ file: "scripts/gates/runtime-experience-adapter.mjs", line: 0, level: "error", code: runtimeResult.code || "runtime.failure", message: runtimeResult.message || runtimeResult.evidence?.detail || "Kits Runtime Experience 检查失败" }]
        : [],
      stderr: runtimeResult.stderr || "",
      evidence: runtimeResult,
    });
  }
  const { ok, overall_exit_code } = aggregate(checkers, schemaFailed);

  const report = {
    standard,
    standard_version: standard.version,
    standard_source: STANDARD_PATH,
    applied,
    checkers,
    passed,
    ok,
    overall_exit_code,
  };
  console.log(JSON.stringify(report, null, 2));

  // --json = 报告模式，恒 0 退出，供机读断言消费；默认 = 门禁模式，按结果退出。
  process.exit(process.argv.includes("--json") ? 0 : report.overall_exit_code);
}

// 主入口判定：只在「被直接执行」时跑整门；测试 import 本模块拿 runChecker/aggregate，
// 绝不误触发。用 argv[1] 归一路径后缀判定（不比 import.meta.url——大小写/符号链接免疫）。
const invoked = process.argv[1]
  ? resolve(process.argv[1]).replace(/\\/g, "/").toLowerCase()
  : "";
if (invoked.endsWith("/scripts/gates/harness-check.mjs")) {
  await main();
}
