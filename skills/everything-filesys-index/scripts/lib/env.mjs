// .env 三级查找：系统环境变量 > <项目根>/.agents/.env > <技能目录>/.env
//
// 手动解析而不用 process.loadEnvFile：Windows 记事本存的 .env 带 UTF-8 BOM，
// loadEnvFile 会**静默丢掉首个变量**（实测）；另外加载时不得覆盖已有环境变量。
//
// 定位一律基于脚本自身路径（import.meta.url），不依赖 process.cwd() ——
// agent 调用脚本时 CWD 通常是用户项目根，不是技能目录。

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 技能根目录（本文件在 <技能根>/scripts/lib/ 下） */
export const SKILL_DIR = resolve(HERE, '..', '..');

/** 解析一个 .env 文件到 process.env；已存在的变量不覆盖。 */
export function loadEnvFile(path) {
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

/** 按优先级加载三级 .env；项目级找不到不报错。 */
export function loadEnvChain({ cwd = process.cwd(), skillDir = SKILL_DIR } = {}) {
  for (let dir = cwd; ;) {
    loadEnvFile(join(dir, '.agents', '.env'));
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  loadEnvFile(join(skillDir, '.env'));
}

// 导入即生效：调用方 `import './env.mjs'` 后再读 process.env 才是对的顺序。
loadEnvChain();
