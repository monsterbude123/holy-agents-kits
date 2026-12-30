// reuse-check: node:test node:assert node:fs node:path node:child_process node:os
// scripts/gates/test/exceptions-fresh.test.mjs — 门禁例外登记新鲜度门禁的回归守卫
//
// 覆盖四件事：
//   1. 跑前红形态：「登记了但 0 命中」必须让门禁 CLI 非零退出；「有命中且合理」必须 exit 0。
//   2. 判定不能被恒真吃掉：把被测条件改成错值（声称命中数写大 / 出处指向已删文件 /
//      子树内容回到仓内）必须变红。
//   3. 口径不漂移：JS 侧的 dead-refs 判定必须与**真实**的 check-dead-refs.sh 交叉核验
//      ——同一份夹具，沙箱里跑真脚本（有例外 / 无例外两态），断言 JS 判据给出同一结论。
//   4. 机器无关性：例外必要性探针按「仓内已入库」（git ls-files）判，不看本机磁盘——
//      「本机生成、不入库」的凭据路径在磁盘上存在时不得误报「豁免无效」；同一登记在
//      「文件存在 / 不存在」两种机器状态下结论必须一致；token 已入库时**仍**报红
//      （判红能力在）；并做变异注入（探针换回磁盘口径 ⇒ 首个用例必须翻红）。
//   5. 判红能力的变异注入守卫（D6）：凡断言「必须报红」的用例，都配一条变异守卫——
//      hasPath 恒假 / hasDir 恒真 ⇒ 对应用例必须翻红（否则那条用例只是恒真哨兵）。
//   6. 样本集口径（D7）：被扫描的规则文件集合也按「仓内已入库」取——未入库的本地
//      草稿命中 glob 时结论不得改变（同一 commit 在不同机器上结论必须一致）。
//
// 本文件里的 token 一律用合成名（ZZZ_* / .probe/*），不得出现任何真实登记 token ——
// 本文件自身在门禁扫描面上，混进真实 token 会污染命中计数。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveBash, probeBash } from "../../run-bash.mjs";
import { checkRegistry, parseRegistry, deadRefReferences, loadWorktree, trackedBasenames } from "../exceptions-fresh.mjs";

const REPO = resolve(process.cwd());
const GATE = join(REPO, "scripts", "gates", "exceptions-fresh.mjs");
const RENAME_SYNC = join(REPO, "scripts", "gates", "rename-sync.mjs");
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
    // 首段目录必须**已入库**（仓内口径 = git ls-files）：门禁的例外必要性探针按
    // 「仓内已入库内容」定位，不看本机磁盘——真实仓里 .agents/ 是入库的，本沙箱
    // 须同形，否则 JS 侧与真脚本会评的不是同一个状态（真脚本用磁盘的 [ -d ]）。
    writeFileSync(join(root, ".probe", "keep.md"), "# 占位：让 .probe/ 成为仓内已入库目录\n", "utf8");
    const add = spawnSync("git", ["add", ".probe/keep.md", "rules/probe.md", "scripts/gates/standards.json"],
      { cwd: root, encoding: "utf8" });
    assert.equal(add.status, 0, "沙箱 git add 失败");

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

// ── 4. 例外必要性探针的机器无关性（判据不得随本机文件漂移） ─────────────
//
// 背景：except-dead-refs 登记承载的是「本机生成、**不入库**」的路径约定
// （典型 `.agents/.env`）。若「豁免是否还有用」的探针按**本机磁盘**探，同一 commit
// 在「有那个文件」与「没有那个文件」的机器上结论相反 ⇒ 门禁结论随机器漂移。
// 正确口径 = 仓内已入库（git ls-files）：探针要回答的是「没有那个文件的机器上，
// check-dead-refs 会不会判它死引用」。

const LOCAL_PATH = ".probe/local.env";
/** 变异锚点：探针的定位口径选择行（换回磁盘口径即复现旧缺陷）。 */
const LOCATOR_ANCHOR = "const locator = repoLocator(root) || diskLocator(root);";
const LOCATOR_MUTATION = "const locator = diskLocator(root);";

/**
 * 「本机生成、不入库」的凭据路径夹具：独立 git 仓 + 规则文件用反引号引用该 token。
 * @param trackTokenFile token 指向的文件是否**已入库**（git 跟踪）
 */
function makeLocalTokenFixture({ trackTokenFile }) {
  const root = mkdtempSync(join(tmpdir(), "exc-fresh-machine-"));
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  mkdirSync(join(root, "rules"), { recursive: true });
  mkdirSync(join(root, ".probe"), { recursive: true });
  writeFileSync(join(root, "rules", "probe.md"), `# 探针\n\n引用 \`${LOCAL_PATH}\` 这个本机生成、不入库的凭据路径。\n`, "utf8");
  writeFileSync(join(root, ".probe", "keep.md"), "# 占位：让 .probe/ 成为仓内已入库目录\n", "utf8");
  writeFileSync(join(root, ".probe", "local.env"), "SECRET=local-only\n", "utf8");
  writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
    dead_refs: { enabled: true, scan_markdown_links: true, link_globs: ["rules/*.md"], tick_globs: ["rules/*.md"] },
  }, null, 2), "utf8");
  writeRegistry(root, [
    "# 登记原因：夹具——本机生成的凭据文件，由使用者创建、不入库",
    "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
    "# 出处：rules/probe.md:3",
    `except-dead-refs: ${LOCAL_PATH}`,
  ]);
  const init = spawnSync("git", ["init", "-q", "."], { cwd: root, encoding: "utf8" });
  assert.equal(init.status, 0, "沙箱 git init 失败");
  const paths = [".probe/keep.md", "rules/probe.md", "scripts/gates/standards.json", "scripts/gates/EXCEPTIONS.md"];
  if (trackTokenFile) paths.push(LOCAL_PATH);
  const add = spawnSync("git", ["add", ...paths], { cwd: root, encoding: "utf8" });
  assert.equal(add.status, 0, "沙箱 git add 失败");
  return root;
}

test("例外必要性：token 文件在磁盘上存在但未入库 ⇒ 不得报 exc.dead-refs 假红", () => {
  const root = makeLocalTokenFixture({ trackTokenFile: false });
  try {
    assert.ok(existsSync(join(root, LOCAL_PATH)), "夹具前提：文件在磁盘上存在");
    const res = checkRegistry(root);
    assert.ok(!res.issues.some((i) => i.code === "exc.dead-refs"),
      "未入库的本机文件不得让门禁误报「豁免无效」；实际=" + JSON.stringify(res.issues));
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    const r = runGate(root);
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("机器无关性：同一登记在「文件存在」与「文件不存在」两种机器状态下结论一致", () => {
  const withFile = makeLocalTokenFixture({ trackTokenFile: false });
  const withoutFile = makeLocalTokenFixture({ trackTokenFile: false });
  try {
    rmSync(join(withoutFile, ".probe", "local.env"), { force: true });
    const a = checkRegistry(withFile);
    const b = checkRegistry(withoutFile);
    const codesA = a.issues.map((i) => i.code).sort();
    const codesB = b.issues.map((i) => i.code).sort();
    assert.deepEqual(codesA, codesB, "同一 commit 在两种机器状态下结论必须一致");
    assert.ok(!codesA.includes("exc.dead-refs"),
      "两种机器状态都不得报 exc.dead-refs；实际=" + JSON.stringify(codesA));
  } finally {
    rmSync(withFile, { recursive: true, force: true });
    rmSync(withoutFile, { recursive: true, force: true });
  }
});

test("判红能力在：token 已入库 ⇒ 豁免确实用不上 ⇒ 仍报红", () => {
  const root = makeLocalTokenFixture({ trackTokenFile: true });
  try {
    const res = checkRegistry(root);
    assert.ok(res.issues.some((i) => i.code === "exc.dead-refs"),
      "token 已在仓内已入库内容里可定位 ⇒ 必须报红；实际=" + JSON.stringify(res.issues));
    const r = runGate(root);
    assert.equal(r.status, 1, (r.stdout || "") + (r.stderr || ""));
    assert.match((r.stdout || "") + (r.stderr || ""), /exc\.dead-refs/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("变异注入：探针换回磁盘口径 ⇒ 「未入库但文件存在」用例必须翻红（证明用例不是恒真）", () => {
  const root = makeLocalTokenFixture({ trackTokenFile: false });
  try {
    // 未变异：绿
    const before = runGate(root);
    assert.equal(before.status, 0, (before.stdout || "") + (before.stderr || ""));

    // 变异：把仓内口径换回磁盘口径（= 旧缺陷）
    const src = readFileSync(join(REPO, "scripts", "gates", "exceptions-fresh.mjs"), "utf8");
    assert.equal(src.split(LOCATOR_ANCHOR).length - 1, 1, "变异锚点必须唯一命中");
    const patched = src.replace(LOCATOR_ANCHOR, LOCATOR_MUTATION);
    assert.notEqual(patched, src, "变异补丁必须真的改掉探针口径");
    const patchedGate = join(root, "scripts", "gates", "exceptions-fresh.mjs");
    writeFileSync(patchedGate, patched, "utf8");
    // 门禁现在 import ./rename-sync.mjs 取 EXCLUDE 正则（唯一来源）——沙箱须同形
    copyFileSync(RENAME_SYNC, join(root, "scripts", "gates", "rename-sync.mjs"));

    const after = spawnSync(process.execPath, [patchedGate], { cwd: root, encoding: "utf8", timeout: 120_000 });
    assert.equal(after.status, 1,
      "变异后必须翻红（磁盘口径 ⇒ 文件在磁盘上 ⇒ 豁免用不上）；输出=" + (after.stdout || "") + (after.stderr || ""));
    assert.match((after.stdout || "") + (after.stderr || ""), /exc\.dead-refs/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 5. 解析器对三种登记形态的分类 ─────────────────────────────────────────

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

// ── 6. 判红能力的变异注入守卫（D6）+ 样本集口径（D7） ─────────────────────
//
// 背景：已有的「机器无关性」用例只守住了「未入库但文件存在」这一条路径。把
//   hasPath 改成恒假 / hasDir 改成恒真，仓内全部测试仍然全绿 —— 但门禁对
//   「token 已入库 ⇒ 豁免确实用不上」这类判红能力已经没了（假绿）。
// 纪律：凡断言判红能力的用例，都要有对应的变异注入守卫（否则它只是**看起来**
//   有判红能力）。
//
// D7：样本集（被扫描的规则文件集合）也必须按「仓内已入库」取 —— 未入库的本地
//   草稿一旦命中 glob，就能让结论从红翻绿 ⇒ 结论随本机状态漂移。

const HAS_PATH_ANCHOR = "hasPath: (rel) => files.has(rel) || dirs.has(rel),";
const HAS_PATH_MUTATION = "hasPath: () => false,";
const HAS_DIR_ANCHOR = "hasDir: (rel) => dirs.has(rel),";
const HAS_DIR_MUTATION = "hasDir: () => true,";
const UNIVERSE_ANCHOR = "const trackedRelsSet = trackedRels(root);";
const UNIVERSE_MUTATION = "const trackedRelsSet = null;";

/** 在沙箱里跑一份「被变异过的门禁」（源文件改坏 ⇒ 看结论有没有翻）。 */
function runMutatedGate(root, anchor, mutation) {
  const src = readFileSync(GATE, "utf8");
  assert.equal(src.split(anchor).length - 1, 1, "变异锚点必须唯一命中：" + anchor);
  const patched = src.replace(anchor, mutation);
  assert.notEqual(patched, src, "变异补丁必须真的改掉代码");
  const patchedGate = join(root, "scripts", "gates", "exceptions-fresh.mjs");
  writeFileSync(patchedGate, patched, "utf8");
  copyFileSync(RENAME_SYNC, join(root, "scripts", "gates", "rename-sync.mjs"));
  const r = spawnSync(process.execPath, [patchedGate], { cwd: root, encoding: "utf8", timeout: 120_000 });
  return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

/**
 * 沙箱 git 仓：init + 只入库指定路径（未列入的一律留作「未入库草稿」）。
 * 入库结果当场核对：git 的全局 excludesFile 可能把某个路径挡掉 —— 那样夹具
 * 就不是「本以为入库了」，测试会因前提不成立而变成假绿。
 */
function initSandboxRepo(root, trackedPaths) {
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

const LINK_TOKEN = "../docs/target.md";

/**
 * LINK 形态夹具：token 是 markdown 链接目标，指向**仓内已入库**的文档。
 * 为什么单独造一个 LINK 形态：TICK 形态还有「git 里存在同名路径」这条兜底，
 * hasPath 恒假时它仍会判活 ⇒ TICK 用例抓不住那个变异；LINK 形态没有兜底。
 */
function makeLinkTokenFixture() {
  const root = mkdtempSync(join(tmpdir(), "exc-fresh-link-"));
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  mkdirSync(join(root, "rules"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "rules", "probe.md"), `# 探针\n\n链接 [目标](${LINK_TOKEN}) 到仓内已入库的文档。\n`, "utf8");
  writeFileSync(join(root, "docs", "target.md"), "# 目标文档\n", "utf8");
  writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
    dead_refs: { enabled: true, scan_markdown_links: true, link_globs: ["rules/*.md"], tick_globs: [] },
  }, null, 2), "utf8");
  writeRegistry(root, [
    "# 登记原因：夹具——LINK 形态的 token",
    "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
    "# 出处：rules/probe.md:3",
    `except-dead-refs: ${LINK_TOKEN}`,
  ]);
  initSandboxRepo(root, ["docs/target.md", "rules/probe.md", "scripts/gates/standards.json", "scripts/gates/EXCEPTIONS.md"]);
  return root;
}

test("判红能力在（LINK 形态）：token 在仓内已入库内容里可定位 ⇒ 豁免确实用不上 ⇒ 必须报红", () => {
  const root = makeLinkTokenFixture();
  try {
    const res = checkRegistry(root);
    assert.ok(res.issues.some((i) => i.code === "exc.dead-refs"),
      "LINK 形态的 token 已入库 ⇒ 必须报红（豁免用不上）；实际=" + JSON.stringify(res.issues));
    const r = runGate(root);
    assert.equal(r.status, 1, (r.stdout || "") + (r.stderr || ""));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("变异注入：hasPath 恒假 ⇒ 「LINK 形态已入库」用例必须翻红（证明它不是恒真哨兵）", () => {
  const root = makeLinkTokenFixture();
  try {
    const before = checkRegistry(root);
    assert.ok(before.issues.some((i) => i.code === "exc.dead-refs"), "前置：未变异时必须报红");
    const after = runMutatedGate(root, HAS_PATH_ANCHOR, HAS_PATH_MUTATION);
    assert.equal(after.status, 0,
      "hasPath 恒假 ⇒ 上面那条用例必须翻红（门禁不再报红 = 判红能力已丢）；输出=" + after.out);
    assert.doesNotMatch(after.out, /exc\.dead-refs/, "变异后不该再报 exc.dead-refs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const DIR_MISS_TOKEN = "nosuchdir/local.env";

/** TICK 形态夹具：token 的首段不是仓内目录 ⇒ 按 judge_token 规则不判死引用。 */
function makeDirMissFixture() {
  const root = mkdtempSync(join(tmpdir(), "exc-fresh-dirmiss-"));
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  mkdirSync(join(root, "rules"), { recursive: true });
  writeFileSync(join(root, "rules", "probe.md"), `# 探针\n\n引用 \`${DIR_MISS_TOKEN}\` 这个路径。\n`, "utf8");
  writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
    dead_refs: { enabled: true, scan_markdown_links: true, link_globs: [], tick_globs: ["rules/*.md"] },
  }, null, 2), "utf8");
  writeRegistry(root, [
    "# 登记原因：夹具——token 首段不是仓内目录",
    "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
    "# 出处：rules/probe.md:3",
    `except-dead-refs: ${DIR_MISS_TOKEN}`,
  ]);
  initSandboxRepo(root, ["rules/probe.md", "scripts/gates/standards.json", "scripts/gates/EXCEPTIONS.md"]);
  return root;
}

test("判红能力在（TICK 形态）：token 首段不是仓内目录 ⇒ 不判死引用 ⇒ 登记失效报红（exc.dead-refs）", () => {
  const root = makeDirMissFixture();
  try {
    const res = checkRegistry(root);
    assert.ok(res.issues.some((i) => i.code === "exc.dead-refs"),
      "首段不是仓内目录 ⇒ 该 token 不判死引用 ⇒ 登记 0 命中 ⇒ 必须报红；实际=" + JSON.stringify(res.issues));
    const r = runGate(root);
    assert.equal(r.status, 1, (r.stdout || "") + (r.stderr || ""));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("变异注入：hasDir 恒真 ⇒ 「首段不是目录」用例必须翻红（证明它不是恒真哨兵）", () => {
  const root = makeDirMissFixture();
  try {
    const before = checkRegistry(root);
    assert.ok(before.issues.some((i) => i.code === "exc.dead-refs"), "前置：未变异时必须报红");
    const after = runMutatedGate(root, HAS_DIR_ANCHOR, HAS_DIR_MUTATION);
    assert.equal(after.status, 0,
      "hasDir 恒真 ⇒ 上面那条用例必须翻红（token 被当成可定位 ⇒ 登记看起来还承重）；输出=" + after.out);
    assert.doesNotMatch(after.out, /exc\.dead-refs/, "变异后不该再报 exc.dead-refs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const UNTRACKED_REF_TOKEN = "rules/local.env";

/**
 * 样本集口径夹具：登记 token 的**唯一引用**在一个**未入库**的本地草稿里。
 * 仓内已入库的文件（rules/tracked.md）不含该 token。
 */
function makeUntrackedRefFixture() {
  const root = mkdtempSync(join(tmpdir(), "exc-fresh-sample-"));
  mkdirSync(join(root, "scripts", "gates"), { recursive: true });
  mkdirSync(join(root, "rules"), { recursive: true });
  writeFileSync(join(root, "rules", "tracked.md"), "# 已入库的规则文件（不含登记 token）\n", "utf8");
  writeFileSync(join(root, "rules", "local.md"), `# 本地草稿（未入库）\n\n引用 \`${UNTRACKED_REF_TOKEN}\`。\n`, "utf8");
  writeFileSync(join(root, "scripts", "gates", "standards.json"), JSON.stringify({
    dead_refs: { enabled: true, scan_markdown_links: true, link_globs: [], tick_globs: ["rules/*.md"] },
  }, null, 2), "utf8");
  writeRegistry(root, [
    "# 登记原因：夹具——引用只出现在未入库的本地草稿里",
    "# 命中情况：命中文件 1 / 命中处数 1；性质 B：夹具",
    "# 出处：rules/tracked.md:1",
    `except-dead-refs: ${UNTRACKED_REF_TOKEN}`,
  ]);
  // 注意：rules/local.md 故意**不入库**
  initSandboxRepo(root, ["rules/tracked.md", "scripts/gates/standards.json", "scripts/gates/EXCEPTIONS.md"]);
  return root;
}

test("样本集口径（D7）：未入库的本地草稿命中 glob ⇒ 不得改变结论（结论只认仓内事实）", () => {
  const withDraft = makeUntrackedRefFixture();
  const withoutDraft = makeUntrackedRefFixture();
  try {
    rmSync(join(withoutDraft, "rules", "local.md"), { force: true });
    const a = checkRegistry(withDraft); // 有未入库草稿
    const b = checkRegistry(withoutDraft); // 没有草稿
    const codesA = a.issues.map((i) => i.code).sort();
    const codesB = b.issues.map((i) => i.code).sort();
    assert.deepEqual(codesA, codesB, "同一 commit 在「有没有未入库草稿」两种状态下结论必须一致");
    assert.ok(codesA.includes("exc.dead-refs"),
      "草稿里的引用不进样本集 ⇒ 登记在仓内无命中 ⇒ 报红（exc.dead-refs）；实际=" + JSON.stringify(codesA));
    const r = runGate(withDraft);
    assert.equal(r.status, 1, (r.stdout || "") + (r.stderr || ""));
  } finally {
    rmSync(withDraft, { recursive: true, force: true });
    rmSync(withoutDraft, { recursive: true, force: true });
  }
});

test("变异注入：样本集退回磁盘口径 ⇒ 「未入库草稿不得改变结论」用例必须翻红", () => {
  const root = makeUntrackedRefFixture();
  try {
    const before = checkRegistry(root);
    assert.ok(before.issues.some((i) => i.code === "exc.dead-refs"), "前置：未变异时必须报红");
    const after = runMutatedGate(root, UNIVERSE_ANCHOR, UNIVERSE_MUTATION);
    assert.equal(after.status, 0,
      "样本集退回磁盘口径 ⇒ 未入库草稿被扫到 ⇒ 结论翻转（该用例必须翻红）；输出=" + after.out);
    assert.doesNotMatch(after.out, /exc\.dead-refs/, "变异后不该再报 exc.dead-refs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
