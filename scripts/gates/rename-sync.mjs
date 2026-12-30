#!/usr/bin/env node
// reuse-check: node:child_process node:fs node:path node:os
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
//   5. `migrated-subtree: <路径> -> <目标仓 URL 或说明>` 子树迁移登记（2026-12-22 增）：
//      该路径下的文件曾整树外迁出仓；窗口内位于该路径之下的文件，其 removed 行不再作为
//      删除候选——防「整子树外迁」把其他技能里正常存活的通用代码词表误判成「引用没清」
//      （实测：删 132 文件的子树产出 3206 候选 / 258 个有命中 / 4106 处残留命中，而旧路径
//      残留为 0；出处 fork-boundary-split 分支 outfit-demo 外迁）。旧路径（D/R）残留检查
//      不豁免——迁移必须留下指针。排除严格限定「登记路径之下的被删文件」，不外溢到其他
//      文件与其他窗口；登记是永久性出处记录（写明目标仓），不是限时豁免。推荐：登记条目
//      与子树删除放同一个 commit（rebase 重放与合并后首个提交的窗口都自洽通过）。
//      与单 token 登记 / 整门 SKIP / --baseline ratchet 并列，互不替代。
// 窗口：--range a..b，缺省 HEAD~1..HEAD；无 HEAD~1（首次提交/浅克隆）→ SKIP exit 0（打印原因，不静默）。
// 退出码：0 通过或 SKIP / 1 有残留 / 2 用法或环境错误。
//
// 缘起（同类 4 起 + 包外 2 起，对抗裁决有条件通过）：65c667f 检查改名后 7 处文档旧口径（审核 Must 打回）、
// --until 改定义没改调用点、DECL 声明两种形态、npm_stripped_files 例外四处重复；
// 包外：59d0ab1 transfer.mjs 文案与护栏/夹具耦合改文案即静默失效、check-readme-sync 头注自记两起
// 「十二个技能 / 24 个」漂移事故。提案与对抗裁决：.tasks/agent-loop/distill/2026-12-11-{提案,对抗裁决}.md。
// 自测（真实 git diff，红绿两态）：node scripts/gates/rename-sync.mjs --self-test
//   ——临时 git 仓造「改名不同步 / 同步 / 整门 SKIP」真实提交，断言 exit 1 / 0 / 0 与段落豁免；
//   另含子树迁移登记五例：未登记删子树 FAIL（阳性注入证明能失败）/ 迁移路径下旧路径命中仍 FAIL /
//   登记后删子树 PASS（含兄弟目录同串前缀不排除的陷阱断言）；非 ASCII 路径双向（登记排除生效绿 /
//   旧路径引用报红）——core.quotepath 修复回归闸，2026-12-22。
//
// 已知边界：本门只抓「旧名残留」，抓不住「行为断言失实但不点旧名」的文档漂移（如 api.md 曾写的
// 「EV_STALE_HOURS 超过报 warn」整行无旧名）——那类归审核与声明 ⊇ 实现校验（gate-authoring §九）。
// 划界（裁决 C1 条件 a）：README 门面一致性已有专门门 check-readme-sync.mjs，本门只管
// 改名/删除的引用残留；候选口径里 added 行仍出现旧名（迁移注记/负向断言自引旧名）不算候选，
// 见 65c667f 实测：operations.md 保留「旧检查名已移除」注记 + 测试负向断言，均合法。

import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";

const GATE_ID = "gate-rename-sync";
const ROOT = process.cwd();
export const EXCLUDE_DIR_RE = /(?:^|[/\\])(node_modules|\.git|\.tasks|\.zwork|\.zcode|\.v2c|dist|vendor|review-reports)(?:[/\\]|$)/;
export const EXCLUDE_FILE_RE = /(?:^|[/\\])(CHANGELOG[^/\\]*|package-lock\.json)$/;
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
  const migratedSubtrees = [];
  try {
    const lines = readFileSync(join(ROOT, "scripts", "gates", "EXCEPTIONS.md"), "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (new RegExp(`^${GATE_ID}([^0-9]|$)`).test(line)) skip = true;
      const m = line.match(/^except-rename-sync:\s*(\S+)\s*$/);
      if (m) exemptTokens.add(m[1]);
      // 子树迁移登记（头注 §5）：path 为仓根相对路径（反斜杠→斜杠、去 ./ 前缀与尾 /），
      // target 为目标仓 URL 或说明。不合形的行不算登记（fail-closed：宁可报红不静默放行）。
      const ms = line.match(/^migrated-subtree:\s*(\S+)\s*->\s*(\S.*)$/);
      if (ms) migratedSubtrees.push({
        path: ms[1].replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""),
        target: ms[2].trim(),
      });
    }
  } catch { /* 登记表不存在 = 无例外（缺失不阻断本门，协议上登记表应存在） */ }
  return { skip, exemptTokens, migratedSubtrees };
}

/** 解析窗口 diff：只减不增的标识符候选 + 被删/改名的旧路径。migratedSubtrees 见头注 §5。 */
function collectCandidates(range, migratedSubtrees) {
  // core.quotepath=false（2026-12-22 修复）：git 默认把非 ASCII 路径引号+八进制转义输出，
  // name-status 的 D/R 旧路径与 --- a/ 前缀解析会拿到 \346... 转义串——残留扫描按字面匹配
  // 永远打不中真实工作树内容（旧路径残留检查静默假绿），登记路径真包含比较恒 false
  // （子树登记被静默作废）。显式关掉引号；路径含 " 或控制字符时 git 恒 C 风格转义，
  // -c 救不了，下面有 fail-closed 兜底报退出码 2，不静默误解析。
  const nameStatus = sh("git", ["-c", "core.quotepath=false", "diff", "--name-status", "-M", range]);
  if (nameStatus.code !== 0) return { skip: `git diff 失败：${nameStatus.out.trim().slice(0, 120)}` };
  const oldPaths = [];
  for (const line of nameStatus.out.split(/\r?\n/)) {
    const cols = line.split("\t");
    if ((cols[0] === "D" || /^R\d+/.test(cols[0] || "")) && cols[1]) {
      if (/^"/.test(cols[1])) return { fatal: `name-status 输出含引号路径（${cols[1].slice(0, 80)}）——路径含 " 或控制字符时 git 恒 C 风格转义，本门拒绝误解析，退出码 2` };
      oldPaths.push(cols[1].replace(/\\/g, "/").replace(/^"|"$/g, ""));
    }
  }
  const full = sh("git", ["-c", "core.quotepath=false", "diff", range]);
  if (full.code !== 0) return { skip: `git diff 失败：${full.out.trim().slice(0, 120)}` };
  const addedTokens = new Set();
  const removedByFile = new Map(); // file -> {removed:Set}
  const excludedFiles = new Set(); // 登记迁移子树之下的被删文件（出处记录，非豁免——旧路径照常查）
  let file = null;
  for (const line of full.out.split(/\r?\n/)) {
    if (line.startsWith("diff --git")) { file = null; continue; }
    if (line.startsWith("--- a/")) { file = line.slice(6); continue; } // "--- a/" 长 6 字符：slice(5) 会留前导斜杠（历史笔误，file 此前只当 Map 键未暴露；子树排除首个按路径消费，顺手修正）
    if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("@@") ||
        line.startsWith("index ") || line.startsWith("new file") || line.startsWith("deleted file") ||
        /^similarity|^rename /.test(line)) continue;
    if (file === null) continue;
    const slot = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "kept";
    if (slot === "added") for (const t of tokensOf(line)) addedTokens.add(t);
    if (slot === "removed") {
      // 子树迁移排除（头注 §5）：登记路径之下的文件，其 removed 行不产删除候选。
      // 真包含（path + "/" 边界）——同串前缀的兄弟目录（demo-sub 与 demo-sub2）不误伤；
      // 旧路径（D/R）不在此豁免，name-status 照常入候选、残留照常查。
      const fp = file.replace(/\\/g, "/").replace(/^"|"$/g, "");
      if (migratedSubtrees.some((s) => fp === s.path || fp.startsWith(s.path + "/"))) {
        excludedFiles.add(fp);
        continue;
      }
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
  return { idents: [...idents], oldPaths: [...new Set(oldPaths)], addedTokens, excludedFiles: excludedFiles.size };
}

function listFiles() {
  // 扫描面 = **仓内已入库文件**（git ls-files），内容仍取工作树当前内容。
  //
  // 为什么不是「整个磁盘工作树」（2026-12-27 修）：本仓工作树里堆着大量**本机未入库**的
  // 产物（.local/ 派工台账与证据包、.tmp/ 过程件、.planning/ .auto/ .video_agent/ 宿主
  // 状态、skills/*/.venv/ 依赖缓存……实测 6363 个文件里只有 724 个已入库）。旧口径会把
  // 这些文件里的**旧名残留**算成「仓内仍有残留」⇒ 假红。实测旧口径 18 个提交窗口里有 4 个
  // 假红（命中全在本机未入库目录：.local/ 派工台账与证据包、.tmp/ 过程件），收敛扫描面后
  // 这 4 个窗口全部转绿，且**没有任何一个已入库文件的命中被漏掉**（逐窗口比对：差异命中
  // 100% 落在未入库目录）。
  // 本机临时文件里出现旧名，与「仓内引用没同步」是两回事 —— 门禁结论不能被「这台机器上
  // 有没有那个本机生成的文件」改写（与 exceptions-fresh.mjs 的 locator 口径同一条原则）。
  //
  // 迁移注记（旧实现自述，防误判为「重命名未同步」）：旧实现用
  // readdirSync(dir, { withFileTypes: true }) 递归整个磁盘工作树，靠 e.isDirectory()
  // 判目录。这三个名字是 Node 内置 API 名（仓内另有 exceptions-fresh.mjs:416 自有的
  // isDirectory(p) 定义），在别的脚本里独立在用，删掉本文件这次调用**不是**改名 ⇒ 按
  // 头注 §1「added 行仍出现旧名 ⇒ 不算候选」的口径，它们在本窗口 added 侧自证，不会
  // 被本门当重命名候选扫全仓（否则每次删一处 readdirSync 调用都会把仓内 60+ 处合法
  // 用法报成残留）。它们在别的窗口若真的被改名/删掉，本门照常按候选扫。
  //
  // 边界：内容仍读工作树（未提交的改动照常参与判定），只是**文件清单**收敛到已入库集合；
  // 未入库的新文件不参与残留判定（它们不是「仓内」内容）。
  const r = sh("git", ["-c", "core.quotepath=false", "ls-files", "-z"]);
  if (r.code !== 0) {
    // 取不到清单 ⇒ 报退出码 2（环境错误），不许静默当空集放行（fail-closed）。
    console.error(`环境错误 ${GATE_ID}：git ls-files 失败（${r.out.trim().slice(0, 120)}）`);
    process.exit(2);
  }
  const out = [];
  for (const rel of r.out.split("\0")) {
    if (!rel) continue;
    if (EXCLUDE_DIR_RE.test(rel)) continue;
    if (EXCLUDE_FILE_RE.test(rel)) continue;
    const p = join(ROOT, rel);
    try { if (statSync(p).size > TEXT_MAX_BYTES) continue; } catch { continue; }
    out.push(p);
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
  for (const p of listFiles()) {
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
    // ── 扫描面口径（2026-12-27）：残留只认**仓内已入库文件**（git ls-files）——
    //    未入库的本机产物（.local/ .tmp/ 之类）里的旧名不算「仓内残留」⇒ 不得报红；
    //    已入库文件里的旧名仍然必须报红（口径收紧不得把真命中一起放掉）。
    // 夹具：SCANFACE_LEGACY 这个旧名在 a.mjs / b.mjs 之间轮转制造「删除候选」窗口，
    // 另备一份**未入库**的 scratch/keep-old-token.txt 携带同一个旧名。
    put("lib/a.mjs", "export const SCANFACE_LEGACY = 1;\n");
    put("lib/b.mjs", "export const SCANFACE_LEGACY = 2;\n");
    git("add", "-A"); git("commit", "-m", "scan-face fixture base");
    // 窗口①：a.mjs 去掉旧名（造候选），b.mjs 仍持有旧名（已入库残留）⇒ 必须报红
    put("lib/a.mjs", "export const SCANFACE_NEW = 1;\n");
    git("add", "lib/a.mjs"); git("commit", "-m", "drop old token from a");
    r = gate();
    expect("已入库文件里的旧名 → 报红 → exit 1", r.status, 1);
    const outTracked = (r.stdout || "") + (r.stderr || "");
    cases.push(["已入库残留被点名（lib/b.mjs）", outTracked.includes("lib/b.mjs:"), outTracked.slice(0, 300)]);
    // 窗口②：b.mjs 也去掉旧名 ⇒ 已入库面无残留 ⇒ 绿（先建立「候选存在但无残留」的绿基线）
    put("lib/b.mjs", "export const SCANFACE_NEW = 2;\n");
    git("add", "lib/b.mjs"); git("commit", "-m", "drop old token from b");
    r = gate();
    expect("已入库面无残留 → exit 0", r.status, 0);
    // 窗口③：备一份**未入库**的 scratch 文件携带旧名，再制造一个删除候选窗口
    //   ⇒ 旧名只存在于本机未入库文件里 ⇒ 不得报红（旧口径会误报 exit 1）
    put("scratch/keep-old-token.txt", "过期残留 SCANFACE_LEGACY 留在这里\n");
    put("lib/b.mjs", "export const SCANFACE_LEGACY = 4;\n");
    git("add", "lib/b.mjs"); git("commit", "-m", "re-add old token to b");
    put("lib/b.mjs", "export const SCANFACE_NEW = 4;\n");
    git("add", "lib/b.mjs"); git("commit", "-m", "drop old token from b again");
    r = gate();
    expect("旧名只在未入库文件里 → 不算残留 → exit 0", r.status, 0);
    const outScratch = (r.stdout || "") + (r.stderr || "");
    cases.push(["未入库文件里的旧名不被点名", !outScratch.includes("scratch/keep-old-token.txt:"), outScratch.slice(0, 300)]);
    // 阳性注入：同一份文件一旦入库 ⇒ 旧名立刻被点名（证明上例是「未入库不算残留」而绿，
    // 不是「根本找不到残留」而绿 —— 口径收紧没有把真命中一起放掉）
    git("add", "-A"); git("commit", "-m", "commit the scratch file");
    put("lib/a.mjs", "export const SCANFACE_LEGACY = 5;\n");
    git("add", "lib/a.mjs"); git("commit", "-m", "re-add old token to a");
    put("lib/a.mjs", "export const SCANFACE_NEW = 5;\n");
    git("add", "lib/a.mjs"); git("commit", "-m", "drop old token from a again");
    r = gate();
    expect("同一文件入库后 → 旧名被点名 → exit 1", r.status, 1);
    const outNowTracked = (r.stdout || "") + (r.stderr || "");
    cases.push(["入库后旧名被点名（scratch/keep-old-token.txt）", outNowTracked.includes("scratch/keep-old-token.txt:"), outNowTracked.slice(0, 300)]);
    git("rm", "-q", "scratch/keep-old-token.txt");
    git("add", "-A"); git("commit", "-m", "remove scratch file");
    r = gate();
    expect("删除后 → exit 0", r.status, 0);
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
    // —— 子树迁移登记三例（出处：fork-boundary-split outfit-demo 外迁实测失效——
    //    删 132 文件的子树 → 3206 候选 / 258 个有命中 / 4106 处残留，旧路径残留 0）——
    // 夹具：live-skill 的通用代码词表 =「词表在其他技能正常存活」的残留源；mig-skill 三棵子树：
    // demo-sub（未登记删除）/ demo-sub2（登记后删除，干净）/ demo-sub3（登记后删除但旧路径命中）；
    // demo-sub2x 是与 demo-sub2 同串前缀的兄弟目录（登记不排除它——真包含边界）。
    put("skills/live-skill/lib/fs-utils.mjs", 'import { existsSync, readFileSync } from "node:fs";\nimport { join } from "node:path";\nexport const resolveVendorRoot = (root) => join(root, "node_modules");\nexport const collectAssetsSafe = (dir) => existsSync(dir) && readFileSync(dir);\n');
    put("skills/mig-skill/references/demo-sub/module.ts", 'import { existsSync, readFileSync } from "node:fs";\nconst vendorRoot = join(root, "node_modules");\nexport function collectAssets(type) {\n  return existsSync(vendorRoot) ? readFileSync(vendorRoot) : "";\n}\n');
    put("skills/mig-skill/references/demo-sub2/legacy.ts", 'import { existsSync } from "node:fs";\nconst legacyRoot = join(root, "node_modules");\nexport const isLegacyReady = () => existsSync(legacyRoot);\n');
    put("skills/mig-skill/references/demo-sub2x/unique.ts", 'export const uniqueSiblingToken = "x";\n');
    put("skills/mig-skill/references/demo-sub3/stale.ts", 'import { existsSync } from "node:fs";\nconst legacyFlag = "node_modules";\nexport const isStaleReady = () => existsSync(legacyFlag);\n');
    put("docs/refs.md", "# 参考\n\n- 详见 skills/mig-skill/references/demo-sub3/stale.ts。\n");
    git("add", "-A"); git("commit", "-m", "migration fixture");
    // 例②：未登记删子树 → 通用词表被判残留 → exit 1（阳性注入：证明门禁能失败）
    git("rm", "-r", "-q", "skills/mig-skill/references/demo-sub");
    git("add", "-A"); git("commit", "-m", "delete demo-sub without registration");
    r = gate();
    expect("未登记删子树 → exit 1（门禁能失败）", r.status, 1);
    const outMig1 = (r.stdout || "") + (r.stderr || "");
    cases.push(["未登记删除点名活词表残留（fs-utils.mjs）", outMig1.includes("fs-utils.mjs:"), outMig1.slice(0, 300)]);
    // 例③：登记 demo-sub3 后删除，但旧文件路径仍被 docs/refs.md 命中 → 旧路径检查不豁免 → 仍 exit 1
    put("scripts/gates/EXCEPTIONS.md", "# 例外\n\nmigrated-subtree: skills/mig-skill/references/demo-sub3 -> https://example.com/fork-repo\n");
    git("rm", "-r", "-q", "skills/mig-skill/references/demo-sub3");
    git("add", "-A"); git("commit", "-m", "register demo-sub3 migration, delete it, stale path ref remains");
    r = gate();
    expect("迁移路径下旧路径命中 → 仍 exit 1", r.status, 1);
    const outMig2 = (r.stdout || "") + (r.stderr || "");
    cases.push(["旧路径被点名（[path] stale.ts）", outMig2.includes("[path]") && outMig2.includes("stale.ts"), outMig2.slice(0, 300)]);
    // 例①：登记 demo-sub2 后删除（留迁移指针、无旧路径命中）→ exit 0；
    // 同窗口还删 demo-sub2x/unique.ts——同串前缀但不排除（真包含），排除计数应为 1
    put("scripts/gates/EXCEPTIONS.md", "# 例外\n\nmigrated-subtree: skills/mig-skill/references/demo-sub3 -> https://example.com/fork-repo\nmigrated-subtree: skills/mig-skill/references/demo-sub2 -> https://example.com/fork-repo\n");
    put("skills/mig-skill/references/migration-pointer.md", "# 迁移指针\n\n- skills/mig-skill/references/demo-sub2 子树已整除外迁至 https://example.com/fork-repo。\n");
    git("rm", "-r", "-q", "skills/mig-skill/references/demo-sub2");
    git("rm", "-q", "skills/mig-skill/references/demo-sub2x/unique.ts");
    git("add", "-A"); git("commit", "-m", "register demo-sub2 migration, delete with pointer (sibling dir stays candidate)");
    r = gate();
    expect("登记后删子树 → exit 0", r.status, 0);
    const outMig3 = (r.stdout || "") + (r.stderr || "");
    cases.push(["兄弟目录同串前缀不排除（排除文件=1）", outMig3.includes("子树迁移排除文件 1"), outMig3.slice(0, 300)]);
    // 例④⑤（2026-12-22 quotePath 修复配套）：非 ASCII 路径夹具——修复前 git 引号+八进制转义
    // 使 --- a/ 解析出坏路径（登记恒 false → 中文子树 token 泄成候选）与 name-status 旧路径
    // 转义串（残留扫描恒打不中 → 旧路径检查假绿）双向失真；修复后两向必须真实工作（④绿⑤红）。
    put("skills/mig-skill/references/中文目录/旧脚本.py", "import { existsSync } from \"node:fs\";\nexport const zhLegacyToken = () => existsSync(\"x\");\n");
    put("skills/mig-skill/references/zh-extra.txt", "export const zhExtraUniqueToken123 = 1;\n");
    git("add", "-A"); git("commit", "-m", "non-ascii fixture");
    // 例④：登记中文子树后整删（未登记的 zh-extra 同窗删除，保候选 ≥1 以打印排除计数）→ exit 0
    put("scripts/gates/EXCEPTIONS.md", "# 例外\n\nmigrated-subtree: skills/mig-skill/references/demo-sub3 -> https://example.com/fork-repo\nmigrated-subtree: skills/mig-skill/references/demo-sub2 -> https://example.com/fork-repo\nmigrated-subtree: skills/mig-skill/references/中文目录 -> https://example.com/fork-repo\n");
    git("rm", "-r", "-q", "skills/mig-skill/references/中文目录");
    git("rm", "-q", "skills/mig-skill/references/zh-extra.txt");
    git("add", "-A"); git("commit", "-m", "register zh subtree migration, delete it");
    r = gate();
    expect("登记后删非 ASCII 子树 → exit 0", r.status, 0);
    const outZh1 = (r.stdout || "") + (r.stderr || "");
    cases.push(["非 ASCII 子树迁移排除生效（排除文件=1）", outZh1.includes("子树迁移排除文件 1"), outZh1.slice(0, 300)]);
    // 例⑤：另一棵中文子树删除，但旧路径在删除前已被 docs 引用 → 旧路径检查对非 ASCII 照常报红
    put("skills/mig-skill/references/中文目录2/旧脚本.py", "export const zhTwoToken = 2;\n");
    put("docs/zh-refs.md", "# 参考\n\n- 详见 skills/mig-skill/references/中文目录2/旧脚本.py。\n");
    git("add", "-A"); git("commit", "-m", "zh2 fixture with stale-prone doc reference");
    put("scripts/gates/EXCEPTIONS.md", "# 例外\n\nmigrated-subtree: skills/mig-skill/references/demo-sub3 -> https://example.com/fork-repo\nmigrated-subtree: skills/mig-skill/references/demo-sub2 -> https://example.com/fork-repo\nmigrated-subtree: skills/mig-skill/references/中文目录 -> https://example.com/fork-repo\nmigrated-subtree: skills/mig-skill/references/中文目录2 -> https://example.com/fork-repo\n");
    git("rm", "-r", "-q", "skills/mig-skill/references/中文目录2");
    git("add", "-A"); git("commit", "-m", "register zh2 subtree migration, delete it, stale path ref remains");
    r = gate();
    expect("旧非 ASCII 路径命中 → exit 1", r.status, 1);
    const outZh2 = (r.stdout || "") + (r.stderr || "");
    cases.push(["旧非 ASCII 路径被点名（旧脚本.py）", outZh2.includes("旧脚本.py"), outZh2.slice(0, 300)]);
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
  const exc = readExceptions();
  if (exc.skip) {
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
  const cand = collectCandidates(range, exc.migratedSubtrees);
  if (cand.fatal) {
    console.error(`环境错误 ${GATE_ID}：${cand.fatal}`);
    process.exit(2);
  }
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
  const residuals = findResiduals(candidates, cand.addedTokens, exc.exemptTokens);
  if (residuals.length > baseline) {
    console.error(`违规 ${GATE_ID}：窗口 ${range} 内删除/改名的旧名在仓内仍有 ${residuals.length} 处残留（baseline=${baseline}）——同步引用面，或按 EXCEPTIONS 协议登记（单 token 用 except-rename-sync；整子树外迁用 migrated-subtree）`);
    for (const v of residuals.slice(0, 40)) console.error(`  ${v.file}:${v.line}  [${v.kind}] ${v.needle}  ${v.text}`);
    if (residuals.length > 40) console.error(`  … 其余 ${residuals.length - 40} 处略`);
    process.exit(1);
  }
  console.log(`PASS ${GATE_ID}：候选 ${candidates.length} 个，残留 current=${residuals.length} baseline=${baseline}${cand.excludedFiles ? `，子树迁移排除文件 ${cand.excludedFiles}` : ""}（窗口 ${range}）`);
  process.exit(0);
}

// 直接执行才跑整门；被 exceptions-fresh.mjs import（拿 EXCLUDE 正则）时绝不误触发。
// 用 argv[1] 归一路径后缀判定（不比 import.meta.url——大小写/符号链接免疫，同 exceptions-fresh.mjs）。
const invoked = process.argv[1] ? resolve(process.argv[1]).replace(/\\/g, "/").toLowerCase() : "";
if (invoked.endsWith("/scripts/gates/rename-sync.mjs")) {
  main();
}
