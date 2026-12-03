// Everything 单条查询 CLI。
//
// 用法：node query.mjs "<search>" [count] [sort] [asc] [--out <file>]
//   node query.mjs 'parent:"C:\Program Files" folder:' 50 size desc <!-- doc-hygiene:allow -->
//   node query.mjs 'path:C:\ file: size:>500mb' 30 size desc <!-- doc-hygiene:allow -->
//
// sort 取 Everything 的列名（size / dm / name）；asc 传 asc 时升序。
// I/O 契约：stdout 一行 JSON 信封；人读的摘要走 stderr；失败退出 1。

import './lib/env.mjs';
import { writeFileSync } from 'node:fs';
import { query, toGB, toKB, parseTotal } from './lib/query.mjs';

const argv = process.argv.slice(2);
let outFile = null;
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out') {
    outFile = argv[++i];
    continue;
  }
  positional.push(argv[i]);
}

const [search = '', countArg, sortArg, ascArg] = positional;
const count = parseInt(countArg || '30', 10);
const sort = sortArg || 'size';
const asc = ascArg === 'asc';

function reply(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(exitCode);
}

try {
  const res = await query(search, count, sort, asc);
  const rows = res.rows.map((r) => ({
    name: r.name,
    full: r.full,
    path: r.path,
    folder: r.folder,
    mod: r.mod,
    size_gb: toGB(r.sizeTxt),
    size_kb: toKB(r.sizeTxt),
  }));

  const t = parseTotal(res.total);
  console.error(`[everything] ${search || '(全部)'} → 命中 ${t.raw}${t.truncated ? '（被 count 截断，数值不可当总量用）' : ''}`);
  for (const r of rows.slice(0, 20)) {
    console.error(`  ${r.size_gb.toFixed(2).padStart(10)} GB  ${r.full || r.name}`);
  }
  if (rows.length > 20) console.error(`  … 共 ${rows.length} 行（完整结果见 stdout）`);

  const payload = {
    ok: true,
    data: {
      search,
      total: res.total,
      count: t.count,
      truncated: t.truncated,
      rows,
    },
  };
  if (outFile) {
    writeFileSync(outFile, JSON.stringify(payload, null, 1), 'utf8');
    console.error(`[everything] 已写入 ${outFile}`);
    reply({ ok: true, data: { search, total: res.total, count: t.count, truncated: t.truncated, rows: rows.length, out: outFile } });
  }
  reply(payload);
} catch (e) {
  console.error('[everything] ERROR: ' + ((e && e.message) || e));
  reply({ ok: false, error: (e && e.message) || String(e) }, 1);
}
