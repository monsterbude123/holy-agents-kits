// ownerLayeredLayout.test.mjs — 应用目录按作者分层的布局契约
//
// 背景：管理仓 repos/（只读追踪）与 D:\workspace\GitHub（应用工作区）职责不同。
// 应用目录要能进去做开发和验证 ⇒ 按作者分层：<owner>/<repo>。
// 聚合分组目录升到应用目录顶层与 owner 目录平级，组内仍 <owner>__<repo> 单层。
//
// 核心设计：目录名不再由 owner__repo 拼装，而是**从实际目录层级推导**，
// 因此同一套扫描/构造逻辑能认得三种布局，manifest.path 永远等于实际相对路径：
//   <owner>/<repo>              —— 应用目录按作者分层
//   <group>/<owner>__<repo>     —— 聚合分组目录（组内单层）
//   <owner>__<repo>             —— 旧单层布局（兼容识别）

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanupDir } from './helpers.mjs';

const REPOS_DIR_ENV = 'GITHUB_KNOWLEDGE_HELPER_REPOS_DIR';

/** 在 dir 下造一个带 origin 的真 git 仓 */
function makeRepo(dir, owner, repo) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir, stdio: 'pipe' });
  writeFileSync(join(dir, 'README.md'), `# ${repo}\n`);
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir, stdio: 'pipe' });
  execFileSync(
    'git',
    ['remote', 'add', 'origin', `https://github.com/${owner}/${repo}.git`],
    { cwd: dir, stdio: 'pipe' }
  );
}

let reposRoot;
let savedEnv;

beforeEach(() => {
  savedEnv = process.env[REPOS_DIR_ENV];
  reposRoot = mkdtempSync(join(tmpdir(), 'ghh-ownerlayer-'));
  process.env[REPOS_DIR_ENV] = reposRoot;
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env[REPOS_DIR_ENV];
  else process.env[REPOS_DIR_ENV] = savedEnv;
});

describe('scanRepos — 应用目录按作者分层', () => {
  it('扫描 <owner>/<repo> 两层布局', async () => {
    makeRepo(join(reposRoot, 'bytedance', 'deer-flow'), 'bytedance', 'deer-flow');
    makeRepo(join(reposRoot, 'bytedance', 'trae-agent'), 'bytedance', 'trae-agent');
    makeRepo(join(reposRoot, 'Nutlope', 'hallmark'), 'Nutlope', 'hallmark');

    const { scanRepos } = await import('../lib/repoScan.mjs');
    const found = scanRepos();

    const names = found.map((f) => `${f.owner}/${f.repo}`).sort();
    assert.deepStrictEqual(names, [
      'Nutlope/hallmark',
      'bytedance/deer-flow',
      'bytedance/trae-agent',
    ]);
    assert.ok(found.every((f) => f.group === ''), 'owner 分层的仓 group 应为空');
  });

  it('顶层聚合目录仍被识别为 group，组内 owner__repo 单层', async () => {
    makeRepo(join(reposRoot, 'ai-skills-sets', 'anthropics__skills'), 'anthropics', 'skills');
    makeRepo(join(reposRoot, 'ai-app', 'AIDC-AI__Pixelle-Video'), 'AIDC-AI', 'Pixelle-Video');

    const { scanRepos } = await import('../lib/repoScan.mjs');
    const found = scanRepos();

    const byGroup = {};
    for (const f of found) byGroup[f.group] = (byGroup[f.group] || 0) + 1;
    assert.strictEqual(byGroup['ai-skills-sets'], 1);
    assert.strictEqual(byGroup['ai-app'], 1);
  });

  it('owner 目录与聚合目录可共存', async () => {
    makeRepo(join(reposRoot, 'sst', 'opencode'), 'sst', 'opencode');
    makeRepo(join(reposRoot, 'ai-prompt', 'f__prompts.chat'), 'f', 'prompts.chat');

    const { scanRepos } = await import('../lib/repoScan.mjs');
    const found = scanRepos();
    assert.strictEqual(found.length, 2);
    assert.ok(found.some((f) => f.owner === 'sst' && f.group === ''));
    assert.ok(found.some((f) => f.owner === 'f' && f.group === 'ai-prompt'));
  });

  it('旧单层布局（owner__repo 直接在根）仍可识别，不被当成 owner 目录', async () => {
    makeRepo(join(reposRoot, 'sst__opencode'), 'sst', 'opencode');

    const { scanRepos } = await import('../lib/repoScan.mjs');
    const found = scanRepos();
    assert.strictEqual(found.length, 1);
    assert.strictEqual(found[0].owner, 'sst');
    assert.strictEqual(found[0].repo, 'opencode');
    assert.strictEqual(found[0].group, '');
  });

  it('owner 目录本身不是 git 仓时不会被误收', async () => {
    makeRepo(join(reposRoot, 'sst', 'opencode'), 'sst', 'opencode');
    // 一个空的 owner 目录（没放仓）
    mkdirSync(join(reposRoot, 'emptyowner'), { recursive: true });

    const { scanRepos } = await import('../lib/repoScan.mjs');
    const found = scanRepos();
    assert.strictEqual(found.length, 1);
    assert.strictEqual(found[0].owner, 'sst');
  });
});

describe('add 落点 — 按作者分层', () => {
  /** 建一个项目根（含 manifest.json），把 cwd 指过去 —— addRepo 读 manifest 定位项目根 */
  function makeProjectRoot() {
    const proj = mkdtempSync(join(tmpdir(), 'ghh-proj-'));
    writeFileSync(
      join(proj, 'manifest.json'),
      JSON.stringify({ version: '1.1', updated_at: null, repo_count: 0, repos: [] })
    );
    mkdirSync(join(proj, 'docs'), { recursive: true });
    return proj;
  }

  it('新收录的仓落在 <owner>/<repo> 两层下', async () => {
    const { addRepo } = await import('../commands/add.mjs');
    const { makeBareRemote } = await import('./helpers.mjs');
    const remote = makeBareRemote();
    const proj = makeProjectRoot();
    const cwd = process.cwd();
    process.chdir(proj);
    try {
      const res = await addRepo({
        owner: 'acme',
        repo: 'widget',
        cloneUrl: `file://${remote.path}`,
        skipBuildIndex: true,
      });
      assert.strictEqual(res.ok, true);
      assert.ok(
        existsSync(join(reposRoot, 'acme', 'widget', '.git')),
        `应落在 ${join(reposRoot, 'acme', 'widget')}`
      );
      assert.strictEqual(res.entry.path, 'acme/widget');
      assert.strictEqual(res.entry.docs_path, 'docs/acme__widget');
    } finally {
      process.chdir(cwd);
      cleanupDir(remote.path);
      cleanupDir(proj);
    }
  });

  it('带 group 的仓落在 <group>/<owner>__<repo> 下', async () => {
    const { addRepo } = await import('../commands/add.mjs');
    const { makeBareRemote } = await import('./helpers.mjs');
    const remote = makeBareRemote();
    const proj = makeProjectRoot();
    const cwd = process.cwd();
    process.chdir(proj);
    try {
      const res = await addRepo({
        owner: 'acme',
        repo: 'gadget',
        group: 'ai-app',
        cloneUrl: `file://${remote.path}`,
        skipBuildIndex: true,
      });
      assert.strictEqual(res.ok, true);
      assert.ok(
        existsSync(join(reposRoot, 'ai-app', 'acme__gadget', '.git')),
        `应落在 ${join(reposRoot, 'ai-app', 'acme__gadget')}`
      );
      assert.strictEqual(res.entry.path, 'ai-app/acme__gadget');
      assert.strictEqual(res.entry.docs_path, 'docs/ai-app/acme__gadget');
    } finally {
      process.chdir(cwd);
      cleanupDir(remote.path);
      cleanupDir(proj);
    }
  });
});

describe('manifest path — 表达实际层级', () => {
  it('owner 分层的仓 path 为 <owner>/<repo>', async () => {
    const { buildEntryFromRepo } = await import('../lib/buildEntryFromRepo.mjs');
    const dir = join(reposRoot, 'bytedance', 'deer-flow');
    makeRepo(dir, 'bytedance', 'deer-flow');

    const e = buildEntryFromRepo(dir, {
      owner: 'bytedance', repo: 'deer-flow', group: '',
      relPath: 'bytedance/deer-flow',
      now: '2026-11-29T00:00:00+08:00',
    });
    assert.strictEqual(e.path, 'bytedance/deer-flow');
    assert.strictEqual(e.docs_path, 'docs/bytedance__deer-flow');
  });

  it('聚合分组的仓 path 为 <group>/<owner>__<repo>', async () => {
    const { buildEntryFromRepo } = await import('../lib/buildEntryFromRepo.mjs');
    const dir = join(reposRoot, 'ai-skills-sets', 'anthropics__skills');
    makeRepo(dir, 'anthropics', 'skills');

    const e = buildEntryFromRepo(dir, {
      owner: 'anthropics', repo: 'skills', group: 'ai-skills-sets',
      relPath: 'ai-skills-sets/anthropics__skills',
      now: '2026-11-29T00:00:00+08:00',
    });
    assert.strictEqual(e.path, 'ai-skills-sets/anthropics__skills');
    assert.strictEqual(e.docs_path, 'docs/ai-skills-sets/anthropics__skills');
  });

  it('path 由实际目录层级推导，不靠 owner__repo 拼装', async () => {
    // 回归：若 path 仍由 `${owner}__${repo}` 拼装，owner 分层下会与实际路径不符，
    // 导致 update/sync-to 拼出错误的绝对路径。
    const { scanRepos } = await import('../lib/repoScan.mjs');
    const { buildEntry } = await import('../lib/repoScan.mjs');

    makeRepo(join(reposRoot, 'bytedance', 'deer-flow'), 'bytedance', 'deer-flow');
    const s = scanRepos()[0];
    assert.ok(s.relPath, 'scan 结果须带 relPath（相对 repos 根的实际路径）');
    assert.strictEqual(s.relPath, 'bytedance/deer-flow');

    const e = buildEntry(join(reposRoot, s.relPath), {
      owner: s.owner, repo: s.repo, group: s.group, relPath: s.relPath, now: '2026-11-29T00:00:00+08:00',
    });
    assert.strictEqual(e.path, 'bytedance/deer-flow');
  });
});
