// 环境与 .env 解析：优先级 = 系统环境变量 > <项目根>/.agents/.env > <技能目录>/.env
// 手动解析而非 process.loadEnvFile：要剥 UTF-8 BOM（Windows 记事本存的 .env 带 BOM，
// loadEnvFile 会静默丢掉首个变量），且不覆盖已有环境变量。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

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

export function loadEnv() {
  for (let dir = process.cwd(); ;) {
    loadEnvFile(join(dir, '.agents', '.env'));
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  loadEnvFile(join(SKILL_DIR, '.env'));
}

/** 逐级读取一个键，返回来源层级（config 溯源用） */
export function traceKey(key) {
  const inProcess = Object.prototype.hasOwnProperty.call(process.env, key);
  if (inProcess) return { key, value: process.env[key], source: 'system_env' };
  for (let dir = process.cwd(); ;) {
    const p = join(dir, '.agents', '.env');
    if (existsSync(p)) {
      const text = readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
      const m = text.match(new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*)$`, 'm'));
      if (m) {
        let v = m[1].trim();
        const q = v[0];
        if ((q === '"' || q === "'") && v.endsWith(q)) v = v.slice(1, -1);
        return { key, value: v, source: 'project_env', path: p };
      }
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  const skillEnv = join(SKILL_DIR, '.env');
  if (existsSync(skillEnv)) {
    const text = readFileSync(skillEnv, 'utf8').replace(/^\uFEFF/, '');
    const m = text.match(new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*)$`, 'm'));
    if (m) {
      let v = m[1].trim();
      const q = v[0];
      if ((q === '"' || q === "'") && v.endsWith(q)) v = v.slice(1, -1);
      return { key, value: v, source: 'skill_env', path: skillEnv };
    }
  }
  return { key, value: null, source: 'missing' };
}
