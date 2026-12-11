// Everything 健康闸门 —— 在任何依赖索引的下游动作之前先过这一关。
//
// 存在的理由：Everything 索引不可用时，下游若「降级」成递归遍历，会得到一份
// 又慢又不准的统计，而且看不出降级过。所以这里**阻塞**而不是兜底。
//
// 只读保证：
//   · Everything 直接回答内存索引（取文件/目录体积零磁盘 IO）
//   · fs.statfsSync 只读卷分配元数据（不枚举文件）
//   · Get-NetTCPConnection 只读套接字表（不枚举文件）
// 本文件里没有任何递归枚举。
//
// 退出码：0 = HEALTHY（可以继续）
//         2 = BLOCKED（必须停手，禁止降级到命令行扫描）
//         1 = 闸门自身跑挂了（按阻塞处理）
//
// I/O 契约：stdout 输出一行 JSON（闸门报告）；人读的检查清单走 stderr。
// 用 --json-out <路径> 可同时把同一份 JSON 落盘。

import './lib/env.mjs';
import { existsSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { requireCred, header } from './lib/auth.mjs';

// --json-out <路径>：把同一份 JSON 报告另外落盘（下游流水线拿它当输入）
const argv = process.argv.slice(2);
let JSON_OUT = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--json-out') {
    JSON_OUT = argv[++i] || null;
    break;
  }
}

const HOST = process.env.EV_HOST || '127.0.0.1';
const PORT = parseInt(process.env.EV_PORT || '12380', 10);
const STALE_HOURS = parseInt(process.env.EV_STALE_HOURS || '72', 10);
const DRIVES = (process.env.EV_DRIVES || 'C,D,E,F')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const checks = [];
const add = (name, ok, level, detail) => checks.push({ name, ok, level, detail });

let CRED = null;
let CRED_LABEL = 'none';

/** 发一个 HTTP 请求；任何响应都 resolve，只有网络/超时才 reject。
 *  调用方看 status —— 401 绝不能被当成空结果集。 */
function httpGet(pathname, opts = {}) {
  const headers = {};
  if (opts.auth && CRED) headers.Authorization = header(CRED);
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: HOST, port: PORT, path: pathname, timeout: opts.timeout || 30000, headers },
      (r) => {
        // 按 Buffer 收齐再解码（与查询层同一处修复）：分片逐片解码会让跨片的
        // UTF-8 多字节字符变成 U+FFFD。
        const chunks = [];
        r.on('data', (d) => chunks.push(d));
        r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}

function toGB(s) {
  const m = /([\d,]+)\s*(KB|MB|GB|B)/i.exec(s || '');
  if (!m) return 0;
  const n = parseFloat(m[1].replace(/,/g, ''));
  const u = m[2].toUpperCase();
  if (u === 'B') return n / 1073741824;
  if (u === 'KB') return n / 1048576;
  if (u === 'MB') return n / 1024;
  return n;
}

/** 卷元数据：只读分配表，不枚举文件 */
function driveMeta() {
  const out = [];
  for (const letter of DRIVES) {
    const root = letter + ':\\';
    try {
      if (!existsSync(root)) continue;
      const st = statfsSync(root);
      const total = st.blocks * st.bsize;
      const free = st.bavail * st.bsize;
      out.push({
        drive: letter,
        total_gb: +(total / 1073741824).toFixed(1),
        free_gb: +(free / 1073741824).toFixed(1),
        used_gb: +((total - free) / 1073741824).toFixed(1),
      });
    } catch (_) {
      /* 盘符不存在或不可读 */
    }
  }
  return out;
}

/** 套接字表：判断 HTTP 服务是否监听在非回环地址 */
function bindingAddrs() {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-NetTCPConnection -State Listen -LocalPort ${PORT} -ErrorAction SilentlyContinue).LocalAddress | Sort-Object -Unique`,
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch (_) {
    return [];
  }
}

/**
 * 定位 Everything.db —— 索引的磁盘快照，权威索引在内存里，db 的 mtime 只是新鲜度信号。
 * 顺序：EV_DB 显式指定 → 运行中的 Everything.exe 同目录 → 常见安装目录。
 * 刻意不写死任何机器上的安装路径：技能要能装到别人的机器上。
 */
function detectDbPath() {
  if (process.env.EV_DB) return process.env.EV_DB;
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-Process -Name 'Everything' -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1).Path",
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    ).trim();
    if (out) {
      const candidate = join(dirname(out), 'Everything.db');
      if (existsSync(candidate)) return candidate;
    }
  } catch (_) {
    /* 拿不到进程路径就继续找 */
  }
  for (const env of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']) {
    const base = process.env[env];
    if (!base) continue;
    const candidate = join(base, 'Everything', 'Everything.db');
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

function finish(parsed, drives, dbPath) {
  const blockers = checks.filter((c) => c.level === 'block' && !c.ok);
  const warns = checks.filter((c) => c.level === 'warn' && !c.ok);
  const verdict = blockers.length ? 'BLOCKED' : 'HEALTHY';

  const report = {
    verdict,
    gate: { host: HOST, port: PORT, stale_threshold_h: STALE_HOURS, auth: CRED_LABEL },
    checks,
    drives,
    rows: parsed ? parsed.rows : [],
  };

  console.log('=== Everything health gate: ' + verdict + ' ===');
  for (const c of checks) {
    const tag = c.ok ? (c.level === 'warn' ? 'WARN' : ' ok ') : c.level === 'block' ? 'BLOCK' : 'FAIL';
    console.log(`[${tag}] ${c.name}: ${c.detail}`);
  }
  if (blockers.length) {
    console.log('\n>>> BLOCKED: Everything is not usable.');
    console.log('>>> Do NOT fall back to command-line / recursive disk scanning.');
    console.log('>>> Report the blockage and stop. Fix Everything, then re-run.');
  }
  if (warns.length && !blockers.length) {
    console.log('\n>>> WARNINGS present - analysis may proceed, but call them out in the report.');
  }

  const payload = JSON.stringify(report);
  if (JSON_OUT) {
    try {
      writeFileSync(JSON_OUT, payload, 'utf8');
      console.error('[everything] 闸门 JSON 已写入 ' + JSON_OUT);
    } catch (e) {
      console.error('[everything] 写入 ' + JSON_OUT + ' 失败: ' + e.message);
      process.exit(1);
    }
  }
  process.stdout.write(payload + '\n');
  process.exit(blockers.length ? 2 : 0);
}

(async () => {
  // ---- 0. 凭据解析 ----
  try {
    CRED = requireCred();
    CRED_LABEL = CRED ? `${CRED.user} via ${CRED.source}` : 'none';
  } catch (e) {
    add('auth_credentials', false, 'block', `credential resolution failed: ${e.message}`);
    return finish(null, [], '');
  }
  add('auth_credentials', true, 'info', `resolved: ${CRED_LABEL}`);

  // ---- 1. 认证真的生效吗（用无凭据请求探测）----
  let unauth;
  try {
    unauth = await httpGet('/', { auth: false, timeout: 8000 });
    if (unauth.status === 401 || unauth.status === 403) {
      add('auth_enforced', true, 'info', `unauthenticated request rejected (HTTP ${unauth.status}) - server requires credentials`);
    } else {
      add(
        'auth_enforced',
        false,
        CRED ? 'warn' : 'block',
        `server returned HTTP ${unauth.status} to an UNAUTHENTICATED request - ` +
          (CRED
            ? 'configured credentials are not actually protecting the index'
            : 'index is readable by anyone who can reach this port')
      );
    }
  } catch (e) {
    add('auth_enforced', false, 'block', `could not probe auth state: ${e.message}`);
    return finish(null, [], '');
  }

  // 无凭据 + 服务端要求认证 ⇒ 什么都做不了
  if (!CRED && (unauth.status === 401 || unauth.status === 403)) {
    add(
      'auth_credentials',
      false,
      'block',
      `server requires authentication (HTTP ${unauth.status}) but no credentials are configured - set EV_USER/EV_PASS or run the auth script`
    );
    return finish(null, [], '');
  }

  // ---- 2. 带凭据的请求成功 ----
  let res;
  try {
    res = await httpGet('/', { auth: true, timeout: 8000 });
  } catch (e) {
    add('everything_http', false, 'block', `unreachable at ${HOST}:${PORT}: ${e.message}`);
    return finish(null, [], '');
  }
  if (res.status !== 200) {
    const hint =
      res.status === 401 || res.status === 403
        ? `HTTP ${res.status} - stored credentials were rejected (user=${CRED.user}, source=${CRED.source}). Re-run: $env:EV_USER='...'; $env:EV_PASS='...'; node auth.mjs --set`
        : `HTTP ${res.status}`;
    add('everything_http', false, 'block', hint);
    return finish(null, [], '');
  }
  add('everything_http', true, 'info', `HTTP 200 on ${HOST}:${PORT} as ${CRED_LABEL}, ${res.body.length} bytes`);

  // ---- 3. 索引能回答结构化查询 ----
  let parsed = null;
  try {
    const q = await httpGet('/?search=' + encodeURIComponent('path:C:\\ folder: depth:1') + '&count=32&sort=size&ascending=0', {
      auth: true,
    });
    if (q.status !== 200) throw new Error('HTTP ' + q.status);
    const html = q.body;
    const total = (html.match(/class="numresults">([^<]+)/) || [, '?'])[1];
    const rows = [];
    const re = /<tr class="trdata\d+">([\s\S]*?)<\/tr>/g;
    let m;
    while ((m = re.exec(html))) {
      const head = m[1].match(/<td class="(file|folder)">([\s\S]*?)<\/td>/);
      if (!head) continue;
      const href = (head[2].match(/<a href="([^"]+)"/) || [, ''])[1];
      rows.push({
        full: href ? decodeURIComponent(href).replace(/^\//, '') : '',
        sizeTxt: (m[1].match(/class="sizedata">([\s\S]*?)<\/td>/) || [, ''])[1].replace(/<[^>]+>/g, '').trim(),
        folder: head[1] === 'folder',
      });
    }
    parsed = { total, rows };
    const rowsOk = rows.length > 0;
    add('index_query', rowsOk, rowsOk ? 'info' : 'block', `canary "path:C:\\ folder: depth:1" -> ${rows.length} rows, Everything reports ${total}`);
  } catch (e) {
    add('index_query', false, 'block', `canary query failed: ${e.message}`);
    return finish(null, [], '');
  }

  // ---- 4. 体积真的算得出来（不能全是 0）----
  if (parsed) {
    const sizes = parsed.rows.map((r) => toGB(r.sizeTxt));
    const positive = sizes.filter((s) => s > 0);
    const anyPositive = positive.length > 0;
    add(
      'size_computable',
      anyPositive,
      anyPositive ? 'info' : 'block',
      anyPositive
        ? `folder sizes resolve (max ${Math.max(...positive).toFixed(2)} GB across ${positive.length} rows)`
        : 'all folder sizes came back as 0 - index cannot compute folder sizes'
    );
  }

  // ---- 5. 索引新鲜度：内容式活性探针才是真判据（issue #118）----
  // db 的 mtime 只是磁盘快照时点：常驻服务只在干净退出时落盘，mtime 长期旧属正常
  //（operations.md §四）。旧闸门拿它判新鲜度 → 常驻机器上永久 warn，warn 被下游学会
  // 忽略 = 门禁失效。两段处置：
  //   index_liveness  —— 查 dm:>1d 命中总数（count=1，服务自报 total，不拉数据不耗索引）：
  //                      >0 = 内存索引含近期修改 → info；=0 才 warn（索引可能没跟上）。
  //   db_snapshot_age —— db mtime 降级为 info，供异常退出后重建索引的场景参考。
  try {
    const q = await httpGet('/?search=' + encodeURIComponent('dm:>1d') + '&count=1', { auth: true });
    if (q.status !== 200) throw new Error('HTTP ' + q.status);
    const total = (q.body.match(/class="numresults">([^<]+)/) || [, '?'])[1];
    const hits = total === '?' ? -1 : parseInt(String(total).replace(/,/g, ''), 10);
    if (hits > 0) {
      add('index_liveness', true, 'info', `dm:>1d total=${total} — 内存索引含近期修改，索引活性正常`);
    } else if (hits === 0) {
      add(
        'index_liveness',
        false,
        'warn',
        'dm:>1d total=0 — 索引不含近 24h 修改，索引可能没跟上文件系统（或系统确无文件改动；核对 Everything 的索引卷与 NTFS 变更日志）'
      );
    } else {
      add('index_liveness', false, 'warn', 'liveness probe response had no parsable result total');
    }
  } catch (e) {
    add('index_liveness', false, 'warn', `liveness probe failed: ${e.message}（HTTP 层问题已由前面各检查体现）`);
  }

  const dbPath = detectDbPath();
  if (!dbPath) {
    add('db_snapshot_age', true, 'info', 'could not locate Everything.db (set EV_DB to its full path to enable this informational check)');
  } else {
    try {
      const st = statSync(dbPath);
      const ageH = (Date.now() - st.mtimeMs) / 3600000;
      add(
        'db_snapshot_age',
        true,
        'info',
        `Everything.db (disk snapshot) last written ${ageH.toFixed(1)}h ago at ${st.mtime.toISOString()} — 只在异常退出后重建索引时被用到；常驻服务下 mtime 长期旧属正常（EV_STALE_HOURS=${STALE_HOURS} 仅展示参考，不参与判定）`
      );
    } catch (e) {
      add('db_snapshot_age', true, 'info', `could not stat ${dbPath}: ${e.message}`);
    }
  }

  // ---- 6. 网络暴露面 ----
  const addrs = bindingAddrs();
  if (!addrs.length) {
    add('service_binding', false, 'warn', 'could not read the listening socket table for port ' + PORT);
  } else {
    const lanExposed = addrs.some((a) => a === '0.0.0.0' || a === '::' || a === '*');
    if (lanExposed) {
      add(
        'service_binding',
        false,
        'warn',
        `HTTP server listens on ${addrs.join(', ')} - reachable from the LAN. ` +
          (CRED
            ? 'Basic Auth over plain HTTP sends credentials BASE64-ENCODED, NOT encrypted: anyone who sniffs the network can read them. Bind to loopback in Everything.ini (http_server_bindings=127.0.0.1) if only local access is needed.'
            : 'Index is readable by the whole LAN without credentials.')
      );
    } else {
      add('service_binding', true, 'info', `loopback-only listener (${addrs.join(', ')})`);
    }
  }

  // ---- 7. 卷元数据（仅供参考）----
  const drives = driveMeta();
  add(
    'drive_meta',
    drives.length > 0,
    drives.length > 0 ? 'info' : 'warn',
    drives.length ? drives.map((d) => `${d.drive}: ${d.used_gb}/${d.total_gb} GB used, ${d.free_gb} GB free`).join(' | ') : 'no drive volumes readable'
  );

  finish(parsed, drives, dbPath);
})().catch((e) => {
  console.error('gate crashed: ' + ((e && e.stack) || e));
  process.exit(1);
});
