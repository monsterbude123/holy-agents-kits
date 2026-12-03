// Everything HTTP 凭据管理 CLI（DPAPI 加密存储）。
//
// 用法：
//   node auth.mjs --set      从环境变量 EV_USER / EV_PASS 写入 DPAPI 凭据文件
//   node auth.mjs --show     显示用户名与来源（**不打印密码**）
//   node auth.mjs --delete   删除凭据文件
//
// 密码只在环境变量里走一趟：不落明文、不进 argv（argv 会经进程列表暴露）。
// 加密用 [ProtectedData]::Protect(..., "CurrentUser")，只有创建它的那个
// Windows 账户在这台机器上能解开；文件 ACL 同时锁到当前用户 + SYSTEM。
//
// I/O 契约：stdout 一行 JSON 信封；过程日志走 stderr。

import './lib/env.mjs';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolve, requireCred, protect, CRED_FILE, PS } from './lib/auth.mjs';

function reply(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(exitCode);
}

function ps(script, extraEnv = {}) {
  return execFileSync(PS, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
    windowsHide: true,
    timeout: 30000,
  }).trim();
}

/** 把文件 ACL 锁到当前用户 + SYSTEM；失败不致命（文件仍是 DPAPI 加密的） */
function lockDown(pathStr) {
  try {
    ps(
      `$ErrorActionPreference = "Stop"; $p = '${pathStr.replace(/'/g, "''")}'; ` +
        `$acl = Get-Acl $p; ` +
        `$acl.SetAccessRuleProtection($true, $false); ` +
        `$acl.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($env:USERNAME,'FullControl','Allow'))); ` +
        `$acl.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule('SYSTEM','FullControl','Allow'))); ` +
        `Set-Acl -Path $p -AclObject $acl; "ok"`
    );
    return 'ACL locked to current user + SYSTEM';
  } catch (e) {
    return 'ACL restriction failed (' + ((e.stderr || e.message || '').split('\n')[0]) + ') — file still DPAPI-encrypted';
  }
}

const mode = (process.argv[2] || '').toLowerCase();

if (mode === '--delete' || mode === 'delete') {
  if (!existsSync(CRED_FILE)) {
    console.error(`[everything] no credential file at ${CRED_FILE} — nothing to do`);
    reply({ ok: true, data: { action: 'delete', file: CRED_FILE, deleted: false } });
  }
  unlinkSync(CRED_FILE);
  console.error(`[everything] deleted ${CRED_FILE}`);
  reply({ ok: true, data: { action: 'delete', file: CRED_FILE, deleted: true } });
}

if (mode === '--show' || mode === 'show') {
  const cred = resolveCredSafe();
  if (!cred) {
    console.error(`[everything] no credentials configured (checked env and ${CRED_FILE})`);
    reply({ ok: true, data: { action: 'show', file: CRED_FILE, configured: false } });
  }
  if (cred.error) {
    console.error('[everything] CREDENTIAL ERROR: ' + cred.error);
    reply({ ok: false, error: cred.error }, 1);
  }
  console.error(`[everything] user=${cred.user} source=${cred.source} shell=${PS}`);
  reply({ ok: true, data: { action: 'show', file: CRED_FILE, configured: true, user: cred.user, source: cred.source, shell: PS } });
}

// 默认动作 = --set
const user = process.env.EV_USER;
const pass = process.env.EV_PASS;

if (!user || !pass) {
  const msg =
    'Set EV_USER and EV_PASS in the environment, then re-run. Example: ' +
    `$env:EV_USER='admin'; $env:EV_PASS='<password>'; node auth.mjs --set — the values are read from the environment only, never written in plaintext.`;
  console.error('[everything] ' + msg);
  reply({ ok: false, error: msg }, 1);
}

try {
  const blob = protect(pass);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(blob)) {
    throw new Error('encryption did not return a base64 blob (got: ' + blob.slice(0, 40) + ')');
  }

  mkdirSync(dirname(CRED_FILE), { recursive: true });
  writeFileSync(CRED_FILE, `user:${user}\npass:${blob}\n`, { encoding: 'utf8', mode: 0o600 });

  const aclNote = lockDown(CRED_FILE);

  // 立刻验一次往返：读不回来的凭据文件会让每日任务静默退化成未认证请求。
  delete process.env.EV_USER;
  delete process.env.EV_PASS;
  const verified = resolveCredSafe();
  if (!verified || verified.error || verified.user !== user || verified.source !== 'dpapi' || verified.pass !== pass) {
    console.error('[everything] FAILED: credential written but read-back did not match: ' + (verified && verified.error ? verified.error : 'value mismatch'));
    reply({ ok: false, error: 'credential read-back mismatch' }, 1);
  }

  console.error(`[everything] stored ${CRED_FILE} (${aclNote}); round-trip decrypt OK`);
  reply({ ok: true, data: { action: 'set', file: CRED_FILE, user, crypto: 'DPAPI ProtectedData (CurrentUser)', acl: aclNote, verified: true } });
} catch (e) {
  console.error('[everything] FAILED: ' + ((e.stderr || e.message || String(e)).split('\n')[0]));
  reply({ ok: false, error: ((e.stderr || e.message || String(e)).split('\n')[0]) }, 1);
}

// ---- 内部：用 resolve 而不是 requireCred，才能把「无凭据」与「解析失败」分开 ----
function resolveCredSafe() {
  try {
    return requireCred();
  } catch (e) {
    return { error: e.message };
  }
}
