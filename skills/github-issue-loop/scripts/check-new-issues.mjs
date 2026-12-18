#!/usr/bin/env node
// reuse-check: node:fs node:path node:child_process node:url
// github-issue-loop · 检测与记账脚本（Node ESM 零依赖，Node >= 20.12）
//
// 职责边界：只做「检测新增 open issue」与「解决后记账」两件机械事；
// 修复、commit、push、评论、关 issue 由 agent 按 SKILL.md 流程执行。
//
// 接口（用户约定，覆盖本仓 stdout JSON 信封惯例）：
//   stdout 单行：检测 `res <n>`（n=新增未处理 open issue 数）/ 记账 `res done <编号…>`
//   退出码：0=成功（含 res 0）；1=API/环境失败；2=用法错误；诊断走 stderr
//
// 幂等语义：issues-state.json 的 processed 编号列表是唯一事实源；
// 检测只读不写状态（重复运行结果一致，测试保证）；只有 --mark-done 写状态。
// 状态 schema、失败判据与迁移：references/state.md。

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// .env：系统环境变量 > <CWD 向上各层>/.agents/.env > <技能目录>/.env；不覆盖已有环境变量。
// 手动解析以剥 UTF-8 BOM（Windows 记事本存的 .env 会令 loadEnvFile 静默丢首个变量）。
function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    const q = value[0];
    if ((q === '"' || q === "'") && value.endsWith(q)) value = value.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = value;
  }
}
for (let dir = process.cwd(); ; ) {
  loadEnvFile(join(dir, '.agents', '.env'));
  const parent = resolve(dir, '..');
  if (parent === dir) break;
  dir = parent;
}
loadEnvFile(join(__dirname, '..', '.env'));

const API_BASE = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
const RETRY_MS = Math.max(0, Number(process.env.GH_ISSUE_LOOP_RETRY_MS) || 2000);
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const BODY_CAP = 50_000; // 病理超长 issue body 截断，防 pending 文件失控

const log = (...a) => console.error('[github-issue-loop]', ...a);
// soft=true 用于异步失败路径：此时 undici 的 socket 可能仍在 CLOSING 态，
// process.exit 强制退出会撞 libuv 断言，退出码变 3221226505 而不是 1；
// 改设 exitCode 让事件循环自然收尾，退出码仍是 1。
const fail = (msg, { soft = false } = {}) => {
  console.error(`[github-issue-loop] 失败: ${msg}`);
  if (soft) process.exitCode = 1;
  else process.exit(1);
};

function usage(code = 2) {
  console.error('用法: node check-new-issues.mjs [--state-dir <dir>] [--mark-done <编号> [编号...]]');
  console.error('  检测: stdout `res <n>`，明细写 <state-dir>/pending-issues.json');
  console.error('  记账: --mark-done 把编号并入 issues-state.json 的 processed（幂等去重）');
  console.error('  环境变量: GITHUB_API_URL / GH_ISSUE_LOOP_REPO / GH_ISSUE_LOOP_RETRY_MS / GITHUB_TOKEN（见 .env.example）');
  process.exit(code);
}

function parseArgs(argv) {
  const args = { stateDir: join(process.cwd(), '.tasks', 'github-issue-loop'), markDone: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--help' || argv[i] === '-h') usage(0);
    else if (argv[i] === '--state-dir') {
      const v = argv[++i];
      if (!v) usage();
      args.stateDir = isAbsolute(v) ? v : resolve(process.cwd(), v);
    } else if (argv[i] === '--mark-done') {
      const rest = argv.slice(i + 1);
      if (rest.some((t) => t.startsWith('--'))) usage(); // 记账号后不允许再跟旗标
      const nums = rest.map(Number).filter((n) => Number.isInteger(n) && n > 0);
      if (!nums.length) usage();
      args.markDone = nums;
      break;
    } else usage();
  }
  return args;
}

// 目标仓库：显式 env 优先；否则从 remote.origin.url 解析（github.com 与 GHE 主机名都认）
function repoSlug() {
  const fromEnv = (process.env.GH_ISSUE_LOOP_REPO || '').trim();
  if (fromEnv) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(fromEnv)) fail(`GH_ISSUE_LOOP_REPO 形如 owner/repo，得到: ${fromEnv}`);
    return fromEnv;
  }
  let url = '';
  try {
    url = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      encoding: 'utf8',
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    fail('无法确定目标仓库：CWD 不是 git 仓库或无 remote.origin.url。用 GH_ISSUE_LOOP_REPO=owner/repo 显式指定。');
  }
  const m = url.match(/github[^/:]*[/:]([^/]+)\/(.+?)(?:\.git)?$/i);
  if (!m) fail(`无法从 remote.origin.url 解析 owner/repo: ${url}。用 GH_ISSUE_LOOP_REPO=owner/repo 显式指定。`);
  return `${m[1]}/${m[2]}`;
}

async function ghApi(path) {
  const headers = { 'User-Agent': 'github-issue-loop', Accept: 'application/vnd.github+json' };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(API_BASE + path, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, RETRY_MS * (attempt + 1)));
    }
  }
  throw lastErr;
}

// 有界分页：单页 100，最多 10 页（1000 条封顶并告警）——检测正确性不能靠静默截断
async function listOpenIssues(slug) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await ghApi(`/repos/${slug}/issues?state=open&per_page=100&page=${page}&sort=created&direction=desc`);
    out.push(...batch);
    if (batch.length < 100) return out;
  }
  log('警告: open issue 超过 1000，本轮只取前 1000');
  return out;
}

function readState(stateFile) {
  try {
    const st = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (!Array.isArray(st.processed)) throw new Error('processed 非数组');
    return st;
  } catch {
    return { processed: [] };
  }
}

function writeFileSafe(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

async function detect(args) {
  const slug = repoSlug();
  const issues = await listOpenIssues(slug);
  const open = issues.filter((x) => !x.pull_request); // issues 接口混含 PR，剔除
  const seen = new Set(readState(join(args.stateDir, 'issues-state.json')).processed);
  const fresh = open.filter((x) => !seen.has(x.number));
  writeFileSafe(
    join(args.stateDir, 'pending-issues.json'),
    JSON.stringify(
      fresh.map((x) => ({
        number: x.number,
        title: x.title,
        url: x.html_url,
        updated_at: x.updated_at,
        body: (x.body ?? '').slice(0, BODY_CAP),
      })),
      null,
      2,
    ) + '\n',
  );
  console.log(`res ${fresh.length}`);
  process.exit(0); // undici 连接池的 keep-alive socket 会拖住事件循环，必须显式退出
}

function markDone(args) {
  const stateFile = join(args.stateDir, 'issues-state.json');
  const st = readState(stateFile);
  st.processed = [...new Set([...st.processed, ...args.markDone])].sort((a, b) => a - b);
  writeFileSafe(stateFile, JSON.stringify(st, null, 2) + '\n');
  console.log(`res done ${args.markDone.join(',')}`);
  process.exit(0);
}

const args = parseArgs(process.argv.slice(2));
if (args.markDone) markDone(args);
else detect(args).catch((e) => fail(e?.message || String(e), { soft: true }));
