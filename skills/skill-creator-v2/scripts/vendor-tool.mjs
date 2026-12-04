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
//
// 依赖方向：本工具是**底层能力**，只依赖标准库与 GitHub 公共 API；
//           不反向依赖任何业务技能。

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

const MANIFEST_SCHEMA = 'vendor-manifest@1';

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

/** 列出目录下所有文件（相对路径，posix 分隔符），跳过 .git / node_modules */
function listFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const full = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(dir, '');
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

// ── generate：与上游 pinned commit 对账后重算清单（联网） ───────────────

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
  const skillRoot = dirname(resolve(vendorDir));
  const packages = [];
  const mismatches = [];

  for (const pkg of m.packages) {
    const dir = localDirOf(skillRoot, vendorDir, pkg);
    if (!existsSync(dir)) {
      throw new Error(`包 ${pkg.name} 的载荷目录不存在：${pkg.local_path}（先跑 update --yes 落盘）`);
    }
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
      if (!upPath.startsWith(`${pkg.upstream_path.replace(/\/+$/, '')}/`)) continue;
      const rel = upPath.slice(pkg.upstream_path.replace(/\/+$/, '').length + 1);
      if (!contents[rel]) mismatches.push(`${pkg.name}/${rel}：上游有、本地缺`);
    }
    packages.push({ ...pkg, files: Object.keys(contents).length, bytes, contents });
  }

  if (mismatches.length) {
    throw new Error(
      `载荷与上游 ${repo}@${commit.slice(0, 10)} 不一致（${mismatches.length} 处）：\n  ` +
      mismatches.slice(0, 20).join('\n  ') +
      '\n  → generate 拒绝改写清单（否则「只读」门禁会被自己生产的数据解除）。上游若已更新，跑 update --yes。'
    );
  }

  const out = { ...m, generated_at: new Date().toISOString(), packages };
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
  let latestTag = null;
  let latestCommit = null;
  let newerAvailable = false;
  try {
    const release = await gh(`/repos/${repo}/releases/latest`);
    latestTag = release.tag_name;
    latestCommit = release.target_commitish && /^[0-9a-f]{40}$/.test(release.target_commitish)
      ? release.target_commitish
      : (await gh(`/repos/${repo}/git/ref/tags/${latestTag}`)).object.sha;
    newerAvailable = latestTag !== m.upstream.pinned_tag;
  } catch (e) {
    log('取上游最新 release 失败（不影响「载荷 vs pinned commit」的结论）：', e.message);
  }

  return {
    repo,
    pinned_tag: m.upstream.pinned_tag,
    pinned_commit: commit,
    payload_matches_pinned: localDrift === 0,
    payload_drift_count: localDrift,
    latest_tag: latestTag,
    latest_commit: latestCommit,
    newer_available: newerAvailable,
    up_to_date: localDrift === 0 && !newerAvailable,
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

  for (const p of plan) {
    if (p.status === 'missing_upstream') continue;
    const src = join(skillsRoot, p.pkg_name);
    rmSync(p.dst, { recursive: true, force: true });
    cpSync(src, p.dst, { recursive: true });
    log('已同步：', p.name);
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
  writeFileSync(manifestPath(vendorDir), JSON.stringify(prev, null, 2), 'utf8');

  // 重算清单（与上游逐文件对账；此时本地字节来自上游 tarball，应当全部一致）
  const fresh = await generate(vendorDir);
  rmSync(tmp, { recursive: true, force: true });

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
    reply({ ok: r.drift_count === 0, data: r });
  } else if (cmd === 'check') {
    reply({ ok: true, data: await check(vendorDir) });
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
