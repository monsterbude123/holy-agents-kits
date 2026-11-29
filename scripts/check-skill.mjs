#!/usr/bin/env node
// check-skill —— 单技能验证入口：改一个技能时只跑与它相关的检查。
//
// 为什么需要它：仓库级 `npm test` 是一条固定长链（门禁 + 9 个无关技能的自检
// + GHK 测试 + GSS 测试 + 打包清单）。只改一个技能时跑它，多出的耗时与无关失败
// 都是噪音。实测单技能校验 0.4s vs 全仓门禁 25.4s。
//
// 用法：node scripts/check-skill.mjs <技能名> [--full]
//   例：node scripts/check-skill.mjs github-kownledge-helper
//
// 跑什么（与该技能**直接**相关）：
//   1. validate_skill.py <技能目录>  —— SKILL.md 结构 / 路径规范 / 脚本引用 / 反馈入口
//   2. node --test <技能>/scripts/test/*.test.mjs —— 该技能自己的用例
//   3. python -m pytest <技能>/tests/test_*.py —— python 技能的用例（node --test 覆盖不到）
//
// --full 追加（跨技能，改技能可能影响别处时跑；提交/发布前跑）：
//   3. check-dead-refs.sh —— 死引用是**跨技能**的：改技能会引用别的技能的文档
//   4. check-doc-hygiene.sh —— 文档底线（机器路径 / gitignore 死链），同样跨技能
//
// 不跑什么：其他技能的自检与测试、打包清单检查 —— 它们与本次改动无关，
// 留给 `npm test`（提交/发布前跑全量）。
//
// 注：死引用/文档底线两项**只能全仓跑**（判定口径由 standards.json 的 glob 驱动，
// 脚本不支持按技能过滤；显式传文件列表会切到自测分支，判定口径与全量不一致）。

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveBash } from "./run-bash.mjs";

const ROOT = process.cwd();
const BASH = resolveBash();

const skill = process.argv[2];
const full = process.argv.includes("--full");
if (!skill) {
  console.error("用法：node scripts/check-skill.mjs <技能名> [--full]");
  console.error("例：node scripts/check-skill.mjs github-kownledge-helper");
  process.exit(2);
}

const skillDir = join(ROOT, "skills", skill);
if (!existsSync(skillDir)) {
  console.error(`✗ 技能不存在：skills/${skill}`);
  process.exit(2);
}

/** 跑一条命令，返回 { ok, label } */
function step(label, cmd, args) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const status = r.status === null ? 2 : r.status;
  const out = ((r.stdout || "") + (r.stderr || "")).trim();
  if (status === 0) {
    console.log(`  ✓ ${label}`);
    return true;
  }
  console.log(`  ✗ ${label} (exit ${status})`);
  if (out) console.log(out.split("\n").map((l) => "    " + l).join("\n"));
  return false;
}

// 该技能自己的测试文件（没有就跳过，不是失败）
function testFiles() {
  const dir = join(skillDir, "scripts", "test");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".test.mjs"))
    .map((f) => join("skills", skill, "scripts", "test", f));
}

// python 技能的 pytest 用例：<skill>/tests/test_*.py
// 口径：node --test 只覆盖 .test.mjs；python 技能（website-helper-skill）的用例在 tests/ 下，
// 不接进来就等于「测试文件存在但没人跑」—— 质量检查必须进门禁。
function pytestFiles() {
  const dir = join(skillDir, "tests");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".py") && f.startsWith("test_"))
    .map((f) => join("skills", skill, "tests", f));
}

const results = [];
console.log(`=== 单技能验证：${skill} ===`);

results.push(
  step(
    "技能规范校验（validate_skill.py）",
    "python",
    ["skills/skill-creator-v2/scripts/validate_skill.py", `skills/${skill}`, "--json"]
  )
);

const tests = testFiles();
if (tests.length === 0) {
  console.log(`  ⊘ 单元测试（该技能无 scripts/test/*.test.mjs，跳过）`);
} else {
  results.push(
    step(`单元测试（${tests.length} 个文件）`, process.execPath, ["--test", ...tests])
  );
}

const pyTests = pytestFiles();
if (pyTests.length === 0) {
  console.log(`  ⊘ pytest 用例（该技能无 tests/test_*.py，跳过）`);
} else {
  results.push(
    step(`pytest 用例（${pyTests.length} 个文件）`, "python", ["-m", "pytest", ...pyTests, "-q"])
  );
}

if (full) {
  results.push(
    step(
      "死引用扫描（全仓，跨技能）",
      BASH,
      ["skills/rules-layer-governance/templates/check-dead-refs.sh"]
    )
  );

  results.push(
    step(
      "文档底线检查（全仓，跨技能）",
      BASH,
      ["skills/human-docs/scripts/check-doc-hygiene.sh", "."]
    )
  );
} else {
  console.log("  ⊘ 跨技能检查（--full 才跑：死引用 + 文档底线）");
}

const failed = results.filter((r) => !r).length;
console.log(
  failed === 0
    ? `=== ${skill} 验证通过 ===`
    : `=== ${skill} 验证失败：${failed} 项未过 ===`
);
process.exit(failed === 0 ? 0 : 1);
