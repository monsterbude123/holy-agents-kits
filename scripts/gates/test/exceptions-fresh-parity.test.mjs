// reuse-check: node:test node:assert node:fs node:path node:child_process node:os
// scripts/gates/test/exceptions-fresh-parity.test.mjs — 例外门禁口径对账（issue #188 D2）
//
// 守两件事：
//   1. 副本回归守卫：exceptions-fresh.mjs 不得再自持 EXCLUDE_DIR_RE / EXCLUDE_FILE_RE 副本，
//      必须 import 自 rename-sync.mjs；且门禁结论确实随 rename-sync.mjs 导出的正则改变
//      （把消费方正则加 |skills ⇒ 门禁对同一夹具翻红）。单看「两份逐字相同」在消除副本后
//      会退化成恒绿，故用「源码禁自持字面量 + 改 rename-sync 正则门禁结论翻转」两条判据。
//   2. 真实登记对账（bash 侧只能跑真脚本）：把 EXCEPTIONS.md 里每条 except-dead-refs token
//      在「无例外 / 有例外」两态下各跑一遍真 check-dead-refs.sh，断言与 JS 侧结论一致。
//      本机 Git Bash 不可用时显式 SKIP 并写明原因（不静默通过）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveBash, probeBash } from "../../run-bash.mjs";
import {
  parseRegistry, deadRefReferences, loadWorktree, trackedBasenames,
  repoLocator, sampleUniverse, checkRegistry,
} from "../exceptions-fresh.mjs";

const REPO = resolve(process.cwd());
const GATE = join(REPO, "scripts", "gates", "exceptions-fresh.mjs");
const RENAME_SYNC = join(REPO, "scripts", "gates", "rename-sync.mjs");
const REGISTRY = join(REPO, "scripts", "gates", "EXCEPTIONS.md");
const CHECK_DEAD_REFS = join(REPO, "skills", "vibe-coding-standards", "templates", "check-dead-refs.sh");

// ── 1. 副本回归守卫 ───────────────────────────────────────────────────────

test("副本回归守卫：门禁不得自持 EXCLUDE 正则副本（必须 import 自 rename-sync.mjs）", () => {
  const gateSrc = readFileSync(GATE, "utf8");
  assert.doesNotMatch(gateSrc, /(?:const|let|var)\s+EXCLUDE_(?:DIR|FILE)_RE\s*=/,
    "exceptions-fresh.mjs 里重新出现了自己定义的 EXCLUDE_DIR_RE / EXCLUDE_FILE_RE——副本回流会再次让两边漂移不可检出");
  assert.match(gateSrc, /import\s*\{[^}]*\bEXCLUDE_DIR_RE\b[^}]*\bEXCLUDE_FILE_RE\b[^}]*\}\s*from\s*["']\.\/rename-sync\.mjs["']/s,
    "exceptions-fresh.mjs 必须从 ./rename-sync.mjs import EXCLUDE_DIR_RE / EXCLUDE_FILE_RE");
  const rsSrc = readFileSync(RENAME_SYNC, "utf8");
  assert.match(rsSrc, /export\s+const\s+EXCLUDE_DIR_RE\s*=/, "rename-sync.mjs 必须导出 EXCLUDE_DIR_RE");
  assert.match(rsSrc, /export\s+const\s+EXCLUDE_FILE_RE\s*=/, "rename-sync.mjs 必须导出 EXCLUDE_FILE_RE");
});

const PARITY_TOKEN = "ZZZ_PARITY_RENAME_TOKEN";

/** 夹具：rename-sync 登记 token 只出现在 skills/ 下（可被 EXCLUDE_DIR_RE 是否含 skills 直接区分）。 */
function makeSkillsTokenFixture() {
  const root = mkdtempSync(join(tmpdir(), "exc-parity-copy-"));
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  mkdirSync(join(root, "skills", "demo"), { recursive: true });
  writeFileSync(join(root, "skills", "demo", "doc.md"), `# 夹具\n\n提到 ${PARITY_TOKEN} 这个词。\n`, "utf8");
  writeFileSync(join(root, "scripts", "gates", "EXCEPTIONS.md"), [
    "# 登记原因：夹具",
    "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
    "# 出处：skills/demo/doc.md:3",
    `except-rename-sync: ${PARITY_TOKEN}`,
  ].join("\n") + "\n", "utf8");
  copyFileSync(GATE, join(root, "scripts", "gates", "exceptions-fresh.mjs"));
  writeFileSync(join(root, "scripts", "gates", "rename-sync.mjs"), readFileSync(RENAME_SYNC, "utf8"), "utf8");
  return root;
}

function runSandboxGate(root) {
  const r = spawnSync(process.execPath, [join(root, "scripts", "gates", "exceptions-fresh.mjs")],
    { cwd: root, encoding: "utf8", timeout: 120_000 });
  return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

test("副本回归守卫（行为）：改 rename-sync.mjs 的 EXCLUDE_DIR_RE ⇒ 门禁对同一夹具的结论必须翻转", () => {
  const root = makeSkillsTokenFixture();
  try {
    const before = runSandboxGate(root);
    assert.equal(before.status, 0, "未变异：token 在 skills/ 下被扫描到 ⇒ 登记承重 ⇒ 门禁必须绿；实际=" + before.out);

    // 变异：消费方不再扫 skills/（issue #188 的复现形态）
    const anchor = "|review-reports)(?:[/";
    const replacement = "|review-reports|skills)(?:[/";
    const rsSrc = readFileSync(RENAME_SYNC, "utf8");
    assert.equal(rsSrc.split(anchor).length - 1, 1, "变异锚点在 rename-sync.mjs 里必须唯一命中");
    const patched = rsSrc.replace(anchor, replacement);
    assert.notEqual(patched, rsSrc, "变异补丁必须真的改掉 EXCLUDE_DIR_RE");
    writeFileSync(join(root, "scripts", "gates", "rename-sync.mjs"), patched, "utf8");

    const after = runSandboxGate(root);
    assert.equal(after.status, 1,
      "rename-sync 的 EXCLUDE_DIR_RE 加 |skills 后门禁必须翻红（EXCLUDE 正则须真来自消费方）；实际=" + after.out);
    assert.match(after.out, /exc\.stale/, "翻红原因应是登记 0 命中（exc.stale）");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 2. 真实登记对账：JS 判据 ↔ 真 check-dead-refs.sh（有例外 / 无例外两态） ──

const realDeadTokens = parseRegistry(readFileSync(REGISTRY, "utf8")).entries
  .filter((e) => e.kind === "dead-refs")
  .map((e) => e.token);

/** 沙箱独立 git 仓（check-dead-refs.sh 用 git rev-parse --show-toplevel 定位 ROOT）。 */
function initSandbox(root, trackedPaths) {
  const init = spawnSync("git", ["init", "-q", "."], { cwd: root, encoding: "utf8" });
  assert.equal(init.status, 0, "沙箱 git init 失败：" + (init.stderr || ""));
  const add = spawnSync("git", ["add", ...trackedPaths], { cwd: root, encoding: "utf8" });
  assert.equal(add.status, 0, "沙箱 git add 失败：" + (add.stderr || ""));
  const ls = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
  const listed = new Set(String(ls.stdout || "").split(/\r?\n/).filter(Boolean));
  for (const p of trackedPaths) {
    assert.ok(listed.has(p), "沙箱 git 未能入库 " + p + "（被 gitignore 挡掉了？）实际入库=" + JSON.stringify([...listed]));
  }
}

function bashDeadRefs(bash, root) {
  const r = spawnSync(bash, ["skills/vibe-coding-standards/templates/check-dead-refs.sh"],
    { cwd: root, encoding: "utf8", timeout: 120_000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const reported = new Set();
  for (const m of out.matchAll(/死引用\s+[^:]+:\d+\s+→\s+`([^`]+)`/g)) reported.add(m[1]);
  return { status: r.status, out, reported };
}

test("对账：真实 except-dead-refs 登记在「无例外 / 有例外」两态下与真 check-dead-refs.sh 结论一致", (t) => {
  assert.ok(realDeadTokens.length >= 1, "EXCEPTIONS.md 里应有 except-dead-refs 登记（当前为 0 则对账无对象）");
  const bash = resolveBash();
  const probe = probeBash(bash);
  if (!probe.ok) {
    t.skip(`本机 Git Bash 不可用，跳过 bash 侧交叉核验：${probe.reason}`);
    return;
  }

  const root = mkdtempSync(join(tmpdir(), "exc-parity-real-"));
  try {
    mkdirSync(join(root, "scripts", "gates"), { recursive: true });
    mkdirSync(join(root, "skills", "vibe-coding-standards", "templates"), { recursive: true });
    copyFileSync(CHECK_DEAD_REFS, join(root, "skills", "vibe-coding-standards", "templates", "check-dead-refs.sh"));
    writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
      dead_refs: { enabled: true, scan_markdown_links: true, link_globs: [], tick_globs: ["AGENTS.md"] },
    }, null, 2), "utf8");

    const trackedPaths = ["scripts/gates/standards.json"];
    // 反引号 token 的首段目录须存在（bash 用磁盘 [ -d ]，JS 用已入库目录口径，两态同形）
    for (const token of realDeadTokens) {
      if (!token.includes("/")) continue;
      const first = token.slice(0, token.indexOf("/"));
      if (first === "." || first === "..") continue;
      mkdirSync(join(root, first), { recursive: true });
      const ph = first + "/keep.md";
      writeFileSync(join(root, ph), "# 占位：让首段目录存在\n", "utf8");
      trackedPaths.push(ph);
    }
    // 规则文件：每条真实登记 token 一行反引号引用（无例外态的「死引用」来源）
    const head = ["# 规则", ""];
    const lines = [...head, ...realDeadTokens.map((tk) => `引用 \`${tk}\`。`)];
    const tokenLine = new Map(realDeadTokens.map((tk, i) => [tk, head.length + i + 1]));
    writeFileSync(join(root, "AGENTS.md"), lines.join("\n") + "\n", "utf8");
    trackedPaths.push("AGENTS.md");
    initSandbox(root, trackedPaths);

    const writeReg = (regLines) =>
      writeFileSync(join(root, "scripts", "gates", "EXCEPTIONS.md"), regLines.join("\n") + "\n", "utf8");

    // JS 侧「无例外」结论：该 token 会被判死引用（refs.total > 0 且 alive 为空）
    const worktree = loadWorktree(root);
    const standards = JSON.parse(readFileSync(join(root, "scripts", "gates", "standards.json"), "utf8"));
    const ctxBases = trackedBasenames(root);
    const locator = repoLocator(root);
    const universe = sampleUniverse(root, worktree);

    // 态 A：无例外
    writeReg(["# 例外（无）"]);
    const bashA = bashDeadRefs(bash, root);
    assert.equal(bashA.status, 1, "无例外态：真脚本应报死引用（exit 1）；输出=" + bashA.out);
    for (const token of realDeadTokens) {
      const refs = deadRefReferences(root, worktree, standards, token, ctxBases, locator, universe);
      const jsDead = refs.total > 0 && refs.alive.length === 0;
      assert.equal(bashA.reported.has(token), jsDead,
        `无例外态 JS 与 bash 结论不一致（token=${token}）：bash 报出=${bashA.reported.has(token)}，JS 判死=${jsDead}；JS hits=${JSON.stringify(refs.hits)}`);
      assert.equal(jsDead, true, `无例外态该真实登记 token 必须被判死引用（JS）；token=${token}`);
    }

    // 态 B：有例外（与真实登记同协议的完整三段注释，声称数与沙箱实测一致：1 文件 / 1 处）
    const regB = [];
    for (const token of realDeadTokens) {
      const refs = deadRefReferences(root, worktree, standards, token, ctxBases, locator, universe);
      regB.push(
        "# 登记原因：夹具——真实登记 token 的沙箱对账",
        `# 命中情况：命中文件 ${refs.fileCount} / 命中处数 ${refs.total}；性质 B：夹具`,
        `# 出处：AGENTS.md:${tokenLine.get(token)}`,
        `except-dead-refs: ${token}`,
      );
    }
    writeReg(regB);
    const bashB = bashDeadRefs(bash, root);
    assert.equal(bashB.status, 0, "有例外态：真脚本应放过该 token（exit 0）；输出=" + bashB.out);
    for (const token of realDeadTokens) {
      assert.ok(!bashB.reported.has(token), `有例外态真脚本不得再报 ${token}；输出=${bashB.out}`);
    }
    const res = checkRegistry(root);
    assert.ok(!res.issues.some((i) => i.code === "exc.dead-refs"),
      "有例外态 JS 侧不得报 exc.dead-refs（与 bash 放过一致）；实际=" + JSON.stringify(res.issues));
    assert.equal(res.ok, true, "有例外态 JS 侧整体应绿（豁免承重）；实际=" + JSON.stringify(res.issues));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
