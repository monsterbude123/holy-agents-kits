// reuse-check: node:test node:assert node:fs node:os node:path node:url node:child_process node:module node:http
// 装机状态（.kits-state.json）边界回归测试（issue #192 D8 / issue #191 D6 / D7）。
// 不属于任何技能：测试目标为 bin/cli.js 的状态读写与 update/check-update 的可见性。
// 测试绝不打真实 registry：check-update 使用本地假 http registry。
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const CLI = path.join(ROOT, "bin", "cli.js");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const STATE_FILE = ".kits-state.json";
// 真实包里最小的一个技能，用来测真实 install 路径
const FOREIGN_PKG = "other-kits-fork";
const REAL_SKILL = "adversarial-design-review";

const require = createRequire(import.meta.url);
const { writeStateAtomic } = require(CLI);

function tmpdir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hak-state-" + prefix + "-"));
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 清理失败不该盖掉断言 */
  }
}

function readStateFile(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), "utf8"));
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      windowsHide: true,
      env: process.env,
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

/** 本地假 registry：把 <base>/<pkg>/latest 指向给定版本；其余 404。 */
async function startRegistry(version, pkgName = PKG.name) {
  const server = http.createServer((req, res) => {
    if (req.url === `/${pkgName}/latest`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version }));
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

// ── D8：跨包覆写 / 跨包采信 ─────────────────────────────────────────────

test("D8: install 拒绝覆写 package 属于别的包的装机状态（exit 2，状态原样保留）", async () => {
  const dir = tmpdir("d8-install");
  try {
    fs.writeFileSync(
      path.join(dir, STATE_FILE),
      JSON.stringify({
        package: FOREIGN_PKG,
        version: "9.9.9",
        installedAt: "2026-01-01T00:00:00.000Z",
        skills: [REAL_SKILL],
      }),
      "utf8"
    );
    const r = await runCli(["install", REAL_SKILL, "--force", "--dir", dir]);
    assert.equal(r.status, 2, "跨包覆写必须被拒绝（exit 2）：" + r.stderr);
    assert.match(r.stderr, /别的包/, "错误信息要说清原因：" + r.stderr);
    assert.match(r.stderr, new RegExp(FOREIGN_PKG));
    const st = readStateFile(dir);
    assert.equal(st.package, FOREIGN_PKG, "别家的状态文件不许被覆盖");
    assert.equal(st.version, "9.9.9");
  } finally {
    cleanup(dir);
  }
});

test("D8: check-update 遇到 package 不匹配的状态按检查失败报（exit 2），不采信别家版本号", async () => {
  const dir = tmpdir("d8-check");
  const reg = await startRegistry("0.0.1");
  try {
    fs.writeFileSync(
      path.join(dir, STATE_FILE),
      JSON.stringify({
        package: FOREIGN_PKG,
        version: "9.9.9",
        installedAt: "2026-01-01T00:00:00.000Z",
        skills: [REAL_SKILL],
      }),
      "utf8"
    );
    const r = await runCli(["check-update", "--dir", dir, "--registry", reg.base]);
    assert.equal(r.status, 2, "package 不匹配必须按检查失败报（exit 2）：" + r.stderr);
    assert.match(r.stderr, /装机状态文件损坏/, r.stderr);
    assert.match(r.stderr, /package 不匹配/, r.stderr);
    assert.ok(!r.stdout.includes("9.9.9"), "不许把别家的版本号当本机已装版本：" + r.stdout);
    assert.ok(!r.stdout.includes("installed="), "检查失败时不该输出检测结果：" + r.stdout);
  } finally {
    await closeRegistry(reg.server);
    cleanup(dir);
  }
});

// ── D6：writeFileSync 失败不残留 tmp ─────────────────────────────────────

test("D6: writeStateAtomic 在 writeFileSync 阶段失败时安装目录根不残留 tmp（注入式替身，非真机复现）", () => {
  const dir = tmpdir("d6");
  try {
    // 替身：先落半截 tmp 再抛错，模拟磁盘满/权限导致的真实 writeFileSync 失败（本机造不出真实形态）
    const io = {
      ...fs,
      writeFileSync: (file, data, enc) => {
        fs.writeFileSync(file, String(data).slice(0, 5), enc);
        throw new Error("注入式替身：模拟 writeFileSync 失败");
      },
    };
    assert.throws(
      () => writeStateAtomic(dir, { package: PKG.name, version: "1.0.0", skills: [] }, io),
      /注入式替身/
    );
    const leftover = fs.readdirSync(dir).filter((n) => n.includes(STATE_FILE + ".tmp."));
    assert.deepEqual(leftover, [], "writeFileSync 失败后不许残留 tmp 文件");
    assert.deepEqual(fs.readdirSync(dir), [], "安装目录根应为空");
  } finally {
    cleanup(dir);
  }
});

test("D6: writeStateAtomic 默认路径仍正常原子写（无 tmp 残留）", () => {
  const dir = tmpdir("d6-ok");
  try {
    writeStateAtomic(dir, { package: PKG.name, version: "1.0.0", skills: [] });
    assert.deepEqual(fs.readdirSync(dir), [STATE_FILE], "正常路径只应有状态文件");
    assert.equal(readStateFile(dir).version, "1.0.0");
  } finally {
    cleanup(dir);
  }
});

// ── D7：损坏状态被 --all 重建时必须可见 ─────────────────────────────────

test("D7: update --all 遇到损坏状态时在 stderr 说明按 --all 重建，退出码仍为 0", async () => {
  const dir = tmpdir("d7");
  try {
    fs.writeFileSync(path.join(dir, STATE_FILE), "{ not valid json", "utf8");
    const r = await runCli(["update", "--all", "--dir", dir]);
    assert.equal(r.status, 0, "损坏状态 + --all 仍应重建成功（exit 0）：" + r.stderr);
    assert.match(r.stderr, /旧状态文件损坏/, "stderr 必须说明旧状态已废：" + r.stderr);
    assert.match(r.stderr, /--all 重建/);
    const st = readStateFile(dir);
    assert.equal(st.package, PKG.name, "重建后的状态应属于本包");
  } finally {
    cleanup(dir);
  }
});
