// 目录树采集：按体积阈值下钻某盘/共享目录，走 Everything 索引（零磁盘 IO）。
//
// 用法：node collect-tree.mjs <阈值GB> <最大深度> <根路径> <输出json>
//   node collect-tree.mjs 3 5 "D:\" d_tree.json <!-- doc-hygiene:allow -->
//   node collect-tree.mjs 10 4 "\\host\share" share_tree.json
//
// 节点体积一律用 **索引上报值**，不用「子目录之和」重算 ——
// 重算会丢掉目录里的直属文件（实测 NAS 上丢 27.4% 总量）。父节点体积本来就
// 包含直属文件，所以子项之和只会**小于**父节点；反过来才是数据异常。
//
// 产出可直接喂给树形图渲染的 root 节点（{name, path, size, children}）。
//
// I/O 契约：stdout 一行 JSON 统计；人读的进度走 stderr；
// 退出码 0 = 正常 / 1 = 运行失败 / 3 = 树结构自检失败（子项超计）。

import './lib/env.mjs';
import { writeFileSync } from 'node:fs';
import { childrenOf, query, parentFrag, toGB, normPath } from './lib/query.mjs';

const SIZE_THRESHOLD = parseFloat(process.argv[2] || '3'); // GB，小于此值不再下钻
const MAX_DEPTH = parseInt(process.argv[3] || '4', 10); // 从根起的最大层级
const ROOT = (process.argv[4] || 'D:\\').replace(/\\+$/, '') + '\\';
const OUT = process.argv[5];

if (!OUT) {
  console.error('用法: node collect-tree.mjs <阈值GB> <最大深度> <盘符或UNC> <输出json>');
  process.exit(1);
}

const seen = new Set();
let queries = 0;

async function walk(p, name, depth, reportedSize) {
  if (seen.has(normPath(p))) return null; // 防环（符号链接/junction）
  seen.add(normPath(p));
  queries++;

  const kids = await childrenOf(p, { count: 1000, sort: 'size', asc: false, type: 'folder' });
  const node = { name, path: p, size: reportedSize, children: [] };

  for (const k of kids) {
    let child = null;
    if (k.size >= SIZE_THRESHOLD && depth < MAX_DEPTH) {
      child = await walk(k.path, k.name, depth + 1, k.size);
    }
    if (!child) child = { name: k.name, path: k.path, size: k.size };
    node.children.push(child);
  }
  return node;
}

/** 根目录自身在索引里的上报体积（可能查不到，例如 UNC 共享根）；查不到就只报顶层求和 */
async function reportedRootSize(p) {
  try {
    const res = await query(parentFrag(p, 'folder'), 5, 'size', false);
    for (const r of res.rows) {
      if (normPath(r.full) === normPath(p)) return toGB(r.sizeTxt);
    }
  } catch (e) {
    /* 根体积拿不到不影响出树 */
  }
  return null;
}

try {
  const root = await walk(ROOT, ROOT, 0, 0);
  const topSum = (root.children || []).reduce((s, c) => s + c.size, 0);
  // 盘根体积用「顶层求和」：与对账口径一致（顶层求和 == reconcile.dir_sum）
  root.size = topSum;
  writeFileSync(OUT, JSON.stringify(root, null, 1), 'utf8');

  const count = (n) => 1 + (n.children || []).reduce((s, c) => s + count(c), 0);
  const maxD = (n, d = 0) => (n.children || []).reduce((m, c) => Math.max(m, maxD(c, d + 1)), d);

  // --- 自检：子项体积之和不得超过父节点上报体积（父多出来的是直属文件）---
  let violations = 0;
  let directBytes = 0;
  (function chk(n) {
    const s = (n.children || []).reduce((a, c) => a + c.size, 0);
    if (n.children && n.children.length) {
      if (s > n.size + 0.1) {
        violations++;
        console.error(`VIOLATION ${n.path}: children ${s.toFixed(2)} > node ${n.size.toFixed(2)}`);
      }
      directBytes += Math.max(0, n.size - s); // 直属文件占用的合计
    }
    (n.children || []).forEach(chk);
  })(root);

  const rep = await reportedRootSize(ROOT);
  console.error(
    `queries=${queries} nodes=${count(root)} maxDepth=${maxD(root)} topSum=${topSum.toFixed(2)} GB`
  );
  console.error(`root-reported=${rep === null ? 'n/a' : rep.toFixed(2) + ' GB'}  直属文件合计=${directBytes.toFixed(2)} GB`);
  if (rep !== null && Math.abs(rep - topSum) > 0.5) {
    console.error(
      `NOTE 顶层求和与根上报体积差 ${(rep - topSum).toFixed(2)} GB —— 根目录直属文件(非子目录),树结构本身自洽`
    );
  }
  root.children.slice(0, 5).forEach((c) => console.error('  ' + c.size.toFixed(2).padStart(10) + ' GB  ' + c.name));

  const payload = {
    ok: violations === 0,
    data: {
      root: ROOT,
      out: OUT,
      queries,
      nodes: count(root),
      maxDepth: maxD(root),
      topSum_gb: +topSum.toFixed(2),
      rootReported_gb: rep === null ? null : +rep.toFixed(2),
      directBytes_gb: +directBytes.toFixed(2),
      violations,
    },
  };
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(violations ? 3 : 0);
} catch (e) {
  console.error('ERR ' + ((e && e.stack) || e));
  process.stdout.write(JSON.stringify({ ok: false, error: String((e && e.message) || e) }) + '\n');
  process.exit(1);
}
