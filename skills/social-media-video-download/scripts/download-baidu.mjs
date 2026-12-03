#!/usr/bin/env node
/**
 * 百度小视频聚合页（m.baidu.com/vsearch/xsppage）下载。
 *
 * 聚合页本质是搬运壳：静态 HTML 无任何数据（实测 1.1MB 里 0 个媒体直链），
 * 播放走 MSE 解码器，yt-dlp 不支持（BaiduVideo extractor 只认老的 v.baidu.com）。
 * 策略：无头 Chrome 打开聚合页 → 播放埋点（cus_vd_play_time）携带原链 loc
 * → 提取 BV 号 → 复用 download-bilibili.mjs 全流水线（下载/命名/sidecar）。
 * 仅支持原链为 B 站的条目（页面上的「B站精选」）；其他来源报错并给出 loc。
 *
 * 配置三级链同其他脚本；成功时 stdout 透传子进程 JSON，失败时自己输出一行 JSON。
 */

import { spawn, spawnSync, execSync } from "node:child_process";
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

const log = (...a) => console.error("[baidu]", ...a);

// 运行时前置检查（Node ≥22 与全局 WebSocket）：缺失时明确报错，别让 Agent 去猜
const { requireRuntime } = await import("./runtime-check.mjs");
requireRuntime("[baidu]");
const fail = (msg) => {
  process.stdout.write(JSON.stringify({ ok: false, error: msg }) + "\n");
  process.exit(1);
};

// ---------- CLI ----------
const args = process.argv.slice(2);
const has = (n) => args.includes(n);
const USAGE =
  "用法：download-baidu.mjs \"<百度小视频聚合页链接>\" [--dir <目录>] [--force]\n" +
  "  作用：提取聚合页埋点里的原链（BV 号），复用 B 站流水线下载。\n" +
  "  仅支持原链为 B 站的条目（「B站精选」）；聚合页需能公开访问。\n" +
  "  --show-browser 显示浏览器窗口（排查用）。";
if (has("--help") || args[0] === "help") {
  console.error(USAGE);
  process.exit(0);
}
if (!args.length || !args[0].trim()) {
  console.error(USAGE);
  process.exit(1);
}

const CHROME_PATH_ENV = process.env.CHROME_PATH || "";
const DEBUG_PORT = Number(process.env.BAIDU_DEBUG_PORT || 9778);
const PROFILE_DIR = process.env.BAIDU_PROFILE_DIR || join(os.tmpdir(), "baidu-download-profile");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 工具（与 download-douyin.mjs 同款） ----------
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

async function waitForEndpoint(baseUrl, timeoutMs = 30000) {
  const base = baseUrl.startsWith("http") ? baseUrl : `http://${baseUrl}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const v = await (await fetch(`${base}/json/version`)).json();
      if (v.webSocketDebuggerUrl) return base;
    } catch { /* 未就绪 */ }
    await sleep(500);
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

// 页面上下文扫描原链：performance 资源表（埋点 ping 全在里面）+ 渲染后的 DOM。
// BV 号不经 URL 编码，裸匹配即可；haokan/v.baidu 会经编码，需 decode 后再匹配。
function pageScanExpression() {
  return `(async () => {
    const text = performance.getEntriesByType('resource').map(e => e.name).join('\\n')
      + '\\n' + document.documentElement.innerHTML;
    let decoded = text;
    try { decoded = decodeURIComponent(text); } catch (e) {}
    const scan = (t) => ({
      bv: [...new Set([...t.matchAll(/BV[0-9A-Za-z]{10}/g)].map(m => m[0]))],
      hk: [...new Set([...t.matchAll(/haokan\\.baidu\\.com\\/video\\/\\d+/g)].map(m => m[0]))],
      vb: [...new Set([...t.matchAll(/v\\.baidu\\.com\\/[a-z]+\\/\\d+\\.htm/g)].map(m => m[0]))],
    });
    const a = scan(text), b = scan(decoded);
    const uniq = (arr) => [...new Set(arr)];
    return JSON.stringify({
      bv: uniq([...a.bv, ...b.bv]).slice(0, 5),
      hk: uniq([...a.hk, ...b.hk]).slice(0, 3),
      vb: uniq([...a.vb, ...b.vb]).slice(0, 3),
    });
  })()`;
}

// ---------- 主流程 ----------
async function main() {
  const input = args[0].trim();
  if (!/baidu\.com/i.test(input)) throw new Error("不是百度链接（目前仅支持 m.baidu.com/vsearch/xsppage 小视频聚合页）");
  log("目标：", input);

  killStaleInstance(PROFILE_DIR);
  const chrome = findChrome();
  const port = await findFreePort(DEBUG_PORT);
  log(`启动 Chrome（端口 ${port}，独立 profile${has("--show-browser") ? "" : "，无头"}）`);
  const proc = spawn(chrome, [
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${PROFILE_DIR}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=480,960",
    "--disable-blink-features=AutomationControlled",
    // 聚合页要真的开始播放，埋点（携带原链）才会发出来；无头环境免手势自动播放
    "--autoplay-policy=no-user-gesture-required",
    ...(has("--show-browser") ? [] : ["--headless=new"]),
    "about:blank",
  ], { stdio: "ignore" });
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.writeFileSync(join(PROFILE_DIR, "agent.pid"), String(proc.pid));
  const killBrowser = () => {
    try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: "ignore", timeout: 15000 }); } catch { /* 已退出 */ }
    try { fs.unlinkSync(join(PROFILE_DIR, "agent.pid")); } catch { /* 已删 */ }
  };

  let original = null;
  try {
    const endpointBase = `http://127.0.0.1:${port}`;
    if (!(await waitForEndpoint(endpointBase))) throw new Error("Chrome 调试端点 30 秒未就绪");
    const list = await (await fetch(`${endpointBase}/json/list`)).json();
    const page = list.find((t) => t.type === "page" && /baidu\.com/.test(t.url || ""))
      || list.find((t) => t.type === "page");
    if (!page) throw new Error("浏览器里没有可用页面");
    const conn = connectWs(page.webSocketDebuggerUrl);
    await conn.ready;

    // 无头 UA 伪装（同抖音路线：HeadlessChrome 会被拦）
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

    await conn.send("Page.enable");
    await conn.send("Page.navigate", { url: input });
    // 聚合页加载 + 播放器初始化需要几秒
    await sleep(8000);

    // 轮询提取原链：首个 BV = 当前正在播放的视频（埋点按播放时序产生）
    for (let i = 1; i <= 22; i++) {
      const r = await conn.send("Runtime.evaluate", {
        expression: pageScanExpression(), returnByValue: true, awaitPromise: true,
      });
      if (r.result?.exceptionDetails) {
        log(`第 ${i} 次扫描页面异常：${r.result.exceptionDetails.text}`);
      } else {
        const j = JSON.parse(r.result?.result?.value || "{}");
        if (j.bv?.length) { original = { type: "bilibili", id: j.bv[0], all: j }; break; }
        if (j.hk?.length || j.vb?.length) { original = { type: "other", loc: j.hk?.[0] || j.vb?.[0], all: j }; break; }
        log(`第 ${i} 次扫描：还没拿到原链（等播放埋点）`);
      }
      await sleep(2000);
    }
  } finally {
    killBrowser();
  }

  if (!original) {
    fail("提取不到原链：聚合页没播放（可能无头环境被拦）或数据加载失败。可加 --show-browser 有头排查，或换网络后重试。");
  }
  if (original.type !== "bilibili") {
    fail(`原链不是 B 站（${original.loc || "?"}），目前仅支持「B站精选」来源。`);
  }
  const bv = original.bv || original.id;
  log(`原链：BV ${bv}（候选 ${original.all.bv?.length || 1} 个）`);

  // 复用 B 站流水线：透传通用参数，原链记录用户的百度链接（sidecar originalUrl）
  const passthrough = args.slice(1).filter((a) => a !== "--show-browser");
  const r = spawnSync(process.execPath, [
    join(__dirname, "download-bilibili.mjs"),
    `https://www.bilibili.com/video/${bv}`,
    "--original-url", input,
    ...passthrough,
  ], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

try {
  await main();
} catch (err) {
  fail((err && err.message) || String(err));
}
