#!/usr/bin/env node
// model-backup.mjs —— 模型加密压缩 → 上传百度网盘 的备份流水线
//
// 我们自己的模型备份方法（样例参考：references/model-backup-method.md）：
//   选模型 → 收集**同名附件** → zip 加密打包 → 上传 → 写台账
//
// 附件规则：同一目录下、与模型同名（含 .cm-info / .preview / .civitai 标记）的附属文件
// （元信息 json、预览图、说明 txt…）与模型本体打进同一个包。
//
// 压缩工具用 Info-ZIP 的 zip/unzip（跨平台：Linux/macOS 自带，Windows 用 GnuWin32 版），
// 不用 7-Zip —— 7-Zip 不是通用工具，且 -mhe（加密文件名头）只有 7z 格式支持。
//
// 用法：
//   node scripts/model-backup.mjs pick   --root=<模型库根目录> --include=loras --limit=2
//   node scripts/model-backup.mjs pack   --root=... --include=... --limit=2 --password=ai123456
//   node scripts/model-backup.mjs migrate --root=<模型库根目录> [--role=llm] [--work-dir=<暂存目录>]
//   node scripts/model-backup.mjs verify --pack=<本地.zip> --password=ai123456
//   node scripts/model-backup.mjs restore --pack=<本地.zip> --to=<还原目录> --password=ai123456
//   node scripts/model-backup.mjs upload --pack=<本地.zip> --remote=/apps/bdpan/model-backup/x.zip
//   node scripts/model-backup.mjs ledger --dir=<台账目录>
//
// migrate = pack + upload 一条龙，额外做三件事：
//   ① 按角色分类（llm/diffusion/vae/lora/text-encoder/…）并保留原目录结构落到网盘
//   ② 超过百度单文件上限（普通 4G / 会员 8G / 超级会员 16G）自动分卷 .001 .002 …
//   ③ 打完包传完就删本地暂存包（**模型原件不动** —— 删原件是人的决定）
//
// 通用选项：--dry-run（只演练不写）、--json（stdout 单行 JSON 信封）
// 上传走 scripts/transfer.mjs（原生分片：进度 + 续传 + sha256 校验），
// 协议细节见 references/transfer-protocol.md。

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, appendFileSync, writeFileSync, unlinkSync, renameSync, linkSync, copyFileSync, rmSync, openSync, readSync, writeSync, closeSync, utimesSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, relative } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs, num, human } from './args.mjs';
import { sha256File } from './hashes.mjs';
import { pickRepresentative } from './ledger.mjs';

// 解析可执行文件：Windows 上 Node 的 spawn 不走 shell，PATH 里的 shell 包装脚本
// （如用户主目录下的 bin/zip 包装脚本）无法被 spawnSync 执行 —— 必须指向真实的 .exe。
// 跨平台：Linux/macOS 直接用 PATH 里的 zip/unzip。
function resolveBin(name, envVar) {
  if (process.env[envVar]) return process.env[envVar];
  if (process.platform === 'win32') {
    // 安装根从环境变量取，不写死盘符：GnuWin32 装到别处也能找到
    for (const root of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
      if (!root) continue;
      const p = join(root, 'GnuWin32', 'bin', name + '.exe');
      if (existsSync(p)) return p;
    }
    // **Git for Windows 自带 Info-ZIP 的 unzip.exe**（usr\bin\unzip.exe）——
    // 它**不在 Windows 的 PATH 里**（只在 Git Bash 的 PATH 里），所以上面两处都找不到。
    // 找不到的后果不是「打包失败」而是更隐蔽的：readPackManifest 读不出旧包的 manifest
    // → 复用判定以为内容变了 → 每次都重打包 → sha256 变了 → 断点续传作废
    //（实测：本机装了 Git 但没装 GnuWin32，自测就红在「已有包且内容未变 → 复用不重打」）
    for (const root of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
      if (!root) continue;
      const p = join(root, 'Git', 'usr', 'bin', name + '.exe');
      if (existsSync(p)) return p;
    }
  }
  return name;
}
const ZIP_BIN = resolveBin('zip', 'ZIP_BIN');
const UNZIP_BIN = resolveBin('unzip', 'UNZIP_BIN');
const DEFAULT_PASSWORD = process.env.MODEL_BACKUP_PASSWORD || 'ai123456';
// 模型库根与暂存目录都是机器本地配置，不写死默认路径：
// 命令行 > 环境变量 > 用户主目录下的约定位置。
// 暂存目录默认与模型库同盘（模型的父目录下的 .model-backup-packs）——
// 免得几个 GB 的包把系统盘写满；跨盘时用 MODEL_BACKUP_WORK 覆盖。
const DEFAULT_WORK = process.env.MODEL_BACKUP_WORK || join(homedir(), '.model-backup-packs');
function defaultWorkDir(root) {
  if (process.env.MODEL_BACKUP_WORK) return DEFAULT_WORK;
  try {
    const parent = dirname(resolve(root));
    if (parent && parent !== resolve(root)) return join(parent, '.model-backup-packs');
  } catch {}
  return DEFAULT_WORK;
}
function modelsRoot(opt) {
  const r = opt.root || process.env.MODEL_BACKUP_ROOT;
  if (!r) throw new Error('需要 --root=<模型库根目录>（或设环境变量 MODEL_BACKUP_ROOT）');
  return r;
}

const MODEL_EXTS = new Set(['.safetensors', '.ckpt', '.gguf', '.pth', '.pt', '.bin', '.onnx']);
const ATTACH_EXTS = new Set(['.json', '.yaml', '.yml', '.txt', '.png', '.jpeg', '.jpg', '.info', '.md']);
const ATTACH_MARKERS = ['.cm-info', '.preview', '.civitai', '.info', '.metadata'];

// ---- 角色分类（迁移用） ----
// 分类层 = 模型在这个模型库里的**角色**；结构层 = 原始相对路径。
// 远端布局：/apps/bdpan/model-backup/<role>/<原结构>/<包名>
// 角色判定顺序：--role 显式指定 → 第一个路径段命中词表 → 模型库根名命中词表 → 扩展名兜底。
const ROLE_WORDS = [
  [/^loras?$/i, 'lora'], [/^lycoris$/i, 'lora'],
  [/^text[_-]?encoders?$/i, 'text-encoder'],
  [/^vae(s)?$/i, 'vae'],
  [/^diffusion[_-]?models?$/i, 'diffusion'], [/^unet$/i, 'diffusion'],
  [/^checkpoints?$/i, 'checkpoint'],
  [/^latent[_-]?upscal(e|er)[_-]?models?$/i, 'upscale'], [/^upscalers?$/i, 'upscale'],
  [/^embeddings?$/i, 'embedding'],
  [/^clip$/i, 'clip'], [/^controlnet$/i, 'controlnet'],
  [/^llms?$/i, 'llm'], [/^vlm$/i, 'vlm'],
  [/^matting$/i, 'matting'], [/^u2net$/i, 'matting'],
  [/^latentsync/i, 'video'], [/^sync$/i, 'video'],
  [/^whisper/i, 'speech'],
];
const ROLE_BY_EXT = {
  '.gguf': 'llm', '.onnx': 'matting', '.safetensors': 'diffusion',
  '.ckpt': 'checkpoint', '.pt': 'checkpoint', '.pth': 'checkpoint', '.bin': 'checkpoint',
};
const roleOfName = (name) => {
  const s = String(name || '').replace(/^\.+/, '');
  for (const [re, role] of ROLE_WORDS) if (re.test(s)) return role;
  return null;
};

// 角色的语义边界：同一个角色下的包放在一起，同名时靠路径区分。
function classify(root, modelPath, override) {
  const rel = relative(resolve(root), resolve(modelPath)).split('\\').join('/');
  const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  const relFile = rel.slice(rel.lastIndexOf('/') + 1);
  if (override) return { role: override, sub: relDir };
  const segs = relDir.split('/').filter(Boolean);
  if (segs.length) {
    const r = roleOfName(segs[0]);
    if (r) return { role: r, sub: segs.slice(1).join('/') };
  }
  const byRoot = roleOfName(basename(resolve(root)));
  if (byRoot) return { role: byRoot, sub: relDir };
  return { role: ROLE_BY_EXT[extname(relFile).toLowerCase()] || 'misc', sub: relDir };
}

const REMOTE_ROOT = '/apps/bdpan/model-backup';
function remoteFor(root, modelPath, override, packName) {
  const { role, sub } = classify(root, modelPath, override);
  const parts = REMOTE_ROOT.split('/').filter(Boolean);
  parts.push(role);
  if (sub) parts.push(...sub.split('/').filter(Boolean));
  parts.push(packName);
  return '/' + parts.join('/');
}

// 分卷上限：百度单文件上限 普通 4G / 会员 8G / 超级会员 16G（SVIP 实测账号），
// 4 GiB 分卷在所有档位都安全。
const PART_MAX = Number(process.env.MODEL_BACKUP_PART_MAX || 4 * 1024 ** 3);
// 小包才做本地完整性校验：大包 unzip -t 要再解密一轮，十几分钟。
const VERIFY_MAX = Number(process.env.MODEL_BACKUP_VERIFY_MAX || 1024 ** 3);
// 分卷上限必须够大：partMax ≤ 0 会让每轮写入 0 字节 → 死循环。
if (!(PART_MAX >= 1024 * 1024)) throw new Error(`MODEL_BACKUP_PART_MAX 太小：${PART_MAX}（至少 1MB）`);

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = parseArgs(argv.slice(1));
const dryRun = !!opt['dry-run'];
const asJson = !!opt.json;

const out = [];
const say = (...a) => { const s = a.map(String).join(' '); out.push(s); if (!asJson) process.stderr.write(s + '\n'); };
// 归档名必须 ASCII：网盘路径、跨平台 shell、各家解压工具都更稳。
// 原名与 sha256 记在包内 manifest.json 和台账里，可完整还原。
function asciiName(name) {
  const stem = name.replace(/\.[A-Za-z0-9]{1,8}$/, '');
  const ascii = stem.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  const h = createHash('sha1').update(stem).digest('hex').slice(0, 8);
  return (ascii || 'model') + '_' + h;
}

// ---- 文件名 → 模型 key ----
function modelKey(file) {
  const e = extname(file).toLowerCase();
  let stem = file.slice(0, file.length - e.length);
  for (const m of ATTACH_MARKERS) {
    if (stem.toLowerCase().endsWith(m)) { stem = stem.slice(0, stem.length - m.length); break; }
  }
  return stem;
}
const isModelFile = (f) => {
  const e = extname(f).toLowerCase();
  if (!MODEL_EXTS.has(e) || f.startsWith('.')) return false;
  if (/\.tmp\.part\d+$/i.test(f)) return false;   // 未下完的残片
  return true;
};
const isAttachFile = (f) => {
  const e = extname(f).toLowerCase();
  if (!ATTACH_EXTS.has(e)) return false;
  if (/\.tmp\.part\d+$/i.test(f)) return false;
  return true;
};

// 扫描模型库。有界：深度与条目数都有上限（无界递归会扫穿整个磁盘）。
// 命中上限时返回 truncated=true —— 宁可不完整，也不能让调用方以为扫全了。
const SCAN_MAX_DEPTH = 8;
const SCAN_MAX_ITEMS = 20000;
function collect(root, include, limit) {
  const groups = new Map();
  const skipDir = (d) => /(^|[\\/])(\.metadata-only|\.dedup_cache|\.git|node_modules|__pycache__)([\\/]|$)/i.test(d);
  let items_seen = 0, truncated = false;
  const walk = (dir, depth) => {
    if (depth > SCAN_MAX_DEPTH) { truncated = true; return; }
    let items;
    try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      // 条目数按「看过的每一项」计（含目录与无关文件），否则一个塞满非模型文件的树
      // 能绕过这个上限 —— 上限必须是真的上限。
      if (items_seen >= SCAN_MAX_ITEMS) { truncated = true; return; }
      items_seen++;
      const p = join(dir, it.name);
      if (it.isDirectory()) { if (!skipDir(p)) walk(p, depth + 1); continue; }
      if (!it.isFile()) continue;
      if (!isModelFile(it.name) && !isAttachFile(it.name)) continue;
      const key = join(dir, modelKey(it.name));
      if (!groups.has(key)) groups.set(key, { key, dir, model: null, attaches: [] });
      const g = groups.get(key);
      if (isModelFile(it.name)) { if (!g.model) g.model = p; }
      else g.attaches.push(p);
    }
  };
  walk(resolve(root), 1);

  // 投影头（mmproj-* 或 *.mmproj-f16）是多模态投影器，和同目录的主权重是一套
  // （LM Studio / llama.cpp 布局）。它自己会被当成一个「模型」（名字对不上），
  // 归给同目录体积最大的那个非投影头模型。
  const isProjector = (g) => g.model && /mmproj/i.test(basename(g.model));
  for (const g of [...groups.values()]) {
    if (!isProjector(g)) continue;
    const host = [...groups.values()]
      .filter((o) => o !== g && o.model && o.dir === g.dir && !isProjector(o))
      .sort((a, b) => statSync(b.model).size - statSync(a.model).size)[0];
    if (!host) continue;
    host.attaches.push(g.model, ...g.attaches);
    groups.delete(g.key);
  }

  let list = [...groups.values()].filter((g) => g.model);
  if (include) {
    const needle = String(include).toLowerCase();
    list = list.filter((g) => g.model.toLowerCase().includes(needle));
  }
  list.sort((a, b) => a.model.localeCompare(b.model));
  if (limit > 0) list = list.slice(0, limit);
  return { list, truncated };
}

function run(bin, args, cwd) {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { code: -1, stdout: '', stderr: `spawn ${bin} 失败: ${r.error.message}` };
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// ---- zip 加密打包 ----
// 关键约束：Info-ZIP 的 Windows（GnuWin32）构建是 ANSI 编译的，中文名会被存成
// `#U95ea#U4eae...` 转义，跨机器还原就废了。所以包内一律 ASCII 名，
// 原名与 sha256 记在包内 manifest.json（UTF-8），还原时按 manifest 还原。
// 暂存区用硬链接（同盘不占空间），跨盘自动退回复制。
//
// **包必须是字节确定的** —— 这是断点续传的前提：
// `transfer.mjs` 的续传条件是「本地文件的 sha256 与上次一致」。
// 只要包里有一处随时间变化（manifest 的 created_at、暂存文件的 mtime），
// 重跑重新打包后 sha256 就变了 → 续传作废 → 已传的片全部白传。
// 所以：created_at 取**模型文件的 mtime**（不是「现在」），暂存文件的 mtime 同步成源文件的 mtime
// （copyFileSync 不保留 mtime，会变成「现在」）。
function plan(group) {
  const src = [group.model, ...group.attaches];
  const extCount = new Map();
  return src.map((f, i) => {
    const orig = basename(f);
    const e = extname(orig).toLowerCase();
    const n = (extCount.get(e) || 0) + 1;
    extCount.set(e, n);
    const stored = i === 0 ? 'model' + e : (n === 1 ? 'model' + e : `model.${n}${e}`);
    const st = statSync(f);
    return { stored, original: orig, size: st.size, sha256: sha256File(f), mtime: st.mtime };
  });
}

function stage(group, stageDir, planList) {
  rmrf(stageDir);
  mkdirSync(stageDir, { recursive: true });
  const src = [group.model, ...group.attaches];
  const files = [];
  planList.forEach((p, i) => {
    const f = src[i];
    const dst = join(stageDir, p.stored);
    try { linkSync(f, dst); } catch { copyFileSync(f, dst); }
    // 硬链接保留 mtime，复制不保留 —— 统一按源文件的时间戳落盘，
    // 否则 zip 里的 DOS 时间戳每次都不同 → 包的 sha256 每次都不同。
    try { utimesSync(dst, p.mtime, p.mtime); } catch { /* 某些文件系统不支持 */ }
    files.push({ stored: p.stored, original: p.original, size: p.size, sha256: p.sha256 });
  });
  const manifest = {
    // 不是「现在」，是源模型的 mtime —— 见上面「包必须是字节确定的」
    created_at: new Date(planList[0].mtime).toISOString(),
    original_model_path: group.model,
    original_model_name: basename(group.model),
    original_dir: group.dir,
    files,
  };
  const mf = join(stageDir, 'manifest.json');
  writeFileSync(mf, JSON.stringify(manifest, null, 2), 'utf8');
  try { utimesSync(mf, planList[0].mtime, planList[0].mtime); } catch { /* 同上 */ }
  return manifest;
}

function rmrf(p) {
  try { rmSync(p, { recursive: true, force: true }); } catch {}
}

// 台账行解析：**BOM 会让第一行 JSON.parse 直接抛**（PowerShell 的 Set-Content -Encoding utf8
// 就带 BOM；合并多本台账时最容易中招）。第一行被静默丢掉的后果是：
// 同步表会选错那一条记录（拿「跳过的重打包」当「真传过」）→ 台账里的哈希对不上网盘内容。
// 所以：**剥 BOM** + **解析失败的行不能静默丢**
// （汇总表里会计数报出来；查重处跳过 = 当作「没这条」→ 最坏是重传一次，不会传错）。
function parseLedgerLine(line, onBad) {
  const s = line.replace(/^﻿/, '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch { if (onBad) onBad(); return null; }
}
const stripPartSuffix = (p) => String(p || '').replace(/\.\d{3}$/, '');

// 台账里查这条远端是否已经迁过（**整读**：它是幂等回查的唯一事实源，只读尾部窗口会在大台账
// （几百个模型、每条 1–2KB）下漏判早期条目——重跑整包重传，恰在最需要幂等的大库场景失效；
// 现实台账 MB 级，整读无内存风险）。
// 有了它，migrate 在串行重跑下幂等：中途挂了重跑不会重复传
// （上传窗口内台账无记录，回查不提供并行任务的互斥）。
//
// **分卷的键要对齐**：分卷包的台账记的是 `foo.zip.001`，而查的键是 `foo.zip` ——
// 不归一化的话分卷包永远匹配不上，幂等形同虚设（实测：已迁的 17GB 大模型被重传了一次）。
function ledgerHasRemote(work, remote) {
  const f = join(work, 'ledger.jsonl');
  if (!existsSync(f)) return null;
  try {
    const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean);
    const key = stripPartSuffix(remote);
    for (let i = lines.length - 1; i >= 0; i--) {
      const e = parseLedgerLine(lines[i]);
      if (!e) continue;
      const hit = stripPartSuffix(e.remote) === key
        || (Array.isArray(e.remotes) && e.remotes.some((r) => stripPartSuffix(r) === key));
      if (hit && e.upload_bytes) return e;
    }
  } catch { /* 台账坏了不该挡住迁移 */ }
  return null;
}

// ---- 分卷 ----
// 百度单文件上限：普通 4G / 会员 8G / 超级会员 16G。
// 超过上限的包切成 .001 .002 …，还原时先合并再解压。
function splitPack(packPath, partMax) {
  const size = statSync(packPath).size;
  if (size <= partMax) return null;
  const parts = [];
  const buf = Buffer.allocUnsafe(8 * 1024 * 1024);
  const src = openSync(packPath, 'r');
  let idx = 0, out = null, written = 0, pos = 0;
  const openNext = () => {
    idx += 1;
    const p = `${packPath}.${String(idx).padStart(3, '0')}`;
    parts.push(p);
    out = openSync(p, 'w');
    written = 0;
  };
  try {
    openNext();
    while (pos < size) {
      const n = readSync(src, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      let off = 0;
      while (off < n) {
        if (written >= partMax) { closeSync(out); openNext(); }
        const take = Math.min(partMax - written, n - off);
        writeSync(out, buf, off, take);
        written += take; off += take;
      }
    }
  } finally {
    closeSync(src);
    if (out !== null) closeSync(out);
  }
  return parts;
}

// 合并分卷还原成完整包
function joinParts(base) {
  const parts = [];
  for (let i = 1; i <= 999; i++) {
    const p = `${base}.${String(i).padStart(3, '0')}`;
    if (!existsSync(p)) break;
    parts.push(p);
  }
  if (!parts.length) return null;
  const out = openSync(base, 'w');
  const buf = Buffer.allocUnsafe(8 * 1024 * 1024);
  try {
    for (const p of parts) {
      const fd = openSync(p, 'r');
      const sz = statSync(p).size;
      let pos = 0;
      try {
        while (pos < sz) {
          const n = readSync(fd, buf, 0, buf.length, pos);
          if (n <= 0) break;
          writeSync(out, buf, 0, n);
          pos += n;
        }
      } finally { closeSync(fd); }
    }
  } finally { closeSync(out); }
  return parts;
}

// 读出已有包里的 manifest（unzip -p 解密到 stdout）
function readPackManifest(packPath, password) {
  const r = run(UNZIP_BIN, ['-P', password, '-p', packPath, 'manifest.json']);
  if (r.code !== 0 || !r.stdout) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// 已有包的 manifest 与当前源文件是否同一份内容
function sameContent(oldFiles, planList) {
  if (!Array.isArray(oldFiles) || oldFiles.length !== planList.length) return false;
  const key = (f) => `${f.original}|${f.size}|${f.sha256}`;
  const a = oldFiles.map(key).sort().join('\n');
  const b = planList.map(key).sort().join('\n');
  return a === b;
}

function pack(group, packPath, password) {
  mkdirSync(dirname(packPath), { recursive: true });
  const planList = plan(group);
  // **已有同名包且内容没变 → 直接复用，不重打包。**
  // 重打包会改字节（哪怕内容等价），sha256 变了就断了续传 ——
  // 已传的片要重传一遍。复用则字节不变 → transfer.mjs 的续传能用上。
  if (existsSync(packPath)) {
    const old = readPackManifest(packPath, password);
    if (old && sameContent(old.files, planList)) {
      return { ok: true, reused: true, code: 0, msg: '复用已有包（内容未变）', manifest: old, sha256: sha256File(packPath) };
    }
  }
  const stageDir = join(dirname(packPath), '.stage', asciiName(basename(group.model)));
  const manifest = stage(group, stageDir, planList);
  try {
    // **必须排序**：readdirSync 返回的是文件系统顺序，两次打包可能不同 ——
    // 归档里成员的顺序不同 → 字节不同 → sha256 不同 → 断点续传作废。
    const names = readdirSync(stageDir).sort();
    // -P 传密码(ZipCrypto)；-X 去掉多余属性；-r 递归
    const args = ['-P', password, '-X', '-q', '-r', packPath, ...names];
    const r = run(ZIP_BIN, args, stageDir);
    if (r.code !== 0) {
      // zip 遇到问题只给 warning 时退出码仍是 0，必须再跑一次不安静的拿真实报错
      const v = run(ZIP_BIN, ['-P', password, '-X', '-r', packPath, ...names], stageDir);
      return { ok: false, code: v.code, msg: (v.stderr || v.stdout || '').trim(), manifest };
    }
    return { ok: true, reused: false, code: r.code, msg: (r.stderr || '').trim(), manifest, sha256: sha256File(packPath) };
  } finally {
    rmrf(stageDir);
  }
}

// Git Bash 会把命令行里的 /apps/xxx 转成 <Git 安装目录>/apps/xxx（MSYS 路径转换）。
// 这里还原成网盘绝对路径，让脚本从 Git Bash 调用也安全。
function normalizeRemote(p) {
  let s = String(p).split('\\').join('/');
  const m = s.match(/^[A-Za-z]:\/.*?\/apps\/(bdpan\/.*)$/);
  if (m) s = '/apps/' + m[1];
  return s;
}


// ---- 子命令 ----
function cmdPick() {
  const root = modelsRoot(opt);
  const { list, truncated } = collect(root, opt.include, num(opt.limit, 0));
  const rows = list.map((g) => ({
    model: g.model, bytes: statSync(g.model).size,
    attaches: g.attaches.map((f) => basename(f)),
    role: classify(root, g.model, opt.role || null).role,
    remote: remoteFor(root, g.model, opt.role || null, asciiName(basename(g.model)) + '.zip'),
  }));
  for (const r of rows) {
    say(`${human(r.bytes).padStart(9)}  [${r.role}]  ${r.model}`);
    for (const a of r.attaches) say(`${' '.repeat(9)}  + ${a}`);
    say(`${' '.repeat(9)}  → ${r.remote}`);
  }
  say(`\n命中 ${rows.length} 组模型，共 ${human(rows.reduce((a, b) => a + b.bytes, 0))}${truncated ? '（扫描触顶，结果不完整）' : ''}`);
  return { count: rows.length, truncated, rows };
}

function cmdPack() {
  const root = modelsRoot(opt);
  const work = resolve(opt['work-dir'] || defaultWorkDir(root));
  const password = opt.password || DEFAULT_PASSWORD;
  const { list, truncated } = collect(root, opt.include, num(opt.limit, 0));
  if (truncated) say('[warn] 扫描触顶，结果不完整');
  const results = [];
  for (const g of list) {
    const name = asciiName(basename(g.model)) + '.zip';
    const packPath = join(work, name);
    if (dryRun) {
      say(`[dry-run] ${g.model} (+${g.attaches.length} 附件) -> ${packPath}`);
      results.push({ model: g.model, pack: packPath, dryRun: true });
      continue;
    }
    const t0 = Date.now();
    const p = pack(g, packPath, password);
    if (!p.ok) { say(`[FAIL] ${g.model}: ${p.msg}`); results.push({ model: g.model, ok: false, msg: p.msg }); continue; }
    const size = statSync(packPath).size;
    const secs = +((Date.now() - t0) / 1000).toFixed(1);
    say(`[OK] ${basename(g.model)} -> ${name}  ${human(size)}  ${secs}s  附件 ${g.attaches.length} 个`);
    const entry = {
      ts: new Date().toISOString(), model: g.model, pack: packPath, bytes: size,
      remote: null, sha256: sha256File(packPath), files: p.manifest.files, seconds: secs,
    };
    appendFileSync(join(work, 'ledger.jsonl'), JSON.stringify(entry) + '\n');
    results.push(entry);
  }
  return { count: results.length, results };
}

function cmdVerify() {
  const packPath = resolve(opt.pack);
  const password = opt.password || DEFAULT_PASSWORD;
  if (!existsSync(packPath)) {
    const joined = joinParts(packPath);
    if (joined) say(`合并分卷 ${joined.length} 个 -> ${basename(packPath)}`);
  }
  const r = run(UNZIP_BIN, ['-P', password, '-t', packPath]);
  say(`unzip -P****** -t ${basename(packPath)} -> exit=${r.code}`);
  if (r.stdout.trim()) say(r.stdout.trim().split('\n').slice(-4).join('\n'));
  if (r.code !== 0) throw new Error('校验失败：密码错或包已损坏');
  return { pack: packPath, ok: true, exit: r.code };
}

function cmdRestore() {
  const packPath = resolve(opt.pack);
  const password = opt.password || DEFAULT_PASSWORD;
  const to = resolve(opt.to || opt['work-dir'] || DEFAULT_WORK);
  // 分卷包：完整包不在就地合并 .001 .002 …
  if (!existsSync(packPath)) {
    const joined = joinParts(packPath);
    if (joined) say(`合并分卷 ${joined.length} 个 -> ${basename(packPath)}`);
  }
  if (dryRun) { say(`[dry-run] unzip -P****** ${basename(packPath)} -> ${to}`); return { dryRun: true, pack: packPath, to }; }
  mkdirSync(to, { recursive: true });
  const r = run(UNZIP_BIN, ['-P', password, '-o', packPath, '-d', to]);
  say(`unzip -> exit=${r.code}`);
  if (r.code !== 0) throw new Error('解压失败，密码可能不对');
  const mf = join(to, 'manifest.json');
  let manifest = null;
  if (existsSync(mf)) manifest = JSON.parse(readFileSync(mf, 'utf8'));
  if (!manifest) { say('包内无 manifest.json（不是本工具产出的包）'); return { pack: packPath, to, ok: false, why: 'no-manifest' }; }
  // 按 manifest 把 ASCII 暂存名还原成原始名，并逐个校验 sha256
  const bad = [];
  for (const f of manifest.files) {
    const src = join(to, f.stored);
    if (!existsSync(src)) { bad.push({ name: f.original, why: '缺失' }); continue; }
    if (sha256File(src) !== f.sha256) { bad.push({ name: f.original, why: 'sha256 不符' }); continue; }
    renameSync(src, join(to, f.original));
  }
  // 模型本体放回原目录（可选）
  let placed = null;
  if (opt['to-original'] && manifest.original_dir) {
    try {
      mkdirSync(manifest.original_dir, { recursive: true });
      const dst = join(manifest.original_dir, manifest.original_model_name);
      renameSync(join(to, manifest.original_model_name), dst);
      placed = dst;
      say(`模型本体已还原到原目录: ${dst}`);
    } catch (e) { say(`模型本体还原失败（文件可能已存在）: ${e.message}`); }
  }
  say(`sha256 校验: ${manifest.files.length - bad.length}/${manifest.files.length} 通过`);
  for (const b of bad) say(`  [BAD] ${b.name} ${b.why}`);
  return { pack: packPath, to, manifest, bad, placed, ok: bad.length === 0 };
}

// 上传一个本地文件到网盘（走原生分片：进度 + 续传 + sha256 校验）。
// 走原生协议而不是 bdpan：bdpan 是黑盒 —— 不吐进度、远端上传期间不可见、
// 没有断点续传。原生协议按片推进，每片完成就是一个进度刻度，服务端还能告诉我们
// 「还缺哪几片」，续传是服务端驱动的。详见 references/transfer-protocol.md。
function uploadPack(packPath, remote) {
  const transfer = join(dirname(fileURLToPath(import.meta.url)), 'transfer.mjs');
  const r = spawnSync(process.execPath, [transfer, 'upload',
    `--file=${packPath}`, `--remote=${remote}`,
    // 切片大小不写死：transfer 会按会员等级自动选（SVIP=32MB，比 4MB 档快 70%）；
    // 用户显式给 --slice 时才透传。
    ...(opt.slice ? [`--slice=${opt.slice}`] : [])],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.stderr) process.stderr.write(r.stderr);
  let payload = null;
  try { payload = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}'); } catch { payload = null; }
  if (!payload || payload.ok !== true) {
    throw new Error('上传失败: ' + ((payload && payload.error) || ('exit=' + r.status)));
  }
  return payload.data || {};
}

function cmdUpload() {
  const packPath = resolve(opt.pack);
  if (!existsSync(packPath)) throw new Error('包不存在: ' + packPath);
  const remote = normalizeRemote(opt.remote || ('/apps/bdpan/model-backup/' + basename(packPath)));
  if (!remote.startsWith('/apps/bdpan/')) throw new Error('bdpan 只允许操作 /apps/bdpan/ 目录，当前: ' + remote);
  if (dryRun) { say(`[dry-run] transfer.mjs upload --file="${packPath}" --remote="${remote}"`); return { dryRun: true, pack: packPath, remote }; }

  const res = uploadPack(packPath, remote);

  // 回写台账
  const ledger = join(dirname(packPath), 'ledger.jsonl');
  if (existsSync(ledger)) {
    const lines = readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const hit = lines.find((e) => e.pack === packPath);
    if (hit) {
      hit.remote = res.remote || remote;
      hit.uploaded_at = new Date().toISOString();
      hit.upload_seconds = res.seconds;
      hit.upload_speed_bps = res.speed_bps;
      writeFileSync(ledger, lines.map((e) => JSON.stringify(e)).join('\n') + '\n');
    }
  }
  return { pack: packPath, remote: res.remote || remote, sha256: res.sha256, bytes: res.bytes, seconds: res.seconds, speed_bps: res.speed_bps, resumed: res.resumed };
}

// ---- 迁移：选模型 → 分类 → 加密打包 → 上传 → 写台账 ----
// 与 pack/upload 分开，是因为 migrate 多了三件事：
//   ① 按角色分类（llm/diffusion/vae/lora/...）并保留原目录结构落到网盘
//   ② 超过百度单文件上限（普通 4G / 会员 8G / 超级会员 16G）自动分卷
//   ③ 一个模型一条龙：打包 → 上传 → 记账 → 删本地暂存包（原件不动）
function cmdMigrate() {
  const root = modelsRoot(opt);
  const work = resolve(opt['work-dir'] || defaultWorkDir(root));
  const password = opt.password || DEFAULT_PASSWORD;
  const roleOverride = opt.role || null;
  const { list, truncated } = collect(root, opt.include, num(opt.limit, 0));
  if (truncated) say('[warn] 扫描触顶，结果不完整');
  say(`模型库 ${root}`);
  say(`暂存 ${work} · 角色 ${roleOverride || '自动'} · 分卷上限 ${human(PART_MAX)} · 单文件上限按 4G 档设计`);
  if (dryRun) {
    for (const g of list) {
      const name = asciiName(basename(g.model)) + '.zip';
      say(`[dry-run] [${classify(root, g.model, roleOverride).role}] ${g.model} → ${remoteFor(root, g.model, roleOverride, name)}`);
    }
    say(`[dry-run] 共 ${list.length} 个模型`);
    return { dryRun: true, count: list.length };
  }

  const results = [];
  for (const g of list) {
    const name = asciiName(basename(g.model)) + '.zip';
    const packPath = join(work, name);
    const remote = remoteFor(root, g.model, roleOverride, name);
    const done = ledgerHasRemote(work, remote);
    if (done) {
      say(`[SKIP] 台账里已迁过（${done.ts}）→ ${remote}`);
      results.push(Object.assign({}, done, { skipped: true }));
      continue;
    }
    const t0 = Date.now();
    const p = pack(g, packPath, password);
    if (!p.ok) {
      say(`[FAIL] ${g.model}: ${p.msg}`);
      try { unlinkSync(packPath); } catch {}   // zip 失败会留下半个包，别占着盘
      results.push({ model: g.model, ok: false, msg: p.msg });
      continue;
    }
    const packBytes = statSync(packPath).size;
    const packSha = p.sha256 || sha256File(packPath);
    if (p.reused) say(`  复用已有包（内容未变，sha256 不变 → 断点续传可用）· ${human(packBytes)}`);

    // 小包做一次本地完整性校验；大包跳过（还原时按 manifest 逐文件 sha256 兜底）。
    let verified = 'skipped';
    if (packBytes <= VERIFY_MAX) {
      const vr = run(UNZIP_BIN, ['-P', password, '-t', packPath]);
      verified = vr.code === 0;
      if (!verified) { say(`[FAIL] ${name} 包校验不通过（exit=${vr.code}）`); results.push({ model: g.model, ok: false, msg: 'pack verify failed' }); continue; }
    }

    const parts = splitPack(packPath, PART_MAX);
    const files = parts || [packPath];
    const remotes = [];
    let uploadBytes = 0, uploadSecs = 0, upSha = null, anySkipped = false;
    try {
      for (let i = 0; i < files.length; i++) {
        const rp = parts ? `${remote}.${String(i + 1).padStart(3, '0')}` : remote;
        const up = uploadPack(files[i], rp);
        remotes.push(rp);
        uploadBytes += up.bytes || 0;
        uploadSecs += up.seconds || 0;
        upSha = upSha || up.sha256;
        // 远端已有同名同尺寸文件 → 传输层跳过了这次上传：**远端的字节是上次传的那份**，
        // 与这次重新打包出来的字节（manifest 带 created_at，sha256 不同）不是同一份。
        // 所以必须标记出来，同步表据此选「真传过」的那条记录。
        if (up.skipped) anySkipped = true;
        say(`  ↑ ${basename(files[i])} → ${rp} · ${human(up.bytes)} · ${up.seconds}s · ${(up.speed_bps / 1024 / 1024).toFixed(1)}MB/s${up.skipped ? '（远端已存在同尺寸文件，本次未传）' : ''}`);
      }
    } catch (e) {
      say(`[FAIL] 上传中断：${e.message}`);
      results.push({ model: g.model, ok: false, msg: e.message, pack: packPath, remote });
      continue;   // 暂存包留着，下次重跑会覆盖
    }

    const entry = {
      ts: new Date().toISOString(), op: 'migrate', model: g.model,
      role: classify(root, g.model, roleOverride).role,
      remote, remotes, pack: packPath,     // remote 记**基名**（分卷的 .001/.002 在 remotes 里）
      bytes: packBytes, upload_bytes: uploadBytes,
      sha256: packSha, parts: parts || null,
      upload_skipped: anySkipped || undefined,
      files: p.manifest.files, seconds: +((Date.now() - t0) / 1000).toFixed(1),
      upload_seconds: +uploadSecs.toFixed(1),
      upload_speed_bps: uploadSecs ? Math.round(uploadBytes / uploadSecs) : null,
      verified,
    };
    appendFileSync(join(work, 'ledger.jsonl'), JSON.stringify(entry) + '\n');
    say(`[OK] ${g.model} → ${remotes.join(' + ')}  ${human(packBytes)}  ${entry.seconds}s`);

    // 暂存包删掉（原件不动 —— 删原件是用户的决定，不是本命令的）。
    // 分卷时**原包也要删**：分卷已经是全部内容，留着原包等于白占一份盘。
    if (!opt['keep-packs']) {
      for (const f of files) { try { unlinkSync(f); } catch {} }
      if (parts) { try { unlinkSync(packPath); } catch {} }
    }
    results.push(entry);
  }
  const ok = results.filter((r) => r.ok !== false).length;
  const uploaded = results.reduce((a, b) => a + (b.upload_bytes || 0), 0);
  say(`\n完成 ${ok}/${results.length} 个模型，累计上传 ${human(uploaded)}`);
  return { count: results.length, ok, uploaded_bytes: uploaded, results };
}

function cmdLedger() {
  const dir = resolve(opt.dir || DEFAULT_WORK);
  const f = join(dir, 'ledger.jsonl');
  if (!existsSync(f)) { say('台账不存在: ' + f); return { ledger: f, entries: [] }; }
  const entries = readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  for (const e of entries) say(`${e.ts}  ${human(e.bytes || 0).padStart(9)}  ${e.remote || '(未上传)'}  <- ${e.model}`);
  return { ledger: f, count: entries.length, entries };
}

// ---- 同步表：本地原件留着，靠这张表找回网盘上的那份 ----
// 台账是唯一事实源，这张表是它的**投影**（不要手改表，要改就改台账重生成）。
function renderSyncTable(rows) {
  const out = [];
  out.push('# 模型同步表');
  out.push('');
  out.push('> 由 `model-backup.mjs sync-table` 从台账生成 —— 台账是唯一事实源，别手改这张表。');
  out.push('> 网盘路径可直接配 `transfer.mjs download --remote=<路径>` 取回；解包还原用 `model-backup.mjs restore`。');
  out.push('');
  out.push('| 角色 | 本地路径 | 网盘路径 | 大小 | sha256 | 上传时间 |');
  out.push('|---|---|---|---|---|---|');
  for (const r of rows) {
    const rp = r.parts > 1 ? `${r.remote}（${r.parts} 卷）` : r.remote;
    out.push(`| ${r.role || '-'} | ${r.local} | ${rp} | ${human(r.bytes || 0)} | ${(r.sha256 || '').slice(0, 12)} | ${(r.ts || '').slice(0, 19).replace('T', ' ')} |`);
  }
  out.push('');
  out.push(`共 ${rows.length} 个模型，累计 ${human(rows.reduce((a, b) => a + (b.bytes || 0), 0))}。`);
  return out.join('\n') + '\n';
}

function cmdSyncTable() {
  const dir = resolve(opt.dir || DEFAULT_WORK);
  const f = join(dir, 'ledger.jsonl');
  if (!existsSync(f)) { say('台账不存在: ' + f); return { table: f, rows: [], md: '' }; }
  // 台账只增不减：同一个模型可能有多条（重跑/重打包）。
  // 选哪条要看**远端现在到底是什么字节**：
  //   真传过的（upload_speed_bps > 0）才是远端那份；
  //   速度为 0 = 传输层发现远端已有同尺寸文件、**根本没传** → 远端还是上次那份字节。
  // 所以选「真传过」的记录；多次真传取最后一条（远端字节 = 最近一次真实上传）。
  // 选代表统一走 ledger.mjs 的 pickRepresentative —— 与 verify-remote / prune-local 同一把尺子（#79）。
  const base = (p) => String(p || '').replace(/\.\d{3}$/, '');
  const groups = new Map();
  let bad = 0;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const e = parseLedgerLine(line, () => bad++);
    if (!e || !e.remote) continue;
    const key = base(e.remote);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const best = new Map();
  for (const [key, list] of groups) best.set(key, pickRepresentative(list));
  // 解析失败的行 = 台账里那一条记录没被看见 → 必须报出来，不能静默
  if (bad) say(`[warn] 台账有 ${bad} 行解析失败（已跳过）—— 这几条记录没进表，检查一下台账文件`);
  const rows = [...best.values()].map((e) => ({
    local: e.model || '', role: e.role || '', remote: base(e.remote),
    parts: (e.remotes || []).length || 1,
    bytes: e.bytes || 0, sha256: e.sha256 || '', ts: e.ts || '',
  })).sort((a, b) => (a.role || '').localeCompare(b.role || '') || a.local.localeCompare(b.local));
  const md = renderSyncTable(rows);
  if (opt.out) {
    const p = resolve(opt.out);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, md, 'utf8');
    say(`同步表已写入 ${p}（${rows.length} 行）`);
  } else {
    process.stderr.write(md);
  }
  return { table: f, count: rows.length, rows, md };
}

const COMMANDS = { pick: cmdPick, pack: cmdPack, migrate: cmdMigrate, upload: cmdUpload, verify: cmdVerify, restore: cmdRestore, ledger: cmdLedger, 'sync-table': cmdSyncTable };

// 导出纯函数供自检复用；只有被直接当命令跑时才进 CLI 分支。
export { classify, remoteFor, splitPack, joinParts, collect, asciiName, modelKey, roleOfName, ledgerHasRemote, renderSyncTable, pack, plan };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (!cmd || !COMMANDS[cmd]) {
      process.stderr.write('用法: model-backup.mjs <pick|pack|migrate|upload|verify|restore|ledger> [选项]\n');
      process.exit(1);
    }
    const data = COMMANDS[cmd]();
    process.stdout.write(JSON.stringify({ ok: true, command: cmd, data }) + '\n');
    process.exit(0);
  } catch (e) {
    // 非 asJson 时 say() 已实时写过，别重放（否则每行两遍）；asJson 时 say 不写 stderr，这里补上。
    if (out.length && asJson) process.stderr.write(out.join('\n') + '\n');
    process.stdout.write(JSON.stringify({ ok: false, error: e.message }) + '\n');
    process.exit(1);
  }
}
