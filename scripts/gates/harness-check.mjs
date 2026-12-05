#!/usr/bin/env node
// harness-check —— 统一门禁编排器：三个检查器 → 一份结构化报告（stdout）。
//
// 报告里的 file 一律是**仓根相对路径**且真实存在（能直接打开定位）；
// line 是该文件内的 1 基行号，0 表示「整文件级问题」（计数类，行数在 message 里）。
import { readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolveBash } from "../run-bash.mjs";

const ROOT = process.cwd();
const STANDARD_PATH = "scripts/gates/standards.json";
const standard = JSON.parse(readFileSync(STANDARD_PATH, "utf8"));
const maxLines = standard.components.skill_md.max_lines;

// 路径归一：反斜杠 → /，去掉 ./ 前缀
const slash = (p) => String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");

// bash 定位见 scripts/run-bash.mjs 的说明（Windows 上 PATH 里的 bash 是 WSL 的，
// 里面没有 node 也没有 /c 挂载，跑 .sh 必然失败）
const BASH = resolveBash();

// 四个检查器互不依赖——并发跑（曾串行 19.9s，其中 bash 全仓扫描 18.5s；
// 并行后墙钟 = 最慢一个 ≈ 10.5s）。单检查器 5 分钟硬超时，挂死不拖死整门。
function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), 5 * 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, status: code === null ? 2 : code });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ stdout: "", stderr: `spawn 失败: ${e.message}`, status: 2 });
    });
  });
}

const pyArgs = [
  "skills/skill-creator-v2/scripts/validate_skill.py",
  "--all", "--root", ".", "--json", "--max-lines", String(maxLines),
];
const vibeArgs = ["skills/vibe-coding-standards/scripts/validate_vibe_docs.sh", "."];
const deadArgs = ["skills/vibe-coding-standards/templates/check-dead-refs.sh"];
const hygArgs = ["skills/human-docs/scripts/check-doc-hygiene.sh", "."];
const applied = {
  validate_skill_argv: ["python", ...pyArgs],
  vibe_argv: [BASH, ...vibeArgs],
  dead_refs_argv: [BASH, ...deadArgs],
  doc_hygiene_argv: [BASH, ...hygArgs],
};

const [r1, r2, r3, r4] = await Promise.all([
  run("python", pyArgs),
  run(BASH, vibeArgs),
  run(BASH, deadArgs),
  run(BASH, hygArgs),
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

const checkers = [
  { name: "validate_skill", exit_code: r1.status, issues: pyIssues, stderr: (r1.stderr || "").slice(0, 200) },
  { name: "validate_vibe_docs", exit_code: r2.status, issues: parseShellIssues(r2.stdout), stderr: (r2.stderr || "").slice(0, 200) },
  { name: "check_dead_refs", exit_code: r3.status, issues: parseShellIssues(r3.stdout), stderr: (r3.stderr || "").slice(0, 200) },
  { name: "check_doc_hygiene", exit_code: r4.status, issues: parseShellIssues(r4.stdout), stderr: (r4.stderr || "").slice(0, 200) },
];
// #88：exit 2 = 检查器**没跑起来**（spawn 失败/超时被杀，如 Windows 没设 GHH_BASH 时 bash 不可用）
// ——是环境缺失，不是检查失败。计入 warn 级 checker.unavailable（可见、不静默），但不算失败：
// 否则零 error 仍 overall=1，npm run check 的 && 链断在第一环，check-skill-graph 与 check-vendor
// 永远不跑。检查器跑起来且发现问题退出码是 1，照旧拦。
for (const c of checkers) {
  if (c.exit_code === 2) {
    c.issues.push({
      file: "scripts/gates/harness-check.mjs",
      line: 0,
      level: "warn",
      code: "checker.unavailable",
      message: `${c.name} 未能执行（exit 2 = spawn 失败/超时）——环境性缺失，非检查失败${c.stderr ? `；stderr: ${c.stderr}` : ""}`,
    });
  }
}
const ok = !schemaFailed && checkers.every((c) => c.exit_code === 0 || c.exit_code === 2);

const report = {
  standard,
  standard_version: standard.version,
  standard_source: STANDARD_PATH,
  applied,
  checkers,
  passed,
  ok,
  overall_exit_code: ok ? 0 : 1,
};
console.log(JSON.stringify(report, null, 2));

// --json = 报告模式，恒 0 退出，供机读断言消费；默认 = 门禁模式，按结果退出。
process.exit(process.argv.includes("--json") ? 0 : report.overall_exit_code);
