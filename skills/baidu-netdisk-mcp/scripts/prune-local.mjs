#!/usr/bin/env node
// prune-local.mjs —— 迁移完成后清掉本地原件（破坏性，默认只预演）
//
// 三道关，缺一不可：
//   ① 远端与台账逐条对得上吗？→ 调 verify-remote（独立路径，不信迁移自己的日志）
//   ② 本地文件的 sha256 == 包内 manifest 记的 sha256 吗？→ 证明「归档的就是这个文件」
//   ③ 远端确实有这份备份了吗？→ 查台账里有「真传过字节」的记录
// 三道都过才删；**默认 dry-run**，要真删必须显式 --yes。
//
// 用法：
//   node scripts/prune-local.mjs --dir=<台账目录>              # 预演（默认）
//   node scripts/prune-local.mjs --dir=<台账目录> --yes        # 真删
//   node scripts/prune-local.mjs --dir=<台账目录> --model=<某个本地路径>   # 只针对一个
//
// 删的只是**模型文件**（含同名附件），目录结构保留 —— 结构本身不占地方，删了反而难恢复。

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parseArgs, human } from './args.mjs';
import { pickRepresentative, isRealTransfer, groupEntries, collectPruneTargets, collectCoverageGaps } from './ledger.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const opt = parseArgs(process.argv.slice(2));
// #81：--yes 只认裸写。parseArgs 会把 --yes=false 收成字符串 'false'（truthy），
// 旧实现 !!opt.yes 直接真删——「想关确认」变成「开删除」，破坏性开关不许这种歧义。
if (opt.yes !== undefined && opt.yes !== true) {
  say('用法错误：--yes 只能裸写（不接受 --yes=false/--yes=true 等带值形态）');
  process.exit(2);
}
const yes = opt.yes === true;
const dir = resolve(opt.dir || process.env.MODEL_BACKUP_WORK || '.');
const ledgerFile = join(dir, 'ledger.jsonl');
const say = (...a) => process.stderr.write(a.map(String).join(' ') + '\n');

function sha256File(p) {
  return new Promise((res, rej) => {
    const h = createHash('sha256');
    const s = createReadStream(p, { highWaterMark: 4 * 1024 * 1024 });
    s.on('data', (d) => h.update(d));
    s.on('end', () => res(h.digest('hex')));
    s.on('error', rej);
  });
}

if (!existsSync(ledgerFile)) { say(`台账不存在: ${ledgerFile}`); process.exit(2); }

// ---- ① 远端核对（独立路径） ----
say('① 核对远端…');
const v = spawnSync(process.execPath, [join(HERE, 'verify-remote.mjs'), `--dir=${dir}`], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
if (v.stderr) process.stderr.write(v.stderr);
let vp = null; try { vp = JSON.parse((v.stdout || '').trim().split('\n').pop() || '{}'); } catch {}
if (!vp || vp.ok !== true) { say('❌ 远端与台账对不上 —— 一个都不删'); process.exit(1); }

// ---- 收集待删对象：代表记录（真传过的最后一条，与 verify/sync-table 同一把尺子，#79）----
// 的**全部文件**（本体 + 同名附件）。代表没真传过 = 第③关不过，这个模型不许删。
const { groups, bad } = groupEntries(readFileSync(ledgerFile, 'utf8').split('\n'), (e) => (e && e.model && e.files) ? e.model : null);
const models = new Map();
for (const [k, list] of groups) {
  const rep = pickRepresentative(list);
  if (rep && isRealTransfer(rep)) models.set(k, rep);
}
if (bad) say(`[warn] 台账有 ${bad} 行解析失败（已跳过）`);

const targets = collectPruneTargets(models, opt.model, existsSync);

// #162 覆盖度缺口报告（**只报告，删除行为零变化**）：prune 只删包内 files[] 清单里的文件，
// 源目录里同前缀但没进包的文件（预览视频 / sha256 旁注等）会留在原地，且网盘上没有副本 ——
// 不显式报出来，「prune 核对通过 = 清干净了」就是错觉（实测 48 个模型里 15 个有）。
// 目录读不了 → 当空跳过：报告路径不挡删除主流程。
const gaps = collectCoverageGaps(models, opt.model, (d) => {
  try { return readdirSync(d).filter((n) => statSync(join(d, n)).isFile()); } catch { return []; }
});
if (gaps.length) {
  say(`[warn] ${gaps.length} 个模型有未进包的同前缀文件（prune 不会删它们，网盘上没有副本，不要按模型目录整目录清空）：`);
  for (const g of gaps) say(`  ${g.model} → ${g.files.join(', ')}`);
}

if (!targets.length) { say('没有可删的本地文件（模型可能已经清过了）'); process.exit(0); }

// ---- ②③ 逐个核对 sha256 ----
say(`②③ 核对 ${targets.length} 个本地文件的 sha256…`);
let ok = 0, bytes = 0;
const keep = [];
for (const t of targets) {
  const size = statSync(t.p).size;
  const got = await sha256File(t.p);
  if (got !== t.rec.sha256) { keep.push({ p: t.p, want: t.rec.sha256.slice(0, 12), got: got.slice(0, 12) }); continue; }
  ok++; bytes += size;
}
say(`  核对通过 ${ok}/${targets.length}，合计 ${human(bytes)}`);
if (keep.length) {
  say('❌ 以下与归档内容不符，不删：');
  for (const k of keep) say(`  ${k.p}  期望 ${k.want} 实得 ${k.got}`);
  process.exit(1);
}

if (!yes) {
  say('\n[dry-run] 将删除以下文件（加 --yes 执行）：');
  for (const t of targets) say(`  ${t.p}`);
  say(`\n合计 ${human(bytes)}；加 --yes 才真删`);
  process.stdout.write(JSON.stringify({ ok: true, command: 'prune-local', data: { dryRun: true, count: targets.length, bytes } }) + '\n');
  process.exit(0);
}

let n = 0;
for (const t of targets) { try { unlinkSync(t.p); n++; } catch {} }
say(`\n已删除 ${n} 个本地文件（${human(bytes)}）；目录结构保留`);
process.stdout.write(JSON.stringify({ ok: true, command: 'prune-local', data: { deleted: n, bytes } }) + '\n');
process.exit(0);
