// Everything HTTP 查询层：传输 + 解析 + 单位换算 + 查询串构造。
//
// 这一层是**只读**的：Everything 的 HTTP 服务直接回答内存索引里的结果，
// 零磁盘 IO、不枚举文件。所有上层（目录体积统计、占用排行、增量检测……）
// 都从这里取数，不要另起一套遍历。
//
// 三条已经踩死的规矩，改代码前先读 references/query-syntax.md：
//   ① HTTP 响应必须按 Buffer 收齐再整体解码 —— 分片逐片解码会让跨 TCP 分片的
//      UTF-8 多字节字符各自产生 U+FFFD 替换字符（文件名出现乱码，实测 NAS 上截成两个 U+FFFD）。
//   ② 含空格或括号的路径必须加双引号 —— parent: 漏引号静默返回 0 行；
//      path: 漏引号会把空格拆成多个搜索词，返回错结果。
//   ③ 落盘体积必须存原始精度 —— 逐项 toFixed(2) 会把大量小目录的体积整体抹掉
//      （实测某容器 21,893 个直属文件，逐项舍入后从 14.46 GB 掉到 0.69 GB）。

import './env.mjs';
import { createRequire } from 'node:module';
import { requireCred, header } from './auth.mjs';

const req = createRequire(import.meta.url);
const http = req('http');

export const HOST = process.env.EV_HOST || '127.0.0.1';
export const PORT = parseInt(process.env.EV_PORT || '12380', 10);

const QUERY_TIMEOUT_MS = parseInt(process.env.EV_TIMEOUT_MS || '30000', 10);

// ---------------------------------------------------------------------------
// 传输
// ---------------------------------------------------------------------------

/**
 * 发一条 HTTP 查询，返回响应正文（字符串）。
 * 非 200 一律 reject —— 以前任何响应体都被当成功解析，401 错误页被解析成
 * 「0 个结果」，看起来像索引是空的。
 */
export function fetch(search, count, sort, asc) {
  let p = `/?search=${encodeURIComponent(search)}&count=${count}`;
  if (sort) p += `&sort=${sort}&ascending=${asc ? 1 : 0}`;

  let cred;
  try {
    cred = requireCred(); // 凭据解析失败即抛，不静默降级成未认证
  } catch (e) {
    return Promise.reject(new Error('credential resolution failed: ' + e.message));
  }

  const headers = {};
  if (cred) headers.Authorization = header(cred);

  return new Promise((res, rej) => {
    const request = http.get({ host: HOST, port: PORT, path: p, timeout: QUERY_TIMEOUT_MS, headers }, (r) => {
      if (r.statusCode !== 200) {
        r.resume();
        return rej(
          new Error(
            r.statusCode === 401 || r.statusCode === 403
              ? `HTTP ${r.statusCode} authentication rejected — check credentials (user=${cred ? cred.user : '<none>'}, source=${cred ? cred.source : 'none'})`
              : `HTTP ${r.statusCode}`
          )
        );
      }
      // 必须先按 Buffer 收集再整体解码：分片直接 `b += d` 会让跨 TCP 分片的
      // UTF-8 多字节字符被逐片解码，各自产生 U+FFFD 替换字符（文件名乱码）。
      const chunks = [];
      r.on('data', (d) => chunks.push(d));
      r.on('end', () => res(Buffer.concat(chunks).toString('utf8')));
    });
    request.on('error', rej);
    request.on('timeout', () => {
      request.destroy();
      rej(new Error('timeout'));
    });
  });
}

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

const strip = (s) => (s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();

/** 把 Everything 返回的 HTML 表格解析成 { total, rows } */
export function parse(html) {
  const total = (html.match(/class="numresults">([^<]+)/) || [, '?'])[1];
  const rows = [];
  const re = /<tr class="trdata\d+">([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = re.exec(html))) {
    const row = m[1];
    const head = row.match(/<td class="(file|folder)">([\s\S]*?)<\/td>/);
    if (!head) continue;
    const href = (head[2].match(/<a href="([^"]+)"/) || [, ''])[1];
    rows.push({
      name: strip(head[2]),
      full: href ? decodeURIComponent(href).replace(/^\//, '') : '',
      path: strip((row.match(/class="pathdata">([\s\S]*?)<\/td>/) || [, ''])[1]),
      sizeTxt: strip((row.match(/class="sizedata">([\s\S]*?)<\/td>/) || [, ''])[1]),
      mod: strip((row.match(/class="modifieddata">([\s\S]*?)<\/td>/) || [, ''])[1]),
      folder: head[1] === 'folder',
    });
  }
  return { total, rows };
}

/**
 * 解析命中总数。Everything 的 total 是**字符串**，三种形态：
 *   "24,159 个结果"              —— 完整
 *   "1 到 400 在 26,314 结果"     —— 被 count 截断（带「在」）
 *   "0 个结果"                    —— 没命中
 * 按整数用会永远匹配不上；计数取**最后一个**数字组。
 */
export function parseTotal(raw) {
  const text = String(raw || '');
  const nums = text.match(/\d[\d,]*/g);
  const count = nums ? parseInt(nums[nums.length - 1].replace(/,/g, ''), 10) : null;
  return { raw: text, count, truncated: /在/.test(text) };
}

// ---------------------------------------------------------------------------
// 单位换算（Everything 一律以 KB 报大小）
// ---------------------------------------------------------------------------

// Everything 实际返回的是「整数 KB + 千分位」（如 1,147,476,032 KB）。
// 历史上这里只匹配整数部分，遇到小数形态会**取错数字**（"222.21 GB" 被读成 21 GB），
// 所以小数部分一并接受 —— 对整数形态的结果完全不变。
const SIZE_RE = /([\d,]+(?:\.\d+)?)\s*(KB|MB|GB|B)/i;

/** 体积文本 → GB（不预先舍入） */
export function toGB(sizeTxt) {
  const m = SIZE_RE.exec(sizeTxt || '');
  if (!m) return 0;
  const n = parseFloat(m[1].replace(/,/g, ''));
  const u = m[2].toUpperCase();
  if (u === 'B') return n / 1073741824;
  if (u === 'KB') return n / 1048576;
  if (u === 'MB') return n / 1024;
  return n;
}

/** 体积文本 → 整数 KB（落盘用这个，比 GB 更抗舍入） */
export function toKB(sizeTxt) {
  const m = SIZE_RE.exec(sizeTxt || '');
  if (!m) return 0;
  const n = parseFloat(m[1].replace(/,/g, ''));
  const u = m[2].toUpperCase();
  if (u === 'KB') return n;
  if (u === 'MB') return n * 1024;
  if (u === 'GB') return n * 1048576;
  return n / 1024;
}

// ---------------------------------------------------------------------------
// 查询串构造
// ---------------------------------------------------------------------------

/** Everything 返回的 full 用正斜杠，精确比对必须用正斜杠形式 */
export function toFwd(p) {
  return String(p || '').replace(/\\/g, '/');
}

/** 归一化路径用于相等性比较（大小写与尾分隔符不敏感） */
export function normPath(p) {
  return toFwd(p).replace(/\/+$/, '').toLowerCase();
}

/** 路径含空格或括号时必须加双引号，否则查询静默失效 */
const needsQuote = (p) => /[ ()]/.test(p);

/**
 * 规范路径形态：去掉尾部分隔符，再补**恰好一个**反斜杠。
 * 带尾反斜杠是严格前缀 —— 不会把 `Temp2` 这类兄弟目录一起命中
 * （2026-12 实测：`path:…\Temp` 命中 212,964 条，`path:…\Temp\` 命中 212,884 条，
 * 差的 80 条正是兄弟前缀与目录自身）。
 */
function canonicalPath(p) {
  return String(p).replace(/[\\/]+$/, '') + '\\';
}

/**
 * `parent:` 片段 —— 取某个目录的**直接子项**（含目录自身）。
 * 含空格/括号必须加双引号：漏引号**静默返回 0 行**，看起来像「该目录没内容」。
 */
export function parentFrag(dirPath, type = '') {
  const p = canonicalPath(dirPath);
  const frag = needsQuote(p) ? `parent:"${p}"` : `parent:${p}`;
  return type ? `${frag} ${type}:` : frag;
}

/**
 * `path:` 片段 —— 取某个目录的**全部后代**（严格子树，不含目录自身）。
 * 含空格/括号同样必须加引号（2026-12 实测：不加引号会把空格拆成多个搜索词，返回错结果）。
 */
export function pathFrag(dirPath, type = '') {
  const p = canonicalPath(dirPath);
  const frag = needsQuote(p) ? `path:"${p}"` : `path:${p}`;
  return type ? `${frag} ${type}:` : frag;
}

/** 取父目录路径；盘根的父仍是盘根 */
export function parentDir(p) {
  const s = String(p).replace(/[\\/]+$/, '');
  if (!s) return '';
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  if (i < 0) return s.length <= 2 ? s + '\\' : '';
  if (i <= 2) return s.slice(0, 2) + '\\';
  return s.slice(0, i);
}

// ---------------------------------------------------------------------------
// 组合查询
// ---------------------------------------------------------------------------

/** 发一条查询并解析成 { search, total, rawTotal, count, truncated, rows } */
export async function query(search, count = 2000, sort = 'size', asc = false) {
  const html = await fetch(search, count, sort, asc);
  const parsed = parse(html);
  const t = parseTotal(parsed.total);
  return {
    search,
    total: parsed.total,
    rawTotal: t.raw,
    count: t.count,
    truncated: t.truncated,
    rows: parsed.rows,
  };
}

/** 取某目录的直接子项（按体积倒序）；目录自身不在结果里。
 *  返回的 path 一律是**反斜杠**形态：Everything 的 full 用正斜杠，
 *  直接拿去拼 parent: 查询会因为分隔符混用而静默返回 0 行。 */
export async function childrenOf(dirPath, { count = 1000, sort = 'size', asc = false, type = '' } = {}) {
  const res = await query(parentFrag(dirPath, type), count, sort, asc);
  const base = normPath(dirPath);
  return res.rows
    .filter((r) => normPath(r.full) !== base)
    .map((r) => {
      const full = r.full.replace(/\//g, '\\');
      return { path: full, name: full.split('\\').pop(), size: toGB(r.sizeTxt), size_kb: toKB(r.sizeTxt), folder: r.folder };
    });
}

/**
 * 取某目录**自身**的体积 —— 走父目录的 `parent:` 列表再找相等的那一行。
 * 不要用 `path:<P>` 找自身：`path:` 是前缀匹配，无类型过滤时不返回目录自身；
 * 加了 `folder:` 才会把自身作为首行返回，但同时也会带回全部后代。
 */
export async function sizeOfDir(dirPath, { count = 5000 } = {}) {
  const parent = parentDir(dirPath);
  if (!parent) return null;
  const res = await query(parentFrag(parent, 'folder'), count, 'size', false);
  const target = normPath(dirPath);
  const row = res.rows.find((r) => normPath(r.full) === target);
  return row ? toGB(row.sizeTxt) : null;
}
