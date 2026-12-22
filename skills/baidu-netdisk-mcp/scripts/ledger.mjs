// ledger.mjs —— 台账纯函数（三道关共用的同一把尺子）。不连网、不碰盘（除传入的 exists 回调）。
//
// 为什么抽出来：verify-remote / sync-table / prune-local 各自实现了「同一键多条记录选哪条代表」，
// 口径漂移过（#79）：verify/sync-table 取「第一条真传过」，prune 取「最后一条真传过」——
// 重迁场景下三道关可能对着**不同代**的记录各自判定。远端字节的真相是
// 「最近一次**真传过**（upload_speed_bps > 0 且未 upload_skipped）的上传」，所以统一为：
// **真传过的取最后一条；从没真传过（全是 skipped 记录）取最后一条**（最新口径）。
// skipped-only 的记录是否够格由调用方定（prune 第③关要求代表记录真传过才许删）。
// 全部进 selftest 回归（#80）。

import { basename, dirname, extname, join, resolve } from 'node:path';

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

// verify-remote 的匹配段抽纯：远端 Map 与期望 Map 逐键对。
// #161 分片口径：分片集取**代表记录 remotes 里记的**（这个包真传过哪几卷），
// 不再「把远端找到的所有同 base .NNN 文件求和」—— 上一次备份遗留的旧分卷会被
// 计进求和 → 假「大小不符」（实测：新包 4742460667B 与 12-02 旧分卷
// 4294967296+447493381B 同目录，求和 9484921344 ≠ 期望）。
// 记录没有 remotes（老式单文件条目）→ 只比基名本身，杂散 .NNN 不求和。
// #161 截断口径：coverage.coveredDirs = 被完整枚举过的目录 rel 路径集合；
// 期望条目的所在目录不在其中 → 进 unchecked（「没扫全」≠「远端缺失」），不计 missing。
// coverage 不传时全部按可核对处理（向后兼容）。
export function matchExpect(remote, expect, root, coverage) {
  const missing = [], mismatch = [], unchecked = [];
  let expectBytes = 0;
  const strip = (p) => { const s = String(p); return s.startsWith(root + '/') ? s.slice(root.length + 1) : s; };
  for (const [k, e] of expect) {
    expectBytes += e.bytes || 0;
    const rel = strip(k);
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (coverage && !coverage.coveredDirs.has(dir)) { unchecked.push(k); continue; }
    const parts = (Array.isArray(e.remotes) && e.remotes.length ? e.remotes : [k]).map(strip);
    const found = parts.filter((p) => remote.has(p));
    if (!found.length) { missing.push(k); continue; }
    const got = found.reduce((a, p) => a + remote.get(p), 0);
    if (got !== e.bytes) mismatch.push({ k, want: e.bytes, got });
  }
  return { missing, mismatch, unchecked, expectBytes };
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

// #162 覆盖度缺口：源目录里与模型**同前缀**、但没进包 files[].original 清单的文件 ——
// prune 只删包内清单里的文件，这些会被静默漏掉（实测 48 个已迁模型里 15 个有：
// .preview.*.mp4 / .safetensors.sha256 之类）。**只报告**：删除行为不变
// （files[] 仍是唯一依据），把「没管到的」显式说出来，免得「prune 过了 = 清干净了」。
// 同前缀口径 = 与模型基名相同，或以「基名去扩展名 + '.'」开头（与 issue 实测脚本同口径）。
// listDir(dir) 返回目录内文件名；目录读不了 → 当空（报告路径不挡删除主流程）。
export function collectCoverageGaps(models, modelFilter, listDir) {
  const gaps = [];
  for (const [model, e] of models) {
    if (modelFilter && resolve(model) !== resolve(modelFilter)) continue;
    const covered = new Set((e.files || []).map((rec) => rec.original));
    const baseName = basename(model);
    const stem = baseName.slice(0, baseName.length - extname(baseName).length).toLowerCase();
    const extra = [];
    for (const n of listDir(dirname(model)) || []) {
      if (covered.has(n)) continue;
      const low = n.toLowerCase();
      if (low === baseName.toLowerCase() || low.startsWith(stem + '.')) extra.push(n);
    }
    if (extra.length) gaps.push({ model, files: extra });
  }
  return gaps;
}

// #165 现象 3：台账键未命中时的模糊候选——「台账里没有这个模型」在台账真没有与
// 调用方路径被截断（如 PowerShell Start-Process -ArgumentList 按空格切参数）两种
// 情形下都会出现，候选让「路径传错」与「数据缺失」一眼可分。打分：双向包含=100；
// 否则公共前缀字符数（≥8 才计——只共享盘符/根斜杠视为无关，不进候选）；
// 同 basename +50。只回 score>0 的键，按分数降序（同分按字典序，保证确定性），取前 limit 条。
export function modelCandidates(target, keys, limit = 5) {
  const MIN_PREFIX = 8;
  const t = String(target || '').toLowerCase();
  if (!t) return [];
  const scored = [];
  for (const k of keys || []) {
    const kk = String(k || '').toLowerCase();
    if (!kk) continue;
    let score = 0;
    if (kk.includes(t) || t.includes(kk)) score = 100;
    else {
      let i = 0; const n = Math.min(t.length, kk.length);
      while (i < n && t[i] === kk[i]) i++;
      score = i >= MIN_PREFIX ? i : 0;
    }
    const tb = t.split(/[\\/]/).pop();
    const kb = kk.split(/[\\/]/).pop();
    if (tb && kb && tb === kb) score += 50;
    if (score > 0) scored.push({ k: String(k), score });
  }
  scored.sort((a, b) => b.score - a.score || (a.k < b.k ? -1 : (a.k > b.k ? 1 : 0)));
  return scored.slice(0, Math.max(0, limit)).map((x) => x.k);
}
