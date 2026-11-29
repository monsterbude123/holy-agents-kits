// globalEnvMode.test.mjs — 全局配置层（~/.agents/.env）的解析契约
//
// 契约：
//   1. 全局 .env（家目录下的 .agents/.env）是技能的**全局配置源**：
//      技能在任意目录跑都能靠它定位到同一个管理仓（manifest + docs + repos）。
//   2. 键的优先级：process.env > 项目级 .env > 全局 .env。
//   3. 全局配置只对它自己指定的项目根生效 —— 别的项目根（测试 tmpRoot、其它项目）
//      不受全局的 repos 根影响（否则测试会写到真实项目目录去）。
//   4. _setDotEnvForTest(false) = 完全隔离：项目级与全局级 .env 都不读。

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  load_env,
  get,
  _resetForTest,
  _setDotEnvForTest,
  _setGlobalEnvForTest,
  SKILL_ENV,
  SKILL_ENV_STD,
  GLOBAL_ENV_KEY,
  REPOS_DIR_ENV,
} from '../lib/envStrict.mjs';
import { makeFakeRoot, cleanupDir } from './helpers.mjs';

/** 写一个 .env 文件，返回路径 */
function writeEnvFile(dir, content) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '.env');
  writeFileSync(file, content);
  return file;
}

let savedRoot;
let savedRootStd;
let savedReposDir;
let savedGlobalKey;
let tmpDirs;

beforeEach(() => {
  savedRoot = process.env[SKILL_ENV];
  savedRootStd = process.env[SKILL_ENV_STD];
  savedReposDir = process.env[REPOS_DIR_ENV];
  savedGlobalKey = process.env[GLOBAL_ENV_KEY];
  delete process.env[SKILL_ENV];
  delete process.env[SKILL_ENV_STD];
  delete process.env[REPOS_DIR_ENV];
  delete process.env[GLOBAL_ENV_KEY];
  tmpDirs = [];
  _resetForTest();
  // 项目级 .env 全部关掉：本文件只测全局层，避免命中真实 ~/.agents/.env
  _setDotEnvForTest(false);
});

afterEach(() => {
  if (savedRoot === undefined) delete process.env[SKILL_ENV];
  else process.env[SKILL_ENV] = savedRoot;
  if (savedRootStd === undefined) delete process.env[SKILL_ENV_STD];
  else process.env[SKILL_ENV_STD] = savedRootStd;
  if (savedReposDir === undefined) delete process.env[REPOS_DIR_ENV];
  else process.env[REPOS_DIR_ENV] = savedReposDir;
  if (savedGlobalKey === undefined) delete process.env[GLOBAL_ENV_KEY];
  else process.env[GLOBAL_ENV_KEY] = savedGlobalKey;
  for (const d of tmpDirs) cleanupDir(d);
  _resetForTest();
});

describe('全局配置层（~/.agents/.env）', () => {
  it('项目级 .env 缺失时，项目根由全局 .env 指定（全局模式）', () => {
    const root = makeFakeRoot();
    tmpDirs.push(root);
    const globalFile = writeEnvFile(
      join(tmpdir(), `ghh-global-${Date.now()}`),
      `${SKILL_ENV_STD}=${root}\n`
    );
    _setGlobalEnvForTest(globalFile);

    load_env();
    assert.strictEqual(get('project_root'), root);
    assert.strictEqual(get('manifest_path'), join(root, 'manifest.json'));
    assert.strictEqual(get('docs_root'), join(root, 'docs'));
  });

  it('全局模式下 repos 根跟着项目根走（读该项目的 .agents/.env）', () => {
    const root = makeFakeRoot();
    tmpDirs.push(root);
    const external = join(tmpdir(), `ghh-global-repos-${Date.now()}`);
    mkdirSync(external, { recursive: true });
    tmpDirs.push(external);
    writeEnvFile(join(root, '.agents'), `${REPOS_DIR_ENV}=${external}\n`);

    const globalFile = writeEnvFile(
      join(tmpdir(), `ghh-global2-${Date.now()}`),
      `${SKILL_ENV_STD}=${root}\n`
    );
    _setGlobalEnvForTest(globalFile);

    load_env();
    assert.strictEqual(get('repos_root'), external);
  });

  it('全局 .env 自带 repos 根时，对它自己指定的项目根生效', () => {
    const root = makeFakeRoot();
    tmpDirs.push(root);
    const external = join(tmpdir(), `ghh-global-repos2-${Date.now()}`);
    mkdirSync(external, { recursive: true });
    tmpDirs.push(external);

    const globalFile = writeEnvFile(
      join(tmpdir(), `ghh-global3-${Date.now()}`),
      `${SKILL_ENV_STD}=${root}\n${REPOS_DIR_ENV}=${external}\n`
    );
    _setGlobalEnvForTest(globalFile);

    load_env();
    assert.strictEqual(get('repos_root'), external);
  });

  it('回归：cwd 的项目根不是全局指定的那个 → 不吃全局的 repos 根', async () => {
    // 全局 .env 指向 rootA；cwd 探测出的是 rootB。
    // rootB 必须用自己的 <rootB>/repos，不能被全局的 repos 根带偏
    // （否则 tmpRoot 跑测试会写到真实项目目录去）。
    const rootA = makeFakeRoot();
    const rootB = makeFakeRoot();
    tmpDirs.push(rootA, rootB);
    const external = join(tmpdir(), `ghh-global-repos3-${Date.now()}`);
    mkdirSync(external, { recursive: true });
    tmpDirs.push(external);

    const globalFile = writeEnvFile(
      join(tmpdir(), `ghh-global4-${Date.now()}`),
      `${SKILL_ENV_STD}=${rootA}\n${REPOS_DIR_ENV}=${external}\n`
    );
    _setGlobalEnvForTest(globalFile);

    const cwd = process.cwd();
    process.chdir(rootB);
    try {
      const { reposRoot } = await import('../lib/paths.mjs');
      assert.strictEqual(reposRoot(), join(rootB, 'repos'));
    } finally {
      process.chdir(cwd);
    }
  });

  it('process.env 优先于全局 .env', () => {
    const root = makeFakeRoot();
    tmpDirs.push(root);
    const globalFile = writeEnvFile(
      join(tmpdir(), `ghh-global5-${Date.now()}`),
      `${SKILL_ENV_STD}=${join(root, 'wrong')}\n`
    );
    _setGlobalEnvForTest(globalFile);
    process.env[SKILL_ENV_STD] = root;

    load_env();
    assert.strictEqual(get('project_root'), root);
  });

  it('全局配置文件路径可用 GLOBAL_ENV_KEY 显式指定', () => {
    const root = makeFakeRoot();
    tmpDirs.push(root);
    const globalFile = writeEnvFile(
      join(tmpdir(), `ghh-global6-${Date.now()}`),
      `${SKILL_ENV_STD}=${root}\n`
    );
    // 项目级指向一个不存在的文件（等于「项目级没有配置」），
    // 全局层由 GLOBAL_ENV_KEY 指定 —— 不走 ~/.agents/.env 自动探测。
    _setDotEnvForTest(join(tmpdir(), 'ghh-no-such-project.env'));
    process.env[GLOBAL_ENV_KEY] = globalFile;

    load_env();
    assert.strictEqual(get('project_root'), root);
    assert.strictEqual(get('dot_env_path'), globalFile);
  });

  it('完全隔离（_setDotEnvForTest(false)）时不读任何 .env', () => {
    const root = makeFakeRoot();
    tmpDirs.push(root);
    const globalFile = writeEnvFile(
      join(tmpdir(), `ghh-global7-${Date.now()}`),
      `${SKILL_ENV_STD}=${root}\n`
    );
    _setGlobalEnvForTest(false);

    assert.throws(() => load_env(), /未设置/);
    assert.ok(globalFile); // 仅确认文件已生成，用例断言在上面的 throws
  });
});
