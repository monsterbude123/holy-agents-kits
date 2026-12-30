// reuse-check: node:test node:assert node:http node:fs node:os node:path node:url node:child_process node:module
// 引擎测试（不属于任何技能）：安装器的「版本标记 + 更新检测 + 一键覆盖更新」机制。
//
// 缘起：装机副本此前**不带任何版本标记** → 机器无法判定「本机装的是哪个版本」，
// 「有没有新版」这个问题连问都问不出来（更新检测机制做不完的根因）。
// 本文件把三件事钉成机器可判据：
//   A. install / update 写 <target>/.kits-state.json（已装版本 + 已装技能的唯一事实源）
//   B. check-update 的三态退出码（0 无需更新 / 10 有新版本 / 2 检查失败）——只读，不写任何文件
//   C. update 的覆盖语义：镜像式复制（保留 config.json / node_modules 等机器本地状态），
//      且**只动状态里列出的本包技能**（目标目录里其它来源的技能一个都不许碰）
//
// 测试绝不许打真实 registry：全部用本地 http server / 本地 file:// fixture 驱动。
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const CLI = path.join(ROOT, "bin", "cli.js");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const require = createRequire(import.meta.url);
const { compareSemver, parseSemver } = require(CLI);

const STATE_FILE = ".kits-state.json";
// 真实包里最小的一个技能（2 个文件），用来测真实 install 路径
const REAL_SKILL = "adversarial-design-review";

// ── 小工具 ────────────────────────────────────────────────────────────

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hak-update-" + prefix + "-"));
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 清理失败不该盖掉断言 */
  }
}

// 注意：必须用**异步** spawn —— 本地假 registry 与被测 CLI 跑在同一个 node 进程里，
// spawnSync 会把事件循环堵死，假 registry 永远回不了包（实测每例拖满 10s 超时）。
function runCli(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const { env: envOverride, ...rest } = opts;
    // 通知钩子（--notify-cmd）走 shell，命令里的裸 `node` 必须在 PATH 里能找到
    // ⇒ 把 node 自己的目录顶到 PATH 最前（Windows 的 PATH 大小写不敏感，按原键名改）
    const env = withNodeOnPath({ ...process.env, ...(envOverride || {}) });
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      windowsHide: true,
      env,
      ...rest,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ status: code, stdout, stderr }));
  });
}

/** 把 node 自己的目录顶到 PATH 最前（Windows 下按现有键名改，不制造 PATH/Path 重复键）。 */
function withNodeOnPath(base) {
  const out = { ...base };
  const key = Object.keys(out).find((k) => k.toLowerCase() === "path") || "PATH";
  out[key] = path.dirname(process.execPath) + path.delimiter + (out[key] || "");
  return out;
}

/** 跑「假发布包」的安装器（可以同步跑）。 */
function runFakeCli(cli, args) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: ROOT, timeout: 60_000 });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

/**
 * 跑「假发布包」的安装器 —— **异步**版。
 * 需要连本地假 registry 时必须用异步 spawn：spawnSync 会堵死本进程的事件循环，
 * 假 registry 永远回不了包（实测每例拖满 10s 超时）。
 */
function runFakeCliAsync(cli, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: ROOT,
      windowsHide: true,
      env: withNodeOnPath(process.env),
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ status: code, stdout, stderr }));
  });
}

function readState(dir) {
  const file = path.join(dir, STATE_FILE);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function kv(stdout) {
  const out = {};
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^([a-z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** 本地假 registry：把 <base>/<pkg>/latest 指向给定的版本；其余路径 404。 */
async function startRegistry(versions, pkgName = PKG.name) {
  const server = http.createServer((req, res) => {
    const wanted = `/${pkgName}/latest`;
    if (versions.__raw && req.url === wanted) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(versions.__raw);
      return;
    }
    if (req.url === wanted) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version: versions.version }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

function closeRegistry(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * 本地假 registry：恒返 302 + 指定的 Location 头，并统计被请求了几次。
 * 用途：覆盖「registry 重定向」分支——畸形 Location（应 exit 2 而不是裸栈 exit 1）
 * 与自指 Location（应有跳数上限，而不是无限自我重定向、CLI 永不退出）。
 */
async function startRedirectRegistry(location, pkgName = PKG.name) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.writeHead(302, { Location: location });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}`, hits: () => hits };
}

/**
 * 慢速重定向 registry：每个请求先睡 delayMs 再回 302（自指 /hop）。
 * 用途：验证「超时是整条命令的总预算」——每跳都慢时，总耗时必须被总预算卡住，
 * 而不是「每跳一个 timeout」累加（D5）。
 */
async function startSlowRedirectRegistry(delayMs) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    setTimeout(() => {
      try {
        res.writeHead(302, { Location: "/hop" });
        res.end();
      } catch {
        /* 服务端已关（测试收尾）——忽略 */
      }
    }, delayMs);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}`, hits: () => hits };
}

/** 造一个「假发布包」：独立 package.json（可控版本）+ 假技能目录 + 真实安装器。 */
function makeFakePackage(dir, version, skills) {
  fs.rmSync(path.join(dir, "skills"), { recursive: true, force: true }); // 重造前清干净（模拟「新版少了一个技能」）
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.copyFileSync(CLI, path.join(dir, "bin", "cli.js"));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fake-kits", version, bin: { "fake-kits": "bin/cli.js" } }, null, 2)
  );
  for (const [name, content] of Object.entries(skills)) {
    const sdir = path.join(dir, "skills", name);
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, "SKILL.md"), content);
  }
  return path.join(dir, "bin", "cli.js");
}

function fakePkgCli(dir, version, skills) {
  return makeFakePackage(dir, version, skills);
}

/**
 * 造一个「假通知命令」：把 stdin 收到的内容**原样**写进 notified.txt，再按 exitCode 退出。
 * 刻意往 stdout 吐一句话 —— 用来证明 check-update 的 stdout 没被通知命令的输出污染。
 */
function makeNotifier(dir, exitCode = 0) {
  const script = path.join(dir, "notify.mjs");
  const out = path.join(dir, "notified.txt");
  fs.writeFileSync(
    script,
    [
      "import fs from 'node:fs';",
      "let d = '';",
      "process.stdin.on('data', (c) => { d += c; });",
      "process.stdin.on('end', () => {",
      `  fs.writeFileSync(${JSON.stringify(out)}, d);`,
      "  process.stdout.write('notify-noise-must-not-pollute-check-update-stdout\\n');",
      `  process.exit(${exitCode});`,
      "});",
      "",
    ].join("\n")
  );
  return { script, out };
}

/**
 * 拼通知命令的命令行。
 * 用**裸** `node`（第一个 token 不加引号）是有讲究的：cmd.exe /d /s /c 会剥掉整串的首尾引号，
 * 第一个 token 带引号且路径含空格时会被剥坏（`"C:\Program Files\node.exe" x` → `C:\Program Files\node.exe" x`）。
 * 裸 node + 引号包脚本路径 ⇒ 首 token 不带引号 ⇒ cmd 不剥，首尾引号正好配对。
 */
function notifyCommand(script) {
  return `node "${script}"`;
}

// ══ A. install 写版本标记 ═════════════════════════════════════════════

test("A1 install 之后写 .kits-state.json：字段正确、version=本包 version、skills 只含本包技能", async () => {
  const target = tmpdir("install-state");
  try {
    // 目标目录里先放一个「非 kits 来源」的技能 —— 它不许出现在状态里
    fs.mkdirSync(path.join(target, "noodle-external"), { recursive: true });
    fs.writeFileSync(path.join(target, "noodle-external", "SKILL.md"), "外部技能");

    const r = await runCli(["install", REAL_SKILL, "--dir", target]);
    assert.equal(r.status, 0, "install 应成功：" + r.stderr);

    const state = readState(target);
    assert.ok(state, "状态文件必须存在");
    assert.equal(state.package, PKG.name);
    assert.equal(state.version, PKG.version, "version 必须等于本包 package.json 的 version");
    assert.match(state.installedAt, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/, "installedAt 必须是 ISO8601");
    assert.deepEqual(state.skills, [REAL_SKILL], "skills 只含本包提供的技能");
    assert.ok(!state.skills.includes("noodle-external"), "非 kits 来源的技能不许进状态");

    // 状态文件在目标目录根下
    assert.ok(fs.existsSync(path.join(target, STATE_FILE)));
  } finally {
    cleanup(target);
  }
});

test("A2 本次没装任何技能 ⇒ 不覆盖旧状态（不把别人的事实写糊）", async () => {
  const target = tmpdir("install-skip");
  try {
    const r0 = await runCli(["install", REAL_SKILL, "--dir", target]);
    assert.equal(r0.status, 0);
    const before = fs.readFileSync(path.join(target, STATE_FILE), "utf8");

    // 再装一次（已存在、无 --force）→ 跳过，不装任何东西
    const r1 = await runCli(["install", REAL_SKILL, "--dir", target]);
    assert.equal(r1.status, 1, "跳过应返回 1");
    assert.match(r1.stderr, /跳过/);

    const after = fs.readFileSync(path.join(target, STATE_FILE), "utf8");
    assert.equal(after, before, "没装任何技能时旧状态必须原样保留");
  } finally {
    cleanup(target);
  }
});

// ══ B. check-update 三态退出码 ════════════════════════════════════════

test("B1 semver 比较：equal / newer / older（prerelease 忽略）", () => {
  assert.equal(compareSemver("1.0.0", "1.0.0"), 0, "1.0.0 vs 1.0.0 ⇒ equal");
  assert.equal(compareSemver("1.0.0", "1.0.1"), -1, "1.0.0 vs 1.0.1 ⇒ older");
  assert.equal(compareSemver("1.0.0", "0.9.9"), 1, "1.0.0 vs 0.9.9 ⇒ newer");
  assert.equal(compareSemver("1.0.0-beta.1", "1.0.0"), 0, "prerelease 忽略");
  assert.equal(compareSemver("v1.2.3", "1.2.3"), 0, "v 前缀容忍");
  assert.equal(parseSemver("not-a-version"), null, "不可解析的版本号返回 null");
});

test("B2 check-update：已装版本比 registry 旧 ⇒ exit 10 + relation=older + update_available=true", async () => {
  const target = tmpdir("cu-newer");
  const reg = await startRegistry({ version: "9.9.9" });
  try {
    fs.writeFileSync(
      path.join(target, STATE_FILE),
      JSON.stringify({ package: PKG.name, version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills: ["a", "b"] })
    );
    const r = await runCli(["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(r.status, 10, "有新版可装必须 exit 10（stderr:" + r.stderr + "）");
    const out = kv(r.stdout);
    assert.equal(out.installed, "1.0.0");
    assert.equal(out.latest, "9.9.9");
    assert.equal(out.relation, "older");
    assert.equal(out.update_available, "true");
    assert.equal(out.skills, "2");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

test("B3 check-update：同版 ⇒ exit 0 + relation=equal；本机比 registry 新 ⇒ exit 0 + relation=newer", async () => {
  const target = tmpdir("cu-equal");
  const reg = await startRegistry({ version: "2.0.0" });
  try {
    const write = (version) =>
      fs.writeFileSync(
        path.join(target, STATE_FILE),
        JSON.stringify({ package: PKG.name, version, installedAt: "2026-01-01T00:00:00.000Z", skills: [] })
      );

    write("2.0.0");
    let r = await runCli(["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(r.status, 0, "同版必须 exit 0");
    assert.equal(kv(r.stdout).relation, "equal");
    assert.equal(kv(r.stdout).update_available, "false");

    write("3.0.0");
    r = await runCli(["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(r.status, 0, "本机更新 ⇒ 无需更新，exit 0");
    assert.equal(kv(r.stdout).relation, "newer");
    assert.equal(kv(r.stdout).update_available, "false");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

test("B4 check-update：状态缺失 ⇒ installed=unknown + exit 10（有内容可装，走 bootstrap）", async () => {
  const target = tmpdir("cu-unknown");
  const reg = await startRegistry({ version: "5.0.0" });
  try {
    const r = await runCli(["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(r.status, 10, "状态缺失时按「有内容可装」处理");
    const out = kv(r.stdout);
    assert.equal(out.installed, "unknown");
    assert.equal(out.latest, "5.0.0");
    assert.equal(out.relation, "unknown");
    assert.equal(out.update_available, "true");
    assert.equal(out.skills, "0");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

test("B5 check-update：registry 不可达 / 404 / 非 JSON ⇒ 一律 exit 2（查不到 ≠ 无更新）", async () => {
  const target = tmpdir("cu-fail");
  try {
    // 不可达：起一个 server 拿到端口后立刻关掉 → 连接被拒
    const reg = await startRegistry({ version: "1.0.0" });
    const deadBase = reg.base;
    await closeRegistry(reg.server);

    fs.writeFileSync(
      path.join(target, STATE_FILE),
      JSON.stringify({ package: PKG.name, version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills: [] })
    );

    let r = await runCli(["check-update", "--dir", target, "--registry", deadBase]);
    assert.equal(r.status, 2, "registry 不可达必须 exit 2");
    assert.match(r.stderr, /查不到/, "失败必须给具体原因，不许静默");

    // 404
    const reg404 = await startRegistry({ version: "1.0.0" });
    await closeRegistry(reg404.server);
    const reg404b = await startRegistry({ version: "1.0.0" });
    try {
      // 请求一个不存在的路径：用空 base 让 URL 落成 /<pkg>/latest 之外的路径
      const bad = await runCli(["check-update", "--dir", target, "--registry", reg404b.base + "/nope"]);
      assert.equal(bad.status, 2, "404 必须 exit 2");
      assert.match(bad.stderr, /404/);
    } finally {
      await closeRegistry(reg404b.server);
    }

    // 非 JSON
    const regRaw = await startRegistry({ __raw: "<html>404</html>" });
    try {
      const bad2 = await runCli(["check-update", "--dir", target, "--registry", regRaw.base]);
      assert.equal(bad2.status, 2, "非 JSON 必须 exit 2");
      assert.match(bad2.stderr, /JSON/);
    } finally {
      await closeRegistry(regRaw.server);
    }
  } finally {
    cleanup(target);
  }
});

test("B6 check-update：状态文件损坏 ⇒ exit 2；参数非法 ⇒ exit 2", async () => {
  const target = tmpdir("cu-corrupt");
  const reg = await startRegistry({ version: "1.0.0" });
  try {
    fs.writeFileSync(path.join(target, STATE_FILE), "{ 这不是 JSON");
    const r = await runCli(["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(r.status, 2, "状态损坏必须 exit 2");
    assert.match(r.stderr, /损坏/);

    // 参数非法
    const r2 = await runCli(["check-update", "--dir", target, "--registry", reg.base, "--force"]);
    assert.equal(r2.status, 2, "非法参数必须 exit 2");
    assert.match(r2.stderr, /不接受/);
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

test("B7 check-update：--json 输出同一组字段；且整个过程不写任何文件", async () => {
  const target = tmpdir("cu-json");
  const reg = await startRegistry({ version: "9.0.0" });
  try {
    fs.writeFileSync(
      path.join(target, STATE_FILE),
      JSON.stringify({ package: PKG.name, version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills: ["x"] })
    );
    const stateBefore = fs.readFileSync(path.join(target, STATE_FILE), "utf8");
    const listingBefore = fs.readdirSync(target).sort().join(",");

    const r = await runCli(["check-update", "--dir", target, "--registry", reg.base, "--json"]);
    assert.equal(r.status, 10);
    const obj = JSON.parse(r.stdout.trim());
    assert.equal(obj.installed, "1.0.0");
    assert.equal(obj.latest, "9.0.0");
    assert.equal(obj.relation, "older");
    assert.equal(obj.update_available, true);
    assert.equal(obj.skills, 1);
    assert.equal(obj.package, PKG.name);

    assert.equal(fs.readFileSync(path.join(target, STATE_FILE), "utf8"), stateBefore, "check-update 不许写状态文件");
    assert.equal(fs.readdirSync(target).sort().join(","), listingBefore, "check-update 不许新增/删除文件");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

// ══ C. update 覆盖语义 ════════════════════════════════════════════════

test("C1 update：更新到新版本内容 + 保留 config.json / node_modules + 只动状态里列出的技能", () => {
  const pkgRoot = tmpdir("upd-pkg");
  const target = tmpdir("upd-target");
  try {
    // 「旧版本」发布包：只有 alpha
    const cliV1 = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha v1\n" });
    const r0 = runFakeCli(cliV1, ["install", "alpha", "--dir", target]);
    assert.equal(r0.status, 0, "旧版本 install 失败：" + r0.stderr);

    // 本机状态：装好的技能被本地改过 + 机器本地状态文件
    fs.writeFileSync(path.join(target, "alpha", "SKILL.md"), "# alpha 本地旧内容\n");
    fs.writeFileSync(path.join(target, "alpha", "config.json"), '{"port":12345}');
    fs.mkdirSync(path.join(target, "alpha", "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(target, "alpha", "node_modules", "keep.txt"), "keep");

    // 目标目录里另放一个「非 kits 来源」的技能 —— update 一个字都不许碰它
    const extDir = path.join(target, "noodle-external");
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(extDir, "SKILL.md"), "外部技能不许被碰");
    fs.writeFileSync(path.join(extDir, "marker.txt"), "marker");
    const extBefore = fs.readFileSync(path.join(extDir, "marker.txt"), "utf8");

    // 「新版本」发布包：alpha 内容变了，还多了一个 beta
    const cliV2 = fakePkgCli(pkgRoot, "1.1.0", { alpha: "# alpha v2 新内容\n", beta: "# beta v2\n" });

    const r = runFakeCli(cliV2, ["update", "--dir", target]);
    assert.equal(r.status, 0, "update 失败：" + r.stderr);
    assert.match(r.stdout, /updated=alpha/, "alpha 必须被更新");

    // 内容更新到新版本
    assert.equal(fs.readFileSync(path.join(target, "alpha", "SKILL.md"), "utf8"), "# alpha v2 新内容\n");

    // 机器本地状态保住
    assert.equal(fs.readFileSync(path.join(target, "alpha", "config.json"), "utf8"), '{"port":12345}', "config.json 必须保住");
    assert.ok(fs.existsSync(path.join(target, "alpha", "node_modules", "keep.txt")), "node_modules 必须保住");

    // 非 kits 来源的技能没被碰
    assert.equal(fs.readFileSync(path.join(extDir, "marker.txt"), "utf8"), extBefore, "非 kits 技能不许被碰");
    assert.equal(fs.readFileSync(path.join(extDir, "SKILL.md"), "utf8"), "外部技能不许被碰");

    // beta 不在旧状态里 ⇒ 默认 update 不许装它
    assert.ok(!fs.existsSync(path.join(target, "beta")), "不在状态里的本包技能不许被默认 update 装上");

    // 状态：version = 本包版本；skills = 更新后的技能集
    const state = readState(target);
    assert.equal(state.version, "1.1.0");
    assert.deepEqual(state.skills, ["alpha"]);
  } finally {
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("C2 update --all：把本包技能全部装上并写状态（首次装机 / bootstrap）", () => {
  const pkgRoot = tmpdir("all-pkg");
  const target = tmpdir("all-target");
  try {
    const cli = fakePkgCli(pkgRoot, "2.3.4", { alpha: "# alpha\n", beta: "# beta\n" });
    const r = runFakeCli(cli, ["update", "--all", "--dir", target]);
    assert.equal(r.status, 0, "update --all 失败：" + r.stderr);
    assert.match(r.stdout, /updated=alpha/);
    assert.match(r.stdout, /updated=beta/);
    assert.ok(fs.existsSync(path.join(target, "alpha", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(target, "beta", "SKILL.md")));
    const state = readState(target);
    assert.equal(state.version, "2.3.4");
    assert.deepEqual(state.skills, ["alpha", "beta"]);
  } finally {
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("C3 update：没有状态且没给 --all ⇒ exit 2，并给出可执行提示", () => {
  const pkgRoot = tmpdir("nostate-pkg");
  const target = tmpdir("nostate-target");
  try {
    const cli = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha\n" });
    const r = runFakeCli(cli, ["update", "--dir", target]);
    assert.equal(r.status, 2, "缺状态且没 --all 必须 exit 2");
    assert.match(r.stderr, /--all/, "提示里必须说清怎么处置");
    assert.equal(readState(target), null, "失败不该写状态文件");
  } finally {
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("C4 update --dry-run：只打印计划，不落盘（状态与文件都不变）", () => {
  const pkgRoot = tmpdir("dry-pkg");
  const target = tmpdir("dry-target");
  try {
    const cliV1 = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha v1\n" });
    const r0 = runFakeCli(cliV1, ["install", "alpha", "--dir", target]);
    assert.equal(r0.status, 0);
    const stateBefore = fs.readFileSync(path.join(target, STATE_FILE), "utf8");

    const cliV2 = fakePkgCli(pkgRoot, "2.0.0", { alpha: "# alpha v2\n" });
    const r = runFakeCli(cliV2, ["update", "--dry-run", "--dir", target]);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /plan:updated=alpha/, "dry-run 必须带 plan: 前缀");
    assert.equal(fs.readFileSync(path.join(target, "alpha", "SKILL.md"), "utf8"), "# alpha v1\n", "dry-run 不许改文件");
    assert.equal(fs.readFileSync(path.join(target, STATE_FILE), "utf8"), stateBefore, "dry-run 不许改状态");
  } finally {
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("C5 update：状态里的技能已不在本包 ⇒ skipped=... reason=not-in-package", () => {
  const pkgRoot = tmpdir("drop-pkg");
  const target = tmpdir("drop-target");
  try {
    const cliV1 = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha\n", gone: "# gone\n" });
    const r0 = runFakeCli(cliV1, ["install", "alpha", "gone", "--dir", target]);
    assert.equal(r0.status, 0);

    // 新版本不再提供 gone
    const cliV2 = fakePkgCli(pkgRoot, "1.1.0", { alpha: "# alpha v2\n" });
    const r = runFakeCli(cliV2, ["update", "--dir", target]);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /skipped=gone reason=not-in-package/);
    const state = readState(target);
    assert.deepEqual(state.skills, ["alpha"], "已不在本包的技能从状态里摘掉");
  } finally {
    cleanup(target);
    cleanup(pkgRoot);
  }
});

// ── C6/C7：部分失败时「已装版本」不许被推进 ──
// 缘起：冷上下文审查 D1（major）——update 有技能复制失败时仍无条件写状态，
// 且版本写成新版本 ⇒ check-update 报 relation=equal ⇒ 每日更新闭环永远不再重试坏掉的技能。
// 状态文件是「已装版本」的唯一机器可读事实源，让它说谎比没有状态更危险。

/** 把目标目录里的 <skill>/SKILL.md 换成目录 ⇒ 复制时 EPERM ⇒ 该技能更新失败。 */
function breakSkillMd(target, name) {
  const p = path.join(target, name, "SKILL.md");
  fs.rmSync(p, { force: true });
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, "not-a-file.txt"), "这是个目录，不是 SKILL.md 文件");
}

/**
 * 把目标目录里的 <skill> 整个换成**文件** ⇒ 复制必失败（EEXIST），
 * 且该技能在磁盘上「查不到」（`<skill>/SKILL.md` 不存在）。
 *
 * 这是 D1 复现链的**原始形状**：只有这种形状才能让「按磁盘实况重算技能集合」
 * 真的把坏掉的技能抹掉（换成目录时 SKILL.md 仍存在，抹不掉 ⇒ 测不出 D1）。
 */
function breakSkillDir(target, name) {
  const p = path.join(target, name);
  fs.rmSync(p, { recursive: true, force: true });
  fs.writeFileSync(p, "这不是目录，是文件");
}

test("C6 update 部分失败 ⇒ exit 1 + 状态版本不推进 + check-update 仍报「有可装的新版本」", async () => {
  const pkgRoot = tmpdir("partial-pkg");
  const target = tmpdir("partial-target");
  const reg = await startRegistry({ version: "2.0.0" }, "fake-kits");
  try {
    // 旧版本装上 alpha + beta
    const cliV1 = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha v1\n", beta: "# beta v1\n" });
    const r0 = runFakeCli(cliV1, ["install", "alpha", "beta", "--dir", target]);
    assert.equal(r0.status, 0, "旧版本 install 失败：" + r0.stderr);
    assert.equal(readState(target).version, "1.0.0", "前置：旧版本装好后状态应是 1.0.0");

    breakSkillMd(target, "beta"); // beta 这次复制必失败

    // 新版本：alpha 内容也变了（成功的那部分照常生效）
    const cliV2 = fakePkgCli(pkgRoot, "2.0.0", { alpha: "# alpha v2\n", beta: "# beta v2\n" });

    const r = runFakeCli(cliV2, ["update", "--dir", target]);
    assert.equal(r.status, 1, "部分失败必须 exit 1（stderr:" + r.stderr + "）");
    assert.match(r.stdout, /failed=beta/, "失败技能必须点名");
    assert.match(r.stderr, /状态版本未推进/, "必须说清状态版本没推进");

    // 关键断言：状态里的 version 仍是旧版本 —— 状态文件不许谎报「已装 2.0.0」
    const state = readState(target);
    assert.equal(state.version, "1.0.0", "部分失败时状态版本必须保持旧版本（不许推进）");

    // 成功的那个技能照常更新到新内容
    assert.equal(fs.readFileSync(path.join(target, "alpha", "SKILL.md"), "utf8"), "# alpha v2\n");

    // ⇒ check-update 仍然报「有可装的新版本」，每日闭环会继续重试（而不是 exit 0 谎报无需更新）
    const cu = await runFakeCliAsync(cliV2, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(cu.status, 10, "check-update 必须仍报有可装的新版本（stderr:" + cu.stderr + "）");
    const out = kv(cu.stdout);
    assert.equal(out.installed, "1.0.0");
    assert.equal(out.latest, "2.0.0");
    assert.equal(out.relation, "older");
    assert.equal(out.update_available, "true");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("C7 update 部分失败且没有旧状态 ⇒ exit 1 + 不写状态文件 + check-update 报 unknown（exit 10）", async () => {
  const pkgRoot = tmpdir("partial2-pkg");
  const target = tmpdir("partial2-target");
  const reg = await startRegistry({ version: "2.0.0" }, "fake-kits");
  try {
    // 目标目录里先放一个坏掉的 beta（SKILL.md 是目录）⇒ 复制必失败
    fs.mkdirSync(path.join(target, "beta"), { recursive: true });
    breakSkillMd(target, "beta");

    const cli = fakePkgCli(pkgRoot, "2.0.0", { alpha: "# alpha\n", beta: "# beta\n" });
    const r = runFakeCli(cli, ["update", "--all", "--dir", target]);
    assert.equal(r.status, 1, "部分失败必须 exit 1（stderr:" + r.stderr + "）");
    assert.match(r.stderr, /未写装机状态文件/, "没装齐就不许写「已装版本」这个事实");

    // 没有旧版本可保留 ⇒ 干脆不写状态文件（缺状态 = installed=unknown ⇒ 继续报「有可装的」）
    assert.equal(readState(target), null, "部分失败且无旧状态时不许写状态文件");

    const cu = await runFakeCliAsync(cli, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(cu.status, 10, "check-update 必须报有可装的新版本（stderr:" + cu.stderr + "）");
    const out = kv(cu.stdout);
    assert.equal(out.installed, "unknown");
    assert.equal(out.relation, "unknown");
    assert.equal(out.update_available, "true");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(pkgRoot);
  }
});

// ══ D. check-update 的通知钩子（--notify-cmd） ═════════════════════════

test("D1 --notify-cmd：有新版可装时被调用、stdin 拿到与检测结果一致的 key=value 行；relation=equal 时不被调用", async () => {
  const target = tmpdir("notify-target");
  const ndir = tmpdir("notify-cmd");
  const reg = await startRegistry({ version: "9.9.9" });
  try {
    const { script, out } = makeNotifier(ndir);
    const write = (version) =>
      fs.writeFileSync(
        path.join(target, STATE_FILE),
        JSON.stringify({ package: PKG.name, version, installedAt: "2026-01-01T00:00:00.000Z", skills: ["a", "b"] })
      );

    // 有新版可装（relation=older，update_available=true）⇒ 通知命令必须被调用
    write("1.0.0");
    const listingBefore = fs.readdirSync(target).sort().join(",");
    const r = await runCli([
      "check-update",
      "--dir",
      target,
      "--registry",
      reg.base,
      "--notify-cmd",
      notifyCommand(script),
    ]);
    assert.equal(r.status, 10, "有新版可装必须 exit 10（stderr:" + r.stderr + "）");
    assert.ok(fs.existsSync(out), "通知命令必须被调用（它该把 stdin 落盘）");

    // 通知命令拿到的 key=value 行必须与检测结果一致
    const notified = kv(fs.readFileSync(out, "utf8"));
    assert.equal(notified.installed, "1.0.0");
    assert.equal(notified.latest, "9.9.9");
    assert.equal(notified.relation, "older");
    assert.equal(notified.update_available, "true");
    assert.equal(notified.skills, "2");
    assert.equal(notified.package, PKG.name);

    // 「与 check-update 自己的 stdout 同格式」= 逐字相同
    assert.equal(fs.readFileSync(out, "utf8"), r.stdout, "通知命令的 stdin 必须与 stdout 逐字一致");

    // 通知命令自己的输出不许污染 check-update 的 stdout
    assert.equal(Object.keys(kv(r.stdout)).length, 6, "stdout 只许有那 6 个 key=value 行");
    assert.ok(!r.stdout.includes("notify-noise"), "通知命令的 stdout 不许混进 check-update 的 stdout");

    // 走了通知钩子也不许写目标目录任何文件
    assert.equal(fs.readdirSync(target).sort().join(","), listingBefore, "check-update 不许新增/删除目标目录文件");

    // relation=equal ⇒ 无需更新 ⇒ 不调用通知命令
    fs.rmSync(out, { force: true });
    write("9.9.9");
    const r2 = await runCli([
      "check-update",
      "--dir",
      target,
      "--registry",
      reg.base,
      "--notify-cmd",
      notifyCommand(script),
    ]);
    assert.equal(r2.status, 0, "同版必须 exit 0");
    assert.equal(kv(r2.stdout).relation, "equal");
    assert.ok(!fs.existsSync(out), "relation=equal 时不许调用通知命令");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(ndir);
  }
});

test("D2 --notify-cmd：通知命令跑挂了（退出码非 0 / 起不来）⇒ check-update 的退出码不变，失败记进 stderr", async () => {
  const target = tmpdir("notify-fail");
  const ndir = tmpdir("notify-fail-cmd");
  const reg = await startRegistry({ version: "9.9.9" });
  try {
    fs.writeFileSync(
      path.join(target, STATE_FILE),
      JSON.stringify({ package: PKG.name, version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills: [] })
    );

    // 通知命令自己退出 1
    const { script } = makeNotifier(ndir, 1);
    const r = await runCli([
      "check-update",
      "--dir",
      target,
      "--registry",
      reg.base,
      "--notify-cmd",
      notifyCommand(script),
    ]);
    assert.equal(r.status, 10, "通知命令失败**不许**改 check-update 的退出码");
    assert.match(r.stderr, /通知命令失败/, "通知失败必须记进 stderr");
    assert.match(r.stderr, /退出码 1/, "stderr 必须说清通知命令的退出码");
    assert.equal(kv(r.stdout).relation, "older", "stdout 不许被通知失败影响");

    // 通知命令根本起不来（不存在的命令）
    const r2 = await runCli([
      "check-update",
      "--dir",
      target,
      "--registry",
      reg.base,
      "--notify-cmd",
      "kits-no-such-notify-command-xyz",
    ]);
    assert.equal(r2.status, 10, "通知命令起不来也不许改 check-update 的退出码");
    assert.match(r2.stderr, /通知命令失败/, "起不来也必须记进 stderr");
    assert.equal(kv(r2.stdout).relation, "older", "stdout 不许被通知失败影响");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(ndir);
  }
});

test("D3 --notify-cmd：空串 / 纯空格 ⇒ exit 2（参数非法），且不许执行任何外部命令", async () => {
  const target = tmpdir("notify-bad");
  const ndir = tmpdir("notify-bad-cmd");
  const reg = await startRegistry({ version: "9.9.9" });
  try {
    fs.writeFileSync(
      path.join(target, STATE_FILE),
      JSON.stringify({ package: PKG.name, version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills: [] })
    );
    const { out } = makeNotifier(ndir);

    const r = await runCli(["check-update", "--dir", target, "--registry", reg.base, "--notify-cmd", ""]);
    assert.equal(r.status, 2, "空通知命令必须 exit 2");
    assert.match(r.stderr, /--notify-cmd 需要一条非空命令/, "必须报「通知命令为空」这个具体原因");
    assert.ok(!/未知参数/.test(r.stderr), "不许报「未知参数」——旧实现报的就是这个，等于没判这件事");

    const r2 = await runCli(["check-update", "--dir", target, "--registry", reg.base, "--notify-cmd", "   "]);
    assert.equal(r2.status, 2, "纯空格的通知命令必须 exit 2");
    assert.match(r2.stderr, /--notify-cmd 需要一条非空命令/);

    assert.ok(!fs.existsSync(out), "参数非法时不许执行任何外部命令");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(ndir);
  }
});

test("D4 --notify-cmd 配 --json：stdin 拿到的是同一份 JSON（与 stdout 同格式）", async () => {
  const target = tmpdir("notify-json");
  const ndir = tmpdir("notify-json-cmd");
  const reg = await startRegistry({ version: "9.9.9" });
  try {
    fs.writeFileSync(
      path.join(target, STATE_FILE),
      JSON.stringify({ package: PKG.name, version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills: ["x"] })
    );
    const { script, out } = makeNotifier(ndir);
    const r = await runCli([
      "check-update",
      "--dir",
      target,
      "--registry",
      reg.base,
      "--json",
      "--notify-cmd",
      notifyCommand(script),
    ]);
    assert.equal(r.status, 10);
    assert.ok(fs.existsSync(out), "通知命令必须被调用");
    assert.equal(
      fs.readFileSync(out, "utf8"),
      r.stdout,
      "--json 时通知命令的 stdin 必须与 stdout 逐字一致（同格式）"
    );
    const obj = JSON.parse(fs.readFileSync(out, "utf8").trim());
    assert.equal(obj.relation, "older");
    assert.equal(obj.update_available, true);
    assert.equal(obj.latest, "9.9.9");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(ndir);
  }
});

test("D5 不给 --notify-cmd 时行为与从前完全一致（不执行任何外部命令）", async () => {
  const target = tmpdir("notify-none");
  const reg = await startRegistry({ version: "9.9.9" });
  try {
    fs.writeFileSync(
      path.join(target, STATE_FILE),
      JSON.stringify({ package: PKG.name, version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills: ["x"] })
    );
    const r = await runCli(["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(r.status, 10);
    const out = kv(r.stdout);
    assert.equal(out.installed, "1.0.0");
    assert.equal(out.latest, "9.9.9");
    assert.equal(out.relation, "older");
    assert.equal(out.update_available, "true");
    assert.equal(out.skills, "1");
    assert.equal(out.package, PKG.name);
    assert.equal(r.stderr, "", "没给 --notify-cmd 时不许有任何 stderr 噪音");
    // stdout 格式是硬契约（调用方脚本按行解析）⇒ 逐字钉住
    assert.equal(
      r.stdout,
      "installed=1.0.0\nlatest=9.9.9\nrelation=older\nupdate_available=true\nskills=1\npackage=" + PKG.name + "\n"
    );
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

// ── D10：registry 重定向的两个坏形态 ────────────────────────────────
// 缘起：0.30.7 冷上下文审查（review-reports/2026-12-26-2f50b94.md D10）复现出
//   (A) 畸形 Location ⇒ new URL() 在 http 响应回调里抛错 ⇒ 未捕获异常 ⇒ exit 1 + 裸栈
//       （退出码越出 {0,10,2} 契约）；
//   (B) 自指相对 Location ⇒ 自实现的重定向跟随没有跳数上限 ⇒ 无限自我重定向、永不退出
//       （每日更新任务就此卡死）。
// 判据：两者都必须收敛成「检查失败 ⇒ exit 2 + 一句人话原因」。
test("D10 畸形 Location ⇒ exit 2 + 人话原因（不许裸栈、不许 exit 1）", async () => {
  const bad = ["http://[bad-loc", "http://%zz", "http://host:port99999999/x"];
  for (const loc of bad) {
    const target = tmpdir("redirect-bad");
    const reg = await startRedirectRegistry(loc);
    try {
      const r = await runFakeCliAsync(CLI, ["check-update", "--dir", target, "--registry", reg.base]);
      assert.equal(r.status, 2, "畸形 Location（" + loc + "）必须按「检查失败」报 exit 2，实际 exit " + r.status);
      assert.ok(
        !/TypeError|Invalid URL|node:internal/.test(r.stderr),
        "不许把裸 Node 栈当失败原因（" + loc + "）：" + r.stderr.slice(0, 300)
      );
      assert.ok(r.stderr.includes("非法"), "失败原因必须是人话（" + loc + "），实际：" + r.stderr.slice(0, 300));
    } finally {
      await closeRegistry(reg.server);
      cleanup(target);
    }
  }
});

test("D10 自指 Location ⇒ exit 2 + 请求次数有上限（不许无限自我重定向）", async () => {
  const target = tmpdir("redirect-loop");
  const reg = await startRedirectRegistry("%%");
  try {
    const r = await runFakeCliAsync(CLI, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(r.status, 2, "自指 Location 必须收敛成「检查失败」exit 2，实际 exit " + r.status);
    assert.ok(r.stderr.includes("重定向"), "失败原因必须点明是重定向问题，实际：" + r.stderr.slice(0, 300));
    assert.ok(
      reg.hits() <= 6,
      "请求次数必须有上限（实测 " + reg.hits() + " 次）——没有上限就是无限自我重定向，CLI 永不退出"
    );
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

// ══ R. 冷上下文审查 D1–D5 的黑盒回归 ══════════════════════════════════
//
// R1（D1，major）：部分失败后坏掉的技能不许从 state.skills 里消失 ——
//   它消失 ⇒ 下次 update 根本不碰它 ⇒ 却因「本次没失败」把版本推上去 ⇒
//   状态重新说谎（check-update 报 relation=equal，每日闭环永远不再重试它）。
// R2（D2）：失败分支的处置建议必须**可执行**（照做不许必然 exit 2）。
// R3（D3）：文案不许无条件声称「check-update 会报 exit 10」——三种真实结果都要说。
// R4（D4）：install 路径与 update 共用同一套判定（跳过 ≠ 装不上，但同样不许推进版本）。
// R5（D5）：registry 超时是**整条命令的总预算**，不是每跳重置。

test("R1 部分失败后坏掉的技能不许从 state.skills 消失 ⇒ 下次 update 仍会重试它（状态不许说谎）", async () => {
  const pkgRoot = tmpdir("d1-pkg");
  const target = tmpdir("d1-target");
  const reg = await startRegistry({ version: "2.0.0" }, "fake-kits");
  try {
    // ① 装 v1（alpha + beta）
    const cliV1 = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha v1\n", beta: "# beta v1\n" });
    const r0 = runFakeCli(cliV1, ["install", "alpha", "beta", "--dir", target]);
    assert.equal(r0.status, 0, "旧版本 install 失败：" + r0.stderr);
    assert.deepEqual(readState(target).skills, ["alpha", "beta"], "前置：两个技能都在状态里");

    // ② 把 beta 弄坏：整个换成**文件** ⇒ 复制必失败 + 磁盘上查不到（D1 复现链的原始形状）
    breakSkillDir(target, "beta");

    // ③ 用 v2 更新 ⇒ beta 失败
    const cliV2 = fakePkgCli(pkgRoot, "2.0.0", { alpha: "# alpha v2\n", beta: "# beta v2\n" });
    const r1 = runFakeCli(cliV2, ["update", "--dir", target]);
    assert.equal(r1.status, 1, "部分失败必须 exit 1：" + r1.stderr);

    // ④ 关键断言：beta 不许从状态里消失（它还在等重试），版本不许推进
    const s1 = readState(target);
    assert.deepEqual(s1.skills, ["alpha", "beta"], "坏掉的技能不许从状态里消失（D1 的本体）");
    assert.equal(s1.version, "1.0.0", "部分失败时版本不许推进");

    // ④b beta 还是旧内容时，check-update 不许报 relation=equal（那会掩盖它没修好）
    const cu1 = await runFakeCliAsync(cliV2, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(cu1.status, 10, "beta 还没修好 ⇒ check-update 必须仍报「有可装的新版本」：" + cu1.stderr);
    assert.equal(kv(cu1.stdout).relation, "older");

    // ⑤ 排障：beta 恢复成正常目录（内容仍是 v1）
    fs.rmSync(path.join(target, "beta"), { recursive: true, force: true });
    fs.mkdirSync(path.join(target, "beta"), { recursive: true });
    fs.writeFileSync(path.join(target, "beta", "SKILL.md"), "# beta v1\n");

    // ⑥ 再 update ⇒ beta 必须**真的**被更新到 v2（它还在更新集合里）
    const r2 = runFakeCli(cliV2, ["update", "--dir", target]);
    assert.equal(r2.status, 0, "排障后重试必须成功：" + r2.stderr);
    assert.equal(
      fs.readFileSync(path.join(target, "beta", "SKILL.md"), "utf8"),
      "# beta v2\n",
      "beta 必须被真正更新到 v2（它没从更新集合里消失）"
    );
    const s2 = readState(target);
    assert.equal(s2.version, "2.0.0", "全部刷齐后版本才推进");
    assert.deepEqual(s2.skills, ["alpha", "beta"]);

    // ⑦ 此时 relation=equal 是**真话**（beta 确实是 v2），不是掩盖
    const cu2 = await runFakeCliAsync(cliV2, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(cu2.status, 0);
    assert.equal(kv(cu2.stdout).relation, "equal");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("R2 失败分支的处置建议必须可执行：照 stderr 做（重试 update --all）不许必然 exit 2", async () => {
  const pkgRoot = tmpdir("d2-pkg");
  const target = tmpdir("d2-target");
  try {
    // 目标目录里放一个坏掉的 beta（SKILL.md 是目录）⇒ 复制必失败；且**没有旧状态**
    fs.mkdirSync(path.join(target, "beta"), { recursive: true });
    breakSkillMd(target, "beta");

    const cli = fakePkgCli(pkgRoot, "2.0.0", { alpha: "# alpha\n", beta: "# beta\n" });
    const r = runFakeCli(cli, ["update", "--all", "--dir", target]);
    assert.equal(r.status, 1, "部分失败必须 exit 1：" + r.stderr);
    assert.match(r.stderr, /未写装机状态文件/, "没装齐就不许写「已装版本」这个事实");
    assert.match(r.stderr, /重试 update --all/, "处置建议必须写明 --all（无 --all 会因状态缺失 exit 2）");

    // 没有状态文件且不给 --all ⇒ 必然 exit 2（这正是处置建议必须写 --all 的原因）
    const plain = runFakeCli(cli, ["update", "--dir", target]);
    assert.equal(plain.status, 2, "无状态且无 --all 必须 exit 2（所以建议里必须有 --all）：" + plain.stderr);

    // 照 stderr 的建议做：先排障，再重试 update --all ⇒ 必须能跑通
    fs.rmSync(path.join(target, "beta"), { recursive: true, force: true });
    const retry = runFakeCli(cli, ["update", "--all", "--dir", target]);
    assert.equal(retry.status, 0, "照 stderr 的建议重试必须跑得通（而不是必然 exit 2）：" + retry.stderr);
    assert.equal(readState(target).version, "2.0.0", "装齐后状态才写本包版本");
  } finally {
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("R3 部分失败后的文案必须与真实行为一致：三种 check-update 结果都要说，不许无条件声称 exit 10", async () => {
  const pkgRoot = tmpdir("d3-pkg");
  const target = tmpdir("d3-target");
  const reg = await startRegistry({ version: "2.0.0" }, "fake-kits");
  try {
    const cliV1 = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha v1\n", beta: "# beta v1\n" });
    assert.equal(runFakeCli(cliV1, ["install", "alpha", "beta", "--dir", target]).status, 0);
    breakSkillMd(target, "beta");

    const cliV2 = fakePkgCli(pkgRoot, "2.0.0", { alpha: "# alpha v2\n", beta: "# beta v2\n" });
    const r = runFakeCli(cliV2, ["update", "--dir", target]);
    assert.equal(r.status, 1, r.stderr);

    // 文案必须同时说清三种真实结果（older/exit 10、equal/exit 0、损坏/exit 2）
    assert.match(r.stderr, /relation=older/, "文案必须说清「registry 有新版 ⇒ relation=older + exit 10」");
    assert.match(r.stderr, /relation=equal/, "文案必须说清「registry 最新版 == 状态版本 ⇒ relation=equal + exit 0」");
    assert.match(r.stderr, /exit 2/, "文案必须说清「状态文件损坏 ⇒ exit 2」");
    assert.doesNotMatch(
      r.stderr,
      /check-update 会继续报有可装的新版本(?!.*relation=equal)/,
      "不许再无条件声称「check-update 会继续报有可装的新版本」（D3）"
    );

    // 真实行为 ①：registry 有新版 ⇒ relation=older + exit 10
    const cuOlder = await runFakeCliAsync(cliV2, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(cuOlder.status, 10, "registry 有新版 ⇒ exit 10：" + cuOlder.stderr);
    assert.equal(kv(cuOlder.stdout).relation, "older");

    // 真实行为 ②：registry 最新版 == 状态版本（1.0.0）⇒ relation=equal + exit 0
    const regSame = await startRegistry({ version: "1.0.0" }, "fake-kits");
    try {
      const cuEqual = await runFakeCliAsync(cliV2, ["check-update", "--dir", target, "--registry", regSame.base]);
      assert.equal(cuEqual.status, 0, "registry 最新版 == 状态版本 ⇒ exit 0（不是 exit 10）：" + cuEqual.stderr);
      assert.equal(kv(cuEqual.stdout).relation, "equal");
    } finally {
      await closeRegistry(regSame.server);
    }

    // 真实行为 ③：状态文件损坏 ⇒ exit 2（检查失败，不等于「无需更新」）
    fs.writeFileSync(path.join(target, STATE_FILE), "{broken json");
    const cuBroken = await runFakeCliAsync(cliV2, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(cuBroken.status, 2, "状态文件损坏 ⇒ exit 2：" + cuBroken.stderr);
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("R4 install 跳过（已存在、未 --force）⇒ 不许推进状态版本，且 skipped= 与 failed= 分开记", async () => {
  const pkgRoot = tmpdir("d4-pkg");
  const target = tmpdir("d4-target");
  const reg = await startRegistry({ version: "2.0.0" }, "fake-kits");
  try {
    // ① 先装 v1 的 alpha
    const cliV1 = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha v1\n" });
    const r0 = runFakeCli(cliV1, ["install", "alpha", "--dir", target]);
    assert.equal(r0.status, 0, r0.stderr);
    assert.equal(readState(target).version, "1.0.0");

    // ② 用 v2 装 alpha + beta：alpha 已存在 ⇒ 跳过（不是「装不上」）
    const cliV2 = fakePkgCli(pkgRoot, "2.0.0", { alpha: "# alpha v2\n", beta: "# beta v2\n" });
    const r1 = runFakeCli(cliV2, ["install", "alpha", "beta", "--dir", target]);
    assert.equal(r1.status, 1, "跳过按仓内既有约定仍返回 1：" + r1.stderr);
    assert.match(r1.stdout, /skipped=alpha reason=already-exists/, "跳过的措辞必须与 failed= 分开");
    assert.doesNotMatch(r1.stdout, /failed=alpha/, "跳过的技能不许被记成 failed=");
    assert.match(r1.stderr, /跳过/, "人话提示仍要保留（仓内既有约定）");

    // ③ 关键断言：alpha 还是旧内容 ⇒ 状态不许说 2.0.0；技能集合不许缩水
    const s = readState(target);
    assert.equal(s.version, "1.0.0", "alpha 没刷到本版本 ⇒ 状态版本不许推进（D4）");
    assert.deepEqual(s.skills, ["alpha", "beta"], "技能集合不许缩水");

    // ④ 状态停在旧版本 ⇒ check-update 仍报「有可装的新版本」（每日闭环会重试 alpha）
    const cu = await runFakeCliAsync(cliV2, ["check-update", "--dir", target, "--registry", reg.base]);
    assert.equal(cu.status, 10, "状态停在旧版本 ⇒ exit 10：" + cu.stderr);
    assert.equal(kv(cu.stdout).relation, "older");
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
    cleanup(pkgRoot);
  }
});

test("R5 registry 超时是整条命令的总预算（不是每跳重置）⇒ 慢重定向链总耗时受预算约束，且仍 exit 2", async () => {
  const target = tmpdir("d5-target");
  // 每跳先睡 4s 再回 302 ⇒ 每跳重置的话总耗时会到 30s 量级（6 跳 × 5s）
  const reg = await startSlowRedirectRegistry(4000);
  try {
    const t0 = Date.now();
    const r = await runCli(["check-update", "--dir", target, "--registry", reg.base]);
    const elapsed = Date.now() - t0;
    assert.equal(r.status, 2, "超时必须是 exit 2（退出码集合不许变）：" + r.stderr);
    assert.ok(elapsed >= 9000, "应当确实等到预算耗尽（实测 " + elapsed + "ms）");
    assert.ok(
      elapsed < 16000,
      "总耗时应受**总预算**约束（实测 " + elapsed + "ms）——每跳重置会到 30s 量级（D5）"
    );
  } finally {
    await closeRegistry(reg.server);
    cleanup(target);
  }
});

// ══ S. 退出码契约「文档 ↔ 代码」机器对账（issue #190 / D4） ══════════════
//
// 契约数字在 `.agents/skills/kit-release/SKILL.md`：
//   check-update 三态 = 「退出码契约」表首列（`0` / `10` / `2`）；
//   update 三态 = `### update` 小节「- 退出码：」行上的 `0` / `1` / `2`。
// 哨兵**解析文档里的数字**，与 CLI **实跑**退出码两边对账——
// 「文档里出现某个字符串就算过」是恒绿断言，挡不住把 `10` 改成 `5`。

const KIT_RELEASE_SKILL = path.join(ROOT, ".agents", "skills", "kit-release", "SKILL.md");

/** 从 SKILL.md 解析 check-update / update 两组退出码（只认文档里写死的数字）。 */
function parseExitCodeContract(md) {
  const lines = md.split(/\r?\n/);
  // check-update：从含「退出码契约」的标题起，第一张 markdown 表的数据行首列（`\`N\``）
  const contractIdx = lines.findIndex((l) => l.includes("退出码契约"));
  assert.ok(contractIdx >= 0, "SKILL.md 必须含「退出码契约」表");
  let i = contractIdx + 1;
  while (i < lines.length && !lines[i].startsWith("|")) i++;
  const checkUpdate = [];
  for (; i < lines.length && lines[i].startsWith("|"); i++) {
    const first = (lines[i].split("|")[1] || "").trim();
    const m = first.match(/^`(\d+)`$/);
    if (m) checkUpdate.push(Number(m[1]));
  }
  // update：`### update` 小节里「- 退出码：」行上的 `` `N` ``
  const updateIdx = lines.findIndex((l) => /^###\s+`?update`?/.test(l));
  assert.ok(updateIdx >= 0, "SKILL.md 必须含 ### update 小节");
  const exitLine = lines.slice(updateIdx).find((l) => /^-\s*退出码[:：]/.test(l));
  assert.ok(exitLine, "update 小节必须含「- 退出码：」行");
  const update = [...exitLine.matchAll(/`(\d+)`/g)].map((m) => Number(m[1]));
  return { checkUpdate, update, exitLine };
}

function sortedUnique(nums) {
  return [...new Set(nums)].sort((a, b) => a - b);
}

test("S1 退出码契约文档哨兵：SKILL.md 的 check-update(0/10/2) 与 update(0/1/2) 数字与 CLI 实跑退出码一致", async () => {
  const cuTarget = tmpdir("sentinel-cu");
  const pkgRoot = tmpdir("sentinel-up-pkg");
  const upTarget = tmpdir("sentinel-up-target");
  const reg = await startRegistry({ version: "1.2.3" });
  try {
    const md = fs.readFileSync(KIT_RELEASE_SKILL, "utf8");
    const doc = parseExitCodeContract(md);

    // ── check-update 实跑三态（本地假 registry，绝不打真实 registry）──
    const writeState = (version) =>
      fs.writeFileSync(
        path.join(cuTarget, STATE_FILE),
        JSON.stringify({ package: PKG.name, version, installedAt: "2026-01-01T00:00:00.000Z", skills: ["a"] })
      );
    writeState("1.2.3"); // 同版 ⇒ 无需更新
    const cu0 = await runCli(["check-update", "--dir", cuTarget, "--registry", reg.base]);
    assert.equal(cu0.status, 0, "check-update relation=equal 应 exit 0：" + cu0.stderr);

    writeState("1.0.0"); // 本机更旧 ⇒ 有可装的新版本
    const cu10 = await runCli(["check-update", "--dir", cuTarget, "--registry", reg.base]);
    assert.equal(cu10.status, 10, "check-update relation=older 应 exit 10：" + cu10.stderr);

    fs.writeFileSync(path.join(cuTarget, STATE_FILE), "{broken json"); // 状态损坏 ⇒ 检查失败
    const cu2 = await runCli(["check-update", "--dir", cuTarget, "--registry", reg.base]);
    assert.equal(cu2.status, 2, "check-update 状态文件损坏应 exit 2：" + cu2.stderr);

    const observedCu = sortedUnique([cu0.status, cu10.status, cu2.status]);
    assert.deepEqual(
      sortedUnique(doc.checkUpdate),
      observedCu,
      "文档 check-update 退出码（" + JSON.stringify(doc.checkUpdate) + "）必须与实跑（" + JSON.stringify(observedCu) + "）一致"
    );

    // ── update 实跑三态 ──
    const cli = fakePkgCli(pkgRoot, "1.0.0", { alpha: "# alpha\n", beta: "# beta\n" });
    const writeUpState = (skills) =>
      fs.writeFileSync(
        path.join(upTarget, STATE_FILE),
        JSON.stringify({ package: "fake-kits", version: "1.0.0", installedAt: "2026-01-01T00:00:00.000Z", skills })
      );

    writeUpState(["alpha"]); // 全部成功
    const up0 = runFakeCli(cli, ["update", "--dir", upTarget]);
    assert.equal(up0.status, 0, "update 全部成功应 exit 0：" + up0.stderr);

    fs.mkdirSync(path.join(upTarget, "beta"), { recursive: true });
    breakSkillMd(upTarget, "beta"); // beta 复制必失败 ⇒ 部分成功
    writeUpState(["alpha", "beta"]);
    const up1 = runFakeCli(cli, ["update", "--dir", upTarget]);
    assert.equal(up1.status, 1, "update 有技能失败应 exit 1：" + up1.stderr);

    fs.writeFileSync(path.join(upTarget, STATE_FILE), "{broken json"); // 状态损坏且未给 --all ⇒ 致命错误
    const up2 = runFakeCli(cli, ["update", "--dir", upTarget]);
    assert.equal(up2.status, 2, "update 状态损坏且未给 --all 应 exit 2：" + up2.stderr);

    const observedUp = sortedUnique([up0.status, up1.status, up2.status]);
    assert.deepEqual(
      sortedUnique(doc.update),
      observedUp,
      "文档 update 退出码（" + JSON.stringify(doc.update) + "）必须与实跑（" + JSON.stringify(observedUp) + "）一致"
    );

    // ── update exit 2 的情形枚举：usage 文本 与 文档表 逐字对齐 ──
    const help = await runCli(["--help"]);
    assert.equal(help.status, 0, "--help 应 exit 0：" + help.stderr);
    const helpLines = help.stdout.split(/\r?\n/);
    const upHead = helpLines.findIndex((l) => l.includes("退出码（update）"));
    assert.ok(upHead >= 0, "usage 必须含「退出码（update）」段");
    const usage2Line = helpLines.slice(upHead).find((l) => /^\s*2\s+致命错误（/.test(l));
    assert.ok(usage2Line, "usage 文本必须列 update exit 2 的致命错误情形");
    const usageEnum = usage2Line.match(/致命错误（(.+)）\s*$/)[1].trim();
    const docEnum = doc.exitLine.match(/`2`\s*致命错误（(.+)）。\s*$/)[1].trim();
    assert.equal(usageEnum, docEnum, "update exit 2 情形枚举：usage 文本与文档表必须逐字一致");
    assert.match(docEnum, /读不到本包 package\.json/, "必须列出「读不到本包 package.json」");
    assert.match(docEnum, /状态写入失败/, "必须列出「状态写入失败」");
  } finally {
    await closeRegistry(reg.server);
    cleanup(cuTarget);
    cleanup(pkgRoot);
    cleanup(upTarget);
  }
});

test("S2 update exit 2 补列的两种情形可实跑复现：读不到本包 package.json / 状态写入失败 都 exit 2", () => {
  // ① 读不到本包 package.json
  const pkgRoot1 = tmpdir("e2-pkgjson");
  const t1 = tmpdir("e2-pkgjson-target");
  try {
    const cli = fakePkgCli(pkgRoot1, "1.0.0", { alpha: "# alpha\n" });
    fs.rmSync(path.join(pkgRoot1, "package.json"));
    const r = runFakeCli(cli, ["update", "--all", "--dir", t1]);
    assert.equal(r.status, 2, "读不到本包 package.json 必须 exit 2：" + r.stderr);
    assert.match(r.stderr, /读不到本包 package\.json/, "失败原因必须点名「读不到本包 package.json」");
  } finally {
    cleanup(pkgRoot1);
    cleanup(t1);
  }

  // ② 状态写入失败：.kits-state.json 是目录 ⇒ 原子写 rename 失败 ⇒ exit 2
  const pkgRoot2 = tmpdir("e2-write");
  const t2 = tmpdir("e2-write-target");
  try {
    const cli = fakePkgCli(pkgRoot2, "1.0.0", { alpha: "# alpha\n" });
    fs.mkdirSync(path.join(t2, STATE_FILE), { recursive: true });
    const r = runFakeCli(cli, ["update", "--all", "--dir", t2]);
    assert.equal(r.status, 2, "状态写入失败必须 exit 2：" + r.stderr);
    assert.match(r.stderr, /装机状态写入失败/, "失败原因必须点名「装机状态写入失败」");
  } finally {
    cleanup(pkgRoot2);
    cleanup(t2);
  }
});

// ══ S3. exit 2 情形清单「代码 ↔ usage ↔ 文档」机器对账（issue #190 / D4 补漏）══
//
// 2026-12-30 增量审核查出：上一次的「退出码契约对账」只对了**数字集合**——
// usage 文本里的情形枚举与代码里的 return 2 分支各写各的，新增一条分支不改文档也全绿。
// 本例把三件事钉在一起：
//   ① 代码：每个致命出口走 fail2("<命令>.<id>")，id 集合 == cli.js 的 EXIT2_REASONS 登记；
//      命令函数里不许再出现裸 return 2（漏标就判红）。
//   ② usage：--help 渲染出的情形串 == EXIT2_REASONS 拼出来的串。
//   ③ 文档：kit-release SKILL.md 的情形串与 usage 逐字一致
//      （口径：契约由 usage 与 kit-release 两处承载，install 的清单只在 usage——kit-release 未单列 install 段）。
test("S3 exit 2 情形清单：代码分支 ↔ usage 渲染 ↔ kit-release 文档三方一致", () => {
  const cliSrc = fs.readFileSync(CLI, "utf8");
  const { EXIT2_REASONS } = require(CLI);
  assert.ok(EXIT2_REASONS, "cli.js 必须导出 EXIT2_REASONS（退出码情形的唯一真源）");

  const FN = { "check-update": "cmdCheckUpdate", update: "cmdUpdate", install: "cmdInstall" };
  const cmdBody = (name) => {
    const start = cliSrc.indexOf("function " + name + "(");
    assert.ok(start >= 0, "cli.js 必须有 " + name);
    const rest = cliSrc.slice(start + 1);
    const next = rest.search(/\n(?:async )?function /);
    return next < 0 ? rest : rest.slice(0, next);
  };

  for (const [cmd, rows] of Object.entries(EXIT2_REASONS)) {
    const body = cmdBody(FN[cmd]);
    const bare = (body.match(/^\s*return 2;\s*$/gm) || []).length;
    assert.equal(bare, 0, FN[cmd] + " 里还有裸 return 2 —— 每个致命出口必须走 fail2(id)，否则 usage/文档与代码分家");
    const used = [...body.matchAll(/fail2\("([^"]+)"\)/g)].map((x) => x[1]);
    const registered = rows.map(([id]) => cmd + "." + id);
    assert.deepEqual(
      [...used].sort(),
      [...registered].sort(),
      FN[cmd] + " 的 exit 2 分支与 EXIT2_REASONS 登记不一致（用了没登记 / 登记了没用）"
    );
  }

  const joined = (cmd) => EXIT2_REASONS[cmd].map(([, reason]) => reason).join(" / ");
  const help = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, "--help 应 exit 0：" + help.stderr);
  for (const cmd of Object.keys(EXIT2_REASONS)) {
    assert.ok(help.stdout.includes(joined(cmd)), "usage 的「退出码（" + cmd + "）」必须逐字包含：" + joined(cmd));
  }

  const md = fs.readFileSync(KIT_RELEASE_SKILL, "utf8");
  for (const cmd of ["check-update", "update"]) {
    assert.ok(md.includes(joined(cmd)), "kit-release SKILL.md 的「" + cmd + "」exit 2 情形必须与 usage 逐字一致：" + joined(cmd));
  }
});
