// kb_sync.mjs — 知识库备份同步的纯函数层（任务解析/扫描/变更diff/桶计划/保留策略）。
// 无副作用；kb.mjs 的 sync 命令负责 spawn transfer.mjs（上传）/ bdpan rm（剪枝）与状态落盘。
// 语义（用户拍板 2026-11-29）：
//   - 粒度：采集=仅 zip+.sha256；知识库=整 md 树（排除派生目录）
//   - 快照：日期桶 YYYY-MM-DD，每天至多一桶；无变更 → 跳过（不建桶）
//   - 保留：每任务远端保留最近 N 个桶（默认 10），超出由 bdpan rm 删除（用户已授权此删除类）
//   - 备份不镜像删除：本地删掉的条目远端保留（防误删传染）

import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const TASK_TYPES = ['baidu'];
export const TASK_SOURCES = ['collection', 'kb', 'media'];

/** 校验任务对象：返回错误消息数组（空=合法）。 */
export function validateTask(t) {
  const errs = [];
  if (!t || typeof t !== 'object') return ['task 必须是对象'];
  if (!t.id || !/^[\w-]+$/.test(t.id)) errs.push('id 必填且为 [\\w-]+');
  if (!TASK_TYPES.includes(t.type)) errs.push(`type 只支持 ${TASK_TYPES.join('/')}（ssh/local 为将来扩展）`);
  if (!TASK_SOURCES.includes(t.source)) errs.push(`source 只支持 ${TASK_SOURCES.join('/')}`);
  if (t.enable !== false && !t.source_dir) errs.push('enable 的任务必须给 source_dir');
  if (t.enable !== false && !t.remote_base) errs.push('enable 的任务必须给 remote_base（相对 /apps/bdpan/）');
  if (t.remote_base && (t.remote_base.startsWith('/') || t.remote_base.startsWith('\\') || t.remote_base.includes('..'))) {
    errs.push('remote_base 必须是相对路径（相对 /apps/bdpan/），禁绝对路径与 ..');
  }
  return errs;
}

export function parseTasks(raw, { respectEnable = true } = {}) {
  const list = (raw && Array.isArray(raw.tasks)) ? raw.tasks : [];
  return list
    .map((t) => ({ retention: 10, excludes: [], ...t }))
    .filter((t) => (respectEnable ? t.enable === true : true));
}

export function bucketId(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const SKIP_DIRS = new Set(['.kb', '.docmap', '.git', 'node_modules', 'images', 'study']);

function sha256File(path) {
  return new Promise((resolve) => {
    try {
      const h = createHash('sha256');
      const stream = createReadStream(path);
      stream.on('data', (c) => h.update(c));
      stream.on('end', () => resolve(h.digest('hex')));
      stream.on('error', () => resolve(null));
    } catch { resolve(null); }
  });
}

/** 扫描一个任务的备份文件集：Promise<[ {rel, abs, bytes, sha256} ]>。
 *  collection → 仅 *.zip 与 *.zip.sha256（网页采集条目，自包含归档）；
 *  kb → 全部文件（排除派生目录与 .gitignore）；
 *  media → 全部文件（视频/音频实体：mp4 + sidecar json + 笔记资产）。 */
export async function scanBackupFiles(sourceKind, sourceDir, excludes = [], { limit = 5000 } = {}) {
  const out = [];
  const walk = async (dir, relBase) => {
    if (out.length >= limit) return;
    for (const name of readdirSync(dir)) {
      if (out.length >= limit) return;
      const abs = join(dir, name);
      let s;
      try { s = statSync(abs); } catch { continue; }
      if (s.isDirectory()) {
        if (SKIP_DIRS.has(name) || name.startsWith('.') || excludes.includes(name)) continue;
        await walk(abs, relBase ? `${relBase}/${name}` : name);
        continue;
      }
      const rel = relBase ? `${relBase}/${name}` : name;
      if (sourceKind === 'collection') {
        if (!name.endsWith('.zip') && !name.endsWith('.zip.sha256')) continue;
      } else if (sourceKind === 'kb') {
        if (!relBase && name === '.gitignore') continue;
      }
      const sha256 = await sha256File(abs);
      if (!sha256) continue; // 读失败按缺失处理（扫描期间被移动/删除）
      out.push({ rel, abs, bytes: s.size, sha256 });
    }
  };
  await walk(sourceDir, '');
  return out;
}

/** 变更 diff：cur = 本次扫描 [{rel, abs, sha256}]，prev = 上次成功备份 {rel: sha256}。
 *  返回 {changed: [{rel, abs, sha256, reason: new|changed}], unchanged: n}；本地已删除项不影响（不镜像删除）。 */
export function diffState(cur, prev = {}) {
  const changed = [];
  let unchanged = 0;
  for (const f of cur) {
    if (!prev[f.rel]) changed.push({ ...f, reason: 'new' });
    else if (prev[f.rel] !== f.sha256) changed.push({ ...f, reason: 'changed' });
    else unchanged++;
  }
  return { changed, unchanged };
}

/** 远端对象路径：/apps/bdpan/<remote_base>/<bucket>/<rel>（remote_base 已校验为相对路径）。 */
export function remotePathFor(remoteBase, bucket, rel) {
  return `/apps/bdpan/${remoteBase}/${bucket}/${rel}`.replace(/\\/g, '/');
}

/** 保留策略：桶 id 列表降序保留前 keep 个，返回要删除的桶列表（只认 YYYY-MM-DD 形态，不碰外来目录）。 */
export function pruneBuckets(buckets, keep = 10) {
  const valid = buckets.filter((b) => /^\d{4}-\d{2}-\d{2}$/.test(b)).sort().reverse();
  return valid.slice(keep);
}

/** 远端桶路径（供 bdpan rm / listDir）：/apps/bdpan/<remote_base>/<bucket> */
export function bucketDirFor(remoteBase, bucket) {
  return `/apps/bdpan/${remoteBase}/${bucket}`;
}

/** 同日桶覆盖裁决：桶语义=当日可变快照（每天至多一桶），同日重同步应把桶带到当日最终态。
 *  transfer.mjs 拒绝覆盖（同名不同大小直接抛错）是**引擎层安全属性**，桶语义归编排层——
 *  只对「今天自己的桶」+「同名文件但大小不同」这一类护栏错误放行删后重传；
 *  历史桶（过往日期）与其它错误一律不覆盖。
 *  出处：2026-12-06 首次同日二次同步，_manifest.json 撞早晨已传中间态（远端 3899B ≠ 本地 4262B）。 */
export function shouldSameDayOverwrite(bucket, errText, today = bucketId()) {
  // 护栏正则与引擎文案的对账由 kb_sync.test.mjs 的契约断言守卫（实读 transfer.mjs 源码，#119）。
  return bucket === today && /同名文件但大小不同/.test(String(errText));
}
