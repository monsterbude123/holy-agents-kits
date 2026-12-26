// reuse-check: node:test node:assert node:fs node:path node:child_process node:os
// scripts/gates/test/exceptions-fresh.test.mjs — 门禁例外登记新鲜度门禁的回归守卫
//
// 覆盖三件事：
//   1. 跑前红形态：「登记了但 0 命中」必须让门禁 CLI 非零退出；「有命中且合理」必须 exit 0。
//   2. 判定不能被恒真吃掉：把被测条件改成错值（声称命中数写大 / 出处指向已删文件 /
//      子树内容回到仓内）必须变红。
//   3. 口径不漂移：JS 侧的 dead-refs 判定必须与**真实**的 check-dead-refs.sh 交叉核验
//      ——同一份夹具，沙箱里跑真脚本（有例外 / 无例外两态），断言 JS 判据给出同一结论。
//
// 本文件里的 token 一律用合成名（ZZZ_* / .probe/*），不得出现任何真实登记 token ——
// 本文件自身在门禁扫描面上，混进真实 token 会污染命中计数。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveBash, probeBash } from "../../run-bash.mjs";
import { checkRegistry, parseRegistry, deadRefReferences, loadWorktree, trackedBasenames } from "../exceptions-fresh.mjs";

const REPO = resolve(process.cwd());
const GATE = join(REPO, "scripts", "gates", "exceptions-fresh.mjs");
const LIVE = "ZZZ_PROBE_LIVE_TOKEN";
const DEAD = "ZZZ_PROBE_DEAD_TOKEN";
const DEAD_PATH = ".probe/missing.env";

function writeRegistry(root, lines) {
  const p = join(root, "scripts", "gates", "EXCEPTIONS.md");
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  writeFileSync(p, lines.join("\n") + "\n", "utf8");
}

/** 最小可跑夹具：docs/live.md 带活 token、docs/plain.md 不带任何登记 token。 */
function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), "exc-fresh-test-"));
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  writeFileSync(join(root, "docs", "live.md"), `# 活文档\n\n提到 ${LIVE} 这个标识符。\n`, "utf8");
  writeFileSync(join(root, "docs", "plain.md"), "# 普通文档\n\n没有登记 token。\n", "utf8");
  writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
    dead_refs: { enabled: true, scan_markdown_links: true, link_globs: ["docs/*.md"], tick_globs: ["docs/*.md"] },
  }, null, 2), "utf8");
  return root;
}

function runGate(root) {
  return spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8", timeout: 120_000 });
}

// ── 1. 跑前红 / 跑后绿：CLI 退出码契约 ───────────────────────────────────

test("0 命中的登记 ⇒ 门禁 CLI 非零退出（跑前红形态）", () => {
  const root = makeFixture();
  try {
    writeRegistry(root, [
      "# 登记原因：夹具——登记了一个仓内已消失的 token",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/plain.md:1",
      `except-rename-sync: ${DEAD}`,
    ]);
    const r = runGate(root);
    assert.notEqual(r.status, 0, "0 命中的登记必须让门禁报红");
    assert.equal(r.status, 1);
    assert.match((r.stdout || "") + (r.stderr || ""), /exc\.stale/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("有命中且合理的登记 ⇒ 门禁 CLI exit 0（跑后绿形态）", () => {
  const root = makeFixture();
  try {
    writeRegistry(root, [
      "# 登记原因：夹具——登记了一个仓内在用的 token",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/live.md:3",
      `except-rename-sync: ${LIVE}`,
    ]);
    const r = runGate(root);
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("内建自测 ⇒ exit 0（--self-test 形态）", () => {
  const r = spawnSync(process.execPath, [GATE, "--self-test"], { cwd: REPO, encoding: "utf8", timeout: 120_000 });
  assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  assert.match(r.stdout || "", /self-test: \d+\/\d+ 通过/);
});

// ── 2. 变异注入：被测条件改成错值必须变红（哨兵不许被恒真吃掉） ──────────

test("变异注入：登记声称的命中数大于实测 ⇒ 必须红（exc.drift）", () => {
  const root = makeFixture();
  try {
    writeRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 7 / 命中处数 7；性质 B：夹具",
      "# 出处：docs/live.md:3",
      `except-rename-sync: ${LIVE}`,
    ]);
    const r = checkRegistry(root);
    assert.ok(r.issues.some((i) => i.code === "exc.drift"), "声称数大于实测必须报红");
    assert.equal(r.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("变异注入：出处指向已删文件 ⇒ 必须红（exc.source）", () => {
  const root = makeFixture();
  try {
    writeRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：docs/deleted-long-ago.md:3",
      `except-rename-sync: ${LIVE}`,
    ]);
    const r = checkRegistry(root);
    assert.ok(r.issues.some((i) => i.code === "exc.source"), "出处文件已删必须报红");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("变异注入：迁移子树内容回到仓内 ⇒ 必须红（exc.migrated）", () => {
  const root = makeFixture();
  try {
    mkdirSync(join(root, "docs", "mig"), { recursive: true });
    writeFileSync(join(root, "docs", "mig", "live.md"), "# 回来了\n\n内容。\n", "utf8");
    writeRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：指针文件 1 / 迁移内容文件 0；性质 B：夹具",
      "# 出处：docs/mig/README.md:1",
      "migrated-subtree: docs/mig -> 本仓 git 历史档案",
    ]);
    const r = checkRegistry(root);
    assert.ok(r.issues.some((i) => i.code === "exc.migrated"), "子树内容回仓必须报红");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("变异注入：登记缺三段注释 ⇒ 必须红（exc.format）", () => {
  const root = makeFixture();
  try {
    writeRegistry(root, [`except-rename-sync: ${LIVE}`]);
    const r = checkRegistry(root);
    const codes = new Set(r.issues.map((i) => i.code));
    assert.ok(codes.has("exc.format"), "缺注释段必须报红");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("变异注入：登记表为空 ⇒ 必须红（exc.empty）", () => {
  const root = makeFixture();
  try {
    writeRegistry(root, ["# 只有注释，没有登记"]);
    const r = checkRegistry(root);
    assert.ok(r.issues.some((i) => i.code === "exc.empty"), "空登记表必须报红");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 3. 口径交叉核验：JS 判据 ↔ 真实 check-dead-refs.sh ───────────────────

test("交叉核验：JS 判据与真实 check-dead-refs.sh 给出同一结论", () => {
  const bash = resolveBash();
  const probe = probeBash(bash);
  assert.ok(probe.ok, `Git Bash 不可用，无法做口径交叉核验：${probe.reason}`);

  const root = mkdtempSync(join(tmpdir(), "exc-fresh-bash-"));
  try {
    // 沙箱必须是独立 git 根：check-dead-refs.sh 用 `git rev-parse --show-toplevel` 定位
    // ROOT，若沙箱落在本仓内部，它会读到本仓的真实登记表（例外还在 → 永远绿灯，测不出东西）。
    const init = spawnSync("git", ["init", "-q", "."], { cwd: root, encoding: "utf8" });
    assert.equal(init.status, 0, "沙箱 git init 失败");

    mkdirSync(join(root, "scripts", "gates"), { recursive: true });
    mkdirSync(join(root, "skills", "vibe-coding-standards", "templates"), { recursive: true });
    mkdirSync(join(root, "rules"), { recursive: true });
    mkdirSync(join(root, ".probe"), { recursive: true }); // 反引号 token 的首段目录须存在（与真实仓 .agents 同理）
    copyFileSync(join(REPO, "skills", "vibe-coding-standards", "templates", "check-dead-refs.sh"),
      join(root, "skills", "vibe-coding-standards", "templates", "check-dead-refs.sh"));
    writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
      dead_refs: { enabled: true, scan_markdown_links: true, link_globs: ["rules/*.md"], tick_globs: ["rules/*.md"] },
    }, null, 2), "utf8");
    writeFileSync(join(root, "rules", "probe.md"), `# 探针\n\n引用 \`${DEAD_PATH}\` 这个仓内定位不到的路径。\n`, "utf8");

    const regBlock = [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：rules/probe.md:3",
      `except-dead-refs: ${DEAD_PATH}`,
    ];

    // 变体 A：登记表里**没有**该例外 ⇒ 真脚本应当报出它（豁免承重）
    writeRegistry(root, ["# 无该例外"]);
    const runA = spawnSync(bash, ["skills/vibe-coding-standards/templates/check-dead-refs.sh"],
      { cwd: root, encoding: "utf8", timeout: 120_000 });
    const outA = (runA.stdout || "") + (runA.stderr || "");
    assert.match(outA, new RegExp(DEAD_PATH.replace(/\./g, "\\.")), "真脚本在无例外时必须报出该死引用");

    // 变体 B：登记表里**有**该例外 ⇒ 真脚本应当放过它
    writeRegistry(root, regBlock);
    const runB = spawnSync(bash, ["skills/vibe-coding-standards/templates/check-dead-refs.sh"],
      { cwd: root, encoding: "utf8", timeout: 120_000 });
    const outB = (runB.stdout || "") + (runB.stderr || "");
    assert.doesNotMatch(outB, new RegExp(DEAD_PATH.replace(/\./g, "\\.")), "真脚本在有例外时必须放过它");

    // JS 侧：同样条件下必须得出同一结论（豁免承重 ⇒ 判定为「有效例外」）
    const res = checkRegistry(root);
    assert.ok(!res.issues.some((i) => i.code === "exc.dead-refs"),
      "JS 判据必须与真脚本一致：豁免承重时不得报 exc.dead-refs；实际=" + JSON.stringify(res.issues));

    // 反向：把例外登记指向一个仓内**无引用**的 token ⇒ JS 必须报红（豁免无效）
    writeRegistry(root, [
      "# 登记原因：夹具",
      "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
      "# 出处：rules/probe.md:3",
      "except-dead-refs: .probe/never-referenced.env",
    ]);
    const res2 = checkRegistry(root);
    assert.ok(res2.issues.some((i) => i.code === "exc.dead-refs"),
      "仓内无引用的 dead-refs 豁免必须报红");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("交叉核验：解析器对三种登记形态的分类正确", () => {
  const text = [
    "# 登记原因：x",
    "# 命中情况：命中文件 1 / 命中处数 1；性质 B：y",
    "# 出处：a/b.md:1",
    "except-rename-sync: AAA_TOKEN",
    "# 登记原因：x",
    "# 命中情况：命中文件 1 / 命中处数 1；性质 B：y",
    "# 出处：a/b.md:1",
    "except-dead-refs: .a/b",
    "# 登记原因：x",
    "# 命中情况：指针文件 1 / 迁移内容文件 0；性质 B：y",
    "# 出处：a/README.md:1",
    "migrated-subtree: a/b -> 外迁至本仓 git 历史档案",
    "# 注释行不是登记",
  ].join("\n");
  const { entries } = parseRegistry(text);
  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map((e) => e.kind), ["rename-sync", "dead-refs", "migrated-subtree"]);
  assert.equal(entries[0].token, "AAA_TOKEN");
  assert.equal(entries[1].token, ".a/b");
  assert.equal(entries[2].path, "a/b");
  assert.equal(entries[2].target, "外迁至本仓 git 历史档案");
  for (const e of entries) {
    assert.ok(e.hasReason && e.hasHits && e.hasSources, "三段注释必须被解析出来");
    assert.ok(e.sources.length >= 1);
  }
});
