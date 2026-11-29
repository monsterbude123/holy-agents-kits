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
function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const m = ENV_LINE_RE.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.endsWith(q)) v = v.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}
for (let dir = process.cwd(); ;) {
  loadEnvFile(join(dir, '.agents', '.env'));
  const parent = join(dir, '..');
  if (parent === dir) break;
  dir = parent;
}
loadEnvFile(join(SKILL_DIR, '.env'));

const PY = () => process.env.KB_PYTHON || 'python';
const KB = () => process.env.KB_DISTILL_DIR || '';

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
};

function printHelp() {
  console.log('kb-flow — 知识库流水线统一入口');
  console.log('');
  console.log('用法: node kb.mjs <命令> [参数...]   （顺序：harvest → distill → index → search/nav）');
  console.log('');
  for (const [name, c] of Object.entries(COMMANDS)) {
    console.log(`  ${c.usage.padEnd(42)} ${c.summary}`);
  }
  console.log('');
  console.log('配置（用户级环境变量，setx 一次全局生效）: KB_DISTILL_DIR / KB_PYTHON / WEB_HARVEST_DIR');
  console.log('纪律: 语料（采集/蒸馏/媒体笔记）有任何更新 → 必须先 index 再 search');
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') { printHelp(); return 0; }
  const entry = COMMANDS[cmd];
  if (!entry) { console.error(`✗ 未知命令: ${cmd}（可用: ${Object.keys(COMMANDS).join(' / ')}）`); return 1; }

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
export { COMMANDS, kbRootOrDie, collectionRoot, main };
