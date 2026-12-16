// run-tests 饱和自动复跑回归（蒸馏 C3②，2026-12-11）——
// 契约：判定=环境饱和时同批次自动复跑一次（上限一次），真挂死不复跑；
// 复跑通过→"ok"、复跑仍超时→"timeout"、复跑用例失败→"fail"；三态退出码语义不变。
// mock 全走真实 spawnSync（timeout 注入小值），不用假计时器——
// 「夹具与真实形态差一个转义层级」的教训（gate-authoring §三窗口型）在这里同样成立。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runBatch } from "../../../scripts/run-tests.mjs";

const tmp = mkdtempSync(join(tmpdir(), "run-tests-retry-"));
const slowOnce = join(tmp, "slowOnce.mjs"); // 首跑写旗标后卡 2s（被超时杀），复跑见旗标立即过
writeFileSync(slowOnce, `import { existsSync, writeFileSync } from "node:fs";\n` +
  `const flag = process.argv[2];\n` +
  `if (!existsSync(flag)) { writeFileSync(flag, "1"); setTimeout(() => {}, 2000); }\n`);
const hangEvery = join(tmp, "hangEvery.mjs"); // 每跑必卡 2s
writeFileSync(hangEvery, `setTimeout(() => {}, 2000);\n`);
const probePass = join(tmp, "probePass.mjs"); // 隔离单跑立即过（=饱和判定）
writeFileSync(probePass, `\n`);
const flag = join(tmp, "slow.flag");
// 负载自适应（2026-12-16 实测：整批高负载下 spawn 实测 1.4-1.7s，固定 300ms 快超时必假红）：
// 快超时按实测 spawn 延迟放大，上限 1800 < 夹具 hang 的 2000ms，判定语义不变。
import { spawnSync } from "node:child_process";
const __d0 = Date.now(); spawnSync(process.execPath, [probePass]);
const __spawnMs = Date.now() - __d0;
const quickTimeoutMs = Math.min(1800, Math.max(300, 6 * __spawnMs));
const quick = { timeoutMs: quickTimeoutMs, isolateTimeoutMs: 5000 };

test("首轮超时→隔离单跑过（饱和）→自动复跑通过 → ok（retried=true）", () => {
  const res = runBatch("mock 批次", process.execPath, [slowOnce, flag], [probePass], quick);
  assert.equal(res.outcome, "ok");
  assert.equal(res.retried, true);
  assert.equal(res.hung, false);
});

test("真挂死（隔离单跑也卡）→ timeout 且不复跑（retried=false, hung=true）", () => {
  const res = runBatch("mock 批次", process.execPath, [hangEvery], [hangEvery], { timeoutMs: quickTimeoutMs, isolateTimeoutMs: 600 });
  assert.equal(res.outcome, "timeout");
  assert.equal(res.retried, false);
  assert.equal(res.hung, true);
});

test("node --test 自身点名超时（exit 1 + 'test timed out' 输出）也算 hung → 不复跑", () => {
  // 审核发现 2 的回归：--test-timeout 把异步挂死转成 exit 1 而非 status null ——
  // mock 直接打印 node 的真实输出形态后 exit 1（不真等 120s）。
  const timeoutFail = join(tmp, "timeoutFail.mjs");
  writeFileSync(timeoutFail, `console.log("not ok 1 - test timed out after 120000ms"); process.exit(1);\n`);
  const res = runBatch("mock 批次", process.execPath, [hangEvery], [timeoutFail], { timeoutMs: quickTimeoutMs, isolateTimeoutMs: 5000 });
  assert.equal(res.outcome, "timeout");
  assert.equal(res.retried, false);
  assert.equal(res.hung, true);
});

test("首轮超时（饱和）→复跑仍超时 → timeout（retried=true，如实报告两次）", () => {
  const res = runBatch("mock 批次", process.execPath, [hangEvery], [probePass], quick);
  assert.equal(res.outcome, "timeout");
  assert.equal(res.retried, true);
  assert.equal(res.hung, false);
});

test("首轮即通过 → ok（不触发复跑）", () => {
  const res = runBatch("mock 批次", process.execPath, [probePass], [probePass], quick);
  assert.equal(res.outcome, "ok");
  assert.equal(res.retried, false);
});

test("复跑时用例失败 → fail（复跑仍失败按用例失败，退出码 1 语义）", () => {
  // 批次脚本首跑写 fail 旗标后卡（被杀），复跑见旗标 exit 1
  const failOnce = join(tmp, "failOnce.mjs");
  const fflag = join(tmp, "fail.flag");
  writeFileSync(failOnce, `import { existsSync, writeFileSync } from "node:fs";\n` +
    `if (!existsSync(${JSON.stringify(fflag)})) { writeFileSync(${JSON.stringify(fflag)}, "1"); setTimeout(() => {}, 2000); } else { process.exit(1); }\n`);
  const res = runBatch("mock 批次", process.execPath, [failOnce], [probePass], quick);
  assert.equal(res.outcome, "fail");
  assert.equal(res.retried, true);
});

test("启动失败（cmd 不存在 ENOENT）→ timeout 档（环境错误）且不复跑", () => {
  const res = runBatch("mock 批次", "nonexistent-cmd-xyz", [], [probePass], quick);
  assert.equal(res.outcome, "timeout");
  assert.equal(res.retried, false);
});

test("收尾清理临时目录", () => {
  rmSync(tmp, { recursive: true, force: true });
  assert.ok(true);
});
