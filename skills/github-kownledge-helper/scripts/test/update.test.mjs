// update.test.mjs — updateOne 默认分支守卫（issue #95 回归）
//
// 守卫契约：update 回写 manifest 前，以**远端实测**的默认分支为参照
// （lib/remoteDefaultBranch.mjs 三级回退，不用 manifest 的 default_branch ——
// 它是 add/scan 时检出的分支）。HEAD 不在远端默认分支上时不记录 HEAD 的 sha，
// 改记远端默认分支的 sha，并打明确警告；输出行带分支名。
//
// 夹具走真 git（本技能测试惯例，见 helpers.mjs）：bare remote + clone 出各分支场景，
// 不碰真实 repos 目录 —— tmpRoot 含 manifest.json，chdir 后 reposRoot() 解析到 tmpRoot/repos。

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateOne } from '../commands/update.mjs';
import {
  parseSymrefLine,
  parseRemoteTrackingRef,
  parseHeadBranchLine,
  remoteDefaultBranch,
} from '../lib/remoteDefaultBranch.mjs';
import { makeBareRemote, git, cleanupDir, leaveDir } from './helpers.mjs';

const REPOS_DIR_ENV = 'GITHUB_KNOWLEDGE_HELPER_REPOS_DIR';

let savedReposDir;

beforeEach(() => {
  savedReposDir = process.env[REPOS_DIR_ENV];
  delete process.env[REPOS_DIR_ENV];
});

afterEach(() => {
  if (savedReposDir === undefined) delete process.env[REPOS_DIR_ENV];
  else process.env[REPOS_DIR_ENV] = savedReposDir;
});

/** tmp 项目根（含 manifest.json）+ repos/ 目录；chdir 进去后 reposRoot() 指向 tmpRoot/repos */
function makeProject() {
  const root = mkdtempSync(join(tmpdir(), 'ghh-update-'));
  writeFileSync(
    join(root, 'manifest.json'),
    '{"version":"1.1","updated_at":null,"repo_count":0,"repos":[]}'
  );
  mkdirSync(join(root, 'repos'));
  return root;
}

/** clone bare remote 到项目 repos/ 下 */
function cloneTo(root, bare, name = 'acme__widget') {
  const dest = join(root, 'repos', name);
  git(root, ['clone', '-q', bare, dest]);
  return dest;
}

/** 与 clone 目录对应的 manifest 条目（current_commit 预填收录时的 main sha，贴近真实 manifest） */
function entryFor(bare, baseSha) {
  return {
    name: 'widget',
    owner: 'acme',
    full_name: 'acme/widget',
    url: bare,
    path: 'acme__widget',
    docs_path: 'docs/acme__widget',
    group: '',
    default_branch: 'main',
    added_at: '2026-12-07T00:00:00+08:00',
    last_pull_at: '2026-12-07T00:00:00+08:00',
    current_commit: baseSha,
    current_commit_short: baseSha.slice(0, 7),
    current_commit_date: '2026-12-07T00:00:00+08:00',
    tags: [],
    notes: '',
  };
}

/** 捕获 console.log/warn，返回行数组 + 恢复函数 */
function captureConsole() {
  const lines = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (m) => lines.push(String(m));
  console.warn = (m) => lines.push(String(m));
  return {
    lines,
    restore() {
      console.log = origLog;
      console.warn = origWarn;
    },
  };
}

describe('updateOne 默认分支守卫', () => {
  it('HEAD 在远端默认分支上：记录 HEAD 的 sha 与 remote_default_branch，输出带 [main]', async () => {
    const { path: bare, sha: baseSha } = makeBareRemote();
    const root = makeProject();
    const repoDir = cloneTo(root, bare);
    const cwd = process.cwd();
    process.chdir(root);
    const cap = captureConsole();
    try {
      const entry = entryFor(bare, baseSha);
      const r = await updateOne(entry, 1, 1);
      assert.strictEqual(r.ok, true);
      const headSha = git(repoDir, ['rev-parse', 'HEAD']);
      assert.strictEqual(entry.current_commit, headSha);
      assert.strictEqual(entry.remote_default_branch, 'main');
      assert.strictEqual(r.branch, 'main');
      const text = cap.lines.join('\n');
      assert.match(text, new RegExp(`up to date \\(${baseSha.slice(0, 7)}\\) \\[main\\]`));
    } finally {
      cap.restore();
      process.chdir(cwd);
      leaveDir(root);
      cleanupDir(root);
      cleanupDir(bare);
    }
  });

  it('issue #95 回归：HEAD 在已推送的特性分支上，manifest 记远端默认分支的 sha 并告警', async () => {
    const { path: bare, sha: baseSha } = makeBareRemote();
    const root = makeProject();
    const repoDir = cloneTo(root, bare);
    // 特性分支：提交并推送（有 upstream，pull --ff-only 才能成功 —— 这正是 issue 的实际场景）
    git(repoDir, ['checkout', '-q', '-b', 'feat']);
    writeFileSync(join(repoDir, 'feat.txt'), 'feat\n');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-q', '-m', 'feat work']);
    git(repoDir, ['push', '-q', '-u', 'origin', 'feat']);

    const cwd = process.cwd();
    process.chdir(root);
    const cap = captureConsole();
    try {
      const entry = entryFor(bare, baseSha);
      const r = await updateOne(entry, 1, 1);
      assert.strictEqual(r.ok, true);
      const mainSha = git(repoDir, ['rev-parse', 'origin/main']);
      const featSha = git(repoDir, ['rev-parse', 'HEAD']);
      assert.notStrictEqual(featSha, mainSha);
      // manifest 必须记 main 的 sha，不是特性分支的
      assert.strictEqual(entry.current_commit, mainSha);
      assert.strictEqual(entry.current_commit_short, mainSha.slice(0, 7));
      assert.strictEqual(entry.remote_default_branch, 'main');
      // 明确警告 + 输出行带被记录的分支名（不是特性分支名）
      const text = cap.lines.join('\n');
      assert.match(text, /当前工作树在分支 feat 上，update 不会记录特性分支的提交/);
      assert.match(text, new RegExp(`up to date \\(${mainSha.slice(0, 7)}\\) \\[main\\]`));
    } finally {
      cap.restore();
      process.chdir(cwd);
      leaveDir(root);
      cleanupDir(root);
      cleanupDir(bare);
    }
  });

  it('审核 Must 回归：off-default 且本地无 origin/<default> 跟踪引用（单分支克隆+上游改默认分支名）→ 回退记 HEAD 不写空 sha', async () => {
    const { path: bare, sha: baseSha } = makeBareRemote();
    const root = makeProject();
    // 单分支克隆只建 origin/main 跟踪引用；之后上游新增 trunk 并把 HEAD 重指过去
    const repoDir = join(root, 'repos', 'acme__widget');
    git(root, ['clone', '-q', '--single-branch', '--branch', 'main', bare, repoDir]);
    git(bare, ['branch', 'trunk', baseSha]);
    git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
    // 本地 main 领先一格（不推）：让「记 HEAD」与「预填 baseSha」可区分
    writeFileSync(join(repoDir, 'local.txt'), 'local\n');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-q', '-m', 'local ahead']);
    const cwd = process.cwd();
    process.chdir(root);
    const cap = captureConsole();
    try {
      const entry = entryFor(bare, baseSha);
      const r = await updateOne(entry, 1, 1);
      assert.strictEqual(r.ok, true);
      const headSha = git(repoDir, ['rev-parse', 'HEAD']);
      assert.notStrictEqual(headSha, baseSha);
      // 本地无 origin/trunk：守卫不得把空串写进 manifest，回退记本地 HEAD
      assert.strictEqual(entry.current_commit, headSha);
      assert.strictEqual(entry.current_commit_short, headSha.slice(0, 7));
      assert.strictEqual(entry.remote_default_branch, 'trunk');
      assert.strictEqual(r.branch, 'main');
      const text = cap.lines.join('\n');
      assert.match(text, /本地无 origin\/trunk 跟踪引用/);
    } finally {
      cap.restore();
      process.chdir(cwd);
      leaveDir(root);
      cleanupDir(root);
      cleanupDir(bare);
    }
  });

  it('远端默认分支前进：changed=true，输出 旧->新 [main]', async () => {
    const { path: bare, sha: baseSha } = makeBareRemote();
    const root = makeProject();
    const repoDir = cloneTo(root, bare);
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const entry = entryFor(bare, baseSha);
      let cap = captureConsole();
      try {
        const r1 = await updateOne(entry, 1, 1);
        assert.strictEqual(r1.changed, false);
      } finally {
        cap.restore();
      }

      // 远端 main 前进一格（bare 之外的工作仓提交并推送）
      const work = mkdtempSync(join(tmpdir(), 'ghh-update-work-'));
      const workRepo = join(work, 'seed');
      git(work, ['clone', '-q', bare, workRepo]);
      writeFileSync(join(workRepo, 'new.txt'), 'new\n');
      git(workRepo, ['add', '.']);
      git(workRepo, ['commit', '-q', '-m', 'advance main']);
      git(workRepo, ['push', '-q', 'origin', 'main']);

      cap = captureConsole();
      try {
        const r2 = await updateOne(entry, 1, 1);
        assert.strictEqual(r2.changed, true);
        const newSha = git(repoDir, ['rev-parse', 'origin/main']);
        assert.notStrictEqual(newSha, baseSha);
        assert.strictEqual(entry.current_commit, newSha);
        const text = cap.lines.join('\n');
        assert.match(text, new RegExp(`-> ${newSha.slice(0, 7)} \\[main\\]`));
      } finally {
        cap.restore();
        leaveDir(work);
        cleanupDir(work);
      }
    } finally {
      process.chdir(cwd);
      leaveDir(root);
      cleanupDir(root);
      cleanupDir(bare);
    }
  });
});

describe('remoteDefaultBranch 三级回退', () => {
  it('parseSymrefLine：ls-remote --symref 首行 → 分支名', () => {
    assert.strictEqual(
      parseSymrefLine('ref: refs/heads/main\tHEAD\nabc123\tHEAD'),
      'main'
    );
    assert.strictEqual(parseSymrefLine('abc123\tHEAD'), '');
    assert.strictEqual(parseSymrefLine(''), '');
  });

  it('parseRemoteTrackingRef：origin/main → main，前缀不符返回空', () => {
    assert.strictEqual(parseRemoteTrackingRef('origin/main', 'origin'), 'main');
    assert.strictEqual(parseRemoteTrackingRef('main', 'origin'), '');
    assert.strictEqual(parseRemoteTrackingRef('upstream/main', 'origin'), '');
    assert.strictEqual(parseRemoteTrackingRef('', 'origin'), '');
  });

  it('parseHeadBranchLine：remote show 的 HEAD branch 行 → 分支名', () => {
    assert.strictEqual(
      parseHeadBranchLine(' * remote origin\n   Fetch URL: x\n   HEAD branch: main\n'),
      'main'
    );
    assert.strictEqual(parseHeadBranchLine('Fetch URL: x'), '');
  });

  it('一级命中：正常 clone 的仓，ls-remote --symref 直接解析出默认分支', () => {
    const { path: bare } = makeBareRemote();
    const root = makeProject();
    try {
      const repoDir = cloneTo(root, bare);
      assert.strictEqual(remoteDefaultBranch(repoDir, 'origin'), 'main');
    } finally {
      cleanupDir(root);
      cleanupDir(bare);
    }
  });

  it('一级失败落二级：origin url 损坏但本地 remote-tracking HEAD 还在', () => {
    const { path: bare } = makeBareRemote();
    const root = makeProject();
    try {
      const repoDir = cloneTo(root, bare);
      git(repoDir, ['remote', 'set-url', 'origin', join(tmpdir(), 'ghh-no-such-remote-xyz')]);
      assert.strictEqual(remoteDefaultBranch(repoDir, 'origin'), 'main');
    } finally {
      cleanupDir(root);
      cleanupDir(bare);
    }
  });

  it('三级全失败返回空（不猜，由调用方决定降级）', () => {
    const { path: bare } = makeBareRemote();
    const root = makeProject();
    try {
      const repoDir = cloneTo(root, bare);
      git(repoDir, ['remote', 'set-url', 'origin', join(tmpdir(), 'ghh-no-such-remote-xyz')]);
      // 删 remote HEAD 符号引用本体。不能用 update-ref -d：它默认解引用，删的是目标 ref
      git(repoDir, ['symbolic-ref', '--delete', 'refs/remotes/origin/HEAD']);
      assert.strictEqual(remoteDefaultBranch(repoDir, 'origin'), '');
    } finally {
      cleanupDir(root);
      cleanupDir(bare);
    }
  });
});
