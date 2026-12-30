// reuse-check: node:test node:assert node:fs node:path node:child_process node:os
// scripts/gates/test/python-stdout-encoding.test.mjs —— issue #195 守卫回归
//   ① 临时夹具：有 print 无 reconfigure 的 py ⇒ 守卫 CLI exit 1（报红）
//   ② 临时夹具：有 print 且有 reconfigure(encoding=...) ⇒ 守卫 CLI exit 0（报绿）
//   ③ 判据边界：注释里的 print 不算；只有 reconfigure(errors=...) 缺 encoding= 仍算违规
//   ④ 位置判据：先 print 后 reconfigure（兜底在首个 print 之后）⇒ 报红，入口级兜底才算绿
//   ⑤ 可执行语义：函数体 print + main() 开头 reconfigure ⇒ 报绿（模块顶层被调用路径已兜底）
//   ⑥ 流覆盖：stderr print 只配 stdout ⇒ 报红；只配 stderr 却打 stdout ⇒ 报红；两路都配才绿
//   夹具一律 mkdtempSync(tmpdir())，finally 里删除，不往仓库留垃圾。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = resolve(process.cwd());
const GATE = join(REPO, "scripts", "gates", "python-stdout-encoding.mjs");

function makeFixture(scriptText) {
  const root = mkdtempSync(join(tmpdir(), "py-stdout-encoding-test-"));
  mkdirSync(join(root, "skills", "demo", "scripts"), { recursive: true });
  writeFileSync(join(root, "skills", "demo", "scripts", "sample.py"), scriptText, "utf8");
  return root;
}

function runGate(root) {
  return spawnSync(process.execPath, [GATE], { cwd: root, encoding: "utf8", timeout: 60_000 });
}

test("有 print 无 reconfigure ⇒ 守卫报红（exit 1）并点名文件:行", () => {
  const root = makeFixture('import sys\nprint("中文报告")\n');
  try {
    const r = runGate(root);
    const out = (r.stdout || "") + (r.stderr || "");
    assert.equal(r.status, 1, out);
    assert.match(out, /skills\/demo\/scripts\/sample\.py:2/);
    assert.match(out, /py\.stdout-encoding/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("有 print 且入口有 reconfigure(encoding=...) ⇒ 守卫报绿（exit 0）", () => {
  const root = makeFixture(
    'import sys\nfor _stream in (sys.stdout, sys.stderr):\n' +
      '    try:\n' +
      '        _stream.reconfigure(encoding="utf-8", errors="replace")\n' +
      '    except (AttributeError, OSError):\n' +
      '        pass\n' +
      'print("中文报告")\n'
  );
  try {
    const r = runGate(root);
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
    assert.match(r.stdout || "", /^PASS /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("判据边界：注释里的 print 不算；reconfigure 缺 encoding= 不算兜底", () => {
  const root = makeFixture(
    'import sys\n# print("只是注释，不该命中")\n' +
      'sys.stdout.reconfigure(errors="replace")\n' +
      'print("真输出")\n'
  );
  try {
    const r = runGate(root);
    const out = (r.stdout || "") + (r.stderr || "");
    assert.equal(r.status, 1, out);
    assert.match(out, /sample\.py:4/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const root2 = makeFixture('import sys\n# print("只是注释")\nprint_me = 1\n');
  try {
    const r = runGate(root2);
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  } finally {
    rmSync(root2, { recursive: true, force: true });
  }
});

test("先 print 后 reconfigure（兜底不在入口）⇒ 守卫报红（exit 1）并点名文件:行", () => {
  const root = makeFixture(
    'import sys\n' +
      'print("中文先打印")\n' +
      'for _stream in (sys.stdout, sys.stderr):\n' +
      '    try:\n' +
      '        _stream.reconfigure(encoding="utf-8", errors="replace")\n' +
      '    except (AttributeError, OSError):\n' +
      '        pass\n'
  );
  try {
    const r = runGate(root);
    const out = (r.stdout || "") + (r.stderr || "");
    assert.equal(r.status, 1, out);
    assert.match(out, /skills\/demo\/scripts\/sample\.py:2/);
    assert.match(out, /py\.stdout-encoding/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("函数体 print + main() 开头 reconfigure ⇒ 守卫报绿（exit 0）", () => {
  const root = makeFixture(
    'import sys\n' +
      '\n' +
      'def helper():\n' +
      '    print("中文辅助")\n' +
      '\n' +
      'def main():\n' +
      '    for _stream in (sys.stdout, sys.stderr):\n' +
      '        try:\n' +
      '            _stream.reconfigure(encoding="utf-8", errors="replace")\n' +
      '        except (AttributeError, OSError):\n' +
      '            pass\n' +
      '    print("中文报告")\n' +
      '    helper()\n' +
      '\n' +
      'if __name__ == "__main__":\n' +
      '    main()\n'
  );
  try {
    const r = runGate(root);
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
    assert.match(r.stdout || "", /^PASS /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("流覆盖：stderr print 只配 stdout ⇒ 红；只配 stderr 却打 stdout ⇒ 红；两路都配才绿", () => {
  const onlyStdout = makeFixture(
    'import sys\n' +
      'sys.stdout.reconfigure(encoding="utf-8")\n' +
      'print("错误", file=sys.stderr)\n'
  );
  try {
    const r = runGate(onlyStdout);
    const out = (r.stdout || "") + (r.stderr || "");
    assert.equal(r.status, 1, out);
    assert.match(out, /skills\/demo\/scripts\/sample\.py:3/);
  } finally {
    rmSync(onlyStdout, { recursive: true, force: true });
  }

  const onlyStderr = makeFixture(
    'import sys\n' +
      'sys.stderr.reconfigure(encoding="utf-8")\n' +
      'print("中文")\n'
  );
  try {
    const r = runGate(onlyStderr);
    const out = (r.stdout || "") + (r.stderr || "");
    assert.equal(r.status, 1, out);
    assert.match(out, /skills\/demo\/scripts\/sample\.py:3/);
  } finally {
    rmSync(onlyStderr, { recursive: true, force: true });
  }

  const both = makeFixture(
    'import sys\n' +
      'for _stream in (sys.stdout, sys.stderr):\n' +
      '    try:\n' +
      '        _stream.reconfigure(encoding="utf-8", errors="replace")\n' +
      '    except Exception:\n' +
      '        pass\n' +
      'print("中文错误", file=sys.stderr)\n'
  );
  try {
    const r = runGate(both);
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
  } finally {
    rmSync(both, { recursive: true, force: true });
  }
});
