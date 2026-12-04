// 音频一致性归一化 —— 修「音色每句话都在变」。
//
// 为什么需要它：逐句独立合成时，**说话人身份是稳的**（音色 profile 自带 seed，同文本
// 逐字节可复现，实测三次 sha256 完全相同），但**每次调用的表达是重新抽的**——
// 实测同一段脚本三句：基频 167.8 / 183.2 / 190.5 Hz（极差 22.6 Hz）、
// 响度 -16.65 / -14.02 / -13.51 LUFS（极差 3.14 LU）。
// 基频一路往上飘 + 音量一路渐强，耳朵就判成「每句话换一个人」。
//
// 做法：合成后统一基频与响度。说话人身份不动、时长不动。
//
// 四条硬约束（都是实测踩出来的）：
//   ① rubberband 的 pitch 只移基频、**不改时长**；volume/alimiter 同样不改时长
//      ⇒ 归一化后字幕时间轴与音轨仍逐毫秒对齐（实测前后 duration 完全相同）。
//   ② formant=preserved：只移基频、不动共振峰 ⇒ 听感是「同一个人」，不是「变调的另一个人」。
//   ③ 零依赖：WAV 解析与基频估计都在本文件里做，只借 ffmpeg 做滤波。
//   ④ 单句失败不能吃掉整批配音 —— 归一化是后处理，某句起不来就保留原句、继续跑完。
//
// 基频估计用的是**偏置自相关**（按零延迟能量归一，峰值取 70~400 Hz 窗内最大），
// 思路与 voicestudio 技能的 `scripts/check-voice-stability.py` 一致；本实现另加两道加固：
//   · **次谐波判定**：基频弱于二次谐波时，主峰会落在半周期处 → 基频被估成 2 倍。
//     用「峰后到两倍周期之间是否有深谷」判定，找到深谷说明命中的是谐波，取谷后的真基频。
//   · **批次合理性**：单句基频与批次中位数差超过 50% 判为估计器出错 → 该句不做移调
//     （宁可不动，也不要按一个坏数字把整句压低）。
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, unlinkSync } from 'node:fs';

const F0_MIN_HZ = 70;
const F0_MAX_HZ = 400;
// 16bit 满幅 32767；低于此判为静音/气声段，不参与基频统计
const RMS_GATE = 800;
// 移调限幅：单句基频与批次中位数的最大允许偏差（±15% ≈ ±2.4 半音）
const DEFAULT_MAX_PITCH_RATIO = 0.15;
// 与批次中位数差过这个比例 → 判为估计器出错，不按它移调
const F0_SANITY_RATIO = 0.5;

/**
 * 解析 RIFF/WAVE（16bit PCM）→ 单声道 Int16Array + 采样率。
 * 只支持 16bit PCM：VoiceStudio 的 /v1/audio/speech 返回的就是 pcm_s16le 24kHz。
 * audioFormat：1 = WAVE_FORMAT_PCM；65534 (0xFFFE) = WAVE_FORMAT_EXTENSIBLE
 * —— 两种都要认：后端返回的是 plain PCM，而 ffmpeg 用 `anullsrc` 造的静音片段是 EXTENSIBLE。
 */
export function readWav(file) {
  const buf = readFileSync(file);
  if (buf.length < 12
    || buf.toString('latin1', 0, 4) !== 'RIFF'
    || buf.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error(`不是 RIFF/WAVE 文件：${file}`);
  }
  let fmt = null;
  let data = null;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      data = { start: body, size: Math.max(0, Math.min(size, buf.length - body)) };
    }
    // RIFF chunk 按偶数字节对齐
    pos = body + size + (size % 2);
  }
  if (!fmt) throw new Error(`WAV 缺 fmt 块：${file}`);
  if (!data) throw new Error(`WAV 缺 data 块：${file}`);
  if (![1, 0xfffe].includes(fmt.audioFormat) || fmt.bitsPerSample !== 16) {
    throw new Error(`只支持 16bit PCM，收到 format=${fmt.audioFormat} bits=${fmt.bitsPerSample}：${file}`);
  }
  const total = Math.floor(data.size / 2);
  const raw = new Int16Array(total);
  for (let i = 0; i < total; i++) raw[i] = buf.readInt16LE(data.start + i * 2);
  // 多声道只取声道 0（配音轨是单声道；取首声道够用且不引入相位抵消）
  const channels = Math.max(1, fmt.channels);
  const pcm = channels === 1 ? raw : Int16Array.from({ length: Math.floor(total / channels) }, (_, i) => raw[i * channels]);
  return { pcm, sampleRate: fmt.sampleRate, channels };
}

/** 把 int16 采样写成 16bit 单声道 WAV。 */
export function encodeWav(pcm, sampleRate) {
  const data = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) data.writeInt16LE(pcm[i], i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'latin1');
  h.write('fmt ', 12, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/**
 * 低电平间隙检测：按包络找静音段。
 * 用包络而不是 silencedetect —— 后者要求每个采样点都低于阈值，句内偶尔的杂音就会把它打断
 * （实测 silencedetect 在同一段音频上检出一个间隙，包络法检出九个）。
 */
export function detectGaps(pcm, sampleRate, opts = {}) {
  const win = opts.win || 0.02;
  const ratio = opts.ratio ?? 0.06;
  const minLen = opts.minLen ?? 0.08;
  const n = Math.max(1, Math.round(sampleRate * win));
  const count = Math.max(0, Math.floor(pcm.length / n));
  if (!count) return [];
  const rms = new Float64Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    let s = 0;
    for (let k = 0; k < n; k++) {
      const v = pcm[i * n + k];
      s += v * v;
    }
    const v = Math.sqrt(s / n);
    rms[i] = v;
    if (v > peak) peak = v;
  }
  if (!peak) return [];
  const thr = peak * ratio;
  const gaps = [];
  let start = -1;
  for (let i = 0; i < count; i++) {
    if (rms[i] < thr) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      gaps.push({ start: start * win, end: i * win });
      start = -1;
    }
  }
  if (start >= 0) gaps.push({ start: start * win, end: count * win });
  return gaps.filter((g) => g.end - g.start >= minLen);
}

/**
 * 裁掉一段音频首尾的静音（留一点余量，别削到字头字尾）。
 *
 * 为什么单独做这一步：ASR 给的词时间戳只用来定位**粗**边界（实测偏早 0.5s 的也有），
 * 精确边界必须由音频自己给 —— 切完之后按包络把首尾静音裁掉，
 * 句与句之间再由脚本的 pause_after 精确填上静音。
 * 这样时间轴与音轨长度逐毫秒对齐，且不依赖 ASR 的时间精度。
 */
export function trimEdges(pcm, sampleRate, opts = {}) {
  const margin = opts.margin ?? 0.02;
  const relThr = opts.threshold ?? 0.02;
  const absFloor = opts.absFloor ?? 150;
  const win = opts.win || 0.02;
  const n = Math.max(1, Math.round(sampleRate * win));
  const count = Math.max(0, Math.floor(pcm.length / n));
  const whole = { pcm, start: 0, end: pcm.length / sampleRate, trimmed: false };
  if (count < 2) return whole;
  const rms = new Float64Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    let s = 0;
    for (let k = 0; k < n; k++) {
      const v = pcm[i * n + k];
      s += v * v;
    }
    const v = Math.sqrt(s / n);
    rms[i] = v;
    if (v > peak) peak = v;
  }
  const thr = Math.max(peak * relThr, absFloor);
  let first = -1;
  let last = -1;
  for (let i = 0; i < count; i++) if (rms[i] > thr) { first = i; break; }
  for (let i = count - 1; i >= 0; i--) if (rms[i] > thr) { last = i; break; }
  if (first < 0 || last < first) return whole;
  const pad = Math.round(margin * sampleRate);
  const a = Math.max(0, first * n - pad);
  const b = Math.min(pcm.length, (last + 1) * n + pad);
  if (a === 0 && b === pcm.length) return whole;
  return { pcm: pcm.slice(a, b), start: a / sampleRate, end: b / sampleRate, trimmed: true };
}

/**
 * 中位基频（Hz）。取各 40ms 帧的自相关峰的中位数 —— 中位数比均值抗气声段与爆音。
 * 返回 0 表示没测到（静音、太短、或不是有效语音）。
 */
export function medianF0(pcm, sampleRate) {
  const frame = Math.round(sampleRate * 0.04);
  const hop = Math.round(sampleRate * 0.02);
  const minLag = Math.max(2, Math.floor(sampleRate / F0_MAX_HZ));
  const maxLag = Math.min(frame - 2, Math.ceil(sampleRate / F0_MIN_HZ));
  if (!pcm.length || pcm.length < frame) return 0;
  const f0s = [];
  const r = new Float64Array(maxLag + 1);
  for (let i = 0; i + frame <= pcm.length; i += hop) {
    let energy = 0;
    let mean = 0;
    for (let k = 0; k < frame; k++) {
      const v = pcm[i + k];
      energy += v * v;
      mean += v;
    }
    if (Math.sqrt(energy / frame) < RMS_GATE) continue; // 静音/气声段
    mean /= frame;
    let e0 = 0;
    for (let k = 0; k < frame; k++) {
      const v = pcm[i + k] - mean;
      e0 += v * v;
    }
    if (e0 <= 0) continue;

    // 偏置自相关：r(lag) = Σ x[k]·x[k+lag] / Σ x[k]²
    const seg = new Float64Array(frame);
    for (let k = 0; k < frame; k++) seg[k] = pcm[i + k] - mean;
    let best = -1;
    let bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let num = 0;
      for (let k = 0; k + lag < frame; k++) num += seg[k] * seg[k + lag];
      r[lag] = num / e0;
      if (r[lag] > best) {
        best = r[lag];
        bestLag = lag;
      }
    }
    if (best > 0.3 && bestLag > 0) {
      const lag = resolveOctave(seg, bestLag, best, maxLag, frame);
      f0s.push(sampleRate / lag);
    }
  }
  if (!f0s.length) return 0;
  f0s.sort((a, b) => a - b);
  const mid = f0s.length >> 1;
  return f0s.length % 2 ? f0s[mid] : (f0s[mid - 1] + f0s[mid]) / 2;
}

/**
 * 次谐波判定：基频弱于二次谐波时，自相关主峰会落在半周期 → 基频被估成 2 倍。
 *
 * 判据**不能只看自相关**：「主峰到两倍周期之间有没有谷」是无效的 —— 周期信号在 T 与 2T
 * 之间本来就过零（实测 150 Hz 正弦会因此被判成 75 Hz，基频腰斩）。
 *
 * 改用**波形差**：比较 x[k] 与 x[k+L]、x[k+2L] 的平均绝对差。
 *   · 主峰是二次谐波（L = T/2）时：二次谐波分量在 L 处同相、基频分量反相 → 平均差中等；
 *     到 2L 处两者都同相 → 平均差明显更小 ⇒ 真周期是 2L。
 *   · 主峰本来就是基频时：L 处波形本就吻合（平均差已经很小），2L 处不会更小 ⇒ 维持原判。
 */
function resolveOctave(seg, bestLag, best, maxLag, frame) {
  const dbl = 2 * bestLag;
  if (dbl + 2 >= frame || dbl > maxLag) return bestLag;
  const meanAbsDiff = (lag) => {
    let sum = 0;
    const n = frame - lag;
    for (let k = 0; k < n; k++) sum += Math.abs(seg[k] - seg[k + lag]);
    return sum / n;
  };
  const d1 = meanAbsDiff(bestLag);
  if (!(d1 > 1e-6)) return bestLag; // 波形在主峰处就完全吻合 → 主峰是基频
  const d2 = meanAbsDiff(dbl);
  return d2 < 0.6 * d1 ? dbl : bestLag;
}

/** 文件级基频；读不了就返回 0（不抛 —— 单句失败不该拖垮整批）。 */
export function measureF0(file) {
  try {
    const { pcm, sampleRate } = readWav(file);
    return medianF0(pcm, sampleRate);
  } catch {
    return 0;
  }
}

/** ffmpeg 是否带某个滤镜（rubberband / loudnorm 缺失时要有降级路径）。 */
export function ffmpegHasFilter(ffmpeg, name) {
  try {
    const out = execFileSync(ffmpeg, ['-hide_banner', '-filters'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
    });
    return new RegExp(`^\\s*[.A-Z]+\\s+${name}\\s`, 'm').test(out);
  } catch {
    return false;
  }
}

/** ffmpeg loudnorm 的测量档（EBU R128 五项）。静默返回 null。 */
export function measureLoudness(ffmpeg, file) {
  // 用 spawnSync 而不是 execFileSync：loudnorm 的 JSON 走 stderr，
  // 而 execFileSync 只有在**进程非零退出**时才把 stderr 挂到 error 上 ——
  // 用它的话正常情况下 stderr 直接丢掉，测量永远返回 null（响度归一化等于没做）。
  const res = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file,
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-',
  ], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const stderr = String((res && res.stderr) || '');
  const blocks = stderr.match(/\{[^{}]*\}/g) || [];
  const hit = blocks.find((b) => b.includes('"input_i"'));
  if (!hit) return null;
  let obj;
  try {
    obj = JSON.parse(hit);
  } catch {
    return null;
  }
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const inputI = num(obj.input_i);
  if (inputI === null) return null; // 纯静音（-inf）
  return {
    input_i: inputI,
    input_tp: num(obj.input_tp),
    input_lra: num(obj.input_lra),
    input_thresh: num(obj.input_thresh),
    target_offset: num(obj.target_offset),
  };
}

function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n) && n > 0).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function rmIfExists(path) {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch { /* 清不掉不致命，但不能让它变成粘性故障 */ }
}

/**
 * 归一化一段音频：基频对齐到 targetF0 + 响度对齐到 targetLufs。
 * 顺序是「先移基频、后压响度」：loudnorm 放在最后，最终响度才精确落在目标上。
 *
 * opts:
 *   targetF0      共同目标基频（0 = 不移调）
 *   targetLufs    目标积分响度（默认 -16）
 *   maxPitchRatio 移调限幅（默认 ±15%）
 *   rubberband    有没有 rubberband 滤镜（false = 只做响度）
 *   loudnorm      有没有 loudnorm 滤镜（false = 只做基频）
 *   peakCeilingDb 限幅天花板（默认 -1 dBFS）
 *   lufsBefore    报告用的「归一化前响度」——必须是**原文件**上的测量值
 *                  （移调本身会改变 K 计权响度，拿移调后的值冒充「归一化前」会口径不符）
 *
 * 返回 { f0_before, pitch_ratio, pitch_applied, pitch_clamped, lufs_before, lufs_after, applied }。
 */
export function normalizeSegment(ffmpeg, src, dst, opts) {
  const targetF0 = Number(opts.targetF0) > 0 ? Number(opts.targetF0) : 0;
  const targetLufs = Number.isFinite(Number(opts.targetLufs)) ? Number(opts.targetLufs) : -16;
  const maxRatio = Number(opts.maxPitchRatio) > 0 ? Number(opts.maxPitchRatio) : DEFAULT_MAX_PITCH_RATIO;
  const canPitch = opts.rubberband !== false;
  const canLoud = opts.loudnorm !== false;

  const f0Before = measureF0(src);
  const applied = [];
  let pitchRatio = 1;
  let pitchApplied = false;
  let pitchClamped = false;
  let lufsAfter = null;
  // 中间文件与目标不同名 —— ffmpeg 不允许输入输出同路径，且要支持原地覆盖
  const tmpPitch = `${dst}.pitch.tmp.wav`;
  const tmpLoud = `${dst}.loud.tmp.wav`;
  let stage = src;

  // 开工先清同名残留：上一次崩在半路留下的 tmp 会让这次直接失败（粘性故障）
  rmIfExists(tmpPitch);
  rmIfExists(tmpLoud);

  try {
    // ── ① 基频对齐 ──
    if (canPitch && f0Before > 0 && targetF0 > 0) {
      const want = targetF0 / f0Before;
      pitchRatio = clamp(want, 1 - maxRatio, 1 + maxRatio);
      pitchClamped = Math.abs(pitchRatio - want) > 1e-6;
      if (Math.abs(pitchRatio - 1) >= 0.005) {
        execFileSync(ffmpeg, [
          '-y', '-i', src, '-af',
          `rubberband=pitch=${pitchRatio.toFixed(6)}:formant=preserved:transients=crisp:pitchq=quality`,
          '-c:a', 'pcm_s16le', tmpPitch,
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
        stage = tmpPitch;
        pitchApplied = true;
        applied.push('pitch');
      } else {
        pitchRatio = 1;
        pitchClamped = false;
      }
    }

    // ── ② 响度对齐（放最后：最终响度才精确落在目标上）──
    const lufsMeasured = measureLoudness(ffmpeg, stage);
    lufsAfter = lufsMeasured ? lufsMeasured.input_i : null;
    if (canLoud && lufsMeasured) {
      // 「先补增益、再限幅」的标准链，**不用** loudnorm 的 linear 模式。
      // 原因：TTS 输出是真峰归一化的（实测三句真峰都在 -1.7~-1.9 dBFS），
      // loudnorm 的 linear 模式会被真峰天花板**提前卡死增益**
      // ——实测 s1 需要 +1.4 dB 只拿到 +0.2 dB，停在 -17.03 LUFS，离 -16 差 1 dB。
      // 纯增益之后积分响度正好等于目标（增益定义使然）；随后的限幅只削峰，
      // 对积分响度的影响 < 0.05 dB，却保证不会削顶。
      const gainDb = targetLufs - lufsMeasured.input_i;
      const ceilingDb = Number.isFinite(Number(opts.peakCeilingDb)) ? Number(opts.peakCeilingDb) : -1.0;
      const limitLin = Math.pow(10, ceilingDb / 20);
      const af = [
        `volume=${gainDb.toFixed(3)}dB`,
        // level=0：关掉 alimiter 的自动增益补偿（开着会多补 +1 dB，响度目标整体偏 1 LU）
        // latency=1：本版 ffmpeg 里它是**布尔**「补偿延迟」，用来保证样本数不变（时长不动）
        `alimiter=limit=${limitLin.toFixed(6)}:attack=5:release=50:level=0:latency=1`,
      ].join(',');
      execFileSync(ffmpeg, ['-y', '-i', stage, '-af', af, '-c:a', 'pcm_s16le', tmpLoud],
        { stdio: ['ignore', 'ignore', 'pipe'] });
      renameSync(tmpLoud, dst);
      const after = measureLoudness(ffmpeg, dst);
      lufsAfter = after ? after.input_i : lufsAfter;
      applied.push('loudness');
    } else if (stage !== dst) {
      renameSync(stage, dst);
    }
  } finally {
    rmIfExists(tmpPitch);
    rmIfExists(tmpLoud);
  }

  const lufsBefore = Number.isFinite(Number(opts.lufsBefore)) ? Number(opts.lufsBefore) : null;

  return {
    f0_before: Number(f0Before.toFixed(2)),
    pitch_ratio: Number(pitchRatio.toFixed(6)),
    pitch_applied: pitchApplied,
    pitch_clamped: pitchClamped,
    lufs_before: lufsBefore,
    lufs_after: lufsAfter === null ? null : Number(lufsAfter.toFixed(2)),
    applied,
  };
}

/**
 * 整批归一化：先量每句基频取中位数当共同目标，再逐句对齐。
 *
 * 三条韧性约定：
 *   · 单句失败不拖垮整批 —— 保留原文件、记 `error`、继续跑完；
 *   · 基频与批次中位数差超过 50% 判为估计器出错 → 该句只做响度、不做移调（记 `f0_rejected`）；
 *   · 滤镜缺失要如实反映在 `enabled` / `filters` 上，不能嘴上说归一了、手上没做。
 *
 * items: [{ id, wavPath }]；返回可直接写进 captions.json 的记录。
 */
export function normalizeBatch(ffmpeg, items, opts = {}) {
  const targetLufs = Number.isFinite(Number(opts.targetLufs)) ? Number(opts.targetLufs) : -16;
  const maxPitchRatio = Number(opts.maxPitchRatio) > 0 ? Number(opts.maxPitchRatio) : DEFAULT_MAX_PITCH_RATIO;
  const rubberband = opts.rubberband !== false;
  const loudnorm = opts.loudnorm !== false;

  const measured = items.map((it) => ({ ...it, f0: measureF0(it.wavPath) }));
  const explicit = Number(opts.targetF0);
  const targetF0 = explicit > 0 ? explicit : median(measured.map((m) => m.f0));
  const segments = [];
  let anyApplied = false;

  for (const it of measured) {
    const base = { id: it.id, f0_before: Number(it.f0.toFixed(2)) };
    try {
      // 与批次中位数差太多 → 基频估计不可信（典型是八度跳错），不做移调
      const f0Rejected = targetF0 > 0 && it.f0 > 0
        && Math.abs(it.f0 / targetF0 - 1) > F0_SANITY_RATIO;
      // 报告用的「归一化前响度」必须取**原文件**上的值（移调会改变 K 计权响度）
      const lufsBefore = measureLoudness(ffmpeg, it.wavPath);
      const res = normalizeSegment(ffmpeg, it.wavPath, it.wavPath, {
        targetF0: f0Rejected ? 0 : targetF0,
        targetLufs,
        maxPitchRatio,
        rubberband,
        loudnorm,
        lufsBefore: lufsBefore ? lufsBefore.input_i : null,
      });
      if (res.applied.length) anyApplied = true;
      segments.push({ ...base, ...res, f0_rejected: f0Rejected });
    } catch (err) {
      // 后处理失败不该吃掉整次配音：保留原文件，继续跑下一句
      console.error(`[audio] 第 ${it.id} 句归一化失败（${(err && err.message) || err}）—— 保留原始音频，继续`);
      segments.push({ ...base, error: String((err && err.message) || err) });
    }
  }

  return {
    // 「做了没做」不能靠嘴说：至少有一段真的应用了处理才算 enabled
    enabled: anyApplied,
    target_f0_hz: Number(targetF0.toFixed(2)),
    target_lufs: targetLufs,
    max_pitch_ratio: maxPitchRatio,
    filters: { rubberband, loudnorm },
    segments,
  };
}
