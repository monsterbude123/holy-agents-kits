#!/usr/bin/env node
// restore-check.mjs —— 抽查恢复：把网盘上的备份取回来并**独立校验**
//
// 为什么单独一个脚本：`transfer.mjs download` 只下一个文件，`model-backup.mjs restore`
// 只认一个包。分卷的备份要「下载全部卷 → 合并 → 解包 → 逐文件 sha256 校验」四步，
// 手拼容易漏卷、容易忘合并 —— 而**备份的价值全在「能不能原样取回」这一步**。
//
// 用法：
//   node scripts/restore-check.mjs --model=<本地模型路径> [--dir=<台账目录>] [--to=<还原目录>]
//                                 [--keep] [--dry-run]
//
// 判据：还原出来的文件 sha256 == 台账里包内 manifest 记的那个 sha256。
// 不一致 → 退出码 1。

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, human } from './args.mjs';
import { sha256File } from './hashes.mjs';

const argv = process.argv.slice(2);
// 本脚本**没有子命令** —— argv 全是参数，不能像别的脚本那样把 argv[0] 当命令吃掉
const opt = parseArgs(argv);
const dryRun = !!opt['dry-run'];
const HERE = dirname(fileURLToPath(import.meta.url));
const TRANSFER = join(HERE, 'transfer.mjs');
const BACKUP = join(HERE, 'model-backup.mjs');
const PASSWORD = opt.password || process.env.MODEL_BACKUP_PASSWORD || 'ai123456';

function say(...a) { process.stderr.write(a.map(String).join(' ') + '\n'); }
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.stderr) process.stderr.write(r.stderr);
  let payload = null;
  try { payload = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}'); } catch { payload = null; }
  return { code: r.status, payload, stdout: r.stdout || '' };
}

// ---- 1. 从台账里找到这个模型的记录 ----
const dir = resolve(opt.dir || process.env.MODEL_BACKUP_WORK || join(process.env.HOME || '', '.model-backup-packs'));
const ledgerFile = join(dir, 'ledger.jsonl');
if (!existsSync(ledgerFile)) throw new Error(`台账不存在: ${ledgerFile}（用 --dir 指定）`);

const target = opt.model ? resolve(opt.model) : null;
if (!target) throw new Error('需要 --model=<本地模型路径>（台账里记的原始路径）');

let hit = null;
for (const line of readFileSync(ledgerFile, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let e; try { e = JSON.parse(line.replace(/^﻿/, '')); } catch { continue; }
  if (!e || !e.model) continue;
  if (resolve(e.model) === target) hit = e;   // 取最后一条
}
if (!hit) throw new Error(`台账里没有这个模型: ${target}`);
const base = String(hit.remote).replace(/\.\d{3}$/, '');
const parts = Array.isArray(hit.remotes) && hit.remotes.length ? hit.remotes : [hit.remote];
const rec = (hit.files || []).find((f) => f.original === basename(hit.model)) || (hit.files || [])[0];

say(`模型     ${hit.model}`);
say(`角色     ${hit.role || '-'}   大小 ${human(hit.bytes || 0)}   分卷 ${parts.length}`);
say(`网盘     ${base}`);
say(`期望 sha ${rec ? rec.sha256 : '(台账没记)'}   [${basename(hit.model)}]`);

if (dryRun) {
  say('\n[dry-run] 计划：');
  for (const p of parts) say(`  下载 ${p}`);
  say(`  合并 → 解包 → 校验 → ${opt.to || '<还原目录>'}`);
  process.stdout.write(JSON.stringify({ ok: true, command: 'restore-check', data: { dryRun: true, model: hit.model, remote: base, parts } }) + '\n');
  process.exit(0);
}

// ---- 2. 下载全部分卷 ----
const work = resolve(opt['work-dir'] || join(dir, 'restore'));
mkdirSync(work, { recursive: true });
const localBase = join(work, basename(base));
const downloaded = [];
for (const p of parts) {
  const suffix = p.slice(base.length);          // '' 或 '.001'
  const to = localBase + suffix;
  if (existsSync(to) && statSync(to).size > 0) { say(`  已有 ${basename(to)}，跳过下载`); downloaded.push(to); continue; }
  say(`  下载 ${p}`);
  const r = run(process.execPath, [TRANSFER, 'download', `--remote=${p}`, `--to=${to}`]);
  if (!r.payload || r.payload.ok !== true) throw new Error(`下载失败 ${p}: ${(r.payload && r.payload.error) || r.code}`);
  downloaded.push(to);
}

// ---- 3. 合并 + 解包 + 校验 ----
const to = resolve(opt.to || join(work, 'restored'));
mkdirSync(to, { recursive: true });
say(`  还原 → ${to}`);
const r = run(process.execPath, [BACKUP, 'restore', `--pack=${localBase}`, `--to=${to}`, `--password=${PASSWORD}`]);
if (!r.payload || r.payload.ok !== true) throw new Error(`还原失败: ${(r.payload && r.payload.error) || r.code}`);
const data = r.payload.data || {};
if (data.bad && data.bad.length) throw new Error(`包内校验不通过: ${JSON.stringify(data.bad)}`);

// ---- 4. 独立再校验一次：还原出来的文件 sha256 == 台账记的 sha256 ----
const restored = join(to, basename(hit.model));
if (!existsSync(restored)) {
  const found = (data.files || []).map((f) => f.original).filter(Boolean);
  throw new Error(`还原目录里找不到 ${basename(hit.model)}（现有：${found.join(', ')}）`);
}
const got = await sha256File(restored);
const want = rec ? rec.sha256 : null;
const ok = !want || got === want;
say(`  还原文件 sha256 ${got.slice(0, 16)}…  ${want ? (ok ? '== 台账 ✓' : `!= 台账 ${want.slice(0, 16)}… ✗`) : '(台账没记期望值)'}`);

if (!opt.keep) {
  for (const p of downloaded) { try { rmSync(p, { force: true }); } catch {} }
}
process.stdout.write(JSON.stringify({
  ok, command: 'restore-check',
  data: { model: hit.model, remote: base, parts: parts.length, restored, sha256: got, expected: want, verified: ok },
}) + '\n');
process.exit(ok ? 0 : 1);
