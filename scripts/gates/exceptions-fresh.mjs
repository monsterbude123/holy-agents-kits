// reuse-check: node:fs node:path node:child_process
// scripts/gates/exceptions-fresh.mjs — 门禁例外登记的「新鲜度」门禁（gate-exceptions-fresh）
//
// 缘起：scripts/gates/EXCEPTIONS.md 是仓内门禁例外的唯一登记处，条目逐个手工加、
// 加完没人回查 ⇒ 登记的 token 可能早已在仓内消失（豁免变成纯噪音，把真·死引用淹没）。
// 本门把「登记条目 ↔ 实际命中」的对应关系做成机器可判定的契约：登记与实况不符 ⇒ 报红。
//
// 口径（与消费方一致，不自造匹配方式）：
//   - except-rename-sync: <token>  —— 消费方 scripts/gates/rename-sync.mjs。残留扫描是
//     **子串匹配**（text.indexOf(needle)）。扫描面 = **仓内已入库文件**（git ls-files）
//     再去掉 node_modules/.git/.tasks/.zwork/.zcode/.v2c/dist/vendor/review-reports 与
//     CHANGELOG*/package-lock.json（排除项与 rename-sync.mjs 的 EXCLUDE 正则同口径）。
//     登记表自身（scripts/gates/EXCEPTIONS.md）**不计命中**——登记行必然含 token，
//     计进去则「是否失效」恒为假。
//     「仓内」取 git ls-files 而非整个工作树：未入库的本地草稿（.tmp/ 等）不是仓内
//     内容，计进去会让命中数随本机临时文件漂移（实测把红证据日志放进 .tmp/ 就抬高了
//     全部 token 的命中数，门禁变随机红绿）。
//   - except-dead-refs: <token>    —— 消费方 skills/vibe-coding-standards/templates/
//     check-dead-refs.sh。例外按 **token 全等** 匹配；命中条件 = 该 token 作为
//     「反引号 token / markdown 链接目标」出现在被扫描的规则文件里（样本集由
//     scripts/gates/standards.json 的 dead_refs.link_globs / tick_globs 驱动），
//     且按 judge_token 的定位规则在**仓内已入库内容**里定位不到（定位得到 ⇒
//     不会被判死引用 ⇒ 豁免无效）。
//     **样本集本身**也按「仓内已入库」（git ls-files）取，不按磁盘 glob 取：
//     未入库的本地草稿（.tmp/ 里的证据日志、随手写的 rules/*.md）一旦命中 glob，
//     就能让「有没有该引用」的结论从红翻绿 ⇒ 同一 commit 在「本机有没有草稿」的
//     机器上结论相反 ⇒ 门禁结论随机器漂移（D7）。不在 git 仓内时退化为工作树
//     口径，并在 notes 里显式标注「退化口径」。
//     「豁免是否还有用」的探针取**同一口径**（仓内已入库 = git ls-files），不看本机
//     磁盘。理由：例外登记承载的正是「本机生成、**不入库**」的路径约定（典型
//     `.agents/.env`）——它只在「这台机器没有那个文件」时才有意义。按磁盘探针 ⇒
//     同一 commit 在「有该文件」与「无该文件」的机器上结论相反（有 ⇒ 误报「豁免
//     无效」假红；无 ⇒ 绿），门禁结论随机器漂移 = 判据自己漏检自己。定位口径 =
//     已入库的文件或目录（git ls-files 的路径 + 其祖先目录）。口径换掉不豁免判红
//     能力：token 已在仓内已入库内容里可定位 ⇒ 仍报 exc.dead-refs。
//   - migrated-subtree: <路径> -> <目标> —— 消费方 rename-sync.mjs（真包含边界）。
//     登记成立的前提 = 迁移内容确实已不在仓内（否则排除逻辑打在被删内容上，
//     是错的）+ 迁移留下了指针文件（迁移必须留指针）。
//
// 判据（全部指向可观测事实，不指向「工作还没做完」）：
//   1. 每条登记上方必须紧邻一段注释，含三段：登记原因 / 命中情况 / 出处（file:line）。
//      缺任一段 ⇒ 报红（exc.format）——出处与命中口径是登记的最小完整证据。
//   2. 登记声称的命中数 > 实测命中数 ⇒ 报红（exc.drift，登记滞后于实况）；
//      实测 > 登记声称 ⇒ 只打印提示、不报红（无关改动不该让每条登记都红）。
//   3. 实测命中数 = 0 ⇒ 报红（exc.stale，登记已失效——豁免再也压不住任何残留）。
//   4. except-dead-refs：仓内已无该路径型引用、或该路径在**仓内已入库内容**里能定位
//      ⇒ 报红（exc.dead-refs）——check-dead-refs 不会再命中它，豁免无效。
//      「能定位」按已入库口径判（git ls-files），不看本机磁盘——否则结论随机器而变。
//   5. migrated-subtree：迁移内容回到仓内、或指针缺失 ⇒ 报红（exc.migrated）。
//   6. 出处里的 file:line 指向的文件必须还在（exc.source）——出处漂移 = 登记失据。
//
// 退出码：0 通过 / 1 有违规 / 2 用法或环境错误。
//   --json = 报告模式（恒 0 退出，供机读断言消费）；默认 = 门禁模式，按结果退出。
// 自测：node scripts/gates/exceptions-fresh.mjs --self-test
//   ——临时夹具造「登记了但 0 命中」（必须红）/「有命中且合理」（必须绿）/「声称数比
//   实测多」（必须红）/「子树内容回到仓内」（必须红）/「缺注释段」（必须红）。
//
// 已知边界：本门只判「登记 ↔ 实况」的一致性，不判「登记的理由对不对」——A/B/C 性质
// 是语义判断，由人工写进注释，本门只校验该性质被写下来了（性质字段必须存在）。

import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, relative, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const GATE_ID = "gate-exceptions-fresh";
const ROOT = process.cwd();
const REGISTRY_REL = "scripts/gates/EXCEPTIONS.md";
const STANDARDS_REL = "scripts/gates/standards.json";
const DEAD_REFS_SCRIPT_REL = "skills/vibe-coding-standards/templates/check-dead-refs.sh";

// 扫描面排除口径：与 rename-sync.mjs 的 EXCLUDE_DIR_RE / EXCLUDE_FILE_RE 同源。
const EXCLUDE_DIR_RE = /(?:^|[/\\])(node_modules|\.git|\.tasks|\.zwork|\.zcode|\.v2c|dist|vendor|review-reports)(?:[/\\]|$)/;
const EXCLUDE_FILE_RE = /(?:^|[/\\])(CHANGELOG[^/\\]*|package-lock\.json)$/;
const TEXT_MAX_BYTES = 2 * 1024 * 1024;

// ── 通用工具 ──────────────────────────────────────────────────────────────

function listFiles(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (EXCLUDE_DIR_RE.test(p)) continue;
      listFiles(p, out);
    } else {
      if (EXCLUDE_FILE_RE.test(p)) continue;
      try { if (statSync(p).size > TEXT_MAX_BYTES) continue; } catch { continue; }
      out.push(p);
    }
  }
  return out;
}

const slash = (p) => String(p || "").replace(/\\/g, "/");

/** 绝对路径 → 仓根相对路径（统一分隔符、去掉 ./ 前缀）。 */
const relOf = (root, abs) => {
  let rel = slash(relative(root, abs));
  while (rel.startsWith("./")) rel = rel.slice(2);
  return rel;
};

/** 工作树文件清单（含相对路径 + 文本），登记表本身单列（不计命中）。 */
export function loadWorktree(root) {
  const files = [];
  for (const p of listFiles(root)) {
    const rel = slash(relative(root, p));
    let text;
    try {
      text = readFileSync(p, "utf8");
      if (text.includes("\u0000")) continue;
    } catch { continue; }
    files.push({ rel, abs: p, text });
  }
  return files;
}

/**
 * 仓内已入库文件的相对路径集合（git ls-files；**不做**排除过滤——路径定位要用全量）。
 * 不在 git 仓内时返回 null，调用方退化为别的口径。
 */
export function trackedFiles(root) {
  const r = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) return null;
  const set = new Set();
  for (const line of String(r.stdout || "").split(/\r?\n/)) {
    if (!line) continue;
    set.add(slash(line));
  }
  return set;
}

/**
 * 已入库路径的祖先目录集合（.agents/skills/x.md ⇒ {".agents", ".agents/skills"}）。
 * 「仓内可定位」必须含目录：token 可能指向一个目录（如 skills/foo/）。
 */
export function trackedDirs(files) {
  const dirs = new Set();
  for (const f of files) {
    const segs = f.split("/");
    for (let i = 1; i < segs.length; i++) dirs.add(segs.slice(0, i).join("/"));
  }
  return dirs;
}

/**
 * 仓内可定位判定器（**生产口径**）：只看已入库内容（git ls-files）。
 *
 * 为什么不用磁盘口径：例外登记承载的正是「本机生成、**不入库**」的路径约定
 * （典型 `.agents/.env`）——它只在「这台机器没有那个文件」时才有意义。按磁盘探针
 * ⇒ 同一 commit 在有/无该文件的机器上结论相反（假红 / 假绿），门禁结论随机器漂移
 * = 判据自己漏检自己（与本文件头注 §「仓内」取 git ls-files 同一条原则）。
 */
export function repoLocator(root) {
  const files = trackedFiles(root);
  if (!files) return null;
  const dirs = trackedDirs(files);
  return {
    kind: "repo",
    hasPath: (rel) => files.has(rel) || dirs.has(rel),
    hasDir: (rel) => dirs.has(rel),
  };
}

/**
 * 磁盘口径判定器：只在「不在 git 仓内」时退化用（夹具目录没有 .git），
 * 也是「例外必要性探针」变异注入的对照口径——用它换回 repoLocator 即复现旧缺陷。
 */
export function diskLocator(root) {
  return {
    kind: "disk",
    hasPath: (rel) => existsSync(join(root, rel)),
    hasDir: (rel) => isDirectory(join(root, rel)),
  };
}

/**
 * 仓内已入库文件的相对路径集合（git ls-files）。
 * 「仓内」口径 = 版本库里有的内容：未入库的本地草稿（.tmp/ .local/ 等）不算仓内，
 * 否则命中计数会随本机随手写的临时文件漂移（实测：把红证据日志放 .tmp/ 就把
 * 每个 token 的命中数抬高了，门禁变成随机红绿）。不在 git 仓内时返回 null，
 * 调用方退化为工作树扫描（夹具目录没有 .git 时用得上）。
 */
export function trackedRels(root) {
  const all = trackedFiles(root);
  if (!all) return null;
  const set = new Set();
  for (const rel of all) {
    if (EXCLUDE_DIR_RE.test(rel)) continue;
    if (EXCLUDE_FILE_RE.test(rel)) continue;
    set.add(rel);
  }
  return set;
}

/** 子串口径的命中统计（消费方 rename-sync.mjs 的残留扫描同口径）。 */
export function scanSubstringHits(files, token, { skipRel = null } = {}) {
  const hitFiles = new Set();
  let occurrences = 0;
  const samples = [];
  for (const f of files) {
    if (skipRel && f.rel === skipRel) continue;
    if (!f.text.includes(token)) continue;
    hitFiles.add(f.rel);
    const lines = f.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const n = lines[i].split(token).length - 1;
      if (n > 0) {
        occurrences += n;
        if (samples.length < 6) samples.push({ file: f.rel, line: i + 1, text: lines[i].trim().slice(0, 100) });
      }
    }
  }
  return { fileCount: hitFiles.size, occurrences, files: [...hitFiles], samples };
}

// ── 登记表解析 ────────────────────────────────────────────────────────────

const RE_RENAME = /^except-rename-sync:\s*(\S+)\s*$/;
const RE_DEAD = /^except-dead-refs:\s*(\S+)\s*$/;
const RE_MIGRATED = /^migrated-subtree:\s*(\S+)\s*->\s*(\S.*)$/;
const RE_GATE_SKIP = /^gate-([^\s]+)([^0-9]|$)/;

/** 取登记行正上方紧邻的连续注释块（以 # 开头的行）。 */
function commentBlockAbove(lines, idx) {
  const block = [];
  for (let i = idx - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (t.startsWith("#")) block.unshift(t.replace(/^#\s?/, ""));
    else break;
  }
  return block;
}

const RE_REASON = /^登记原因：/;
const RE_HITS_TOKEN = /^命中情况：命中文件\s*(\d+)\s*\/\s*命中处数\s*(\d+)\s*[；;]\s*性质\s*([ABC])\s*[：:]/;
const RE_HITS_MIGRATED = /^命中情况：指针文件\s*(\d+)\s*\/\s*迁移内容文件\s*(\d+)\s*[；;]\s*性质\s*([ABC])\s*[：:]/;
const RE_SOURCE = /^出处：/;
const RE_FILELINE = /([^\s，。、；（）()【】：]+):(\d+)/g;

/** 解析 EXCEPTIONS.md：登记条目 + 各自上方注释块的解析结果。 */
export function parseRegistry(text) {
  const lines = text.split(/\r?\n/);
  const entries = [];
  const gateSkips = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*#/.test(line)) continue;
    let m = line.match(RE_RENAME);
    if (m) { entries.push(mkEntry("rename-sync", { token: m[1] }, lines, i)); continue; }
    m = line.match(RE_DEAD);
    if (m) { entries.push(mkEntry("dead-refs", { token: m[1] }, lines, i)); continue; }
    m = line.match(RE_MIGRATED);
    if (m) { entries.push(mkEntry("migrated-subtree", { path: slash(m[1]), target: m[2].trim() }, lines, i)); continue; }
    m = line.match(RE_GATE_SKIP);
    if (m) gateSkips.push({ id: m[1], line: i + 1, raw: line.trim() });
  }
  return { entries, gateSkips, lines };
}

function mkEntry(kind, data, lines, idx) {
  const block = commentBlockAbove(lines, idx);
  const reason = block.find((b) => RE_REASON.test(b)) || null;
  const hitLine = block.find((b) => RE_HITS_TOKEN.test(b) || RE_HITS_MIGRATED.test(b)) || null;
  const sourceLine = block.find((b) => RE_SOURCE.test(b)) || null;
  const claimed = { files: null, occurrences: null, cls: null };
  let mt = hitLine && hitLine.match(RE_HITS_TOKEN);
  if (mt) { claimed.files = Number(mt[1]); claimed.occurrences = Number(mt[2]); claimed.cls = mt[3]; }
  else {
    mt = hitLine && hitLine.match(RE_HITS_MIGRATED);
    if (mt) { claimed.files = Number(mt[1]); claimed.occurrences = Number(mt[2]); claimed.cls = mt[3]; }
  }
  const sources = [];
  if (sourceLine) {
    for (const sm of sourceLine.replace(/^出处：/, "").matchAll(RE_FILELINE)) {
      sources.push({ path: sm[1], line: Number(sm[2]) });
    }
  }
  return {
    kind, ...data, line: idx + 1, raw: lines[idx].trim(),
    block, reason, hitLine, sourceLine, claimed, sources,
    hasReason: Boolean(reason), hasHits: Boolean(hitLine), hasSources: Boolean(sourceLine),
  };
}

// ── dead-refs 侧：样本集 / 引用抽取 / 定位判定 ────────────────────────────

/** 迷你 glob：`*`（段内任意字符，不跨 `/`）与 `?`（单字符），够 standards.json 的样本集用。 */
function globToRe(pat) {
  const segs = pat.split("/");
  const re = segs.map((s) => {
    let out = "";
    for (const ch of s) {
      if (ch === "*") out += "[^/]*";
      else if (ch === "?") out += "[^/]";
      else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return out;
  }).join("/");
  return new RegExp("^" + re + "$");
}

/**
 * 在给定的相对路径集合上做 glob 匹配（**唯一一份匹配实现**）。
 * 样本集可以是「仓内已入库」或「工作树磁盘」两种口径，匹配逻辑不许分叉。
 */
export function matchGlobsIn(rels, patterns) {
  const list = rels instanceof Set ? [...rels] : [...(rels || [])];
  const res = [];
  const seen = new Set();
  for (const pat of patterns || []) {
    const re = globToRe(pat);
    for (const rel of list) {
      if (!re.test(rel)) continue;
      if (seen.has(rel)) continue;
      seen.add(rel);
      res.push(rel);
    }
  }
  return res.sort();
}

/**
 * 退化口径：样本集按工作树磁盘扫描取（不在 git 仓内时用）。
 * 生产口径走 sampleUniverse（仓内已入库）——见那里的理由。
 */
export function matchGlobs(root, patterns) {
  const rels = new Set();
  for (const f of listFiles(root)) rels.add(slash(relative(root, f)));
  return matchGlobsIn(rels, patterns);
}

/**
 * 样本集口径 = **仓内已入库**（git ls-files），与命中定位同一条原则。
 *
 * 为什么样本集也必须按已入库取（D7）：「豁免还有没有用」要回答的是
 * 「这台机器上没有那些**未入库**的本地草稿时，结论是什么」。若样本集按磁盘 glob 取，
 * 一个未入库的本地草稿只要命中 glob，就能让结论从红翻绿 ⇒ 同一 commit 在
 * 「有没有随手写的草稿」的机器上结论相反 ⇒ 门禁结论随机器漂移（判据自己漏检自己）。
 *
 * 不在 git 仓内时退化为工作树口径（夹具目录没有 .git），caliber 字段显式标注「退化口径」。
 */
export function sampleUniverse(root, files) {
  const trackedRelsSet = trackedRels(root);
  if (trackedRelsSet) return { rels: trackedRelsSet, caliber: "repo" };
  const rels = new Set();
  for (const f of files || []) rels.add(f.rel);
  return { rels, caliber: "disk" };
}

/**
 * 反引号 token + markdown 链接目标（镜像 check-dead-refs.sh 的 awk 抽取）。
 * 返回 [{ token, line, kind }]；kind = TICK | LINK。
 */
export function extractRefTokens(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("](")) {
      let rest = line;
      let guard = 0;
      for (;;) {
        const at = rest.indexOf("](");
        if (at === -1 || guard++ > 500) break;
        const rest2 = rest.slice(at + 2);
        const close = rest2.indexOf(")");
        if (close === -1) break;
        let seg = rest2.slice(0, close);
        rest = rest2.slice(close + 1);
        seg = seg.replace(/^</, "").replace(/>$/, "");
        seg = seg.replace(/[\s].*$/, "");
        seg = seg.replace(/#.*$/, "");
        if (seg) out.push({ token: seg, line: i + 1, kind: "LINK" });
      }
    }
    if (line.includes("`")) {
      let rest = line;
      let guard = 0;
      for (;;) {
        const at = rest.indexOf("`");
        if (at === -1 || guard++ > 500) break;
        const rest2 = rest.slice(at + 1);
        const close = rest2.indexOf("`");
        if (close === -1) break;
        const seg = rest2.slice(0, close);
        rest = rest2.slice(close + 1);
        if (seg) out.push({ token: seg.replace(/[，。；：、,.]+$/, ""), line: i + 1, kind: "TICK" });
      }
    }
  }
  return out;
}

/** check-dead-refs.sh 的 is_excluded_token 镜像：命中即「不是本仓文件」→ 不判死引用。 */
function isExcludedToken(t) {
  if (!t) return true;
  if (t.includes("..") && !t.startsWith("../")) return true;
  if (t.startsWith("/")) return true;
  if (/^[A-Za-z]:/.test(t)) return true;
  if (/:\/\//.test(t) || t.startsWith("mailto:") || t.startsWith("tel:")) return true;
  if (/[*?<>${}|()#]/.test(t)) return true;
  if (/[\s"'`]/.test(t) || t.includes("--")) return true;
  if (t.startsWith("~")) return true;
  return false;
}

/** check-dead-refs.sh 的 is_link_target 镜像：像路径（含 / 或带扩展名）才判。 */
function isLinkTarget(t) {
  return t.includes("/") || t.includes(".");
}

/** 目录判定（bash 的 `[ -d ]`）：文件同名不算目录。 */
function isDirectory(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

/** check-dead-refs.sh 的 context_root 镜像：所在技能目录；根级文件则仓根。 */
export function contextRootOf(rel) {
  const m = rel.match(/^skills\/([^/]+)\//);
  if (m) return `skills/${m[1]}`;
  const m2 = rel.match(/^\.agents\/skills\/([^/]+)\//);
  if (m2) return `.agents/skills/${m2[1]}`;
  return ".";
}

const SKIP_LINE_RE = /(本仓不存在|外部约定|源仓库|下游仓库|若项目有|若存在|若有|例如|示例|e\.g\.|Claude Code|Trae|Codex|Copilot|Cursor)/;

/** tracked basename 集合（check-dead-refs.sh 的 TRACKED_BASES 口径：NF>1 的 basename）。 */
export function trackedBasenames(root) {
  const all = trackedFiles(root);
  const set = new Set();
  if (!all) return set;
  for (const rel of all) {
    const segs = rel.split("/");
    if (segs.length > 1) set.add(segs[segs.length - 1]);
  }
  return set;
}

/**
 * judge_token 镜像：判定某 token 在某文件某处是否会被判成「死引用」。
 * 返回 { judged: bool, alive: bool, reason: string }。
 *
 * 定位口径由 locator 决定（生产 = repoLocator：仓内已入库 = git ls-files）。
 * check-dead-refs.sh 的定位三步（相对文件目录 / 仓根 / .agents/skills）与首段目录
 * 存在性检查都在这里镜像，但**存在性一律按仓内已入库判**：门禁要回答的是
 * 「这台机器没有那个文件时，check-dead-refs 会不会判它死引用」，答的是仓内事实，
 * 不是本机磁盘快照。
 */
export function judgeDeadRef(root, token, fileRel, kind, ctxBases, locator = diskLocator(root)) {
  if (!token) return { judged: false, alive: false, reason: "空 token" };
  if (isExcludedToken(token)) return { judged: false, alive: false, reason: "is_excluded_token 排除（非本仓路径形态）" };
  if (kind === "TICK") {
    if (!token.includes("/")) return { judged: false, alive: false, reason: "反引号 token 非路径型（无 /）" };
    const last = token.slice(token.lastIndexOf("/") + 1);
    if (!last.includes(".")) {
      if (!token.endsWith("/")) return { judged: false, alive: false, reason: "反引号 token 末段无扩展名且无尾 /" };
    }
    const first = token.slice(0, token.indexOf("/"));
    const ctx = contextRootOf(fileRel);
    // check-dead-refs.sh: `[ -d "$ctx/$first" ]`——同形，但按仓内已入库判
    if (!locator.hasDir(ctx === "." ? first : `${ctx}/${first}`)) {
      return { judged: false, alive: false, reason: `首段 ${first} 不是上下文根 ${ctx} 下已存在的目录` };
    }
  }
  if (kind === "LINK" && !isLinkTarget(token)) {
    return { judged: false, alive: false, reason: "链接目标不像路径" };
  }
  const dir = dirname(fileRel) === "." ? "." : dirname(fileRel);
  if (locator.hasPath(relOf(root, join(root, dir, token)))) return { judged: true, alive: true, reason: `相对文件目录可定位（${dir}/${token}）` };
  if (locator.hasPath(relOf(root, join(root, token)))) return { judged: true, alive: true, reason: `仓根可定位（${token}）` };
  if (locator.hasPath(relOf(root, join(root, ".agents", "skills", token)))) return { judged: true, alive: true, reason: `.agents/skills/${token} 可定位` };
  if (kind === "TICK") {
    const base = token.slice(token.lastIndexOf("/") + 1);
    if (ctxBases && ctxBases.has(base)) return { judged: true, alive: true, reason: `git 里存在同名路径（${base}）` };
  }
  return { judged: true, alive: false, reason: "仓内定位不到" };
}

// ── 主检查 ────────────────────────────────────────────────────────────────

/**
 * 核心判定。返回 { ok, issues[], notes[] }。
 * issues：{ code, file, line, message }，任一非空 ⇒ 报红。
 */
export function checkRegistry(root, opts = {}) {
  const registryPath = join(root, REGISTRY_REL);
  const issues = [];
  const notes = [];
  const push = (code, line, message) => issues.push({ code, file: REGISTRY_REL, line, message });

  if (!existsSync(registryPath)) {
    push("exc.missing", 0, `登记表不存在（${REGISTRY_REL}）——无法核对例外`);
    return { ok: false, issues, notes };
  }
  const regText = readFileSync(registryPath, "utf8");
  const { entries, gateSkips } = parseRegistry(regText);
  if (!entries.length) {
    push("exc.empty", 0, "登记表里没有任何登记条目——门禁例外唯一登记处失效");
    return { ok: false, issues, notes };
  }

  const worktree = loadWorktree(root);
  const tracked = trackedRels(root);
  if (!tracked) {
    notes.push("不在 git 仓内（git ls-files 不可用）——命中扫描与**样本集**都退化为工作树口径（退化口径）");
  }
  // 仓内口径 = 已入库文件（git ls-files）；不在 git 仓内时退化为整个工作树（夹具用）。
  const scanFiles = tracked ? worktree.filter((f) => tracked.has(f.rel)) : worktree;
  // 样本集口径：同样是「仓内已入库」——未入库的本地草稿不进样本集（D7：
  // 否则一个没入库的草稿就能让结论从红翻绿 ⇒ 结论随机器状态漂移）。
  const universe = sampleUniverse(root, worktree);
  const standards = readStandards(root);
  const ctxBases = trackedBasenames(root);
  // 例外必要性探针的定位口径：仓内已入库（git ls-files），不看本机磁盘——
  // 否则「这台机器有没有那个本机生成的文件」会改写门禁结论（假红 / 假绿）。
  // 不在 git 仓内时退化为磁盘口径（夹具目录没有 .git）。
  const locator = repoLocator(root) || diskLocator(root);

  for (const e of entries) {
    // ── 判据 1：三段注释（登记原因 / 命中情况 / 出处）齐全 ──
    if (!e.hasReason) push("exc.format", e.line, `缺「登记原因：」注释段（${e.raw}）`);
    if (!e.hasHits) push("exc.format", e.line, `缺「命中情况：」注释段（${e.raw}）`);
    if (!e.hasSources) push("exc.format", e.line, `缺「出处：」注释段（${e.raw}）`);
    if (e.hasSources && e.sources.length === 0) {
      push("exc.format", e.line, `「出处：」段里没有 file:line（${e.raw}）`);
    }
    for (const s of e.sources) {
      if (!existsSync(join(root, s.path))) {
        push("exc.source", e.line, `出处文件已不在仓内：${s.path}:${s.line}（${e.raw}）`);
      }
    }
    if (!e.hasReason || !e.hasHits || !e.hasSources) continue; // 格式不过，后续数值比对无意义

    if (e.kind === "rename-sync") {
      // ── 判据 2/3：子串口径实测命中 vs 登记声称 ──
      const hit = scanSubstringHits(scanFiles, e.token, { skipRel: REGISTRY_REL });
      if (hit.occurrences === 0) {
        push("exc.stale", e.line,
          `登记失效：except-rename-sync: ${e.token} 在仓内 0 命中（子串口径，扫描面已排除登记表本身）——豁免再也压不住任何残留，删掉该行`);
      } else {
        if (e.claimed.occurrences > hit.occurrences) {
          push("exc.drift", e.line,
            `登记与实况不符：except-rename-sync: ${e.token} 登记声称命中处数 ${e.claimed.occurrences}，实测 ${hit.occurrences}（${hit.fileCount} 文件）——登记滞后于实况`);
        }
        if (e.claimed.files > hit.fileCount) {
          push("exc.drift", e.line,
            `登记与实况不符：except-rename-sync: ${e.token} 登记声称命中文件数 ${e.claimed.files}，实测 ${hit.fileCount}`);
        }
        if (hit.occurrences > e.claimed.occurrences) {
          notes.push(`${e.token}：实测命中 ${hit.fileCount} 文件 / ${hit.occurrences} 处（登记声称 ${e.claimed.files} / ${e.claimed.occurrences}）——命中面增长，不报红`);
        }
      }
    } else if (e.kind === "dead-refs") {
      // ── 判据 4：豁免是否仍然承重（check-dead-refs 还会不会命中它）──
      const refs = deadRefReferences(root, worktree, standards, e.token, ctxBases, locator, universe);
      if (refs.total === 0) {
        push("exc.dead-refs", e.line,
          `豁免无效：except-dead-refs: ${e.token} 在被扫描的规则文件里已无该路径型引用（check-dead-refs 不会再命中它）——删掉该行`);
      } else {
        const alive = refs.alive[0];
        if (alive) {
          const where = locator.kind === "repo" ? "仓内已入库内容" : "本机磁盘（非 git 仓内的退化口径）";
          push("exc.dead-refs", e.line,
            `豁免无效：except-dead-refs: ${e.token} 在${where}里可定位（${alive.reason}）——check-dead-refs 不会判它死引用，豁免用不上`);
        }
        if (e.claimed.occurrences > refs.total) {
          push("exc.drift", e.line,
            `登记与实况不符：except-dead-refs: ${e.token} 登记声称命中处数 ${e.claimed.occurrences}，实测 ${refs.total}`);
        }
        if (e.claimed.files > refs.fileCount) {
          push("exc.drift", e.line,
            `登记与实况不符：except-dead-refs: ${e.token} 登记声称命中文件数 ${e.claimed.files}，实测 ${refs.fileCount}`);
        }
        if (refs.total > e.claimed.occurrences) {
          notes.push(`${e.token}：实测 dead-refs 引用 ${refs.fileCount} 文件 / ${refs.total} 处（登记声称 ${e.claimed.files} / ${e.claimed.occurrences}）——增长，不报红`);
        }
      }
    } else if (e.kind === "migrated-subtree") {
      // ── 判据 5：迁移内容确实已不在仓内 + 指针还在 ──
      const under = scanFiles.filter((f) => f.rel === e.path || f.rel.startsWith(e.path + "/"));
      const pointers = under.filter((f) => f.text.includes(e.path));
      const content = under.filter((f) => !f.text.includes(e.path));
      if (content.length > 0) {
        push("exc.migrated", e.line,
          `登记失效：migrated-subtree: ${e.path} 之下已有 ${content.length} 个非指针文件（${content.slice(0, 3).map((c) => c.rel).join(", ")}）——迁移内容回到仓内，排除逻辑会打错对象`);
      }
      if (under.length === 0) {
        push("exc.migrated", e.line,
          `登记失效：migrated-subtree: ${e.path} 之下已无任何文件——迁移指针缺失（迁移必须留指针）`);
      } else if (pointers.length === 0) {
        push("exc.migrated", e.line,
          `登记失效：migrated-subtree: ${e.path} 之下有 ${under.length} 个文件但都不是指针（内容未提及该路径）——迁移未留指针`);
      } else {
        if (e.claimed.files > pointers.length) {
          push("exc.drift", e.line,
            `登记与实况不符：migrated-subtree: ${e.path} 登记声称指针文件 ${e.claimed.files} 个，实测 ${pointers.length} 个`);
        }
        if (e.claimed.occurrences > content.length) {
          push("exc.drift", e.line,
            `登记与实况不符：migrated-subtree: ${e.path} 登记声称迁移内容文件 ${e.claimed.occurrences} 个，实测 ${content.length} 个`);
        }
      }
      if (!targetConsistent(e.target, under)) {
        push("exc.migrated", e.line,
          `登记与实况不符：migrated-subtree: ${e.path} 的目标说明「${e.target}」在指针文件里找不到对应表述`);
      }
    }
  }

  // 跨形态漏网：except-rename-sync 的 token 若也是路径型，会被 check-dead-refs.sh 的
  // `^except-[^:]*:` 一并收进例外集合 —— 顺手核对，避免 rename-sync 侧的登记悄悄
  // 压掉死引用检查。
  for (const e of entries) {
    if (e.kind !== "rename-sync") continue;
    if (!isExcludedToken(e.token) && (e.token.includes("/") || e.token.includes("."))) {
      const refs = deadRefReferences(root, worktree, standards, e.token, ctxBases, locator, universe);
      if (refs.total > 0) {
        push("exc.cross-form", e.line,
          `跨形态漏网：except-rename-sync: ${e.token} 同时是路径型 token，被 check-dead-refs.sh 的例外集合一并收走（${refs.total} 处引用）——死引用检查被静默压掉`);
      }
    }
  }

  for (const s of gateSkips) {
    notes.push(`整门 SKIP 登记：${s.raw}（第 ${s.line} 行）`);
  }
  return { ok: issues.length === 0, issues, notes, entries };
}

function readStandards(root) {
  const p = join(root, STANDARDS_REL);
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return {}; }
}

/**
 * 该 token 在 check-dead-refs 样本集里的引用（会被判死引用的 + 会活着的）。
 * 样本集口径镜像 check-dead-refs.sh：
 *   - link_globs 与 tick_globs 的并集去重（bash 里同一文件只入样一次）；
 *   - tick_globs 命中的文件判「反引号 token + markdown 链接」两档，
 *     只在 link_globs 里的文件仅判 markdown 链接（且须 scan_markdown_links=1）；
 *   - 整行豁免（skip_line）只作用于反引号 token，不作用于 markdown 链接目标。
 *
 * 样本集本身按**仓内已入库**取（sampleUniverse）——未入库的本地草稿不进样本集，
 * 否则结论会随「本机有没有随手写的草稿」漂移（D7）。不在 git 仓内时退化为工作树口径。
 */
export function deadRefReferences(root, files, standards, token, ctxBases, locator = diskLocator(root), universe = null) {
  const dead = standards.dead_refs || {};
  const scanLinks = dead.scan_markdown_links !== false;
  const uni = universe || sampleUniverse(root, files);
  const linkFiles = new Set(matchGlobsIn(uni.rels, dead.link_globs || []));
  const tickFiles = new Set(matchGlobsIn(uni.rels, dead.tick_globs || []));
  const samples = [...new Set([...linkFiles, ...tickFiles])].sort();
  const byRel = new Map(files.map((f) => [f.rel, f]));
  const hits = [];
  const alive = [];
  const seenFiles = new Set();
  let total = 0;
  for (const rel of samples) {
    const f = byRel.get(rel);
    if (!f) continue;
    const isTick = tickFiles.has(rel);
    const scanTick = isTick;
    const scanLink = isTick || (scanLinks && linkFiles.has(rel));
    const lines = f.text.split(/\r?\n/);
    for (const ref of extractRefTokens(f.text)) {
      if (ref.token !== token) continue;
      if (ref.kind === "TICK" && !scanTick) continue;
      if (ref.kind === "LINK" && !scanLink) continue;
      // 整行豁免只作用于反引号 token（bash 闸门 B：markdown 链接目标不受豁免）
      if (ref.kind === "TICK" && SKIP_LINE_RE.test(lines[ref.line - 1] || "")) continue;
      const verdict = judgeDeadRef(root, token, rel, ref.kind, ctxBases, locator);
      if (!verdict.judged) continue;
      total++;
      seenFiles.add(rel);
      hits.push({ file: rel, line: ref.line, kind: ref.kind, alive: verdict.alive, reason: verdict.reason });
      if (verdict.alive) alive.push({ file: rel, line: ref.line, reason: verdict.reason });
    }
  }
  return { total, fileCount: seenFiles.size, hits, alive };
}

/** 目标说明与指针文件是否一致：目标里 ≥4 字的实义片段必须能在指针内容里找到。 */
function targetConsistent(target, underFiles) {
  if (!target) return false;
  const frags = target.split(/[→:：\s]+|外迁至|迁移至|已移至|已迁移|至/).map((s) => s.trim()).filter((s) => s.length >= 4);
  if (!frags.length) return false;
  return underFiles.some((f) => frags.some((fr) => f.text.includes(fr)));
}

// ── 自测 ──────────────────────────────────────────────────────────────────

const FIXTURE_TOKEN_LIVE = "ZZZ_LIVE_FIXTURE_TOKEN";
const FIXTURE_TOKEN_DEAD = "ZZZ_DEAD_FIXTURE_TOKEN";

function writeFixtureRegistry(root, lines) {
  const p = join(root, REGISTRY_REL);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, lines.join("\n") + "\n", "utf8");
}

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), "exceptions-fresh-fixture-"));
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, ".agents"), { recursive: true });
  writeFileSync(join(root, "docs", "live.md"), `# 活文档\n\n本文件提到 ${FIXTURE_TOKEN_LIVE} 这个标识符。\n`, "utf8");
  writeFileSync(join(root, "docs", "gone.md"), "# 已清文档\n\n这里已无登记 token。\n", "utf8");
  writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
    dead_refs: { enabled: true, scan_markdown_links: true, link_globs: ["docs/*.md"], tick_globs: ["docs/*.md"] },
  }, null, 2), "utf8");
  return root;
}

function selfTest() {
  const cases = [];
  const expect = (name, ok, got) => cases.push([name, Boolean(ok), got]);
  let root;
  try {
    // ① 登记了但 0 命中 ⇒ 必须红（exc.stale）
    root = makeFixture();
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/live.md:3",
      `except-rename-sync: ${FIXTURE_TOKEN_LIVE}`,
    ]);
    let r = checkRegistry(root);
    expect("有命中且合理 → 无 exc.stale", !r.issues.some((i) => i.code === "exc.stale"), r.issues.map((i) => i.code));
    expect("有命中且合理 → 整体绿", r.ok === true, r.issues);

    // ② 登记了但 0 命中 ⇒ 必须红
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/gone.md:3",
      `except-rename-sync: ${FIXTURE_TOKEN_DEAD}`,
    ]);
    r = checkRegistry(root);
    expect("0 命中 ⇒ 报红（exc.stale）", r.issues.some((i) => i.code === "exc.stale"), r.issues.map((i) => i.code));

    // ③ 声称命中数 > 实测 ⇒ 报红（exc.drift）
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 9 / 命中处数 9；性质 B：夹具",
      "# 出处：docs/live.md:3",
      `except-rename-sync: ${FIXTURE_TOKEN_LIVE}`,
    ]);
    r = checkRegistry(root);
    expect("声称数大于实测 ⇒ 报红（exc.drift）", r.issues.some((i) => i.code === "exc.drift"), r.issues.map((i) => i.code));

    // ④ 缺注释段 ⇒ 报红（exc.format）
    writeFixtureRegistry(root, [`except-rename-sync: ${FIXTURE_TOKEN_LIVE}`]);
    r = checkRegistry(root);
    expect("缺三段注释 ⇒ 报红（exc.format）",
      ["exc.format"].every((c) => r.issues.some((i) => i.code === c)), r.issues.map((i) => i.code));

    // ⑤ 出处文件已删 ⇒ 报红（exc.source）
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/does-not-exist.md:3",
      `except-rename-sync: ${FIXTURE_TOKEN_LIVE}`,
    ]);
    r = checkRegistry(root);
    expect("出处文件已删 ⇒ 报红（exc.source）", r.issues.some((i) => i.code === "exc.source"), r.issues.map((i) => i.code));

    // ⑥ dead-refs：仓内无该路径型引用 ⇒ 报红（exc.dead-refs）
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/live.md:3",
      "except-dead-refs: .no/such/path.env",
    ]);
    r = checkRegistry(root);
    expect("dead-refs 无引用 ⇒ 报红（exc.dead-refs）", r.issues.some((i) => i.code === "exc.dead-refs"), r.issues.map((i) => i.code));

    // ⑦ dead-refs：路径型引用在仓内但定位得到 ⇒ 豁免无效 ⇒ 报红
    writeFileSync(join(root, "docs", "alive.md"), "# 活路径\n\n引用 `docs/alive.md` 这个文件。\n", "utf8");
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/alive.md:3",
      "except-dead-refs: docs/alive.md",
    ]);
    r = checkRegistry(root);
    expect("dead-refs 路径可定位 ⇒ 报红（exc.dead-refs）", r.issues.some((i) => i.code === "exc.dead-refs"), r.issues.map((i) => i.code));

    // ⑧ dead-refs：路径型引用存在且定位不到 ⇒ 豁免承重 ⇒ 绿
    writeFileSync(join(root, "docs", "deadref.md"), "# 死路径\n\n引用 `docs/not-here.env` 这个不存在的路径。\n", "utf8");
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/deadref.md:3",
      "except-dead-refs: docs/not-here.env",
    ]);
    r = checkRegistry(root);
    expect("dead-refs 豁免承重 ⇒ 绿", r.ok === true, r.issues);

    // ⑨ migrated-subtree：迁移内容回到仓内 ⇒ 报红（exc.migrated）
    mkdirSync(join(root, "docs", "mig"), { recursive: true });
    writeFileSync(join(root, "docs", "mig", "live.md"), "# 回来了\n\n内容。\n", "utf8");
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：指针文件 1 / 迁移内容文件 0；性质 B：夹具",
      "# 出处：docs/mig/README.md:1",
      "migrated-subtree: docs/mig -> 外迁至本仓 git 历史档案",
    ]);
    r = checkRegistry(root);
    expect("子树内容回仓 ⇒ 报红（exc.migrated）", r.issues.some((i) => i.code === "exc.migrated"), r.issues.map((i) => i.code));

    // ⑩ migrated-subtree：指针在位、内容不在 ⇒ 绿
    rmSync(join(root, "docs", "mig"), { recursive: true, force: true });
    mkdirSync(join(root, "docs", "mig"), { recursive: true });
    writeFileSync(join(root, "docs", "mig", "README.md"), "# 指针\n\ndocs/mig 已自工作树移除，完整快照保留在本仓 git 历史档案。\n", "utf8");
    writeFixtureRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：指针文件 1 / 迁移内容文件 0；性质 B：夹具",
      "# 出处：docs/mig/README.md:3",
      "migrated-subtree: docs/mig -> 本仓 git 历史档案",
    ]);
    r = checkRegistry(root);
    expect("子树指针在位 ⇒ 绿", r.ok === true, r.issues);
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
  const bad = cases.filter(([, ok]) => !ok);
  for (const [name, ok, got] of cases) {
    console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : `  got=${JSON.stringify(got)}`}`);
  }
  console.log(`self-test: ${cases.length - bad.length}/${cases.length} 通过`);
  process.exit(bad.length ? 1 : 0);
}

// ── 入口 ──────────────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--self-test")) return selfTest();
  if (args.some((a) => a.startsWith("-") && a !== "--json")) {
    console.error(`用法错误 ${GATE_ID}：只支持 --self-test / --json`);
    process.exit(2);
  }
  const res = checkRegistry(ROOT);
  if (args.includes("--json")) {
    console.log(JSON.stringify({ gate: GATE_ID, ok: res.ok, issues: res.issues, notes: res.notes }, null, 2));
    process.exit(0);
  }
  for (const n of res.notes) console.log(`  注 ${n}`);
  if (!res.ok) {
    console.error(`违规 ${GATE_ID}：门禁例外登记与实际命中不符（${res.issues.length} 项）——按 scripts/gates/EXCEPTIONS.md 的协议改登记或删条目`);
    for (const i of res.issues) console.error(`  ${i.file}:${i.line}  [${i.code}] ${i.message}`);
    process.exit(1);
  }
  console.log(`PASS ${GATE_ID}：例外登记 ${res.entries.length} 条，与实际命中一致`);
  process.exit(0);
}

// 主入口判定：只在「被直接执行」时跑整门；测试 import 本模块拿纯函数，绝不误触发。
// 用 argv[1] 路径判定（不比 import.meta.url——大小写/符号链接免疫，同 harness-check.mjs）。
const invoked = process.argv[1] ? resolve(process.argv[1]).replace(/\\/g, "/").toLowerCase() : "";
if (invoked.endsWith("/scripts/gates/exceptions-fresh.mjs")) {
  main();
}
