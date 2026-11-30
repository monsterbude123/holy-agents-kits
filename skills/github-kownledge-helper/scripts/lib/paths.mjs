// paths.mjs — 项目路径解析（统一从 env 取，禁 process.env 直读）
//
// 设计：原实现用 import.meta.url 反推项目根（编译后位置一变就坏）。
// 现改造：所有路径一律经 load_env().get()，环境变量 GITHUB_KNOWLEDGE_HELPER_SPACE
// 提供项目根绝对路径，load_env 在首次 get 时自动初始化。
//
// 兼容：getProjectRoot(cwd) 仍保留「从 cwd 向上找 manifest.json」的探测能力，
// 用于测试在 tmpRoot 跑的 case；非空 cwd 时优先用 cwd 解析，回退到 env 提供的 root。
//
// 惰性：路径常量改为函数，导入本模块不再触发 env 初始化 → `cli.mjs --help` 无需配置即可跑。

import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { get, load_env, resolveReposDir, REPOS_DIR_ENV } from './envStrict.mjs';

/** env 提供的项目根（保证存在 + 含 manifest.json） */
export function projectRoot() {
  load_env();
  return get('project_root');
}

/**
 * repos/ 根目录。
 *
 * 跟随 cwd 定位到的项目根解析（不是全局 env 的 project_root）：
 * 测试在 tmpRoot 跑（process.chdir）时，repos 根必须落在 tmpRoot 下，
 * 否则会命中用户全局 ~/.agents/.env 里的配置，解析到真实项目目录去。
 * cwd 找不到项目根时回退到 env 的 project_root —— 这就是技能的**全局模式**：
 * 项目根由全局 ~/.agents/.env 指定，从任何目录跑都能命中同一个管理仓。
 * 全局配置只对它自己指定的项目根生效（见 resolveReposDir 第 3 条）。
 */
export function reposRoot(cwd = process.cwd()) {
  // 显式 REPOS_DIR 完整决定了 repos 根,不再要求 SPACE 配置(issue:测试密封性——
  // 测试用 beforeEach 把 REPOS_DIR 指到 tmp 夹具即可自足;此前会先在 load_env 的
  // SPACE 强校验上炸掉,轮不到 REPOS_DIR 生效,新环境 npm test 直接红)
  const fromEnv = String(process.env[REPOS_DIR_ENV] ?? '').trim();
  if (fromEnv) return resolveReposDir(cwd);
  const root = getProjectRoot(cwd);
  return resolveReposDir(root);
}

/** env 提供的 docs/ 根目录 */
export function docsRoot() {
  load_env();
  return get('docs_root');
}

/** env 提供的 manifest.json 绝对路径 */
export function manifestPath() {
  load_env();
  return get('manifest_path');
}

// 聚合目录列表（用于推断 group 字段）
export const GROUPS = ['ai-app', 'ai-prompt', 'ai-skills-sets'];

/**
 * 解析项目根：cwd 不为空时从 cwd 向上找第一个含 manifest.json 的目录；
 * 找不到或 cwd 为空时回退到 env 提供的项目根。
 *
 * 用途：CLI 命令在项目根运行时，cwd 即项目根 → 直接返回；
 * 单元/集成测试在 tmpRoot 运行（process.chdir）时，自动定位到 tmpRoot。
 * 这样 lib 层函数不依赖全局状态，测试可安全在 tmp 跑。
 */
export function getProjectRoot(cwd = process.cwd()) {
  if (!cwd) return projectRoot();
  let dir = cwd;
  while (true) {
    if (existsSync(join(dir, 'manifest.json'))) return dir;
    const parent = join(dir, '..');
    if (parent === dir) return projectRoot(); // 兜底
    dir = parent;
  }
}

/** getProjectRoot 下的派生路径。 */
export function getProjectPaths(cwd = process.cwd()) {
  const root = getProjectRoot(cwd);
  return {
    root,
    repos: reposRoot(),
    docs: join(root, 'docs'),
    manifest: join(root, 'manifest.json'),
  };
}
