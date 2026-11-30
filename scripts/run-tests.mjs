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
// 契约：任一批次失败 exit 1；两个发现器都空 exit 2（防静默空跑）；stdout 人类可读。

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
if (!nodeTests.length && !pyTests.length) {
  console.error("run-tests：一个测试文件都没发现（发现口径坏了？）");
  process.exit(2);
}

let failed = 0;
// 硬超时：单个测试批次挂死不该把整条门禁链拖死（spawnSync timeout 到点杀子进程，status=null）
const BATCH_TIMEOUT = 15 * 60_000;
if (nodeTests.length) {
  const covered = new Set(nodeTests.map((p) => p.replace(/^skills[\\/]/, "").split(/[\\/]/)[0]));
  console.log(`[run-tests] node --test：${nodeTests.length} 个文件（${covered.size} 技能：${[...covered].join(", ")}）`);
  const r = spawnSync(process.execPath, ["--test", ...nodeTests], { cwd: ROOT, stdio: "inherit", maxBuffer: 1 << 26, timeout: BATCH_TIMEOUT });
  if (r.status !== 0) failed++;
}
if (pyTests.length) {
  const covered = new Set(pyTests.map((p) => p.replace(/^skills[\\/]/, "").split(/[\\/]/)[0]));
  console.log(`[run-tests] pytest：${pyTests.length} 个文件（${covered.size} 技能：${[...covered].join(", ")}）`);
  const r = spawnSync("python", ["-m", "pytest", ...pyTests, "-q"], { cwd: ROOT, stdio: "inherit", maxBuffer: 1 << 26, timeout: BATCH_TIMEOUT });
  if (r.status !== 0) failed++;
}

if (failed) {
  console.error(`[run-tests] 失败：${failed} 个批次未过`);
  process.exit(1);
}
console.log(`[run-tests] 全技能测试通过（node ${nodeTests.length} 文件 + pytest ${pyTests.length} 文件）`);
