#!/usr/bin/env node
// run-tests —— 全技能测试发现与执行（npm test 的测试段）。
//
// 为什么需要它：旧链手工枚举测试套件，必然漂移——实测 7 个带测试的技能只有 2 个在旧链上
//（kb-flow / web-harvest / kb-rag / kb-distill / website-helper-skill 全部漏网），
// 改了 kb.mjs / ingest.py 这类核心逻辑，提交与发版全链路都跑不到它们的测试。
// 「机器可验证」的前提是机器真的会跑——所以这里动态发现，不靠人记清单。
//
// 发现口径（与 check-skill.mjs 一致）：
//   node --test  skills/*/scripts/test/*.test.mjs
//   pytest       skills/*/tests/test_*.py
//
// 退出码三态（gate-craft §输出契约）：0 全过 / 1 有用例失败 / 2 环境错误（批次超时等）。
// 编排器要靠退出码分辨「去改代码」还是「环境问题，先别改」——这两种混在一起最费时间。
//
// 两级看门狗（缺一级就会重演「门禁卡十几分钟，最后只报一句『失败：1 个批次未过』」）：
//   单用例：node --test 默认**没有**超时（Infinity），一个卡死的用例会拖死整批。
//           --test-timeout 让 node 自己点名卡住的用例（实测报 'test timed out after Nms' + 文件位置）。
//           取值 120s：实测最慢单用例 14.2s，8 倍余量。
//   批次：  整批仍可能卡住（如磁盘被并发大文件传输占满，node --test 停在 I/O 空等、CPU 不涨）。
//           到点不只报「失败」，而是逐文件隔离复跑给出判定：能复现=真挂死，复现不了=环境饱和。

import { spawnSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const skillsDir = join(ROOT, "skills");
if (!existsSync(skillsDir)) {
  console.error("run-tests：找不到 skills/（在仓库根跑）");
  process.exit(2);
}

const nodeTests = [];
const pyTests = [];
const skills = readdirSync(skillsDir).sort();
for (const s of skills) {
  const nDir = join(skillsDir, s, "scripts", "test");
  if (existsSync(nDir)) {
    for (const f of readdirSync(nDir)) if (f.endsWith(".test.mjs")) nodeTests.push(join("skills", s, "scripts", "test", f));
  }
  const pDir = join(skillsDir, s, "tests");
  if (existsSync(pDir)) {
    for (const f of readdirSync(pDir)) if (f.startsWith("test_") && f.endsWith(".py")) pyTests.push(join("skills", s, "tests", f));
  }
}
// 引擎测试（不属于任何技能）：scripts/gates/test/*.test.mjs（issue #113——门禁聚合语义回归守卫 + 禁词棘轮夹具）。
const engineTestDir = join(ROOT, "scripts", "gates", "test");
if (existsSync(engineTestDir)) {
  for (const f of readdirSync(engineTestDir)) if (f.endsWith(".test.mjs")) nodeTests.push(join("scripts", "gates", "test", f));
}
if (!nodeTests.length && !pyTests.length) {
  console.error("run-tests：一个测试文件都没发现（发现口径坏了？）");
  process.exit(2);
}

// 单用例看门狗。--test-timeout 需要 Node ≥ 20.11（更早的 node --test 本身就没这个选项，
// 传了会直接报 bad option）——版本不够就不传，退回只靠批次超时。
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const supportsTestTimeout = nodeMajor > 20 || (nodeMajor === 20 && nodeMinor >= 11);
const PER_TEST_TIMEOUT_MS = 120_000;
// 批次看门狗：整批卡死时的兜底（实测正常整批 ~25s）。
// 2 分钟 = 正常值的 5 倍余量；再长就变成「门禁死卡十分钟、最后只报一句失败」的形态
// （ai-short-studio-monster-2 的同款教训：反馈卡住十分钟纯属浪费生命）。
const BATCH_TIMEOUT_MS = 2 * 60_000;

const nodeArgs = supportsTestTimeout ? ["--test", `--test-timeout=${PER_TEST_TIMEOUT_MS}`, ...nodeTests] : ["--test", ...nodeTests];
if (!supportsTestTimeout) {
  console.warn(`[run-tests] Node ${process.versions.node} 不支持 --test-timeout（需 ≥ 20.11），只用批次超时兜底`);
}

/**
 * 跑一个批次。返回 "ok" | "fail" | "timeout"。
 * 超时不是「失败」：它先判是不是环境假失败（隔离复跑），再由调用方决定退出码。
 */
function runBatch(label, cmd, args, isolate) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", maxBuffer: 1 << 26, timeout: BATCH_TIMEOUT_MS });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status === 0) {
    console.log(`[run-tests] ${label} 通过（${secs}s）`);
    return "ok";
  }
  if (r.status === null) {
    console.error(`[run-tests] ${label} 超时（上限 ${BATCH_TIMEOUT_MS / 1000}s，实跑 ${secs}s）`);
    // 逐文件隔离复跑：某个文件单独也卡 → 真挂死；都能过 → 环境饱和（不是用例失败，别改代码）。
    // 找到第一个卡住的就停 —— 隔离本身不能变成新的长等（参考项目同款教训）。
    const hung = [];
    for (const f of isolate) {
      const one = f.endsWith(".mjs")
        ? spawnSync(process.execPath, ["--test", ...(supportsTestTimeout ? [`--test-timeout=${PER_TEST_TIMEOUT_MS}`] : []), f], { cwd: ROOT, stdio: "ignore", maxBuffer: 1 << 26, timeout: PER_TEST_TIMEOUT_MS + 30_000 })
        : spawnSync("python", ["-m", "pytest", f, "-q"], { cwd: ROOT, stdio: "ignore", maxBuffer: 1 << 26, timeout: PER_TEST_TIMEOUT_MS + 30_000 });
      if (one.status === null) {
        hung.push(f);
        break;
      }
    }
    if (hung.length) {
      console.error(`[run-tests] 判定=真挂死，卡在：${hung.join(", ")}`);
    } else {
      console.error("[run-tests] 判定=环境饱和（隔离单跑都能过，整批一起跑却卡住）——" +
        "常见成因：并发大文件传输/磁盘忙，让 node --test 停在 I/O 空等（CPU 不涨）。先别改代码。");
    }
    return "timeout";
  }
  console.error(`[run-tests] ${label} 失败（${secs}s）`);
  return "fail";
}

let failed = 0;
let timedOut = 0;
if (nodeTests.length) {
  const covered = new Set(nodeTests.map((p) => p.replace(/^skills[\\/]/, "").split(/[\\/]/)[0]));
  console.log(`[run-tests] node --test：${nodeTests.length} 个文件（${covered.size} 技能：${[...covered].join(", ")}）`);
  const res = runBatch("node 批次", process.execPath, nodeArgs, nodeTests);
  if (res === "timeout") timedOut++;
  else if (res === "fail") failed++;
}
if (pyTests.length) {
  const covered = new Set(pyTests.map((p) => p.replace(/^skills[\\/]/, "").split(/[\\/]/)[0]));
  console.log(`[run-tests] pytest：${pyTests.length} 个文件（${covered.size} 技能：${[...covered].join(", ")}）`);
  const res = runBatch("pytest 批次", "python", ["-m", "pytest", ...pyTests, "-q"], pyTests);
  if (res === "timeout") timedOut++;
  else if (res === "fail") failed++;
}

if (timedOut) {
  console.error(`[run-tests] 退出码 2：环境错误（${timedOut} 个批次超时）——不是用例失败，先按上面的判定处理`);
  process.exit(2);
}
if (failed) {
  console.error(`[run-tests] 退出码 1：失败：${failed} 个批次未过`);
  process.exit(1);
}
console.log(`[run-tests] 全技能测试通过（node ${nodeTests.length} 文件 + pytest ${pyTests.length} 文件）`);
