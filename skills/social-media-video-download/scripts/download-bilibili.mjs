#!/usr/bin/env node
/**
 * B 站链接下载/信息查询 CLI（Agent 驱动，复用 yt-dlp 引擎，不经插件、不碰用户浏览器）。
 *
 * 引擎：yt-dlp 的 bilibili extractor——WBI 签名、DASH 音视频合流、风控参数
 * 全部由上游维护，本脚本不实现任何 B 站请求逻辑（B 站改版时 engine-update 即可）。
 * 本脚本只负责：链接解析、目录约定（作者文件夹）、Civitai 式元数据 sidecar、封面落盘。
 * 引擎手册（支持范围/扩展判断/命令速查/本机坑）：references/yt-dlp.md
 *
 * 配置优先级：系统环境变量 > <项目根>/.agents/.env > <技能目录>/.env
 * stdout 只输出一行 JSON；日志走 stderr；成功退出 0、失败退出 1。
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = resolve(__dirname, "..");

// ---------- .env 三级查找（与 douyin-download 同规则，剥 UTF-8 BOM） ----------
function loadEnvFile(p) {
  if (!fs.existsSync(p)) return;
  const text = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.endsWith(q)) v = v.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}
for (let dir = process.cwd(); ; ) {
  loadEnvFile(join(dir, ".agents", ".env"));
  const parent = resolve(dir, "..");
  if (parent === dir) break;
  dir = parent;
}
loadEnvFile(join(SKILL_ROOT, ".env"));

const log = (...a) => console.error("[bilibili]", ...a);
const reply = (payload, code = 0) => {
  process.stdout.write(JSON.stringify(payload) + "\n");
  process.exit(code);
};

// ---------- CLI 解析 ----------
const COMMANDS = new Set(["info", "engine-check", "engine-update", "help"]);
const OPT_WITH_VALUE = new Set(["--dir", "--original-url"]);
const argv = process.argv.slice(2);
const positionals = [];
const flags = new Set();
const optVals = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (OPT_WITH_VALUE.has(a)) { optVals[a] = argv[++i]; continue; }
  if (a.startsWith("--")) { flags.add(a); continue; }
  positionals.push(a);
}
const has = (n) => flags.has(n);
const cmd = positionals.length && COMMANDS.has(positionals[0]) ? positionals[0] : null;
const input = cmd ? positionals[1] : positionals[0];

const DOWNLOAD_DIR = optVals["--dir"] || process.env.BILI_DOWNLOAD_DIR || "";
// 原链覆盖：百度聚合页等上游路由调用时传入，sidecar originalUrl 记录用户最初分享的链接
const ORIGINAL_URL = optVals["--original-url"] || "";
const COOKIES = process.env.YT_DLP_COOKIES || "";
const ALL_PARTS = has("--all");
const FORCE = has("--force");

const USAGE =
  "用法：download-bilibili.mjs <链接或分享文本|[命令]> [参数]\n" +
  "默认动作：给链接直接下载（作者文件夹命名 + 元数据 sidecar + 封面）。\n" +
  "\n" +
  "命令：\n" +
  "  info <链接>        只读元数据不下载：标题/UP主/分P/时长/标签/最高画质（stdout JSON）\n" +
  "  engine-check       环境自检：yt-dlp 版本、ffmpeg、下载目录配置（stdout JSON）\n" +
  "  engine-update      升级 yt-dlp 引擎（B站改版批量失败时的第一动作）\n" +
  "  help               本帮助（--help 同）\n" +
  "\n" +
  "下载参数：\n" +
  "  --dir <目录>       临时覆盖下载目录（默认读 .agents/.env 的 BILI_DOWNLOAD_DIR）\n" +
  "  --all              多P视频全部分P下载（默认只下P1；文件名 -P<序号>）\n" +
  "  --force            覆盖已存在文件（默认跳过）\n" +
  "\n" +
  "示例：\n" +
  '  node download-bilibili.mjs "https://b23.tv/BV1N4sG66Eph"\n' +
  '  node download-bilibili.mjs "BV1N4sG66Eph" --dir "D:\\其他目录" --all\n' +
  '  node download-bilibili.mjs info "https://www.bilibili.com/video/BV1N4sG66Eph"\n' +
  "\n" +
  "stdout：一行 JSON {\"ok\":true,\"data\":...} 或 {\"ok\":false,\"error\":\"...\"}；日志走 stderr。\n" +
  "配置键：BILI_DOWNLOAD_DIR（必填）、YT_DLP_PATH、YT_DLP_COOKIES（手动导出；禁止自动读浏览器登录态）。";

// ---------- 工具 ----------
const YTDLP_SPAWN_ENV = { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" };

function sha256File(filePath) {
  // node:crypto 增量哈希，内存安全（大文件适用）
  return new Promise((resolveP, rejectP) => {
    const h = createHash("sha256");
    fs.createReadStream(filePath)
      .on("data", (c) => h.update(c))
      .on("end", () => resolveP(h.digest("hex")))
      .on("error", rejectP);
  });
}

function findYtDlp() {
  const envPath = process.env.YT_DLP_PATH || "";
  if (envPath && fs.existsSync(envPath)) return envPath;
  const cmdName = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(cmdName, ["yt-dlp"], { encoding: "utf8" });
  const first = (r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  if (first) return first;
  throw new Error(
    "找不到 yt-dlp。安装独立 exe 并加入 PATH，或在 .agents/.env 配置：\n  YT_DLP_PATH=D:\\完整路径\\yt-dlp.exe"
  );
}

function findFfmpeg() {
  const cmdName = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(cmdName, ["ffmpeg"], { encoding: "utf8" });
  return (r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || null;
}

function tail(s, n = 15) {
  return String(s || "").split(/\r?\n/).filter(Boolean).slice(-n).join("\n");
}
function ytDlpFail(msg, stderr) {
  return `${msg}（yt-dlp 退出码非 0）：\n${tail(stderr)}`;
}

// 解析输入：BV 号 / av 号直接构造；b23.tv 短链需要重定向；
// 支持带【】-哔哩哔哩】这类分享文本。
function extractBiliRef(str) {
  const raw = String(str).trim();
  const urlM = raw.match(/https?:\/\/[^\s"'<>]+/);
  const url = urlM ? urlM[0] : null;
  const bv = raw.match(/BV[0-9A-Za-z]{10}/);
  if (bv) return { target: `https://www.bilibili.com/video/${bv[0]}`, sourceUrl: url || bv[0] };
  const av = raw.match(/\bav(\d{3,})\b/i);
  if (av) return { target: `https://www.bilibili.com/video/av${av[1]}`, sourceUrl: url || `av${av[1]}` };
  if (url && /b23\.tv\//i.test(url)) return { target: url, sourceUrl: url, short: true };
  if (url && /bilibili\.com\//i.test(url)) return { target: url, sourceUrl: url };
  if (url) throw new Error(`链接不是 B 站（b23.tv / bilibili.com）：${url}`);
  throw new Error("输入里没有 B 站链接、BV 号或 av 号");
}

async function resolveInput(str) {
  const ref = extractBiliRef(str);
  if (!ref.short) return { url: ref.target, sourceUrl: ref.sourceUrl };
  log("短链解析：", ref.target);
  const res = await fetch(ref.target, {
    redirect: "follow",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
    },
  });
  const finalUrl = res.url || "";
  log("重定向到：", finalUrl);
  const bv = finalUrl.match(/BV[0-9A-Za-z]{10}/);
  if (bv) return { url: `https://www.bilibili.com/video/${bv[0]}`, sourceUrl: ref.sourceUrl };
  const av = finalUrl.match(/\bav(\d{3,})/i);
  if (av) return { url: `https://www.bilibili.com/video/av${av[1]}`, sourceUrl: ref.sourceUrl };
  const html = await res.text().catch(() => "");
  const bv2 = html.match(/BV[0-9A-Za-z]{10}/);
  if (bv2) return { url: `https://www.bilibili.com/video/${bv2[0]}`, sourceUrl: ref.sourceUrl };
  throw new Error(`短链解析不出 BV/av 号：${ref.target} → ${finalUrl || "(无重定向)"}`);
}

// Phase 1：元数据（-J 模拟不下载）。-J 输出是 ensure_ascii 的 JSON（纯 ASCII），
// 天然免疫 yt-dlp exe 输出层剥非 ASCII 的问题（详见 references/yt-dlp.md）。
function fetchEntries(ytDlp, url, itemArgs) {
  log("读取作品元数据…");
  const meta = spawnSync(ytDlp, ["-J", "--socket-timeout", "20", ...itemArgs, url], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: YTDLP_SPAWN_ENV, timeout: 120000,
  });
  if (meta.status !== 0) throw new Error(ytDlpFail("拿不到作品元数据", meta.stderr));
  let j;
  try {
    j = JSON.parse(meta.stdout);
  } catch {
    throw new Error(`元数据 JSON 解析失败。stderr 尾部：\n${tail(meta.stderr)}`);
  }
  const entries = j._type === "playlist" && Array.isArray(j.entries)
    ? j.entries.filter(Boolean) : [j];
  if (!entries.length) throw new Error("没有可下载的分 P");
  return entries;
}

// ---------- 子命令 ----------
function engineCheck() {
  const data = {
    ytdlp: null,
    ffmpeg: null,
    downloadDir: process.env.BILI_DOWNLOAD_DIR || null,
    cookies: COOKIES || null,
  };
  try {
    const ytdlp = findYtDlp();
    const v = spawnSync(ytdlp, ["--version"], { encoding: "utf8", timeout: 30000 });
    data.ytdlp = { path: ytdlp, version: (v.stdout || "").trim() || null };
  } catch (e) {
    data.ytdlp = { error: e.message };
  }
  const ff = findFfmpeg();
  data.ffmpeg = ff ? { path: ff } : { error: "未找到（DASH 音视频合流必需）" };
  if (data.downloadDir) data.downloadDirExists = fs.existsSync(data.downloadDir);
  return data;
}

function engineUpdate() {
  const ytdlp = findYtDlp();
  log("升级 yt-dlp 引擎（yt-dlp -U）…");
  const r = spawnSync(ytdlp, ["-U"], {
    encoding: "utf8", timeout: 180000, env: YTDLP_SPAWN_ENV,
  });
  const msg = tail(((r.stderr || "") + "\n" + (r.stdout || "")).trim(), 8);
  if (r.status !== 0) throw new Error(`yt-dlp -U 失败：\n${msg}`);
  return { message: msg };
}

function infoReport(sourceUrl, entries) {
  const e0 = entries[0];
  const heights = (e0.formats || []).map((f) => f.height).filter(Boolean);
  const parts = entries.map((e) => ({
    p: e.playlist_index ?? 1, id: e.id, title: e.title || "", duration: e.duration ?? null,
  }));
  const truncated = parts.length > 20;
  return {
    contentId: e0.id || null,
    author: e0.uploader || "未知作者",
    uploaderId: e0.uploader_id ?? null,
    title: e0.title || "",
    tags: Array.isArray(e0.tags) ? e0.tags : [],
    duration: e0.duration ?? null,
    maxQuality: heights.length ? `${Math.max(...heights)}p` : null,
    partsCount: entries.length,
    parts: truncated ? parts.slice(0, 20) : parts,
    ...(truncated ? { partsTruncatedTo: 20 } : {}),
    canonicalUrl: e0.id ? `https://www.bilibili.com/video/${e0.id}` : sourceUrl,
    originalUrl: sourceUrl,
    thumbnail: e0.thumbnail ?? null,
  };
}

// ---------- 主流程 ----------
async function main() {
  if (cmd === "engine-check") return engineCheck();
  if (cmd === "engine-update") return engineUpdate();

  if (!input) {
    console.error(USAGE);
    process.exit(1);
  }
  const ytDlp = findYtDlp();
  const { url, sourceUrl } = await resolveInput(input);
  log("目标：", url);

  // 分 P 选择：?p=N 只下第 N P；默认 P1；--all 全部
  const pM = String(input).match(/[?&]p=(\d+)/);
  const pickItems = ALL_PARTS ? null : pM ? pM[1] : "1";
  const itemArgs = pickItems ? ["--playlist-items", String(pickItems)] : [];

  const entries = fetchEntries(ytDlp, url, itemArgs);
  log(`标题：${entries[0].title}　UP主：${entries[0].uploader || "?"}　分 P：${entries.length}`);
  if (cmd === "info") return infoReport(sourceUrl, entries);

  // ---- 下载模式 ----
  if (!DOWNLOAD_DIR) {
    throw new Error(
      "未配置下载目录。请在项目根目录 .agents/.env 里加一行：\n" +
        "  BILI_DOWNLOAD_DIR=D:\\你的目录\n（参照技能目录下 .env.example）"
    );
  }

  const tpl = ALL_PARTS
    ? "%(uploader|未知作者)s/%(uploader|未知作者)s-%(id)s-P%(playlist_index)s.%(ext)s"
    : "%(uploader|未知作者)s/%(uploader|未知作者)s-%(id)s.%(ext)s";

  // 产物路径推导（uploader 来自 ASCII 转义的 -J，无编码风险；与 yt-dlp 命名模板一致）
  const expectedPaths = entries.map((e) => {
    const up = e.uploader || e.uploader_id || "未知作者";
    const pIdx = ALL_PARTS ? `-P${e.playlist_index ?? 1}` : "";
    return join(DOWNLOAD_DIR, up, `${up}-${e.id}${pIdx}.mp4`);
  });

  // 预检：全部产物已存在时直接跳过 yt-dlp——--embed-metadata 会对已存在文件反复 remux，
  // 造成 hash 无谓漂移、sidecar 失真。预检推导错误时自然回落到正常下载流程，无副作用。
  let paths = null;
  if (!FORCE && expectedPaths.every((fp) => fs.existsSync(fp))) {
    paths = expectedPaths;
    log("全部产物已存在，跳过下载");
  }

  // Phase 2：下载。h264+aac 优先（mp4 兼容），DASH 合流需要 ffmpeg。
  if (!paths) {
    const dlArgs = [
      "--quiet", "--no-warnings", "--no-progress",
      // fail-fast：默认 retries=10 且 --quiet 会静音重试告警，一次 CDN 抖动被放大成几分钟静默挂死
      "--retries", "3", "--fragment-retries", "3", "--socket-timeout", "20",
      "-S", "res,vcodec:h264,acodec:aac", "--merge-output-format", "mp4",
      "--embed-metadata",
      "-P", DOWNLOAD_DIR, "-o", tpl,
      ...itemArgs,
      ...(FORCE ? ["--force-overwrites"] : []),
      ...(COOKIES ? ["--cookies", COOKIES] : []),
      // %(filepath)j = json.dumps(ensure_ascii=True)：纯 ASCII 输出，JSON.parse 后路径精确还原。
      // 绝不能用裸文本 print 取含中文的值——本机实测 exe 会把非 ASCII 全部剥掉。
      "--print", "after_move:%(filepath)j",
      url,
    ];
    const dl = spawnSync(ytDlp, dlArgs, {
      encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: YTDLP_SPAWN_ENV,
    });
    // stdout 里取 after_move:%(filepath)j 打印的最终路径（JSON 转义字符串行，纯 ASCII）
    const printed = [];
    for (const line of (dl.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      if (/^".*"$/s.test(line)) {
        try {
          const v = JSON.parse(line);
          if (typeof v === "string" && v) printed.push(v);
        } catch { /* 非 JSON 行忽略 */ }
      }
    }
    if (!printed.length && dl.status !== 0) throw new Error(ytDlpFail("下载失败", dl.stderr));
    if (printed.length) {
      paths = printed;
    } else {
      // 兜底：--print 未返回路径时按预检推导挑存在的
      log("警告：--print 未返回路径，按元数据推导产物路径");
      paths = expectedPaths.filter((fp) => fs.existsSync(fp));
      if (!paths.length) throw new Error(ytDlpFail("下载失败且找不到产物", dl.stderr));
    }
    if (dl.status !== 0) log("警告：部分分 P 可能失败，stderr 尾部：\n" + tail(dl.stderr, 8));
  }
  if (paths.length !== entries.length) {
    log(`警告：产物数(${paths.length})与分 P 数(${entries.length})不一致，按实际产物处理`);
  }

  const files = [];
  for (let i = 0; i < paths.length; i++) {
    const entry = entries[Math.min(i, entries.length - 1)];
    const fp = resolve(paths[i]);
    if (!fs.existsSync(fp)) throw new Error(`下载产物不存在：${fp}`);
    const st = fs.statSync(fp);
    files.push({
      path: fp,
      rel: path.relative(DOWNLOAD_DIR, fp).replace(/\\/g, "/"),
      bytes: st.size,
      sha256: await sha256File(fp),
      entry,
    });
    log(`完成 ${i + 1}/${paths.length}：${fp}（${Math.round(st.size / 1024 / 1024)} MB）`);
  }

  // 元数据 sidecar（Civitai 模式）：与媒体同目录同名 .json；已存在不覆盖。
  // files[].file 相对于 sidecar 自身，文件夹整体搬移后溯源不丢。
  for (const f of files) {
    const base = f.path.replace(/\.[^.]+$/, "");
    const entry = f.entry;
    const isPart = ALL_PARTS || /-P\d+\./.test(path.basename(f.path));
    const sidecarPath = `${base}.json`;
    if (fs.existsSync(sidecarPath) && !FORCE) {
      log("元数据已存在：", sidecarPath);
      continue;
    }
    const sidecar = {
      schema: 1,
      platform: "bilibili",
      contentId: entry.id || null,
      author: entry.uploader || entry.uploader_id || "未知作者",
      title: entry.title || "",
      tags: Array.isArray(entry.tags) ? entry.tags : [],
      originalUrl: ORIGINAL_URL || sourceUrl,
      canonicalUrl: entry.id ? `https://www.bilibili.com/video/${entry.id}` : sourceUrl,
      uploaderId: entry.uploader_id ?? null,
      mediaType: "video",
      duration: entry.duration ?? null,
      downloadedAt: new Date().toISOString(),
      files: [{ file: path.basename(f.path), bytes: f.bytes, sha256: f.sha256 }],
    };
    if (isPart) sidecar.part = entry.playlist_index ?? null;
    fs.writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2) + "\n");
    log("元数据：", sidecarPath);
  }

  // 封面：与首个媒体同名 .png（失败不致命）
  const coverUrl = files[0]?.entry?.thumbnail;
  if (coverUrl) {
    const coverPath = files[0].path.replace(/\.[^.]+$/, "") + ".png";
    if (!fs.existsSync(coverPath)) {
      try {
        const res = await fetch(coverUrl, {
          headers: {
            Referer: "https://www.bilibili.com/",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
          },
        });
        if (res.ok) {
          fs.writeFileSync(coverPath, Buffer.from(await res.arrayBuffer()));
          log("封面：", coverPath);
        } else log(`封面下载失败（HTTP ${res.status}，不致命）`);
      } catch (e) {
        log("封面下载失败（不致命）：", String(e));
      }
    }
  }

  log("完成");
  return {
    contentId: entries[0].id || null,
    author: entries[0].uploader || "未知作者",
    title: (entries[0].title || "").slice(0, 80),
    duration: entries[0].duration ?? null,
    dir: DOWNLOAD_DIR,
    files: files.map((f) => ({ file: f.rel, bytes: f.bytes, sha256: f.sha256 })),
  };
}

// ---------- 入口 ----------
if (has("--help") || cmd === "help") {
  console.error(USAGE);
  process.exit(0);
}
if (argv.length === 0) {
  console.error(USAGE);
  process.exit(1);
}

let payload, code = 0;
try {
  payload = { ok: true, data: await main() };
} catch (err) {
  log("失败");
  payload = { ok: false, error: (err && err.message) || String(err) };
  code = 1;
}
reply(payload, code);
