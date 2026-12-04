#!/usr/bin/env node
// sync-vendor —— 本技能 vendor 供应链的**薄壳**：真正干活的是仓级通用引擎
// `skill-creator-v2/scripts/vendor-tool.mjs`（清单驱动、零依赖、任何技能都能用）。
//
// 为什么是薄壳而不是把引擎抄一份：通用逻辑只写一份（AGENTS.md「通用规则正文只写一份」），
// 抄一份就变成两份实现各自漂移；本文件只负责「找到引擎 + 把参数透传过去 + 补默认 vendor 目录」。
//
// 用法（与 vendor-tool 同名子命令，参数直接透传）：
//   node scripts/sync-vendor.mjs verify
//   node scripts/sync-vendor.mjs check
//   node scripts/sync-vendor.mjs update --ref v0.10.12 [--yes]
//   node scripts/sync-vendor.mjs generate
//
// I/O 契约：stdout 只出一行 JSON；日志走 stderr；成功 0、失败 1。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = resolve(HERE, '..');
const VENDOR = join(SKILL_DIR, 'vendor');

/**
 * 引擎候选位置（按序命中即用）：
 *   1. 环境变量 HOLY_AGENTS_KITS_VENDOR_TOOL —— 显式覆盖
 *   2. 技能的**同级**技能目录：<skills根>/skill-creator-v2/scripts/vendor-tool.mjs
 *      这一条同时覆盖两种布局：
 *        仓内检出 → <repo>/skills/skill-creator-v2/scripts/vendor-tool.mjs
 *        装机布局 → ~/.agents/skills/skill-creator-v2/scripts/vendor-tool.mjs
 *      （<skills根> = 本技能所在目录的上一级，所以是 HERE/../..）
 *   3. 本技能目录内的 vendor-tool.mjs（技能自带上引擎时）
 */
function candidates() {
  const out = [];
  if (process.env.HOLY_AGENTS_KITS_VENDOR_TOOL) out.push(process.env.HOLY_AGENTS_KITS_VENDOR_TOOL);
  out.push(resolve(HERE, '..', '..', 'skill-creator-v2', 'scripts', 'vendor-tool.mjs'));
  out.push(resolve(HERE, 'vendor-tool.mjs'));
  return out;
}

const tool = candidates().find((p) => existsSync(p));
if (!tool) {
  console.error('[sync-vendor] 找不到仓级 vendor 引擎 vendor-tool.mjs');
  console.error('[sync-vendor] 它属于 skill-creator-v2 技能：先装它，或设 HOLY_AGENTS_KITS_VENDOR_TOOL 指向引擎文件');
  process.stdout.write(JSON.stringify({
    ok: false,
    error: 'vendor-tool.mjs 未找到（skill-creator-v2 未安装？）',
  }) + '\n');
  process.exit(1);
}

const argv = process.argv.slice(2);
const hasVendor = argv.some((a) => a === '--vendor' || a.startsWith('--vendor='));
const args = hasVendor ? argv : [...argv, '--vendor', VENDOR];

const r = spawnSync(process.execPath, [tool, ...args], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
