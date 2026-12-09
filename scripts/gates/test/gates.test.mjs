// 引擎测试（不属于任何技能，run-tests.mjs 专门发现 scripts/gates/test/*.test.mjs）：
//   工程项 2 —— harness 聚合语义回归守卫（issue #113）：夹具假检查器模拟
//   「spawn 失败 / 超时被杀 / 启动后主动 exit 2」三态，断言 overall 退出码 0/0/1；
//   谁把「ran 且 exit 2」改回 unavailable、或把 unavailable 改成失败，这里必红。
//   工程项 1 —— 禁词棘轮（banned-words.mjs）：schema 校验、残留扫描、canonical 收集与逃逸检查。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runChecker, aggregate } from "../harness-check.mjs";
import {
  validateGatesConfig,
  scanBanned,
  collectSkillDocs,
  findStrayGatesFiles,
} from "../banned-words.mjs";

// ---------------- 工程项 2：harness 聚合三态 ----------------

test("spawn 失败 = unavailable（warn 可见），overall 0", async () => {
  const r = await runChecker("harness-test-nonexistent-cmd-xyz", []);
  assert.equal(r.run_state, "spawn_error");
  assert.equal(r.status, 2);
  const checkers = [{ name: "fake", exit_code: r.status, run_state: r.run_state, issues: [], stderr: r.stderr }];
  const agg = aggregate(checkers, false);
  assert.equal(agg.overall_exit_code, 0);
  assert.equal(agg.ok, true);
  assert.equal(checkers[0].issues[0].code, "checker.unavailable");
  assert.equal(checkers[0].issues[0].level, "warn");
});

test("超时被杀 = unavailable，overall 0", async () => {
  const r = await runChecker(process.execPath, ["-e", "setTimeout(()=>{}, 60000)"], { timeoutMs: 400 });
  assert.equal(r.run_state, "killed");
  assert.equal(r.status, 2);
  const agg = aggregate([{ name: "fake", exit_code: r.status, run_state: r.run_state, issues: [], stderr: "" }], false);
  assert.equal(agg.overall_exit_code, 0);
});

test("启动后主动 exit 2 = 真失败，overall 1（#88 语义不许放走）", async () => {
  const r = await runChecker(process.execPath, ["-e", "process.exit(2)"]);
  assert.equal(r.run_state, "ran");
  assert.equal(r.status, 2);
  const agg = aggregate([{ name: "fake", exit_code: 2, run_state: "ran", issues: [], stderr: "" }], false);
  assert.equal(agg.overall_exit_code, 1);
  assert.equal(agg.ok, false);
});

test("其余聚合边界：ran+exit1 拦 / ran+exit0 过 / schemaFailed 拦", () => {
  assert.equal(aggregate([{ name: "a", exit_code: 1, run_state: "ran", issues: [] }], false).overall_exit_code, 1);
  assert.equal(aggregate([{ name: "a", exit_code: 0, run_state: "ran", issues: [] }], false).overall_exit_code, 0);
  assert.equal(aggregate([{ name: "a", exit_code: 0, run_state: "ran", issues: [] }], true).overall_exit_code, 1);
});

// ---------------- 工程项 1：禁词棘轮 ----------------

test("gates.json schema 校验：合法放行 / 六类违规全抓", () => {
  const good = { schema: "banned-words@1", banned: [{ pattern: "旧口径", reason: "已废止（#1）" }] };
  assert.deepEqual(validateGatesConfig(good), []);
  assert.ok(validateGatesConfig({ schema: "banned-words@0", banned: [] }).length > 0);
  assert.ok(validateGatesConfig({ schema: "banned-words@1" }).some((p) => p.includes("banned")));
  assert.ok(validateGatesConfig({ schema: "banned-words@1", banned: [{ pattern: "([", reason: "x" }] }).some((p) => p.includes("正则")));
  assert.ok(
    validateGatesConfig({
      schema: "banned-words@1",
      banned: [{ pattern: "a", reason: "x" }, { pattern: "a", reason: "y" }],
    }).some((p) => p.includes("重复"))
  );
  assert.ok(validateGatesConfig({ schema: "banned-words@1", banned: [{ pattern: "a" }] }).some((p) => p.includes("reason")));
  assert.ok(validateGatesConfig({ schema: "banned-words@1", banned: [], extra: 1 }).some((p) => p.includes("未知字段")));
});

test("残留扫描：命中点名 file:line，干净放行", () => {
  const banned = [{ pattern: "合并授权检查", reason: "旧 Step 0 已废止（#107）" }];
  const files = [
    { file: "session-distiller/SKILL.md", text: "第一行\nStep 0 — 合并授权检查（旧）\n第三行" },
    { file: "session-distiller/references/x.md", text: "没有旧口径" },
  ];
  const hits = scanBanned(files, banned);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].file, "session-distiller/SKILL.md");
  assert.equal(hits[0].line, 2);
  assert.equal(hits[0].reason, "旧 Step 0 已废止（#107）");
  assert.equal(scanBanned(files, []).length, 0);
});

test("collectSkillDocs 收主文+references（含嵌套）；findStrayGatesFiles 只抓逃逸副本", () => {
  const root = mkdtempSync(join(tmpdir(), "banned-words-test-"));
  try {
    const skill = join(root, "session-distiller");
    mkdirSync(join(skill, "references", "nested"), { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "# 主文", "utf8");
    writeFileSync(join(skill, "references", "a.md"), "A", "utf8");
    writeFileSync(join(skill, "references", "nested", "b.md"), "B", "utf8");
    writeFileSync(join(skill, "gates.json"), "{}", "utf8");
    writeFileSync(join(skill, "references", "gates.json"), "{}", "utf8");
    const docs = collectSkillDocs(root, "session-distiller");
    assert.equal(docs.length, 3);
    assert.ok(docs.every((d) => d.file.startsWith("session-distiller/")));
    const strays = findStrayGatesFiles(skill).map((p) => p.replace(/\\/g, "/"));
    assert.equal(strays.length, 1);
    assert.ok(strays[0].endsWith("references/gates.json"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
