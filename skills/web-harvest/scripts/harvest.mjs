#!/usr/bin/env node
// web-harvest 主脚本：URL/本地HTML → 采集条目（raw+offline+assets+metadata.json）+ zip + .sha256
// I/O 契约：stdout 一行 JSON（ok 信封）；日志走 stderr；退出码 0/1。
// 运行时协议详见 skill-creator-v2 references/structure.md §5。
// 用法：node harvest.mjs "<url>" [--out <dir>] | pack "<local.html>" [--url <原url>] [--out <dir>] | --help

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = '0.2.0';
const SKILL_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_TIMEOUT = 25_000, ASSET_TIMEOUT = 20_000;
const PAGE_MAX = 10 * 1024 * 1024, ASSET_MAX = 30 * 1024 * 1024, TOTAL_MAX = 300 * 1024 * 1024, MAX_ASSETS = 150;
const ASSET_CONCURRENCY = 6; // 图片下载并发数（实测 62 张：串行 2.5 分钟 → 6 路约 25 秒；仍守限速）

// —— .env 三级链：系统环境变量 > <项目根>/.agents/.env > <技能目录>/.env（剥 BOM，不覆盖已有） ——
function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.endsWith(q)) v = v.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}
for (let dir = process.cwd(); ;) {
  loadEnvFile(join(dir, '.agents', '.env'));
  const parent = resolve(dir, '..');
  if (parent === dir) break;
  dir = parent;
}
loadEnvFile(join(SKILL_DIR, '.env'));

const log = (...a) => process.stderr.write(a.join(' ') + '\n');
const fail = (code, msg) => { process.stdout.write(JSON.stringify({ ok: false, error: `${code}: ${msg}` }) + '\n'); process.exit(1); };
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// —— Windows 安全文件名：去非法字符与结尾点空格，限长 ——
function safeName(s, max = 40) {
  const cleaned = String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, max).replace(/[. ]+$/g, '') || '';
}
function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// —— 解析 ——
function metaContent(html, prop) {
  const a = html.match(new RegExp(`<meta[^>]*(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i'));
  if (a) return a[1];
  const b = html.match(new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i'));
  return b ? b[1] : null;
}
const stripTags = (s) => s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

function parseWxMeta(html) {
  const title = metaContent(html, 'og:title') || stripTags(html.match(/<h1[^>]*id="activity-name"[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || null;
  const author = stripTags(html.match(/<span[^>]*id="js_name"[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '') || metaContent(html, 'og:article:author') || null;
  const description = metaContent(html, 'og:description') || null;
  let publishTime = (html.match(/var\s+createTime\s*=\s*['"]([^'"]+)['"]/i) || [])[1] || null;
  if (!publishTime) {
    const ct = (html.match(/var\s+ct\s*=\s*["'](\d{9,})["']/i) || [])[1];
    if (ct) publishTime = new Date(Number(ct) * 1000).toISOString();
  }
  if (!publishTime) publishTime = stripTags(html.match(/<em[^>]*id="publish_time"[^>]*>([\s\S]*?)<\/em>/i)?.[1] || '') || null;
  return { title, author, description, publishTime };
}

function charsetOf(html, contentType) {
  let m = (contentType || '').match(/charset=([\w-]+)/i);
  if (!m) m = html.slice(0, 2000).match(/<meta[^>]+charset=["']?([\w-]+)/i);
  return (m?.[1] || 'utf-8').toLowerCase();
}
function decodeHtml(buf, contentType) {
  const cs = charsetOf(buf.toString('latin1'), contentType);
  if (cs === 'utf-8' || cs === 'utf8') return buf.toString('utf8');
  try { return new TextDecoder(cs).decode(buf); } catch { return buf.toString('utf8'); }
}

// —— 图片资产提取：微信取 data-src（懒加载），通用取 src；data:/blob: 跳过 ——
// 返回 {raw, abs}：raw 是 HTML 里的原样字符串（含 &amp; 转义），改写离线版时按 raw 匹配；
// abs 是解码后的下载地址。按 abs 去重（同一图片的相对/绝对两种写法只采一次）。
function extractAssets(html, baseUrl) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    if (!raw || /^(data:|blob:|javascript:)/i.test(raw)) return;
    let abs = null;
    try { abs = new URL(raw.replace(/&amp;/g, '&'), baseUrl).href; } catch { /* 相对化失败则跳过 */ }
    if (!abs || !/^https?:/.test(abs) || seen.has(abs)) return;
    seen.add(abs);
    out.push({ raw, abs });
  };
  for (const tag of html.match(/<img\b[^>]*>/gi) || []) {
    const attr = (name) => (tag.match(new RegExp(`${name}=["']([^"']+)["']`, 'i')) || [])[1];
    push(attr('data-src'));
    push(attr('src'));
  }
  return out;
}

async function fetchWithRetry(url, headers, timeout, tries = 2) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep(1500);
    }
  }
  throw lastErr;
}

const CT_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg', 'image/avif': '.avif', 'image/bmp': '.bmp' };
function refererFor(assetUrl, isWx, pageUrl) {
  // 防盗链实测（references/weixin.md）：qpic.cn 必须带微信 Referer；其余站点模拟浏览器带上页 URL
  if (/(^|\.)qpic\.cn$/i.test(new URL(assetUrl).hostname)) return isWx ? 'https://mp.weixin.qq.com/' : undefined;
  return pageUrl || undefined;
}
async function downloadAsset(url, isWx, pageUrl) {
  const res = await fetchWithRetry(url, { 'User-Agent': UA, 'Accept': 'image/*,*/*;q=0.8', ...(refererFor(url, isWx, pageUrl) ? { Referer: refererFor(url, isWx, pageUrl) } : {}) }, ASSET_TIMEOUT);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const buf = Buffer.from(await res.arrayBuffer());
  if (ct.startsWith('text/') || buf.length > ASSET_MAX) throw new Error(`不可采（content-type=${ct || '未知'}, bytes=${buf.length}）`);
  const fmt = (url.match(/[?&]wx_fmt=(\w+)/i) || [])[1];
  const ext = CT_EXT[ct] || (fmt ? '.' + fmt.toLowerCase().replace(/jpeg/, 'jpg') : (url.match(/\.(jpe?g|png|gif|webp|svg|avif|bmp)(?=$|[?#])/i) || [])[1] ? '.' + (url.match(/\.(jpe?g|png|gif|webp|svg|avif|bmp)(?=$|[?#])/i)[1].toLowerCase()) : '.img');
  return { buf, ext, ct };
}

// —— zip 引擎后备链（不手搓格式，逐级校验 PK 魔数）——
// 实测结论（2026-11-29，详见 references/related-tools.md）：
//   pwsh-zipfile  唯一对中文条目名规范合规的引擎（.NET ZipArchive：UTF-8 名 + 正斜杠分隔符）
//   bsdtar / zip CLI  仅兜底（bsdtar 参数走 ANSI 中文变 '?'；zip CLI 只有 POSIX 宿主有）
//   注意：Compress-Archive 不进后备链——PS5.1 条目名按 ANSI 编码，中文必损坏（名字损坏 PK 校验查不出来）；
//   Git Bash 默认的 GNU tar 不能写 zip（产出假 zip 会被魔数校验拦下）
function makeZip(zipAbs, sourceDirAbs, entryName) {
  const esc = (s) => s.replace(/'/g, "''");
  const ps1 = join(dirname(zipAbs), `.wh-zip-${entryName}.ps1`);
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "Add-Type -AssemblyName System.IO.Compression",
    `$src = '${esc(join(sourceDirAbs, entryName))}'`,
    `$dst = '${esc(zipAbs)}'`,
    "if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }",
    "$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)",
    "try {",
    "  $base = (Get-Item -LiteralPath $src).FullName",
    "  $parent = [System.IO.Path]::GetDirectoryName($base)",
    "  Get-ChildItem -LiteralPath $base -Recurse -File | ForEach-Object {", // 只枚举条目内，避开 stage 里的 ps1/zip 自身
    "    $rel = $_.FullName.Substring($parent.Length + 1).Replace('\\', '/')", // 以父目录为基准 → zip 根 = 条目文件夹（契约见 SKILL.md）
    "    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null",
    "  }",
    "} finally { $zip.Dispose() }",
  ].join('\r\n');
  const attempts = [
    ['pwsh-zipfile', ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], process.cwd(), psScript],
    ['bsdtar', [join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), '-a', '-cf', basename(zipAbs), entryName], sourceDirAbs],
    ['zip', ['zip', '-r', '-q', basename(zipAbs), entryName], sourceDirAbs],
  ];
  const errors = [];
  try {
    for (const [engine, cmd, cwd, script] of attempts) {
      if (script) writeFileSync(ps1, '\ufeff' + script); // PS5.1 无 BOM 按 ANSI 读 .ps1，中文路径会损坏
      const r = spawnSync(cmd[0], cmd.slice(1), { cwd, stdio: 'pipe' });
      if (r.error) { const why = r.error.code === 'ENOENT' ? 'not found' : r.error.message; errors.push(`${engine}: ${why}`); log(`zip 引擎 ${engine} 失败: ${why}`); continue; }
      if (r.status !== 0) { const why = `exit ${r.status} ${(r.stderr || '').toString().trim().slice(0, 200)}`; errors.push(`${engine}: ${why}`); log(`zip 引擎 ${engine} 失败: ${why}`); continue; }
      try {
        const head = readFileSync(zipAbs).subarray(0, 4);
        if (head.equals(Buffer.from('PK\x03\x04'))) { log('zip 引擎:', engine); return engine; }
        errors.push(`${engine}: 产物非 zip（魔数 ${head.toString('hex')}）`);
      } catch (e) { errors.push(`${engine}: ${e.message}`); }
    }
  } finally {
    rmSync(ps1, { force: true });
  }
  throw Object.assign(new Error(errors.join('; ')), { code: 'ZIP_FAILED' });
}

const OFFLINE_FIX_CSS = '<style>#js_content{visibility:visible!important}</style>';
const OFFLINE_FIX_META = '<meta name="referrer" content="no-referrer">'; // 残留外链图（failed_assets 等）的防盗链兜底
const OFFLINE_FIX_JS = '<script>document.querySelectorAll("img[data-src]").forEach(function(i){if(!i.getAttribute("src"))i.setAttribute("src",i.getAttribute("data-src"))});</script>';

function rewriteOffline(html, replacements, isWx) {
  let out = html;
  if (isWx) out = out.replace(/\ssrc="data:[^"]*"/gi, ''); // 微信占位 src 才删；通用页的 data:src 是真图（内联 svg），不动
  for (const [raw, rel] of replacements) {
    out = out.split(raw).join(rel);
    const plain = raw.replace(/&amp;/g, '&');
    if (plain !== raw) out = out.split(plain).join(rel); // 未转义同形也替换
  }
  const head = OFFLINE_FIX_META + (isWx ? OFFLINE_FIX_CSS : '');
  const injectAt = out.search(/<\/head>/i);
  out = injectAt >= 0 ? out.slice(0, injectAt) + head + out.slice(injectAt) : head + out;
  out = out.replace(/<\/body>/i, OFFLINE_FIX_JS + '</body>');
  return out;
}

// —— 主流程 ——
async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('--help')) {
    process.stdout.write([
      '用法:',
      '  node harvest.mjs "<url>" [--out <目录>]        采集网页/微信文章（默认命令）',
      '  node harvest.mjs pack "<local.html>" [--url <原url>] [--out <目录>]  打包浏览器另存的 HTML',
      '',
      '产物: <采集根>/<来源>/<日期_标题slug>/ {raw.html, index.html, assets/, metadata.json}',
      '      + 同目录侧放 <日期_标题slug>.zip 与 .sha256；采集根缺省 ~/Web采集（WEB_HARVEST_DIR/--out 可覆盖）',
      '输出: stdout 一行 JSON {"ok":true,"data":{...}}；进度在 stderr',
    ].join('\n') + '\n');
    return;
  }

  const isPack = argv[0] === 'pack';
  const target = argv[0] === 'pack' ? argv[1] : argv[0];
  if (!target) fail('INVALID_INPUT', isPack ? 'pack 缺少 HTML 文件路径' : '缺少 URL 参数');
  const urlFlag = (() => { const i = argv.indexOf('--url'); return i >= 0 ? argv[i + 1] : undefined; })();
  const outFlag = (() => { const i = argv.indexOf('--out'); return i >= 0 ? argv[i + 1] : undefined; })();
  const root = resolve(outFlag || process.env.WEB_HARVEST_DIR || join(homedir(), 'Web采集'));
  mkdirSync(root, { recursive: true });

  const notes = [];
  const capturedAt = new Date().toISOString();
  let html, finalUrl = null, httpStatus = null, isWx = false;

  if (isPack) {
    const srcPath = resolve(target);
    if (!existsSync(srcPath)) fail('INVALID_INPUT', `文件不存在: ${srcPath}`);
    html = readFileSync(srcPath, 'utf8');
    if (urlFlag) { try { finalUrl = new URL(urlFlag).href; } catch { fail('INVALID_INPUT', '--url 不是合法 URL'); } }
    notes.push('source_type=packed：内容由浏览器渲染后另存，动态部分以保存时为准');
  } else {
    let u;
    try { u = new URL(target); } catch { fail('INVALID_INPUT', `不是合法 URL: ${target}`); }
    if (!/^https?:$/.test(u.protocol)) fail('INVALID_INPUT', '只支持 http/https URL');
    log('抓取页面:', u.href);
    const res = await fetchWithRetry(u.href, { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'zh-CN,zh;q=0.9' }, PAGE_TIMEOUT).catch((e) => fail('FETCH_FAILED', e.message));
    httpStatus = res.status;
    finalUrl = res.url || u.href;
    const ct = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > PAGE_MAX) fail('PAGE_TOO_LARGE', `页面 ${buf.length} 字节超过 ${PAGE_MAX} 上限`);
    html = decodeHtml(buf, ct);
    if (!res.ok) fail('HTTP_STATUS', `页面返回 HTTP ${httpStatus}（${finalUrl}）`);
  }

  isWx = /mp\.weixin\.qq\.com/.test(finalUrl || '') || (!!html && html.includes('js_content') && html.includes('rich_media'));

  // 微信异常态识别：识别到即停（references/weixin.md 红线：不重试轰炸、不绕验证）
  if (isWx && !isPack && !html.includes('js_content')) {
    if (/环境异常|操作频繁|请完成验证|完成验证后/.test(html)) fail('WX_VERIFY_PAGE', '命中微信反爬验证页——隔几分钟可再试一次，连续失败请走浏览器路线（gsd browser 渲染后另存 HTML → pack），不要反复重试');
    if (/撤回|违规无法查看|此内容发送失败并已删除/.test(html)) fail('HTTP_STATUS', '文章已撤回/删除/违规不可见（终态，不做绕过）');
    fail('WX_NO_CONTENT', `页面里没有 js_content（title=${stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '') || '未知'}），疑似被拦截或非文章页`);
  }

  const meta = isWx ? parseWxMeta(html) : {
    title: metaContent(html, 'og:title') || stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '') || null,
    author: metaContent(html, 'og:article:author') || null,
    description: metaContent(html, 'og:description') || null,
    publishTime: null,
  };
  if (!isPack && !isWx) {
    const bodyText = stripTags(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ''));
    const scriptCount = (html.match(/<script\b/gi) || []).length;
    if (bodyText.length < 300 && scriptCount > 5) notes.push('疑似 SPA/JS 渲染页：本次抓到的 HTML 正文极少，建议改走浏览器路线重新采集（references/generic-pages.md）');
  }
  if (/<mpvideo|<mpvoice|<iframe/i.test(html)) notes.push('页面含视频/音频/内嵌内容，本版本未采集');

  // —— 组织：root/<来源>/<日期_slug>/；同名冲突 -2/-3 ——
  const site = (() => { try { return new URL(finalUrl || 'about:blank').hostname || 'unknown'; } catch { return isPack && !finalUrl ? 'packed' : 'unknown'; } })();
  const sourceDir = safeName(isWx ? (meta.author || site) : site, 40) || 'site';
  const entryBase = `${localDate()}_${safeName(meta.title, 40) || 'page'}`;
  let entryName = entryBase;
  for (let i = 2; existsSync(join(root, sourceDir, entryName)); i++) entryName = `${entryBase}-${i}`;
  const sourceAbs = join(root, sourceDir);

  const assetUrls = extractAssets(html, finalUrl || (isPack ? 'file://' + resolve(target) : 'about:blank'));
  const truncated = assetUrls.length > MAX_ASSETS;
  const queue = truncated ? assetUrls.slice(0, MAX_ASSETS) : assetUrls;
  if (truncated) notes.push(`页内图片超过 ${MAX_ASSETS} 上限，已截断（完整清单见 raw.html）`);

  // 先在临时目录组装，全部成功才搬正（失败不留半成品）
  const stage = join(root, `.tmp-web-harvest-${process.pid}-${Date.now()}`);
  const entryAbs = join(stage, entryName);
  mkdirSync(join(entryAbs, 'assets'), { recursive: true });
  log(`目标: ${join(sourceDir, entryName)}（图片 ${queue.length} 张）`);

  const replacements = [];
  const files = [];
  const failedAssets = [];
  let totalBytes = 0, okCount = 0;
  try {
    const rawPath = join(entryAbs, 'raw.html');
    writeFileSync(rawPath, html);
    files.push({ file: 'raw.html', bytes: statSync(rawPath).size, role: 'raw' });

    // 图片并发下载：实测串行 62 张 ≈ 2.5 分钟（每张 ~2.3s 网络 RTT），6 路并发 ≈ 25 秒。
    // 仍守限速红线：每张之间 sleep(80)，并发上限 6（不轰炸）。
    let cursor = 0;
    let stopped = false;
    const worker = async () => {
      while (cursor < queue.length && !stopped) {
        const i = cursor++;
        const { raw, abs } = queue[i];
        try {
          const { buf, ext } = await downloadAsset(abs, isWx, finalUrl);
          totalBytes += buf.length;
          if (totalBytes > TOTAL_MAX) { notes.push(`资产总量超过 ${TOTAL_MAX} 字节上限，停止扩采`); stopped = true; break; }
          const name = `img-${String(++okCount).padStart(3, '0')}${ext}`;
          writeFileSync(join(entryAbs, 'assets', name), buf);
          files.push({ file: `assets/${name}`, bytes: buf.length, role: 'asset', source: abs }); // source=绝对 URL，供蒸馏侧重写图片引用
          replacements.push([raw, `assets/${name}`]); // 按 HTML 原样串匹配改写（含 &amp; 转义形态，见 rewriteOffline）
          log(`图片 ${++doneCount}/${queue.length}`);
        } catch (e) {
          failedAssets.push(abs);
          log(`资产失败: ${abs} → ${e.message}`);
        }
        await sleep(80); // 轻微限速（并发下仍守节奏）
      }
    };
    let doneCount = 0;
    await Promise.all(Array.from({ length: Math.min(ASSET_CONCURRENCY, queue.length) }, worker));

    const indexPath = join(entryAbs, 'index.html');
    writeFileSync(indexPath, rewriteOffline(html, replacements, isWx));
    files.push({ file: 'index.html', bytes: statSync(indexPath).size, role: 'offline' });

    const metadata = {
      schema: 'web-harvest/1',
      captured_at: capturedAt,
      captured_by: `web-harvest/${VERSION}`,
      source_type: isPack ? 'packed' : isWx ? 'weixin' : 'generic',
      url: isPack ? (urlFlag || null) : new URL(target).href,
      final_url: finalUrl,
      site,
      title: meta.title,
      author: meta.author,
      description: meta.description,
      publish_time: meta.publishTime,
      http_status: httpStatus,
      raw_html_sha256: sha256(readFileSync(rawPath)),
      counts: { assets_total: assetUrls.length, assets_ok: okCount, assets_failed: failedAssets.length },
      files,
      failed_assets: failedAssets,
      zip: null, // 搬正后补上（zip 自身哈希在旁边 .sha256，避免自引用）
      notes,
    };
    const metaPath = join(entryAbs, 'metadata.json');
    writeFileSync(metaPath, JSON.stringify(metadata, null, 2) + '\n');
    files.push({ file: 'metadata.json', bytes: statSync(metaPath).size, role: 'metadata' });

    log('打包 zip…');
    const zipName = `${entryName}.zip`;
    const engine = makeZip(join(stage, zipName), stage, entryName);
    const zipBuf = readFileSync(join(stage, zipName));
    writeFileSync(join(stage, `${zipName}.sha256`), `${sha256(zipBuf)}  ${zipName}\n`);
    metadata.zip = { file: `../${zipName}`, bytes: zipBuf.length };
    writeFileSync(metaPath, JSON.stringify(metadata, null, 2) + '\n'); // zip 内的 metadata 同步补上 zip 指针

    // 搬正：stage/<entry> → root/<来源>/<entry>，zip 与 .sha256 侧放
    mkdirSync(sourceAbs, { recursive: true });
    const finalEntry = join(sourceAbs, entryName);
    cpSync(entryAbs, finalEntry, { recursive: true });
    cpSync(join(stage, zipName), join(sourceAbs, zipName));
    cpSync(join(stage, `${zipName}.sha256`), join(sourceAbs, `${zipName}.sha256`));

    log('完成（引擎:', engine + '）');
    process.stdout.write(JSON.stringify({
      ok: true,
      data: {
        id: `${sourceDir}/${entryName}`,
        dir: finalEntry,
        zip: join(sourceAbs, zipName),
        zip_sha256_file: join(sourceAbs, `${zipName}.sha256`),
        title: meta.title,
        author: meta.author,
        publish_time: meta.publishTime,
        assets: { total: assetUrls.length, ok: okCount, failed: failedAssets.length },
        notes,
      },
    }) + '\n');
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// 直接执行时才跑 main；被测试文件 import 时无副作用（纯函数已导出供 scripts/test 使用）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => fail(e.code || 'HARVEST_FAILED', e.message));
}
export { safeName, localDate, metaContent, parseWxMeta, extractAssets, rewriteOffline, decodeHtml, makeZip };
