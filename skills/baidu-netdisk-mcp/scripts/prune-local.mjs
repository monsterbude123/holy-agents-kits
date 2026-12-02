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
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parseArgs, human } from './args.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const opt = parseArgs(process.argv.slice(2));
const yes = !!opt.yes;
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

// ---- 收集待删对象：台账里「真传过字节」的模型的**全部文件**（本体 + 同名附件） ----
const models = new Map();
let bad = 0;
for (const line of readFileSync(ledgerFile, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let e; try { e = JSON.parse(line.replace(/^﻿/, '')); } catch { bad++; continue; }
  if (!e || !e.model || !e.files) continue;
  if ((e.upload_speed_bps || 0) <= 0 && !e.upload_skipped) continue;  // 没真传过的记录不算
  models.set(e.model, e);
}
if (bad) say(`[warn] 台账有 ${bad} 行解析失败（已跳过）`);

const targets = [];
for (const [model, e] of models) {
  if (opt.model && resolve(model) !== resolve(opt.model)) continue;
  for (const rec of e.files) {
    const p = join(dirname(model), rec.original);
    if (existsSync(p)) targets.push({ p, rec, model });
  }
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
