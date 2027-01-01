import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const skill = readFileSync(new URL("../../SKILL.md", import.meta.url), "utf8");
const provenance = readFileSync(new URL("../../references/provenance.md", import.meta.url), "utf8");
const license = readFileSync(new URL("../../LICENSE", import.meta.url), "utf8");

test("Runtime Experience declares Kits ownership through the Skill metadata", () => {
  assert.match(skill, /owns: \[runtime-event-capture\]/);
  assert.match(skill, /requires-skills: \[\]/);
  assert.match(skill, /requires-optional: \[\]/);
  assert.match(skill, /当前包含 RX-D Kits-owned Event capture，实现位于本技能的 `scripts\/` 中；真实项目 hook 与启用流程尚未接入，跨进程并发及非 Windows 或网络文件系统上的原子性尚未验证。/);
});

test("adopted source, reference commit, and MIT license remain traceable", () => {
  assert.match(provenance, /状态为 `adopted`/);
  assert.match(provenance, /e106b5744d06ef441ad02190b87c0d0af6ab3ca0/);
  assert.match(provenance, /MIT/);
  assert.match(license, /^MIT License/m);
});
