// 定位并调用 hyperframes CLI。
//
// 关键约束：hyperframes 硬性要求 Node >= 22.19，低于此版本 CLI 直接拒绝运行
// （"HyperFrames requires Node.js >= 22.19 (current: xx)"）。
// 本机全局 node 常常低于该版本，因此这里做三件事：
//   1. 找一个 >= 22.19 的 node（当前进程 / nvm 各版本目录 / PATH 上的 hyperframes）
//   2. 找到 hyperframes 可执行入口（PATH 上的 shim / nvm 版本目录下的全局安装）
//   3. 派生进程时把该 node 目录插到 PATH 最前，保证子进程也用对版本
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const MIN_NODE = [22, 19, 0];

function parseVersion(v) {
  const m = String(v || '').match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function nodeAtLeast(version, min = MIN_NODE) {
  const v = parseVersion(version);
  if (!v) return false;
  for (let i = 0; i < 3; i++) {
    if (v[i] > min[i]) return true;
    if (v[i] < min[i]) return false;
  }
  return true;
}

function nvmRoots() {
  const roots = [];
  const push = (p) => {
    if (p && !roots.includes(p) && existsSync(p)) roots.push(p);
  };
  push(process.env.NVM_HOME);
  // nvm-windows 的默认根目录随系统盘走，不写死盘符
  if (process.env.SystemDrive) push(join(process.env.SystemDrive, 'nvm'));
  push(join(homedir(), 'AppData', 'Roaming', 'nvm'));
  try {
    const out = execFileSync('nvm', ['root'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/Current Root:\s*(.+)/);
    if (m) push(m[1].trim());
  } catch { /* nvm 不存在就算了 */ }
  return roots;
}

/** 扫 nvm 各版本目录，找 >= 22.19 的最新 node */
function findNodeInNvm() {
  const found = [];
  for (const root of nvmRoots()) {
    let entries = [];
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const v = parseVersion(e.name);
      if (!v || !nodeAtLeast(e.name)) continue;
      const nodeDir = join(root, e.name);
      const nodeExe = join(nodeDir, 'node.exe');
      const nodeBin = join(nodeDir, 'bin', 'node');
      const exe = existsSync(nodeExe) ? nodeExe : existsSync(nodeBin) ? nodeBin : null;
      if (!exe) continue;
      found.push({ version: e.name, nodeDir, nodeExe: exe });
    }
  }
  found.sort((a, b) => parseVersion(b.version).join('.').localeCompare(parseVersion(a.version).join('.'), 'en', { numeric: true }));
  return found[0] || null;
}

function hyperframesIn(dir) {
  // 优先直接用 node.exe 跑 .mjs 入口：Windows 上 spawn 一个 .cmd 必须开 shell，
  // 会重新引入引号与路径转义问题，直接跑 .mjs 没有这层坑。
  const pkg = join(dir, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');
  if (existsSync(pkg)) {
    const nodeExe = join(dir, 'node.exe');
    const exe = existsSync(nodeExe) ? nodeExe : join(dir, 'bin', 'node');
    if (existsSync(exe)) return { cmd: exe, prefix: [pkg], shell: false };
  }
  const winShim = join(dir, 'hyperframes.cmd');
  if (existsSync(winShim)) return { cmd: winShim, prefix: [], shell: true };
  const unixShim = join(dir, 'hyperframes');
  if (existsSync(unixShim)) return { cmd: unixShim, prefix: [], shell: false };
  return null;
}

/**
 * 解析 hyperframes 调用方式。
 * 返回 { ok, cmd, prefix, nodeDir, nodeVersion, source, reason }
 */
export function resolveHyperframes() {
  const envBin = process.env.HYPERFRAMES_BIN;
  if (envBin && existsSync(envBin)) {
    const dir = resolve(envBin, '..');
    const isCmd = /\.(cmd|bat)$/i.test(envBin);
    return {
      ok: true, cmd: envBin, prefix: [], shell: isCmd,
      nodeDir: dir, nodeVersion: null, source: 'HYPERFRAMES_BIN',
    };
  }

  // PATH 上的 hyperframes —— 但它背后的 node 可能太旧
  try {
    const probe = spawnSync('hyperframes', ['--version'], { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const out = `${probe.stdout || ''}${probe.stderr || ''}`;
    if (probe.status === 0 && /^\d+\.\d+\.\d+/.test(out.trim())) {
      // 能跑起来说明它背后的 node 够新
      return { ok: true, cmd: 'hyperframes', prefix: [], shell: true, nodeDir: null, nodeVersion: null, source: 'PATH' };
    }
  } catch { /* 继续找 */ }

  const nvmNode = findNodeInNvm();
  if (nvmNode) {
    const hf = hyperframesIn(nvmNode.nodeDir);
    if (hf) {
      return {
        ok: true, cmd: hf.cmd, prefix: hf.prefix, shell: hf.shell,
        nodeDir: nvmNode.nodeDir, nodeVersion: nvmNode.version, source: 'nvm',
      };
    }
  }

  const cur = process.versions.node;
  return {
    ok: false,
    reason: nodeAtLeast(cur)
      ? `未找到 hyperframes CLI。装一个：npm i -g hyperframes（当前 node ${cur}）`
      : `当前 node ${cur} 低于 hyperframes 要求的 ${MIN_NODE.slice(0, 2).join('.')}，且 nvm 目录里没找到可用版本。用 nvm install ${MIN_NODE[0]}.${MIN_NODE[1]} 装一个新版本。`,
    nodeVersion: cur,
  };
}

/** 派生 hyperframes 子进程：cwd 设为工程目录，PATH 前插正确 node */
export function runHyperframes(hf, args, cwd, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (hf.nodeDir) {
    const sep = process.platform === 'win32' ? ';' : ':';
    env.PATH = `${hf.nodeDir}${sep}${process.env.PATH || ''}`;
  }
  const res = spawnSync(hf.cmd, [...hf.prefix, ...args], {
    cwd, env, encoding: 'utf8', shell: hf.shell === true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) {
    console.error('[teaching-video] 启动 hyperframes 失败：', res.error.message || res.error);
  }
  if (res.stderr) console.error(res.stderr);
  return {
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? String(res.error.message || res.error) : null,
  };
}
