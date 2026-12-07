// remoteDefaultBranch.mjs — 解析远端默认分支名（三级回退）
//
// 为什么不能用 manifest 的 default_branch 当参照：它是 add/scan 那一刻 HEAD 所在
// 的分支（repoScan.mjs / buildEntryFromRepo.mjs），检出过特性分支再扫描就会把
// 特性分支名写进 manifest —— 拿它当「远端默认分支」的守卫形同虚设（issue #95）。
//
// 取法按可靠性回退（各分支的实测输出见对应解析函数注释）：
//   1. git ls-remote --symref <remote> HEAD      联网、最可靠
//   2. git symbolic-ref --short refs/remotes/<remote>/HEAD   纯本地，但 clone 后
//      未建 remote HEAD 符号引用时报 "not a symbolic ref"（git() 失败返回 ''
//      → 自然落到下一级）
//   3. git remote show <remote>                  联网、最慢
//
// 全部落空返回 ''，由调用方决定降级行为（失败不静默）。

import { git } from './git.mjs';

/**
 * 解析 `git ls-remote --symref` 输出的首行：
 *   "ref: refs/heads/main\tHEAD"（第二列是 HEAD 的 sha）
 * 命中返回分支名，否则返回 ''。
 */
export function parseSymrefLine(out) {
  const m = out.match(/^ref:\s+refs\/heads\/(\S+)\s+HEAD$/m);
  return m ? m[1] : '';
}

/**
 * 解析 `git symbolic-ref --short refs/remotes/<remote>/HEAD` 的输出
 * "origin/main" → 'main'；前缀不是 <remote>/ 时返回 ''（防串台）。
 */
export function parseRemoteTrackingRef(ref, remote) {
  const prefix = remote + '/';
  return ref.startsWith(prefix) ? ref.slice(prefix.length) : '';
}

/**
 * 解析 `git remote show <remote>` 输出中的 "  HEAD branch: main" 行，
 * 命中返回分支名，否则返回 ''。
 */
export function parseHeadBranchLine(out) {
  const m = out.match(/^\s*HEAD branch:\s*(\S+)\s*$/m);
  return m ? m[1] : '';
}

/** 远端默认分支名；三级取法全失败返回 '' */
export function remoteDefaultBranch(absPath, remote = 'origin') {
  const sym = git(absPath, ['ls-remote', '--symref', remote, 'HEAD']);
  const fromSym = parseSymrefLine(sym);
  if (fromSym) return fromSym;

  const local = git(absPath, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
  const fromLocal = parseRemoteTrackingRef(local, remote);
  if (fromLocal) return fromLocal;

  const show = git(absPath, ['remote', 'show', remote]);
  return parseHeadBranchLine(show);
}
