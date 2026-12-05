#!/usr/bin/env node
// vendor-tool —— 第三方技能/工具的 vendor 供应链引擎（通用、清单驱动、零依赖）。
//
// 它解决的问题：技能要依赖**我们不维护**的第三方技能包时，把上游原件 vendor 进仓内，
// 既让技能自包含（装完即用、离线可用），又保持「只读 + 可追溯 + 跟着上游更新」。
//
// 为什么清单里记两个哈希：
//   sha256      本地内容校验（发现本机被人手改过）
//   blob_sha1   git blob 哈希（与上游 GitHub tree API 的 blob sha 同口径，
//               所以「上游改了哪些文件」只需 2 次 API 调用就能精确到文件级，
//               不必下载整包再 diff）。**清单里的 blob_sha1 永远取自上游 tree API**，
//               不是本地算的 —— 否则 generate 能把篡改洗白（见下）。
//
// 目录约定（详见 references/vendor-integration.md）：
//   <skill>/vendor/<包名>/...      上游原件，一个字节都不改
//   <skill>/vendor/MANIFEST.json    机器可读权威清单（schema: vendor-manifest@1）
//
// ★ 为什么 generate 必须联网对账（真踩过的坑）：
//   generate 是「从载荷反推清单」。若它只信本地字节，那么「篡改载荷 → 跑 generate
//   → 清单被改成篡改后的值 → 只读门禁全绿」——守卫被自己生产出来的数据解除。
//   所以 generate 必须拿**上游 pinned commit 的 tree** 做权威对账：
//   本地字节与上游不一致就**报错退出**，绝不允许把清单改成与上游不符的值。
//
// 用法：
//   node vendor-tool.mjs init    --vendor <dir> --upstream owner/repo --ref vX.Y.Z \
//                               [--skills-root skills/] --package a --package b
//   node vendor-tool.mjs generate --vendor <dir>     与上游对账后重算清单（联网）
//   node vendor-tool.mjs verify   --vendor <dir>     离线校验：本地是否偏离清单
//   node vendor-tool.mjs check    --vendor <dir>     联网：载荷 vs pinned commit + 上游有没有新版
//   node vendor-tool.mjs update   --vendor <dir> [--ref vX.Y.Z] [--yes]
//
// I/O 契约：stdout 只出一行 JSON；日志走 stderr；成功 0、失败 1。
//   **ok 字段与退出码永远一致**：ok=false 必须退非零，否则调用方一 `&&` 就把失败串过去了。
//   verify 发现漂移 → 1；check 发现载荷与 pinned commit 不一致 → 1。
//   check 的 up_to_date 是**三态**：false=确定不是最新 / true=确定是最新 / null=问不到
//   （上游没有 GitHub Releases 时 /releases/latest 恒 404 —— 没问到不能报「已是最新」）。
//
// 依赖方向：本工具是**底层能力**，只依赖标准库与 GitHub 公共 API；
//           不反向依赖任何业务技能。

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

const MANIFEST_SCHEMA = 'vendor-manifest@1';
// npm 发包**强制剥离**的文件名（实测 .gitignore / .npmrc / .npmignore / .DS_Store 一律不进 tarball）。
// 载荷含这类文件 → 装完必然缺件 → verify 报假漂移、「逐字节一致」失真。
// 约定：这类文件在清单 npm_stripped_files 里内联内容声明，装机时按声明还原。
const NPM_STRIPPED_NAMES = new Set(['.gitignore', '.npmrc', '.npmignore', '.DS_Store']);

const log = (...a) => console.error('[vendor-tool]', ...a);

function reply(payload, code = 0) {
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(code);
}

/** 解析 --key value / --flag 两种形态；键名里的连字符归一成下划线 */
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2).replace(/-/g, '_');
    const nx = argv[i + 1];
    if (nx === undefined || nx.startsWith('--')) args[k] = true;
    else { args[k] = nx; i++; }
  }
  return args;
}

/** 重复出现的 --package a --package b 收成数组 */
function parseList(argv, key) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${key}` && argv[i + 1] && !argv[i + 1].startsWith('--')) out.push(argv[++i]);
    else if (argv[i].startsWith(`--${key}=`)) out.push(argv[i].slice(key.length + 3));
  }
  return out;
}

// ── 哈希 ────────────────────────────────────────────────────────────────

/** git blob 哈希：sha1("blob <size>\0" + content)，与 GitHub tree API 同口径 */
function blobSha1(buf) {
  return createHash('sha1')
    .update(`blob ${buf.length}\0`)
    .update(buf)
    .digest('hex');
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function hashFile(p) {
  const buf = readFileSync(p);
  return { size: buf.length, sha256: sha256(buf), blob_sha1: blobSha1(buf) };
}

/** 列出目录下所有文件（相对路径，posix 分隔符），跳过 .git / node_modules。
 * #87：递归扫描显式设界（同仓规则）——异常 payload 报错而非慢死；正常载荷远够用。 */
const SCAN_MAX_DEPTH = 8, SCAN_MAX_FILES = 20000;
function listFiles(dir) {
  const out = [];
  const walk = (d, rel, depth) => {
    if (depth > SCAN_MAX_DEPTH) throw new Error(`扫描超限：目录深度超过 ${SCAN_MAX_DEPTH} 层（${rel || dir}）——若为正常载荷请提 issue 调界`);
    if (out.length >= SCAN_MAX_FILES) throw new Error(`扫描超限：文件数超过 ${SCAN_MAX_FILES}（${rel || dir}）——若为正常载荷请提 issue 调界`);
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const full = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, r, depth + 1);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(dir, '', 1);
  return out.sort();
}

// ── 路径安全 ────────────────────────────────────────────────────────────
// vendor 载荷里的路径来自上游，不能让它逃出 vendor 目录（防目录穿越）。
// 用「解析 + 真包含」判定：relative() 结果不是绝对路径且不以 .. 开头才算在里面。
function assertInside(base, candidate, label) {
  const b = resolve(base);
  const c = resolve(candidate);
  const rel = relative(b, c);
  if (rel === '') return c;
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} 逃出基准目录：${c}`);
  }
  return c;
}

// ── GitHub ──────────────────────────────────────────────────────────────

function ghHeaders() {
  const h = { 'User-Agent': 'holy-agents-kits/vendor-tool', 'Accept': 'application/vnd.github+json' };
  const tok = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (tok) h.Authorization = `Bearer ${tok}`;
  return h;
}

async function gh(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers: ghHeaders() });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 403 && /rate limit/i.test(body)) {
      throw new Error('GitHub API 配额用尽（未认证 60 次/小时）。等配额重置，或设置 GITHUB_TOKEN 走认证额度');
    }
    throw new Error(`GitHub API ${res.status} ${path}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

/** tag → commit sha（annotated tag 会多一层，必须解到 commit） */
async function resolveRef(repo, ref) {
  // 裸 commit sha（40 位十六进制）直接当 commit 用，不去查 tag。
  // 否则 `update --ref <sha>` 会去打 /git/ref/tags/<sha> → 404，
  // 连带 tarballUrl 的 commit-sha 分支永远走不到（死代码）。
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
  const r = await gh(`/repos/${repo}/git/ref/tags/${ref}`);
  let sha = r.object.sha;
  if (r.object.type === 'tag') {
    const t = await gh(`/repos/${repo}/git/tags/${sha}`);
    sha = t.object.sha;
  }
  return sha;
}

/**
 * 上游某个 ref 的完整文件树：路径 → blob sha（权威值）。
 * 递归 tree API 可能被截断（truncated=true）——那种情况下必须报错，不能拿半棵树当权威。
 */
async function upstreamTree(repo, ref) {
  const t = await gh(`/repos/${repo}/git/trees/${ref}?recursive=1`);
  if (t.truncated) {
    throw new Error(`上游 ${repo}@${ref} 的文件树被 GitHub 截断（truncated=true），拿不到完整权威清单 —— 换一个更小的 ref 或手工核对`);
  }
  const map = new Map();
  for (const node of (t.tree || [])) {
    if (node.type === 'blob') map.set(node.path, node.sha);
  }
  return map;
}

// ── 清单读写 ────────────────────────────────────────────────────────────

function manifestPath(vendorDir) {
  return join(vendorDir, 'MANIFEST.json');
}

function readManifest(vendorDir) {
  const p = manifestPath(vendorDir);
  if (!existsSync(p)) throw new Error(`找不到清单：${p}（先跑 init 或 update）`);
  const m = JSON.parse(readFileSync(p, 'utf8'));
  if (m.schema !== MANIFEST_SCHEMA) {
    throw new Error(`清单 schema 不是 ${MANIFEST_SCHEMA}：${m.schema}`);
  }
  return m;
}

/**
 * local_path 在清单里是**相对技能根**的路径（形如 vendor/hyperframes）。
 * 解析时必须确认它真的落在 vendor 目录里 —— 清单可被手改，别让它指到别处。
 */
function localDirOf(skillRoot, vendorDir, pkg) {
  const abs = assertInside(skillRoot, join(skillRoot, pkg.local_path), `包 ${pkg.name} 的 local_path`);
  assertInside(resolve(vendorDir), abs, `包 ${pkg.name} 的 local_path`);
  return abs;
}

/** 上游包里某个文件相对包根的路径 → 上游仓库里的完整路径 */
function upstreamFullPath(pkg, rel) {
  return `${pkg.upstream_path.replace(/\/+$/, '')}/${rel}`;
}

// ── init：新建清单骨架 ──────────────────────────────────────────────────

async function init(vendorDir, args) {
  const repo = args.upstream;
  if (!repo || typeof repo !== 'string') throw new Error('init 需要 --upstream owner/repo');
  const ref = typeof args.ref === 'string' ? args.ref : null;
  if (!ref) throw new Error('init 需要 --ref <tag|commit>');
  const packages = parseList(process.argv.slice(2), 'package');
  if (!packages.length) throw new Error('init 需要至少一个 --package <包名>');

  const skillsRoot = typeof args.skills_root === 'string' ? args.skills_root : 'skills/';
  const commit = await resolveRef(repo, ref);
  const repoMeta = await gh(`/repos/${repo}`);

  const manifest = {
    schema: MANIFEST_SCHEMA,
    generated_at: new Date().toISOString(),
    upstream: {
      repo,
      repo_url: repoMeta.html_url || `https://github.com/${repo}`,
      license: repoMeta.license && repoMeta.license.spdx_id ? repoMeta.license.spdx_id : null,
      license_url: repoMeta.license && repoMeta.license.url
        ? `https://github.com/${repo}/blob/${commit}/LICENSE`
        : null,
      pinned_tag: /^v/.test(ref) ? ref : null,
      pinned_commit: commit,
      pinned_ref_url: `https://github.com/${repo}/tree/${commit}`,
      skills_root: skillsRoot,
      installed_at: new Date().toISOString(),
      install_method: typeof args.method === 'string' ? args.method : null,
    },
    not_vendored: [],
    packages: packages.map((name) => ({
      name,
      local_path: `vendor/${name}`,
      upstream_path: `${skillsRoot}${name}`,
      upstream_url: `https://github.com/${repo}/tree/${commit}/${skillsRoot}${name}`,
      files: 0,
      bytes: 0,
      contents: {},
    })),
  };

  mkdirSync(vendorDir, { recursive: true });
  writeFileSync(manifestPath(vendorDir), JSON.stringify(manifest, null, 2), 'utf8');
  log(`清单已初始化：${packages.length} 个包 @ ${ref} → ${commit.slice(0, 10)}（载荷尚未落盘，接着跑 update --yes）`);
  return manifest;
}

// ── verify：本地是否偏离清单（离线） ────────────────────────────────────

function verify(vendorDir) {
  const m = readManifest(vendorDir);
  const skillRoot = dirname(resolve(vendorDir));
  const drift = [];
  let checked = 0;

  for (const pkg of m.packages) {
    const dir = localDirOf(skillRoot, vendorDir, pkg);
    if (!existsSync(dir)) { drift.push({ pkg: pkg.name, path: '', issue: 'missing_dir' }); continue; }
    const local = listFiles(dir);
    const known = new Set(Object.keys(pkg.contents || {}));
    for (const rel of local) {
      if (!known.has(rel)) { drift.push({ pkg: pkg.name, path: rel, issue: 'untracked' }); continue; }
      const h = hashFile(join(dir, rel));
      if (h.sha256 !== pkg.contents[rel].sha256) {
        drift.push({ pkg: pkg.name, path: rel, issue: 'modified' });
      }
      checked++;
    }
    for (const rel of known) {
      if (!local.includes(rel)) drift.push({ pkg: pkg.name, path: rel, issue: 'deleted' });
    }
  }
  return { checked, drift_count: drift.length, drift: drift.slice(0, 50) };
}

/**
 * 刷新清单里所有**带 commit 的上游链接**。
 * 清单凡是把 commit 写进 URL 的地方（license_url、pinned_ref_url、包的
 * upstream_url、not_vendored 的 upstream_url）都必须在换 commit 时一起改 ——
 * 否则升级后清单表面指向新版本，实际追溯链断在旧 commit 上。
 * tree 给到时，顺带按上游 tree 刷新 not_vendored 的文件数（上游加了文件，
 * 清单里的计数不能停在旧值）。
 */
function refreshCommitUrls(m, repo, commit, tree) {
  const base = `https://github.com/${repo}`;
  if (m.upstream) {
    if (m.upstream.license_url) m.upstream.license_url = `${base}/blob/${commit}/LICENSE`;
    m.upstream.pinned_ref_url = `${base}/tree/${commit}`;
  }
  for (const pkg of m.packages || []) {
    pkg.upstream_url = `${base}/tree/${commit}/${pkg.upstream_path.replace(/\/+$/, '')}`;
  }
  for (const nv of m.not_vendored || []) {
    if (!nv.upstream_path) continue;
    nv.upstream_url = `${base}/tree/${commit}/${nv.upstream_path.replace(/\/+$/, '')}`;
    if (tree) {
      const prefix = `${nv.upstream_path.replace(/\/+$/, '')}/`;
      let n = 0;
      for (const upPath of tree.keys()) if (upPath.startsWith(prefix)) n++;
      nv.upstream_files = n;
    }
  }
  return m;
}

// ── generate：与上游 pinned commit 对账后重算清单（联网） ───────────────

/**
 * 按「上游 tree（权威 blob_sha1）+ 本地字节（sha256/size）」合成 packages。
 * 不一致的地方全部收集进 mismatches，由调用方决定是报错还是直接落盘。
 * update 落盘后必须走这里**直接写清单**（不能绕回 generate 的漂移闸 ——
 * 那时载荷已经是新的、清单还是旧的，漂移闸会误报）。
 */
function buildPackages(vendorDir, m, tree) {
  const skillRoot = dirname(resolve(vendorDir));
  const repo = m.upstream.repo;
  const commit = m.upstream.pinned_commit;
  const packages = [];
  const mismatches = [];

  for (const pkg of m.packages) {
    const dir = localDirOf(skillRoot, vendorDir, pkg);
    if (!existsSync(dir)) {
      throw new Error(`包 ${pkg.name} 的载荷目录不存在：${pkg.local_path}（先跑 update --yes 落盘）`);
    }
    const prefix = pkg.upstream_path.replace(/\/+$/, '');
    const contents = {};
    let bytes = 0;
    for (const rel of listFiles(dir)) {
      const h = hashFile(join(dir, rel));
      const upPath = upstreamFullPath(pkg, rel);
      const upSha = tree.get(upPath);
      if (!upSha) {
        mismatches.push(`${pkg.name}/${rel}：上游 ${upPath} 不存在（本地多出来的文件）`);
        continue;
      }
      if (upSha !== h.blob_sha1) {
        mismatches.push(`${pkg.name}/${rel}：本地字节与上游 ${upPath} 不一致（本地 ${h.blob_sha1.slice(0, 12)}… vs 上游 ${upSha.slice(0, 12)}…）`);
        continue;
      }
      // blob_sha1 取**上游**的值（权威），sha256/size 取本地字节
      contents[rel] = { size: h.size, sha256: h.sha256, blob_sha1: upSha };
      bytes += h.size;
    }
    // 上游有、本地没有的文件也要报（载荷不完整）
    for (const upPath of tree.keys()) {
      if (!upPath.startsWith(`${prefix}/`)) continue;
      const rel = upPath.slice(prefix.length + 1);
      if (!contents[rel]) mismatches.push(`${pkg.name}/${rel}：上游有、本地缺`);
    }
    // upstream_url 里带 commit —— commit 一变 URL 必须跟着重算，
    // 否则清单会留着一个指向旧 commit 的链接（update 换版后指向失真）。
    const upstreamUrl = `https://github.com/${repo}/tree/${commit}/${pkg.upstream_path.replace(/\/+$/, '')}`;
    packages.push({ ...pkg, upstream_url: upstreamUrl, files: Object.keys(contents).length, bytes, contents });
  }
  return { packages, mismatches };
}

async function generate(vendorDir) {
  const m = readManifest(vendorDir);
  const repo = m.upstream.repo;
  const commit = m.upstream.pinned_commit;

  // 第一道闸：本地字节先与**现有清单**比 —— 有漂移说明有人动过载荷。
  // 这一步挡住「篡改 → generate → 清单被改成篡改后的值」的洗白路径。
  const drift = verify(vendorDir);
  if (drift.drift_count > 0) {
    throw new Error(
      `载荷与现有清单已漂移 ${drift.drift_count} 处（例：${drift.drift[0].pkg}/${drift.drift[0].path} ${drift.drift[0].issue}）。` +
      `generate 不能用来「更新」载荷 —— 上游原件只读：要么用 update --yes 从上游同步，要么手工恢复载荷。`
    );
  }

  // 第二道闸：拿上游 pinned commit 的 tree 做权威对账。
  // 本地字节必须与上游逐文件一致；清单里的 blob_sha1 一律取上游的值。
  const tree = await upstreamTree(repo, commit);
  const { packages, mismatches } = buildPackages(vendorDir, m, tree);

  if (mismatches.length) {
    throw new Error(
      `载荷与上游 ${repo}@${commit.slice(0, 10)} 不一致（${mismatches.length} 处）：\n  ` +
      mismatches.slice(0, 20).join('\n  ') +
      '\n  → generate 拒绝改写清单（否则「只读」门禁会被自己生产的数据解除）。上游若已更新，跑 update --yes。'
    );
  }

  const out = { ...m, generated_at: new Date().toISOString(), packages };
  refreshCommitUrls(out, repo, commit, tree);
  writeFileSync(manifestPath(vendorDir), JSON.stringify(out, null, 2), 'utf8');
  log(`清单已生成（与上游 ${commit.slice(0, 10)} 逐文件对账通过）：${packages.length} 个包，${packages.reduce((n, p) => n + p.files, 0)} 个文件`);
  return out;
}

// ── check：载荷 vs pinned commit（文件级）+ 上游有没有新版 ───────────────

async function check(vendorDir) {
  const m = readManifest(vendorDir);
  const repo = m.upstream.repo;
  const commit = m.upstream.pinned_commit;

  // ① 载荷 vs **pinned commit** —— 永远比，不因「tag 没变」就短路。
  //    （短路会让「上游没出新版」变成「载荷是否还对」的盲区：载荷被改了也会报 up_to_date。）
  const tree = await upstreamTree(repo, commit);
  const skillRoot = dirname(resolve(vendorDir));
  const packages = [];
  let localDrift = 0;

  for (const pkg of m.packages) {
    const dir = localDirOf(skillRoot, vendorDir, pkg);
    const prefix = `${pkg.upstream_path.replace(/\/+$/, '')}/`;
    const upstreamFiles = new Map();
    for (const [upPath, sha] of tree) {
      if (upPath.startsWith(prefix)) upstreamFiles.set(upPath.slice(prefix.length), sha);
    }
    const local = existsSync(dir) ? listFiles(dir) : [];
    const added = [];   // 上游有、本地没有
    const removed = []; // 本地有、上游没有
    const modified = [];
    for (const [rel, sha] of upstreamFiles) {
      if (!local.includes(rel)) { added.push(rel); continue; }
      const h = hashFile(join(dir, rel));
      if (h.blob_sha1 !== sha) modified.push(rel);
    }
    for (const rel of local) {
      if (!upstreamFiles.has(rel)) removed.push(rel);
    }
    localDrift += added.length + removed.length + modified.length;
    packages.push({
      name: pkg.name,
      upstream_url: `https://github.com/${repo}/tree/${commit}/${pkg.upstream_path}`,
      added, removed, modified,
      changed: added.length + removed.length + modified.length,
    });
  }

  // ② 上游有没有出新版
  // **取不到就不能当「已是最新」**：/releases/latest 对没有 release 的仓库恒 404，
  // 那样会把「没问到」报成「已是最新」—— 结论只许陈述实际查到的（gate-craft 铁律 5）。
  let latestTag = null;
  let latestCommit = null;
  let newerAvailable = null; // null = 没问到（未知），不是 false
  try {
    const release = await gh(`/repos/${repo}/releases/latest`);
    latestTag = release.tag_name;
    latestCommit = release.target_commitish && /^[0-9a-f]{40}$/.test(release.target_commitish)
      ? release.target_commitish
      : (await gh(`/repos/${repo}/git/ref/tags/${latestTag}`)).object.sha;
    // 「是不是最新」按 **commit** 判定：pinned_tag 为空时（用 sha 锁定）只比 tag
    // 会误报「上游有新版」——同一个 commit 只是没用 tag 引用而已。
    const onLatest = latestTag === m.upstream.pinned_tag
      || (m.upstream.pinned_tag == null && latestCommit === commit);
    newerAvailable = !onLatest;
  } catch (e) {
    log('取上游最新 release 失败（「载荷 vs pinned commit」的结论不受影响，但「上游有没有新版」记为未知）：', e.message);
  }

  // up_to_date 三态：false = 确定不是最新；true = 确定是最新；null = 未知（问不到）
  let upToDate = null;
  if (localDrift > 0) upToDate = false;
  else if (newerAvailable === true) upToDate = false;
  else if (newerAvailable === false) upToDate = true;

  return {
    repo,
    pinned_tag: m.upstream.pinned_tag,
    pinned_commit: commit,
    payload_matches_pinned: localDrift === 0,
    payload_drift_count: localDrift,
    latest_tag: latestTag,
    latest_commit: latestCommit,
    newer_available: newerAvailable,
    up_to_date: upToDate,
    packages,
  };
}

// ── update：从上游同步 ──────────────────────────────────────────────────

/** tarball URL：tag 走 refs/tags/，commit sha 走裸 sha（否则 404） */
function tarballUrl(repo, ref) {
  const base = `https://codeload.github.com/${repo}/tar.gz`;
  return /^[0-9a-f]{40}$/.test(ref) ? `${base}/${ref}` : `${base}/refs/tags/${ref}`;
}

async function update(vendorDir, ref, apply) {
  const m = readManifest(vendorDir);
  const repo = m.upstream.repo;
  const targetRef = ref || m.upstream.pinned_tag;
  if (!targetRef) throw new Error('update 需要 --ref <tag|commit>（清单里也没有 pinned_tag）');
  const commit = await resolveRef(repo, targetRef);

  const tmp = mkdtempSync(join(tmpdir(), 'vendor-tool-'));
  const tgz = join(tmp, 'src.tar.gz');
  const url = tarballUrl(repo, targetRef);
  log(`下载上游 tarball：${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`tarball 下载失败 HTTP ${res.status}`);
  writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));

  const ex = join(tmp, 'x');
  mkdirSync(ex, { recursive: true });
  execFileSync('tar', ['-xzf', tgz, '-C', ex], { stdio: ['ignore', 'ignore', 'pipe'] });

  const root = join(ex, readdirSync(ex)[0]);
  const skillsRoot = join(root, m.upstream.skills_root || 'skills');
  if (!existsSync(skillsRoot)) throw new Error(`解包后未找到 ${m.upstream.skills_root || 'skills/'} 目录：${skillsRoot}`);

  const skillRoot = dirname(resolve(vendorDir));
  const plan = [];
  for (const pkg of m.packages) {
    // 计划与落盘用**同一个**目录名推导（原来一个用 basename(upstream_path)、一个用 basename(name)）
    const name = basename(pkg.upstream_path.replace(/\/+$/, ''));
    const src = join(skillsRoot, name);
    if (!existsSync(src)) { plan.push({ name: pkg.name, status: 'missing_upstream' }); continue; }
    const dst = localDirOf(skillRoot, vendorDir, pkg);
    const before = existsSync(dst) ? listFiles(dst) : [];
    const after = listFiles(src);
    plan.push({ name: pkg.name, pkg_name: name, before_files: before.length, after_files: after.length, dst });
  }

  if (!apply) {
    rmSync(tmp, { recursive: true, force: true });
    return { applied: false, target_ref: targetRef, target_commit: commit, plan };
  }

  // #86：逐包**先备份再换**——旧实现 rmSync 先删后拷、无备份回滚，中途失败
  // 载荷半新半旧（可检测不可回滚）；装机副本无 git，只能整包重装。
  // 任何一包拷贝失败：把已同步的包（含失败中的那包）从备份整体还原后抛错，不留半成品。
  const backupDir = join(tmp, 'backup');
  mkdirSync(backupDir, { recursive: true });
  const synced = [];
  let current = null;
  try {
    for (const p of plan) {
      if (p.status === 'missing_upstream') continue;
      const src = join(skillsRoot, p.pkg_name);
      const bak = join(backupDir, `${synced.length}_${p.name.replace(/[^a-z0-9._-]/gi, '_')}`);
      if (existsSync(p.dst)) cpSync(p.dst, bak, { recursive: true });
      current = { p, bak, hadOld: existsSync(p.dst) };
      rmSync(p.dst, { recursive: true, force: true });
      cpSync(src, p.dst, { recursive: true });
      synced.push(current);
      current = null;
      log('已同步：', p.name);
    }
  } catch (e) {
    const restore = current ? [...synced, current] : synced;
    // #86：还原本身也要二次保护——还原时 cpSync 再失败不能中断剩余包还原、更不能报「已还原」
    const failed = [];
    for (const { p, bak, hadOld } of restore) {
      try {
        rmSync(p.dst, { recursive: true, force: true });
        if (hadOld && existsSync(bak)) cpSync(bak, p.dst, { recursive: true });
      } catch (re) {
        failed.push(`${p.name}: ${re.message}`);
      }
    }
    throw new Error(
      `载荷同步失败：${e.message}` +
      (failed.length
        ? `；还原时 ${failed.length} 个包二次失败（装机副本需手工处理）：\n  ` + failed.join('\n  ')
        : `；已还原 ${restore.length} 个包到更新前状态`),
    );
  }

  // 上游 tree 是 blob_sha1 的**权威来源**（本地算的不能自证）
  const tree = await upstreamTree(repo, commit);
  const prev = readManifest(vendorDir);
  prev.upstream.pinned_commit = commit;
  // 只有 ref 确实是 tag 时才更新 pinned_tag —— 用 commit 同步时不能留下旧 tag，
  // 否则 tag 与 commit 自相矛盾，check 会误报「已是最新」。
  prev.upstream.pinned_tag = /^[0-9a-f]{40}$/.test(targetRef) ? null : targetRef;
  prev.upstream.pinned_ref_url = `https://github.com/${repo}/tree/${commit}`;
  prev.upstream.installed_at = new Date().toISOString();
  // 所有带 commit 的链接（license_url / 包的 upstream_url / not_vendored 的 URL）一起刷，
  // 否则升级后清单里会留着一批指向旧 commit 的追溯链接。
  refreshCommitUrls(prev, repo, commit, tree);

  // 重算清单：**不能绕回 generate()**。
  // generate 的第一道闸是「载荷 vs 现有清单」的漂移检查，而此刻载荷已经换成上游新版、
  // 清单里的 packages 还是旧版的 → 必然误报漂移并拒绝写盘（原实现因此在 update
  // 落盘后自相矛盾：载荷已是新的，generate 却说「漂移了」，update 必然失败）。
  // 这里直接调 buildPackages()：与 generate 同一份合成逻辑，只是不含那道漂移闸。
  // npm 发包会剥离的文件：内容内联在清单里，装机时还原。
  // 上游改了内容 → 跟着重算；上游新出现了这类文件 → 自动补声明（否则装完必然缺件）。
  const declared = new Map();
  for (const item of prev.npm_stripped_files || []) {
    if (item && typeof item.package === 'string' && typeof item.path === 'string') {
      declared.set(`${item.package} ${item.path}`, item);
    }
  }
  for (const pkg of prev.packages) {
    const dir = localDirOf(skillRoot, vendorDir, pkg);
    if (!existsSync(dir)) continue;
    for (const rel of listFiles(dir)) {
      if (!NPM_STRIPPED_NAMES.has(basename(rel))) continue;
      const buf = readFileSync(join(dir, rel));
      const item = declared.get(`${pkg.name} ${rel}`) || {
        package: pkg.name,
        path: rel,
        reason: 'npm 发包强制剥离该文件名（.gitignore/.npmrc/.npmignore/.DS_Store），进不了 tarball；内容内联在清单里，装机时还原',
      };
      item.size = buf.length;
      item.sha256 = sha256(buf);
      item.blob_sha1 = blobSha1(buf);
      item.content_b64 = buf.toString('base64');
      declared.set(`${pkg.name} ${rel}`, item);
    }
  }
  prev.npm_stripped_files = [...declared.values()];

  const { packages, mismatches } = buildPackages(vendorDir, prev, tree);
  const fresh = { ...prev, generated_at: new Date().toISOString(), packages };
  // #86：清单 tmp+rename 原子写——writeFileSync 被 kill 曾把 MANIFEST 截断，
  // readManifest 失败后连 update 都无法自愈（装机副本无 git，只能手工修 JSON）。
  const manifestTmp = `${manifestPath(vendorDir)}.tmp`;
  writeFileSync(manifestTmp, JSON.stringify(fresh, null, 2), 'utf8');
  renameSync(manifestTmp, manifestPath(vendorDir));
  rmSync(tmp, { recursive: true, force: true });

  if (mismatches.length) {
    // 清单已写成新 commit（反映现状），但载荷与上游仍有出入 —— 抛错让上层非零退出。
    // 此时清单指向新 commit、载荷未完全对齐，后续 check / check-vendor 会指出具体文件。
    throw new Error(
      `落盘后载荷与上游 ${repo}@${commit.slice(0, 10)} 仍不一致（${mismatches.length} 处）：\n  ` +
      mismatches.slice(0, 20).join('\n  ') +
      '\n  → 清单已更新到新 commit，但载荷未完全对齐；跑 check 看具体是哪些文件。'
    );
  }

  return {
    applied: true,
    target_ref: targetRef,
    target_commit: commit,
    plan: plan.map((p) => ({ name: p.name, status: p.status || 'synced', before_files: p.before_files, after_files: p.after_files })),
    packages: fresh.packages.map((p) => ({ name: p.name, files: p.files, bytes: p.bytes })),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const cmd = argv[0] || 'verify';
const args = parseArgs(argv);

try {
  const vendorDir = resolve(typeof args.vendor === 'string' ? args.vendor : join(process.cwd(), 'vendor'));

  // **不在入口无条件建目录**：那样会在当前工作目录凭空造出一个空 vendor/，
  // 而空目录在 git 里不可见 → 提交内容看起来没问题，死引用门禁却会因
  // 「首段目录存在」而放行后续判定、进而对不存在的文件报死引用（假红）。
  // 只有 init / update 负责创建；其余子命令要求目录已存在。
  if (!['init', 'update'].includes(cmd) && !existsSync(vendorDir)) {
    reply({ ok: false, error: `vendor 目录不存在：${vendorDir}（先跑 init，或用 --vendor 指到已有目录）` }, 1);
  }

  if (cmd === 'init') {
    const m = await init(vendorDir, args);
    reply({ ok: true, data: { packages: m.packages.map((p) => p.name), commit: m.upstream.pinned_commit } });
  } else if (cmd === 'generate') {
    const m = await generate(vendorDir);
    reply({ ok: true, data: { packages: m.packages.length, files: m.packages.reduce((n, p) => n + p.files, 0) } });
  } else if (cmd === 'verify') {
    const r = verify(vendorDir);
    // ok 字段与退出码必须一致：ok=false 还退 0，调用方一 `&&` 就把失败串过去了。
    reply({ ok: r.drift_count === 0, data: r }, r.drift_count === 0 ? 0 : 1);
  } else if (cmd === 'check') {
    const r = await check(vendorDir);
    // 载荷与 pinned commit 不一致 = 完整性事故 → 非零退出；
    // 「上游有没有新版」只是行动项，不影响退出码（未知时 up_to_date 为 null）。
    reply({ ok: r.payload_matches_pinned, data: r }, r.payload_matches_pinned ? 0 : 1);
  } else if (cmd === 'update') {
    const ref = typeof args.ref === 'string' ? args.ref : (typeof args.tag === 'string' ? args.tag : null);
    const r = await update(vendorDir, ref, args.yes === true);
    reply({ ok: true, data: r });
  } else {
    log('用法：vendor-tool.mjs init|generate|verify|check|update [--vendor <dir>] [--ref <tag|commit>] [--yes]');
    reply({ ok: false, error: `未知子命令：${cmd}` }, 1);
  }
} catch (err) {
  log('失败：', err && err.stack ? err.stack : String(err));
  reply({ ok: false, error: (err && err.message) || String(err) }, 1);
}
