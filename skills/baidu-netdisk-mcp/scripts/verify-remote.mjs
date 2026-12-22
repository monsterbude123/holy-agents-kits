#!/usr/bin/env node
// verify-remote.mjs —— 「同步真的完成了吗」的判定器
//
// 为什么要有它：迁移自己的日志说「传完了」不算数 —— 那是**自己说自己**。
// 判定要走**独立路径**：用另一个 API（openapi list）把远端整棵树走一遍，
// 按路径分组求和，与台账逐条比对（缺失 / 大小不符都要报出来）。
//
// 用法：
//   node scripts/verify-remote.mjs [--dir=<台账目录>] [--root=/apps/bdpan/model-backup]
//   退出码：0 = 逐条对得上；1 = 有缺失/大小不符/没扫全（没扫全范围内的条目记「未核对」，不算缺失，#161）；
//           2 = 台账/远端读不到
//
// 删本地原件之前，这一关必须过。

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from './args.mjs';
import { resolveToken, listDir } from './xpan-api.mjs';
import { base, groupEntries, pickRepresentative, matchExpect } from './ledger.mjs';

const opt = parseArgs(process.argv.slice(2));
const ROOT = opt.root || '/apps/bdpan/model-backup';
const dir = resolve(opt.dir || process.env.MODEL_BACKUP_WORK || '.');
const ledgerFile = `${dir}/ledger.jsonl`;
const say = (...a) => process.stderr.write(a.map(String).join(' ') + '\n');

if (!existsSync(ledgerFile)) {
  say(`台账不存在: ${ledgerFile}（用 --dir 指定）`);
  process.exit(2);
}

// ---- 远端整棵树（有界：深度 4、每目录 ≤ 4000 项、全局 ≤ 5000 文件） ----
// #78：listDir 带 start **真翻页**——旧实现每轮重拉第一页，>100 项目录只会看到前 100 项、
// 其余全报「缺失」（verify 永假失败、prune 被误拦）。任何上限被撞到都**明报「未扫全」**，
// 不许静默截断装成「缺失」。
const remote = new Map();
const MAX_DEPTH = 4, MAX_PER_DIR = 4000, MAX_FILES = 5000;
const truncated = [];
// #161：被**完整枚举**过的目录 rel 路径集合。深度超限/触上限的目录不在其中 ——
// 落在这些目录里的台账条目记「未核对」，不计缺失（「没扫全」≠「远端缺失」，
// 实测 15 条假缺失全落在未下钻目录里，用户会据此重传甚至误删）。
const coveredDirs = new Set();
async function walk(dirPath, depth, rel) {
  if (depth > MAX_DEPTH) { truncated.push(`深度超限未下钻：${rel || dirPath}`); return; }
  if (remote.size >= MAX_FILES) { truncated.push(`全局文件数超上限：${rel || dirPath} 起未扫`); return; }
  let items = [], start = 0, dirTruncated = false;
  while (true) {
    const batch = await listDir(token, dirPath, 100, start);
    if (!batch.length) break;
    items.push(...batch);
    if (batch.length < 100) break;
    start += batch.length;
    if (items.length >= MAX_PER_DIR) { truncated.push(`单目录超 ${MAX_PER_DIR} 项：${rel || dirPath}（其后未扫）`); dirTruncated = true; break; }
  }
  for (const it of items) {
    if (remote.size >= MAX_FILES) { truncated.push(`全局文件数超上限：${rel || dirPath} 其余未记`); dirTruncated = true; break; }
    const p = it.path || `${dirPath}/${it.server_filename}`;
    const r = rel ? `${rel}/${it.server_filename}` : it.server_filename;
    // openapi 的 list 用 isdir（0/1）标目录 —— 用错字段就不会下钻（实测踩过）
    const isDir = Number(it.isdir) === 1 || it.dir === 1 || it.dir === true;
    if (isDir) await walk(p, depth + 1, r);
    else remote.set(r, Number(it.size || 0));
  }
  // 本目录的枚举没被任何上限打断 → 里面的文件都真核对过了
  if (!dirTruncated) coveredDirs.add(rel);
}

let token;
try { token = resolveToken(); } catch (e) { say(`拿不到 token: ${e.message}`); process.exit(2); }
try { await walk(ROOT, 1, ''); } catch (e) { say(`读远端失败: ${e.message}`); process.exit(2); }

// ---- 台账期望（选代表与 sync-table / prune-local 共用 ledger.mjs 同一把尺子） ----
const { groups, bad } = groupEntries(readFileSync(ledgerFile, 'utf8').split('\n'), (e) => (e && e.remote) ? base(e.remote) : null);
const expect = new Map();
for (const [k, list] of groups) expect.set(k, pickRepresentative(list));
if (bad) say(`[warn] 台账有 ${bad} 行解析失败（已跳过）`);

const totalRemote = [...remote.values()].reduce((a, b) => a + b, 0);
say(`远端 ${ROOT}：${remote.size} 个文件，合计 ${(totalRemote / 1073741824).toFixed(2)} GiB`);

const { missing, mismatch, unchecked, expectBytes } = matchExpect(remote, expect, ROOT, { coveredDirs });
if (truncated.length) {
  say(`[warn] 远端没扫全（${truncated.length} 处截断）——以下结论只覆盖扫到的部分：`);
  for (const t of truncated) say(`  ${t}`);
}
say(`台账期望：${expect.size} 个模型，合计 ${(expectBytes / 1073741824).toFixed(2)} GiB`);
say(`缺失：${missing.length}` + (missing.length ? ' → ' + missing.map((m) => m.split('/').pop()).join(', ') : ' ✓'));
say(`大小不符：${mismatch.length}` + (mismatch.length ? ' → ' + mismatch.map((m) => m.k.split('/').pop() + `(${m.want}≠${m.got})`).join(', ') : ' ✓'));
if (unchecked.length) say(`未核对：${unchecked.length} 条（所在目录未下钻/未扫全，不计缺失）`);

const ok = missing.length === 0 && mismatch.length === 0 && truncated.length === 0;
say(ok ? '✅ 远端与台账逐条对得上' : '❌ 有出入 —— 先别删本地');
process.stdout.write(JSON.stringify({
  ok, command: 'verify-remote',
  data: { root: ROOT, remote_files: remote.size, remote_bytes: totalRemote, expected: expect.size, expected_bytes: expectBytes, missing, mismatch, unchecked, truncated },
}) + '\n');
process.exit(ok ? 0 : 1);
