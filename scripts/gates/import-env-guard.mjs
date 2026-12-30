// reuse-check: node:fs node:path
// import-env-guard —— 导入期写 os.environ 的静态守卫（gate-import-env，issue #194）。
//
// 缘起：skills/kb-distill/scripts/distill.py 曾在**模块导入期**沿 CWD 祖先链读 .agents/.env
// 并 os.environ.setdefault(...) ⇒ 同进程导入它的测试被灌入本机凭据（SSH_HOST 等）⇒
// website-helper-skill 选套用例在「CWD 祖先链含 .agents/.env」时必红 5 条。
//
// 判据（静态、可观测）：skills/*/scripts/**/*.py 里，凡在**导入期执行**的代码
//   - 直接写 os.environ（setdefault / update / [] = / |=），或
//   - 调用一个函数体里写 os.environ 的模块内函数
// ⇒ 报红。写 os.environ 只在 main() 或按需函数（由 main() 调用）里出现不报；
// 顶格 if __name__ == "__main__": 块内的代码不报（import 不会执行它）。
//
// 扫描上限（有界）：仅 skills/<技能>/scripts/ 子树；深度 ≤4、文件数 ≤500、单文件 ≤1MB；
// 跳过 vendor/test/tests/node_modules/__pycache__/.venv/.git。
//
// 退出码：0 通过 / 1 有违规 / 2 用法错误。--json = 机读报告（恒 0 退出）。
//
// 无豁免名单：同形态存量（search.py / ingest.py / kb_mcp.py）已随 issue #194 同批修完，
// 任何导入期写 os.environ 的命中一律报红。

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const GATE_ID = "gate-import-env";
const ROOT = process.cwd();
const MAX_FILES = 500;
const MAX_DEPTH = 4;
const MAX_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set(["vendor", "test", "tests", "node_modules", "__pycache__", ".venv", ".git"]);

const ENV_WRITE_RE = /os\.environ\s*(?:\.setdefault\s*\(|\.update\s*\(|\|=)|os\.environ\s*\[[^\]]*\]\s*=/;
const DEF_RE = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/;
const CLASS_RE = /^class\s+[A-Za-z_]\w*/;
const MAIN_GUARD_RE = /^if\s+__name__\s*==\s*['"]__main__['"]\s*:/;

/** 去三引号字符串块（替换成等量空白，保留行号）与行内字符串内容/注释，只留代码骨架。 */
function skeleton(text) {
  const noDoc = String(text).replace(/(?:"""[\s\S]*?"""|'''[\s\S]*?''')/g, (m) => m.replace(/[^\n]/g, " "));
  const out = [];
  for (const raw of noDoc.split(/\r?\n/)) {
    let line = "";
    let quote = null;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (quote) {
        if (ch === "\\") { i++; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; line += ch + ch; continue; }
      if (ch === "#") break;
      line += ch;
    }
    out.push(line);
  }
  return out;
}

/** 扫一份 Python 源码，返回导入期写 os.environ 的命中 [{file, line, code, message}]。 */
export function scanPythonSource(file, text) {
  const rawLines = String(text).split(/\r?\n/);
  const code = skeleton(text);
  const fnBodies = new Map(); // 函数名 → 函数体代码行 [{lineNo, code}]
  const topLines = []; // 导入期/顶层可见语句 [{lineNo, code, allowed}]
  let curDef = null;
  let curDefIndent = 0;
  let inMainGuard = false;

  for (let i = 0; i < code.length; i++) {
    const line = code[i];
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    const defMatch = DEF_RE.exec(trimmed);
    if (defMatch) {
      curDef = defMatch[1];
      curDefIndent = indent;
      if (!fnBodies.has(curDef)) fnBodies.set(curDef, []);
      if (indent === 0) inMainGuard = false;
      continue;
    }
    if (curDef !== null && indent > curDefIndent) {
      fnBodies.get(curDef).push({ lineNo: i + 1, code: trimmed });
      continue;
    }
    if (indent === 0) {
      if (CLASS_RE.test(trimmed)) { curDef = null; inMainGuard = false; continue; }
      inMainGuard = MAIN_GUARD_RE.test((rawLines[i] || "").trim()); // 骨架把字符串掏空了，守卫要读原文
      if (inMainGuard) { curDef = null; continue; }
      curDef = null;
    } else {
      curDef = null;
    }
    topLines.push({ lineNo: i + 1, code: trimmed, allowed: inMainGuard });
  }

  // 函数体里直接写 os.environ 的函数，以及（传递闭包）调用它们的函数。
  const mutating = new Set();
  for (const [name, body] of fnBodies) {
    if (body.some((l) => ENV_WRITE_RE.test(l.code))) mutating.add(name);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, body] of fnBodies) {
      if (mutating.has(name)) continue;
      if (body.some((l) => [...mutating].some((fn) => new RegExp("\\b" + fn + "\\s*\\(").test(l.code)))) {
        mutating.add(name);
        changed = true;
      }
    }
  }

  const findings = [];
  for (const l of topLines) {
    if (l.allowed) continue;
    if (ENV_WRITE_RE.test(l.code)) {
      findings.push({
        file,
        line: l.lineNo,
        code: "gate-import-env.direct",
        message: "模块导入期直接写 os.environ（导入该模块会污染同进程环境）",
      });
      continue;
    }
    for (const fn of mutating) {
      if (new RegExp("\\b" + fn + "\\s*\\(").test(l.code)) {
        findings.push({
          file,
          line: l.lineNo,
          code: "gate-import-env.via-helper",
          message: "模块导入期调用 " + fn + "()，其函数体写 os.environ（导入即污染同进程环境）",
        });
        break;
      }
    }
  }
  return findings;
}

/** 收集 skills/<技能>/scripts/ 下的 .py（有界：文件数/深度上限）。 */
export function listPythonFiles(root) {
  const out = [];
  let truncated = false;
  const skillsDir = join(root, "skills");
  if (!existsSync(skillsDir)) return { files: out, truncated };
  const walk = (dir, depth) => {
    if (out.length >= MAX_FILES || depth > MAX_DEPTH) { truncated = true; return; }
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (out.length >= MAX_FILES) { truncated = true; return; }
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(p, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".py")) {
        out.push(p);
      }
    }
  };
  let skills;
  try { skills = readdirSync(skillsDir, { withFileTypes: true }); } catch { return { files: out, truncated }; }
  skills.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const s of skills) {
    if (!s.isDirectory()) continue;
    const scriptsDir = join(skillsDir, s.name, "scripts");
    if (!existsSync(scriptsDir)) continue;
    walk(scriptsDir, 0);
    if (out.length >= MAX_FILES) break;
  }
  return { files: out, truncated };
}

/** 扫整棵树，返回 {ok, scanned, truncated, skipped, issues}。 */
export function checkTree(root) {
  const { files, truncated } = listPythonFiles(root);
  const issues = [];
  const skipped = [];
  let scanned = 0;
  for (const abs of files) {
    const rel = relative(root, abs).replace(/\\/g, "/");
    let text;
    try {
      if (statSync(abs).size > MAX_BYTES) { skipped.push(rel); continue; }
      text = readFileSync(abs, "utf8");
    } catch { continue; }
    scanned++;
    issues.push(...scanPythonSource(rel, text));
  }
  return { ok: issues.length === 0, scanned, truncated, skipped, issues };
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--json")) {
    console.error("用法错误 " + GATE_ID + "：只支持 --json");
    process.exit(2);
  }
  const res = checkTree(ROOT);
  if (args.includes("--json")) {
    console.log(JSON.stringify({ gate: GATE_ID, ...res }, null, 2));
    process.exit(0);
  }
  if (res.skipped.length) console.log("  注 超单文件上限跳过：" + res.skipped.join(", "));
  if (res.truncated) console.log("  注 扫描达到上限（文件数 " + MAX_FILES + " / 深度 " + MAX_DEPTH + "），已截断");
  if (!res.ok) {
    console.error("违规 " + GATE_ID + "：发现 " + res.issues.length +
      " 处导入期写 os.environ——导入该模块会污染同进程环境；把 .env 加载移进 main() 或改为模块私有 dict（issue #194）");
    for (const i of res.issues) console.error("  " + i.file + ":" + i.line + "  [" + i.code + "] " + i.message);
    process.exit(1);
  }
  console.log("PASS " + GATE_ID + "：扫描 " + res.scanned + " 个 Python 脚本，导入期写 os.environ 0 处");
  process.exit(0);
}

// 主入口判定：只在「被直接执行」时跑整门；测试 import 本模块拿纯函数，绝不误触发。
const invoked = process.argv[1] ? resolve(process.argv[1]).replace(/\\/g, "/").toLowerCase() : "";
if (invoked.endsWith("/scripts/gates/import-env-guard.mjs")) main();
