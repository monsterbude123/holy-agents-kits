// index_liveness 回归守卫（issue #118）：
//   旧闸门用 Everything.db 的 mtime 判「索引新鲜度」——常驻服务只在干净退出时落盘，
//   mtime 长期旧 → 永久 warn，warn 被下游学会忽略 = 门禁失效。
//   新语义：index_liveness = 内容式活性探针（dm:>1d 命中总数，count=1 服务自报 total），
//   db mtime 降级为 info 级 db_snapshot_age。
// 本测试起一个 Everything HTTP 形状的 mock 服务，spawn health.mjs 子进程读 --json-out，
// 断言两分支：total>0 → info 且 HEALTHY；total=0 → 才 warn。db 用 utimes 拨旧到 245h。
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, utimesSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HEALTH = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'health.mjs');

function html(total) {
  const rows = [
    '<tr class="trdata1"><td class="folder"><a href="/C:/big">C:/big</a></td><td class="sizedata">1.50 GB</td></tr>',
    '<tr class="trdata2"><td class="file"><a href="/C:/a.zip">C:/a.zip</a></td><td class="sizedata">800.0 MB</td></tr>',
  ].join('');
  return `<html><body><div class="numresults">${total}</div><table>${rows}</table></body></html>`;
}

/** 起 mock：带 Authorization → 200；dm:>1d 查询回 liveness 页面；其余回 canary 页面。 */
function startMock(livenessTotal) {
  return http.createServer((req, res) => {
    const url = decodeURIComponent(req.url || '');
    if (!req.headers.authorization) {
      res.writeHead(401);
      res.end('auth required');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(url.includes('dm:>1d') ? html(livenessTotal) : html('5'));
  });
}
async function runGate(mock, dbPath, jsonOut) {
  const addr = mock.address();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HEALTH, '--json-out', jsonOut], {
      env: {
        ...process.env,
        EV_HOST: addr.address,
        EV_PORT: String(addr.port),
        EV_USER: 'u',
        EV_PASS: 'p',
        EV_DB: dbPath,
      },
      windowsHide: true,
    });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      try {
        resolve({ code, report: JSON.parse(readFileSync(jsonOut, 'utf8')), err });
      } catch (e) {
        reject(new Error(`health.mjs exit=${code} stderr=${err.slice(0, 400)} parse=${e.message}`));
      }
    });
    child.on('error', reject);
  });
}

function check(report, name) {
  return report.checks.find((c) => c.name === name);
}

describe('health.mjs 索引新鲜度（issue #118）', () => {
  let dir;
  let dbPath;
  let jsonOut;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'ev-health-'));
    dbPath = join(dir, 'Everything.db');
    writeFileSync(dbPath, 'stub');
    // 拨到 245h 前 —— 旧闸门在这上面永久 warn
    const old = new Date(Date.now() - 245 * 3600000);
    utimesSync(dbPath, old, old);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('dm:>1d 命中 > 0 → index_liveness info，db mtime 降级 info（不产生 index_freshness warn）', async () => {
    jsonOut = join(dir, 'a.json');
    const mock = startMock('242788');
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    try {
      const { report } = await runGate(mock, dbPath, jsonOut);
      const live = check(report, 'index_liveness');
      assert.ok(live, '应有 index_liveness 检查');
      assert.equal(live.ok, true);
      assert.equal(live.level, 'info');
      assert.match(live.detail, /242788/);
      const snap = check(report, 'db_snapshot_age');
      assert.ok(snap, '应有 db_snapshot_age（db mtime 降级信息项）');
      assert.equal(snap.level, 'info');
      assert.equal(snap.ok, true);
      assert.match(snap.detail, /245\.0h/);
      assert.equal(check(report, 'index_freshness'), undefined, '旧检查名应已移除');
      assert.equal(report.verdict, 'HEALTHY');
    } finally {
      mock.close();
    }
  });

  it('dm:>1d 命中 = 0 → index_liveness 才 warn（其余检查不受牵连）', async () => {
    jsonOut = join(dir, 'b.json');
    const mock = startMock('0');
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    try {
      const { report } = await runGate(mock, dbPath, jsonOut);
      const live = check(report, 'index_liveness');
      assert.ok(live);
      assert.equal(live.ok, false);
      assert.equal(live.level, 'warn');
      assert.match(live.detail, /total=0/);
      assert.equal(check(report, 'db_snapshot_age').level, 'info');
      assert.equal(report.verdict, 'HEALTHY', 'warn 不阻塞');
    } finally {
      mock.close();
    }
  });
});
