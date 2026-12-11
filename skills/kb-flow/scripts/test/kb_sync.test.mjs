// kb_sync 纯函数单测：任务校验/扫描过滤/diff/桶计划/远端路径。跑法：node --test 或门禁自动跑。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateTask, parseTasks, bucketId, scanBackupFiles, diffState,
  remotePathFor, pruneBuckets, bucketDirFor, shouldSameDayOverwrite,
} from '../kb_sync.mjs';

describe('kb_sync 任务层', () => {
  it('validateTask：type/source 白名单、enable 必带路径、remote_base 禁绝对与 ..', () => {
    const errs = validateTask({ id: 'a', type: 'ssh', source: 'collection' });
    assert.ok(errs.some((e) => e.includes('type')));
    assert.ok(validateTask({ id: 'a', type: 'baidu', source: 'kb', enable: false, remote_base: 'x/y' }).length === 0);
    assert.ok(validateTask({ id: 'a', type: 'baidu', source: 'kb' }).some((e) => e.includes('source_dir')));
    assert.ok(validateTask({ id: 'a', type: 'baidu', source: 'kb', source_dir: 'D:/x', remote_base: '/abs' }).some((e) => e.includes('相对')));
    assert.ok(validateTask({ id: 'a', type: 'baidu', source: 'kb', source_dir: 'D:/x', remote_base: 'a/../b' }).some((e) => e.includes('..')));
  });

  it('parseTasks：respectEnable=false 可拿全表（config 展示用）', () => {
    const raw = { tasks: [{ id: 'on', enable: true }, { id: 'off', enable: false }] };
    assert.equal(parseTasks(raw).map((t) => t.id).join(','), 'on');
    assert.equal(parseTasks(raw, { respectEnable: false }).length, 2);
    assert.equal(parseTasks(null).length, 0);
  });

  it('scanBackupFiles：collection 只收 zip/sha256，kb 全 md 且排除派生目录与根级 .gitignore', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kbsync-col-'));
    mkdirSync(join(root, 'sub'), { recursive: true });
    mkdirSync(join(root, '.tmp-x'), { recursive: true });
    writeFileSync(join(root, 'a.zip'), 'zip');
    writeFileSync(join(root, 'a.zip.sha256'), 'hash');
    writeFileSync(join(root, 'b.txt'), 'nope');
    writeFileSync(join(root, 'sub', 'c.zip'), 'zip2');
    writeFileSync(join(root, '.tmp-x', 'd.zip'), 'skip');
    const got = await scanBackupFiles('collection', root);
    assert.deepEqual(got.map((f) => f.rel).sort(), ['a.zip', 'a.zip.sha256', 'sub/c.zip']);
    assert.match(got[0].sha256, /^[0-9a-f]{64}$/);
    rmSync(root, { recursive: true, force: true });

    const kb = mkdtempSync(join(tmpdir(), 'kbsync-kb-'));
    mkdirSync(join(kb, 'src', 'e1'), { recursive: true });
    mkdirSync(join(kb, '.kb'), { recursive: true });
    writeFileSync(join(kb, '.gitignore'), '.kb/');
    writeFileSync(join(kb, 'src', 'e1', 'article.md'), '# x');
    writeFileSync(join(kb, '.kb', 'chroma.bin'), 'skip');
    const got2 = await scanBackupFiles('kb', kb);
    assert.deepEqual(got2.map((f) => f.rel), ['src/e1/article.md']);
    rmSync(kb, { recursive: true, force: true });
  });

  it('diffState：new/changed/unchanged；本地删除不影响', () => {
    const { changed, unchanged } = diffState(
      [{ rel: 'a', sha256: '1' }, { rel: 'b', sha256: '2' }, { rel: 'c', sha256: '3' }],
      { a: '1', b: 'old', gone: 'x' },
    );
    assert.deepEqual(changed.map((c) => `${c.rel}:${c.reason}`), ['b:changed', 'c:new']);
    assert.equal(unchanged, 1);
  });

  it('桶计划：日期降序保留 keep 个，外来目录不碰；远端路径拼接', () => {
    const buckets = ['2026-11-25', '2026-11-29', 'not-a-bucket', '2026-11-27', '2026-11-21', '_manifest'];
    assert.deepEqual(pruneBuckets(buckets, 2), ['2026-11-25', '2026-11-21']);
    assert.equal(remotePathFor('kb-backup/Web采集', '2026-11-29', 'a/b.zip'), '/apps/bdpan/kb-backup/Web采集/2026-11-29/a/b.zip');
    assert.equal(bucketDirFor('kb-backup/知识库', '2026-11-29'), '/apps/bdpan/kb-backup/知识库/2026-11-29');
    assert.match(bucketId(), /^\d{4}-\d{2}-\d{2}$/);
  });

  it('同日桶覆盖裁决：只对今天桶 + 同名不同大小护栏错误放行，其余一律不放', () => {
    // 契约对账（issue #119）：护栏正则与夹具必须对得上**引擎源码**（兄弟技能 baidu-netdisk-mcp
    // 的 transfer.mjs，运行时实读），不是手抄副本——引擎文案一改，这里必须先红，护栏才不会静默失效。
    const engineSrc = readFileSync(
      fileURLToPath(new URL('../../../baidu-netdisk-mcp/scripts/transfer.mjs', import.meta.url)),
      'utf8',
    );
    assert.ok(
      /同名文件但大小不同/.test(engineSrc),
      'kb_sync 护栏正则已不再命中 transfer.mjs 引擎文案——同步改 shouldSameDayOverwrite 或引擎文案',
    );
    assert.ok(
      engineSrc.includes('远端已存在同名文件但大小不同（远端 '),
      'transfer.mjs 同名硬失败文案已改写——同步更新本测试夹具与护栏正则',
    );
    const guardErr = '远端已存在同名文件但大小不同（远端 3899B ≠ 本地 4262B）——直接上传会被网盘改名';
    // 字面日期两端同源（禁与真实时钟混用——写作当天相等、跨天必炸，2026-12-07 实测）
    assert.equal(shouldSameDayOverwrite('2026-12-06', guardErr, '2026-12-06'), true);
    // 真实今天桶 + 默认基准（bucketId 与默认 today 同取实时时钟，跨天稳定）
    assert.equal(shouldSameDayOverwrite(bucketId(), guardErr), true);
    // 桶日期 ≠ 裁决基准的「今天」→ 不放
    assert.equal(shouldSameDayOverwrite('2026-12-06', guardErr, '2026-12-07'), false);
    // 其它错误（网络/配额/路径）不放
    assert.equal(shouldSameDayOverwrite('2026-12-06', '上传失败: 网络超时', '2026-12-06'), false);
    assert.equal(shouldSameDayOverwrite('2026-12-06', '', '2026-12-06'), false);
    // 历史桶不放（过往桶是不可变快照）
    assert.equal(shouldSameDayOverwrite('2026-12-05', guardErr, '2026-12-06'), false);
    // 错误文本非字符串也不崩
    assert.equal(shouldSameDayOverwrite('2026-12-06', null, '2026-12-06'), false);
  });
});
