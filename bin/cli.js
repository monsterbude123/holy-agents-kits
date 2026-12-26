#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const https = require("https");
const { spawnSync } = require("child_process");
const { fileURLToPath } = require("url");

const SKILLS_DIR = path.join(__dirname, "..", "skills");
const PACKAGE_JSON = path.join(__dirname, "..", "package.json");
const FEEDBACK_FILE = path.join(__dirname, "..", "FEEDBACK.md");
const FEEDBACK_URL = "https://github.com/monsterbude123/holy-agents-kits/issues/new";
const DEFAULT_TARGET = path.join(os.homedir(), ".agents", "skills");
// 装机版本标记：目标目录根下的 .kits-state.json。
// 缘起：装机副本此前**不带任何版本标记** → 机器无法判定「本机装的是哪个版本」，
// 于是「有没有新版」这个问题连问都问不出来（更新检测机制做不完的根因）。
// 这个文件是「已装版本 / 已装哪些本包技能」的唯一机器可读事实源。
const STATE_FILE = ".kits-state.json";
// registry 根地址（包名与 /latest 由 package.json 推导，不硬编码，便于 fork）
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
// registry 查询超时：查不到必须报失败（exit 2），不许静默当成「无更新」
const REGISTRY_TIMEOUT_MS = 10000;

// registry 重定向跳数上限：自实现的重定向跟随必须有上限，否则自指 Location
// 会让 CLI 无限自我重定向、永不退出（每日更新任务就此卡死）。
const REDIRECT_MAX_HOPS = 5;
// 通知钩子（--notify-cmd）的执行超时：通知命令起不来/挂住都不许改 check-update 的退出码
const NOTIFY_TIMEOUT_MS = 10000;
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
  holy-agents-kits check-update [--dir <path>] [--registry <url>] [--json] [--notify-cmd <cmd>]
  holy-agents-kits update [--dir <path>] [--all] [--dry-run]
  holy-agents-kits feedback

参数:
  --dir <path>      安装目录，默认 ~/.agents/skills
  --force           目标已存在时覆盖（install）
  --registry <url>  registry 根地址（check-update，默认 ${DEFAULT_REGISTRY}；测试可指向本地假 registry）
  --json            check-update 用 JSON 输出（同一组字段）
  --notify-cmd <cmd>  check-update 判定「有新版可装」时执行 <cmd>，把 key=value 检测结果喂给它的 stdin
                     （通知命令跑挂了**不改** check-update 的退出码，只记 stderr）
  --all             update 更新本包提供的全部技能（首次装机 / 状态丢失后的 bootstrap）
  --dry-run         update 只打印计划，不落盘
  -h, --help        显示本帮助

退出码（check-update，硬约定，调用方脚本依赖）:
  0   无需更新
  10  有可装的新版本
  2   检查失败（registry 不可达 / 超时 / 404 / 响应非 JSON / state 文件损坏 / 参数非法）

退出码（update）:
  0   全部成功
  1   有技能失败（部分成功，已成功的照常生效并写 state）
  2   致命错误（读不到本包 skills/ 源 / state 损坏且未给 --all / 参数非法）

示例:
  npx holy-agents-kits install jenkins-cli
  npx holy-agents-kits install jenkins-cli jenkins-controller --dir .agents/skills
  npx holy-agents-kits check-update --json
  npx holy-agents-kits check-update --notify-cmd "my-notify.sh"   # 有新版时通知宿主
  npx holy-agents-kits update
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

// ── 本包身份（包名/版本从 package.json 读，不硬编码，便于 fork）──────────

function packageInfo() {
  let obj;
  try {
    obj = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf8"));
  } catch (err) {
    throw new Error("读不到本包 package.json（" + PACKAGE_JSON + "）：" + err.message);
  }
  if (!obj || typeof obj.name !== "string" || !obj.name) throw new Error("本包 package.json 缺 name 字段");
  if (typeof obj.version !== "string" || !obj.version) throw new Error("本包 package.json 缺 version 字段");
  return { name: obj.name, version: obj.version };
}

// ── 极小 semver 比较（x.y.z，prerelease 忽略；零依赖，不引第三方）──────────

/** 解析 x.y.z（可选 v 前缀；prerelease/build 尾巴忽略）。解析不出来返回 null。 */
function parseSemver(value) {
  if (typeof value !== "string") return null;
  const m = value.trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

/** 比较两个版本：a<b → -1，a=b → 0，a>b → 1；任一不可解析 → null。 */
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] > pb[key]) return 1;
    if (pa[key] < pb[key]) return -1;
  }
  return 0;
}

// ── 装机状态（.kits-state.json）────────────────────────────────────────

/**
 * 读装机状态。
 * 返回 {exists:false} | {exists:true, corrupt:true, reason} | {exists:true, state}
 * 状态文件损坏必须报出来（调用方 exit 2），不许当成「没装过」——那会把别人的事实写糊。
 */
function readState(target) {
  const file = path.join(target, STATE_FILE);
  if (!fs.existsSync(file)) return { exists: false };
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    return { exists: true, corrupt: true, reason: "读取失败：" + err.message };
  }
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (err) {
    return { exists: true, corrupt: true, reason: "JSON 解析失败：" + err.message };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { exists: true, corrupt: true, reason: "根不是对象" };
  }
  if (typeof obj.version !== "string" || !obj.version.trim()) {
    return { exists: true, corrupt: true, reason: "缺 version 字段" };
  }
  if (!Array.isArray(obj.skills) || obj.skills.some((s) => typeof s !== "string")) {
    return { exists: true, corrupt: true, reason: "skills 字段非法" };
  }
  return {
    exists: true,
    state: {
      package: typeof obj.package === "string" ? obj.package : "",
      version: obj.version,
      installedAt: typeof obj.installAt === "string" ? obj.installAt : "",
      skills: obj.skills.slice(),
    },
  };
}

/**
 * 原子写状态：先写同目录临时文件再 rename。
 * 缘起：仓库既有教训「MANIFEST 非原子写无法自愈」——写到一半断电会留下半截 JSON，
 * 状态文件损坏 = 「已装版本」这个事实直接消失，比没有还糟。
 */
function writeStateAtomic(target, state) {
  const dest = path.join(target, STATE_FILE);
  const tmp = dest + ".tmp." + process.pid + "." + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  try {
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* 清理失败不该盖掉主错误 */
    }
    throw err;
  }
}

/** 目标目录里「属于本包且已安装」的技能名（不含目标目录里其它来源的技能）。 */
function installedKitsSkills(target, available) {
  return available.filter((name) => fs.existsSync(path.join(target, name, "SKILL.md")));
}

// ── registry 查询（node 内置 http/https，零依赖；file:// 供本地 fixture）────

function registryPath(name) {
  // 作用域包（@scope/name）用 npm 官方的 @scope%2Fname 形态
  return String(name).split("/").map(encodeURIComponent).join("%2F");
}

function httpGetJson(url, timeoutMs, hop = 0) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let mod;
    try {
      mod = url.startsWith("https:") ? https : http;
    } catch (err) {
      finish({ ok: false, reason: "registry 地址不合法：" + err.message });
      return;
    }
    const req = mod.get(url, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        // 跳数上限：没有上限时自指 Location ⇒ 无限自我重定向 ⇒ CLI 永不退出。
        if (hop >= REDIRECT_MAX_HOPS) {
          finish({ ok: false, reason: "registry 重定向跳数过多（可能成环）：" + res.headers.location });
          return;
        }
        // 非法 Location：new URL() 抛错发生在 http 响应回调里（不在 Promise
        // executor 内）⇒ 未捕获异常 ⇒ 退出码越出 {0,10,2} 契约（exit 1 + 裸栈）。
        let next;
        try {
          next = new URL(res.headers.location, url).toString();
        } catch (err) {
          finish({ ok: false, reason: "registry 返回了非法的重定向地址：" + res.headers.location });
          return;
        }
        httpGetJson(next, timeoutMs, hop + 1).then(finish, (err) => {
          finish({ ok: false, reason: "重定向请求失败：" + (err && err.message ? err.message : String(err)) });
        });
        return;
      }
      if (status !== 200) {
        res.resume();
        finish({ ok: false, reason: "registry 返回 HTTP " + status });
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) {
          req.destroy(new Error("响应体过大"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => finish({ ok: true, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", (err) => finish({ ok: false, reason: "响应读取失败：" + err.message }));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("请求超时（" + timeoutMs + "ms）"));
    });
    req.on("error", (err) => finish({ ok: false, reason: "请求失败：" + (err && err.message ? err.message : String(err)) }));
  });
}

/**
 * 查 registry 上的最新版本。
 * 返回 {ok:true, version} 或 {ok:false, reason}——**失败必须带具体原因**，
 * 调用方不许把「查不到」当成「无更新」静默放过（静默放过 = 更新检测形同虚设）。
 */
async function fetchLatestVersion(base, name, timeoutMs = REGISTRY_TIMEOUT_MS) {
  const root = String(base || "").trim();
  if (!root) return { ok: false, reason: "registry 地址为空" };
  if (root.startsWith("file:")) {
    // 本地 fixture：目录布局与 npm registry 一致（<base>/<pkg>/latest 是 JSON）
    let dir;
    try {
      dir = fileURLToPath(root);
    } catch (err) {
      return { ok: false, reason: "file:// registry 地址不合法：" + err.message };
    }
    const file = path.join(dir, ...String(name).split("/"), "latest");
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (err) {
      return { ok: false, reason: "读不到本地 registry fixture（" + file + "）：" + err.message };
    }
    try {
      return readVersionFromPayload(raw);
    } catch (err) {
      return { ok: false, reason: "本地 registry fixture 非法（" + file + "）：" + err.message };
    }
  }
  if (!/^https?:\/\//i.test(root)) return { ok: false, reason: "registry 地址不合法：" + root };
  const url = root.replace(/\/+$/, "") + "/" + registryPath(name) + "/latest";
  const res = await httpGetJson(url, timeoutMs);
  if (!res.ok) return { ok: false, reason: res.reason + "（" + url + "）" };
  try {
    return readVersionFromPayload(res.body);
  } catch (err) {
    return { ok: false, reason: "registry 响应非法（" + url + "）：" + err.message };
  }
}

function readVersionFromPayload(body) {
  let obj;
  try {
    obj = JSON.parse(body);
  } catch (err) {
    throw new Error("响应不是合法 JSON：" + err.message);
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("响应不是 JSON 对象");
  if (typeof obj.version !== "string" || !obj.version.trim()) throw new Error("响应缺 version 字段");
  return { ok: true, version: obj.version };
}

// ── 参数解析 ──────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = {
    command: "",
    names: [],
    dir: DEFAULT_TARGET,
    force: false,
    registry: null,
    json: false,
    notifyCmd: null,
    all: false,
    dryRun: false,
  };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "-h" || arg === "--help") {
      opts.command = "help";
    } else if (arg === "--force" || arg === "-f") {
      opts.force = true;
    } else if (arg === "--all") {
      opts.all = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--dir" || arg === "-d") {
      const value = rest[++i];
      if (!value) throw new Error("--dir 需要一个路径");
      opts.dir = value.startsWith("~") ? path.join(os.homedir(), value.slice(1)) : value;
    } else if (arg === "--registry") {
      const value = rest[++i];
      if (!value) throw new Error("--registry 需要一个地址");
      opts.registry = value;
    } else if (arg === "--notify-cmd") {
      const value = rest[++i];
      if (!value) throw new Error("--notify-cmd 需要一条非空命令");
      opts.notifyCmd = value;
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

/** 每个命令允许的参数白名单：不在表里的参数 ⇒ 参数非法（exit 2）。 */
function rejectIllegalFlags(opts, allowed, label) {
  const bad = [];
  if (opts.names.length && !allowed.names) bad.push("位置参数 " + opts.names.join(", "));
  if (opts.force && !allowed.force) bad.push("--force");
  if (opts.all && !allowed.all) bad.push("--all");
  if (opts.dryRun && !allowed.dryRun) bad.push("--dry-run");
  if (opts.json && !allowed.json) bad.push("--json");
  if (opts.registry && !allowed.registry) bad.push("--registry");
  // notifyCmd 用 null 当「没给」的哨兵：空串是「给了但是非法」，不能当没给
  if (opts.notifyCmd !== null && !allowed.notifyCmd) bad.push("--notify-cmd");
  if (!bad.length) return null;
  return label + " 不接受这些参数：" + bad.join("、");
}

// ── 命令实现 ──────────────────────────────────────────────────────────

function cmdList(opts) {
  // list 不接受任何参数：新增的 --json/--all/--dry-run/--registry 在这里是拼写错误，不是「静默忽略」
  const illegal = rejectIllegalFlags(opts, {}, "list");
  if (illegal) {
    console.error(illegal);
    return 2;
  }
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

function cmdFeedback(opts) {
  const illegal = rejectIllegalFlags(opts, {}, "feedback");
  if (illegal) {
    console.error(illegal);
    return 2;
  }
  console.log(`反馈入口：
  ${FEEDBACK_URL}

技能写错、缺步骤、命令跑不通，直接开 issue。标题前缀写技能名（如 [git-selective-branch-sync]），
跨技能问题写 [kit]。正文写清：哪份文件、任务原话、实际报错原文、期望结果、环境。
不要贴凭据、token、内网地址或私有代码。完整说明见 FEEDBACK.md。`);
  return 0;
}

/**
 * 写装机状态（install / update 成功后调用）。
 * 只有真的装了东西才写：本次一个技能都没装上时**不覆盖旧状态**
 * （否则会把「本包从没装过」这件事糊到别人的事实上）。
 *
 * versionOverride：写「已装版本」这个事实时用它代替本包版本。
 * update 部分失败时传旧版本号 ⇒ 状态不谎报「已装到新版本」⇒ check-update 继续报有更新。
 */
function writeInstallState(target, pkg, available, versionOverride) {
  const version = versionOverride || pkg.version;
  const skills = installedKitsSkills(target, available);
  const state = {
    package: pkg.name,
    version,
    installedAt: new Date().toISOString(),
    skills,
  };
  writeStateAtomic(target, state);
  console.log("装机状态 → " + path.join(target, STATE_FILE) + "（version=" + version + "，skills=" + skills.length + "）");
  return state;
}

function cmdInstall(opts) {
  const illegal = rejectIllegalFlags(opts, { force: true, names: true }, "install");
  if (illegal) {
    console.error(illegal);
    return 2;
  }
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
  let installed = 0;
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
    installed++;
  }

  // 反馈入口放在安装目录根下，与具体 skill 无关，agent 扫目录时能看到。
  if (fs.existsSync(FEEDBACK_FILE)) {
    const dest = path.join(target, "FEEDBACK.md");
    if (!fs.existsSync(dest) || opts.force) fs.copyFileSync(FEEDBACK_FILE, dest);
    console.log("反馈入口 → " + dest + "（" + FEEDBACK_URL + "）");
  }

  if (installed > 0) {
    try {
      writeInstallState(target, packageInfo(), available);
    } catch (err) {
      console.error("装机状态写入失败（" + err.message + "）——技能已装好，但「已装版本」这个事实没落盘，更新检测会认为状态未知");
      return failed ? failed : 2;
    }
  } else {
    console.error("本次没有安装任何技能 → 未写装机状态文件（.kits-state.json）。");
    console.error("  若目标目录里已有本包技能但缺状态，用 `update --all` 重建状态并覆盖更新。");
  }
  return failed;
}

/**
 * 执行通知命令（`check-update --notify-cmd <cmd>` 钩子）。
 *
 * 契约（三条都是硬的）：
 *  1. 检测结果以 `key=value` 行喂给它的 **stdin**（与 check-update 自己的 stdout 同格式）；
 *  2. **通知命令跑挂了不许改 check-update 的退出码** —— 失败只记 stderr（宿主可自己再判）；
 *  3. 通知命令不许改动目标目录任何文件 —— 我们不把目标目录路径喂给它，也不代它写任何东西。
 *
 * 返回 {ok, reason}：ok=false 时 reason 是人话原因（记进 stderr 用）。
 */
function runNotifyCmd(cmd, stdinText) {
  let r;
  try {
    r = spawnSync(cmd, {
      shell: true,
      input: stdinText,
      encoding: "utf-8",
      timeout: NOTIFY_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch (err) {
    return { ok: false, reason: "起不来：" + (err && err.message ? err.message : String(err)) };
  }
  if (r.error) {
    const code = r.error.code ? "（" + r.error.code + "）" : "";
    return { ok: false, reason: "起不来" + code + "：" + r.error.message };
  }
  if (r.signal) {
    return { ok: false, reason: "被信号 " + r.signal + " 杀掉（超时上限 " + NOTIFY_TIMEOUT_MS + "ms）" };
  }
  if (r.status !== 0) {
    const tail = String(r.stderr || "").trim();
    return { ok: false, reason: "退出码 " + r.status + (tail ? "：" + tail : "") };
  }
  return { ok: true, reason: "" };
}

/**
 * check-update —— 只读检查「有没有新版可装」，**不写任何文件**。
 *
 * 退出码（硬约定，调用方脚本依赖，不许改）：
 *   0  无需更新
 *   10 有可装的新版本
 *   2  检查失败（registry 不可达 / 超时 / 404 / 非 JSON / state 损坏 / 参数非法）
 *
 * relation = **已装版本相对 registry 最新版的立场**：
 *   older  本机更旧 → 该更新（update_available=true，exit 10）
 *   equal  同版     → 无需更新
 *   newer  本机更新 → 无需更新
 *   unknown 装机状态缺失，无法比较 → 按「有内容可装」处理（exit 10）
 *
 * --notify-cmd 钩子：判定「有东西可装」（update_available=true）时执行通知命令，
 * 把与 stdout 同格式的 key=value 行喂给它的 stdin。通知命令失败**不改**本命令的退出码。
 */
async function cmdCheckUpdate(opts) {
  const illegal = rejectIllegalFlags(opts, { registry: true, json: true, notifyCmd: true }, "check-update");
  if (illegal) {
    console.error(illegal);
    return 2;
  }
  // 参数非法要**先**判：通知命令为空 ⇒ exit 2，不许先跑完网络查询再报参数错
  if (opts.notifyCmd !== null && !opts.notifyCmd.trim()) {
    console.error("check-update 失败：--notify-cmd 需要一条非空命令（空串非法）");
    return 2;
  }  const target = path.resolve(opts.dir);
  let pkg;
  try {
    pkg = packageInfo();
  } catch (err) {
    console.error("check-update 失败：" + err.message);
    return 2;
  }

  const st = readState(target);
  if (st.corrupt) {
    console.error(
      "check-update 失败：装机状态文件损坏（" + path.join(target, STATE_FILE) + "）：" + st.reason +
        "——状态坏掉不等于「没装过」，按检查失败报（exit 2）。"
    );
    return 2;
  }

  const latestRes = await fetchLatestVersion(opts.registry || DEFAULT_REGISTRY, pkg.name);
  if (!latestRes.ok) {
    console.error(
      "check-update 失败：查不到 registry 最新版本（" + latestRes.reason + "）——" +
        "查不到不等于无更新，按检查失败报（exit 2），不许静默放过。"
    );
    return 2;
  }

  const latest = latestRes.version;
  const installed = st.exists ? st.state.version : "unknown";
  const skillCount = st.exists ? st.state.skills.length : 0;
  let relation;
  if (st.exists) {
    const cmp = compareSemver(st.state.version, latest);
    if (cmp === null) {
      console.error(
        "check-update 失败：装机状态里的 version 不是可比较的版本号（" + st.state.version + "）——按检查失败报（exit 2）。"
      );
      return 2;
    }
    relation = cmp < 0 ? "older" : cmp > 0 ? "newer" : "equal";
  } else {
    relation = "unknown";
  }
  const updateAvailable = relation === "older" || relation === "unknown";

  const payload = {
    installed,
    latest,
    relation,
    update_available: updateAvailable,
    skills: skillCount,
    package: pkg.name,
  };
  // stdout 与通知命令的 stdin 用**同一份文本**：契约是「同格式」，同源最省心也不会漂
  const stdoutText = opts.json
    ? JSON.stringify(payload) + "\n"
    : "installed=" + payload.installed + "\n" +
      "latest=" + payload.latest + "\n" +
      "relation=" + payload.relation + "\n" +
      "update_available=" + String(payload.update_available) + "\n" +
      "skills=" + payload.skills + "\n" +
      "package=" + payload.package + "\n";
  process.stdout.write(stdoutText);

  // 通知钩子：只在「有东西可装」时叫它；通知失败不改退出码（只记 stderr）
  if (opts.notifyCmd !== null && updateAvailable) {
    const res = runNotifyCmd(opts.notifyCmd, stdoutText);
    if (!res.ok) {
      console.error("通知命令失败（不影响 check-update 的退出码）：" + res.reason);
    }
  }
  return updateAvailable ? 10 : 0;
}

/**
 * update —— 覆盖更新（复制语义与 install --force 完全一致：镜像式，保留机器本地状态）。
 *
 * 默认只更新**状态文件里记录的**本包技能（不碰目标目录里其它来源的技能）；
 * --all 更新本包提供的全部技能（首次装机 / 状态丢失后的 bootstrap）。
 */
async function cmdUpdate(opts) {
  const illegal = rejectIllegalFlags(opts, { all: true, dryRun: true }, "update");
  if (illegal) {
    console.error(illegal);
    return 2;
  }
  const target = path.resolve(opts.dir);
  let pkg;
  try {
    pkg = packageInfo();
  } catch (err) {
    console.error("update 失败：" + err.message);
    return 2;
  }
  const available = skillNames();
  if (!available.length || !fs.existsSync(SKILLS_DIR)) {
    console.error("update 失败：读不到本包技能源目录（" + SKILLS_DIR + "）");
    return 2;
  }

  const st = readState(target);
  if (st.corrupt && !opts.all) {
    console.error(
      "update 失败：装机状态文件损坏（" + path.join(target, STATE_FILE) + "）：" + st.reason +
        "\n  处置：修好该文件，或加 --all 按本包技能集重建状态并全量覆盖。"
    );
    return 2;
  }

  let plan;
  if (opts.all) {
    plan = available.slice();
  } else if (!st.exists) {
    console.error(
      "update 失败：找不到装机状态文件（" + path.join(target, STATE_FILE) + "），无法判断该更新哪些技能。\n" +
        "  处置：加 --all 按本包技能集全量覆盖（首次装机 / 状态丢失后的 bootstrap）。"
    );
    return 2;
  } else {
    plan = st.state.skills.slice();
  }

  const prefix = opts.dryRun ? "plan:" : "";
  let failed = 0;
  if (!opts.dryRun) fs.mkdirSync(target, { recursive: true }); // 空计划时也要有目录可写状态
  for (const name of plan) {
    if (!available.includes(name)) {
      console.log(prefix + "skipped=" + name + " reason=not-in-package");
      continue;
    }
    const src = path.join(SKILLS_DIR, name);
    const dest = path.join(target, name);
    if (opts.dryRun) {
      console.log(prefix + "updated=" + name);
      continue;
    }
    try {
      fs.mkdirSync(target, { recursive: true });
      copyDir(src, dest, true);
      restoreNpmStripped(dest);
      console.log(prefix + "updated=" + name);
    } catch (err) {
      failed++;
      console.log(prefix + "failed=" + name + " reason=" + String(err && err.message ? err.message : err));
    }
  }

  if (opts.dryRun) {
    console.log("（dry-run：只打印计划，未落盘）");
    return failed ? 1 : 0;
  }

  if (fs.existsSync(FEEDBACK_FILE)) {
    try {
      fs.copyFileSync(FEEDBACK_FILE, path.join(target, "FEEDBACK.md"));
    } catch (err) {
      console.error("反馈入口刷新失败（不影响技能更新）：" + err.message);
    }
  }

  // ── 状态怎么写：部分失败时**不推进**「已装版本」 ──
  // 状态文件是 check-update 判断「要不要更新」的唯一机器可读事实源。
  // 把没达成的版本写进去 ⇒ relation=equal / update_available=false
  // ⇒ 每日闭环永远不再重试那个坏掉的技能（状态说谎比没状态更危险）。
  // 三态：全成功 ⇒ 写本包版本；有失败且有旧状态 ⇒ 保留旧版本号（skills 仍按实况更新）；
  //       有失败且没有旧状态 ⇒ 干脆不写（状态缺失 = installed=unknown ⇒ 继续报「有可装的」）。
  const priorVersion =
    st.exists && st.state && typeof st.state.version === "string" && st.state.version.trim()
      ? st.state.version
      : "";
  if (failed > 0 && !priorVersion) {
    console.error("有 " + failed + " 个技能更新失败（已成功的照常生效）");
    console.error("  未写装机状态文件（.kits-state.json）：本次没装齐 ⇒「已装版本」这个事实不存在 ⇒ check-update 会继续报有可装的新版本。");
    console.error("  处置：重试 update；仍失败则人工介入（不许把这次记成「今天无需更新」）。");
    return 1;
  }
  try {
    writeInstallState(target, pkg, available, failed > 0 ? priorVersion : pkg.version);
  } catch (err) {
    console.error("装机状态写入失败：" + err.message);
    return 2;
  }
  if (failed) {
    console.error("有 " + failed + " 个技能更新失败（已成功的照常生效；状态版本未推进，仍是 " + priorVersion + "）");
    console.error("  ⇒ check-update 会继续报有可装的新版本 ⇒ 必须重试或人工介入，不许记成「今天无需更新」。");
    return 1;
  }
  return 0;
}

async function main() {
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
  if (opts.command === "list") return cmdList(opts);
  if (opts.command === "install") return cmdInstall(opts);
  if (opts.command === "check-update") return cmdCheckUpdate(opts);
  if (opts.command === "update") return cmdUpdate(opts);
  if (opts.command === "feedback") return cmdFeedback(opts);
  console.error("未知命令：" + opts.command);
  usage();
  return 2;
}

module.exports = {
  parseSemver,
  compareSemver,
  readState,
  writeStateAtomic,
  installedKitsSkills,
  fetchLatestVersion,
  readVersionFromPayload,
  copyDir,
  restoreNpmStripped,
  runNotifyCmd,
};

// 直接执行才跑主流程（require 进来时只取工具函数，测试用）
if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error("未预期的错误：" + (err && err.stack ? err.stack : err));
      process.exitCode = 2;
    }
  );
}
