// kb-flow 门面单测：命令表构建 / KB 根校验 / 采集根缺省 / 入口守卫。
// 跑法：node --test skills/kb-flow/scripts/test/ 或仓库门禁自动跑。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const KB_MJS = join(HERE, '..', 'kb.mjs');
const { COMMANDS, collectionRoot } = await import(pathToFileURL(KB_MJS).href);

// 密封环境：不依赖机器上的 KB 配置（import 时三级链可能已载入仓库 .env）
process.env.KB_DISTILL_DIR = mkdtempSync(join(tmpdir(), 'kbflow-kb-'));
process.env.WEB_HARVEST_DIR = mkdtempSync(join(tmpdir(), 'kbflow-col-'));

describe('kb-flow 门面', () => {
  it('命令表五命令齐全，build 产出正确的兄弟技能转发', () => {
    const t = new Set(Object.keys(COMMANDS));
    for (const c of ['harvest', 'distill', 'index', 'search', 'nav']) assert.ok(t.has(c), `缺命令 ${c}`);
    const [harvestCmd, harvestArgs] = COMMANDS.harvest.build(['https://mp.weixin.qq.com/s/x'])[0];
    assert.equal(harvestCmd, 'node');
    assert.ok(harvestArgs[0].includes('web-harvest'), 'harvest 转发到兄弟技能');
    const [sCmd, sArgs] = COMMANDS.search.build(['白模', '--top', '1'])[0];
    assert.equal(sCmd, process.env.KB_PYTHON || 'python');
    assert.ok(sArgs.join(' ').includes('--with-docmap'), 'search 默认合并 docmap 腿');
    assert.deepEqual(sArgs.slice(-2), ['--top', '1'], '附加参数透传');
  });

  it('search 透传 --domain（内容领域过滤）给 kb-rag', () => {
    const [cmd, args] = COMMANDS.search.build(['白模', '--domain', '编码,调研'])[0];
    assert.equal(cmd, process.env.KB_PYTHON || 'python');
    assert.deepEqual(args.slice(-2), ['--domain', '编码,调研'], 'domain 参数原样透传给 search.py');
  });

  it('collectionRoot：位置参数 > WEB_HARVEST_DIR > ~/Web采集', () => {
    const old = process.env.WEB_HARVEST_DIR;
    process.env.WEB_HARVEST_DIR = 'D:/x/采集';
    assert.equal(collectionRoot([]), 'D:/x/采集');
    assert.equal(collectionRoot(['C:/y/条目']), 'C:/y/条目');
    process.env.WEB_HARVEST_DIR = old;
  });

  it('KB 根未配置/不存在时 index 拒绝执行并给出 setx 提示', () => {
    const old = process.env.KB_DISTILL_DIR;
    process.env.KB_DISTILL_DIR = '';
    assert.throws(() => COMMANDS.index.build([]), /KB_DISTILL_DIR/);
    process.env.KB_DISTILL_DIR = join(tmpdir(), '不存在的kb根-xyz');
    assert.throws(() => COMMANDS.index.build([]), /KB 根不可用|不可用/);
    process.env.KB_DISTILL_DIR = old;
  });

  it('直接执行 --help 输出用法（入口守卫不吞执行）', () => {
    const r = spawnSync(process.execPath, [KB_MJS, '--help'], { encoding: 'utf-8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /kb-flow — 知识库流水线统一入口/);
    assert.match(r.stdout, /harvest <url>/);
  });

  it('index 两连：向量 + docmap 顺序执行（先 kb-rag 后 docmap）', () => {
    const kb = mkdtempSync(join(tmpdir(), 'kbflow-'));
    mkdirSync(kb, { recursive: true });
    writeFileSync(join(kb, 'x.md'), 'x');
    const old = process.env.KB_DISTILL_DIR;
    process.env.KB_DISTILL_DIR = kb;
    const steps = COMMANDS.index.build([]);
    process.env.KB_DISTILL_DIR = old;
    assert.equal(steps.length, 2);
    assert.ok(steps[0][1][0].includes('kb-rag'), '第一步向量索引');
    assert.ok(steps[1][1][0].includes('doc-map-manager'), '第二步 docmap');
    rmSync(kb, { recursive: true, force: true });
  });

  it('config --json：全链配置、来源层级与存储目标一次列清', () => {
    const env = { ...process.env, KB_PYTHON: 'C:/x/python.exe', STORAGE_TARGET_MINIO: 'minio:gss-backup/kb' };
    delete env.KB_EMBEDDING_MODEL; // 测试隔离（issue #168）：真机用户级设了该键会泄入 spawn env，「未设键标注默认值」假红——显式删掉保断言确定性
    const r = spawnSync(process.execPath, [KB_MJS, 'config', '--json'], {
      encoding: 'utf-8',
      env,
    });
    assert.equal(r.status, 0);
    const line = r.stdout.split('\n').filter((l) => l.trim().startsWith('{')).pop();
    const d = JSON.parse(line).data;
    const py = d.config.find((c) => c.key === 'KB_PYTHON');
    assert.equal(py.value, 'C:/x/python.exe');
    assert.equal(py.source, '用户级/系统环境变量'); // 走 spawn env 进来 = 系统/用户级
    assert.ok(d.config.find((c) => c.key === 'KB_DISTILL_DIR'), '含 KB_DISTILL_DIR 行');
    assert.ok(d.storage_targets.some((t) => t.id === 'minio' && t.endpoint === 'gss-backup/kb'), '含 minio 存储目标');
    assert.ok(d.config.some((c) => c.key === 'KB_EMBEDDING_MODEL' && c.value.includes('默认')), '未设键标注默认值');
  });

  it('config 纯文本模式不带 --json 也可读（人类表格）', () => {
    const r = spawnSync(process.execPath, [KB_MJS, 'config'], { encoding: 'utf-8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /kb-flow 配置总览/);
    assert.match(r.stdout, /存储目标/);
  });
});
