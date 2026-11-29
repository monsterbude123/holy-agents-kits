#!/usr/bin/env node
// kb.mjs — 知识库流水线统一入口（门面转发器，零业务逻辑）。
// 五个命令转发到兄弟技能脚本；语料更新后必须 `index`（纪律见 SKILL.md）。
// 用法: node kb.mjs harvest <url> | distill [采集根] | index | search <query> [extra...] | nav <词>
// 配置: KB_DISTILL_DIR / KB_PYTHON / WEB_HARVEST_DIR（三级 .env 链，见 references/pipeline-map.md）

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
    usage: 'index',
    summary: '双索引重建：向量（kb-rag ingest）+ 导航（docmap build-index）；语料更新后必跑',
    build: () => {
      const kb = kbRootOrDie();
      return [
        [PY(), [join(SIB('kb-rag'), 'ingest.py'), kb]],
        [PY(), [join(SIB('doc-map-manager'), 'build-index.py'), '--docs-dir', kb]],
      ];
    },
  },
  search: {
    usage: 'search <query> [search.py 附加参数...]',
    summary: '混合检索（向量 + docmap 关键词腿合并），结果带 provenance',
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
  },
};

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
    ['docmap 脚本', 'DOCMAP_SCRIPT', process.env.DOCMAP_SCRIPT || join(SIB('doc-map-manager'), 'query-index.py') + '（内置探测）', process.env.DOCMAP_SCRIPT ? sourceOf('DOCMAP_SCRIPT') : '内置探测', ''],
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
  if (entry.native) return printConfig(rest); // config 等原生命令：不 spawn，直接渲染

  let steps;
  try {
    steps = entry.build(rest);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    return 1;
  }
  for (const [command, args] of steps) {
    logStep(command, args);
    const r = spawnSync(command, args, { stdio: 'inherit', shell: false, windowsHide: true });
    if (r.error) { console.error(`✗ 无法启动 ${command}: ${r.error.message}`); return 1; }
    if (r.status !== 0) { console.error(`✗ ${cmd} 阶段失败（exit=${r.status}），流水线中止`); return r.status || 1; }
  }
  return 0;
}
const logStep = (command, args) => {
  console.error(`[kb-flow] ▶ ${command} ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
export { COMMANDS, kbRootOrDie, collectionRoot, main, printConfig };
