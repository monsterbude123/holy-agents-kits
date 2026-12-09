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
//   1. validate_skill.py <技能目录> --require-feedback —— 结构 / 路径规范 / 脚本引用 /
//      反馈入口形态（单技能模式：前缀形态 error，URL 缺失 warn——issue #39 分级）
//   2. node --test <技能>/scripts/test/*.test.mjs —— 该技能自己的用例
//   3. python -m pytest <技能>/tests/test_*.py —— python 技能的用例（node --test 覆盖不到）
//   4. 该技能自己的全量自检（挂在 npm test 链上的那三个，见 SELF_CHECKS）
//
// --full 追加（跨技能，改技能可能影响别处时跑；提交/发布前跑）：
//   4. check-dead-refs.sh —— 死引用是**跨技能**的：改技能会引用别的技能的文档
//   5. check-doc-hygiene.sh —— 文档底线（机器路径 / gitignore 死链），同样跨技能
//
// 不跑什么：其他技能的自检与测试、打包清单检查 —— 它们与本次改动无关，
// 留给 `npm test`（提交/发布前跑全量）。
//
// 注：死引用/文档底线两项**只能全仓跑**（判定口径由 standards.json 的 glob 驱动，
// 脚本不支持按技能过滤；显式传文件列表会切到自测分支，判定口径与全量不一致）。

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveBash } from "./run-bash.mjs";
import { validateGatesConfig, scanBanned, collectSkillDocs } from "./gates/banned-words.mjs";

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

// 该技能自己的全量自检：挂在 npm test 链上、但属于该技能自身的检查（audit 2026-11-30:
// 之前 check:skill 把它们误归类为「其他技能的自检」，改这三个技能时相关检查=0）
const SELF_CHECKS = {
  "vscode-backend": ["node", ["skills/vscode-backend/scripts/check-runtime-table.js"]],
  "idea-backend": ["node", ["skills/idea-backend/scripts/check-experiment.js"]],
  "baidu-netdisk-mcp": ["node", ["skills/baidu-netdisk-mcp/scripts/selftest.mjs"]],
};

// 禁词棘轮（issue #113 工程项 1）：skills/<技能>/gates.json 登记**已废止旧口径**（正则），
// 扫同技能 SKILL.md + references/ 命中即 error——改口径残留从「审核抓」变「门禁拦」。
// 登记对账（登记唯一/不逃逸/schema）归 check-skill-graph G5；本步只对单一技能做命中判定。
function bannedWordsStep() {
  const gatesPath = join(skillDir, "gates.json");
  if (!existsSync(gatesPath)) {
    console.log("  ⊘ 禁词棘轮（该技能无 gates.json，跳过）");
    return true;
  }
  let config;
  try {
    config = JSON.parse(readFileSync(gatesPath, "utf8"));
  } catch (e) {
    console.log(`  ✗ 禁词棘轮（gates.json 解析失败：${String(e.message).slice(0, 120)}）`);
    return false;
  }
  const probs = validateGatesConfig(config);
  if (probs.length) {
    console.log("  ✗ 禁词棘轮（gates.json schema 违规）");
    for (const p of probs) console.log(`    - ${p}`);
    return false;
  }
  const docs = collectSkillDocs(join(ROOT, "skills"), skill);
  const hits = scanBanned(docs, config.banned);
  if (hits.length === 0) {
    console.log(`  ✓ 禁词棘轮（${config.banned.length} 条已废止口径，无残留）`);
    return true;
  }
  console.log(`  ✗ 禁词棘轮：命中 ${hits.length} 处已废止口径（改写必须清干净，见 loop-playbook §7）`);
  for (const h of hits.slice(0, 20)) console.log(`    - ${h.file}:${h.line} /${h.pattern}/（${h.reason}）`);
  if (hits.length > 20) console.log(`    - …另 ${hits.length - 20} 处`);
  return false;
}

const results = [];
console.log(`=== 单技能验证：${skill} ===`);

results.push(
  step(
    "技能规范校验（validate_skill.py，含反馈入口形态）",
    "python",
    ["skills/skill-creator-v2/scripts/validate_skill.py", `skills/${skill}`, "--require-feedback", "--json"]
  )
);
results.push(bannedWordsStep());

const selfCheck = SELF_CHECKS[skill];
if (selfCheck) {
  results.push(step("该技能全量自检（npm test 链同款）", selfCheck[0], selfCheck[1]));
}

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
      ["skills/vibe-coding-standards/templates/check-dead-refs.sh"]
    )
  );

  results.push(
    step(
      "文档底线检查（全仓，跨技能）",
      BASH,
      ["skills/human-docs/scripts/check-doc-hygiene.sh", "."]
    )
  );

  results.push(
    step(
      "vibe 文档行数预算（全仓）",
      BASH,
      ["skills/vibe-coding-standards/scripts/validate_vibe_docs.sh", "."]
    )
  );
} else {
  console.log("  ⊘ 跨技能检查（--full 才跑：死引用 + 文档底线 + vibe 行数）");
  console.log("  ⊘ 注：--full 仍不等同 npm run check——harness 走 --all 仓扫（反馈页脚须含本仓 URL）");
}

const failed = results.filter((r) => !r).length;
console.log(
  failed === 0
    ? `=== ${skill} 验证通过 ===`
    : `=== ${skill} 验证失败：${failed} 项未过 ===`
);
process.exit(failed === 0 ? 0 : 1);
