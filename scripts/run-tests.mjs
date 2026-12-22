#!/usr/bin/env node
// run-tests —— 全技能测试发现与执行（npm test 的测试段）。
//
// 为什么需要它：旧链手工枚举测试套件，必然漂移——实测 7 个带测试的技能只有 2 个在旧链上
//（kb-flow / web-harvest / kb-rag / kb-distill / website-helper-skill 全部漏网），
// 改了 kb.mjs / ingest.py 这类核心逻辑，提交与发版全链路都跑不到它们的测试。
// 「机器可验证」的前提是机器真的会跑——所以这里动态发现，不靠人记清单。
//
// 发现口径（与 check-skill.mjs 一致）：
//   node --test  skills/*/scripts/test/*.test.mjs（含引擎测试 scripts/gates/test/*.test.mjs）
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
//
// 饱和自动复跑（2026-12-11 蒸馏 C3②，对抗有条件通过，事件清单已核实 ≥3 起跨日独立：
//   2026-12-01 18:07 整批卡→隔离 4 文件均过→重跑 27.6s 过；2026-12-08 15:00 exit 2 判定饱和
//   →复跑全绿；2026-12-11 第 15 轮 ×2（当日 9 次全量含 2 次饱和复跑，见证据包 #13/#21））：
//   判定=环境饱和时同批次自动复跑一次（上限一次，真挂死不复跑），两次结果均如实报告；
//   复跑通过按通过收（exit 0，报告注明首轮超时=饱和瞬态），复跑仍超时 exit 2、复跑用例失败
//   exit 1——三态契约不变。

import { spawnSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = process.cwd();

// 单用例看门狗。--test-timeout 需要 Node ≥ 20.11（更早的 node --test 本身就没这个选项，
// 传了会直接报 bad option）——版本不够就不传，退回只靠批次超时。
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const supportsTestTimeout = nodeMajor > 20 || (nodeMajor === 20 && nodeMinor >= 11);
const PER_TEST_TIMEOUT_MS = 120_000;
// 批次看门狗：整批卡死时的兜底（实测正常整批 ~25s）。
// PER+90s（issue #170 修复）：单用例上限本身就是 PER（--test-timeout），批超时若 ≤ PER，
// 一个跑得慢但合法的用例会把整批一起杀掉——启动/调度开销毫无余量（不变量警告实锤）。
// 180s = 正常整批的 7 倍；再长就变成「门禁死卡十分钟、最后只报一句失败」的形态
//（ai-short-studio-monster-2 的同款教训：反馈卡住十分钟纯属浪费生命）。
const BATCH_TIMEOUT_MS = PER_TEST_TIMEOUT_MS + 90_000;

const nodeArgs = supportsTestTimeout ? ["--test", `--test-timeout=${PER_TEST_TIMEOUT_MS}`,] : ["--test"];

// 隔离单跑要「干净单跑」：剥离 NODE_TEST_CONTEXT —— 本进程自己就在 node --test 宿主里时
//（回归测试套 runBatch），该变量会让嵌套的 node --test 子进程提前退出（实测 2s 计时器
// 111ms 即退 exit 0），把「真挂死」误判成「隔离能过 = 饱和」，进而误触发复跑。
const cleanEnv = (() => { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; return e; })();

/**
 * 跑一个批次。返回 { outcome, retried, hung }：
 *   outcome: "ok" | "fail" | "timeout"（ok 含「饱和复跑后通过」）
 *   retried: 首轮超时判定=环境饱和后是否自动复跑过（C3②，上限一次）
 *   hung:    隔离判定=真挂死（此时不复跑——真挂死复跑也会复现，纯属再浪费一轮）
 * 超时不是「失败」：它先判是不是环境假失败（隔离复跑），饱和再自动复跑一次。
 */
export function runBatch(label, cmd, args, isolate, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? BATCH_TIMEOUT_MS;
  const isolateTimeoutMs = opts.isolateTimeoutMs ?? PER_TEST_TIMEOUT_MS + 30_000;
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", maxBuffer: 1 << 26, timeout: timeoutMs });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status === 0) {
    console.log(`[run-tests] ${label} 通过（${secs}s）`);
    return { outcome: "ok", retried: false, hung: false };
  }
  // 启动失败（ENOENT 等真 spawn 失败）≠ 超时：spawnSync 超时被杀时 r.error 也是 ETIMEDOUT（实测），
  // 只按 r.error 存在判断会把所有超时吞成「启动失败」（审核发现回归时活体抓到）——排除 ETIMEDOUT。
  if (r.status === null && r.error && r.error.code !== "ETIMEDOUT") {
    console.error(`[run-tests] ${label} 启动失败（${r.error.code || r.error.message}）——环境错误，按退出码 2 档处理`);
    return { outcome: "timeout", retried: false, hung: false };
  }
  if (r.status === null) {
    console.error(`[run-tests] ${label} 超时（上限 ${timeoutMs / 1000}s，实跑 ${secs}s）`);
    // 逐文件隔离复跑：某个文件单独也卡 → 真挂死；都能过 → 环境饱和（不是用例失败，别改代码）。
    // 找到第一个卡住的就停 —— 隔离本身不能变成新的长等（参考项目同款教训）。
    const hung = [];
    for (const f of isolate) {
      const one = f.endsWith(".mjs")
        ? spawnSync(process.execPath, ["--test", ...(supportsTestTimeout ? [`--test-timeout=${PER_TEST_TIMEOUT_MS}`] : []), f], { cwd: ROOT, env: cleanEnv, stdio: "pipe", maxBuffer: 1 << 26, timeout: isolateTimeoutMs })
        : spawnSync("python", ["-m", "pytest", f, "-q"], { cwd: ROOT, env: cleanEnv, stdio: "pipe", maxBuffer: 1 << 26, timeout: isolateTimeoutMs });
      // hung 两形态（审核发现 2）：① spawn 超时被杀（status null）；② node --test 自己把挂死用例
      // 判 fail（exit 1 且输出含 'test timed out'）——只认 null 会把「node 点名卡住」误判成
      // 「隔离能过 = 饱和」，真挂死也被拿去复跑，违反下方「真挂死不复跑」契约。
      const oneOut = String(one.stdout || "") + String(one.stderr || "");
      if (one.status === null || (one.status === 1 && oneOut.includes("test timed out"))) {
        hung.push(f);
        break;
      }
    }
    if (hung.length) {
      console.error(`[run-tests] 判定=真挂死，卡在：${hung.join(", ")}——真挂死不复跑（复跑也会复现）`);
      return { outcome: "timeout", retried: false, hung: true };
    }
    console.error("[run-tests] 判定=环境饱和（隔离单跑都能过，整批一起跑却卡住）——" +
      "常见成因：并发大文件传输/磁盘忙，让 node --test 停在 I/O 空等（CPU 不涨）。先别改代码。");
    // C3②：饱和自动复跑一次（上限一次）。两次结果都如实报告；退出码三态契约不变。
    console.warn(`[run-tests] ${label} 饱和自动复跑（上限一次；注意：首轮被杀的进程树可能残留孤儿 worker` +
      `——win-shell-craft 实测过孤儿与新代互等，复跑结果异常先清孤儿再复判）…`);
    const t1 = Date.now();
    const r2 = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", maxBuffer: 1 << 26, timeout: timeoutMs });
    const secs2 = ((Date.now() - t1) / 1000).toFixed(1);
    if (r2.status === 0) {
      console.log(`[run-tests] ${label} 复跑通过（首轮超时 ${secs}s = 环境饱和瞬态，复跑 ${secs2}s 全绿）——按通过收（exit 0）`);
      return { outcome: "ok", retried: true, hung: false };
    }
    if (r2.status === null) {
      console.error(`[run-tests] ${label} 复跑仍超时（${secs2}s）——两次均超时，如实报告，退出码 2`);
      return { outcome: "timeout", retried: true, hung: false };
    }
    console.error(`[run-tests] ${label} 复跑失败（${secs2}s，退出码 ${r2.status}）——复跑仍失败按用例失败处理（exit 1）`);
    return { outcome: "fail", retried: true, hung: false };
  }
  console.error(`[run-tests] ${label} 失败（${secs}s）`);
  return { outcome: "fail", retried: false, hung: false };
}

async function main() {
  // 常量不变量（审核值得考虑 3）：批次超时必须 ≥ 单用例超时 + 启动余量，否则批次级
  // 「node --test 自身点名超时（exit 1）」形态可达且当前未处理（隔离级已两形态判定，批次级只有 null）。
  if (BATCH_TIMEOUT_MS < PER_TEST_TIMEOUT_MS + 60_000) {
    console.warn(`[run-tests] 不变量警告：BATCH_TIMEOUT_MS(${BATCH_TIMEOUT_MS}) 应 ≥ PER_TEST_TIMEOUT_MS(${PER_TEST_TIMEOUT_MS})+启动余量 —— 调大批次超时前先给批次级补「exit 1 + test timed out」判定`);
  }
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

  let failed = 0;
  let timedOut = 0;
  if (nodeTests.length) {
    const covered = new Set(nodeTests.map((p) => p.replace(/^skills[\\/]/, "").split(/[\\/]/)[0]));
    console.log(`[run-tests] node --test：${nodeTests.length} 个文件（${covered.size} 技能：${[...covered].join(", ")}）`);
    const res = runBatch("node 批次", process.execPath, [...nodeArgs, ...nodeTests], nodeTests);
    if (res.outcome === "timeout") timedOut++;
    else if (res.outcome === "fail") failed++;
  }
  if (pyTests.length) {
    const covered = new Set(pyTests.map((p) => p.replace(/^skills[\\/]/, "").split(/[\\/]/)[0]));
    console.log(`[run-tests] pytest：${pyTests.length} 个文件（${covered.size} 技能：${[...covered].join(", ")}）`);
    const res = runBatch("pytest 批次", "python", ["-m", "pytest", ...pyTests, "-q"], pyTests);
    if (res.outcome === "timeout") timedOut++;
    else if (res.outcome === "fail") failed++;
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
}

// 主入口判定：只在「被直接执行」时跑整链；测试 import 本模块拿 runBatch，绝不误触发。
// 用 argv[1] 归一路径后缀判定（不比 import.meta.url——大小写/符号链接免疫，同 harness-check.mjs）。
const invoked = process.argv[1]
  ? resolve(process.argv[1]).replace(/\\/g, "/").toLowerCase()
  : "";
if (invoked.endsWith("/scripts/run-tests.mjs")) {
  await main();
}
