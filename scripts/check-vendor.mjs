#!/usr/bin/env node
// check-vendor —— 第三方技能 vendor 载荷的仓级门禁。
//
// 为什么需要它：本仓有技能依赖**我们不维护**的第三方技能包（vendor 进仓内让技能自包含）。
// 那份载荷一旦被手改、漏登记、或被 .gitignore 吞掉，「装完即用 + 与上游一致」就悄悄失效，
// 而且失效的样子是「照样跑，只是不对」——没有报错没人会发现。所以把不变量做成机器可判。
//
// 适用边界（AGENTS.md 的三分法）：本门禁只管**我们维护之外**的第三方 skills。
// 自产的技能目录不在扫描范围（它们的正确性由 validate_skill.py 管）。
//
// 九项检查（全部机器可判）：
//   V1 清单合规     —— schema 是 vendor-manifest@1；上游锚点、许可、每个包的双哈希字段齐全且格式合法
//   V2 载荷只读     —— 每个文件重算 sha256 与清单一致（上游原件被手改 → 命中）
//   V3 无未登记私货 —— 包目录里出现清单外的文件、或 vendor 根层多出未登记文件/目录 → 命中
//   V4 漏记有据     —— not_vendored 的每一条都必须写明「为什么不 vendor」
//   V5 不被忽略     —— 载荷文件命中 .gitignore 规则 → 命中（克隆后缺件，本机却正常）
//   V6 路径不逃逸   —— local_path 必须落在 vendor 目录内（清单可被手改）
//   V7 入库字节不变 —— 清单里的 blob_sha1 必须等于 git 实际入库的 blob sha
//                       （入库时被行尾归一改过 → 克隆出来与上游不一致，载荷退化成「近似物」）
//   V8 人类视图在场 —— vendor/PROVENANCE.md 必须存在（机器清单之外还得有给人读的追溯视图）
//   V9 剥离文件已声明 —— npm 发包强制剥离的文件名（.gitignore/.npmrc/.npmignore/.DS_Store）
//                       必须在清单 npm_stripped_files 里内联内容声明，且内容与载荷一致
//                       （不声明 → 装完必然缺件 → verify 报假漂移，「逐字节一致」失真）
//
// 用法：node scripts/check-vendor.mjs [--selftest]
// 契约：命中逐条 `FAIL <路径>:<行号> <信息>`（对齐 harness-check 的解析正则）；
//       退出码三态 —— 0 干净 / 1 有命中 / 2 环境错误。只读：不写任何文件。
// 自检：--selftest 用内置夹具断言九项检查（构造违规 → 断言被抓 → 干净样例 → 断言放行），
//       并含**真 git 仓**端到端子用例（V5 走真实 git check-ignore，不许 mock 掉那层）。

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join, relative, resolve, isAbsolute, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const ROOT = process.cwd();
const SKILLS_DIR = join(ROOT, "skills");
const MANIFEST_SCHEMA = "vendor-manifest@1";
// 载荷目录的两种合法位置：技能根下 vendor/（现行）与 references/vendor/（历史先例）
const VENDOR_DIR_GLOBS = ["vendor", "references/vendor"];
// vendor 根层允许存在的**文件**（其余一律算「未登记私货」）；
// 根层允许存在的**目录** = 清单登记的各包目录（在 V3 里按 local_path 推导）。
const VENDOR_ROOT_ALLOWED = new Set(["MANIFEST.json", "PROVENANCE.md"]);

const log = (...a) => console.error("[check-vendor]", ...a);

// ── 小工具 ──────────────────────────────────────────────────────────────

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** git blob 哈希：sha1("blob <size>\0" + content)，与上游 GitHub tree API 同口径 */
function blobSha1(buf) {
  return createHash("sha1")
    .update(`blob ${buf.length}\0`)
    .update(buf)
    .digest("hex");
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

/** 列出目录下所有文件（相对路径，posix 分隔符），跳过 .git / node_modules。
 * #87：递归扫描显式设界（同仓规则，参照 check-skill-graph 自设 6 层/500 文件）——
 * 正常 vendor 载荷（百量级/浅层级）远够用；异常 payload（深嵌套/海量文件）报错而非慢死。 */
const SCAN_MAX_DEPTH = 8, SCAN_MAX_FILES = 20000;
function listFiles(dir) {
  const out = [];
  const walk = (d, rel, depth) => {
    if (depth > SCAN_MAX_DEPTH) throw new Error(`扫描超限：目录深度超过 ${SCAN_MAX_DEPTH} 层（${rel || dir}）——若为正常载荷请提 issue 调界`);
    if (out.length >= SCAN_MAX_FILES) throw new Error(`扫描超限：文件数超过 ${SCAN_MAX_FILES}（${rel || dir}）——若为正常载荷请提 issue 调界`);
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const full = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, r, depth + 1);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(dir, "", 1);
  return out.sort();
}

/** 真包含判定：解析 + relative，不靠字符串前缀（兄弟目录共享前缀即可越界） */
function inside(base, candidate) {
  const rel = relative(resolve(base), resolve(candidate));
  if (rel === "") return true;
  return !rel.startsWith("..") && !isAbsolute(rel);
}

// ── 八项检查（纯函数，--selftest 直接喂夹具） ──────────────────────────

/**
 * @param {object} entry {skill, vendorDir, manifest, manifestPath}
 * @param {object} ctx   {readFile, listFiles, ignored, exists, trackedBlobs, root}
 */
export function checkVendorEntry(entry, ctx) {
  const problems = [];
  const { vendorDir, manifest, manifestPath } = entry;
  const fail = (msg) => problems.push(`${manifestPath}:0 ${msg}`);
  const exists = ctx.exists ? (p) => ctx.exists(p) : existsSync;

  // ── V1 清单合规 ──
  if (!manifest || typeof manifest !== "object") {
    fail("清单不是合法 JSON 对象");
    return problems;
  }
  if (manifest.schema !== MANIFEST_SCHEMA) {
    fail(`清单 schema 不是 ${MANIFEST_SCHEMA}（实得 ${manifest.schema}）`);
  }
  const up = manifest.upstream;
  if (!up || typeof up !== "object") {
    fail("清单缺 upstream 段（上游锚点）");
  } else {
    for (const k of ["repo", "pinned_commit", "license", "license_url"]) {
      if (!up[k] || typeof up[k] !== "string") fail(`upstream 缺字段 ${k}`);
    }
    if (up.pinned_commit && !HEX40.test(up.pinned_commit)) {
      fail(`upstream.pinned_commit 不是 40 位 sha：${up.pinned_commit}`);
    }
  }
  if (!Array.isArray(manifest.packages) || manifest.packages.length === 0) {
    fail("清单 packages 为空或不是数组");
    return problems;
  }
  for (const pkg of manifest.packages) {
    if (!pkg.name) fail("包条目缺 name");
    if (!pkg.local_path) fail(`包 ${pkg.name} 缺 local_path`);
    if (!pkg.upstream_path) fail(`包 ${pkg.name} 缺 upstream_path`);
    if (!pkg.contents || typeof pkg.contents !== "object" || !Object.keys(pkg.contents).length) {
      fail(`包 ${pkg.name} 的 contents 为空`);
      continue;
    }
    // 双哈希齐全且格式合法：sha256 验本地字节、blob_sha1 对上游 tree API
    for (const [rel, meta] of Object.entries(pkg.contents)) {
      const at = `包 ${pkg.name} 的 ${rel}`;
      if (!meta || typeof meta !== "object") { fail(`${at} 的哈希记录不是对象`); continue; }
      if (!Number.isInteger(meta.size) || meta.size < 0) fail(`${at} 缺 size（应为非负整数）`);
      if (!HEX64.test(String(meta.sha256 || ""))) fail(`${at} 的 sha256 不是 64 位十六进制`);
      if (!HEX40.test(String(meta.blob_sha1 || ""))) fail(`${at} 的 blob_sha1 不是 40 位十六进制`);
    }
  }

  // ── V4 漏记有据 ──
  for (const nv of manifest.not_vendored || []) {
    if (!nv.reason || !String(nv.reason).trim()) {
      fail(`not_vendored 里的 ${nv.name || "?"} 没写「为什么不 vendor」`);
    }
  }

  // ── V8 人类视图在场 ──
  if (!exists(join(vendorDir, "PROVENANCE.md"))) {
    fail("vendor/PROVENANCE.md 缺失（机器清单之外还得有给人读的来源/许可/追溯视图）");
  }

  const skillRoot = dirname(resolve(vendorDir));

  // ── V9 npm 发包剥离的文件已声明且内容一致 ──
  // npm 发包会**强制剥离**若干文件名（实测 .gitignore / .npmrc / .npmignore / .DS_Store
  // 一律不进 tarball，在 package.json 的 files 里点名也没用）。vendor 载荷含这类文件时，
  // 装完必然缺件 → 清单与磁盘对不上 → verify 报假漂移，「逐字节一致」的承诺失真。
  // 约定：这类文件必须在清单 npm_stripped_files 里**内联内容**声明，装机时按声明还原。
  const NPM_STRIPPED_NAMES = [".gitignore", ".npmrc", ".npmignore", ".DS_Store"];
  const strippedList = Array.isArray(manifest.npm_stripped_files) ? manifest.npm_stripped_files : [];
  const declared = new Map();
  for (const item of strippedList) {
    if (!item || typeof item.package !== "string" || typeof item.path !== "string") {
      fail("npm_stripped_files 条目缺 package 或 path");
      continue;
    }
    if (typeof item.reason !== "string" || !item.reason.trim()) {
      fail(`npm_stripped_files 里 ${item.package}/${item.path} 缺 reason（说清它为什么进不了 tarball）`);
    }
    if (typeof item.content_b64 !== "string" || !item.content_b64) {
      fail(`npm_stripped_files 里 ${item.package}/${item.path} 缺 content_b64（装机靠它还原）`);
      continue;
    }
    declared.set(`${item.package} ${item.path}`, item);
  }
  const pkgDirOf = (pkg) => {
    if (!pkg || !pkg.local_path) return null;
    const pkgDir = resolve(skillRoot, pkg.local_path);
    return inside(vendorDir, pkgDir) && exists(pkgDir) ? pkgDir : null;
  };
  // 载荷里出现会被 npm 剥离的文件名 → 必须已声明，且内联内容与磁盘一致
  for (const pkg of manifest.packages) {
    const pkgDir = pkgDirOf(pkg);
    if (!pkgDir) continue;
    for (const rel of ctx.listFiles ? ctx.listFiles(pkgDir) : []) {
      if (!NPM_STRIPPED_NAMES.includes(rel.split("/").pop())) continue;
      const item = declared.get(`${pkg.name} ${rel}`);
      if (!item) {
        fail(`包 ${pkg.name} 的 ${rel} 文件名会被 npm 发包剥离（装完必然缺件）—— ` +
          `必须在清单 npm_stripped_files 里声明并内联内容`);
        continue;
      }
      if (!Buffer.from(item.content_b64, "base64").equals(ctx.readFile(join(pkgDir, rel)))) {
        fail(`npm_stripped_files 里 ${pkg.name}/${rel} 的内联内容与载荷文件不一致（装机还原出来会与上游不符）`);
      }
    }
  }
  // 声明了 → 载荷里必须有这个文件，且内容一致
  for (const item of declared.values()) {
    const pkg = manifest.packages.find((p) => p && p.name === item.package);
    if (!pkg) {
      fail(`npm_stripped_files 里的包 ${item.package} 不在清单 packages 里`);
      continue;
    }
    const pkgDir = pkgDirOf(pkg);
    if (!pkgDir) continue;
    const abs = join(pkgDir, item.path);
    if (!exists(abs)) {
      fail(`npm_stripped_files 声明了 ${item.package}/${item.path}，但载荷里没有这个文件（声明与实际不符）`);
      continue;
    }
    if (!Buffer.from(item.content_b64, "base64").equals(ctx.readFile(abs))) {
      fail(`npm_stripped_files 里 ${item.package}/${item.path} 的内联内容与载荷文件不一致`);
    }
  }

  // ── V3 vendor 根层：只允许 MANIFEST.json、PROVENANCE.md 与清单登记的包目录 ──
  // 用**非递归**列表（listFiles 是递归的，会把各包目录里的文件也算成根层文件）。
  // 目录同样要查：根层多出来的目录连同其中全部内容，原本对八项检查完全隐形。
  const pkgDirNames = new Set(
    (manifest.packages || [])
      .map((p) => (p && p.local_path ? basename(String(p.local_path).replace(/\\/g, "/")) : ""))
      .filter(Boolean)
  );
  for (const rel of ctx.listTop ? ctx.listTop(vendorDir) : []) {
    if (VENDOR_ROOT_ALLOWED.has(rel)) continue;
    if (pkgDirNames.has(rel)) continue; // 清单登记的包目录
    fail(`vendor 根层有未登记文件或目录：${rel}（根层只允许 ${[...VENDOR_ROOT_ALLOWED].join(" / ")} 与清单登记的包目录）`);
  }

  for (const pkg of manifest.packages) {
    if (!pkg.name || !pkg.local_path) continue;

    // ── V6 路径不逃逸 ──
    const pkgDir = resolve(skillRoot, pkg.local_path);
    if (!inside(vendorDir, pkgDir)) {
      fail(`包 ${pkg.name} 的 local_path 逃出 vendor 目录：${pkg.local_path}`);
      continue;
    }
    if (!exists(pkgDir)) {
      fail(`包 ${pkg.name} 的载荷目录不存在：${pkg.local_path}`);
      continue;
    }

    const local = ctx.listFiles(pkgDir);
    const known = new Set(Object.keys(pkg.contents || {}));

    // ── V2 载荷只读 + V3 无未登记私货 ──
    for (const rel of local) {
      if (!known.has(rel)) {
        fail(`包 ${pkg.name} 有清单外文件（未登记的私货）：${rel}`);
        continue;
      }
      const h = sha256(ctx.readFile(join(pkgDir, rel)));
      const want = pkg.contents[rel].sha256;
      if (h !== want) {
        fail(`包 ${pkg.name} 的 ${rel} 被改过（上游原件只读，改动请走上游 issue）`);
      }
    }
    for (const rel of known) {
      if (!local.includes(rel)) {
        fail(`包 ${pkg.name} 缺文件 ${rel}（清单登记了但磁盘上没有）`);
      }
    }

    // ── V5 不被忽略 ──
    for (const rel of local) {
      const abs = join(pkgDir, rel);
      if (ctx.ignored && ctx.ignored(abs)) {
        fail(`包 ${pkg.name} 的 ${rel} 命中 .gitignore 规则（克隆后缺件，本机却正常）`);
      }
    }

    // ── V7 入库字节不变 ──
    // 清单里的 blob_sha1 是「工作树字节」的 git blob 哈希；git 入库时若做了
    // 行尾归一/转码，提交出去的 blob 就和它对不上 → 克隆出来的字节与上游不一致。
    if (ctx.trackedBlobs && ctx.root) {
      for (const rel of local) {
        const want = (pkg.contents[rel] || {}).blob_sha1;
        if (!want) continue;
        const relRepo = relative(ctx.root, join(pkgDir, rel)).replace(/\\/g, "/");
        const committed = ctx.trackedBlobs.get(relRepo);
        if (!committed) continue; // 未提交：等提交后再判
        if (committed !== want) {
          fail(`包 ${pkg.name} 的 ${rel} 入库后字节被改写（清单 blob_sha1 ${want.slice(0, 12)}… ≠ git blob ${committed.slice(0, 12)}…）—— ` +
            `vendor 载荷必须逐字节入库（.gitattributes: skills/*/vendor/** -text）`);
        }
      }
    }
  }

  return problems;
}

/** 找出仓库里所有带清单的 vendor 载荷 */
export function discoverVendors(root) {
  const out = [];
  const skillsDir = join(root, "skills");
  let skills = [];
  try {
    skills = readdirSync(skillsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return out;
  }
  for (const skill of skills) {
    for (const sub of VENDOR_DIR_GLOBS) {
      const vendorDir = join(skillsDir, skill, sub);
      const manifestPath = join(vendorDir, "MANIFEST.json");
      if (!existsSync(manifestPath)) continue;
      let manifest = null;
      let parseError = null;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch (e) {
        parseError = e.message;
      }
      out.push({
        skill,
        vendorDir,
        manifestPath: relative(root, manifestPath).replace(/\\/g, "/"),
        manifest,
        parseError,
      });
    }
  }
  return out;
}

/**
 * 取 git 已入库文件的 blob sha（路径 → sha）。
 * 用于 V7：比对清单里的 blob_sha1 与实际入库的 blob。
 * 不在 git 仓里或 git 不可用时返回 null（本项跳过，**结论行必须如实说跳过**）。
 */
export function collectTrackedBlobs(root) {
  const r = spawnSync("git", ["ls-files", "-s"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.error || r.status !== 0) return null;
  const map = new Map();
  for (const line of String(r.stdout || "").split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const meta = line.slice(0, tab).split(/\s+/);
    const path = line.slice(tab + 1);
    if (meta.length >= 2) map.set(path.replace(/\\/g, "/"), meta[1]);
  }
  return map;
}

/**
 * 列出目录下**一层**的条目名（文件 + 目录，不含子目录内容）。
 * **目录也要列**：只列文件的话，往 vendor 根层塞一个目录（连同里面的私货）
 * 对八项检查完全隐形 —— 文档写「根层只允许两个文件」而实现只管文件 = 口径强于实现。
 */
export function listTop(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * 问 git：哪些文件会被 ignore 掉。
 *
 * 三个坑（都真踩过）：
 *   ① `git check-ignore --stdin` 对含反斜杠的路径输出 **C 风格带引号**的
 *      `"<盘符>:\\目录\\..."`，直接当路径用 → 集合里装的是垃圾，成员判定恒 false
 *      ⇒ V5 在 Windows 上从不可能触发。解法：`-z`（NUL 分隔、不加引号）。
 *   ② git 的路径参数**不吃反斜杠**（`<盘符>:\目录\文件.txt` 不是合法 pathspec）——
 *      必须喂**仓库相对 + 正斜杠**的路径。
 *   ③ 退出码语义：0 = 有路径被忽略，1 = 都没被忽略（**正常态**），
 *      ≥2 = 环境错误（不在 git 仓 / git 不可用）。把 128 当 0 处理 =
 *      「静默降级报成通过」，违反 gate-craft 铁律 5。
 *
 * 返回 {set, ran}：ran=false 表示本项跳过（调用方必须如实说明，不得报 OK）。
 */
export function collectIgnored(root, absPaths) {
  if (!absPaths.length) return { set: new Set(), ran: true };
  // 喂给 git 的是「仓库相对 + 正斜杠」路径（git 不认反斜杠）
  const relPosix = absPaths.map((p) => relative(resolve(root), resolve(p)).replace(/\\/g, "/"));
  const r = spawnSync("git", ["check-ignore", "-z", "--stdin"], {
    cwd: root,
    // ★ `-z` 会**同时**把 --stdin 的输入分隔符从换行改成 NUL —— 喂换行的话
    //   git 会把整段当成一个路径，于是「一个都没被忽略」，退出码 1，看起来像正常态。
    input: relPosix.join("\0") + "\0",
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
  });
  if (r.error || r.status === null) return { set: new Set(), ran: false };
  // 0 = 有被忽略的；1 = 一个都没有（正常）；≥2 = 环境错误
  if (r.status !== 0 && r.status !== 1) return { set: new Set(), ran: false };
  const set = new Set();
  // -z 输出 NUL 分隔、且**不加引号**（仓库相对路径）
  for (const raw of String(r.stdout || "").split("\0")) {
    if (!raw) continue;
    set.add(resolve(root, raw));
  }
  return { set, ran: true };
}

// ── 自检 ────────────────────────────────────────────────────────────────

function selftest() {
  const failures = [];
  const ok = (name, cond) => { if (!cond) failures.push(name); };

  // 干净夹具：一个文件，哈希对得上
  const fileA = "a.txt";
  const contentA = "hello";
  const bufA = Buffer.from(contentA);
  const hashA = sha256(bufA);
  const blobA = blobSha1(bufA);
  const cleanManifest = {
    schema: MANIFEST_SCHEMA,
    upstream: {
      repo: "o/r", pinned_commit: "0".repeat(40),
      license: "Apache-2.0", license_url: "https://example.invalid/LICENSE",
    },
    not_vendored: [],
    packages: [{
      name: "pkg", local_path: "vendor/pkg", upstream_path: "skills/pkg",
      contents: { [fileA]: { size: bufA.length, sha256: hashA, blob_sha1: blobA } },
    }],
  };
  // 夹具的路径基准：与 checkVendorEntry 内部解析保持一致
  const rootAbs = resolve("/repo-root");
  const vendorAbs = resolve(rootAbs, "skills/s/vendor");
  const keyA = relative(rootAbs, join(vendorAbs, "pkg", fileA)).replace(/\\/g, "/");
  const ctx = {
    readFile: (p) => (p.endsWith("a.txt") ? bufA : Buffer.from("other")),
    listFiles: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md"] : [fileA]),
    listTop: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md"] : []),
    ignored: () => false,
    exists: () => true,
    root: rootAbs,
    trackedBlobs: new Map([[keyA, blobA]]),
  };
  const entry = { skill: "s", vendorDir: vendorAbs, manifest: cleanManifest, manifestPath: "skills/s/vendor/MANIFEST.json" };

  ok("干净样例放行", checkVendorEntry(entry, ctx).length === 0);

  // V1 schema 不对
  ok("V1 抓 schema 不对",
    checkVendorEntry({ ...entry, manifest: { ...cleanManifest, schema: "x@1" } }, ctx).some((p) => p.includes("schema")));

  // V1 upstream 缺字段
  ok("V1 抓 upstream 缺字段",
    checkVendorEntry({ ...entry, manifest: { ...cleanManifest, upstream: { repo: "o/r" } } }, ctx).some((p) => p.includes("pinned_commit")));

  // V1 blob_sha1 格式不合法（声明「双哈希齐全」就得真校验）
  ok("V1 抓 blob_sha1 格式错",
    checkVendorEntry({
      ...entry,
      manifest: {
        ...cleanManifest,
        packages: [{
          ...cleanManifest.packages[0],
          contents: { [fileA]: { size: 5, sha256: hashA, blob_sha1: "not-a-sha" } },
        }],
      },
    }, ctx).some((p) => p.includes("blob_sha1 不是 40 位")));

  // V2 载荷被改
  ok("V2 抓载荷被改",
    checkVendorEntry(entry, { ...ctx, readFile: () => Buffer.from("TAMPERED") }).some((p) => p.includes("被改过")));

  // V3 未登记私货（包目录层）
  ok("V3 抓未登记私货（包目录）",
    checkVendorEntry(entry, {
      ...ctx,
      listFiles: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md"] : [fileA, "secret.txt"]),
    }).some((p) => p.includes("未登记的私货")));

  // V3 未登记私货（vendor 根层）
  ok("V3 抓未登记私货（vendor 根层）",
    checkVendorEntry(entry, {
      ...ctx,
      listTop: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md", "loot.txt"] : []),
    }).some((p) => p.includes("vendor 根层有未登记文件")));

  // V3 根层的**未登记目录**也要抓：只查文件的话，根层塞一个目录（连同里面的私货）
  // 对八项检查完全隐形 —— 评审实测：植入 vendor/stowaway/secret.txt 后门禁仍 exit 0。
  ok("V3 抓未登记私货（vendor 根层的目录）",
    checkVendorEntry(entry, {
      ...ctx,
      listTop: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md", "stowaway"] : []),
    }).some((p) => p.includes("vendor 根层有未登记文件")));

  // 反向：清单登记的包目录出现在根层是**正常**的，不能误报
  ok("V3 放行清单登记的包目录",
    checkVendorEntry(entry, {
      ...ctx,
      listTop: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md", "pkg"] : []),
    }).length === 0);

  // V4 not_vendored 没写理由
  ok("V4 抓漏记无理由",
    checkVendorEntry({
      ...entry,
      manifest: { ...cleanManifest, not_vendored: [{ name: "x" }] },
    }, ctx).some((p) => p.includes("为什么不 vendor")));

  // V5 被 gitignore
  ok("V5 抓被忽略",
    checkVendorEntry(entry, { ...ctx, ignored: () => true }).some((p) => p.includes(".gitignore")));

  // V6 路径逃逸
  ok("V6 抓路径逃逸",
    checkVendorEntry({
      ...entry,
      manifest: {
        ...cleanManifest,
        packages: [{ ...cleanManifest.packages[0], local_path: "../escape" }],
      },
    }, ctx).some((p) => p.includes("逃出")));

  // V7 入库 blob 与清单 blob_sha1 不一致（入库时被行尾归一改过）
  ok("V7 抓入库字节被改写",
    checkVendorEntry(entry, { ...ctx, trackedBlobs: new Map([[keyA, "f".repeat(40)]]) })
      .some((p) => p.includes("入库后字节被改写")));

  // V7 反向：未提交的文件跳过（不能因为还没提交就报红）
  ok("V7 未提交文件跳过",
    checkVendorEntry(entry, { ...ctx, trackedBlobs: new Map() }).length === 0);

  // V8 PROVENANCE.md 缺失
  ok("V8 抓 PROVENANCE.md 缺失",
    checkVendorEntry(entry, { ...ctx, exists: (p) => !String(p).endsWith("PROVENANCE.md") })
      .some((p) => p.includes("PROVENANCE.md 缺失")));

  // ── V9 npm 发包剥离的文件 ──
  // 载荷里出现 .gitignore 这类文件名而清单没声明 → 装完必然缺件（npm 发包会剥掉）
  const gitBuf = Buffer.from("x\n");
  const gitHash = sha256(gitBuf);
  const gitBlob = blobSha1(gitBuf);
  const withGitManifest = (extra = {}) => ({
    ...cleanManifest,
    ...extra,
    packages: [{
      ...cleanManifest.packages[0],
      contents: {
        ...cleanManifest.packages[0].contents,
        ".gitignore": { size: gitBuf.length, sha256: gitHash, blob_sha1: gitBlob },
      },
    }],
  });
  const gitCtx = {
    ...ctx,
    listFiles: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md"] : [fileA, ".gitignore"]),
    readFile: (p) => (p.endsWith("a.txt") ? bufA : gitBuf),
  };
  ok("V9 抓未声明的 npm 剥离文件",
    checkVendorEntry({ ...entry, manifest: withGitManifest() }, gitCtx)
      .some((p) => p.includes("会被 npm 发包剥离")));
  ok("V9 抓内联内容与载荷不一致",
    checkVendorEntry({
      ...entry,
      manifest: withGitManifest({
        npm_stripped_files: [{ package: "pkg", path: ".gitignore", reason: "npm 会剥", content_b64: Buffer.from("WRONG\n").toString("base64") }],
      }),
    }, gitCtx).some((p) => p.includes("内联内容与载荷文件不一致")));
  ok("V9 抓声明了但载荷里没有",
    checkVendorEntry({
      ...entry,
      manifest: withGitManifest({
        npm_stripped_files: [{ package: "pkg", path: ".gitignore", reason: "npm 会剥", content_b64: gitBuf.toString("base64") }],
      }),
    }, {
      ...gitCtx,
      listFiles: (d) => (d === vendorAbs ? ["MANIFEST.json", "PROVENANCE.md"] : [fileA]),
      exists: (p) => !String(p).endsWith(".gitignore"),
    }).some((p) => p.includes("但载荷里没有这个文件")));
  ok("V9 放行已声明且内容一致的剥离文件",
    checkVendorEntry({
      ...entry,
      manifest: withGitManifest({
        npm_stripped_files: [{ package: "pkg", path: ".gitignore", reason: "npm 会剥", content_b64: gitBuf.toString("base64") }],
      }),
    }, gitCtx).length === 0);

  // 真包含判定：兄弟目录不算在里面
  ok("真包含：兄弟目录不算包含", !inside("/a/vendor", "/a/vendor2/pkg"));
  ok("真包含：子目录算包含", inside("/a/vendor", "/a/vendor/pkg"));

  // ★ 真 git 仓端到端：V5 走真实 git check-ignore（不 mock 掉那层）
  const gitCase = realGitIgnoredCase();
  ok("V5 真 git 仓端到端：被 .gitignore 命中的文件被识别", gitCase.detected);
  ok("V5 真 git 仓端到端：未被忽略的文件不误报", gitCase.noFalsePositive);
  ok("collectIgnored 在非 git 目录返回 ran=false（静默降级不得报通过）", gitCase.notARepoRunsFalse);

  if (failures.length) {
    console.error("check-vendor 自检失败：");
    for (const f of failures) console.error("  ✗ " + f);
    process.exit(1);
  }
  console.log("check-vendor 自检：九项检查夹具全过（含真 git 仓端到端子用例与干净样例反向自检）");
  process.exit(0);
}

/** 真 git 仓端到端子用例：V5 必须靠真 git check-ignore 判，不能靠注入的假函数 */
function realGitIgnoredCase() {
  const res = { detected: false, noFalsePositive: false, notARepoRunsFalse: false };
  let tmp = null;
  try {
    tmp = mkdtempSync(join(tmpdir(), "check-vendor-git-"));
    const repo = join(tmp, "repo");
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(repo, "ignored.txt"), "x\n");
    writeFileSync(join(repo, "kept.txt"), "y\n");
    const init = spawnSync("git", ["init", "-q"], { cwd: repo, stdio: "ignore" });
    if (init.status !== 0) return res;

    const ignoredPath = join(repo, "ignored.txt");
    const keptPath = join(repo, "kept.txt");
    const got = collectIgnored(repo, [ignoredPath, keptPath]);
    res.detected = got.ran && got.set.has(resolve(ignoredPath));
    res.noFalsePositive = got.ran && !got.set.has(resolve(keptPath));

    // 非 git 目录 → 必须如实说「没跑」
    const notRepo = join(tmp, "not-repo");
    mkdirSync(notRepo, { recursive: true });
    const bad = collectIgnored(notRepo, [join(notRepo, "x.txt")]);
    res.notARepoRunsFalse = bad.ran === false;
  } catch (e) {
    log("真 git 子用例无法执行：", e && e.message);
  } finally {
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录残留无妨 */ } }
  }
  return res;
}

// ── 主流程 ──────────────────────────────────────────────────────────────

function main() {
  if (process.argv.includes("--selftest")) return selftest();

  if (!existsSync(SKILLS_DIR)) {
    console.error("check-vendor：找不到 skills/（在仓库根跑）");
    process.exit(2);
  }

  const entries = discoverVendors(ROOT);

  // 一次性把所有载荷文件交给 git 问「哪些会被 ignore」
  const allPayload = [];
  for (const entry of entries) {
    if (entry.parseError || !entry.manifest) continue;
    const skillRoot = dirname(resolve(entry.vendorDir));
    for (const pkg of entry.manifest.packages || []) {
      if (!pkg.name || !pkg.local_path) continue;
      const pkgDir = resolve(skillRoot, pkg.local_path);
      if (!inside(entry.vendorDir, pkgDir) || !existsSync(pkgDir)) continue;
      for (const rel of listFiles(pkgDir)) allPayload.push(join(pkgDir, rel));
    }
  }
  const ignoredRes = collectIgnored(ROOT, allPayload);
  const trackedBlobs = collectTrackedBlobs(ROOT);

  const ctx = {
    readFile: (p) => readFileSync(p),
    listFiles: (d) => listFiles(d),
    listTop: (d) => listTop(d),
    ignored: ignoredRes.ran ? (abs) => ignoredRes.set.has(resolve(abs)) : () => false,
    trackedBlobs,
    root: ROOT,
  };

  const problems = [];
  let files = 0;
  let packages = 0;
  for (const entry of entries) {
    if (entry.parseError) {
      problems.push(`${entry.manifestPath}:0 清单解析失败：${entry.parseError}`);
      continue;
    }
    files += (entry.manifest.packages || []).reduce((n, p) => n + Object.keys(p.contents || {}).length, 0);
    packages += (entry.manifest.packages || []).length;
    problems.push(...checkVendorEntry(entry, ctx));
  }

  if (problems.length) {
    for (const p of problems) console.error("FAIL " + p);
    console.error(`（${problems.length} 项）`);
    process.exit(1);
  }

  // 结论行只陈述**实际跑了**的检查；跳过的项必须说跳过，不许报 OK（gate-craft 铁律 5）
  const ran = (ok, name) => (ok ? name : `${name}（跳过：git 不可用）`);
  console.log(
    `vendor 载荷合规：${entries.length} 个 vendor 目录 · ${packages} 个上游包 · ${files} 个文件 ` +
    `· 载荷只读（哈希全对）· 无未登记私货 · 漏记有据 · ${ran(ignoredRes.ran, "未被 gitignore")} ` +
    `· 路径不逃逸 · ${ran(Boolean(trackedBlobs), "入库字节不变")} · 人类视图在场 · 剥离文件已声明`
  );
  process.exit(0);
}

// 模块被 import 时不执行门禁（否则 import 即 exit，export 全成死出口）
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
