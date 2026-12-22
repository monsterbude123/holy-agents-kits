#!/usr/bin/env node
// restore-check.mjs —— 抽查恢复：把网盘上的备份取回来并**独立校验**
//
// 为什么单独一个脚本：`transfer.mjs download` 只下一个文件，`model-backup.mjs restore`
// 只认一个包。分卷的备份要「下载全部卷 → 合并 → 解包 → 逐文件 sha256 校验」四步，
// 手拼容易漏卷、容易忘合并 —— 而**备份的价值全在「能不能原样取回」这一步**。
//
// 用法：
//   node scripts/restore-check.mjs --model=<本地模型路径> [--dir=<台账目录>] [--to=<还原目录>]
//                                 [--keep] [--dry-run] [--timeout-ms=<单卷下载上限毫秒，默认 30 分钟>]
//
// 判据：还原出来的文件 sha256 == 台账里包内 manifest 记的那个 sha256。
// 退出码三态（#165）：0 = 通过 / 1 = 失败（下载失败、校验不符、台账未命中等）/ 2 = 下载挂起或超时
//   （看门狗：.part 连续 6 个 5s 周期无增长，或超过 --timeout-ms；残片 .part 保留，重跑断点续传）。
// 口令大小写敏感：默认值全小写；实包口令大小写不同时必须显式 --password 传入。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, num, human } from './args.mjs';
import { sha256File } from './hashes.mjs';
import { modelCandidates } from './ledger.mjs';

const argv = process.argv.slice(2);
// 本脚本**没有子命令** —— argv 全是参数，不能像别的脚本那样把 argv[0] 当命令吃掉
const opt = parseArgs(argv);
const dryRun = !!opt['dry-run'];
const HERE = dirname(fileURLToPath(import.meta.url));
const TRANSFER = join(HERE, 'transfer.mjs');
const BACKUP = join(HERE, 'model-backup.mjs');
const PASSWORD = opt.password || process.env.MODEL_BACKUP_PASSWORD || 'ai123456';
// #165 现象 2：zip 口令大小写敏感——默认值全小写；实包口令大小写不同必须显式 --password
// （解包失败的报错会附「口令/大小写」候选原因，不再让人对着解压错误猜）。
// #165 现象 1：下载看门狗——单卷上限 --timeout-ms / MODEL_BACKUP_TIMEOUT_MS（默认 30 分钟），
// 期间每 5s 查 .part 增长，连续 6 个周期无增长判挂起；kill 后 .part 保留，重跑断点续传。
const TIMEOUT_MS = num(opt['timeout-ms'] ?? (process.env.MODEL_BACKUP_TIMEOUT_MS || undefined), 1800000);
const STALL_CYCLE_MS = 5000;
const STALL_CYCLES = 6;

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
const keys = [];               // #165 现象 3：收集全部台账键，未命中报错时做模糊候选
for (const line of readFileSync(ledgerFile, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let e; try { e = JSON.parse(line.replace(/^﻿/, '')); } catch { continue; }
  if (!e || !e.model) continue;
  keys.push(String(e.model));
  if (resolve(e.model) === target) hit = e;   // 取最后一条
}
if (!hit) {
  // #165 现象 3：这条报错在「台账真没有」与「调用方路径被空格截断」两种情形下都会出现——
  // 回显收到的完整原始参数 + 台账键模糊候选，让「路径传错」与「数据缺失」一眼可分。
  const raw = opt.model;
  const cands = modelCandidates(target, keys, 5);
  throw new Error([
    `台账里没有这个模型: ${target}`,
    `  --model 收到的原始参数: ${JSON.stringify(raw == null ? null : String(raw))}（长度 ${raw == null ? 0 : String(raw).length}）`,
    `  台账键模糊候选: ${cands.length ? cands.join('\n                    ') : '（无）'}`,
    `  路径含空格时先查调用方传参有没有被截断（如 PowerShell Start-Process -ArgumentList 不自动引用），再下「数据缺失」的结论`,
  ].join('\n'));
}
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

// ---- 2. 下载全部分卷（带看门狗：#165 现象 1） ----
// downloadPart：异步 spawn transfer.mjs download，期间周期检查 .part 增长。
// 判挂起（任一即杀）：① .part 连续 6 个 5s 周期无增长（30s——覆盖实测「.part 0 字节不涨、
// 进程活着」的挂起形态）；② 总时长超 --timeout-ms（默认 30 分钟上限）。
// kill 后 .part 保留在盘上，重跑走 transfer.mjs 的 Range 断点续传。
function downloadPart(remote, to) {
  const partPath = `${to}.part`;
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [TRANSFER, 'download', `--remote=${remote}`, `--to=${to}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
    let stdout = '';
    let spawnError = null;
    let killed = null;
    let lastSize = -1;
    let stall = 0;
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('error', (err) => { spawnError = String((err && err.message) || err); });
    const timer = setInterval(() => {
      if (killed) return;
      let size = 0;
      try { size = statSync(partPath).size; } catch { /* .part 还没建出来，按 0 字节计 */ }
      if (size === lastSize) {
        stall++;
        if (stall >= STALL_CYCLES) { killed = `stall：.part 连续 ${STALL_CYCLES} 个周期（${STALL_CYCLE_MS}ms/次）无增长`; try { child.kill(); } catch {} }
      } else {
        stall = 0;
      }
      lastSize = size;
      if (!killed && Date.now() - t0 > TIMEOUT_MS) { killed = `timeout：超过 --timeout-ms=${TIMEOUT_MS}ms`; try { child.kill(); } catch {} }
    }, STALL_CYCLE_MS);
    child.on('close', (code) => {
      clearInterval(timer);
      if (killed) { resolve({ hung: true, reason: killed, partPath }); return; }
      let payload = null;
      try { payload = JSON.parse(stdout.trim().split('\n').pop() || '{}'); } catch { payload = null; }
      resolve({ hung: false, payload, code, spawnError });
    });
  });
}

const work = resolve(opt['work-dir'] || join(dir, 'restore'));
mkdirSync(work, { recursive: true });
const localBase = join(work, basename(base));
const downloaded = [];
for (const p of parts) {
  const suffix = p.slice(base.length);          // '' 或 '.001'
  const to = localBase + suffix;
  if (existsSync(to) && statSync(to).size > 0) { say(`  已有 ${basename(to)}，跳过下载`); downloaded.push(to); continue; }
  say(`  下载 ${p}`);
  const r = await downloadPart(p, to);
  if (r.hung) {
    // 三态出口（#165）：exit 2 = 超时/挂起态，与 exit 1 = 失败可区分，调用方可逐项批判
    say(`  下载挂起或超时（${r.reason}）: ${p}`);
    process.stdout.write(JSON.stringify({ ok: false, command: 'restore-check', data: { status: 'timeout', reason: r.reason, remote: p, part: r.partPath, timeoutMs: TIMEOUT_MS, hint: '残片 .part 已保留，重跑断点续传' } }) + '\n');
    process.exit(2);
  }
  if (!r.payload || r.payload.ok !== true) throw new Error(`下载失败 ${p}: ${(r.payload && r.payload.error) || r.code || r.spawnError || '无输出'}`);
  downloaded.push(to);
}

// ---- 3. 合并 + 解包 + 校验 ----
const to = resolve(opt.to || join(work, 'restored'));
mkdirSync(to, { recursive: true });
say(`  还原 → ${to}`);
const r = run(process.execPath, [BACKUP, 'restore', `--pack=${localBase}`, `--to=${to}`, `--password=${PASSWORD}`]);
// #165 现象 2：解包失败把「口令/大小写」列为候选原因——不回显口令值本身（凭据卫生），只指路大小写陷阱。
if (!r.payload || r.payload.ok !== true) throw new Error(`还原失败: ${(r.payload && r.payload.error) || r.code}。候选原因：口令或其大小写不对——zip 口令大小写敏感；实包口令与当前所用值（默认 ai123456 / MODEL_BACKUP_PASSWORD）大小写不同时必须显式 --password 传入`);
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
