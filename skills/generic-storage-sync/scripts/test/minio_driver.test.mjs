// minio_driver.test.mjs — MinioDriver 合规验收（跑通用 compliance_harness，介质 = fake_mc 本地镜像）
// 真桶验收（mc alias set 后 target test）属部署期动作；本文件保证驱动契约本身全绿。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MinioDriver } from '../minio_driver.mjs';
import { runDriverComplianceTests } from './compliance_harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE_MC = join(HERE, 'fake_mc.mjs');

/** 构造注入 fake mc 的 runner：路径首段 alias 在 fake_mc 侧剥离，FAKE_MC_ROOT 指向镜像目录 */
function makeFakeRunner(mirrorRoot) {
  return async (args, { signal } = {}) => {
    const r = spawnSync(process.execPath, [FAKE_MC, ...args], {
      encoding: 'utf-8',
      env: { ...process.env, FAKE_MC_ROOT: mirrorRoot },
      windowsHide: true,
    });
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
  };
}

describe('MinioDriver', () => {
  it('合规验收（compliance_harness 全绿，介质=fake mc 本地镜像）', async () => {
    const mirror = mkdtempSync(join(tmpdir(), 'gss-minio-mirror-'));
    mkdirSync(join(mirror, 'kb'), { recursive: true }); // 预建「桶」（mc stat alias/bucket 语义：桶已存在）
    try {
      // driver root = 'fake/kb'（alias/bucket 形态）；fake_mc 把 'fake' 剥离后映射进 mirror 镜像目录
      const result = await runDriverComplianceTests(() =>
        new MinioDriver({ root: 'fake/kb', mcRunner: makeFakeRunner(mirror) })
      );
      for (const f of result.results.filter((r) => !r.ok)) console.error(`  ✗ ${f.message}`);
      assert.equal(result.failed, 0, `合规项失败 ${result.failed}/${result.total} 个：\n${result.results.filter((r) => !r.ok).map((f) => f.message).join('\n')}`);
      assert.ok(result.passed >= 8, `合规项过少（${result.passed}/${result.total}），套件可能没真正跑起来`);
    } finally {
      rmSync(mirror, { recursive: true, force: true });
    }
  });

  it('endpoint 缺 bucket 时拒绝构造（GSS_E_CONFIG）', () => {
    assert.throws(() => new MinioDriver({ root: 'just-an-alias', mcRunner: async () => ({ status: 0, stdout: '', stderr: '' }) }),
      /<mc-alias>\/<bucket>/);
  });

  it('ping 探活走 mc stat；非零退出抛 NETWORK 并带 stderr 尾部', async () => {
    const d = new MinioDriver({ root: 'fake/bucket', mcRunner: async () => ({ status: 1, stdout: '', stderr: 'Unable to stat bucket' }) });
    await assert.rejects(() => d.ping(), /Unable to stat bucket/);
    const ok = new MinioDriver({ root: 'fake/bucket', mcRunner: async () => ({ status: 0, stdout: '', stderr: '' }) });
    const r = await ok.ping();
    assert.equal(r.driverType, 'minio');
    assert.equal(r.ok, true);
  });

  it('signal 已中止时 _upload 立即抛 ABORTED（不发起 mc）', async () => {
    const called = [];
    const d = new MinioDriver({ root: 'fake/bucket', mcRunner: async (args) => { called.push(args); return { status: 0, stdout: '', stderr: '' }; } });
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => d.upload('whatever-src', 'whatever-dst', { signal: ac.signal }), /aborted/i);
    assert.equal(called.length, 0, '中止后不得再发起 mc 子命令');
  });

  it('_readIndex：无索引返回 null；坏 JSON 报 IO', async () => {
    const nullCase = new MinioDriver({ root: 'fake/bucket', mcRunner: async () => ({ status: 1, stdout: '', stderr: 'x' }) });
    assert.equal(await nullCase.readIndex(), null);
    const badCase = new MinioDriver({ root: 'fake/bucket', mcRunner: async () => ({ status: 0, stdout: '{not-json', stderr: '' }) });
    await assert.rejects(() => badCase.readIndex(), /解析失败/);
  });
});
