// minio_driver.mjs — MinIO / S3 兼容对象存储驱动（generic-storage-sync 子项）
// 传输层 = 官方 mc CLI 子进程（S3 签名/分片/重试由上游维护，本驱动零 S3 协议代码）；
// 语义完全遵循 references/driver-spi.md：淘汰走 .trash/、purge 仅 lifecycle、索引原子回写。
//
// 介质 endpoint 格式：<mc-alias>/<bucket>[/prefix]（例：STORAGE_TARGET_MINIO=minio:gss-backup/kb）
// 凭据由 mc 自己管理（用户一次性 `mc alias set`），本驱动不碰密钥；
// mc 可执行文件解析顺序：options.mcPath > .env 的 MINIO_MC_PATH > PATH 上的 mc；
// 测试可注入 options.mcRunner（async (args, {signal}) => {status, stdout, stderr}）替代真 mc。

import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BaseDriver, DriverError, DRIVER_ERROR_CODES as E } from './driver_spi.mjs';
import { loadEnv } from './env.mjs';

const INDEX_NAME = '.ghh-index.json';
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const baseOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? p : p.slice(i + 1); };
const sha256 = async (p) => { const h = createHash('sha256'); for await (const c of createReadStream(p)) h.update(c); return h.digest('hex'); };

export class MinioDriver extends BaseDriver {
  constructor(options = {}) {
    super(options);
    const env = options.env ?? loadEnv();
    this.mcPath = options.mcPath || env.MINIO_MC_PATH || 'mc';
    this.mcRunner = options.mcRunner ?? null; // 测试注入点；缺省走真 mc 子进程
    if (!this.root || !String(this.root).includes('/')) {
      throw new DriverError(E.GSS_E_CONFIG, 'minio driver endpoint 必须是 <mc-alias>/<bucket>[/prefix]');
    }
  }

  get driverType() { return 'minio'; }

  /** 桶级基准路径（alias/bucket）：mc ls/stat --json 的 key 都是桶相对，列表/元数据拼回要用它 */
  get bucketBase() {
    const seg = this.root.split('/').filter(Boolean);
    return seg.slice(0, 2).join('/');
  }

  /** 介质内路径解析：空 → 介质根；带 alias 前缀的原样；否则挂到介质根下 */
  resolveTarget(p) {
    const n = this.norm(p);
    if (!n) return this.root;
    return n.startsWith(`${this.root}/`) ? n : this.joinPath(this.root, n);
  }

  /** 异步跑一条 mc 子命令：signal 触发即 kill；非零退出抛 DriverError（quiet=true 时不抛） */
  async _mc(args, { signal, quiet = false } = {}) {
    this.throwIfAborted(signal);
    const run = async () => {
      if (this.mcRunner) return this.mcRunner(args, { signal });
      return new Promise((resolve, reject) => {
        const child = spawn(this.mcPath, args, { shell: false, windowsHide: true });
        let stdout = '', stderr = '';
        child.stdout.on('data', (d) => { stdout += d; });
        child.stderr.on('data', (d) => { stderr += d; });
        const onAbort = () => child.kill('SIGKILL');
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        child.on('error', (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(new DriverError(E.GSS_E_CONFIG, `无法启动 mc（${this.mcPath}）：${err.message}。请安装 MinIO 客户端或用 MINIO_MC_PATH 指定路径`, err));
        });
        child.on('close', (code, sig) => {
          signal?.removeEventListener('abort', onAbort);
          resolve({ status: signal?.aborted ? -2 : (code ?? (sig ? -1 : 0)), stdout, stderr });
        });
      });
    };
    const r = await run();
    if (signal?.aborted) throw new DriverError(E.GSS_E_ABORTED, 'transfer aborted by signal');
    if (r.status !== 0 && !quiet) {
      const msg = (r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ');
      throw new DriverError(E.GSS_E_IO, `mc ${args[0]} 失败(status=${r.status}): ${msg}`);
    }
    return r;
  }

  /** 本地文件流式 SHA-256 + 大小（校验基准） */
  async _localDigest(localSrc) {
    const h = createHash('sha256');
    let size = 0;
    for await (const c of createReadStream(localSrc)) { h.update(c); size += c.length; }
    return { sha256: h.digest('hex'), size };
  }

  /** 远端 stat：存在返回 {size,lastModified,key}，不存在返回 null */
  async _remoteInfo(remotePath) {
    const p = this.resolveTarget(remotePath);
    const r = await this._mc(['stat', '--json', p], { quiet: true });
    if (r.status !== 0) return null;
    try {
      const j = JSON.parse(r.stdout);
      return { size: Number(j.size || 0), lastModified: j.lastModified || '', key: j.key || p };
    } catch {
      return null;
    }
  }

  async ping() {
    const r = await this._mc(['stat', this.root], { quiet: true });
    if (r.status !== 0) {
      throw new DriverError(E.GSS_E_NETWORK, `mc stat ${this.root} 失败: ${(r.stderr || '').trim()}（检查 mc alias set 与桶存在性）`);
    }
    return { ok: true, driverType: this.driverType, root: this.root };
  }

  async _upload(localSrc, remoteDst, options = {}) {
    const dst = this.resolveTarget(remoteDst);
    this.throwIfAborted(options.signal);
    const digest = await this._localDigest(localSrc);
    await this._mc(['cp', localSrc, dst], { signal: options.signal });
    const info = await this._remoteInfo(dst);
    if (!info || info.size !== digest.size) {
      throw new DriverError(E.GSS_E_CHECKSUM, `上传后大小不符: ${dst} 期望 ${digest.size} 实际 ${info?.size ?? '无'}`);
    }
    options.onProgress?.(digest.size, digest.size);
    return { bytesWritten: digest.size, sha256: digest.sha256 };
  }

  async _download(remoteSrc, localDst, options = {}) {
    const src = this.resolveTarget(remoteSrc);
    this.throwIfAborted(options.signal);
    const info = await this._remoteInfo(src);
    await this._mc(['cp', src, localDst], { signal: options.signal });
    const digest = await this._localDigest(localDst);
    if (info && info.size !== digest.size) {
      throw new DriverError(E.GSS_E_CHECKSUM, `下载后大小不符: ${src} 期望 ${info.size} 实际 ${digest.size}`);
    }
    options.onProgress?.(digest.size, digest.size);
    return { bytesWritten: digest.size, sha256: digest.sha256 };
  }

  async _exists(remotePath) {
    return (await this._remoteInfo(remotePath)) !== null;
  }

  async _stat(remotePath) {
    const p = this.resolveTarget(remotePath);
    const info = await this._remoteInfo(p);
    if (!info) throw new DriverError(E.GSS_E_NOT_FOUND, `stat failed (not found): ${p}`);
    const isDir = info.key.endsWith('/');
    return { path: p, name: baseOf(p), size: info.size, mtimeMs: Date.parse(info.lastModified) || 0, isDirectory: isDir, isFile: !isDir };
  }

  async _list(remoteDirPrefix) {
    const p = this.resolveTarget(remoteDirPrefix);
    const r = await this._mc(['ls', '--json', p], { quiet: true });
    const out = [];
    for (const line of (r.stdout || '').split('\n')) {
      if (!line.trim()) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      const key = j.key || '';
      const isDir = key.endsWith('/');
      out.push({
        name: baseOf(key.replace(/\/$/, '')),
        path: this.joinPath(this.bucketBase, key), // mc 的 key 是桶相对（含 prefix 段），拼回桶级基准
        size: Number(j.size || 0),
        mtimeMs: Date.parse(j.lastModified || '') || 0,
        isDirectory: isDir, isFile: !isDir,
      });
    }
    return out;
  }

  /** 软删除：S3 无 rename → cp 到 .trash/<ts>_<原名> 校验后删源；绝不直接 rm */
  async _moveToTrash(remotePath, trashPrefix) {
    const src = this.resolveTarget(remotePath);
    const trash = this.norm(trashPrefix) || this.trashRoot;
    const dst = this.joinPath(trash, `${stamp()}_${baseOf(src)}`);
    await this._mc(['cp', src, dst]);
    const [srcInfo, dstInfo] = [await this._remoteInfo(src), await this._remoteInfo(dst)];
    if (!dstInfo || (srcInfo && srcInfo.size !== dstInfo.size)) {
      throw new DriverError(E.GSS_E_TRASH_FAILED, `移入回收站校验失败: ${src} -> ${dst}`);
    }
    await this._mc(['rm', src]);
    return { from: src, to: dst };
  }

  /** 物理抹除：全流程唯一允许物理删除的入口，仅 lifecycle 冷却期满后调用 */
  async _purge(remotePath) {
    const p = this.resolveTarget(remotePath);
    await this._mc(['rm', '--force', p]);
    return { purged: true, path: p };
  }

  async _readIndex() {
    const r = await this._mc(['cat', this.joinPath(this.root, INDEX_NAME)], { quiet: true });
    if (r.status !== 0) return null;
    try { return JSON.parse(r.stdout); } catch (err) {
      throw new DriverError(E.GSS_E_IO, `远端索引解析失败: ${INDEX_NAME}`, err);
    }
  }

  /** 原子写：S3 PUT 单对象即原子；先落本地临时件再上传，崩溃时远端旧索引零污染 */
  async _writeIndex(content) {
    const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    const tmp = mkdtempSync(join(tmpdir(), 'gss-minio-'));
    const tmpFile = join(tmp, INDEX_NAME);
    writeFileSync(tmpFile, text, 'utf-8');
    try {
      const dst = this.joinPath(this.root, INDEX_NAME);
      await this._mc(['cp', tmpFile, dst]);
      return { path: dst, bytes: Buffer.byteLength(text) };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
