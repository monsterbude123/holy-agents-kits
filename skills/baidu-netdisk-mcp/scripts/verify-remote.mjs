#!/usr/bin/env node
// verify-remote.mjs —— 「同步真的完成了吗」的判定器
//
// 为什么要有它：迁移自己的日志说「传完了」不算数 —— 那是**自己说自己**。
// 判定要走**独立路径**：用另一个 API（openapi list）把远端整棵树走一遍，
// 按路径分组求和，与台账逐条比对（缺失 / 大小不符都要报出来）。
//
// 用法：
//   node scripts/verify-remote.mjs [--dir=<台账目录>] [--root=/apps/bdpan/model-backup]
//   退出码：0 = 逐条对得上；1 = 有缺失或大小不符；2 = 台账/远端读不到
//
// 删本地原件之前，这一关必须过。

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from './args.mjs';
import { resolveToken, listDir } from './xpan-api.mjs';

const opt = parseArgs(process.argv.slice(2));
const ROOT = opt.root || '/apps/bdpan/model-backup';
const dir = resolve(opt.dir || process.env.MODEL_BACKUP_WORK || '.');
const ledgerFile = `${dir}/ledger.jsonl`;
const say = (...a) => process.stderr.write(a.map(String).join(' ') + '\n');

if (!existsSync(ledgerFile)) {
  say(`台账不存在: ${ledgerFile}（用 --dir 指定）`);
  process.exit(2);
}

const base = (p) => String(p || '').replace(/\.\d{3}$/, '');

// ---- 远端整棵树（有界：深度 4、每目录 ≤ 4000 项、全局 ≤ 5000 文件） ----
const remote = new Map();
const MAX_DEPTH = 4, MAX_PER_DIR = 4000, MAX_FILES = 5000;
async function walk(dirPath, depth, rel) {
  if (depth > MAX_DEPTH || remote.size >= MAX_FILES) return;
  let items = [], page = 1;
  while (true) {
    const batch = await listDir(token, dirPath, 100);
    if (!batch.length) break;
    items.push(...batch);
    if (batch.length < 100) break;
    if (++page * 100 > MAX_PER_DIR) break;
  }
  for (const it of items) {
    if (remote.size >= MAX_FILES) break;
    const p = it.path || `${dirPath}/${it.server_filename}`;
    const r = rel ? `${rel}/${it.server_filename}` : it.server_filename;
    // openapi 的 list 用 isdir（0/1）标目录 —— 用错字段就不会下钻（实测踩过）
    const isDir = Number(it.isdir) === 1 || it.dir === 1 || it.dir === true;
    if (isDir) await walk(p, depth + 1, r);
    else remote.set(r, Number(it.size || 0));
  }
}

let token;
try { token = resolveToken(); } catch (e) { say(`拿不到 token: ${e.message}`); process.exit(2); }
try { await walk(ROOT, 1, ''); } catch (e) { say(`读远端失败: ${e.message}`); process.exit(2); }

// ---- 台账期望（同一 base 的多条取「真传过字节」的那条） ----
const expect = new Map();
let bad = 0;
for (const line of readFileSync(ledgerFile, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let e; try { e = JSON.parse(line.replace(/^﻿/, '')); } catch { bad++; continue; }
  if (!e || !e.remote) continue;
  const k = base(e.remote);
  const real = (e.upload_speed_bps || 0) > 0 && !e.upload_skipped;
  const cur = expect.get(k);
  if (!cur || (real && !(cur.upload_speed_bps > 0 && !cur.upload_skipped))) expect.set(k, e);
}
if (bad) say(`[warn] 台账有 ${bad} 行解析失败（已跳过）`);

const totalRemote = [...remote.values()].reduce((a, b) => a + b, 0);
say(`远端 ${ROOT}：${remote.size} 个文件，合计 ${(totalRemote / 1073741824).toFixed(2)} GiB`);

let expectBytes = 0;
const missing = [], mismatch = [];
for (const [k, e] of expect) {
  expectBytes += e.bytes || 0;
  const rel = k.startsWith(ROOT + '/') ? k.slice(ROOT.length + 1) : k;
  const parts = [...remote.keys()].filter((r) => r === rel || (r.startsWith(rel + '.') && /^\.\d{3}$/.test(r.slice(rel.length))));
  if (!parts.length) { missing.push(k); continue; }
  const got = parts.reduce((a, p) => a + remote.get(p), 0);
  if (got !== e.bytes) mismatch.push({ k, want: e.bytes, got });
}
say(`台账期望：${expect.size} 个模型，合计 ${(expectBytes / 1073741824).toFixed(2)} GiB`);
say(`缺失：${missing.length}` + (missing.length ? ' → ' + missing.map((m) => m.split('/').pop()).join(', ') : ' ✓'));
say(`大小不符：${mismatch.length}` + (mismatch.length ? ' → ' + mismatch.map((m) => m.k.split('/').pop() + `(${m.want}≠${m.got})`).join(', ') : ' ✓'));

const ok = missing.length === 0 && mismatch.length === 0;
say(ok ? '✅ 远端与台账逐条对得上' : '❌ 有出入 —— 先别删本地');
process.stdout.write(JSON.stringify({
  ok, command: 'verify-remote',
  data: { root: ROOT, remote_files: remote.size, remote_bytes: totalRemote, expected: expect.size, expected_bytes: expectBytes, missing, mismatch },
}) + '\n');
process.exit(ok ? 0 : 1);
