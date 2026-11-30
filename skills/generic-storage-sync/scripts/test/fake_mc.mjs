#!/usr/bin/env node
// fake_mc.mjs — mc CLI 测试替身：把 <alias>/... 路径映射到本地镜像目录，模拟驱动用到的 mc 子命令。
// 仅测试用（minio_driver.test.mjs 经 options.mcRunner 注入），不是真 mc；支持子命令：
//   stat [--json] <path> | cp <src> <dst> | ls [--json] <dir> | cat <path> | rm [--force] <path>
// 映射规则：路径首段（alias）剥离，剩余部分相对 FAKE_MC_ROOT（由测试进程环境传入）。
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const ROOT = process.env.FAKE_MC_ROOT;
if (!ROOT) { console.error('fake_mc: FAKE_MC_ROOT not set'); process.exit(3); }

/** "alias/bucket/prefix/key" → <ROOT>/bucket/prefix/key；本地绝对路径原样（cp 的本地侧） */
function resolve(p) {
  if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/')) return p;
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return join(ROOT, ...parts.slice(1));
}
/** 桶的文件系统目录（真实 mc 的 stat/ls key 都是桶内相对） */
function bucketFs(origPath) {
  const parts = String(origPath).replace(/\\/g, '/').split('/').filter(Boolean);
  return join(ROOT, parts[1] ?? '');
}
function statEntry(p, bucketDir) {
  if (!existsSync(p)) return null;
  const s = statSync(p);
  const key = relative(bucketDir, p).replace(/\\/g, '/') + (s.isDirectory() ? '/' : '');
  return { key, size: s.isDirectory() ? 0 : s.size, lastModified: s.mtime.toISOString() };
}
const fail = (m) => { console.error(m); process.exit(1); };

const args = process.argv.slice(2).filter((a) => a !== '--json' && a !== '--force' && a !== '-r');
const cmd = args[0];

switch (cmd) {
  case 'stat': {
    const p = resolve(args[1]);
    const e = statEntry(p, bucketFs(args[1]));
    if (!e) { console.error(`Object does not exist: ${args[1]}`); process.exit(1); }
    console.log(JSON.stringify(e));
    break;
  }
  case 'cat': {
    const p = resolve(args[1]);
    if (!existsSync(p) || statSync(p).isDirectory()) { console.error(`Object does not exist: ${args[1]}`); process.exit(1); }
    process.stdout.write(readFileSync(p));
    break;
  }
  case 'cp': {
    const [, srcArg, dstArg] = args;
    const src = resolve(srcArg);
    const dst = resolve(dstArg);
    if (!existsSync(src)) fail(`Object does not exist: ${srcArg}`);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
    break;
  }
  case 'ls': {
    const p = resolve(args[1]);
    if (!existsSync(p)) { console.error(`Unable to list folder: ${args[1]}`); process.exit(1); }
    const bucketDir = bucketFs(args[1]);
    for (const name of readdirSync(p)) {
      const e = statEntry(join(p, name), bucketDir);
      console.log(JSON.stringify(e));
    }
    break;
  }
  case 'rm': {
    const p = resolve(args[1]);
    rmSync(p, { recursive: true, force: true });
    if (!existsSync(dirname(p))) mkdirSync(dirname(p), { recursive: true });
    break;
  }
  case 'alias': break; // fake：alias set 无操作
  default: fail(`fake_mc: unsupported command ${cmd}`);
}
