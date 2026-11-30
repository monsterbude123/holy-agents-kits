#!/usr/bin/env node
// 传输层：上传 / 下载 / 哈希 / 台账。
//
// 为什么不用 bdpan CLI 当主通道：它不吐任何进度、远端上传期间文件不可见、
// 也没有断点续传（实测：强杀后远端无残留，重跑从头）。
// 百度原生分片协议全通（precreate → superfile2 分片 → create），
// 服务端还会告诉我们**还缺哪几片** —— 续传是服务端驱动的，不是我们自己猜的。
//
// 用法：
//   node scripts/transfer.mjs upload   --file=<本地> --remote=/apps/bdpan/x.zip [--slice=4MB] [--retry=3]
//   node scripts/transfer.mjs download --remote=/apps/bdpan/x.zip --to=<本地> [--expect-sha256=<hex>]
//   node scripts/transfer.mjs hash     --file=<本地> [--slice=4MB]
//   node scripts/transfer.mjs ledger   [--dir=<台账目录>]
//
// I/O：stdout 单行 JSON 信封；进度与日志走 stderr；成功退出 0、失败 1。

import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, appendFileSync, openSync, readSync, writeSync, closeSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs, num, parseSize, human } from './args.mjs';
import { digestFile, sha256File, sliceSizeFor, SLICE_BYTES } from './hashes.mjs';
import { resolveToken, precreate, uploadSlice, createFile, downloadLink, listDir, timedFetch, getUserVipType, XpanError } from './xpan-api.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = parseArgs(argv.slice(1));

// 日志实时写 stderr（不缓存）：出错时也不需要重放——重放会让每行出现两遍。
const say = (...a) => { process.stderr.write(a.map(String).join(' ') + '\n'); };

// 默认切片大小按**会员等级自动选**（SVIP=32MB，实测 4.8MB/s，比 4MB 档快 70%）。
// 探测失败（离线 / token 问题）回落 4MB 安全档；--slice 显式指定时优先。
async function defaultSlice(token) {
  try { return sliceSizeFor(await getUserVipType(token)); }
  catch { return SLICE_BYTES.free; }
}
const DEFAULT_STATE = join(homedir(), '.baidu-transfer-state');

// 百度只认这三种切片大小（按会员等级）。传别的，服务端会在某一片上拒收 ——
// 早失败比传到一半被拒好。
const LEGAL_SLICES = [SLICE_BYTES.free, SLICE_BYTES.vip, SLICE_BYTES.svip];
function checkSlice(size) {
  if (!LEGAL_SLICES.includes(size)) {
    throw new Error(
      `切片大小必须是 ${LEGAL_SLICES.map((s) => human(s)).join(' / ')} 之一（百度按会员等级限定），收到 ${human(size)}`,
    );
  }
  return size;
}


// ---- 进度条（stderr，\r 原地刷新，节流 200ms） ----
// 速度用**滑动窗口**（最近 5 秒），不是全程平均——平均会把刚加速的一段抹平。
function makeProgress(total, label) {
  const started = Date.now();
  const samples = [];
  let lastPaint = 0;
  return {
    tick(done) {
      const now = Date.now();
      samples.push([now, done]);
      while (samples.length > 2 && now - samples[0][0] > 5000) samples.shift();
      if (now - lastPaint < 200) return;
      lastPaint = now;
      const secs = (now - started) / 1000;
      const win = samples.length > 1 ? (now - samples[0][0]) / 1000 : secs;
      const speed = win > 0 ? (done - samples[0][1]) / win : 0;
      const eta = speed > 0 ? Math.max(0, (total - done) / speed) : NaN;
      const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
      const width = 24;
      const filled = Math.round((pct / 100) * width);
      const bar = '█'.repeat(filled) + '░'.repeat(width - filled);
      const etaTxt = Number.isFinite(eta) ? `ETA ${eta < 60 ? Math.ceil(eta) + 's' : Math.ceil(eta / 60) + 'm'}` : 'ETA --';
      process.stderr.write(`\r  [${bar}] ${pct.toFixed(1).padStart(5)}%  ${human(done)}/${human(total)}  ${human(speed)}/s  ${etaTxt}  ${label}   `);
    },
    done() {
      process.stderr.write('\r' + ' '.repeat(120) + '\r');
    },
  };
}

// ---- 状态文件（续传用） ----
// 关键：**每传完一片就落盘**。进程被杀 / 断网，下一次带上 uploadid 重跑，
// 服务端会回「还缺哪几片」，只补缺的。
export function statePathFor(remote, dir) {
  const key = createHash('sha1').update(remote).digest('hex').slice(0, 16);
  return join(dir, `${key}.json`);
}
export function readState(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}
export function writeState(p, obj) {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj));
  renameSync(tmp, p); // 原子替换：半截文件不会污染状态
}

// ---- 读文件的一段（按字节偏移） ----
export function readSlice(file, offset, length) {
  const buf = Buffer.alloc(length);
  const fd = openSync(file, 'r');
  try {
    const n = readSync(fd, buf, 0, length, offset);
    return buf.subarray(0, n);
  } finally { closeSync(fd); }
}

// ---- 并发锁（同一个远端路径只能有一个传输进程在跑） ----
// 为什么需要：状态文件按 remote 命名，两个进程同时传同一个路径会互相覆盖
// 状态（一个把另一个的 done 列表冲掉），续传就乱了。
// 用 O_EXCL 原子建锁；进程被杀留下的僵尸锁，按 pid 存活与否回收。
function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
export function acquireLock(lockPath) {
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx');   // 排他创建，已存在就抛 EEXIST
      try { writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })); } finally { closeSync(fd); }
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let stale = true;
      try {
        const info = JSON.parse(readFileSync(lockPath, 'utf8'));
        if (processAlive(info.pid)) stale = false;   // 持有者还活着 → 不抢
      } catch { /* 锁文件坏了 → 当僵尸锁回收 */ }
      if (stale) { try { unlinkSync(lockPath); } catch {} continue; }
      throw new Error(`另一个传输进程正在处理同一个远端路径（锁文件：${lockPath}）。等它结束再跑。`);
    }
  }
}
export function releaseLock(lockPath) {
  try { unlinkSync(lockPath); } catch {}
}

// ---- 重试（百度偶发瞬时故障，errno 31024 "app id is empty" 就是其中一种） ----
async function withRetry(fn, attempts, what) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try { return await fn(); } catch (e) {
      lastErr = e;
      if (i < attempts) {
        const wait = Math.min(2 ** i * 500, 8000);
        say(`  ${what} 第 ${i} 次失败（${e.message}），${Math.round(wait / 1000)}s 后重试`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastErr;
}

// ================= 上传 =================
async function cmdUpload() {
  const file = opt.file ? resolve(opt.file) : null;
  if (!file) throw new Error('需要 --file=<本地文件>');
  if (!existsSync(file)) throw new Error(`本地文件不存在：${file}`);
  const remote = opt.remote;
  if (!remote) throw new Error('需要 --remote=/apps/bdpan/<路径>');
  if (!remote.startsWith('/') || remote.includes('..')) {
    throw new Error(`远端路径必须是网盘绝对路径（以 / 开头、不含 ..）：${remote}`);
  }
  // 注：bdpan CLI 只能操作 /apps/bdpan/，但**原生协议不受这个限制**（实测 /99_索引/ 也能建档）。
  // 想仍然只在应用数据区里传，就显式给 --remote=/apps/bdpan/... 。

  const token = resolveToken();
  const sliceSize = checkSlice(parseSize(opt.slice, await defaultSlice(token)));
  const retries = num(opt.retry, 3);
  const stateDir = opt['state-dir'] ? resolve(opt['state-dir']) : DEFAULT_STATE;
  const dryRun = !!opt['dry-run'];

  say(`上传 ${file} → ${remote}（切片 ${human(sliceSize)}）`);
  const t0 = Date.now();

  // 一次流式读，算出整文件 sha256 + 每片 md5（block_list 必须是标准 md5）
  const digest = digestFile(file, sliceSize);
  say(`  本地 sha256 ${digest.sha256.slice(0, 16)}… · ${digest.blocks.length} 片 · ${human(digest.size)}`);

  if (dryRun) {
    say(`  [dry-run] 本会分 ${digest.blocks.length} 片上传到 ${remote}（block_list[0]=${digest.blockList[0]?.slice(0, 12)}…）`);
    return { dryRun: true, local: file, remote, bytes: digest.size, sha256: digest.sha256, blocks: digest.blocks.length, sliceSize };
  }

  // 幂等口径（issue：服务端对同名上传会静默改名 x(1).ext）——precreate 前先查远端同名。
  // 同名同大小 → 视为已上传（幂等跳过）；同名不同大小 → 硬失败，绝不让网盘悄悄改名。
  {
    const parentDir = remote.slice(0, remote.lastIndexOf('/')) || '/';
    const remoteName = remote.slice(remote.lastIndexOf('/') + 1);
    let siblings = [];
    try {
      siblings = await listDir(token, parentDir, 200);
    } catch (e) {
      say(`  （上传前同名检查跳过：${e.message}）`);
    }
    const hit = siblings.find((it) => it.path === remote);
    if (hit) {
      const remoteSize = Number(hit.size ?? 0);
      if (remoteSize === digest.size) {
        say('  远端已有同名同大小文件 → 幂等跳过（如需强制重传请先删除远端文件）');
        return { skipped: true, local: file, remote, bytes: digest.size, sha256: digest.sha256 };
      }
      throw new Error(`远端已存在同名文件但大小不同（远端 ${remoteSize}B ≠ 本地 ${digest.size}B）——直接上传会被网盘改名 ${remoteName}→x(1)。请先删除/改名远端文件，或换 --remote 路径`);
    }
  }

  // 续传：带上次的 uploadid
  const sp = statePathFor(remote, stateDir);
  const prev = readState(sp);
  // 文件变了就不能复用旧 uploadid：否则服务端留着旧内容的头几片、
  // 我们再补新内容的后几片 → 网盘上是拼接出来的损坏文件。
  const canResume = !!prev && prev.sha256 === digest.sha256 && prev.sliceSize === sliceSize;
  if (prev && !canResume) {
    say('  本地文件自上次上传以来已改变（或切片大小变了）→ 放弃旧续传状态，重新开始');
    try { unlinkSync(sp); } catch {}
  }
  // 并发保护：同一个远端路径同时只能有一个传输进程（状态文件会被互相冲掉）
  const lockPath = `${sp}.lock`;
  acquireLock(lockPath);
  try {
    const pre = await withRetry(
      () => precreate(token, { path: remote, size: digest.size, blockList: digest.blockList, uploadid: canResume ? prev.uploadid : undefined }),
      retries, '预上传',
    );
    const resumed = canResume;
    say(`  uploadid ${pre.uploadid.slice(0, 24)}… · 服务端要求传 ${pre.missing.length}/${digest.blocks.length} 片${resumed ? '（续传）' : ''}`);

  // 进度起点：已完成的片（服务端说不用传的）算已完成
    const doneSet = new Set(digest.blocks.map((_, i) => i).filter((i) => !pre.missing.includes(i)));
    let doneBytes = digest.blocks.filter((b) => doneSet.has(b.index)).reduce((a, b) => a + b.size, 0);
    const prog = makeProgress(digest.size, '上传中');
    prog.tick(doneBytes);

    for (const idx of pre.missing) {
      const meta = digest.blocks[idx];
      if (!meta) throw new Error(`服务端要第 ${idx} 片，但本地只有 ${digest.blocks.length} 片（切片大小对不上？）`);
      const buf = readSlice(file, idx * sliceSize, meta.size);
      const r = await withRetry(
        () => uploadSlice(token, { path: remote, uploadid: pre.uploadid, partseq: idx, buffer: buf }),
        retries, `第 ${idx} 片上传`,
      );
      // 服务端回传该片 md5 —— 与我们提交的必须一致，否则这片没被正确接收
      if (r.md5 && r.md5 !== meta.md5) {
        throw new Error(`第 ${idx} 片校验不符：提交 ${meta.md5.slice(0, 12)}… 服务端回 ${r.md5.slice(0, 12)}…`);
      }
      doneSet.add(idx);
      doneBytes += meta.size;
      writeState(sp, { remote, uploadid: pre.uploadid, done: [...doneSet].sort((a, b) => a - b), sliceSize, sha256: digest.sha256, updatedAt: Date.now() });
      prog.tick(doneBytes);
    }
    prog.done();

    // 建档：正式生成网盘文件。返回的 md5 是**网盘侧闭源变种**，只作身份标识。
    const cr = await withRetry(
      () => createFile(token, { path: remote, size: digest.size, blockList: digest.blockList, uploadid: pre.uploadid }),
      retries, '建档',
    );
    // 端到端核对：建档成功不等于远端就是我们要的那份 —— 查一眼远端实际大小
    try {
      const items = await listDir(token, remote.slice(0, remote.lastIndexOf('/')) || '/', 200);
      const hit = items.find((i) => i.path === (cr.path || remote));
      if (!hit) {
        say('  （远端大小核对跳过：刚建的文件还没出现在目录列表里）');
      } else if (Number(hit.size) !== digest.size) {
        throw new Error(`远端大小对不上：本地 ${digest.size}，远端 ${hit.size}`);
      } else {
        say(`  远端大小核对通过：${hit.size} 字节`);
      }
    } catch (e) {
      if (e.message.startsWith('远端大小对不上')) throw e;
      say(`  （远端大小核对跳过：${e.message}）`);
    }

    const seconds = (Date.now() - t0) / 1000;
    // 状态文件用完了：删掉，避免下次误当续传（网盘上已有完整文件）
    try { unlinkSync(sp); } catch {}

    const speed = digest.size / Math.max(seconds, 0.001);
    say(`  完成：${cr.path || remote} · ${human(digest.size)} · ${seconds.toFixed(1)}s · ${human(speed)}/s${resumed ? ' · 续传' : ''}`);
    say(`  网盘 md5（闭源变种，仅作身份标识）：${cr.md5 || '(无)'}`);

  const entry = {
      ts: new Date().toISOString(), op: 'upload', local: file, remote: cr.path || remote,
      bytes: digest.size, sha256: digest.sha256, md5_local: digest.md5,
      sliceSize, blockList: digest.blockList, blocks: digest.blocks,
      seconds: Number(seconds.toFixed(2)), speed_bps: Math.round(speed),
      netdisk_md5: cr.md5 || null, fs_id: cr.fs_id || null, resumed,
    };
    appendLedger(entry);

    return {
      remote: cr.path || remote, fs_id: cr.fs_id || null, bytes: digest.size,
      sha256: digest.sha256, blocks: digest.blocks.length, resumed,
      seconds: Number(seconds.toFixed(2)), speed_bps: Math.round(speed),
      netdisk_md5: cr.md5 || null,
    };
  } finally {
    releaseLock(lockPath);
  }
}

// ================= 下载 =================
async function cmdDownload() {
  const remote = opt.remote;
  const to = opt.to ? resolve(opt.to) : null;
  if (!remote) throw new Error('需要 --remote=/apps/bdpan/<路径>');
  if (!to) throw new Error('需要 --to=<本地路径>');

  const token = resolveToken();
  const parent = remote.slice(0, remote.lastIndexOf('/')) || '/';

  // 找 fsid（远端路径 → fsid）
  const items = await listDir(token, parent, 200);
  const hit = items.find((i) => i.path === remote);
  if (!hit) throw new Error(`远端找不到：${remote}`);

  const link = await downloadLink(token, hit.fs_id);
  const total = link.size || statSync(to, { throwIfNoEntry: false })?.size || 0;

  if (opt['dry-run']) {
    say(`  [dry-run] 本会把 ${remote}（${human(total)}）下载到 ${to}`);
    return { dryRun: true, remote, to, bytes: total };
  }

  // 断点续传：本地 .part 已存在且没下完 → 用 Range 接着下
  const partPath = `${to}.part`;
  let done = 0;
  if (existsSync(partPath)) {
    const partSize = statSync(partPath).size;
    if (total && partSize > total) {
      // 本地残片比远端还大：本地坏了，续传会直接 416。丢掉重来。
      unlinkSync(partPath);
      say('  本地 .part 比远端还大（残片损坏），丢弃重来');
    } else {
      done = partSize;
      say(`  发现未完成的 .part（${human(done)}），从断点继续`);
    }
  }
  if (existsSync(to) && (!total || statSync(to).size === total)) {
    say(`  目标已存在且大小一致，跳过：${to}`);
    const sha = sha256File(to);
    if (expect && expect !== sha) {
      throw new Error(`已存在文件的 sha256 与期望不符：期望 ${expect}，实际 ${sha}`);
    }
    return { to, bytes: total, sha256: sha, skipped: true };
  }

  // 校验期望值：显式 --expect-sha256 优先；没给就查台账里这条 remote **上传时**记下的
  // sha256 —— 「传上去再下回来」的闭环校验就不需要手工复制哈希了。
  let expect = opt['expect-sha256'] || null;
  if (!expect) {
    const hit = lookupLedgerSha(remote);
    if (hit) { expect = hit.sha256; say(`  台账里有这条的上传记录（${hit.ts}），自动按其 sha256 校验`); }
  }

  const headers = done > 0 ? { Range: `bytes=${done}-` } : {};
  const res = await timedFetch(link.dlink, { headers }, 1_800_000); // 30 分钟：大包在慢网速下也要够
  if (!res.ok && res.status !== 206) {
    throw new XpanError(`下载 HTTP ${res.status}`, { status: res.status });
  }
  const contentLength = Number(res.headers.get('content-length') || 0);
  const grandTotal = total || (contentLength + done);

  mkdirSync(dirname(to), { recursive: true });
  const outStream = createWriteStream(partPath, { flags: done > 0 ? 'a' : 'w' });
  const prog = makeProgress(grandTotal, '下载中');
  prog.tick(done);
  const t0 = Date.now();
  let written = done;
  try {
    for await (const chunk of res.body) {
      if (!outStream.write(chunk)) await new Promise((r) => outStream.once('drain', r));
      written += chunk.length;
      prog.tick(written);
    }
  } finally {
    await new Promise((r) => outStream.end(r));
  }
  prog.done();
  renameSync(partPath, to);

  const seconds = (Date.now() - t0) / 1000;
  const speed = (written - done) / Math.max(seconds, 0.001);
  say(`  完成：${to} · ${human(written)} · ${seconds.toFixed(1)}s · ${human(speed)}/s${done > 0 ? '（续传）' : ''}`);

  // 校验：sha256 是我们的尺子（网盘 md5 复现不出来，不能用）
  const sha = sha256File(to);
  if (expect) {
    if (expect !== sha) {
      throw new Error(`sha256 校验失败：期望 ${expect}，实际 ${sha}`);
    }
    say(`  sha256 校验通过：${sha}`);
  } else {
    say(`  sha256 ${sha}`);
  }

  const entry = {
    ts: new Date().toISOString(), op: 'download', remote, to,
    bytes: written, sha256: sha, netdisk_md5: link.netdiskMd5 || null,
    seconds: Number(seconds.toFixed(2)), speed_bps: Math.round(speed), resumed: done > 0,
  };
  appendLedger(entry);
  return { to, bytes: written, sha256: sha, sha256Source: opt['expect-sha256'] ? 'flag' : (expect ? 'ledger' : 'none'), seconds: Number(seconds.toFixed(2)), speed_bps: Math.round(speed), resumed: done > 0 };
}

// ================= 哈希 / 台账 =================
async function cmdHash() {
  const file = opt.file ? resolve(opt.file) : null;
  if (!file) throw new Error('需要 --file=<本地文件>');
  // hash 的分片展示要和 upload 实际用的一致 → 同样按会员等级自动选。
  // 想纯离线算就显式给 --slice=4MB。
  const token = resolveToken();
  const sliceSize = checkSlice(parseSize(opt.slice, await defaultSlice(token)));
  const d = digestFile(file, sliceSize);
  say(`  sha256 ${d.sha256}`);
  say(`  md5    ${d.md5}`);
  say(`  ${d.blocks.length} 片（每片 ${human(sliceSize)}）`);
  const shownN = Math.min(d.blocks.length, 20);
  for (const b of d.blocks.slice(0, shownN)) say(`    #${b.index} ${human(b.size).padStart(8)}  md5 ${b.md5}  sha256 ${b.sha256.slice(0, 16)}…`);
  if (d.blocks.length > shownN) say(`    …… 还有 ${d.blocks.length - shownN} 片（完整清单在 stdout 的 blockList 里）`);
  // stdout 信封里的 blocks 也要限量：1.8GB 文件用 4MB 切片 = 450 片，
  // 全塞进 JSON 会让调用方拿到几十 KB 噪音。blockList 是全的（那才是协议要的）。
  const cap = Math.min(d.blocks.length, 50);
  return {
    file, size: d.size, sha256: d.sha256, md5: d.md5, sliceSize,
    blocks: d.blocks.slice(0, cap), blocksTotal: d.blocks.length, blockList: d.blockList,
  };
}

// 台账目录只有一个解析入口：写账本与读账本必须指向同一个地方，
// 否则会出现「upload 写进 A、ledger 读的是 B」→ 用户以为账本丢了。
function ledgerDir() {
  const d = opt['ledger-dir'] || opt.dir;
  return d ? resolve(d) : DEFAULT_STATE;
}
function ledgerPath() {
  return join(ledgerDir(), 'ledger.jsonl');
}
function appendLedger(entry) {
  const p = ledgerPath();
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(entry) + '\n');
}
// 只读文件尾部：台账只增不减，一次读全量会把内存和 stdout 一起撑爆。
function readTailLines(p, maxLines) {
  const fd = openSync(p, 'r');
  try {
    const size = statSync(p).size;
    const want = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(want);
    readSync(fd, buf, 0, want, size - want);
    let text = buf.toString('utf8');
    if (want < size) {
      const nl = text.indexOf('\n');       // 丢掉被切断的那一行
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return text.split('\n').filter(Boolean).slice(-maxLines);
  } finally { closeSync(fd); }
}
// 从台账尾部找这条 remote 最近一次 upload 记录的 sha256。
// 台账只增不减，尾部 500 条基本覆盖近期上传；找不到返回 null（调用方跳过自动校验）。
function lookupLedgerSha(remote) {
  const p = ledgerPath();
  if (!existsSync(p)) return null;
  try {
    const lines = readTailLines(p, 500);
    for (let i = lines.length - 1; i >= 0; i--) {
      let e; try { e = JSON.parse(lines[i]); } catch { continue; }
      if (e && e.op === 'upload' && e.remote === remote && e.sha256) {
        return { sha256: e.sha256, ts: e.ts };
      }
    }
  } catch { /* 台账坏了不影响下载主流程 */ }
  return null;
}

function cmdLedger() {
  const p = ledgerPath();
  if (!existsSync(p)) { say(`台账不存在：${p}`); return { ledger: p, count: 0, entries: [] }; }
  const limit = num(opt.limit, 20);
  const entries = readTailLines(p, limit)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  for (const e of entries) {
    say(`  ${e.ts}  ${e.op}  ${human(e.bytes || 0).padStart(9)}  ${e.sha256 ? e.sha256.slice(0, 12) + '…' : ''}  ${e.remote || e.to || ''}`);
  }
  if (entries.length >= limit) say(`  （只显示最后 ${limit} 条；--limit 调整，全量在 ${p}）`);
  return { ledger: p, count: entries.length, shown: entries.length, entries };
}

// ---------- 分派 ----------
// 只有「直接跑这个文件」才走 CLI；被 import 时只导出函数（自测要测状态文件逻辑）。
const COMMANDS = { upload: cmdUpload, download: cmdDownload, hash: cmdHash, ledger: cmdLedger };
export { cmdUpload, cmdDownload, cmdHash, cmdLedger };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (!cmd || !COMMANDS[cmd]) {
      process.stderr.write('用法: transfer.mjs <upload|download|hash|ledger> [选项]\n');
      process.exit(1);
    }
    const data = await COMMANDS[cmd]();
    process.stdout.write(JSON.stringify({ ok: true, command: cmd, data }) + '\n');
    process.exit(0);
  } catch (e) {
    // say() 已经实时写过了，这里不要再重放 out —— 否则每行日志都会出现两遍。
    process.stdout.write(JSON.stringify({ ok: false, error: e.message, detail: e.detail || null }) + '\n');
    process.exit(1);
  }
}