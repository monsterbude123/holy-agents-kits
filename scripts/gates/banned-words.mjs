// banned-words —— 技能级禁词棘轮（issue #113，工程项 1）。
//
// 缘起：复盘 R1「修复/改写宣布完成时，检查范围小于缺陷实际分布」×4（12-06 #93 重号修一半 /
// 12-06 #88 exit2 形态漏 / 12-07 d79efc9 空 sha 边界 / 12-08 #107 三处残留），全靠独立审核兜底。
// 文案层落点（loop-playbook §7 + adversarial §4）治自觉，本模块治机器面：
// 每个技能可在 `skills/<技能>/gates.json` 登记**已废止的旧口径**关键词/短语（正则），
// check-skill 扫描同技能 SKILL.md + references/ 命中即 error——改口径的残留从「审核抓」变「门禁拦」。
//
// 登记文件 schema（banned-words@1）：
//   {
//     "schema": "banned-words@1",
//     "banned": [ { "pattern": "<正则>", "reason": "<为什么废止/指向哪个 issue>", "since": "<日期>" } ]
//   }
// 对账（登记唯一、不逃逸）归 check-skill-graph G5：每技能只认 canonical 路径
// skills/<技能>/gates.json，skills/ 深处再藏 gates.json 即拦；schema 违规同样拦。
//
// 纯函数模块：不碰 process、不退出——调用方（check-skill.mjs / check-skill-graph.mjs / 测试）
// 决定如何呈现与计退出码。

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

export const GATES_SCHEMA = "banned-words@1";

/** 校验 gates.json 结构。返回问题数组（空 = 合法）。 */
export function validateGatesConfig(config) {
  const problems = [];
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    return ["gates.json 顶层必须是对象"];
  }
  const known = new Set(["schema", "banned"]);
  for (const k of Object.keys(config)) {
    if (!known.has(k)) problems.push(`未知字段 ${k}（schema 只认 schema/banned）`);
  }
  if (config.schema !== GATES_SCHEMA) {
    problems.push(`schema 必须是 "${GATES_SCHEMA}"，实得 ${JSON.stringify(config.schema)}`);
  }
  if (!Array.isArray(config.banned)) {
    problems.push("banned 必须是数组");
    return problems;
  }
  const seen = new Map(); // pattern → 首次出现的 index
  config.banned.forEach((entry, i) => {
    const at = `banned[${i}]`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      problems.push(`${at} 必须是对象`);
      return;
    }
    if (typeof entry.pattern !== "string" || !entry.pattern.trim()) {
      problems.push(`${at}.pattern 必须是非空字符串`);
    } else {
      try {
        new RegExp(entry.pattern);
      } catch (e) {
        problems.push(`${at}.pattern 不是合法正则：${String(e.message).slice(0, 120)}`);
      }
      if (seen.has(entry.pattern)) {
        problems.push(`${at}.pattern 与 banned[${seen.get(entry.pattern)}] 重复（登记唯一）`);
      } else {
        seen.set(entry.pattern, i);
      }
    }
    if (typeof entry.reason !== "string" || !entry.reason.trim()) {
      problems.push(`${at}.reason 必须是非空字符串（没有为什么废止，棘轮就变成盲禁）`);
    }
  });
  return problems;
}

/** 扫描文本：返回命中 [{file, line, pattern, reason}]。file 是调用方给的标识（通常仓根相对路径）。 */
export function scanBanned(files, banned) {
  const findings = [];
  for (const { file, text } of files) {
    const lines = String(text).split(/\r?\n/);
    for (const entry of banned) {
      let re;
      try {
        re = new RegExp(entry.pattern);
      } catch {
        continue; // 非法正则由 validateGatesConfig 负责报，扫描侧跳过
      }
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          findings.push({ file, line: i + 1, pattern: entry.pattern, reason: entry.reason || "" });
        }
      }
    }
  }
  return findings;
}

/**
 * 收集一个技能的受扫描文档：SKILL.md + references/**（递归，有界）。
 * 口径与 issue #113 一致：改口径残留的高发面是主文与 references；scripts 不扫（代码层有测试）。
 * 返回 [{file(仓根相对), text}]，读取失败/超界的文件跳过（与 check-skill-graph 的有界口径一致）。
 */
export function collectSkillDocs(skillsDir, skill) {
  const dir = join(skillsDir, skill);
  const out = [];
  const MAX_FILES = 200;
  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_DEPTH = 4;
  const push = (abs) => {
    const rel = relative(skillsDir, abs).replace(/\\/g, "/");
    try {
      const st = statSync(abs);
      if (!st.isFile() || st.size > MAX_BYTES) return;
      out.push({ file: rel, text: readFileSync(abs, "utf8") });
    } catch {
      /* 读不了的文件跳过，不让整门崩 */
    }
  };
  const skillMd = join(dir, "SKILL.md");
  if (existsSync(skillMd)) push(skillMd);
  const refsDir = join(dir, "references");
  const walk = (d, depth) => {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (out.length >= MAX_FILES) return;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith(".md")) push(p);
    }
  };
  if (existsSync(refsDir)) walk(refsDir, 0);
  return out;
}

/** 在 skills/ 技能目录里找「非 canonical 位置」的 gates.json（不逃逸检查的收集侧）。 */
export function findStrayGatesFiles(skillDir) {
  const strays = [];
  const MAX_DEPTH = 4;
  const walk = (d, depth) => {
    if (depth > MAX_DEPTH || strays.length >= 20) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && e.name === "gates.json") strays.push(p);
    }
  };
  // 从技能目录下一层开始（skills/<技能>/gates.json 本身是 canonical，不在检查范围）
  let entries;
  try {
    entries = readdirSync(skillDir, { withFileTypes: true });
  } catch {
    return strays;
  }
  for (const e of entries) {
    if (e.isDirectory()) walk(join(skillDir, e.name), 1);
  }
  return strays;
}
