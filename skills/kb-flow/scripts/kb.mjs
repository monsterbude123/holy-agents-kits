#!/usr/bin/env node
// kb.mjs — 知识库流水线统一入口（门面转发器，零业务逻辑）。
// 五个命令转发到兄弟技能脚本；语料更新后必须 `index`（纪律见 SKILL.md）。
// 用法: node kb.mjs harvest <url> | distill [采集根] | index | search <query> [extra...] | nav <词>
// 配置: KB_DISTILL_DIR / KB_PYTHON / WEB_HARVEST_DIR（三级 .env 链，见 references/pipeline-map.md）

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanCorpus, readManifest, buildStatus, buildList, verifyCorpus, assembleDoctor } from './kb_ops.mjs';
import { validateTask, parseTasks, scanBackupFiles, diffState, remotePathFor, pruneBuckets, bucketDirFor, bucketId, shouldSameDayOverwrite } from './kb_sync.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = dirname(SCRIPTS_DIR);
const SIB = (name) => join(dirname(SKILL_DIR), name, 'scripts');
const ENV_LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

// —— 三级 .env 链：系统环境变量 > <项目根>/.agents/.env > 本技能 .env（剥 BOM 不覆盖） ——
const initialEnv = new Set(Object.keys(process.env)); // 链加载前已存在的 = 系统/用户级
const envSources = {};                                // 键 → 由哪个文件注入（config 命令溯源用）
function loadEnvFile(path, source) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const m = ENV_LINE_RE.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.endsWith(q)) v = v.slice(1, -1);
    if (!(m[1] in process.env)) { process.env[m[1]] = v; envSources[m[1]] = source; }
  }
}
for (let dir = process.cwd(); ;) {
  loadEnvFile(join(dir, '.agents', '.env'), '项目 .agents/.env');
  const parent = join(dir, '..');
  if (parent === dir) break;
  dir = parent;
}
loadEnvFile(join(SKILL_DIR, '.env'), '技能目录 .env');

const PY = () => process.env.KB_PYTHON || 'python';
const KB = () => process.env.KB_DISTILL_DIR || '';
const sourceOf = (key) => (initialEnv.has(key) ? '用户级/系统环境变量' : envSources[key] || '未设置（用默认）');

function kbRootOrDie() {
  const kb = KB();
  if (!kb || !existsSync(kb)) {
    throw new Error('KB 根不可用: 设用户级环境变量 KB_DISTILL_DIR=<KB根>（setx），当前值: ' + (kb || '（空）'));
  }
  return kb;
}
function collectionRoot(rest) {
  return rest[0] || process.env.WEB_HARVEST_DIR || join(homedir(), 'Web采集');
}
function requireUv() {
  if (!existsSyncUnknown('uv')) console.error('⚠ 未在 PATH 找到 uv 时 distill 会失败；uv 安装: pip install uv');
}
function existsSyncUnknown(cmd) {
  return spawnSync(cmd, ['--version'], { shell: false, windowsHide: true, stdio: 'ignore' }).status === 0;
}

/** 命令表：name → { usage, summary, build(rest) -> [{cmd, args}] }（顺序执行，失败即停） */
const COMMANDS = {
  harvest: {
    usage: 'harvest <url>',
    summary: '采集网页/微信文章 → 采集根（web-harvest）',
    build: (rest) => {
      if (!rest[0]) { console.error('✗ 缺 url'); process.exit(1); }
      return [['node', [join(SIB('web-harvest'), 'harvest.mjs'), ...rest]]];
    },
  },
  distill: {
    usage: 'distill [采集根]',
    summary: '采集条目 → KB 语料（kb-distill；缺省扫 WEB_HARVEST_DIR）',
    build: (rest) => {
      requireUv();
      return [['uv', ['run', join(SIB('kb-distill'), 'distill.py'), collectionRoot(rest)]]];
    },
  },
  index: {
    usage: 'index [--rebuild]',
    summary: '双索引重建：向量（kb-rag ingest）+ 导航（docmap build-index）；语料更新后必跑',
    build: (rest) => {
      const kb = kbRootOrDie();
      const rebuild = rest.includes('--rebuild');
      // 两步：向量索引（kb-rag）→ 导航索引（docmap）。语料没变时 docmap 索引同样不变——
      // 用语料指纹（manifest 的 sha 汇总）判定，跳过 docmap 那步（实测它也要 ~20s 加载模型）。
      return [
        [PY(), [join(SIB('kb-rag'), 'ingest.py'), kb, ...(rebuild ? ['--rebuild'] : [])], 'vector'],
        [PY(), [join(SIB('doc-map-manager'), 'build-index.py'), '--docs-dir', kb], 'docmap'],
      ];
    },
  },
  search: {
    usage: 'search <query> [search.py 附加参数...]（如 --domain 编码,调研）',
    summary: '混合检索（向量 + docmap 关键词腿合并），结果带 provenance；--domain 按内容领域过滤',
    build: (rest) => {
      const kb = kbRootOrDie();
      if (!rest[0]) { console.error('✗ 缺 query'); process.exit(1); }
      return [[PY(), [join(SIB('kb-rag'), 'search.py'), '-q', rest[0], '--kb', kb, '--with-docmap', ...rest.slice(1)]]];
    },
  },
  nav: {
    usage: 'nav <标题词>',
    summary: '文档级导航查询（docmap grab，带新鲜度）',
    build: (rest) => {
      const kb = kbRootOrDie();
      if (!rest[0]) { console.error('✗ 缺标题词'); process.exit(1); }
      return [[PY(), [join(SIB('doc-map-manager'), 'query-index.py'), '--docs-dir', kb, '--grab', rest[0]]]];
    },
  },
  config: {
    usage: 'config [--json]',
    summary: '查看全链配置：各阶段键/当前值/来源层级/落盘位置 + 磁盘与网盘存储目标',
    native: true,
    run: printConfig,
  },
  status: {
    usage: 'status [--json]',
    summary: '语料/索引/新鲜度/docmap/git 一眼全景（运营前提）',
    native: true,
    run: renderStatus,
  },
  list: {
    usage: 'list [--source <来源>] [--type article|transcript|study-note] [--limit N] [--json]',
    summary: '浏览语料清单（带索引状态标注）',
    native: true,
    run: renderList,
  },
  show: {
    usage: 'show <路径>',
    summary: '取条目全文（目录自动解析到 article/note/transcript）',
    native: true,
    run: runShow,
  },
  related: {
    usage: 'related <路径> [--impact]',
    summary: '知识关联：入站/出站链接（--impact 为影响面分析）',
    build: (rest) => {
      kbRootOrDie();
      if (!rest[0]) { console.error('✗ 缺路径'); process.exit(1); }
      const mode = rest.includes('--impact') ? '--impact' : '--context-mode';
      const target = rest.filter((a) => !a.startsWith('--'))[0];
      return [[PY(), [join(SIB('doc-map-manager'), 'query-index.py'), '--docs-dir', kbRootOrDie(), mode, target]]];
    },
  },
  verify: {
    usage: 'verify [--json]',
    summary: '语料↔采集条目完整性对账（archive_sha + zip 在档；对账基准=WEB_HARVEST_DIR）',
    native: true,
    run: runVerify,
  },
  doctor: {
    usage: 'doctor',
    summary: '环境与索引一致性体检（依赖/新鲜度/孤儿/git 覆盖），给修复提示',
    native: true,
    run: runDoctor,
  },
  remove: {
    usage: 'remove <来源>/<条目> --yes',
    summary: 'KB 侧受控下架（删语料并自动重建索引；采集条目 SSOT 不动；必须显式 --yes）',
    native: true,
    run: runRemove,
  },
  sync: {
    usage: 'sync [task-id|--all] [--dry-run]',
    summary: '按 sync-tasks 备份到远端（百度网盘等）：日期桶快照、无变更跳过、保留 N 桶（默认 10）',
    native: true,
    run: (rest) => runSync(rest),
  },
};

// —— 备份同步（sync-tasks.json 驱动；上传=兄弟技能 baidu-netdisk-mcp 的 transfer.mjs，剪枝=bdpan rm） ——

const SYNC_DIR = () => join(homedir(), '.kb-flow');
const SYNC_TASKS_PATH = () => process.env.KB_SYNC_TASKS || join(SYNC_DIR(), 'sync-tasks.json');
const SYNC_STATE_PATH = () => process.env.KB_SYNC_STATE || join(SYNC_DIR(), 'sync-state.json');
const TRANSFER_MJS = () => join(SIB('baidu-netdisk-mcp'), 'transfer.mjs');

function readJsonSafe(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}
function saveState(state) {
  mkdirSync(SYNC_DIR(), { recursive: true });
  const tmp = `${SYNC_STATE_PATH()}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1) + '\n', 'utf8');
  renameSync(tmp, SYNC_STATE_PATH());
}

async function runSync(rest) {
  const dry = rest.includes('--dry-run');
  const taskFilter = rest.find((a) => !a.startsWith('--'));
  const raw = readJsonSafe(SYNC_TASKS_PATH());
  if (!raw) {
    console.error(`✗ 找不到任务配置: ${SYNC_TASKS_PATH()}（模板见技能目录 sync-tasks.example.json，复制到用户级后按需 enable）`);
    return 1;
  }
  const tasks = parseTasks(raw);
  const selected = taskFilter ? tasks.filter((t) => t.id === taskFilter) : tasks;
  if (!selected.length) {
    console.error(`✗ 没有匹配的 enable 任务${taskFilter ? `（id=${taskFilter}）` : '（全表见 config）'}`);
    return 1;
  }
  let failures = 0;
  for (const task of selected) {
    const errs = validateTask(task);
    if (errs.length) { console.error(`✗ [${task.id}] 任务配置不合法: ${errs.join('; ')}`); failures++; continue; }
    try { if (!await runSyncTask(task, dry)) failures++; }
    catch (e) { console.error(`✗ [${task.id}] ${e.message}`); failures++; }
  }
  return failures ? 1 : 0;
}

async function runSyncTask(task, dry) {
  const log = (...a) => console.error(`[sync:${task.id}]`, ...a);
  if (!existsSync(task.source_dir)) { log(`✗ source_dir 不存在: ${task.source_dir}`); return false; }
  const cur = await scanBackupFiles(task.source, task.source_dir, task.excludes);
  if (!cur.length) { log('跳过：扫描不到可备份文件'); return true; }
  const state = readJsonSafe(SYNC_STATE_PATH()) || {};
  const prev = (state[task.id] || {}).files || {};
  const { changed, unchanged } = diffState(cur, prev);
  const bucket = bucketId();

  if (!changed.length) {
    log(`跳过：无变更（${unchanged} 文件与上次快照一致，桶 ${bucket} 不建）`);
    return true;
  }
  log(`变更 ${changed.length} / 不变 ${unchanged} → 桶 ${bucket}${dry ? '（dry-run）' : ''}`);
  for (const f of changed.slice(0, 5)) log(`  · [${f.reason}] ${f.rel} (${Math.round(f.bytes / 1024)}KB)`);
  if (changed.length > 5) log(`  … 共 ${changed.length} 个文件`);

  // 远端桶清单（上传后写一份，让桶自描述；不计入下次 diff）
  const manifest = {
    task: task.id, source: task.source, bucket, uploadedAt: new Date().toISOString(),
    files: cur.map((f) => ({ rel: f.rel, sha256: f.sha256, bytes: f.bytes })),
  };

  if (dry) {
    log('dry-run 结束：将上传上述文件到 ' + remotePathFor(task.remote_base, bucket, '<rel>'));
    return true;
  }

  // 上传（baidu-netdisk-mcp transfer.mjs：分片/续传/sha256；stdout 单行 JSON 信封）
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  let ok = 0;
  const uploads = [...changed.map((f) => ({ ...f, abs: f.abs })), { rel: '_manifest.json', content: manifest }];
  const uploadOnce = (f, remote) => {
    let file = f.abs;
    let tmp;
    if (f.content) {
      tmp = mkdtempSync(join(tmpdir(), 'kb-sync-'));
      file = join(tmp, '_manifest.json');
      writeFileSync(file, JSON.stringify(f.content, null, 1), 'utf8');
    }
    const r = spawnSync(process.execPath, [TRANSFER_MJS(), 'upload', `--file=${file}`, `--remote=${remote}`, '--retry=2'], { encoding: 'utf8', timeout: 300_000, windowsHide: true });
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    return r;
  };
  const envelopeOf = (r) => {
    const line = (r.stdout || '').split('\n').filter((l) => l.trim().startsWith('{')).pop();
    let parsed = null;
    try { parsed = line && JSON.parse(line); } catch { /* 信封解析失败按原始退出码判定 */ }
    return {
      failed: r.status !== 0 || !parsed || parsed.ok === false,
      errText: (parsed && parsed.error) || (r.stderr || '').trim().split('\n').slice(-2).join(' '),
    };
  };
  for (const f of uploads) {
    const remote = remotePathFor(task.remote_base, bucket, f.rel);
    let r = uploadOnce(f, remote);
    let env = envelopeOf(r);
    if (env.failed && shouldSameDayOverwrite(bucket, env.errText)) {
      // 同日桶=当日可变快照（每天至多一桶）：重同步应把桶带到当日最终态。
      // transfer.mjs 拒绝覆盖是引擎层安全属性（防网盘静默改名），桶语义归本层——
      // 删掉当天早前上传的中间态再重传一次（只对今天桶、只对这一类护栏错误、只补一次）。
      log(`  · 同日桶覆盖: ${f.rel} 删远端中间态后重传`);
      const rm = spawnSync('bdpan', ['rm', `${task.remote_base}/${bucket}/${f.rel}`, '-f', '--json', '--auth-confirmed'], { encoding: 'utf8', timeout: 120_000, windowsHide: true, shell: true });
      if (rm.status === 0) {
        r = uploadOnce(f, remote);
        env = envelopeOf(r);
      } else {
        env.errText = `同日桶删远端中间态失败（bdpan rm exit=${rm.status}）：${env.errText}`;
      }
    }
    if (env.failed) {
      log(`✗ 上传失败: ${f.rel} — ${env.errText}`);
      return false; // 中途失败：不动 state（下次全量补齐），已传对象留在桶内无害
    }
    ok++;
  }
  log(`上传完成: ${ok}/${uploads.length} → /apps/bdpan/${task.remote_base}/${bucket}/`);

  // 保留剪枝：列远端桶（复用 xpan-api 的 token+listDir），超出 retention 的桶交 bdpan rm
  try {
    const { resolveToken, listDir } = await import(pathToFileURL(join(SIB('baidu-netdisk-mcp'), 'xpan-api.mjs')).href);
    const token = resolveToken();
    let entries = null;
    for (let attempt = 1; attempt <= 3 && !entries; attempt++) {
      try { entries = await listDir(token, `/apps/bdpan/${task.remote_base}`, 200); }
      catch (e) { if (attempt === 3) throw e; await new Promise((r) => setTimeout(r, 2000 * attempt)); } // 瞬时网络失败重试
    }
    const buckets = (entries || []).map((e) => (e.server_filename || e.filename || String(e.path || '').split('/').pop()))
      .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n));
    const doomed = pruneBuckets(buckets, task.retention);
    if (doomed.length) {
      const rels = doomed.map((b) => `${task.remote_base}/${b}`);
      const rm = spawnSync('bdpan', ['rm', ...rels, '-f', '--json', '--auth-confirmed'], { encoding: 'utf8', timeout: 120_000, windowsHide: true, shell: true });
      log(`保留剪枝: 删 ${doomed.length} 个旧桶（${doomed.join('、')}）exit=${rm.status}`);
    }
  } catch (e) {
    log(`⚠ 剪枝跳过（不致命，保留策略本次未执行）: ${e.message}`);
  }

  // 成功才落 state（files=本次全量 sha 表；下次 diff 以此为基准）
  state[task.id] = { lastBucket: bucket, lastRunAt: new Date().toISOString(), lastStatus: 'ok', files: Object.fromEntries(cur.map((f) => [f.rel, f.sha256])) };
  saveState(state);
  return true;
}

// —— 原生命令实现（状态/清单/体检/对账：读 KB 树与 manifest，渲染表格或 JSON） ——

function corpusSnapshot() {
  const kb = kbRootOrDie();
  return { kb, entries: scanCorpus(kb), manifest: readManifest(kb) };
}
function jsonOut(data) { process.stdout.write(JSON.stringify({ ok: true, data }) + '\n'); return 0; }

function renderStatus(rest) {
  const { kb, entries, manifest } = corpusSnapshot();
  const s = buildStatus(entries, manifest, process.env.KB_EMBEDDING_MODEL || 'BAAI/bge-small-zh-v1.5', kb);
  if (rest.includes('--json')) return jsonOut(s);
  console.log('=== KB 状态 ===');
  console.log(`  KB 根: ${kb}`);
  console.log(`  语料: ${s.md_files} md | 索引: ${s.indexed_files} 文件 / ${s.chunks} chunks | 模型: ${s.model}`);
  console.log(`  按类型: ${JSON.stringify(s.by_doc_type)} | 按来源: ${JSON.stringify(s.by_source)}`);
  console.log(`  最近索引: ${s.last_indexed_at || '从未'}`);
  console.log(`  新鲜度: ${s.stale_count === 0 ? '✓ 一致' : `⚠ ${s.stale_count} 个未索引（先跑 index）`}`);
  console.log(`  docmap: ${s.docmap_built ? '✓ 已建' : '✗ 未建'}`);
  if (s.stale_sample.length) console.log(`  未索引样例: ${s.stale_sample.join(' | ')}`);
  return 0;
}

function renderList(rest) {
  const flag = (name, dft) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : dft; };
  const { entries, manifest } = corpusSnapshot();
  const { total, rows } = buildList(entries, manifest, {
    source: flag('--source', ''), type: flag('--type', ''), limit: Number(flag('--limit', 50)),
  });
  if (rest.includes('--json')) return jsonOut({ total, rows });
  console.log(`=== KB 语料清单（${total} 条${total > rows.length ? `，显示前 ${rows.length}` : ''}） ===`);
  for (const r of rows) {
    console.log(`  ${r.indexed ? '✓' : '⚠'} [${r.docType}] ${r.title}  (${r.relpath.split('/')[0]}, ${r.sizeKB}KB, ${r.mtime})`);
  }
  console.log('过滤: --source <来源> --type article|transcript|study-note --limit N');
  return 0;
}

function runShow(rest) {
  const kb = kbRootOrDie();
  const target = rest.find((a) => !a.startsWith('--'));
  if (!target) { console.error('✗ 缺路径（条目目录或 .md 文件）'); return 1; }
  const abs = join(kb, ...target.split('/'));
  const cands = [abs, join(abs, 'article.md'), join(abs, 'note.md'), join(abs, 'transcript.md')];
  const file = cands.find((c) => existsSync(c) && statSync(c).isFile());
  if (!file) { console.error(`✗ 找不到条目: ${target}`); return 1; }
  const buf = readFileSync(file);
  const cap = 1_000_000;
  if (!rest.includes('--json')) {
    process.stdout.write(buf.subarray(0, cap).toString('utf8'));
    if (buf.length > cap) console.error(`\n[截断：全文 ${buf.length} 字节，上限 ${cap}]`);
    return 0;
  }
  process.stdout.write(JSON.stringify({ ok: true, data: { path: target, bytes: buf.length, truncated: buf.length > cap, content: buf.toString('utf8', 0, cap) } }) + '\n');
  return 0;
}

function runVerify(rest) {
  const kb = kbRootOrDie();
  const col = process.env.WEB_HARVEST_DIR || '';
  const { entries } = corpusSnapshot();
  const report = verifyCorpus(entries, kb, col || null);
  const bad = report.filter((r) => !r.ok);
  const notice = col ? null : '未配置 WEB_HARVEST_DIR——本次只查 KB 内部自洽，未做语料↔采集 sha 对账';
  if (rest.includes('--json')) {
    process.stdout.write(JSON.stringify({ ok: bad.length === 0, data: { collection_root: col || null, notice, entries: report } }) + '\n');
    return bad.length ? 1 : 0;
  }
  console.log(`=== 语料完整性对账（基准采集根: ${col || '未配置 WEB_HARVEST_DIR'}） ===`);
  if (notice) console.log(`  ⚠ ${notice}`);
  for (const r of report) {
    console.log(`  ${r.ok ? '✓' : '✗'} ${r.entry}`);
    for (const [name, ok, detail] of r.checks) if (!ok || detail) console.log(`      ${ok ? '·' : '✗'} ${name}${detail ? `: ${detail}` : ''}`);
  }
  console.log(`共 ${report.length} 条目，异常 ${bad.length}`);
  return bad.length ? 1 : 0;
}

function runDoctor(rest) {
  const kb = kbRootOrDie();
  const envChecks = [];
  envChecks.push({ name: 'uv（蒸馏运行时）', ok: existsSyncUnknown('uv'), detail: existsSyncUnknown('uv') ? '' : 'pip install uv' });
  const dep = spawnSync(PY(), ['-c', 'import chromadb, fastembed'], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  envChecks.push({ name: '检索依赖（chromadb/fastembed）', ok: dep.status === 0, detail: dep.status === 0 ? '' : (dep.stderr || '').trim().split('\n').slice(-1)[0] + ' ← pip install chromadb fastembed（装到 KB_PYTHON 指向的环境）' });
  const mcOk = existsSyncUnknown(process.env.MINIO_MC_PATH || 'mc');
  envChecks.push({ name: 'mc（MinIO 归档，可选）', ok: mcOk, detail: mcOk ? '' : '未安装——磁盘/网盘归档需 mc' });
  const gitRoot = spawnSync('git', ['-C', kb, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', windowsHide: true });
  let gitInfo = null;
  if (gitRoot.status === 0) {
    const dirty = spawnSync('git', ['-C', kb, 'status', '--porcelain'], { encoding: 'utf8', windowsHide: true });
    gitInfo = `git 在档，未提交 ${((dirty.stdout || '').trim().split('\n').filter(Boolean).length)} 项`;
    const giPath = join(kb, '.gitignore');
    if (existsSync(giPath)) {
      const gi = readFileSync(giPath, 'utf8');
      if (!/\.docmap/.test(gi) || !/\.kb/.test(gi)) envChecks.push({ name: '派生物 gitignore', ok: false, detail: '.gitignore 未覆盖 .kb/.docmap——快照会带上派生索引' });
    } else {
      envChecks.push({ name: '派生物 gitignore', ok: false, detail: 'KB 根没有 .gitignore——快照会带上派生索引' });
    }
  } else {
    envChecks.push({ name: '语料 git', ok: false, detail: 'KB 根未 git init——建议版本化' });
  }
  const { entries, manifest } = { entries: scanCorpus(kb), manifest: readManifest(kb) };
  const s = buildStatus(entries, manifest, process.env.KB_EMBEDDING_MODEL || 'BAAI/bge-small-zh-v1.5', kb);
  const checks = assembleDoctor(envChecks, s, gitInfo);
  const bad = checks.filter((c) => !c.ok);
  if (rest.includes('--json')) {
    process.stdout.write(JSON.stringify({ ok: bad.length === 0, data: { kb_root: kb, checks } }) + '\n');
    return bad.length ? 1 : 0;
  }
  console.log(`=== kb-flow doctor（${checks.length - bad.length}/${checks.length} 通过） ===`);
  for (const c of checks) {
    console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  return bad.length ? 1 : 0;
}

function runRemove(rest) {
  if (!rest.includes('--yes')) {
    console.error('✗ 删除是破坏性操作：确认无误请加 --yes（采集条目 SSOT 不受影响；索引随后自动 reconcile）');
    return 1;
  }
  const kb = kbRootOrDie();
  const target = rest.find((a) => !a.startsWith('--'));
  if (!target || target.split('/').length < 2) { console.error('✗ 缺 <来源>/<条目>（两级路径）'); return 1; }
  const dir = join(kb, ...target.split('/'));
  if (!existsSync(dir)) { console.error(`✗ 条目不存在: ${target}`); return 1; }
  rmSync(dir, { recursive: true, force: true });
  console.log(`已下架 KB 条目: ${target}（采集条目未动；开始自动 reconcile 索引…）`);
  const kbRoot = kb;
  const r = spawnSync(PY(), [join(SIB('kb-rag'), 'ingest.py'), kbRoot], { stdio: 'inherit', shell: false, windowsHide: true });
  if (r.status !== 0) { console.error('⚠ 索引 reconcile 失败——重跑 index 清理残留 chunk'); return 1; }
  return 0;
}

/** config 命令：全链配置总览（默认人类可读表格，--json 单行 JSON） */
function printConfig(rest) {
  const jsonMode = rest.includes('--json');
  const kb = KB();
  const kbOk = (p) => (p && existsSync(p) ? '已建/存在' : '未建/不存在');
  const rows = [
    ['采集', 'WEB_HARVEST_DIR', collectionRoot([]), sourceOf('WEB_HARVEST_DIR'), existsSync(collectionRoot([])) ? '存在' : '未创建'],
    ['蒸馏/检索/MCP', 'KB_DISTILL_DIR', kb || '(空)', sourceOf('KB_DISTILL_DIR'), kbOk(kb)],
    ['向量索引位置', '(派生) <KB根>/.kb/chroma', join(kb || '', '.kb', 'chroma'), '随 KB 树', kbOk(join(kb || '', '.kb', 'chroma'))],
    ['导航索引位置', '(派生) <KB根>/.docmap', join(kb || '', '.docmap'), '随 KB 树', kbOk(join(kb || '', '.docmap', 'docmap.db'))],
    ['检索/索引解释器', 'KB_PYTHON', PY(), sourceOf('KB_PYTHON'), PY() === 'python' || existsSync(PY()) ? '可用' : '不可用'],
    ['向量模型', 'KB_EMBEDDING_MODEL', process.env.KB_EMBEDDING_MODEL || 'BAAI/bge-small-zh-v1.5（默认）', sourceOf('KB_EMBEDDING_MODEL'), ''],
    ['docmap 脚本', '(同级探测)', join(SIB('doc-map-manager'), 'query-index.py'), '随技能安装位置', existsSync(join(SIB('doc-map-manager'), 'query-index.py')) ? '可用' : '缺失'],
    ['快照保留数', 'STORAGE_MAX_RETAINED_SNAPSHOTS', process.env.STORAGE_MAX_RETAINED_SNAPSHOTS || '2（默认）', sourceOf('STORAGE_MAX_RETAINED_SNAPSHOTS'), ''],
    ['回收站冷却', 'STORAGE_TRASH_TTL_DAYS', process.env.STORAGE_TRASH_TTL_DAYS || '7 天（默认）', sourceOf('STORAGE_TRASH_TTL_DAYS'), ''],
    ['mc 客户端', 'MINIO_MC_PATH', process.env.MINIO_MC_PATH || 'mc（PATH）', sourceOf('MINIO_MC_PATH'), existsSyncUnknown(process.env.MINIO_MC_PATH || 'mc') ? '可用' : '未安装（MinIO 归档未接）'],
  ];
  const targets = Object.entries(process.env)
    .filter(([k]) => k.startsWith('STORAGE_TARGET_'))
    .map(([k, v]) => {
      const id = k.slice('STORAGE_TARGET_'.length).toLowerCase();
      const i = v.indexOf(':');
      return { id, type: i > 0 ? v.slice(0, i) : '?', endpoint: i > 0 ? v.slice(i + 1) : v };
    });

  if (jsonMode) {
    process.stdout.write(JSON.stringify({ ok: true, data: { config: rows.map(([stage, key, value, source, state]) => ({ stage, key, value, source, state })), storage_targets: targets } }) + '\n');
    return 0;
  }
  console.log('=== kb-flow 配置总览（值后括号为来源；可用 setx 升到用户级） ===');
  for (const [stage, key, value, source, state] of rows) {
    console.log(`  [${stage}] ${key} = ${value}`);
    console.log(`      来源: ${source} | 状态: ${state}`);
  }
  console.log('=== 存储目标（磁盘/网盘/对象存储，gss 归档用，STORAGE_TARGET_*） ===');
  if (!targets.length) {
    console.log('  （未配置——磁盘/网盘归档未接；示例：setx STORAGE_TARGET_MINIO "minio:gss-backup/kb"）');
  } else {
    for (const t of targets) console.log(`  [${t.id}] type=${t.type} endpoint=${t.endpoint}`);
  }
  const tasksRaw = readJsonSafe(SYNC_TASKS_PATH());
  const state = readJsonSafe(SYNC_STATE_PATH()) || {};
  console.log('=== 备份同步任务（sync-tasks.json，kb.mjs sync 执行） ===');
  if (!tasksRaw || !(tasksRaw.tasks || []).length) {
    console.log('  （未配置——模板见技能目录 sync-tasks.example.json）');
  } else {
    for (const t of tasksRaw.tasks) {
      const st = state[t.id] || {};
      console.log(`  [${t.enable === true ? '✓启用' : '○停用'}] ${t.id} type=${t.type} source=${t.source} → ${t.remote_base || '?'} | 保留 ${t.retention ?? 10} 桶 | 最近: ${st.lastBucket || '从未'}${st.lastStatus && st.lastStatus !== 'ok' ? ` (${st.lastStatus})` : ''}`);
    }
  }
  console.log('提示: 改键用 setx（用户级，新进程生效）或本项目 .agents/.env；语料更新后记得跑 index');
  return 0;
}

function printHelp() {
  console.log('kb-flow — 知识库流水线统一入口');
  console.log('');
  console.log('用法: node kb.mjs <命令> [参数...]   （顺序：harvest → distill → index → search/nav）');
  console.log('');
  for (const [name, c] of Object.entries(COMMANDS)) {
    console.log(`  ${c.usage.padEnd(46)} ${c.summary}`);
  }
  console.log('');
  console.log('配置（用户级环境变量，setx 一次全局生效）: KB_DISTILL_DIR / KB_PYTHON / WEB_HARVEST_DIR');
  console.log('全链配置查看: node kb.mjs config（--json 机器可读）');
  console.log('纪律: 语料（采集/蒸馏/媒体笔记）有任何更新 → 必须先 index 再 search');
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') { printHelp(); return 0; }
  const entry = COMMANDS[cmd];
  if (!entry) { console.error(`✗ 未知命令: ${cmd}（可用: ${Object.keys(COMMANDS).join(' / ')}）`); return 1; }
  if (entry.native) {
    const r = entry.run(rest); // 原生命令：kb.mjs 自渲染；async 命令经 Promise 落退出码
    if (r && typeof r.then === 'function') {
      r.then((code) => { process.exitCode = Number(code) || 0; }, (e) => { console.error(`✗ ${e.message}`); process.exitCode = 1; });
      return 0; // 入口守卫不再覆盖退出码（Promise 完成时另设）
    }
    return r;
  }

  let steps;
  try {
    steps = entry.build(rest);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    return 1;
  }
  for (const step of steps) {
    const [command, args, tag] = step;
    if (tag === 'docmap' && docmapUpToDate(kbRootOrDie())) {
      console.error('[kb-flow] ▶ docmap 索引跳过（语料指纹未变，索引仍是最新）');
      continue;
    }
    logStep(command, args);
    const r = spawnSync(command, args, { stdio: 'inherit', shell: false, windowsHide: true });
    if (r.error) { console.error(`✗ 无法启动 ${command}: ${r.error.message}`); return 1; }
    if (r.status !== 0) { console.error(`✗ ${cmd} 阶段失败（exit=${r.status}），流水线中止`); return r.status || 1; }
    if (tag === 'docmap') markDocmapSynced(kbRootOrDie());
  }
  return 0;
}

/** 语料指纹：manifest 里 (rel, sha) 排序后的摘要——变了就得重建 docmap 索引。
 *  manifest.json 是**扁平** {relpath: {sha,...}}（不是 {data:{...}} 包装形态）。 */
function corpusFingerprint(kbRoot) {
  const m = readJsonSafe(join(kbRoot, '.kb', 'manifest.json'));
  if (!m || typeof m !== 'object') return null;
  const map = (m.data && typeof m.data === 'object') ? m.data : m; // 兼容两种形态
  const entries = Object.entries(map).filter(([k, v]) => v && typeof v === 'object' && v.sha);
  if (!entries.length) return null;
  const parts = entries.map(([rel, v]) => `${rel}:${v.sha}`).sort();
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}
function docmapUpToDate(kbRoot) {
  if (!existsSync(join(kbRoot, '.docmap', 'docmap.db'))) return false;
  const marker = readJsonSafe(join(kbRoot, '.kb', 'docmap-synced.json'));
  return Boolean(marker && marker.fingerprint && marker.fingerprint === corpusFingerprint(kbRoot));
}
function markDocmapSynced(kbRoot) {
  const fp = corpusFingerprint(kbRoot);
  if (!fp) return;
  mkdirSync(join(kbRoot, '.kb'), { recursive: true });
  writeFileSync(join(kbRoot, '.kb', 'docmap-synced.json'),
    JSON.stringify({ fingerprint: fp, at: new Date().toISOString() }, null, 1) + '\n', 'utf8');
}
const logStep = (command, args) => {
  console.error(`[kb-flow] ▶ ${command} ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
export { COMMANDS, kbRootOrDie, collectionRoot, main, printConfig };
