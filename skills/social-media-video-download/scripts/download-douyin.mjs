#!/usr/bin/env node
/**
 * 抖音单链接下载（Agent 驱动浏览器，不经插件）。
 *
 * 流程：解析链接（支持短链/分享文本）→ 起独立 profile 的 Chrome（不碰日常会话）
 * → 页面上下文调 detail 接口（未登录可下公开作品）→ Node 流式下载 → 写入配置目录。
 * 文件命名与插件一致：作者-唯一ID。
 *
 * 配置优先级：系统环境变量 > <项目根>/.agents/.env > <技能目录>/.env
 *
 * stdout 只输出一行 JSON；日志走 stderr；成功退出 0、失败退出 1。
 */

import { spawn, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = resolve(__dirname, "..");

// ---------- .env 三级查找（剥 UTF-8 BOM，不覆盖已有环境变量） ----------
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

const log = (...a) => console.error("[douyin]", ...a);

// 运行时前置检查（Node ≥22 与全局 WebSocket）：缺失时明确报错，别让 Agent 去猜
const { requireRuntime } = await import("./runtime-check.mjs");
requireRuntime("[douyin]");
const reply = (payload, code = 0) => {
  process.stdout.write(JSON.stringify(payload) + "\n");
  process.exit(code);
};

// ---------- CLI ----------
const args = process.argv.slice(2);
const has = (n) => args.includes(n);
const opt = (n, d = undefined) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const USAGE =
  "用法：download-douyin.mjs \"<抖音链接或分享文本>\" [--dir <目录>] [--force] [--show-browser]\n" +
  "  下载目录默认读 .agents/.env 的 DOUYIN_DOWNLOAD_DIR；--dir 可临时覆盖。\n" +
  "  默认无头模式（不弹窗）；--force 覆盖已存在文件；--show-browser 显示浏览器窗口（调试用）。";
if (has("--help")) {
  console.error(USAGE);
  process.exit(0);
}
if (args.length === 0) {
  console.error(USAGE);
  process.exit(1);
}

const DOWNLOAD_DIR = opt("--dir") || process.env.DOUYIN_DOWNLOAD_DIR || "";
const CHROME_PATH_ENV = process.env.CHROME_PATH || "";
const DEBUG_PORT = Number(process.env.DOUYIN_DEBUG_PORT || 9777);
const PROFILE_DIR = process.env.DOUYIN_PROFILE_DIR || join(os.tmpdir(), "douyin-download-profile");
// 升级接缝：指定外部浏览器的 CDP 端点（如指纹浏览器/已开调试口的 Chrome），
// 设置后脚本不再自己起浏览器，连上去取数据。任何支持 CDP 的浏览器都能接入。
const CDP_URL = opt("--cdp") || process.env.DOUYIN_CDP_URL || "";

// ---------- 工具 ----------
// Chrome/Chromium 探测：覆盖 Windows / macOS / Linux 常见安装位置。
// 找不到就报错并指路（CHROME_PATH 覆盖，或 --cdp 连外部浏览器）。
function findChrome() {
  const candidates = [
    CHROME_PATH_ENV,
    // Windows
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    path.join(os.homedir(), "AppData/Local/Google/Chrome/Application/chrome.exe"),
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    // Linux
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error(
    "找不到 Chrome/Chromium（已探测 Windows/macOS/Linux 常见安装位置）。" +
    "可在 .agents/.env 配置 CHROME_PATH=<完整路径>，或用 --cdp <端点> 连外部浏览器。"
  );
}

// 端口探测用共享模块 port-scan.mjs（含 bug 复盘与自测），不重复实现。
const { findFreePort } = await import("./port-scan.mjs");

function sanitizeName(name) {
  // 与插件 getSafeFilename 同规则：去符号、保留中日韩文，截 20 字
  return (name || "").replace(/[^\w.\-\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff\u0370-\u03ff\u0600-\u06ff\u00c0-\u00ff]/g, "").slice(0, 20);
}

function parseTags(desc) {
  // 抖音标签形如 "#了不起的精讲团#影视解说#识骨寻踪"（无空格分隔）；
  // 小红书的话题带 [话题] 后缀，一并去掉
  if (!desc) return [];
  const out = [];
  for (const m of desc.matchAll(/#([^#\s@【\[]+)/g)) {
    const t = m[1].replace(/\[话题\]$/, "").trim();
    if (t) out.push(t);
  }
  return out;
}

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

function extractTextUrl(input) {
  const m = String(input).match(/https?:\/\/[^\s"'<>]+/);
  return m ? m[0] : String(input).trim();
}

async function resolveAwemeId(input) {
  const raw = String(input).trim();
  // 直接就是 ID
  if (/^\d{10,}$/.test(raw)) {
    return { id: raw, sourceUrl: `https://www.douyin.com/video/${raw}` };
  }
  let url = extractTextUrl(raw);
  // 完整链接或弹窗链接
  let m = url.match(/(?:video|note)\/(\d{10,})/);
  if (m) return { id: m[1], sourceUrl: url };
  m = url.match(/modal_id=(\d{10,})/);
  if (m) return { id: m[1], sourceUrl: url };
  // 短链：跟随重定向拿最终地址（手机分享出来的是 v.douyin.com）
  log("短链解析：", url);
  const res = await fetch(url, {
    redirect: "follow",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
    },
  });
  const finalUrl = res.url || "";
  log("重定向到：", finalUrl);
  m = finalUrl.match(/(?:video|note)\/(\d{10,})/);
  if (m) return { id: m[1], sourceUrl: url };
  m = finalUrl.match(/modal_id=(\d{10,})/);
  if (m) return { id: m[1], sourceUrl: url };
  // 部分分享页把 ID 藏在 HTML 里
  const html = await res.text().catch(() => "");
  m = html.match(/(?:video|note)\/(\d{10,})/);
  if (m) return { id: m[1], sourceUrl: url };
  throw new Error(`无法从链接解析出作品 ID：${url} → ${finalUrl || "(无重定向)"}`);
}

function findChromeProc() { /* 见 launchChrome */ }

async function waitForEndpoint(baseUrl, timeoutMs = 30000) {
  const base = baseUrl.startsWith("http") ? baseUrl : `http://${baseUrl}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const v = await (await fetch(`${base}/json/version`)).json();
      if (v.webSocketDebuggerUrl) return base;
    } catch { /* 未就绪 */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

function connectWs(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  const send = (method, params = {}) => new Promise((resolveP) => {
    const i = ++id; pending.set(i, resolveP);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  return { ws, send, ready };
}

async function streamToFile(url, filePath, headers = {}, label = "") {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
  if (!res.body) throw new Error("下载失败：响应无内容流");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // #85：先写 .part，成功后 rename——中断残留的是 .part 半截文件，
  // 不会被「已存在跳过」误当完整产物，sidecar 也不会记到截断文件的 sha256。
  const partPath = `${filePath}.part`;
  try {
    const out = fs.createWriteStream(partPath);
    const writer = res.body.getReader();
    const hash = createHash("sha256");
    let bytes = 0;
    let nextReport = 10 * 1024 * 1024;
    while (true) {
      const { done, value } = await writer.read();
      if (done) break;
      bytes += value.byteLength;
      hash.update(Buffer.from(value));
      if (label && bytes >= nextReport) {
        log(`${label} 已下 ${Math.round(bytes / 1024 / 1024)} MB`);
        nextReport += 10 * 1024 * 1024;
      }
      if (!out.write(Buffer.from(value))) {
        await new Promise((r) => out.once("drain", r));
      }
    }
    out.end();
    await new Promise((r) => out.on("close", r));
    const sha256 = hash.digest("hex");
    fs.renameSync(partPath, filePath);
    return { bytes, sha256 };
  } catch (e) {
    try { fs.rmSync(partPath, { force: true }); } catch { /* 清理失败不掩埋原错 */ }
    throw e;
  }
}

// 清理同 profile 的残留 Chrome 实例：上一次 --keep-browser 或异常退出留下的
// 实例会占住 profile，本次启动会被移交而调试端口打不开（静默失败）。
// 用 pidfile + 进程名核验（防 PID 复用误杀），绝不按映像名扫射。
function killStaleInstance(profileDir) {
  const pidfile = join(profileDir, "agent.pid");
  try {
    const oldPid = fs.readFileSync(pidfile, "utf8").trim();
    if (!/^\d+$/.test(oldPid)) return;
    const out = execSync(`tasklist /FI "PID eq ${oldPid}" /FO CSV /NH`, {
      encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"],
    });
    if (!/chrome\.exe/i.test(out)) { fs.unlinkSync(pidfile); return; }
    log(`清理残留实例 PID ${oldPid}`);
    try { execSync(`taskkill /PID ${oldPid} /T /F`, { stdio: "ignore", timeout: 20000 }); } catch { /* 已退出 */ }
    fs.unlinkSync(pidfile);
  } catch { /* 无 pidfile 或已清理 */ }
}

// ---------- 主流程 ----------
async function main() {
  if (!DOWNLOAD_DIR) {
    throw new Error(
      "未配置下载目录。请在项目根目录 .agents/.env 里加一行：\n" +
        "  DOUYIN_DOWNLOAD_DIR=D:\\你的目录\n（参照技能目录下 .env.example）"
    );
  }
  const input = args[0];
  const { id: awemeId, sourceUrl } = await resolveAwemeId(input);
  log("作品 ID：", awemeId);

  // 浏览器来源二选一：外部 CDP 端点（指纹浏览器/已开调试口的 Chrome），
  // 或自己起独立 profile 的 Chrome（不碰日常会话；公开作品未登录即可下载）
  const external = Boolean(CDP_URL);
  let proc = null;
  const chrome = external ? null : findChrome();
  const port = external ? null : await findFreePort(DEBUG_PORT);

  let browserOpen = false;
  const killBrowser = () => {
    if (!browserOpen || external) return;
    browserOpen = false;
    // 只按 PID 精确清理自己起的实例，绝不用 /IM 按映像名扫射
    try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore", timeout: 15000 }); } catch { /* 已退出 */ }
    try { fs.unlinkSync(join(PROFILE_DIR, "agent.pid")); } catch { /* 已删 */ }
  };

  let endpointBase;
  if (external) {
    endpointBase = CDP_URL.startsWith("http") ? CDP_URL.replace(/\/$/, "") : `http://${CDP_URL}`;
    log("使用外部浏览器（CDP）：", endpointBase);
  } else {
    killStaleInstance(PROFILE_DIR);
    log(`启动 Chrome（端口 ${port}，独立 profile${has("--show-browser") ? "" : "，无头"}）`);
    proc = spawn(chrome, [
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${PROFILE_DIR}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1100,700",
      // 降低自动化痕迹：navigator.webdriver=false（最易被采集的信号）。
      // 这是常规自动化配置，非对抗性伪装；指纹级对抗不在本技能范围内。
      "--disable-blink-features=AutomationControlled",
      // 默认无头（远程/无人值守场景不弹窗）。裸 headless 的 UA 带 HeadlessChrome
      // 标记会被抖音风控拦（实测 "Blocked by"），脚本会用真实 UA 覆盖后才导航；
      // 风控策略若变化导致失败，加 --show-browser 用有头模式重试。
      ...(has("--show-browser") ? [] : ["--headless=new"]),
      "about:blank",
    ], { stdio: "ignore" });
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    fs.writeFileSync(join(PROFILE_DIR, "agent.pid"), String(proc.pid));
    browserOpen = true;
    endpointBase = `http://127.0.0.1:${port}`;
  }

  try {
    if (!(await waitForEndpoint(endpointBase))) {
      throw new Error(external
        ? `外部 CDP 端点 30 秒未就绪：${endpointBase}（确认该地址开着且可访问）`
        : "Chrome 调试端点 30 秒未就绪");
    }
    const list = await (await fetch(`${endpointBase}/json/list`)).json();
    let page = list.find((t) => t.type === "page" && /douyin\.com/.test(t.url || ""))
      || list.find((t) => t.type === "page");
    if (!page) {
      // 外部浏览器可能没有任何已开页面：通过浏览器级 ws 建一个
      const v = await (await fetch(`${endpointBase}/json/version`)).json();
      const bconn = connectWs(v.webSocketDebuggerUrl);
      await bconn.ready;
      await bconn.send("Target.createTarget", { url: "about:blank" });
      bconn.ws.close();
      const l2 = await (await fetch(`${endpointBase}/json/list`)).json();
      page = l2.find((t) => t.type === "page");
    }
    if (!page) throw new Error("浏览器里没有可用页面，且创建失败");
    const conn = connectWs(page.webSocketDebuggerUrl);
    await conn.ready;

    // 无头模式下 UA 带 HeadlessChrome 标记，抖音风控据此拦截（实测 "Blocked by"）。
    // 用真实 Chrome 的 UA 覆盖后再导航。有头模式 UA 本来正常，跳过。
    // 外部浏览器（指纹浏览器等）的 UA 由它自己管理，不代管。
    if (!external && !has("--show-browser")) {
      await conn.send("Runtime.enable");
      const ua = await conn.send("Runtime.evaluate", {
        expression: "navigator.userAgent", returnByValue: true,
      });
      const rawUa = ua.result?.result?.value || "";
      if (/Headless/i.test(rawUa)) {
        await conn.send("Emulation.setUserAgentOverride", {
          userAgent: rawUa.replace(/HeadlessChrome/gi, "Chrome"),
        });
        log("无头模式：已伪装 UA");
      }
    }

    // 打开抖音域（拿 cookie 上下文），等待加载稳定
    await conn.send("Page.enable");
    await conn.send("Page.navigate", { url: "https://www.douyin.com/" });
    await new Promise((r) => setTimeout(r, 8000));

    // 可观测性：webdriver 状态是风控最易采集的信号，留档排查
    const wd = await conn.send("Runtime.evaluate", {
      expression: "String(navigator.webdriver)", returnByValue: true,
    });
    log("navigator.webdriver =", wd.result?.result?.value);

    // 页面上下文调 detail 接口（同插件参数集；失败重试等 cookie 预热）
    let detail = null;
    for (let i = 1; i <= 3; i++) {
      const r = await conn.send("Runtime.evaluate", {
        expression: `(async () => {
          const common = {
            aid: 6383, device_platform: 'webapp', channel: 'channel_pc_web',
            version_code: '170400', update_version_code: '170400', version_name: '17.4.0',
            pc_client_type: 1, pc_libra_divert: 'Windows', support_dash: 1, support_h265: 1,
            cookie_enabled: true, platform: 'PC', browser_language: navigator.language,
            browser_platform: navigator.platform, browser_online: navigator.onLine,
            screen_width: window.screen.width, screen_height: window.screen.height
          };
          try {
            const res = await fetch('https://www.douyin.com/aweme/v1/web/aweme/detail/?' +
              new URLSearchParams({ ...common, aweme_id: '${awemeId}' }), { credentials: 'include' });
            return JSON.stringify(await res.json());
          } catch (e) { return JSON.stringify({ fetch_err: String(e) }); }
        })()`,
        returnByValue: true, awaitPromise: true,
      });
      const j = JSON.parse(r.result?.result?.value || "{}");
      if (j.fetch_err) { log(`第 ${i} 次请求网络异常：${j.fetch_err}`); }
      else if (j.status_code === 0 && j.aweme_detail) { detail = j.aweme_detail; break; }
      else { log(`第 ${i} 次响应：status_code=${j.status_code} ${j.status_msg || ""}`); }
      if (i < 3) await new Promise((r2) => setTimeout(r2, 3000));
    }
    if (!detail) {
      throw new Error(
        "拿不到作品数据：可能已删除/私密/需要登录，或触发了风控。可稍后重试，或换用插件手动下载。"
      );
    }

    const author = detail.author?.nickname || "未知作者";
    const safeAuthor = sanitizeName(author) || "未知作者";
    // 目录组织（用户选定）：按作者分文件夹；文件名仍含唯一 ID 保证可重组织
    const base = `${safeAuthor}/${safeAuthor}-${detail.aweme_id || awemeId}`;
    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
    const abs = (f) => join(DOWNLOAD_DIR, f);

    const files = [];
    const downloadOne = async (url, filename) => {
      const target = abs(filename);
      if (fs.existsSync(target) && !has("--force")) {
        log("已存在，跳过：", filename);
        const st = fs.statSync(target);
        files.push({
          file: filename.split("/").pop(), bytes: st.size,
          sha256: await sha256File(target), skipped: true,
        });
        return;
      }
      log("下载：", filename);
      const { bytes, sha256 } = await streamToFile(url, target, {
        Referer: "https://www.douyin.com/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
      }, filename);
      files.push({ file: filename.split("/").pop(), bytes, sha256 });
    };

    if (detail.media_type === 2 && Array.isArray(detail.images) && detail.images.length) {
      // 图集
      log("图集，共 " + detail.images.length + " 张");
      let n = 0;
      for (const img of detail.images) {
        const url = (img.url_list || []).slice().reverse()[0];
        if (!url) continue;
        n++;
        await downloadOne(url, `${base}-图${n}.png`);
      }
      if (!files.length) throw new Error("图集没有可用图片地址");
    } else {
      const uri = detail.video?.play_addr?.uri;
      if (!uri) throw new Error("作品数据里没有播放地址（可能是直播/私密内容）");
      await downloadOne(
        `https://www.douyin.com/aweme/v1/play/?video_id=${uri}`,
        `${base}.mp4`
      );
    }

    // 元数据 sidecar（Civitai 模式）：与媒体同目录同名 .json。
    // path 相对于 sidecar 自身，文件夹整体搬移后溯源信息不丢。
    const anySkipped = files.some((f) => f.skipped);
    const authorDir = base.split("/")[0];
    const firstPath = abs(`${authorDir}/${files[0].file}`);
    const sidecar = {
      schema: 1,
      platform: "douyin",
      contentId: detail.aweme_id || awemeId,
      author,
      title: detail.desc || "",
      tags: parseTags(detail.desc),
      originalUrl: sourceUrl,
      canonicalUrl: `https://www.douyin.com/video/${detail.aweme_id || awemeId}`,
      mediaType: detail.media_type === 2 ? "gallery" : "video",
      downloadedAt: anySkipped
        ? new Date(fs.statSync(firstPath).mtime).toISOString()
        : new Date().toISOString(),
      files: files.map((f) => ({
        file: f.file, bytes: f.bytes, sha256: f.sha256,
      })),
    };
    const sidecarPath = abs(`${base}.json`);
    if (anySkipped && fs.existsSync(sidecarPath)) {
      log("元数据已存在：", `${base}.json`);
    } else {
      fs.writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2) + "\n");
      log("元数据：", `${base}.json`);
    }

    log("完成");
    return {
      awemeId: detail.aweme_id || awemeId,
      author,
      title: (detail.desc || "").slice(0, 60),
      dir: DOWNLOAD_DIR,
      sidecar: `${base}.json`,
      files,
    };
  } finally {
    // 必须在返回/退出前真正执行：process.exit 会跳过 finally，
    // 所以清理放在 main 的 finally 里、由顶层在 main 结算后才 reply 退出。
    if (!has("--keep-browser")) killBrowser();
  }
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
