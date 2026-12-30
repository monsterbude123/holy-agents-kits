// reuse-check: node:test node:assert node:fs node:path node:child_process node:os
// 门禁回归：gate-import-env（scripts/gates/import-env-guard.mjs，issue #194）。
// 覆盖：旧形态（导入期经 helper 写 os.environ）必报 / 修后形态不报 /
// 直接顶层写必报 / main() 内写不报 / CLI exit 0·1·2 与 FAIL 输出格式。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { scanPythonSource, checkTree } from "../import-env-guard.mjs";

const GATE = resolve("scripts/gates/import-env-guard.mjs");
const REPO_ROOT = process.cwd();

const OLD_SHAPE = [
  "from pathlib import Path",
  "import os",
  "def load_env_file(path):",
  '    os.environ.setdefault("A", "1")',
  "_dir = Path.cwd()",
  "while True:",
  '    load_env_file(_dir / ".agents" / ".env")',
  "    break",
  'load_env_file(Path("x"))',
].join("\n");

const FIXED_SHAPE = [
  "from pathlib import Path",
  "import os",
  "def load_env_file(path):",
  '    os.environ.setdefault("A", "1")',
  "def _load_env():",
  "    _dir = Path.cwd()",
  "    while True:",
  '        load_env_file(_dir / ".agents" / ".env")',
  "        break",
  "def main():",
  "    _load_env()",
  '    return os.environ.get("A")',
  'if __name__ == "__main__":',
  "    main()",
].join("\n");

test("旧形态（导入期 while 循环调 load_env_file）必报", () => {
  const hits = scanPythonSource("skills/x/scripts/distill.py", OLD_SHAPE);
  assert.ok(hits.length >= 2, JSON.stringify(hits));
  assert.ok(hits.every((h) => h.code === "gate-import-env.via-helper"));
  assert.ok(hits.some((h) => h.line === 7));
});

test("修后形态（main() 内按需加载 + __main__ 守卫）不报", () => {
  assert.deepEqual(scanPythonSource("skills/x/scripts/distill.py", FIXED_SHAPE), []);
});

test("顶层直接写 os.environ 三种形态必报；函数内 / main() 内不报", () => {
  const direct = [
    'import os; os.environ.setdefault("A", "1")',
    "import os",
    'os.environ.update({"A": "1"})',
    'os.environ["A"] = "1"',
  ].join("\n");
  const hits = scanPythonSource("skills/x/scripts/bad.py", direct);
  assert.equal(hits.length, 3, JSON.stringify(hits));
  assert.ok(hits.every((h) => h.code === "gate-import-env.direct"));

  const inFn = [
    "import os",
    "def main():",
    '    os.environ.setdefault("A", "1")',
    "def f():",
    "    return 1",
  ].join("\n");
  assert.deepEqual(scanPythonSource("skills/x/scripts/ok.py", inFn), []);
});

test("仓内 distill.py 当前形态静态扫描为 0 命中（门禁自证不误报）", () => {
  const text = readFileSync(join(REPO_ROOT, "skills/kb-distill/scripts/distill.py"), "utf8");
  assert.deepEqual(scanPythonSource("skills/kb-distill/scripts/distill.py", text), []);
});

test("checkTree + CLI：坏夹具 exit 1 且 FAIL 输出带 file:line；好夹具 exit 0；坏参数 exit 2", () => {
  const root = mkdtempSync(join(tmpdir(), "import-env-guard-"));
  try {
    mkdirSync(join(root, "skills", "demo", "scripts"), { recursive: true });
    writeFileSync(join(root, "skills", "demo", "scripts", "bad.py"), OLD_SHAPE, "utf8");
    const res = checkTree(root);
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.file === "skills/demo/scripts/bad.py"));

    const bad = spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8" });
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /违规 gate-import-env/);
    assert.match(bad.stderr, /skills\/demo\/scripts\/bad\.py:\d+\s+\[gate-import-env\./);

    writeFileSync(join(root, "skills", "demo", "scripts", "bad.py"), FIXED_SHAPE, "utf8");
    const good = spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8" });
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /PASS gate-import-env/);

    const usage = spawnSync(process.execPath, [GATE, "--nope"], { cwd: root, encoding: "utf8" });
    assert.equal(usage.status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI 在当前仓根跑 = exit 0（无未登记导入期写 os.environ）", () => {
  const r = spawnSync(process.execPath, [GATE], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PASS gate-import-env/);
});
