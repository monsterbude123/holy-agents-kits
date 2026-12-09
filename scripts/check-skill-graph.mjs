#!/usr/bin/env node
// check-skill-graph —— 技能职责登记与依赖方向门禁。
//
// 缘起：2026-11-30 审计发现「单一权威与依赖方向」以 prose 形式躺在三处
//（AGENTS.md / skill-creator-v2 §2.4 / cli-product.md §0）而机械执行为零——
// 宪法（vibe-coding-standards §1 规则四归宿）早已规定机器可验证的规则必须下沉门禁，
// 本脚本就是那次下沉。同类先例：check-no-handrolled-protocol.mjs
//（「不要手搓轮子」被绕过后做成机器可判）。
//
// 五项检查（全部机器可判）：
//   G0 声明指向真实技能 —— requires-skills / requires-optional 里的名字必须存在（拦 typo）
//   G1 登记唯一        —— owns 能力键全仓唯一：同一能力只允许一个权威实现（单一权威的机器面）
//   G2 提及即声明      —— 已声明技能的文件里提到别的技能名，必须落进 requires-skills / requires-optional
//                         （硬=主路径必需；软=增强腿/文档指针。降级说明写各自 SKILL.md 边界行，本门禁不查语义）
//   G3 硬依赖无环      —— requires-skills 图必须无环（optional 不参与：可降级腿允许互指）
//   G4 未登记棘轮      —— 缺 owns 的技能数 ≤ UNDECLARED_BASELINE（实测基线，只减不增：
//                         新增技能必须自带 owns；存量技能被改动时按 AGENTS.md 纪律补声明）
//
// 豁免：scripts/gates/EXCEPTIONS.md 登记 `gate-skill-graph` 整门跳过（协议同其他门禁）。
// 自检：--selftest 用内置夹具断言五项检查与解析器（构造违规 → 断言被抓 → 干净样例 → 断言放行），不动仓库。
// 契约：违规逐条列出（文件:行 + 该补的声明）→ exit 1；全过 → 一行结论 → exit 0。只读：不写任何文件。
// 口径：扫描范围 = skills/<名>/ 下文本文件（SKILL.md / references / scripts / tests；
// 跳过 fixtures、node_modules 等机器目录），有界（深度 6 / 每技能 500 文件 / 单文件 2MB）。

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { validateGatesConfig, findStrayGatesFiles } from "./gates/banned-words.mjs";

const ROOT = process.cwd();
const SKILLS_DIR = join(ROOT, "skills");
const EXCEPTIONS_FILE = join(ROOT, "scripts", "gates", "EXCEPTIONS.md");
const GATE_ID = "gate-skill-graph";
// 基线：2026-11-30 实测——25 个技能中 9 个已声明 owns（kb 五件套 + web-harvest + media-study
// + doc-map-manager + skill-creator-v2 + vibe-coding-standards）⇒ 未声明 16。只减不增。
// 2026-12-04 下调到 15：my-hyperframes-video-skills 入库并自带 owns（hyperframes-video-production）。
// 注意这条是**计数棘轮**，不是「新增不声明即拦」：未声明数 <= 基线都放行，
// 也就是说还剩 1 个空位；用完即锁死（要加新技能就把它声明上，或同批下调基线）。
const UNDECLARED_BASELINE = 15;

const SKIP_DIRS = new Set([
  "node_modules", ".venv", "__pycache__", ".git", "fixtures",
  ".kb", ".docmap", ".pytest_cache", ".idea", ".codegraph",
]);
const TEXT_EXT = new Set([
  ".md", ".py", ".mjs", ".js", ".cjs", ".ts", ".sh", ".json",
  ".txt", ".yaml", ".yml", ".toml", ".example",
]);
const MAX_FILES_PER_SKILL = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 6;

// ---------------------------------------------------------------------------
// 解析：frontmatter 子集（owns / requires-skills / requires-optional 顶层内联数组
// 或逐行块列表；与 skill_schema.py 的两级解析器口径兼容——PyYAML 给 list，
// 极简解析器给 "[a, b]" 原始串，这里两种都认）
// ---------------------------------------------------------------------------

export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const stripComment = (s) => s.replace(/\s+#.*$/, "");
  const unquote = (s) => s.replace(/^['"]|['"]$/g, "");
  const fm = {};
  let cur = null; // 正在收集块列表的键（`key:` 空值 + 后续 `- item` 行）
  for (const raw of m[1].split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const listItem = /^\s*-\s+(.*)$/.exec(raw);
    if (listItem && cur) {
      fm[cur].push(unquote(stripComment(listItem[1]).trim()));
      continue;
    }
    const kv = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(raw);
    if (!kv) { cur = null; continue; }
    const key = kv[1];
    const val = stripComment(kv[2]).trim();
    if (val.startsWith("[") && val.endsWith("]")) {
      const inner = val.slice(1, -1).trim();
      fm[key] = inner ? inner.split(",").map((x) => unquote(x.trim())).filter(Boolean) : [];
      cur = null;
    } else if (val === "") {
      fm[key] = [];
      cur = key;
    } else {
      fm[key] = unquote(val);
      cur = null;
    }
  }
  return fm;
}

function listOf(fm, key) {
  const v = fm ? fm[key] : undefined;
  return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) : [];
}

// ---------------------------------------------------------------------------
// 扫描：有界收集技能目录下的文本文件
// ---------------------------------------------------------------------------

function walkFiles(dir, out, depth) {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES_PER_SKILL) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    if (out.length >= MAX_FILES_PER_SKILL) return;
    const p = join(dir, e.name);
    let st;
    try {
      st = statSync(p); // 悬空符号链接会 ENOENT——跳过即可，不能让整门以堆栈崩掉
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walkFiles(p, out, depth + 1);
    } else if (st.isFile() && TEXT_EXT.has(extname(e.name)) && st.size <= MAX_FILE_BYTES) {
      out.push(p);
    }
  }
}

// 技能 A 的文件里提到技能 B（词边界 token，排除自称）→ [{target, file, line}]
export function scanMentions(skillName, files, allSkills) {
  const others = allSkills.filter((s) => s !== skillName);
  const res = [];
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (const target of others) {
      const re = new RegExp(`(?<![A-Za-z0-9-])${target}(?![A-Za-z0-9-])`);
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          res.push({ target, file: relative(ROOT, file).replace(/\\/g, "/"), line: i + 1 });
          break; // 每个目标每文件记首处即可（违规提示用）
        }
      }
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// 五项检查（纯函数，--selftest 直接喂夹具）
// ---------------------------------------------------------------------------

// G0/G1：声明指向真实技能 + owns 键唯一
export function checkRegistry(registry) {
  const problems = [];
  const seenOwns = new Map(); // owns 键 → 技能名
  for (const r of registry) {
    for (const dep of [...r.requiresSkills, ...r.requiresOptional]) {
      if (!r.allSkills.includes(dep)) {
        problems.push(`${r.name}: ${dep} 不是仓库里的技能（G0 声明指向真实技能；拼写错了?）`);
      }
    }
    for (const key of r.owns) {
      const owner = seenOwns.get(key);
      if (owner) problems.push(`能力键 ${key} 被两个技能声明（G1 唯一权威）：${owner} 与 ${r.name}`);
      else seenOwns.set(key, r.name);
    }
  }
  return problems;
}

// G2：已声明技能的提及必须落进 requires（返回未覆盖的提及）
export function uncoveredMentions(reg) {
  const allow = new Set([...reg.requiresSkills, ...reg.requiresOptional]);
  return reg.mentions.filter((m) => !allow.has(m.target));
}

// G3：requires-skills 硬依赖图无环（返回环路径或 null）
export function findHardCycle(adj) {
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map();
  const stack = [];
  let cycle = null;
  const dfs = (u) => {
    if (cycle) return;
    color.set(u, GRAY);
    stack.push(u);
    for (const v of adj.get(u) || []) {
      const c = color.get(v) || WHITE;
      if (c === GRAY) {
        cycle = stack.slice(stack.indexOf(v)).concat(v);
        return;
      }
      if (c === WHITE) dfs(v);
      if (cycle) return;
    }
    stack.pop();
    color.set(u, BLACK);
  };
  for (const u of [...adj.keys()].sort()) if ((color.get(u) || WHITE) === WHITE) dfs(u);
  return cycle;
}

// G3 邻接表：所有写了 requires-skills 的技能都进图（不看 owns——半声明技能的硬边同样构成环）
export function hardAdjacency(registry) {
  const adj = new Map();
  for (const reg of registry) {
    if (reg.requiresSkills.length) adj.set(reg.name, reg.requiresSkills);
  }
  return adj;
}

// G4：棘轮判定（纯函数，selftest 直测边界）
export function ratchetViolations(undeclaredCount, baseline) {
  return undeclaredCount > baseline
    ? `未登记技能 ${undeclaredCount} 个 > 基线 ${baseline}（G4 棘轮只减不增）`
    : null;
}

// ---------------------------------------------------------------------------
// 自检：--selftest（夹具断言，不动仓库）
// ---------------------------------------------------------------------------

function selftest() {
  const failures = [];
  const eq = (name, got, want) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      failures.push(`${name}\n    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`);
    }
  };
  const ok = (name, cond) => { if (!cond) failures.push(name); };

  // ① 解析器：内联数组 / 块列表 / 行尾注释 / 引号 / 空数组
  const fm = parseFrontmatter(
    '---\nname: a\nowns: [x-1, y-2]  # 注释要剥\nrequires-skills:\n  - p-q  # 硬依赖\n  - "r-s"\nrequires-optional: []\ndescription: 长描述提到 kb-rag 不影响解析\n---\nbody'
  );
  eq("解析 owns 内联", fm.owns, ["x-1", "y-2"]);
  eq("解析 requires 块列表", fm["requires-skills"], ["p-q", "r-s"]);
  eq("解析空数组", fm["requires-optional"], []);
  eq("解析 name 标量", fm.name, "a");
  ok("解析无 frontmatter 返回 null", parseFrontmatter("no fm here") === null);

  const mk = (over) => ({
    name: "a", owns: ["cap-a"], requiresSkills: [], requiresOptional: [],
    mentions: [], allSkills: ["a", "b", "c"], ...over,
  });

  // ② G0/G1：指向不存在 → 抓；owns 重复 → 抓；干净样例 → 放行
  const g0 = checkRegistry([mk({ requiresOptional: ["ghost"] }), mk({ name: "b", owns: ["cap-b"] })]);
  ok("G0 抓指向不存在的技能", g0.length === 1 && g0[0].includes("ghost"));
  const g1 = checkRegistry([mk({ owns: ["cap-dup"] }), mk({ name: "b", owns: ["cap-dup"] })]);
  ok("G1 抓 owns 重复", g1.length === 1 && g1[0].includes("cap-dup"));
  ok("G0/G1 干净样例放行", checkRegistry([mk(), mk({ name: "b", owns: ["cap-b"] })]).length === 0);

  // ③ G2：提及未声明 → 抓；落在 optional → 放行；未声明技能不参与本检查
  const g2 = uncoveredMentions(mk({ mentions: [{ target: "b", file: "a/SKILL.md", line: 3 }] }));
  ok("G2 抓提及未声明", g2.length === 1 && g2[0].target === "b");
  ok("G2 optional 覆盖放行",
    uncoveredMentions(mk({ requiresOptional: ["b"], mentions: [{ target: "b", file: "f", line: 1 }] })).length === 0);

  // ④ G3：硬依赖环 → 抓；经 optional 的互指不进硬图；半声明（无 owns）技能的硬边同样进图
  const cyc = new Map([["a", ["b"]], ["b", ["a"]]]);
  ok("G3 抓硬依赖环", Array.isArray(findHardCycle(cyc)));
  ok("G3 空图无环", findHardCycle(new Map()) === null);
  ok("G3 链式无环", findHardCycle(new Map([["a", ["b"]], ["b", ["c"]]])) === null);
  const soft = hardAdjacency([
    { name: "a", owns: ["x"], requiresSkills: ["b"], requiresOptional: [] },
    { name: "b", owns: ["y"], requiresSkills: [], requiresOptional: ["a"] },
  ]);
  ok("G3 optional 互指不构成环", findHardCycle(soft) === null);
  const half = hardAdjacency([
    { name: "a", owns: [], requiresSkills: ["b"], requiresOptional: [] },
    { name: "b", owns: ["y"], requiresSkills: ["a"], requiresOptional: [] },
  ]);
  ok("G3 半声明技能的硬边也进环检测", Array.isArray(findHardCycle(half)));

  // ⑤ G4：棘轮边界（基线 = UNDECLARED_BASELINE）
  ok("G4 棘轮：等于基线放行", ratchetViolations(UNDECLARED_BASELINE, UNDECLARED_BASELINE) === null);
  ok("G4 棘轮：低于基线放行", ratchetViolations(UNDECLARED_BASELINE - 1, UNDECLARED_BASELINE) === null);
  ok("G4 棘轮：超基线拦截", ratchetViolations(UNDECLARED_BASELINE + 1, UNDECLARED_BASELINE) !== null);

  if (failures.length) {
    console.error("check-skill-graph 自检失败：");
    for (const f of failures) console.error("  ✗ " + f);
    process.exit(1);
  }
  console.log("check-skill-graph 自检：解析器 + 五项检查夹具全过（含干净样例反向自检）");
  process.exit(0);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function main() {
  if (process.argv.includes("--selftest")) return selftest();

  if (!existsSync(SKILLS_DIR)) {
    console.error("check-skill-graph：找不到 skills/（在仓库根跑）");
    process.exit(2);
  }
  // 豁免出口：EXCEPTIONS.md 登记 gate-skill-graph → 整门 SKIP（协议同其他门禁）
  if (existsSync(EXCEPTIONS_FILE)) {
    const exc = readFileSync(EXCEPTIONS_FILE, "utf8");
    if (new RegExp(`^${GATE_ID}([^0-9]|$)`, "m").test(exc)) {
      console.log(`SKIP ${GATE_ID}：已在 scripts/gates/EXCEPTIONS.md 登记例外`);
      process.exit(0);
    }
  }

  const allSkills = readdirSync(SKILLS_DIR)
    .filter((d) => statSync(join(SKILLS_DIR, d)).isDirectory() && existsSync(join(SKILLS_DIR, d, "SKILL.md")))
    .sort();
  if (!allSkills.length) {
    console.error("check-skill-graph：skills/ 下没有带 SKILL.md 的技能");
    process.exit(2);
  }

  const registry = [];
  const problems = [];
  for (const name of allSkills) {
    const dir = join(SKILLS_DIR, name);
    const fm = parseFrontmatter(readFileSync(join(dir, "SKILL.md"), "utf8"));
    const owns = listOf(fm, "owns");
    const files = [];
    walkFiles(dir, files, 0);
    const mentions = scanMentions(name, files, allSkills);
    registry.push({
      name,
      owns,
      requiresSkills: listOf(fm, "requires-skills"),
      requiresOptional: listOf(fm, "requires-optional"),
      mentions,
      allSkills,
    });
  }

  // G0 + G1
  problems.push(...checkRegistry(registry));

  // G2：只对已声明（owns 非空）的技能查覆盖；未声明技能没有登记，无从对账（G4 管）
  for (const reg of registry) {
    if (!reg.owns.length) continue;
    for (const m of uncoveredMentions(reg)) {
      problems.push(
        `${reg.name}: 文件里提到技能 ${m.target}（${m.file}:${m.line}）但未声明 —— ` +
        `硬依赖加 requires-skills，软依赖/文档指针加 requires-optional（SKILL.md frontmatter）`
      );
    }
  }

  // G3：硬依赖无环（半声明技能的硬边同样进图）
  const cycle = findHardCycle(hardAdjacency(registry));
  if (cycle) problems.push(`硬依赖成环（G3）：${cycle.join(" → ")} —— 上层可调下层，下层不得反向硬依赖（改 optional 或收敛职责）`);

  // G4：未登记棘轮
  const undeclared = registry.filter((r) => !r.owns.length).map((r) => r.name);
  const ratchet = ratchetViolations(undeclared.length, UNDECLARED_BASELINE);
  if (ratchet) {
    problems.push(
      `${ratchet}：${undeclared.join(", ")} —— 新技能必须自带 owns/requires 声明；存量补声明见 AGENTS.md`
    );
  }

  // G5：gates.json 登记对账（issue #113）——登记唯一（schema 合法 + pattern 唯一，校验复用 banned-words）
  // + 不逃逸（skills/ 深处藏第二个 gates.json 即拦：项目副本遮蔽全局版是本仓铁律的登记面）。
  let gatesRegistered = 0;
  for (const name of allSkills) {
    const dir = join(SKILLS_DIR, name);
    const gatesPath = join(dir, "gates.json");
    if (existsSync(gatesPath)) {
      gatesRegistered++;
      try {
        const probs = validateGatesConfig(JSON.parse(readFileSync(gatesPath, "utf8")));
        for (const p of probs) problems.push(`${name}: gates.json ${p}（G5 登记对账）`);
      } catch (e) {
        problems.push(`${name}: gates.json 解析失败 ${String(e.message).slice(0, 120)}（G5 登记对账）`);
      }
    }
    for (const stray of findStrayGatesFiles(dir)) {
      problems.push(
        `${name}: gates.json 逃逸到非 canonical 位置 ${relative(ROOT, stray).replace(/\\/g, "/")} —— 登记唯一，只认 skills/<技能>/gates.json（G5）`
      );
    }
  }

  if (problems.length) {
    console.error("职责登记/依赖方向门禁失败：");
    for (const p of problems) console.error("  ✗ " + p);
    console.error(`（${problems.length} 项；声明格式见任一已登记技能的 frontmatter：owns / requires-skills / requires-optional）`);
    process.exit(1);
  }
  const declaredCount = allSkills.length - undeclared.length;
  const totalMentions = registry.reduce((n, r) => n + r.mentions.length, 0);
  console.log(
    `职责登记：${declaredCount}/${allSkills.length} 已声明 · owns 键唯一 · 提及即声明（跨技能提及 ${totalMentions} 处全覆盖）` +
    ` · 硬依赖无环 · 未登记 ${undeclared.length} ≤ 基线 ${UNDECLARED_BASELINE} · 禁词登记 ${gatesRegistered} 技能`
  );
  process.exit(0);
}

main();
