// reuse-check: node:fs node:path
// python-stdout-encoding —— 仓内 python 脚本的 stdout/stderr 编码兜底门禁（issue #195）。
//
// 缘起：Windows 默认 ANSI 代码页（cp1252）控制台下，脚本直接 print ✓/✗/中文 会
// UnicodeEncodeError 崩溃 —— 既会截断 npm test 的 && 链，也会让 pytest 批次恒红
// （被测脚本子进程一崩，断言里只剩 traceback）。根因是入口没有 stdout/stderr 编码兜底；
// 正确写法见 skills/skill-creator-v2/scripts/validate_skill.py（issue #169）。
//
// 判据（可观测事实，入口级 / 可执行语义）：
//   有界扫描 skills/<技能>/scripts/*.py（每个技能目录只读一层、不递归，天然跳过 vendor/ 与 tests/）：
//   剥离注释与字符串字面量后，按模块顶层执行顺序（含 if __name__ == "__main__": 块）模拟入口可达路径：
//     · 模块顶层 print 与被模块顶层直接调用的函数体 print 属可执行 print（函数内再调用不展开）；
//     · 可执行 print 执行时，所需 stdout/stderr 尚未出现带 encoding= 的 .reconfigure(...) ⇒ 报红（exit 1，行号指向该 print）。
//   流要求：可执行 print 仅有 stdout ⇒ 须 reconfigure stdout；可执行 print 存在 print(..., file=sys.stderr) ⇒ stdout 与 stderr 两路都须 reconfigure。
//   未被模块顶层直接调用的函数体里的 print、以及无 print 的脚本不判红；只改 errors 不带 encoding= 不算兜底。
//
// 无豁免名单：规则字面为真——凡「可执行 print 前所需流无 reconfigure(encoding=...)」即报红。
//
// 退出码：0 通过 / 1 有违规 / 2 用法或环境错误。
// --json：机读报告（恒 exit 0，供断言消费）。

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const GATE_ID = "gate-python-stdout-encoding";
const ROOT = process.cwd();

// 有界扫描上限（防宽树扫描把整门拖死）
const MAX_SKILLS = 200;
const MAX_FILE_BYTES = 1024 * 1024;

const slash = (p) => String(p || "").replace(/\\/g, "/");
const relOf = (root, abs) => {
  let rel = slash(relative(root, abs));
  while (rel.startsWith("./")) rel = rel.slice(2);
  return rel;
};

/** 把注释与字符串字面量替换成空格，保留原有长度与换行（偏移与源码一一对应）。 */
function stripCommentsAndStrings(text) {
  const out = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === "#") {
      while (i < n && text[i] !== "\n") {
        out.push(" ");
        i++;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = text.startsWith(c.repeat(3), i);
      const quote = triple ? c.repeat(3) : c;
      out.push(" ".repeat(quote.length));
      i += quote.length;
      while (i < n) {
        if (text[i] === "\\") {
          out.push(" ");
          i++;
          if (i < n) {
            out.push(text[i] === "\n" ? "\n" : " ");
            i++;
          }
          continue;
        }
        if (text.startsWith(quote, i)) {
          out.push(" ".repeat(quote.length));
          i += quote.length;
          break;
        }
        out.push(text[i] === "\n" ? "\n" : " ");
        i++;
      }
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join("");
}

/** 把剥离后的文本拆成行，并按缩进归类每行是否属于模块可执行区/哪个函数体。 */
function analyzeLines(stripped) {
  const parts = stripped.split("\n");
  const lines = [];
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    lines.push({ index: i, text: parts[i], start: offset });
    offset += parts[i].length + 1;
  }
  const stack = [];
  const defs = new Map();
  const meta = [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].text;
    if (!text.trim()) {
      meta.push({ index: i, moduleScope: false, enclosingDef: null, isDefLine: false, isClassLine: false });
      continue;
    }
    let indent = 0;
    for (const ch of text) {
      if (ch === " ") indent += 1;
      else if (ch === "\t") indent += 4;
      else break;
    }
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
    const defMatch = /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(text);
    const classMatch = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*[:(]/.exec(text);
    let enclosingDef = null;
    for (let s = stack.length - 1; s >= 0; s--) {
      if (stack[s].type === "def") {
        enclosingDef = stack[s].name;
        break;
      }
    }
    const inClass = stack.some((b) => b.type === "class");
    if (defMatch) {
      meta.push({ index: i, moduleScope: false, enclosingDef, isDefLine: true, isClassLine: false });
      defs.set(defMatch[1], { name: defMatch[1], lineIndex: i });
      stack.push({ indent, type: "def", name: defMatch[1] });
    } else if (classMatch) {
      meta.push({ index: i, moduleScope: false, enclosingDef, isDefLine: false, isClassLine: true });
      stack.push({ indent, type: "class", name: classMatch[1] });
    } else {
      meta.push({ index: i, moduleScope: enclosingDef === null && !inClass, enclosingDef, isDefLine: false, isClassLine: false });
    }
  }
  return { lines, meta, defs };
}

function lineIndexAt(lines, offset) {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= offset) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** reconfigure 作用到哪几路：直连 sys.stdout/stderr，或经 for 变量遍历 (sys.stdout, sys.stderr)。 */
function reconfigureStreams(stripped, matchIndex, receiver) {
  const streams = new Set();
  if (/(?:^|[.\s])sys\.stdout\b/.test(receiver) || receiver.endsWith(".stdout")) streams.add("stdout");
  if (/(?:^|[.\s])sys\.stderr\b/.test(receiver) || receiver.endsWith(".stderr")) streams.add("stderr");
  if (streams.size || !receiver) return streams;
  const esc = receiver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const loopRe = new RegExp(`\\bfor\\s+${esc}\\s+in\\s+([^:\\n]+):`, "g");
  const prefix = stripped.slice(0, matchIndex);
  let lm;
  let iterable = "";
  while ((lm = loopRe.exec(prefix))) iterable = lm[1];
  if (/\bsys\.stdout\b/.test(iterable)) streams.add("stdout");
  if (/\bsys\.stderr\b/.test(iterable)) streams.add("stderr");
  return streams;
}

/**
 * 文本判定：按模块顶层执行顺序模拟入口可达路径，找出在所需流 reconfigure 之前
 * 就会执行到的 print（earlyPrintLine，0 表示没有早期 print ⇒ 合规）。
 */
export function analyzePython(text) {
  const stripped = stripCommentsAndStrings(String(text));
  const { lines, meta, defs } = analyzeLines(stripped);
  const lineEvents = lines.map(() => []);
  const prints = [];
  let m;
  const printRe = /\bprint\s*\(/g;
  while ((m = printRe.exec(stripped))) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let end = -1;
    for (let i = open; i < stripped.length; i++) {
      const ch = stripped[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const args = end >= 0 ? stripped.slice(open + 1, end) : stripped.slice(open + 1, open + 400);
    const stream = /\bfile\s*=\s*(?:sys\.)?stderr\b/.test(args) ? "stderr" : "stdout";
    const lineIndex = lineIndexAt(lines, m.index);
    const ev = { type: "print", index: m.index, stream, lineNumber: lineIndex + 1 };
    lineEvents[lineIndex].push(ev);
    prints.push(ev);
  }
  const reconfRe = /\.reconfigure\s*\([^)]*\bencoding\s*=/g;
  while ((m = reconfRe.exec(stripped))) {
    const lineIndex = lineIndexAt(lines, m.index);
    const line = lines[lineIndex];
    const beforeOnLine = line.text.slice(0, Math.max(0, m.index - line.start));
    const rmatch = /([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*$/.exec(beforeOnLine);
    const receiver = rmatch ? rmatch[1] : "";
    const streams = reconfigureStreams(stripped, m.index, receiver);
    lineEvents[lineIndex].push({ type: "reconf", index: m.index, streams });
  }
  for (let i = 0; i < lines.length; i++) {
    const mi = meta[i];
    if (mi.isDefLine || mi.isClassLine || !lines[i].text.trim()) continue;
    const text = lines[i].text;
    const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let cm;
    while ((cm = callRe.exec(text))) {
      const name = cm[1];
      if (!defs.has(name)) continue;
      if (cm.index > 0 && text[cm.index - 1] === ".") continue;
      lineEvents[i].push({ type: "call", index: lines[i].start + cm.index, name });
    }
  }
  for (const evs of lineEvents) evs.sort((a, b) => a.index - b.index);

  const bodyLines = new Map();
  for (let i = 0; i < meta.length; i++) {
    const d = meta[i].enclosingDef;
    if (!d || meta[i].isDefLine || meta[i].isClassLine) continue;
    if (!bodyLines.has(d)) bodyLines.set(d, []);
    bodyLines.get(d).push(i);
  }

  // 只展开模块顶层（含 __main__ 块）直接调用的函数体；函数内再调用不算顶层调用。
  const execEvents = [];
  const active = new Set();
  const collectLine = (lineIndex, allowCalls) => {
    for (const ev of lineEvents[lineIndex]) {
      if (ev.type === "reconf" || ev.type === "print") {
        execEvents.push(ev);
      } else if (ev.type === "call" && allowCalls) {
        if (active.has(ev.name) || !defs.has(ev.name)) continue;
        active.add(ev.name);
        for (const j of bodyLines.get(ev.name) || []) collectLine(j, false);
        active.delete(ev.name);
      }
    }
  };
  for (let i = 0; i < meta.length; i++) {
    if (!meta[i].moduleScope) continue;
    collectLine(i, true);
  }

  const consideredPrints = execEvents.filter((ev) => ev.type === "print");
  const required =
    consideredPrints.length === 0
      ? []
      : consideredPrints.some((p) => p.stream === "stderr")
        ? ["stdout", "stderr"]
        : ["stdout"];
  const configured = new Set();
  let earlyPrintLine = 0;
  for (const ev of execEvents) {
    if (ev.type === "reconf") {
      for (const s of ev.streams) configured.add(s);
    } else if (ev.type === "print") {
      if (required.some((s) => !configured.has(s))) {
        earlyPrintLine = ev.lineNumber;
        break;
      }
    }
  }
  return { hasPrint: prints.length > 0, printLine: prints.length ? prints[0].lineNumber : 0, earlyPrintLine };
}

/** 有界发现：skills/<技能>/scripts/*.py（一层，非递归）。 */
export function collectPythonScripts(root) {
  const skillsDir = join(root, "skills");
  if (!existsSync(skillsDir)) return [];
  let skills;
  try {
    skills = readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  const names = skills
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .slice(0, MAX_SKILLS);
  for (const s of names) {
    const scriptsDir = join(skillsDir, s, "scripts");
    if (!existsSync(scriptsDir)) continue;
    let entries;
    try {
      entries = readdirSync(scriptsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".py")) continue;
      const abs = join(scriptsDir, e.name);
      try {
        if (statSync(abs).size > MAX_FILE_BYTES) continue;
        out.push({ rel: relOf(root, abs), abs });
      } catch {
        /* 读不了的文件跳过，不让整门崩 */
      }
    }
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/**
 * 扫描并判定。返回 { ok, findings, scanned }：
 *   findings = 违规（可执行 print 前所需流无 reconfigure）[{file, line}]
 */
export function scanRepo(root) {
  const findings = [];
  let scanned = 0;
  for (const f of collectPythonScripts(root)) {
    let text;
    try {
      text = readFileSync(f.abs, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    scanned++;
    const a = analyzePython(text);
    if (!a.earlyPrintLine) continue;
    findings.push({ file: f.rel, line: a.earlyPrintLine });
  }
  return { ok: findings.length === 0, findings, scanned };
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a.startsWith("-") && a !== "--json")) {
    console.error(`用法错误 ${GATE_ID}：只支持 --json`);
    process.exit(2);
  }
  if (!existsSync(join(ROOT, "skills"))) {
    console.error(`环境错误 ${GATE_ID}：找不到 skills/（在仓库根跑）`);
    process.exit(2);
  }
  const res = scanRepo(ROOT);
  if (args.includes("--json")) {
    console.log(JSON.stringify({ gate: GATE_ID, ok: res.ok, scanned: res.scanned, findings: res.findings }, null, 2));
    process.exit(0);
  }
  if (!res.ok) {
    console.error(`违规 ${GATE_ID}：${res.findings.length} 个 python 脚本有可执行 print 前所需流无 reconfigure(encoding=...) 兜底（cp1252 控制台会崩）`);
    for (const i of res.findings) {
      console.error(`  ${i.file}:${i.line}  [py.stdout-encoding] 可执行 print 前所需流无 reconfigure(encoding=...) —— 照抄 skills/skill-creator-v2/scripts/validate_skill.py 的入口兜底`);
    }
    process.exit(1);
  }
  console.log(`PASS ${GATE_ID}：扫描 ${res.scanned} 个 python 脚本全部合规（0 违规）`);
  process.exit(0);
}

const invoked = process.argv[1] ? slash(process.argv[1]).toLowerCase() : "";
if (invoked.endsWith("/scripts/gates/python-stdout-encoding.mjs")) {
  main();
}
