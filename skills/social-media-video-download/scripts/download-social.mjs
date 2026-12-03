#!/usr/bin/env node
/**
 * 社媒视频采集统一入口：识别平台 → 分发到对应平台脚本。
 * 支持：抖音（v.douyin.com / douyin.com / iesdouyin / 纯作品ID / 含emoji分享文本）、
 *       B站（b23.tv / bilibili.com / BV号 / av号）。
 * 平台细节在同目录平台脚本；引擎手册（扩展新平台）见 references/yt-dlp.md。
 * 本脚本只做路由：stdout/stderr 全透传子进程，退出码 = 子进程退出码。
 */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

const USAGE =
  "用法：download-social.mjs <社媒链接或分享文本|[命令]> [参数]\n" +
  "默认动作：识别平台 → 直接下载（作者文件夹命名 + 元数据 sidecar）。\n" +
  "\n" +
  "已支持平台：\n" +
  "  抖音   v.douyin.com 短链 / douyin.com 链接 / 纯作品ID / 含emoji分享文本\n" +
  "  B站    b23.tv 短链 / bilibili.com 链接 / BV号 / av号\n" +
  "  百度   m.baidu.com/vsearch/xsppage 小视频聚合页（提取原链复用 B 站流水线，仅「B站精选」来源）\n" +
  "\n" +
  "命令（B站/引擎侧）：\n" +
  "  info <链接>        只读元数据不下载（仅B站）\n" +
  "  engine-check       环境自检：yt-dlp 版本、ffmpeg、下载目录配置\n" +
  "  engine-update      升级 yt-dlp 引擎（站点改版批量失败时的第一动作）\n" +
  "\n" +
  "通用参数：--dir <目录> 临时覆盖下载目录；--force 覆盖已存在文件\n" +
  "抖音专有：--show-browser 有头模式（风控排查用）、--keep-browser、--cdp <端点>\n" +
  "B站专有：--all 多P全下\n" +
  "\n" +
  "示例：\n" +
  '  node download-social.mjs "https://v.douyin.com/xxxx/"\n' +
  '  node download-social.mjs "https://b23.tv/BV1N4sG66Eph"\n' +
  "\n" +
  "stdout：一行 JSON {\"ok\":true,...}；日志走 stderr。\n" +
  "配置键：DOUYIN_DOWNLOAD_DIR、BILI_DOWNLOAD_DIR（按平台必填），其余见 .env.example。";

const argv = process.argv.slice(2);
if (argv.length === 0 || argv.includes("--help") || argv[0] === "help") {
  console.error(USAGE);
  process.exit(argv.length === 0 ? 1 : 0);
}

// 运行时前置检查（Node ≥22 与全局 WebSocket）——入口就拦住，别让错误落到子进程里
const { requireRuntime } = await import("./runtime-check.mjs");
requireRuntime("[social-media-video-download]");

const SUB = new Set(["info", "engine-check", "engine-update"]);
const sub = SUB.has(argv[0]) ? argv[0] : null;
const input = sub ? argv[1] : argv[0];
const s = String(input ?? "");

const isDouyin = /v\.douyin\.com|douyin\.com|iesdouyin\.com/i.test(s) || /^\d{10,}$/.test(s.trim());
const isBili = /b23\.tv|bilibili\.com/i.test(s) || /BV[0-9A-Za-z]{10}/.test(s) || /\bav\d{3,}\b/i.test(s);
const isBaidu = /baidu\.com/i.test(s);

let script = null;
if (isDouyin) script = join(__dirname, "download-douyin.mjs");
else if (isBili) script = join(__dirname, "download-bilibili.mjs");
else if (isBaidu) script = join(__dirname, "download-baidu.mjs");
else if (sub) script = join(__dirname, "download-bilibili.mjs"); // engine-* 由 yt-dlp 引擎侧提供

if (sub === "info" && isDouyin) {
  process.stdout.write(JSON.stringify({
    ok: false,
    error: "抖音路线没有 info 子命令（数据来自浏览器，直接下载即可；已存在的文件会自动跳过）。",
  }) + "\n");
  process.exit(1);
}

if (!script) {
  process.stdout.write(JSON.stringify({
    ok: false,
    error: "无法识别平台。已支持：抖音（v.douyin.com / douyin.com / 纯作品ID）、" +
      "B站（b23.tv / bilibili.com / BV号 / av号）、百度小视频聚合页（m.baidu.com/vsearch/xsppage）。" +
      "其他平台先探测 yt-dlp 是否支持：yt-dlp --print \"%(title)s\" \"<链接>\"" +
      "（见 references/yt-dlp.md 扩展判断流程）。",
  }) + "\n");
  process.exit(1);
}

const r = spawnSync(process.execPath, [script, ...argv], { stdio: "inherit" });
process.exit(r.status ?? 1);
