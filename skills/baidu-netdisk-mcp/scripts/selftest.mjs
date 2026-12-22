#!/usr/bin/env node
// 脚本自检 —— 只测纯函数，不连网、不碰盘点库。
//
// 为什么必须有：这三个脚本共用 args.mjs 解析参数，而参数解析静默失效过一次——
// `Number('50MB')` 是 NaN，`size >= NaN` 恒假，`dup --min-size=50MB` 于是
// 「成功」返回 0 组、0 字节可回收，而实际有 541 组、261.6GB。
// 报错会被看见，NaN 不会。所以解析器必须有回归测试。
//
// 用法：node scripts/selftest.mjs     （退出码 0 = 全过）

import { parseArgs, num, parseSize } from './args.mjs';

let failed = 0, passed = 0;
const show = (v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : JSON.stringify(v));
const eq = (name, got, want) => {
  const ok = Object.is(got, want);
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}\n  得到 ${show(got)}\n  期望 ${show(want)}`);
};
const throws = (name, fn) => {
  try { fn(); } catch { passed++; return; }
  failed++;
  console.error(`FAIL ${name}：本该抛错，却没抛`);
};

// ---- parseSize：体积单位 ----
eq('50MB', parseSize('50MB', 0), 50 * 1024 ** 2);
eq('5GB', parseSize('5GB', 0), 5 * 1024 ** 3);
eq('5gb 小写', parseSize('5gb', 0), 5 * 1024 ** 3);
eq('1.5GB 小数', parseSize('1.5GB', 0), Math.floor(1.5 * 1024 ** 3));
eq('512B', parseSize('512B', 0), 512);
eq('纯字节数', parseSize('5368709120', 0), 5368709120);
eq('1T', parseSize('1T', 0), 1024 ** 4);
eq('1TB', parseSize('1TB', 0), 1024 ** 4);
eq('带空格 50 MB', parseSize('50 MB', 0), 50 * 1024 ** 2);
eq('没给值用默认', parseSize(undefined, 1024), 1024);

// 解析不出来必须抛错 —— 这条是整个自测的核心
throws('abc 不该被当成 0', () => parseSize('abc', 0));
throws('空串不该被当成 0', () => parseSize('', 0));
throws('负数不该通过', () => parseSize('-5GB', 0));
throws('未知单位不该通过', () => parseSize('50XB', 0));
throws('只写键不给值', () => parseSize(true, 0));

// ---- num：普通数字 ----
eq('默认', num(undefined, 7), 7);
eq('数字字符串', num('42', 0), 42);
throws('非数字要抛错', () => num('abc', 0));
throws('NaN 要抛错', () => num('NaN', 0));
throws('只写键不给值', () => num(true, 0));

// ---- parseArgs：参数抽取 ----
eq('--k=v', parseArgs(['--k=v'])['k'], 'v');
eq('--k 后跟独立值不并入', parseArgs(['--k', 'v'])['k'], true);
eq('非 -- 开头忽略', parseArgs(['stats', '--k=v'])['k'], 'v');
eq('没写就是没有', parseArgs([])['k'], undefined);
eq('后写的覆盖先写的', parseArgs(['--k=1', '--k=2'])['k'], '2');
eq('值里有等号', parseArgs(['--k=a=b'])['k'], 'a=b');

// ---- hashes：流式哈希与分块 ----
// 这一段是「百度 block_list 必须对得上」的护栏：片边界错一位，
// 服务端就整片拒收，而本地不报错 —— 属于静默错误。
{
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { digestFile, sha256File, md5File, sliceSizeFor, SLICE_BYTES } = await import('./hashes.mjs');

  const dir = mkdtempSync(join(tmpdir(), 'bnm-selftest-'));
  const write = (name, buf) => { const p = join(dir, name); writeFileSync(p, buf); return p; };
  const md5b = (b) => createHash('md5').update(b).digest('hex');
  const sha = (b) => createHash('sha256').update(b).digest('hex');

  // 切片大小按会员等级。
  // 断言必须钉**绝对字节值**，不能写成 sliceSizeFor(x) === SLICE_BYTES.y ——
  // 那是同义反复：把常量改错，测试照样绿（变异检验实测：32MB 改成 30MB 竟然没红）。
  eq('普通用户 4MB', sliceSizeFor(0), 4 * 1024 * 1024);
  eq('会员 16MB', sliceSizeFor(1), 16 * 1024 * 1024);
  eq('超级会员 32MB', sliceSizeFor(2), 32 * 1024 * 1024);
  eq('svip 常量就是 32MB', SLICE_BYTES.svip, 32 * 1024 * 1024);
  eq('free 常量就是 4MB', SLICE_BYTES.free, 4 * 1024 * 1024);

  // 小文件：单片
  const small = Buffer.from('hello netdisk');
  const pSmall = write('small.bin', small);
  const dSmall = digestFile(pSmall, 4 * 1024 * 1024);
  eq('小文件片数', dSmall.blocks.length, 1);
  eq('小文件整文件md5', dSmall.md5, md5b(small));
  eq('小文件整文件sha256', dSmall.sha256, sha(small));
  eq('小文件片md5', dSmall.blockList[0], md5b(small));
  eq('小文件片sha256', dSmall.blocks[0].sha256, sha(small));

  // 恰好整片：不应多出空片
  const exact = Buffer.alloc(1024, 7);
  const pExact = write('exact.bin', exact);
  const dExact = digestFile(pExact, 1024);
  eq('恰好整片的片数', dExact.blocks.length, 1);
  eq('恰好整片的片大小', dExact.blocks[0].size, 1024);

  // 整片 + 1 字节：两片，第二片 1 字节
  const over = Buffer.alloc(1025, 7);
  const pOver = write('over.bin', over);
  const dOver = digestFile(pOver, 1024);
  eq('整片+1 的片数', dOver.blocks.length, 2);
  eq('末片大小', dOver.blocks[1].size, 1);
  eq('末片md5', dOver.blocks[1].md5, md5b(Buffer.alloc(1, 7)));

  // 多片跨界：每片 md5 必须等于手工按同样边界切出来的 md5
  const big = Buffer.alloc(4096 + 100);
  for (let i = 0; i < big.length; i++) big[i] = i % 253;
  const pBig = write('big.bin', big);
  const dBig = digestFile(pBig, 1024);
  eq('多片片数', dBig.blocks.length, 5);
  const manual = [];
  for (let o = 0; o < big.length; o += 1024) manual.push(md5b(big.subarray(o, Math.min(o + 1024, big.length))));
  eq('多片每片md5与手工一致', JSON.stringify(dBig.blockList), JSON.stringify(manual));
  eq('多片整文件md5', dBig.md5, md5b(big));
  eq('多片整文件sha256', dBig.sha256, sha(big));
  eq('多片片index连续', JSON.stringify(dBig.blocks.map((b) => b.index)), JSON.stringify([0, 1, 2, 3, 4]));

  // 非法切片大小必须抛错，不能死循环（守卫有测试守着）
  let threw = false;
  try { digestFile(pSmall, 0); } catch { threw = true; }
  eq('切片大小为 0 要抛错（否则死循环）', threw, true);

  // 单文件哈希与分块版必须一致（不能因为流式切分改了整体结果）
  eq('sha256File 与 digestFile 一致', sha256File(pBig), dBig.sha256);
  eq('md5File 与 digestFile 一致', md5File(pBig), dBig.md5);

  rmSync(dir, { recursive: true, force: true });
}

// ---- transfer 的续传状态逻辑 ----
// 这三个函数直接决定「续传会不会用错内容」，是数据正确性相关的新逻辑，必须有测试。
{
  const { mkdtempSync, writeFileSync, readdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { statePathFor, readState, writeState } = await import('./transfer.mjs');

  const dir = mkdtempSync(join(tmpdir(), 'bnm-state-'));
  const REMOTE = '/apps/bdpan/model-backup/x.zip';

  // 同一个远端路径 → 同一个状态文件（否则续传找不到自己）
  const p1 = statePathFor(REMOTE, dir);
  const p2 = statePathFor(REMOTE, dir);
  eq('同一远端路径状态文件一致', p1, p2);
  if (statePathFor('/apps/bdpan/model-backup/y.zip', dir) === p1) {
    console.error('FAIL 不同远端路径的状态文件应该不同');
    failed++;
  } else passed++;

  // 写 → 读回一致
  const obj = { remote: REMOTE, uploadid: 'U1', done: [0, 1, 2], sliceSize: 4194304, sha256: 'abc123' };
  writeState(p1, obj);
  eq('状态写入读回一致', JSON.stringify(readState(p1)), JSON.stringify(obj));

  // 原子写：不留 .tmp 残留
  const leftovers = readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  eq('原子写不留 .tmp 残留', leftovers.length, 0);

  // 坏文件要容忍（返回 null），不能抛
  writeFileSync(p1, '{ 这不是合法 JSON');
  eq('坏状态文件返回 null 而不是抛错', readState(p1), null);

  // 状态文件不存在也要返回 null
  eq('状态文件不存在返回 null', readState(join(dir, 'nope.json')), null);

  rmSync(dir, { recursive: true, force: true });
}

// ---- transfer 的分片偏移与并发锁 ----
{
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { readSlice, acquireLock, releaseLock } = await import('./transfer.mjs');
  const { digestFile } = await import('./hashes.mjs');

  const dir = mkdtempSync(join(tmpdir(), 'bnm-slice-'));
  // 造一个跨多片、末片不满的内容
  const data = Buffer.alloc(4096 + 777);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7 + 13) % 251;
  const fp = join(dir, 's.bin');
  writeFileSync(fp, data);
  const md5b = (b) => createHash('md5').update(b).digest('hex');

  // **上传就是按「第 idx 片 = 从 idx*sliceSize 处取 sliceSize 字节」取的**。
  // 偏移算错 → 传到服务端的是错位的片 → 拼出来的文件损坏，且不报错。
  // 这里逐片对拍：readSlice 取出来的内容 md5 必须等于 digestFile 报的该片 md5。
  const SLICE = 1024;
  const d = digestFile(fp, SLICE);
  let mismatch = 0;
  for (const b of d.blocks) {
    const got = md5b(readSlice(fp, b.index * SLICE, b.size));
    if (got !== b.md5) mismatch++;
  }
  eq('分片偏移逐片对拍全对（0 处错位）', mismatch, 0);
  eq('对拍覆盖了全部片', d.blocks.length, 5);

  // 末片不满：最后一片只有 777 字节，读出来也得是那 777 字节
  eq('末片长度正确', readSlice(fp, 4 * SLICE, 777).length, 777);

  // 并发锁：第二个进程应当拿不到
  const lock = join(dir, 'x.lock');
  acquireLock(lock);
  let locked = false;
  try { acquireLock(lock); } catch { locked = true; }
  eq('并发时第二个拿不到锁', locked, true);
  releaseLock(lock);
  let relocked = false;
  try { acquireLock(lock); releaseLock(lock); relocked = true; } catch {}
  eq('释放后能重新拿到锁', relocked, true);

  // 僵尸锁（持有者已死）要能回收
  const zombie = join(dir, 'z.lock');
  writeFileSync(zombie, JSON.stringify({ pid: 999999, at: Date.now() }));
  let recovered = false;
  try { acquireLock(zombie); releaseLock(zombie); recovered = true; } catch {}
  eq('僵尸锁（进程已死）可回收', recovered, true);

  rmSync(dir, { recursive: true, force: true });
}

// ---- parseLoose / extractJson（MCP 返回解析——P0「全绿但一次都没传出去」的护栏） ----
{
  const { extractJson, parseLoose } = await import('./xpan-api.mjs');

  // 完整对象
  const full = extractJson('{"errno":0,"info":[{"errno":0}]}');
  eq('完整对象 depth=0', full.depth, 0);
  eq('完整对象可 parse', JSON.parse(full.json).errno, 0);

  // MCP 实测形状：前导换行 + 末尾少一个 }
  const truncated = extractJson('\n{"errno":12,"info":[{"errno":-9}],"request_id":883');
  eq('截断文本 depth=1', truncated.depth, 1);
  const repaired = parseLoose(truncated.json);
  eq('补括号后 parse 成功', repaired.errno, 12);
  eq('补括号后 info 可读', repaired.info[0].errno, -9);

  // 字符串里的花括号不干扰配对
  const withBraces = extractJson('{"show_msg":"body:{\\"errno\\":2}","errno":-1}');
  eq('字符串内花括号不干扰', withBraces.depth, 0);
  eq('字符串内花括号可 parse', JSON.parse(withBraces.json).errno, -1);

  // 多 content 块拼接（前有日志行）
  const glued = parseLoose('日志行\n{"errno":0,"info":[]}');
  eq('多块拼接解析', glued.errno, 0);

  // 完全不是 JSON
  eq('非 JSON 返回 null', parseLoose('params error: nothing here'), null);

  // 嵌套对象（info 数组 + 嵌套）
  const nested = parseLoose('{"a":{"b":[1,2,{"c":3}]}}');
  eq('嵌套结构解析', nested.a.b[2].c, 3);
}

// ---- 迁移的分类与分卷（migrate 用） ----
{
  const { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync, statSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { classify, remoteFor, splitPack, joinParts, collect, ledgerHasRemote } = await import('./model-backup.mjs');

  // ---- 角色分类 ----
  // 分类层 = 角色，结构层 = 原相对路径。断言写死字面量，不能写成
  // 「roleOfName(x) === roleOfName(y)」那种同义反复。
  const R = 'D:/m';
  eq('ComfyUI loras 目录 → lora', classify(R, 'D:/m/loras/a.safetensors').role, 'lora');
  eq('ComfyUI loras 目录 → 保留剩余结构', classify(R, 'D:/m/loras/a.safetensors').sub, '');
  eq('ComfyUI 嵌套角色目录', classify(R, 'D:/m/diffusion_models/unet/x.safetensors').role, 'diffusion');
  eq('ComfyUI 嵌套角色目录去首段', classify(R, 'D:/m/diffusion_models/unet/x.safetensors').sub, 'unet');
  eq('LLM 目录大小写归一', classify(R, 'D:/m/LLM/q.gguf').role, 'llm');
  eq('发布者目录不算角色 → 按扩展名兜底', classify(R, 'D:/m/mradermacher/Some-Model/x.gguf').role, 'llm');
  eq('发布者目录原样保留在结构里', classify(R, 'D:/m/mradermacher/Some-Model/x.gguf').sub, 'mradermacher/Some-Model');
  eq('根名命中角色（.latentsync16_models）', classify('C:/.latentsync16_models', 'C:/.latentsync16_models/u.pt').role, 'video');
  eq('子目录命中角色（whisper）', classify('C:/.latentsync16_models', 'C:/.latentsync16_models/whisper/tiny.pt').role, 'speech');
  eq('onnx → matting', classify(R, 'D:/m/birefnet-general.onnx').role, 'matting');
  eq('--role 显式覆盖', classify(R, 'D:/m/loras/a.safetensors', 'custom').role, 'custom');

  // ---- 网盘落点 ----
  eq('网盘路径 = 角色 + 原结构 + 包名',
    remoteFor(R, 'D:/m/mradermacher/Some-Model/x.gguf', null, 'x_1234abcd.zip'),
    '/apps/bdpan/model-backup/llm/mradermacher/Some-Model/x_1234abcd.zip');
  eq('角色目录做首段时不重复',
    remoteFor(R, 'D:/m/loras/a.safetensors', null, 'a_1234abcd.zip'),
    '/apps/bdpan/model-backup/lora/a_1234abcd.zip');

  // ---- 分卷：切了能合回来，且字节一模一样 ----
  const dir = mkdtempSync(join(tmpdir(), 'bnm-split-'));
  const data = Buffer.alloc(10 * 1024 * 1024 + 12345);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) % 251;
  const src = join(dir, 'big.zip');
  writeFileSync(src, data);
  const parts = splitPack(src, 4 * 1024 * 1024);
  eq('切成 3 卷', parts.length, 3);
  eq('卷名带序号', basenameOf(parts[0]), 'big.zip.001');
  eq('每卷不超过上限', parts.every((p) => statSize(p) <= 4 * 1024 * 1024), true);
  // 合回来
  for (const p of parts) rmSync(p);
  writeFileSync(src, data);
  const parts2 = splitPack(src, 4 * 1024 * 1024);
  const joined = joinParts(src);
  eq('分卷能被找回', joined && joined.length, 3);
  eq('合并后字节与原文件一致', createHash('sha256').update(readFileSync(src)).digest('hex'),
    createHash('sha256').update(data).digest('hex'));
  eq('合并后大小一致', statSize(src), data.length);
  // 不分卷时返回 null
  const small = join(dir, 'small.zip');
  writeFileSync(small, Buffer.alloc(10));
  eq('小包不分卷', splitPack(small, 4 * 1024 * 1024), null);
  rmSync(dir, { recursive: true, force: true });

  // ---- 投影头归组：mmproj 是主权重的一部分，不该单独成一个模型 ----
  // 目录里必须放**两个**主权重，否则「归给体积最大的那个」这条规则测不到。
  const tree = mkdtempSync(join(tmpdir(), 'bnm-proj-'));
  mkdirSync(join(tree, 'pub', 'mod'), { recursive: true });
  writeFileSync(join(tree, 'pub', 'mod', 'big.gguf'), Buffer.alloc(4096, 1));
  writeFileSync(join(tree, 'pub', 'mod', 'mid.gguf'), Buffer.alloc(2048, 4));
  writeFileSync(join(tree, 'pub', 'mod', 'mmproj-f16.gguf'), Buffer.alloc(512, 2));
  writeFileSync(join(tree, 'pub', 'mod', 'other.mmproj-f16.gguf'), Buffer.alloc(512, 3));
  const got = collect(tree, null, 0);
  eq('投影头不单独成模型', got.list.length, 2);
  const bigG = got.list.find((g) => basenameOf(g.model) === 'big.gguf');
  const midG = got.list.find((g) => basenameOf(g.model) === 'mid.gguf');
  eq('投影头挂到主权重上', bigG.attaches.length, 2);
  eq('投影头不挂到小模型上', midG.attaches.length, 0);
  eq('主权重是体积大的那个', basenameOf(bigG.model), 'big.gguf');
  rmSync(tree, { recursive: true, force: true });

  function basenameOf(p) { return p.replace(/\\/g, '/').split('/').pop(); }
  function statSize(p) { return statSync(p).size; }

  // ---- 台账幂等：迁过的模型重跑要跳过，不能重复传 ----
  const ldir = mkdtempSync(join(tmpdir(), 'bnm-led-'));
  const lf = join(ldir, 'ledger.jsonl');
  eq('台账不存在时返回 null', ledgerHasRemote(ldir, '/apps/bdpan/x.zip'), null);
  writeFileSync(lf, JSON.stringify({ ts: 't1', remote: '/apps/bdpan/other.zip', upload_bytes: 10 }) + '\n'
    + JSON.stringify({ ts: 't2', remote: '/apps/bdpan/x.zip', upload_bytes: 20 }) + '\n');
  const hit = ledgerHasRemote(ldir, '/apps/bdpan/x.zip');
  eq('命中已迁的远端', hit && hit.ts, 't2');
  eq('命中的条目带上传字节数', hit && hit.upload_bytes, 20);
  eq('没迁过的远端返回 null', ledgerHasRemote(ldir, '/apps/bdpan/nope.zip'), null);
  // 只有 remote、没有 upload_bytes 的条目不算「已迁」（那是半途失败的记录）
  writeFileSync(lf, JSON.stringify({ ts: 't3', remote: '/apps/bdpan/y.zip' }) + '\n');
  eq('缺 upload_bytes 不算已迁', ledgerHasRemote(ldir, '/apps/bdpan/y.zip'), null);

  // 大台账回归（审核 Must fix：旧实现只回查尾部 256KB ≈ 150–250 条，几百个模型的库重跑时
  // 早期条目全部漏判、整包重传）：目标条目放在台账**最前面**，尾部填 >256KB 的填充条目，
  // 只有整读才能命中。
  const fillerBody = (i) => JSON.stringify({ ts: `f${i}`, remote: `/apps/bdpan/filler/f${i}.zip`, upload_bytes: 1,
    files: [{ stored: 'model.safetensors', original: `f${i}.safetensors`, size: 1, sha256: 'a'.repeat(64) }] });
  const fillBytes = Buffer.byteLength(fillerBody(0)) + 1;
  const nFill = Math.ceil((320 * 1024) / fillBytes);   // 填充 ≥ 320KB，目标条目必落在任何尾部窗口之外
  const bigLines = [JSON.stringify({ ts: 'early', remote: '/apps/bdpan/early.zip', upload_bytes: 1 })];
  for (let i = 0; i < nFill; i++) bigLines.push(fillerBody(i));
  writeFileSync(lf, bigLines.join('\n') + '\n');
  const bigHit = ledgerHasRemote(ldir, '/apps/bdpan/early.zip');
  eq('大台账（>256KB）早期条目仍命中（不漏判不重传）', bigHit && bigHit.ts, 'early');
  eq('大台账未迁条目仍返回 null', ledgerHasRemote(ldir, '/apps/bdpan/nope2.zip'), null);

  // ---- 同步表：本地留着，靠表找回网盘那份 ----
  const { renderSyncTable } = await import('./model-backup.mjs');
  const md = renderSyncTable([
    { local: 'D:\\m\\a.gguf', role: 'llm', remote: '/apps/bdpan/model-backup/llm/a.zip', parts: 1, bytes: 1024 * 1024, sha256: 'abcdef0123456789', ts: '2026-12-01T10:00:00.000Z' },
    { local: 'D:\\m\\b.safetensors', role: 'diffusion', remote: '/apps/bdpan/model-backup/diffusion/b.zip', parts: 3, bytes: 1024, sha256: '', ts: '2026-12-01T11:00:00.000Z' },
  ]);
  eq('同步表有本地路径', md.includes('D:\\m\\a.gguf'), true);
  eq('同步表有网盘路径', md.includes('/apps/bdpan/model-backup/llm/a.zip'), true);
  eq('同步表标出分卷数', md.includes('（3 卷）'), true);
  eq('同步表 sha256 截断到 12 位', md.includes('abcdef012345'), true);
  eq('同步表 sha256 不出现完整 16 位', md.includes('abcdef0123456789'), false);
  eq('同步表表头齐全', md.includes('| 角色 | 本地路径 | 网盘路径 | 大小 | sha256 | 上传时间 |'), true);
  eq('同步表有汇总行', md.includes('共 2 个模型'), true);

  // ---- 分卷包的幂等键（真实翻车：已迁的 17GB 大模型被重传了一次） ----
  // 台账里分卷包记的是 `foo.zip.001`，查的键是 `foo.zip` —— 不归一化就永远匹配不上。
  const sdir = mkdtempSync(join(tmpdir(), 'bnm-split-led-'));
  const sf = join(sdir, 'ledger.jsonl');
  writeFileSync(sf, JSON.stringify({
    ts: 't1', op: 'migrate', model: 'D:\\m\\big.safetensors', role: 'diffusion',
    remote: '/apps/bdpan/model-backup/diffusion/big.zip.001',
    remotes: ['/apps/bdpan/model-backup/diffusion/big.zip.001', '/apps/bdpan/model-backup/diffusion/big.zip.002'],
    upload_bytes: 1024, upload_speed_bps: 100, sha256: 'aaaa',
  }) + '\n');
  eq('分卷包按基名能查到（否则幂等失效）',
    !!ledgerHasRemote(sdir, '/apps/bdpan/model-backup/diffusion/big.zip'), true);
  eq('分卷包按 .001 也能查到',
    !!ledgerHasRemote(sdir, '/apps/bdpan/model-backup/diffusion/big.zip.001'), true);
  eq('别的模型查不到', ledgerHasRemote(sdir, '/apps/bdpan/model-backup/diffusion/other.zip'), null);

  // ---- BOM：台账第一行带 BOM 就该照样读出来 ----
  // 真实翻车：合并多本台账时用 PowerShell 的 Set-Content -Encoding utf8 → 带 BOM
  // → 第一行 JSON.parse 抛 → 被静默跳过 → 同步表选错了那条记录（哈希对不上网盘内容）。
  const bdir = mkdtempSync(join(tmpdir(), 'bnm-bom-'));
  const bf = join(bdir, 'ledger.jsonl');
  writeFileSync(bf, '﻿' + JSON.stringify({
    ts: 't0', op: 'migrate', model: 'D:\\m\\first.safetensors', role: 'diffusion',
    remote: '/apps/bdpan/model-backup/diffusion/first.zip',
    upload_bytes: 100, upload_speed_bps: 10, sha256: 'firstsha',
  }) + '\n' + JSON.stringify({
    ts: 't1', op: 'migrate', model: 'D:\\m\\second.safetensors', role: 'vae',
    remote: '/apps/bdpan/model-backup/vae/second.zip',
    upload_bytes: 100, upload_speed_bps: 10, sha256: 'secondsha',
  }) + '\n');
  eq('带 BOM 的台账第一行照样能查到', (ledgerHasRemote(bdir, '/apps/bdpan/model-backup/diffusion/first.zip') || {}).sha256, 'firstsha');
  rmSync(bdir, { recursive: true, force: true });

  rmSync(sdir, { recursive: true, force: true });

  rmSync(ldir, { recursive: true, force: true });
}

// ---- 反例清单的条数不许漂 ----
// 这条是机器可判定的，所以做成断言而不是靠人记得改文档
// （真实翻车：文档写「19 + 14 = 33」，实际已经是 20 + 14 = 34，没人发现）。
{
  const { readFileSync } = await import('node:fs');
  const { join: j } = await import('node:path');
  const { fileURLToPath: fu } = await import('node:url');
  const refDir = j(fu(new URL('../references/', import.meta.url)));
  const count = (f) => (readFileSync(j(refDir, f), 'utf8').match(/^### ❌/gm) || []).length;
  const api = count('counter-examples.md');
  const rt = count('counter-examples-runtime.md');
  eq('反例条数（网盘与用法）= 20', api, 20);
  eq('反例条数（脚本与运行时）= 16', rt, 16);
  const skill = readFileSync(j(refDir, '..', 'SKILL.md'), 'utf8');
  const index = readFileSync(j(refDir, 'INDEX.md'), 'utf8');
  for (const [name, txt] of [['SKILL.md', skill], ['references/INDEX.md', index]]) {
    eq(`${name} 写了网盘反例条数 ${api}`, txt.includes(`${api} 条`), true);
    eq(`${name} 写了脚本反例条数 ${rt}`, txt.includes(`${rt} 条`), true);
    eq(`${name} 写了合计 ${api + rt}`, txt.includes(`${api + rt}`), true);
  }
}

// ---- 打包层不能破坏断点续传 ----
// `transfer.mjs` 的续传条件是「本地文件 sha256 与上次一致」。
// 而 **ZipCrypto 的加密头是随机的**（每个成员 12 字节随机头存在包里）→
// **加密包永远不可能字节确定**，所以「重新打包」必然改 sha256 → 续传作废 → 已传的片白传。
// 唯一可行的做法：**内容没变就复用已有的包**（字节不变 → sha256 不变 → 续传可用）。
// 真实翻车：技能文档 transfer-protocol.md 早记着 2026-11-28 那次「重新打包后 zip 字节变了又传了一遍」。
{
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pack } = await import('./model-backup.mjs');
  const { sha256File } = await import('./hashes.mjs');

  const dir = mkdtempSync(join(tmpdir(), 'bnm-det-'));
  const model = join(dir, 'm.bin');
  const att = join(dir, 'm.json');
  writeFileSync(model, Buffer.alloc(64 * 1024, 7));
  writeFileSync(att, JSON.stringify({ a: 1 }));
  const group = { model, attaches: [att], dir };

  const p1 = pack(group, join(dir, 'a.zip'), 'testpw');
  if (!p1.ok) {
    console.error('SKIP 打包层检查：本机没有可用的 zip，跳过');
  } else {
    // 1. 内容层必须确定：两次打包出来的 manifest 一模一样
    //    （created_at 取源文件 mtime、暂存文件 mtime 同步源文件 → 不再随时间变化）
    const p2 = pack(group, join(dir, 'b.zip'), 'testpw');
    eq('两次打包的 manifest 内容一致', JSON.stringify(p1.manifest.files), JSON.stringify(p2.manifest.files));
    eq('两次打包的 manifest 时间戳一致（不随时间变）', p1.manifest.created_at, p2.manifest.created_at);

    // 2. 复用路径：同一路径再打包 → 不重打，字节不变（续传的前提）
    const before = sha256File(join(dir, 'a.zip'));
    const p3 = pack(group, join(dir, 'a.zip'), 'testpw');
    eq('已有包且内容未变 → 复用不重打', p3.reused, true);
    eq('复用后包的字节没变（→ sha256 不变 → 续传可用）', sha256File(join(dir, 'a.zip')), before);

    // 3. 内容变了 → 必须重打（不能拿旧包糊弄）
    writeFileSync(model, Buffer.alloc(64 * 1024, 8));
    const p4 = pack(group, join(dir, 'a.zip'), 'testpw');
    eq('内容变了 → 重新打包（不复用旧包）', p4.reused, false);
  }
  rmSync(dir, { recursive: true, force: true });
}

// ---- ledger.mjs：三道关共用的台账纯函数（#79 选代表统一 / #80 纯函数回归 / #161 分片与截断口径） ----
{
  const { pickRepresentative, isRealTransfer, groupEntries, matchExpect, collectPruneTargets, collectCoverageGaps } = await import('./ledger.mjs');
  const mk = (over) => ({ ts: 't0', remote: '/r/m.zip', model: 'D:\\m\\m.safetensors', files: [{ original: 'm.safetensors', sha256: 's1' }], bytes: 100, upload_speed_bps: 10, ...over });

  eq('代表：单条真传', pickRepresentative([mk({})]).ts, 't0');
  eq('代表：真传后再跳过（重迁同尺寸没传）→ 仍选真传那条', pickRepresentative([mk({ ts: 't0' }), mk({ ts: 't1', upload_speed_bps: 0, upload_skipped: true })]).ts, 't0');
  eq('代表：两次真传 → 取最后一条（远端 = 最近一次上传）', pickRepresentative([mk({ ts: 't0' }), mk({ ts: 't1' })]).ts, 't1');
  eq('代表：全是 skipped → 取最后一条', pickRepresentative([mk({ ts: 't0', upload_speed_bps: 0, upload_skipped: true }), mk({ ts: 't1', upload_speed_bps: 0, upload_skipped: true })]).ts, 't1');
  eq('代表：空组 → null', pickRepresentative([]), null);
  eq('isRealTransfer：skipped 不算真传', isRealTransfer(mk({ upload_speed_bps: 0, upload_skipped: true })), false);

  const { groups, bad } = groupEntries(['{"model":"m","files":[]}', '{broken', '', '   ', '{"remote":"/r/x.zip"}'], (e) => (e && e.model) ? e.model : null);
  eq('分组：坏行计数不静默', bad, 1);
  eq('分组：缺键行不进组', groups.size, 1);

  // #161 分片口径：分片集取代表记录 remotes（真传过的那几卷），
  // 不是「远端同 base 的 .NNN 全求和」—— 旧备份遗留的分卷会污染求和 → 假「大小不符」。
  const expectShards = new Map([['/r/m.zip', mk({ bytes: 100, remotes: ['/r/m.zip.001', '/r/m.zip.002'] })]]);
  const r1 = matchExpect(new Map([['m.zip.001', 60], ['m.zip.002', 40], ['m.zip.003', 999]]), expectShards, '/r');
  eq('匹配：按台账 remotes 分片集求和 → 无缺失', r1.missing.length, 0);
  eq('匹配：旧遗留分片 .003 不在 remotes 里 → 不进求和，无不符', r1.mismatch.length, 0);
  eq('匹配：缺分片 → 大小不符', matchExpect(new Map([['m.zip.001', 50]]), expectShards, '/r').mismatch.length, 1);
  eq('匹配：整键缺失 → missing', matchExpect(new Map(), expectShards, '/r').missing.length, 1);
  // 老式单文件记录（无 remotes）：只比基名本身，远端杂散 .NNN 不求和
  const expectPlain = new Map([['/r/m.zip', mk({ bytes: 100 })]]);
  eq('匹配：无 remotes 记录 → 只比基名（杂散分片不污染求和）',
    matchExpect(new Map([['m.zip', 100], ['m.zip.001', 40]]), expectPlain, '/r').mismatch.length, 0);

  // #161 截断口径：所在目录没被完整枚举（未下钻/触上限）→ unchecked，不算 missing；
  // 不传 coverage 时全部按可核对处理（向后兼容）。
  const expectDeep = new Map([['/r/a/b/c/d/e.zip', mk({ bytes: 10, remotes: ['/r/a/b/c/d/e.zip'] })]]);
  const rCov = matchExpect(new Map(), expectDeep, '/r', { coveredDirs: new Set(['']) });
  eq('截断：未扫全目录内的条目 → 进 unchecked', rCov.unchecked.length, 1);
  eq('截断：unchecked 不计入 missing', rCov.missing.length, 0);
  const rCov2 = matchExpect(new Map(), expectDeep, '/r', { coveredDirs: new Set(['', 'a/b/c/d']) });
  eq('扫全的目录里真缺 → 仍算 missing', rCov2.missing.length, 1);
  eq('不传 coverage → 全部按可核对处理', matchExpect(new Map(), expectDeep, '/r').missing.length, 1);

  // #162 覆盖度缺口：同前缀但没进包 files[].original 的文件要被列出来（只报告）。
  const gapModels = new Map([['D:\\m\\m.safetensors', mk({ files: [
    { original: 'm.safetensors', sha256: 's1' }, { original: 'm.preview.jpeg', sha256: 's2' }] })]]);
  const listNames = () => ['m.safetensors', 'm.preview.jpeg', 'm.preview.mp4', 'm.safetensors.sha256', 'other.safetensors'];
  const gaps = collectCoverageGaps(gapModels, null, listNames);
  eq('覆盖度缺口：命中 1 个模型', gaps.length, 1);
  eq('覆盖度缺口：列出未进包的同前缀文件（不同前缀的不进来）',
    JSON.stringify(gaps[0].files), JSON.stringify(['m.preview.mp4', 'm.safetensors.sha256']));
  eq('覆盖度缺口：全部进包时无缺口', collectCoverageGaps(gapModels, null, () => ['m.safetensors', 'm.preview.jpeg']).length, 0);
  eq('覆盖度缺口：模型过滤与 collectPruneTargets 同口径', collectCoverageGaps(gapModels, 'D:\\other\\m.safetensors', listNames).length, 0);

  const models = new Map([['D:\\m\\m.safetensors', mk({})]]);
  eq('prune 清单：存在即入列', collectPruneTargets(models, null, () => true).length, 1);
  eq('prune 清单：模型过滤', collectPruneTargets(models, 'D:\\other\\x.safetensors', () => true).length, 0);
  eq('prune 清单：文件不存在不入列', collectPruneTargets(models, null, () => false).length, 0);
}

// ---- ledger.mjs：modelCandidates 模糊候选（#165 现象 3：台账未命中报错回显候选，「路径传错」与「数据缺失」一眼可分） ----
{
  const { modelCandidates } = await import('./ledger.mjs');
  const keys = [
    '/apps/bdpan/model-backup/llm/foo-v3.safetensors',
    '/apps/bdpan/model-backup/llm/bar-v1.safetensors',
    '/apps/bdpan/model-backup/diffusion/baz.safetensors',
  ];
  // 截断路径形态（Start-Process 按空格切 arguments）：包含命中，完整键回第一候选
  eq('候选：截断路径 → 包含命中的完整键居首',
    modelCandidates('/apps/bdpan/model-backup/llm/foo', keys)[0],
    '/apps/bdpan/model-backup/llm/foo-v3.safetensors');
  eq('候选：大小写差异不影响命中（Windows 路径大小写不敏感）',
    modelCandidates('/APPS/BDPAN/MODEL-BACKUP/LLM/FOO-V3.SAFETENSORS', keys)[0],
    '/apps/bdpan/model-backup/llm/foo-v3.safetensors');
  eq('候选：同目录键可进候选',
    modelCandidates('/apps/bdpan/model-backup/llm/other', keys).includes('/apps/bdpan/model-backup/llm/bar-v1.safetensors'), true);
  eq('候选：完全无关目标 → 空（只回相关候选，不拿全台账刷屏）', modelCandidates('/zzz/nope', keys).length, 0);
  eq('候选：limit 截断生效', modelCandidates('/apps/bdpan/model-backup/llm/', keys, 2).length, 2);
  eq('候选：精确命中回自身（居首）', modelCandidates(keys[1], keys)[0], keys[1]);
  eq('候选：空 target → 空', modelCandidates('', keys).length, 0);
  eq('候选：空 keys → 空', modelCandidates('/apps/x', []).length, 0);
}

console.log(`${failed ? 'FAIL' : 'OK'}：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);