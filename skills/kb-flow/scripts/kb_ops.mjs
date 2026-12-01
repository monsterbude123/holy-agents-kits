// kb_ops.mjs — 知识库运营库（status/list/verify 的可测纯函数 + 语料扫描/frontmatter 解析）。
// 只依赖标准库；kb.mjs 负责不纯的部分（spawn 探针、打印、删除执行）。

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP_DIRS = new Set(['.kb', '.docmap', '.git', 'node_modules', 'images', 'study']);
const FRONT_RE = /^---\s*\n([\s\S]*?)\n---/;
const FIELD = (name) => new RegExp(`^${name}:\\s*"?([^"\\n]*)"?\\s*$`, 'm');

export function frontField(text, name) {
  const fm = text.match(FRONT_RE);
  const body = fm ? fm[1] : text.slice(0, 600);
  const m = body.match(FIELD(name));
  return m ? m[1].trim() : '';
}

function docTypeOf(relpath, text) {
  const fm = frontField(text, 'doc_type');
  if (fm) return fm;
  const name = relpath.split('/').pop().toLowerCase();
  if (name === 'transcript.md') return 'transcript';
  if (name === 'note.md' || relpath.includes('/study/')) return 'study-note';
  return 'article';
}

/** 扫 KB 树全部 md（跳过派生目录），解析 frontmatter；上限 limit 防无界扫描。 */
export function scanCorpus(kbRoot, { limit = 1000 } = {}) {
  const out = [];
  const walk = (dir) => {
    if (out.length >= limit) return;
    for (const name of readdirSync(dir)) {
      if (out.length >= limit) return;
      const p = join(dir, name);
      let s;
      try { s = statSync(p); } catch { continue; }
      if (s.isDirectory()) {
        if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
        walk(p);
      } else if (name.endsWith('.md') && s.size > 0) {
        const text = readFileSync(p, 'utf8');
        const rel = relative(kbRoot, p).replace(/\\/g, '/');
        out.push({
          relpath: rel,
          abs: p,
          size: s.size,
          mtimeMs: s.mtimeMs,
          docType: docTypeOf(rel, text),
          title: frontField(text, 'title') || name,
          author: frontField(text, 'author'),
          sourceUrl: frontField(text, 'source_url'),
          capturedAt: frontField(text, 'captured_at'),
          archiveSha: frontField(text, 'archive_sha'),
        });
      }
    }
  };
  walk(kbRoot);
  return out;
}

export function readManifest(kbRoot) {
  const path = join(kbRoot, '.kb', 'manifest.json');
  if (!existsSync(path)) return { exists: false, path, data: {} };
  try { return { exists: true, path, data: JSON.parse(readFileSync(path, 'utf8')) }; }
  catch { return { exists: true, path, data: {}, broken: true }; }
}

/** status 报告：语料统计 + 索引新鲜度（陈旧=语料 mtime 晚于 manifest 文件）。 */
export function buildStatus(entries, manifestInfo, model, kbRoot) {
  const byDocType = {}, bySource = {};
  for (const e of entries) {
    byDocType[e.docType] = (byDocType[e.docType] || 0) + 1;
    const src = e.relpath.split('/')[0];
    bySource[src] = (bySource[src] || 0) + 1;
  }
  const manifest = manifestInfo.data;
  const indexedFiles = Object.keys(manifest).length;
  const chunks = Object.values(manifest).reduce((n, m) => n + (m.chunk_ids?.length || 0), 0);
  const stale = manifestInfo.exists
    ? entries.filter((e) => !manifest[e.relpath]).map((e) => e.relpath)
    : entries.map((e) => e.relpath); // 没建过索引 = 全部未索引
  let lastIndexedAt = null;
  if (manifestInfo.exists) {
    try { lastIndexedAt = new Date(statSync(manifestInfo.path).mtimeMs).toISOString(); } catch { /* 忽略 */ }
  }
  const orphanManifest = Object.keys(manifest).filter((rel) => !entries.some((e) => e.relpath === rel));
  return {
    // 键名用下划线（与 kb-mcp kb_stats / search 结果一致——JSON 是给 agent 消费的 API 面，命名必须统一）
    model: Object.values(manifest)[0]?.model || model,
    md_files: entries.length,
    indexed_files: indexedFiles,
    chunks,
    by_doc_type: byDocType,
    by_source: bySource,
    last_indexed_at: lastIndexedAt,
    stale_count: stale.length,
    stale_sample: stale.slice(0, 5),
    orphan_manifest: orphanManifest,
    docmap_built: existsSync(join(kbRoot, '.docmap', 'docmap.db')),
  };
}

/** list 行构建（过滤 + 排序 + 限行 + 索引状态标注）。 */
export function buildList(entries, manifestInfo, { source = '', type = '', limit = 50 } = {}) {
  const manifest = manifestInfo.data;
  const rows = entries
    .filter((e) => (!source || e.relpath.startsWith(source + '/')) && (!type || e.docType === type))
    .map((e) => ({
      relpath: e.relpath, docType: e.docType, title: e.title.slice(0, 40),
      author: e.author, sizeKB: Math.round(e.size / 1024 * 10) / 10,
      mtime: new Date(e.mtimeMs).toISOString().slice(0, 10),
      indexed: Boolean(manifest[e.relpath]),
    }))
    .sort((a, b) => (a.relpath < b.relpath ? -1 : 1));
  return { total: rows.length, rows: rows.slice(0, limit) };
}

/** 语料完整性对账：KB 条目 ↔ 采集条目 sidecar（sha）+ zip 在档。无对应采集条目时按媒体/手工来源跳过对账。 */
export function verifyCorpus(entries, kbRoot, collectionRoot) {
  const report = [];
  const seen = new Set();
  for (const e of entries) {
    const parts = e.relpath.split('/');
    if (parts.length < 2) continue; // 顶层散文件不是条目
    const entryId = parts.slice(0, 2).join('/');
    if (seen.has(entryId)) continue;
    seen.add(entryId);
    const checks = [];
    const colDir = collectionRoot ? join(collectionRoot, ...entryId.split('/')) : null;

    if (colDir && existsSync(join(colDir, 'metadata.json'))) {
      let sidecar = null;
      try { sidecar = JSON.parse(readFileSync(join(colDir, 'metadata.json'), 'utf8')); }
      catch (err) { checks.push(['采集 sidecar 可解析', false, String(err).slice(0, 80)]); }
      if (sidecar) {
        if (sidecar.raw_html_sha256) {
          const ok = Boolean(e.archiveSha) && e.archiveSha === sidecar.raw_html_sha256;
          checks.push(['archive_sha 对账', ok, ok ? '一致' : `KB=${(e.archiveSha || '空').slice(0, 8)} 采集=${String(sidecar.raw_html_sha256).slice(0, 8)}`]);
        }
        const zipAbs = join(collectionRoot, parts[0], `${parts[1]}.zip`);
        checks.push(['采集 zip 在档', existsSync(zipAbs), existsSync(zipAbs) ? '' : `缺 ${zipAbs}`]);
      }
    } else {
      checks.push(['对应采集条目', true, '无 sidecar（媒体/手工来源），跳过 sha 对账']);
    }
    report.push({ entry: entryId, ok: checks.every((c) => c[1]), checks });
  }
  return report;
}

/** doctor 的纯检查项（环境探针由调用方传入）。 */
export function assembleDoctor(envChecks, corpusStatus, gitInfo) {
  const out = [...envChecks];
  out.push({ name: '语料文件', ok: corpusStatus.md_files > 0, detail: `${corpusStatus.md_files} 个 md` });
  out.push({ name: '向量索引', ok: corpusStatus.indexed_files > 0, detail: `${corpusStatus.indexed_files} 文件 / ${corpusStatus.chunks} chunks（model=${corpusStatus.model}）` });
  out.push({ name: '索引新鲜度', ok: corpusStatus.stale_count === 0, detail: corpusStatus.stale_count === 0 ? '语料与索引一致' : `${corpusStatus.stale_count} 个文件未索引（先跑 index）: ${corpusStatus.stale_sample.join('、')}` });
  out.push({ name: '索引孤儿', ok: corpusStatus.orphan_manifest.length === 0, detail: corpusStatus.orphan_manifest.length ? `${corpusStatus.orphan_manifest.length} 条 manifest 记录在语料树已消失（index 会自动清）` : '无' });
  out.push({ name: '导航索引', ok: corpusStatus.docmap_built, detail: corpusStatus.docmap_built ? 'docmap.db 在档' : '未建——跑 docmap build-index' });
  if (gitInfo) out.push({ name: '语料 git', ok: true, detail: gitInfo });
  return out;
}
