#!/usr/bin/env node
// scripts/gates/rename-sync.mjs — 重命名/删除同步门禁（gate-rename-sync，蒸馏提案 C1，2026-12-11）
//
// 口径：在给定 diff 窗口内，凡被删除或改名掉的「标识符」与「文件路径」，其旧名在本仓工作树
// （含 *.md）的残留引用必须清零。判据（机器可判定）：
//   1. 候选来源 = 窗口内 diff 的「只减不增」token：removed 行里出现、窗口内任何 added 行都不再出现的
//      标识符（snake/camel/SCREAMING，≥8 字符），以及 --name-status 的 D/R 旧路径；
//      removed 同时也在上下文行 = 本次只清了一部分，照常列为候选（残留以工作树实扫为准，
//      65c667f 实测：被 context 排除会漏报本次事故本体）。
//   2. 残留 = 旧 token 在工作树文件中的命中行；**段落豁免只对 markdown 生效**（同节出现新名 =
//      迁移文档）——代码文件无标题边界，sectionTokens 会把整个文件当一节，豁免会把「改名漏
//      调用点 / 消费文件改 2/3 处」整文件放行（审核实测假绿，见 2026-12-11-c52a8e5.md 发现 1），
//      故代码文件命中即报；旧路径命中一律报。合法保留（负向断言/兼容层）走
//      except-rename-sync 单 token 登记；
//   3. 路径白名单（历史合法面，先于候选登记，防首日误报）：node_modules/ .git/ .tasks/
//      .zwork/ .zcode/ .v2c/ dist/ **/vendor/ review-reports/ CHANGELOG* package-lock.json；
//   4. EXCEPTIONS.md 协议照旧：`gate-rename-sync` 整门 SKIP；`except-rename-sync: <token>`
//      单 token 例外；ratchet 用 --baseline <n>（残留 ≤ baseline 过，只减不增）。
// 窗口：--range a..b，缺省 HEAD~1..HEAD；无 HEAD~1（首次提交/浅克隆）→ SKIP exit 0（打印原因，不静默）。
// 退出码：0 通过或 SKIP / 1 有残留 / 2 用法或环境错误。
//
// 缘起（同类 4 起 + 包外 2 起，对抗裁决有条件通过）：65c667f 检查改名后 7 处文档旧口径（审核 Must 打回）、
// --until 改定义没改调用点、DECL 声明两种形态、npm_stripped_files 例外四处重复；
// 包外：59d0ab1 transfer.mjs 文案与护栏/夹具耦合改文案即静默失效、check-readme-sync 头注自记两起
// 「十二个技能 / 24 个」漂移事故。提案与对抗裁决：.tasks/agent-loop/distill/2026-12-11-{提案,对抗裁决}.md。
// 自测（真实 git diff，红绿两态）：node scripts/gates/rename-sync.mjs --self-test
//   ——临时 git 仓造「改名不同步 / 同步 / 整门 SKIP」三段真实提交，断言 exit 1 / 0 / 0 与段落豁免。
//
// 已知边界：本门只抓「旧名残留」，抓不住「行为断言失实但不点旧名」的文档漂移（如 api.md 曾写的
// 「EV_STALE_HOURS 超过报 warn」整行无旧名）——那类归审核与声明 ⊇ 实现校验（gate-authoring §九）。
// 划界（裁决 C1 条件 a）：README 门面一致性已有专门门 check-readme-sync.mjs，本门只管
// 改名/删除的引用残留；候选口径里 added 行仍出现旧名（迁移注记/负向断言自引旧名）不算候选，
// 见 65c667f 实测：operations.md 保留「旧检查名已移除」注记 + 测试负向断言，均合法。

import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { tmpdir } from "node:os";

const GATE_ID = "gate-rename-sync";
const ROOT = process.cwd();
const EXCLUDE_DIR_RE = /(?:^|[/\\])(node_modules|\.git|\.tasks|\.zwork|\.zcode|\.v2c|dist|vendor|review-reports)(?:[/\\]|$)/;
const EXCLUDE_FILE_RE = /(?:^|[/\\])(CHANGELOG[^/\\]*|package-lock\.json)$/;
const TEXT_MAX_BYTES = 2 * 1024 * 1024;
const TOKEN_RE = /[A-Za-z_][A-Za-z0-9_-]{7,}/g;
const isIdentifierShaped = (t) => /_/.test(t) || /[a-z][A-Z]/.test(t) || /[A-Z].*[A-Z]/.test(t);
const tokensOf = (text) => text.match(TOKEN_RE) || [];

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, ...opts });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

function readExceptions() {
  let skip = false;
  const exemptTokens = new Set();
  try {
    const lines = readFileSync(join(ROOT, "scripts", "gates", "EXCEPTIONS.md"), "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (new RegExp(`^${GATE_ID}([^0-9]|$)`).test(line)) skip = true;
      const m = line.match(/^except-rename-sync:\s*(\S+)\s*$/);
      if (m) exemptTokens.add(m[1]);
    }
  } catch { /* 登记表不存在 = 无例外（缺失不阻断本门，协议上登记表应存在） */ }
  return { skip, exemptTokens };
}

/** 解析窗口 diff：只减不增的标识符候选 + 被删/改名的旧路径。 */
function collectCandidates(range) {
  const nameStatus = sh("git", ["diff", "--name-status", "-M", range]);
  if (nameStatus.code !== 0) return { skip: `git diff 失败：${nameStatus.out.trim().slice(0, 120)}` };
  const oldPaths = [];
  for (const line of nameStatus.out.split(/\r?\n/)) {
    const cols = line.split("\t");
    if ((cols[0] === "D" || /^R\d+/.test(cols[0] || "")) && cols[1]) oldPaths.push(cols[1].replace(/\\/g, "/").replace(/^"|"$/g, ""));
  }
  const full = sh("git", ["diff", range]);
  if (full.code !== 0) return { skip: `git diff 失败：${full.out.trim().slice(0, 120)}` };
  const addedTokens = new Set();
  const removedByFile = new Map(); // file -> {removed:Set}
  let file = null;
  for (const line of full.out.split(/\r?\n/)) {
    if (line.startsWith("diff --git")) { file = null; continue; }
    if (line.startsWith("--- a/")) { file = line.slice(5); continue; }
    if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("@@") ||
        line.startsWith("index ") || line.startsWith("new file") || line.startsWith("deleted file") ||
        /^similarity|^rename /.test(line)) continue;
    if (file === null) continue;
    const slot = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "kept";
    if (slot === "added") for (const t of tokensOf(line)) addedTokens.add(t);
    if (slot === "removed") {
      const rec = removedByFile.get(file) || { removed: new Set() };
      for (const t of tokensOf(line)) rec.removed.add(t);
      removedByFile.set(file, rec);
    }
  }
  const idents = new Set();
  for (const { removed } of removedByFile.values()) {
    for (const t of removed) {
      if (addedTokens.has(t)) continue; // 新名在 added（整体改名/同仓移动）→ 不是候选；
                                        // removed 且在 context = 部分清理，照常列候选（残留看工作树实扫）
      if (!isIdentifierShaped(t)) continue;
      idents.add(t);
    }
  }
  return { idents: [...idents], oldPaths: [...new Set(oldPaths)], addedTokens };
}

function listFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (EXCLUDE_DIR_RE.test(p)) continue;
      listFiles(p, out);
    } else {
      if (EXCLUDE_FILE_RE.test(p)) continue;
      if (statSync(p).size > TEXT_MAX_BYTES) continue;
      out.push(p);
    }
  }
  return out;
}

/** 命中行所在小节（上一个标题到下一个标题）的 token 集合。 */
function sectionTokens(lines, idx) {
  let start = idx;
  while (start > 0 && !/^#{1,6} /.test(lines[start])) start--;
  let end = idx + 1;
  while (end < lines.length && !/^#{1,6} /.test(lines[end])) end++;
  return tokensOf(lines.slice(start, end).join("\n"));
}

function findResiduals(candidates, addedTokens, exemptTokens) {
  const residuals = [];
  for (const p of listFiles(ROOT)) {
    let text;
    try {
      text = readFileSync(p, "utf8");
      if (text.includes("\u0000")) continue;
    } catch { continue; }
    const lines = text.split(/\r?\n/);
    const rel = relative(ROOT, p).replace(/\\/g, "/");
    for (const cand of candidates) {
      const needle = cand.kind === "ident" ? cand.name : cand.path;
      if (exemptTokens.has(needle)) continue;
      let pos = -1;
      while ((pos = text.indexOf(needle, pos + 1)) !== -1) {
        const lineNo = text.slice(0, pos).split(/\r?\n/).length - 1;
        // 段落豁免仅对 markdown 生效（审核发现 1）：代码文件无标题边界，sectionTokens 会把
        // 整个文件当一节——新旧名同文件共存（改名漏调用点）被整文件豁免 → 假绿。
        // 代码文件命中即报；旧路径命中一律报；合法保留走 except-rename-sync 登记。
        const migrated = cand.kind === "ident" && /\.md$/i.test(rel)
          ? sectionTokens(lines, lineNo).some((t) => addedTokens.has(t))
          : false;
        if (!migrated) {
          residuals.push({ file: rel, line: lineNo + 1, needle, kind: cand.kind,
            text: (lines[lineNo] || "").trim().slice(0, 120) });
        }
      }
    }
  }
  return residuals;
}

function selfTest() {
  const cases = [];
  const expect = (name, got, want) => cases.push([name, got === want, got]);
  const tmp = mkdtempSync(join(tmpdir(), "rename-sync-selftest-"));
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (...a) => {
    const r = spawnSync("git", a, { cwd: tmp, encoding: "utf8", env: gitEnv });
    if (r.status !== 0) throw new Error(`git ${a[0]} 失败：${(r.stderr || r.stdout || "").slice(0, 200)}`);
  };
  const gate = () => spawnSync(process.execPath, [process.argv[1], "--range", "HEAD~1..HEAD"],
    { cwd: tmp, encoding: "utf8", timeout: 120_000 });
  const put = (rel, text) => { const p = join(tmp, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
  try {
    put("lib/app.mjs", "const EXPORT_INDEX_FRESHNESS = true;\nexport default EXPORT_INDEX_FRESHNESS;\n");
    // 消费文件：三处旧名引用（供「改 2/3 处」部分清理红例）
    put("lib/util.mjs", "import { EXPORT_INDEX_FRESHNESS } from './app.mjs';\nexport const A = EXPORT_INDEX_FRESHNESS;\nexport const B = EXPORT_INDEX_FRESHNESS;\nexport const C = EXPORT_INDEX_FRESHNESS;\n");
    put("doc.md", "# 指南\n\n- 闸门 EXPORT_INDEX_FRESHNESS 打开时记录快照时点。\n");
    // 迁移文档形态：同节同时含旧名与新名（段落豁免的合法面，仅 md 生效）
    put("ref.md", "# 参考\n\n- EXPORT_INDEX_FRESHNESS 与 EXPORT_SNAPSHOT_AGE 的差异见指南。\n");
    put("index.md", "# 索引\n\n- 详见 doc.md。\n");
    git("init", "-b", "main");
    git("add", "-A"); git("commit", "-m", "base");
    // 红：改名不同步 + 消费文件改 2/3 处（import 也改新名，added 行不含旧名）
    put("lib/app.mjs", "const EXPORT_SNAPSHOT_AGE = true;\nexport default EXPORT_SNAPSHOT_AGE;\n");
    put("lib/util.mjs", "import { EXPORT_SNAPSHOT_AGE } from './app.mjs';\nexport const A = EXPORT_SNAPSHOT_AGE;\nexport const B = EXPORT_SNAPSHOT_AGE;\nexport const C = EXPORT_INDEX_FRESHNESS;\n");
    git("add", "-A"); git("commit", "-m", "rename with partial cleanup");
    let r = gate();
    expect("改名+部分清理 → exit 1", r.status, 1);
    const out1 = (r.stdout || "") + (r.stderr || "");
    cases.push(["未同步文档被点名（doc.md）", out1.includes("doc.md:"), out1.slice(0, 200)]);
    // 审核发现 1 的回归：非 md 文件不享段落豁免——同文件/同仓有新名也不能整文件放行
    cases.push(["消费文件部分清理残留被点名（util.mjs，非 md 不豁免）", out1.includes("util.mjs:"), out1.slice(0, 300)]);
    cases.push(["同节新名的 ref.md 被段落豁免（不点名 ref.md:）", !out1.includes("ref.md:"), out1.slice(0, 200)]);
    // 绿：引用同步后（消费文件清完 + 文档同步）→ exit 0
    put("lib/util.mjs", "import { EXPORT_SNAPSHOT_AGE } from './app.mjs';\nexport const A = EXPORT_SNAPSHOT_AGE;\nexport const B = EXPORT_SNAPSHOT_AGE;\nexport const C = EXPORT_SNAPSHOT_AGE;\n");
    put("doc.md", "# 指南\n\n- 闸门 EXPORT_SNAPSHOT_AGE 打开时记录快照时点。\n");
    git("add", "-A"); git("commit", "-m", "sync all references");
    r = gate();
    expect("引用同步后 → exit 0", r.status, 0);
    // 绿：added 行自引旧名（迁移注记）→ 该 token 不进候选 → exit 0（负向断言/注记合法面）
    put("notes.md", "# 迁移说明\n\n- 旧检查名 EXPORT_INDEX_FRESHNESS 已移除，下游改读 EXPORT_SNAPSHOT_AGE。\n");
    git("add", "-A"); git("commit", "-m", "migration note");
    r = gate();
    expect("added 行自引旧名 → 不算候选 → exit 0", r.status, 0);
    // D/R 旧路径红：git mv 后旧路径引用残留 → exit 1 点名 [path]
    git("mv", "doc.md", "guide.md");
    git("add", "-A"); git("commit", "-m", "move doc");
    r = gate();
    expect("改名文件旧路径引用残留 → exit 1", r.status, 1);
    const out2 = (r.stdout || "") + (r.stderr || "");
    cases.push(["旧路径被点名（[path] doc.md）", out2.includes("[path] doc.md"), out2.slice(0, 200)]);
    // D/R 旧路径绿：引用同步 → exit 0
    put("index.md", "# 索引\n\n- 详见 guide.md。\n");
    git("add", "-A"); git("commit", "-m", "fix path reference");
    r = gate();
    expect("路径引用同步后 → exit 0", r.status, 0);
    // 整门 SKIP
    put("scripts/gates/EXCEPTIONS.md", "# 例外\n\ngate-rename-sync | 2026-12-11 | 自测\n");
    git("add", "-A"); git("commit", "-m", "skip registration");
    r = gate();
    expect("EXCEPTIONS 整门 SKIP → exit 0", r.status, 0);
    expect("SKIP 有打印（不静默）", ((r.stdout || "") + (r.stderr || "")).includes("SKIP"), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const bad = cases.filter(([, ok]) => !ok);
  for (const [name, ok, got] of cases) console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : `  got=${JSON.stringify(got)}`}`);
  console.log(`self-test: ${cases.length - bad.length}/${cases.length} 通过`);
  process.exit(bad.length ? 1 : 0);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--self-test")) return selfTest();
  let range = "HEAD~1..HEAD";
  let baseline = 0;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--range" && args[i + 1]) range = args[++i];
    if (args[i] === "--baseline" && args[i + 1] !== undefined) baseline = Number(args[++i]);
  }
  // 用法错误 exit 2（头注三态兑用）：坏窗口/坏基线若静默 SKIP exit 0，门禁会在 typo 下永远绿
  if (!/\S+\.\.\S+/.test(range)) {
    console.error(`用法错误 ${GATE_ID}：--range 需要 a..b 形态（实参「${range}」）——退出码 2`);
    process.exit(2);
  }
  if (!Number.isFinite(baseline)) {
    console.error(`用法错误 ${GATE_ID}：--baseline 需要数字——退出码 2`);
    process.exit(2);
  }
  if (readExceptions().skip) {
    console.log(`SKIP ${GATE_ID}：已在 scripts/gates/EXCEPTIONS.md 登记例外`);
    process.exit(0);
  }
  const head = sh("git", ["rev-parse", "--verify", "HEAD"]);
  if (head.code !== 0) {
    console.log(`SKIP ${GATE_ID}：不在 git 仓或无提交（${head.out.trim().slice(0, 80)}）`);
    process.exit(0);
  }
  const base = sh("git", ["rev-parse", "--verify", range.split(/\.\./)[0]]);
  if (base.code !== 0) {
    console.log(`SKIP ${GATE_ID}：窗口基点不存在（${range}）——首次提交或浅克隆，无可比对基线`);
    process.exit(0);
  }
  const cand = collectCandidates(range);
  if (cand.skip) {
    console.log(`SKIP ${GATE_ID}：${cand.skip}`);
    process.exit(0);
  }
  const candidates = [
    ...cand.idents.map((name) => ({ kind: "ident", name })),
    ...cand.oldPaths.map((path) => ({ kind: "path", path })),
  ];
  if (!candidates.length) {
    console.log(`PASS ${GATE_ID}：窗口 ${range} 内无删除/改名候选（current=0 baseline=${baseline}）`);
    process.exit(0);
  }
  const residuals = findResiduals(candidates, cand.addedTokens, readExceptions().exemptTokens);
  if (residuals.length > baseline) {
    console.error(`违规 ${GATE_ID}：窗口 ${range} 内删除/改名的旧名在仓内仍有 ${residuals.length} 处残留（baseline=${baseline}）——同步引用面，或按 EXCEPTIONS 协议登记 except-rename-sync`);
    for (const v of residuals.slice(0, 40)) console.error(`  ${v.file}:${v.line}  [${v.kind}] ${v.needle}  ${v.text}`);
    if (residuals.length > 40) console.error(`  … 其余 ${residuals.length - 40} 处略`);
    process.exit(1);
  }
  console.log(`PASS ${GATE_ID}：候选 ${candidates.length} 个，残留 current=${residuals.length} baseline=${baseline}（窗口 ${range}）`);
  process.exit(0);
}

main();
