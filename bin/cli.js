#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const SKILLS_DIR = path.join(__dirname, "..", "skills");
const FEEDBACK_FILE = path.join(__dirname, "..", "FEEDBACK.md");
const FEEDBACK_URL = "https://github.com/monsterbude123/holy-agents-kits/issues/new";
const DEFAULT_TARGET = path.join(os.homedir(), ".agents", "skills");
// 机器相关的产物不进包：node_modules / .venv 的路径是绝对路径，拷到别的机器就是坏的
// （装完跑 `scripts/setup-env.sh install-deps --lang <lang>` 在本机重建）
const SKIP_NAMES = new Set(["node_modules", "__pycache__", ".git", ".venv", ".mypy_cache", ".ruff_cache", ".pytest_cache", ".env"]);
// config.json 是机器本地的运行时事实（端口/路径/插件构建），覆盖它会把目标机器的配置改成别人的
// .env 同理：它是技能的第三级配置位（系统环境变量 > 项目 .agents/.env > 技能目录 .env），
// 不保护它，每次 install --force 都会静默清掉用户在该技能目录里的配置。
const SKIP_FILES = new Set(["config.json"]);
// npm 发包会**强制剥离**这几个文件名（实测：进 tarball 的文件清单里它们一律消失，
// 在 package.json 的 files 里点名也没用）。vendor 载荷若含这类文件，
// 装完必然缺件 → 清单与磁盘对不上 → verify 报假漂移，「逐字节一致」的承诺失真。
// 约定：这类文件在 vendor/MANIFEST.json 的 npm_stripped_files 里**内联内容**声明，
// 装机时按声明还原，两条承诺在装机副本上同样成立。
const NPM_STRIPPED_NAMES = new Set([".gitignore", ".npmrc", ".npmignore", ".DS_Store"]);

function usage() {
  console.log(`holy-agents-kits —— 安装 Agent Skill

用法:
  holy-agents-kits list
  holy-agents-kits install <skill...> [--dir <path>] [--force]
  holy-agents-kits feedback

参数:
  --dir <path>   安装目录，默认 ~/.agents/skills
  --force        目标已存在时覆盖
  -h, --help     显示本帮助

示例:
  npx holy-agents-kits install jenkins-cli
  npx holy-agents-kits install jenkins-cli jenkins-controller --dir .agents/skills
  npx holy-agents-kits feedback`);
}

function skillNames() {
  if (!fs.existsSync(SKILLS_DIR)) return [];
  return fs
    .readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(SKILLS_DIR, d.name, "SKILL.md")))
    .map((d) => d.name)
    .sort();
}

function readDescription(frontmatter) {
  const lines = frontmatter.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("description:"));
  if (start < 0) return "";
  const inline = lines[start].slice("description:".length).trim();
  if (inline && !["|", "|-", ">", ">-"].includes(inline)) {
    const quoted = inline.match(/^(["'])([\s\S]*)\1$/);
    return quoted ? quoted[2] : inline;
  }
  const parts = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (!/^\s+\S/.test(lines[i])) break;
    parts.push(lines[i].trim());
  }
  return parts.join(" ");
}

function summarize(name) {
  const text = fs.readFileSync(path.join(SKILLS_DIR, name, "SKILL.md"), "utf8");
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatter) return "";
  const desc = readDescription(frontmatter[1]);
  const end = desc.indexOf("。");
  const summary = end > 0 ? desc.slice(0, end) : desc;
  return summary.length > 100 ? summary.slice(0, 100) + "…" : summary;
}

function copyDir(src, dest, prune) {
  fs.mkdirSync(dest, { recursive: true });
  const srcNames = new Set();
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name)) continue;
    if (entry.isFile() && entry.name.endsWith(".pyc")) continue;
    if (entry.isFile() && SKIP_FILES.has(entry.name)) continue;
    srcNames.add(entry.name);
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to, prune);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
  // 只增不减会让源里已删/改名的文件在目标机永久残留（--force 也清不掉），
  // "装完 diff -r 应为空" 就永远不成立。prune 时删掉源里没有的条目，
  // 但 config.json 这类机器本地状态必须保住。
  if (!prune) return;
  for (const entry of fs.readdirSync(dest, { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name) || SKIP_FILES.has(entry.name)) continue;
    if (srcNames.has(entry.name)) continue;
    fs.rmSync(path.join(dest, entry.name), { recursive: true, force: true });
  }
}

/**
 * 还原被 npm 发包剥离的文件（内容由 vendor 清单内联声明）。
 * 返回实际还原的相对路径列表；清单不存在 / 不合法 / 无声明时返回空数组。
 */
function restoreNpmStripped(skillDir) {
  const manifestPath = path.join(skillDir, "vendor", "MANIFEST.json");
  if (!fs.existsSync(manifestPath)) return [];
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    return [];
  }
  const list = Array.isArray(manifest.npm_stripped_files) ? manifest.npm_stripped_files : [];
  const restored = [];
  for (const item of list) {
    if (!item || typeof item.path !== "string" || typeof item.content_b64 !== "string") continue;
    if (!NPM_STRIPPED_NAMES.has(path.basename(item.path))) continue;
    const pkgDir = path.resolve(skillDir, "vendor", String(item.package || ""));
    const dest = path.resolve(pkgDir, item.path);
    // 路径防逃逸：还原目标必须落在该包的载荷目录里（清单可被手改）
    const rel = path.relative(pkgDir, dest);
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(item.content_b64, "base64"));
    restored.push(`${item.package}/${item.path}`);
  }
  return restored;
}

function parseArgs(argv) {
  const opts = { command: "", names: [], dir: DEFAULT_TARGET, force: false };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "-h" || arg === "--help") {
      opts.command = "help";
    } else if (arg === "--force" || arg === "-f") {
      opts.force = true;
    } else if (arg === "--dir" || arg === "-d") {
      const value = rest[++i];
      if (!value) throw new Error("--dir 需要一个路径");
      opts.dir = value.startsWith("~") ? path.join(os.homedir(), value.slice(1)) : value;
    } else if (arg.startsWith("-")) {
      throw new Error("未知参数：" + arg);
    } else if (!opts.command) {
      opts.command = arg;
    } else {
      opts.names.push(arg);
    }
  }
  return opts;
}

function cmdList() {
  const names = skillNames();
  if (!names.length) {
    console.error("未找到任何 skill。");
    return 1;
  }
  const width = Math.max(...names.map((n) => n.length)) + 2;
  for (const name of names) {
    console.log(name.padEnd(width) + summarize(name));
  }
  console.log("\n反馈：" + FEEDBACK_URL + "（技能写错、缺步骤、命令跑不通，直接开 issue）");
  return 0;
}

function cmdFeedback() {
  console.log(`反馈入口：
  ${FEEDBACK_URL}

技能写错、缺步骤、命令跑不通，直接开 issue。标题前缀写技能名（如 [git-selective-branch-sync]），
跨技能问题写 [kit]。正文写清：哪份文件、任务原话、实际报错原文、期望结果、环境。
不要贴凭据、token、内网地址或私有代码。完整说明见 FEEDBACK.md。`);
  return 0;
}

function cmdInstall(opts) {
  const available = skillNames();
  if (!opts.names.length) {
    console.error("缺少 skill 名称。可用：" + available.join(", "));
    return 2;
  }
  const unknown = opts.names.filter((n) => !available.includes(n));
  if (unknown.length) {
    console.error("未知 skill：" + unknown.join(", "));
    console.error("可用：" + available.join(", "));
    return 2;
  }

  const target = path.resolve(opts.dir);
  fs.mkdirSync(target, { recursive: true });

  let failed = 0;
  for (const name of opts.names) {
    const dest = path.join(target, name);
    if (fs.existsSync(dest) && !opts.force) {
      console.error("跳过 " + name + "：已存在于 " + dest + "（加 --force 覆盖）");
      failed = 1;
      continue;
    }
    copyDir(path.join(SKILLS_DIR, name), dest, opts.force);
    console.log("已安装 " + name + " → " + dest);
    const restored = restoreNpmStripped(dest);
    if (restored.length) {
      console.log("  已还原 npm 发包剥离的文件：" + restored.join("、"));
    }
  }

  // 反馈入口放在安装目录根下，与具体 skill 无关，agent 扫目录时能看到。
  if (fs.existsSync(FEEDBACK_FILE)) {
    const dest = path.join(target, "FEEDBACK.md");
    if (!fs.existsSync(dest) || opts.force) fs.copyFileSync(FEEDBACK_FILE, dest);
    console.log("反馈入口 → " + dest + "（" + FEEDBACK_URL + "）");
  }
  return failed;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv);
  } catch (err) {
    console.error(err.message);
    usage();
    return 2;
  }

  if (!opts.command || opts.command === "help") {
    usage();
    return opts.command === "help" ? 0 : 2;
  }
  if (opts.command === "list") return cmdList();
  if (opts.command === "install") return cmdInstall(opts);
  if (opts.command === "feedback") return cmdFeedback();
  console.error("未知命令：" + opts.command);
  usage();
  return 2;
}

process.exitCode = main();
