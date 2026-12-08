// update.mjs — 按 manifest 拉取仓库并回写状态
// 规则（与 references/rules.md §4 一致）：
//   - ff-only：遇非快进不重置，报告状态
//   - 顺序执行：禁止并发
//   - 失败不静默：clone/pull 失败必须报告
//   - 浅克隆优先：shallow 仓库 fetch 时拿不到老历史，但 ff-only pull 不需要
// 长过程：每个阶段（start / fetch / pull / done）必须即时打日志，否则用户视角卡死。

import { join } from 'node:path';
import { reposRoot } from '../lib/paths.mjs';
import { git, gitStream } from '../lib/git.mjs';
import { readManifest, writeManifest } from '../lib/manifest.mjs';
import { nowIsoShanghai } from '../lib/time.mjs';
import { logStart, logResult, isProgressBar } from '../lib/updateLog.mjs';
import { remoteDefaultBranch } from '../lib/remoteDefaultBranch.mjs';

/**
 * 更新单个仓库：git fetch + git pull --ff-only + 回写 manifest
 * 回写前有默认分支守卫：HEAD 不在远端默认分支上时，记录远端默认分支的 sha 并告警
 * 不强推，遇非快进/网络失败返回 ok=false + 详细 message
 */
export async function updateOne(repo, idx, total) {
  const absPath = join(reposRoot(), repo.path);
  const before = git(absPath, ['rev-parse', '--short', 'HEAD']);

  logStart(idx, total, repo, before);

  // 1. fetch（流式，长过程）
  const fetchRes = await gitStream(
    absPath,
    ['fetch', 'origin', '--progress'],
    (line, stream) => {
      // 静默进度条，错误透出
      if (isProgressBar(line)) return;
      console.log(`  [${repo.name}/fetch] ${line}`);
    },
    { label: repo.name, timeoutMs: 3 * 60_000 }
  );
  if (!fetchRes.ok) {
    const msg =
      fetchRes.exitReason === 'timeout'
        ? `fetch timeout (3min)`
        : `fetch failed (exit ${fetchRes.code})`;
    const r = {
      repo, ok: false, before, after: before, changed: false, message: msg,
    };
    logResult(idx, total, r);
    return r;
  }

  // 2. pull --ff-only（短命令，可批式）
  const pullRes = await gitStream(
    absPath,
    ['pull', '--ff-only'],
    (line) => {
      // pull 短，几乎无输出；透出 stderr
      console.log(`  [${repo.name}/pull] ${line}`);
    },
    { label: repo.name, timeoutMs: 60_000 }
  );
  if (!pullRes.ok) {
    const msg =
      pullRes.exitReason === 'timeout'
        ? `pull timeout (1min)`
        : `pull --ff-only failed (exit ${pullRes.code})`;
    const r = {
      repo, ok: false, before, after: before, changed: false, message: msg,
    };
    logResult(idx, total, r);
    return r;
  }

  // 3. 读取新状态（HEAD 实测值）
  const after = git(absPath, ['rev-parse', '--short', 'HEAD']);
  const shaFull = git(absPath, ['rev-parse', 'HEAD']);
  const commitDate = git(absPath, ['log', '-1', '--format=%cI', 'HEAD']);
  const currentBranch = git(absPath, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'HEAD';

  // 4. 默认分支守卫：回写前确认 HEAD 在**远端默认分支**上。
  //    参照系必须是远端实测（lib/remoteDefaultBranch.mjs 三级回退），
  //    不能拿 manifest 的 default_branch —— 它是 add/scan 时检出的分支（issue #95）。
  const remote = 'origin';
  const defaultBranch = remoteDefaultBranch(absPath, remote);
  const prevRecordedShort = repo.current_commit_short;

  let recordedShort = after;
  let recordedFull = shaFull;
  let recordedDate = commitDate;
  let recordedBranch = currentBranch;
  let changed = before !== after;
  let rBefore = before; // 日志口径：正常路径是 HEAD before/after，off-default 改述被记录 commit 的变迁

  if (defaultBranch) {
    recordedBranch = defaultBranch;
    if (currentBranch !== defaultBranch) {
      // HEAD 在特性分支上：不把特性分支的提交当「仓库当前状态」，记远端默认分支的 sha。
      // 守卫只证明**远端**存在该分支（联网实测），不证明**本地**存在跟踪引用——
      // 浅克隆单分支 refspec / 上游刚改默认分支名都会让 origin/<default> 不存在：
      // rev-parse 返回空串时回退记 HEAD（与三级全失败同款），杜绝空 sha 回写 manifest。
      const refFull = git(absPath, ['rev-parse', `${remote}/${defaultBranch}`]);
      const refShort = git(absPath, ['rev-parse', '--short', `${remote}/${defaultBranch}`]);
      if (refFull && refShort) {
        recordedFull = refFull;
        recordedShort = refShort;
        recordedDate =
          git(absPath, ['log', '-1', '--format=%cI', `${remote}/${defaultBranch}`]) || commitDate;
        // changed / 日志以被记录的 commit 为准：HEAD 在特性分支上时 HEAD 的 before/after 对 manifest 无意义
        changed = prevRecordedShort !== recordedShort;
        rBefore = prevRecordedShort || before;
        console.warn(
          `  [${repo.name}] ⚠ 当前工作树在分支 ${currentBranch} 上，update 不会记录特性分支的提交（manifest 记录 ${remote}/${defaultBranch} = ${recordedShort}）`
        );
      } else {
        recordedBranch = currentBranch;
        console.warn(
          `  [${repo.name}] ⚠ 本地无 ${remote}/${defaultBranch} 跟踪引用（浅克隆或上游已改默认分支名），manifest 按当前 HEAD (${after}) 记录`
        );
      }
    }
  } else {
    // 三级取法全失败：无法确认 HEAD 是否在默认分支上 → 明确警告 + 按旧行为记录 HEAD
    console.warn(
      `  [${repo.name}] ⚠ 无法确认 ${remote} 默认分支，manifest 按当前 HEAD (${after}) 记录`
    );
  }

  // 5. 回写 manifest
  repo.current_commit = recordedFull;
  repo.current_commit_short = recordedShort;
  repo.current_commit_date = recordedDate;
  if (defaultBranch) repo.remote_default_branch = defaultBranch;
  repo.last_pull_at = nowIsoShanghai();

  const r = {
    repo, ok: true, before: rBefore, after: recordedShort, changed,
    branch: recordedBranch,
    message: changed ? `updated ${rBefore} -> ${recordedShort}` : 'already up to date',
  };
  logResult(idx, total, r);
  return r;
}

/** CLI 注册信息（由 cli.mjs 汇总） */
export const def = {
  usage: 'update <repo>',
  summary: '更新单个仓库（full_name，如 bytedance/deer-flow）',
  booleans: [],
  strings: [],
  positionals: 1,
  async run(flags, positionals) {
    const repo = positionals[0];
    const manifest = readManifest();
    const idx = manifest.repos.findIndex(
      (r) => r.full_name === repo || r.path.endsWith(repo) || r.name === repo
    );
    if (idx === -1) {
      console.log(`NOT FOUND: ${repo}（按 full_name / path / name 匹配均无）`);
      return;
    }
    await updateOne(manifest.repos[idx], idx + 1, manifest.repos.length);
    // updateOne 已自带阶段日志（start/fetch/pull/done），单仓不再额外汇总
    writeManifest(manifest);
  },
};
