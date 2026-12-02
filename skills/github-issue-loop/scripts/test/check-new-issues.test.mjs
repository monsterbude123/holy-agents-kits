import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'check-new-issues.mjs');
const execFileP = promisify(execFile);

// 夹具：2 个真 issue + 1 个 PR（接口混含 PR，脚本必须剔除）
const ISSUES = [
  { number: 501, title: 'A', state: 'open', html_url: 'u1', updated_at: 't1', body: 'body A' },
  { number: 502, title: 'PR', state: 'open', html_url: 'u2', updated_at: 't2', body: '', pull_request: { url: 'pr' } },
  { number: 503, title: 'B', state: 'open', html_url: 'u3', updated_at: 't3', body: 'body B' },
];

async function mockServer(payload, status = 200) {
  const server = createServer((req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

function baseEnv(base) {
  // GH_ISSUE_LOOP_REPO 显式给定 → 脚本不触碰 git，测试可跑在非仓库临时目录
  return { ...process.env, GITHUB_API_URL: base, GH_ISSUE_LOOP_REPO: 'acme/widgets', GH_ISSUE_LOOP_RETRY_MS: '10' };
}

// 必须异步 execFile：mock 就在本测试进程里，同步 spawn 会阻塞事件循环，
// mock 无法响应 → 子进程等响应、父进程等子进程，经典死锁。
async function run(workdir, args, env) {
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [SCRIPT, ...args], {
      cwd: workdir,
      env,
      timeout: 20_000,
      killSignal: 'SIGKILL',
      maxBuffer: 1 << 20,
    });
    return { code: 0, stdout, stderr };
  } catch (e) {
    return { code: e.code ?? -1, stdout: e.stdout || '', stderr: e.stderr || String(e.message) };
  }
}

test('检测: res n 输出、pending 明细、PR 剔除、检测不写状态', async () => {
  const workdir = mkdtempSync(join(tmpdir(), 'gil-'));
  const stateDir = join(workdir, 'state');
  const m = await mockServer(ISSUES);
  try {
    const r = await run(workdir, ['--state-dir', stateDir], baseEnv(m.url));
    assert.equal(r.code, 0);
    assert.equal(r.stdout, 'res 2\n');
    const pending = JSON.parse(readFileSync(join(stateDir, 'pending-issues.json'), 'utf8'));
    assert.deepEqual(pending.map((x) => x.number), [501, 503]);
    assert.ok(!existsSync(join(stateDir, 'issues-state.json')), '检测只读，不得写 issues-state.json');
  } finally {
    await m.close();
  }
});

test('检测幂等: 重复运行输出一致', async () => {
  const workdir = mkdtempSync(join(tmpdir(), 'gil-'));
  const stateDir = join(workdir, 'state');
  const m = await mockServer(ISSUES);
  try {
    const first = await run(workdir, ['--state-dir', stateDir], baseEnv(m.url));
    const second = await run(workdir, ['--state-dir', stateDir], baseEnv(m.url));
    assert.equal(first.code, 0);
    assert.equal(second.code, 0);
    assert.equal(first.stdout, second.stdout);
    assert.equal(first.stdout, 'res 2\n');
  } finally {
    await m.close();
  }
});

test('记账: 检测递减、去重幂等', async () => {
  const workdir = mkdtempSync(join(tmpdir(), 'gil-'));
  const stateDir = join(workdir, 'state');
  const m = await mockServer(ISSUES);
  try {
    const done1 = await run(workdir, ['--state-dir', stateDir, '--mark-done', '501'], baseEnv(m.url));
    assert.equal(done1.code, 0);
    assert.equal(done1.stdout, 'res done 501\n');
    assert.deepEqual(JSON.parse(readFileSync(join(stateDir, 'issues-state.json'), 'utf8')).processed, [501]);

    const done2 = await run(workdir, ['--state-dir', stateDir, '--mark-done', '501'], baseEnv(m.url));
    assert.equal(done2.code, 0);
    assert.deepEqual(
      JSON.parse(readFileSync(join(stateDir, 'issues-state.json'), 'utf8')).processed,
      [501],
      '重复记账不得产生重复条目',
    );

    const detect = await run(workdir, ['--state-dir', stateDir], baseEnv(m.url));
    assert.equal(detect.stdout, 'res 1\n', '记账后检测只报剩余');
  } finally {
    await m.close();
  }
});

test('无新增: res 0', async () => {
  const workdir = mkdtempSync(join(tmpdir(), 'gil-'));
  const stateDir = join(workdir, 'state');
  const m = await mockServer([]);
  try {
    const r = await run(workdir, ['--state-dir', stateDir], baseEnv(m.url));
    assert.equal(r.code, 0);
    assert.equal(r.stdout, 'res 0\n');
    assert.deepEqual(JSON.parse(readFileSync(join(stateDir, 'pending-issues.json'), 'utf8')), []);
  } finally {
    await m.close();
  }
});

test('API 失败: exit 1 且 stderr 有诊断', async () => {
  const workdir = mkdtempSync(join(tmpdir(), 'gil-'));
  const m = await mockServer([], 500);
  try {
    const r = await run(workdir, ['--state-dir', join(workdir, 'state')], baseEnv(m.url));
    assert.equal(r.code, 1, 'API 失败必须 exit 1');
    assert.match(r.stderr, /失败/);
  } finally {
    await m.close();
  }
});
