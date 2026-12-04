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
// 三条硬约束（都是实测踩出来的）：
//   ① rubberband 的 pitch 只移基频、**不改时长**；loudnorm 同样不改时长
//      ⇒ 归一化后字幕时间轴与音轨仍逐毫秒对齐（实测前后 duration 完全相同）。
//   ② formant=preserved：只移基频、不动共振峰 ⇒ 听感是「同一个人」，不是「变调的另一个人」。
//   ③ 零依赖：WAV 解析与基频估计都在本文件里做，只借 ffmpeg 做滤波。
//
// 基频估计用的是**偏置自相关**（按零延迟能量归一，峰值取 70~400 Hz 窗内最大），
// 与参考脚本 tools/tts-voice-stability 的算法一致 —— 两套实现互为对照。
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, renameSync, unlinkSync } from 'node:fs';

const F0_MIN_HZ = 70;
const F0_MAX_HZ = 400;
// 16bit 满幅 32767；低于此判为静音/气声段，不参与基频统计
const RMS_GATE = 800;

/**
 * 解析 RIFF/WAVE（16bit PCM）→ 单声道 Int16Array + 采样率。
 * 只支持 16bit PCM：VoiceStudio 的 /v1/audio/speech 返回的就是 pcm_s16le 24kHz。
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
  // audioFormat：1 = WAVE_FORMAT_PCM；65534 (0xFFFE) = WAVE_FORMAT_EXTENSIBLE
  // —— ffmpeg 写出的 pcm_s16le 默认是后者（实测），而 VoiceStudio 返回的是前者，两者都得认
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
    let best = -1;
    let bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let num = 0;
      for (let k = 0; k + lag < frame; k++) {
        num += (pcm[i + k] - mean) * (pcm[i + k + lag] - mean);
      }
      const r = num / e0;
      if (r > best) {
        best = r;
        bestLag = lag;
      }
    }
    if (best > 0.3 && bestLag > 0) f0s.push(sampleRate / bestLag);
  }
  if (!f0s.length) return 0;
  f0s.sort((a, b) => a - b);
  const mid = f0s.length >> 1;
  return f0s.length % 2 ? f0s[mid] : (f0s[mid - 1] + f0s[mid]) / 2;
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

/**
 * 归一化一段音频：基频对齐到 targetF0 + 响度对齐到 targetLufs。
 * 顺序是「先移基频、后压响度」：loudnorm 放在最后，最终响度才精确落在目标上。
 *
 * 返回 { f0_before, pitch_ratio, lufs_before, lufs_after, applied: ['pitch','loudness'] }。
 */
export function normalizeSegment(ffmpeg, src, dst, opts) {
  const targetF0 = Number(opts.targetF0) > 0 ? Number(opts.targetF0) : 0;
  const targetLufs = Number.isFinite(Number(opts.targetLufs)) ? Number(opts.targetLufs) : -16;
  const maxRatio = Number(opts.maxPitchRatio) > 0 ? Number(opts.maxPitchRatio) : 0.1;
  const canPitch = opts.rubberband !== false;
  const canLoud = opts.loudnorm !== false;

  const f0Before = measureF0(src);
  const applied = [];
  let pitchRatio = 1;
  // 中间文件与目标不同名 —— ffmpeg 不允许输入输出同路径，且要支持原地覆盖
  const tmpPitch = `${dst}.pitch.tmp.wav`;
  const tmpLoud = `${dst}.loud.tmp.wav`;
  let stage = src;

  // ── ① 基频对齐 ──
  if (canPitch && f0Before > 0 && targetF0 > 0) {
    pitchRatio = clamp(targetF0 / f0Before, 1 - maxRatio, 1 + maxRatio);
    if (Math.abs(pitchRatio - 1) >= 0.005) {
      execFileSync(ffmpeg, [
        '-y', '-i', src, '-af',
        `rubberband=pitch=${pitchRatio.toFixed(6)}:formant=preserved:transients=crisp:pitchq=quality`,
        '-c:a', 'pcm_s16le', tmpPitch,
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      stage = tmpPitch;
      applied.push('pitch');
    }
  }

  // ── ② 响度对齐（放最后：最终响度才精确落在目标上）──
  const lufsBefore = measureLoudness(ffmpeg, stage);
  let lufsAfter = lufsBefore ? lufsBefore.input_i : null;
  if (canLoud && lufsBefore) {
    // 「先补增益、再限幅」的标准链，**不用** loudnorm 的 linear 模式。
    // 原因：TTS 输出是真峰归一化的（实测三句真峰都在 -1.7~-1.9 dBFS），
    // loudnorm 的 linear 模式会被真峰天花板**提前卡死增益**
    // ——实测 s1 需要 +1.4 dB 只拿到 +0.2 dB，停在 -17.03 LUFS，离 -16 差 1 dB。
    // 纯增益之后积分响度正好等于目标（增益定义使然）；随后的限幅只削峰，
    // 对积分响度的影响 < 0.05 dB，却保证不会削顶。
    const gainDb = targetLufs - lufsBefore.input_i;
    const ceilingDb = Number.isFinite(Number(opts.peakCeilingDb)) ? Number(opts.peakCeilingDb) : -1.0;
    const limitLin = Math.pow(10, ceilingDb / 20);
    const af = [
      `volume=${gainDb.toFixed(3)}dB`,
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
  for (const tmp of [tmpPitch, tmpLoud]) {
    try { unlinkSync(tmp); } catch { /* 中间文件删不掉不致命 */ }
  }

  return {
    f0_before: Number(f0Before.toFixed(2)),
    pitch_ratio: Number(pitchRatio.toFixed(6)),
    lufs_before: lufsBefore ? Number(lufsBefore.input_i.toFixed(2)) : null,
    lufs_after: lufsAfter === null ? null : Number(lufsAfter.toFixed(2)),
    applied,
  };
}

/**
 * 整批归一化：先量每句基频取中位数当共同目标，再逐句对齐。
 * items: [{ id, wavPath }]；返回可直接写进 captions.json 的记录。
 */
export function normalizeBatch(ffmpeg, items, opts = {}) {
  const targetLufs = Number.isFinite(Number(opts.targetLufs)) ? Number(opts.targetLufs) : -16;
  const measured = items.map((it) => ({ ...it, f0: measureF0(it.wavPath) }));
  const explicit = Number(opts.targetF0);
  const targetF0 = explicit > 0 ? explicit : median(measured.map((m) => m.f0));
  const segments = [];
  for (const it of measured) {
    const res = normalizeSegment(ffmpeg, it.wavPath, it.wavPath, {
      targetF0,
      targetLufs,
      maxPitchRatio: opts.maxPitchRatio,
      rubberband: opts.rubberband,
      loudnorm: opts.loudnorm,
    });
    segments.push({ id: it.id, ...res });
  }
  return {
    enabled: true,
    target_f0_hz: Number(targetF0.toFixed(2)),
    target_lufs: targetLufs,
    segments,
  };
}
