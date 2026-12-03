// Everything HTTP 凭据解析与 DPAPI 加解密。
//
// 明文密码**永不落盘、永不进 argv**（argv 会经进程列表暴露）。解析顺序：
//   1. EV_USER + EV_PASS 环境变量      —— 最高优先级，什么都不持久化
//   2. DPAPI 加密凭据文件              —— EV_CRED_FILE，缺省 ~/.everything-cred.dat
//      [ProtectedData]::Protect(..., "CurrentUser") 的 base64；只有创建它的那个
//      Windows 账户在这台机器上能解开。
//   3. null                            —— 未认证；健康闸门会大声报出来，不静默继续。
//
// 为什么用 [ProtectedData] 而不是 ConvertFrom-SecureString：后者依赖
// Microsoft.PowerShell.Security 模块，在部分主机上无法自动加载。
// 明文经子进程**环境块**传给 PowerShell，绝不拼进命令字符串。

import './env.mjs';
import { createRequire } from 'node:module';

// 刻意不叫 `require`：ESM 里没有注入的 require，用 req 避免与模块装载器混淆。
const req = createRequire(import.meta.url);

const _cache = new Map();

/**
 * 硬化的模块装载：某些宿主会间歇性地从 require() 拿到 null/残缺的内置模块。
 * 重试并缓存，保证每日任务不会随机猝死。
 */
export function safeRequire(name, expect, attempts = 10) {
  if (_cache.has(name)) return _cache.get(name);
  const want = Array.isArray(expect) ? expect : expect ? [expect] : [];
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    let m = null;
    try {
      m = req(name);
    } catch (e) {
      lastErr = e;
      m = null;
    }
    if (m && want.every((k) => m[k] !== undefined)) {
      _cache.set(name, m);
      return m;
    }
    lastErr = lastErr || new Error(`require("${name}") returned an unusable value`);
  }
  throw new Error(
    `require("${name}") did not resolve after ${attempts} attempts` +
      (lastErr ? `: ${lastErr.message}` : '')
  );
}

const child_process = safeRequire('child_process', 'execFileSync');
const fs = safeRequire('fs', 'readFileSync');
const os = safeRequire('os', 'homedir');
const path = safeRequire('path', 'join');

/** DPAPI 凭据文件路径（可用 EV_CRED_FILE 覆盖） */
export const CRED_FILE = process.env.EV_CRED_FILE || path.join(os.homedir(), '.everything-cred.dat');

/**
 * PowerShell 可执行文件：优先 pwsh 7，其次 PATH 里的 pwsh.exe，最后 Windows 自带的 powershell.exe。
 * 用 EV_PS 可强制指定。
 */
export const PS =
  process.env.EV_PS ||
  ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'pwsh.exe'].find((p) => {
    try {
      return p.includes('\\') ? fs.existsSync(p) : true;
    } catch (_) {
      return false;
    }
  }) ||
  'powershell.exe';

function runPS(script, extraEnv) {
  return child_process
    .execFileSync(PS, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
      timeout: 30000,
    })
    .trim();
}

const PROTECT = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Security',
  '$b = [Text.Encoding]::UTF8.GetBytes($env:EV_PLAIN)',
  '$p = [Security.Cryptography.ProtectedData]::Protect($b, $null, "CurrentUser")',
  '[Convert]::ToBase64String($p)',
].join('; ');

const UNPROTECT = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Security',
  '$p = [Convert]::FromBase64String($env:EV_BLOB)',
  '$b = [Security.Cryptography.ProtectedData]::Unprotect($p, $null, "CurrentUser")',
  '[Text.Encoding]::UTF8.GetString($b)',
].join('; ');

/** 用 DPAPI 加密明文 → base64 */
export function protect(plain) {
  return runPS(PROTECT, { EV_PLAIN: plain });
}

/** base64 → DPAPI 解密 → 明文 */
export function unprotect(b64) {
  return runPS(UNPROTECT, { EV_BLOB: b64 });
}

function fromEnv() {
  const user = process.env.EV_USER;
  const pass = process.env.EV_PASS;
  if (user && pass) return { user, pass, source: 'env' };
  return null;
}

function fromDpapi() {
  let raw;
  try {
    raw = fs.readFileSync(CRED_FILE, 'utf8');
  } catch (_) {
    return null; // 没有凭据文件不是错误
  }
  const user = (raw.match(/^user:(.*)$/m) || [, ''])[1].trim();
  const blob = (raw.match(/^pass:(.*)$/m) || [, ''])[1].replace(/\s+/g, '');
  const shell = process.env.EV_PS || 'pwsh.exe / powershell.exe';

  if (!user || !blob) {
    return { error: `credential file ${CRED_FILE} is malformed (expected "user:" and "pass:" lines)` };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(blob)) {
    return { error: `credential file ${CRED_FILE} does not contain a base64 DPAPI blob` };
  }

  try {
    const pass = unprotect(blob);
    if (!pass) return { error: `DPAPI decrypt of ${CRED_FILE} produced an empty password` };
    return { user, pass, source: 'dpapi' };
  } catch (e) {
    const m = (e.stderr || '') + (e.message || '');
    return {
      error: /CryptographicException|Access is denied|key not valid/i.test(m)
        ? `DPAPI decrypt failed — ${CRED_FILE} was created by a different Windows user or machine (decrypt via ${shell})`
        : `DPAPI decrypt failed via ${shell}: ${(m || e.message).split('\n')[0]}`,
    };
  }
}

/** @returns {{user:string,pass:string,source:string} | {error:string} | null} */
export function resolve() {
  return fromEnv() || fromDpapi();
}

/** 解析失败即抛错 —— 调用方必须失败得响亮，不能静默降级成未认证请求。 */
export function requireCred() {
  const cred = resolve();
  if (cred && cred.error) throw new Error(cred.error);
  return cred;
}

/** 生成 HTTP Basic 认证头 */
export function header(cred) {
  return 'Basic ' + Buffer.from(cred.user + ':' + cred.pass, 'utf8').toString('base64');
}
