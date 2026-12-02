#!/usr/bin/env node
// test-changed —— 按改动范围圈定要跑什么，然后只跑那些。
//
// 为什么需要它：`npm test` 是一条固定长链（全仓门禁 + 全部技能的自检与测试 + 打包清单），
// 改一个技能时跑它，多出的耗时与无关失败都是噪音。
// 仓里已有 `scripts/check-skill.mjs <技能名>`（单技能 0.4s vs 全仓 25.4s），
// 但它要人给技能名——本脚本补上「**按 git 变更自动圈定**」这一层：改了哪些技能就跑哪些。
//
// 用法:
//   node .agents/skills/scoped-test/scripts/test-changed.mjs run            # 按改动圈定并跑
//   node .agents/skills/scoped-test/scripts/test-changed.mjs run --staged   # 只看暂存区
//   node .agents/skills/scoped-test/scripts/test-changed.mjs run --base HEAD~3
//   node .agents/skills/scoped-test/scripts/test-changed.mjs list           # 只列范围，不跑
//   node .agents/skills/scoped-test/scripts/test-changed.mjs pick a b c     # 手动指定技能
//
// 退出码三态（gate-craft §输出契约）：0 干净 / 1 有失败 / 2 环境错误（影响面不可判 → 回落全量）。
//
// 判定原则（借鉴 ai-short-studio-monster-2 的 scripts/test-changed.mjs）：
//   · 改动落在 skills/<X>/ → 范围 = {X}，跑 X 的单技能校验 + 它的测试
//   · 改动落在**影响面不可判**的文件（package.json / scripts/ 门禁 / standards.json /
//     AGENTS.md / bin/ / README.md）→ 范围不可从路径推断，**回落全量**（安全默认）
//   · 没有任何改动 → 无事可做，exit 0（不跑全量，也不报错）
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const mode = argv[0] || "run";

// 影响面不可判的路径前缀/文件 —— 改了它们就回落全量
const FULL_FALLBACK = [
  "package.json",
  "scripts", // 门禁脚本本身：判定口径变了，任何技能的结论都要重算
  "scripts/gates/standards.json",
  "AGENTS.md",
  "bin", // 安装器逻辑
  "README.md", // 门面四面对账
  ".agents/rules",
];

function git(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? (r.stdout || "").trim() : "";
}

function changedFiles() {
  if (argv.includes("--staged")) {
    return git(["diff", "--name-only", "--cached"]).split(/\r?\n/).filter(Boolean);
  }
  const i = argv.indexOf("--base");
  const base = i >= 0 ? argv[i + 1] : "origin/main";
  // 三部分合起来才是「我这次改了什么」：已提交但未推的 + 暂存的 + 工作区未暂存的。
  // 只看 origin/main...HEAD 会漏掉未提交的改动 —— 那正是开发期最常见的一种。
  const parts = [
    git(["diff", "--name-only", `${base}...HEAD`]),
    git(["diff", "--name-only", "--cached"]),
    git(["diff", "--name-only", "HEAD"]),
  ].filter(Boolean);
  return [...new Set(parts.join("\n").split(/\r?\n/).filter(Boolean))];
}

/** 改动 → 受影响技能集合；返回 null 表示影响面不可判（要回落全量） */
function scopeOf(files) {
  const skills = new Set();
  for (const f of files) {
    const norm = f.replace(/\\/g, "/");
    if (FULL_FALLBACK.some((p) => norm === p || norm.startsWith(p + "/"))) {
      return { skills: null, reason: norm };
    }
    const m = norm.match(/^skills\/([^/]+)\//);
    if (m) {
      if (!existsSync(join(ROOT, "skills", m[1], "SKILL.md"))) {
        return { skills: null, reason: norm };
      }
      skills.add(m[1]);
    }
    // 其余路径（.github/、LICENSE 等）不影响技能测试 → 忽略
  }
  return { skills, reason: null };
}

const allSkills = () => readdirSync(join(ROOT, "skills")).filter((d) => existsSync(join(ROOT, "skills", d, "SKILL.md")));

function runFull(reason) {
  console.log(`[scoped-test] 影响面不可判（${reason}）→ 回落全量 npm test`);
  const r = spawnSync("npm", ["test"], { cwd: ROOT, stdio: "inherit" });
  process.exit(r.status === null ? 2 : r.status);
}

function runSkills(skills) {
  let failed = 0;
  for (const s of skills) {
    const r = spawnSync(process.execPath, ["scripts/check-skill.mjs", s], { cwd: ROOT, stdio: "inherit" });
    if (r.status !== 0) failed++;
  }
  return failed;
}

if (mode === "pick") {
  const picks = argv.slice(1).filter((a) => !a.startsWith("--"));
  if (!picks.length) {
    console.error("用法：test-changed.mjs pick <技能名...>");
    process.exit(2);
  }
  const bad = picks.filter((p) => !existsSync(join(ROOT, "skills", p, "SKILL.md")));
  if (bad.length) {
    console.error(`✗ 技能不存在：${bad.join(", ")}`);
    process.exit(2);
  }
  if (mode === "pick" && argv.includes("--list")) {
    console.log(picks.join("\n"));
    process.exit(0);
  }
  const failed = runSkills(picks);
  console.log(failed ? `[scoped-test] 失败：${failed} 个技能未过` : `[scoped-test] 通过：${picks.length} 个技能`);
  process.exit(failed ? 1 : 0);
}

const files = changedFiles();
if (!files.length) {
  console.log("[scoped-test] 没有检测到改动 —— 无事可做（要跑全量用 npm test）");
  process.exit(0);
}

const scope = scopeOf(files);
if (scope.skills === null) {
  if (mode === "list") {
    console.log(`[scoped-test] 影响面不可判（${scope.reason}）→ 需要全量`);
    process.exit(2);
  }
  runFull(scope.reason);
}

const skills = [...scope.skills].sort();
if (!skills.length) {
  console.log(`[scoped-test] 改动落在 ${files.length} 个文件里，但没有技能相关改动 → 无事可做`);
  process.exit(0);
}

console.log(`[scoped-test] 改动 ${files.length} 个文件 → 受影响技能 ${skills.length} 个：${skills.join(", ")}`);
if (mode === "list") {
  process.exit(0);
}
const failed = runSkills(skills);
console.log(
  failed
    ? `[scoped-test] 失败：${failed} 个技能未过（退出码 1）。跨技能的检查（死引用/文档底线）用 npm test 或 check-skill --full。`
    : `[scoped-test] 通过：${skills.length} 个技能`
);
process.exit(failed ? 1 : 0);
