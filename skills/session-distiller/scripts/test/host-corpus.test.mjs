// reuse-check: skills/session-distiller/scripts/host_corpus.py
// host_corpus.py 的黑盒用例（session-distiller 配套）。
//
// 复用说明：本文件不实现探测逻辑，只驱动既有脚本 `scripts/host_corpus.py` 的 CLI
//（退出码 + stdout JSON）——判据在脚本里，断言在用例里。
//
// 为什么用黑盒：这条链的判据是「探测不到必须明确报错、不许静默回退」，
// 它只能从**进程退出码 + 错误文案**上看出来（内部函数返回什么不重要）。
//
// 恒真防护：每个用例开头都先断言脚本存在（脚本缺失时「报错退出」会假绿）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(SKILL_DIR, 'scripts', 'host_corpus.py');

// 造一个 schema 合的库（session/message/part 齐）——直接调 python 的 sqlite3，不引第三方依赖
const MAKE_DB = [
  'import sqlite3,os,sys',
  'p=sys.argv[1]',
  'os.makedirs(os.path.dirname(p),exist_ok=True)',
  'c=sqlite3.connect(p)',
  '[c.execute("create table if not exists %s (id text primary key, time_updated integer)"%t) for t in ("session","message","part")]',
  'c.commit()',
  'c.close()',
].join(';');

// 新代表三表（session_v2/session_message/session_part）——独立审查缺陷③：
// 只认老表会把新代库判成「不是语料真源」，而 worker 正文恰恰在新表里。
const MAKE_DB_NEW = [
  'import sqlite3,os,sys',
  'p=sys.argv[1]',
  'os.makedirs(os.path.dirname(p),exist_ok=True)',
  'c=sqlite3.connect(p)',
  '[c.execute("create table if not exists %s (id text primary key, time_updated integer)"%t) for t in ("session_v2","session_message","session_part")]',
  'c.commit()',
  'c.close()',
].join(';');

function makeDb(dbPath) {
  const r = spawnSync('python', ['-c', MAKE_DB, dbPath], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, `造夹具库失败：${r.stderr}`);
}

function makeDbNew(dbPath) {
  const r = spawnSync('python', ['-c', MAKE_DB_NEW, dbPath], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, `造新代夹具库失败：${r.stderr}`);
}

function mustHaveScript() {
  assert.ok(existsSync(SCRIPT), `host_corpus.py 不存在（路径：${SCRIPT}）——报错退出码会假绿`);
}

function run(args, timeout = 120_000) {
  const r = spawnSync('python', [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  let payload = {};
  const lines = String(r.stdout || '').trim().split('\n').filter((x) => x.trim());
  if (lines.length) {
    try {
      payload = JSON.parse(lines[lines.length - 1]);
    } catch {
      payload = { _raw: lines[lines.length - 1] };
    }
  }
  return { code: r.status, payload, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}

test('脚本存在且自检通过（先红后绿的正向锚点）', () => {
  mustHaveScript();
  const r = run(['--self-test']);
  assert.equal(r.code, 0, `自检未通过：${r.stdout}${r.stderr}`);
});

test('红：显式给的库不可用 ⇒ 退出码 2 + 明确报错（不静默回退到别的库）', () => {
  mustHaveScript();
  const r = run(['--db', 'definitely-not-a-db.sqlite']);
  assert.equal(r.code, 2, `探测不到必须退出 2（实际 ${r.code}）：${r.stdout}${r.stderr}`);
  assert.equal(r.payload.ok, false);
  assert.ok(r.payload.error, '必须给错误文案（不许静默）');
  assert.ok(r.payload.error.includes('definitely-not-a-db.sqlite'), '错误文案必须点名那个路径');
  assert.ok(!r.payload.path, '失败时不得回退并给出一个别的库路径');
});

test('红：指定宿主但该宿主不可用 ⇒ 退出码 2 + 文案声明不回退', () => {
  mustHaveScript();
  // --db 指向不存在的库 + --host 指定 ⇒ 仍按显式路径失败（不回退到候选库）
  const r = run(['--host', 'zcode', '--db', 'definitely-not-a-db.sqlite']);
  assert.equal(r.code, 2, `探测不到必须退出 2（实际 ${r.code}）：${r.stdout}${r.stderr}`);
  assert.ok(r.payload.error, '必须给错误文案');
  assert.ok(!r.payload.path, '失败时不得回退并给出一个别的库路径');
});

test('绿：探测到真源时输出一行 JSON（含宿主名与探测依据）', () => {
  mustHaveScript();
  const r = run([]);
  if (r.code === 2) {
    // 本机没有会话库 ⇒ 允许「探测不到」，但必须是明确报错而不是别的形态
    assert.equal(r.payload.ok, false, '探测不到时 ok 必须是 false');
    assert.ok(r.payload.error, '探测不到必须有错误文案');
    return;
  }
  assert.equal(r.code, 0, `探测到时应 exit 0：${r.stdout}${r.stderr}`);
  assert.equal(r.payload.ok, true);
  assert.ok(['opencode', 'zcode'].includes(r.payload.host), `宿主名异常：${r.payload.host}`);
  assert.ok(r.payload.path, '必须给出真源路径');
  assert.ok(r.payload.reason, '必须给出探测依据（为什么认定它是真源）');
});

test('红：指定宿主不可用 ⇒ 报错且声明不回退（哪怕同一台机器上有别的宿主可用）', () => {
  mustHaveScript();
  // 离线夹具：临时 HOME 里只有 opencode 形态的库；要求只认 zcode ⇒ 必须报错，不许拿 opencode 顶
  const home = mkdtempSync(join(tmpdir(), 'host-corpus-home-'));
  makeDb(join(home, '.local', 'share', 'opencode', 'opencode.db'));
  const r = run(['--home', home, '--host', 'zcode']);
  assert.equal(r.code, 2, `指定宿主不可用必须退出 2（实际 ${r.code}）：${r.stdout}${r.stderr}`);
  assert.ok(r.payload.error, '必须给错误文案');
  assert.ok(r.payload.error.includes('不回退'), `错误文案必须声明不回退：${r.payload.error}`);
  assert.ok(r.payload.error.includes('zcode'), `错误文案必须点名那个宿主：${r.payload.error}`);
  assert.ok(!r.payload.path, '失败时不得回退并给出一个别的库路径');
});

test('绿：--home 指向的探测根目录里只有一个库 ⇒ 自动探测取它（不写死路径）', () => {
  mustHaveScript();
  const home = mkdtempSync(join(tmpdir(), 'host-corpus-home-'));
  const db = join(home, '.local', 'share', 'opencode', 'opencode.db');
  makeDb(db);
  const r = run(['--home', home]);
  assert.equal(r.code, 0, `探测到时应 exit 0：${r.stdout}${r.stderr}`);
  assert.equal(r.payload.ok, true);
  assert.equal(r.payload.host, 'opencode');
  assert.equal(r.payload.path, db, '必须取到夹具里那个库（不是本机真库）');
  assert.equal(r.payload.selected_by, 'auto', '必须是自动探测选中的');
});

test('红：--home 指向的空目录 ⇒ 探测不到 ⇒ 退出 2 + 明确报错（不静默回退到本机真库）', () => {
  mustHaveScript();
  const home = mkdtempSync(join(tmpdir(), 'host-corpus-home-'));
  const r = run(['--home', home]);
  assert.equal(r.code, 2, `探测不到必须退出 2（实际 ${r.code}）：${r.stdout}${r.stderr}`);
  assert.equal(r.payload.ok, false);
  assert.ok(r.payload.error, '必须给错误文案');
  assert.ok(r.payload.error.includes('未探测到'), `错误文案必须说「未探测到」：${r.payload.error}`);
  assert.ok(!r.payload.path, '失败时不得回退并给出一个别的库路径');
});

// 独立审查缺陷③：worker 对话正文在新代表（session_message/session_part），
// 老表只覆盖老代 session。schema 判定只认老表 ⇒ 新代库被判「不是语料真源」
// ⇒ 「有语料才算命中」永远不成立 ⇒ 假红。这条用例锁住「两代表任一齐即算真源」。
test('绿：新代表三表（session_v2/session_message/session_part）也算语料真源（缺陷③防回潮）', () => {
  mustHaveScript();
  const home = mkdtempSync(join(tmpdir(), 'host-corpus-home-'));
  const db = join(home, '.local', 'share', 'opencode', 'opencode.db');
  makeDbNew(db);
  const r = run(['--home', home]);
  assert.equal(r.code, 0, `新代表库必须被认成真源（缺陷③回潮形态：${r.code}）：${r.stdout}${r.stderr}`);
  assert.equal(r.payload.ok, true);
  assert.equal(r.payload.host, 'opencode');
  assert.equal(r.payload.path, db, '必须取到夹具里那个库');
  assert.deepEqual(r.payload.schema_tables,
    ['session_v2', 'session_message', 'session_part'],
    `schema 判定依据必须点名新代表三表：${JSON.stringify(r.payload.schema_tables)}`);
});
