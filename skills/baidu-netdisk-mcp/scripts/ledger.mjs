// ledger.mjs —— 台账纯函数（三道关共用的同一把尺子）。不连网、不碰盘（除传入的 exists 回调）。
//
// 为什么抽出来：verify-remote / sync-table / prune-local 各自实现了「同一键多条记录选哪条代表」，
// 口径漂移过（#79）：verify/sync-table 取「第一条真传过」，prune 取「最后一条真传过」——
// 重迁场景下三道关可能对着**不同代**的记录各自判定。远端字节的真相是
// 「最近一次**真传过**（upload_speed_bps > 0 且未 upload_skipped）的上传」，所以统一为：
// **真传过的取最后一条；从没真传过（全是 skipped 记录）取最后一条**（最新口径）。
// skipped-only 的记录是否够格由调用方定（prune 第③关要求代表记录真传过才许删）。
// 全部进 selftest 回归（#80）。

import { dirname, join, resolve } from 'node:path';

// 同一模型的分片远端路径带 .NNN 后缀；台账键取去掉分片后缀的 base 路径。
export const base = (p) => String(p || '').replace(/\.\d{3}$/, '');

export function isRealTransfer(e) {
  return (e.upload_speed_bps || 0) > 0 && !e.upload_skipped;
}

// 多条记录选代表：真传过的取最后一条；没有真传过就取最后一条（最新口径）。
export function pickRepresentative(entries) {
  const list = (entries || []).filter(Boolean);
  if (!list.length) return null;
  let real = null;
  for (const e of list) if (isRealTransfer(e)) real = e;
  return real || list[list.length - 1];
}

// 台账行分组：keyFn 返回空值的行不进组；解析失败计 bad（不许静默吞，调用方必须报出来）。
export function groupEntries(lines, keyFn) {
  const groups = new Map();
  let bad = 0;
  for (const line of lines) {
    if (!line || !line.trim()) continue;
    let e;
    try { e = JSON.parse(line.replace(/^﻿/, '')); } catch { bad++; continue; }
    if (!e) continue;
    const k = keyFn(e);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  return { groups, bad };
}

// verify-remote 的匹配段抽纯：远端 Map 与期望 Map 逐键对（本体 + .NNN 分片求和）。
export function matchExpect(remote, expect, root) {
  const missing = [], mismatch = [];
  let expectBytes = 0;
  for (const [k, e] of expect) {
    expectBytes += e.bytes || 0;
    const rel = k.startsWith(root + '/') ? k.slice(root.length + 1) : k;
    const parts = [...remote.keys()].filter((r) => r === rel || (r.startsWith(rel + '.') && /^\.\d{3}$/.test(r.slice(rel.length))));
    if (!parts.length) { missing.push(k); continue; }
    const got = parts.reduce((a, p) => a + remote.get(p), 0);
    if (got !== e.bytes) mismatch.push({ k, want: e.bytes, got });
  }
  return { missing, mismatch, expectBytes };
}

// prune 的待删清单抽纯：代表记录的 files 清单 → 本地路径，存在才进 targets。
export function collectPruneTargets(models, modelFilter, fileExists) {
  const targets = [];
  for (const [model, e] of models) {
    if (modelFilter && resolve(model) !== resolve(modelFilter)) continue;
    for (const rec of e.files || []) {
      const p = join(dirname(model), rec.original);
      if (fileExists(p)) targets.push({ p, rec, model });
    }
  }
  return targets;
}
