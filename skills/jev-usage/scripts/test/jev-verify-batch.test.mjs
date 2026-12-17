// reuse-check: node:test node:assert node:http node:child_process node:fs node:os node:path node:url
// jev-verify-batch 的自检：起一个本地假 shim，断言「请求形状」与「出参映射」都对。
// 不打真实 shim（零 GPU / 零网络依赖），可离线跑。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "jev-verify-batch.mjs");

const CLAIMS = [
  { id: "c1", claim: "声明 A", evidence: "证据 A（file:line）" },
  { id: "c2", claim: "声明 B", evidence: "证据 B（file:line）" },
];

/**
 * 起一个假 shim：回固定 answers，同时把收到的请求体留下来供断言。
 * 注意用异步 spawn —— spawnSync 会把本进程的事件循环卡住，假 shim 就没机会应答，死锁。
 */
function runAgainstFakeShim(answers) {
  let received = null;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received = { method: req.method, url: req.url, body: JSON.parse(raw) };
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ answers, usage: { input_tokens: 11, output_tokens: 7 } }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", async () => {
      const port = server.address().port;
      const tmp = mkdtempSync(join(tmpdir(), "jev-verify-batch-"));
      const file = join(tmp, "claims.json");
      writeFileSync(file, JSON.stringify(CLAIMS));
      const child = spawn(process.execPath, [SCRIPT, file], {
        env: { ...process.env, JEV_SHIM_URL: `http://127.0.0.1:${port}` },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c) => (stdout += c));
      child.stderr.on("data", (c) => (stderr += c));
      child.on("error", reject);
      child.on("close", (status) => {
        server.close();
        server.closeAllConnections();
        rmSync(tmp, { recursive: true, force: true });
        resolve({ status, stdout, stderr, received });
      });
    });
  });
}

test("请求形状与 MCP 工具层同构：state 装材料，questions 每条一个 choice 题", { timeout: 20000 }, async () => {
  const r = await runAgainstFakeShim({});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.received.method, "POST");
  assert.equal(r.received.url, "/");
  // state：逐条 claim + evidence 拼成材料
  for (const c of CLAIMS) {
    assert.ok(r.received.body.state.content.includes(c.claim), "state 里缺 claim：" + c.id);
    assert.ok(r.received.body.state.content.includes(c.evidence), "state 里缺 evidence：" + c.id);
  }
  // questions：每条 claim 一个 choice 题，三档判据齐全
  assert.deepEqual(Object.keys(r.received.body.questions), ["c1", "c2"]);
  for (const c of CLAIMS) {
    const q = r.received.body.questions[c.id];
    assert.equal(q.type, "choice");
    assert.deepEqual(Object.keys(q.criteria), ["supports", "contradicts", "says_nothing"]);
  }
});

test("出参映射：逐条带出 verdict / probabilities / confidence，缺答案退到 says_nothing", { timeout: 20000 }, async () => {
  const r = await runAgainstFakeShim({
    c1: { choice: "supports", probabilities: { supports: 0.93, contradicts: 0.05, says_nothing: 0.02 }, confidence: 0.9 },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].id, "c1");
  assert.equal(out.rows[0].verdict, "supports");
  assert.equal(out.rows[0].probabilities.supports, 0.93);
  assert.equal(out.rows[0].confidence, 0.9);
  // c2 没有答案 → 退到 says_nothing，不崩、不造假
  assert.equal(out.rows[1].id, "c2");
  assert.equal(out.rows[1].verdict, "says_nothing");
  assert.equal(out.rows[1].probabilities, null);
  assert.equal(out.rows[1].confidence, null);
  assert.deepEqual(out.usage, { input_tokens: 11, output_tokens: 7 });
});
