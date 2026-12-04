// 音色一致性归一化的单测。
//
// 守住三条不变量：
//   ① 基频估计准：合成已知频率的信号，测出来的基频要落在容差内
//      （算法与参考脚本 tools/tts-voice-stability 的偏置自相关一致，两套实现互为对照）
//   ② 归一化不改时长：字幕时间轴与音轨必须仍然逐毫秒对齐
//   ③ 归一化确实收敛：基频/响度离散度必须变小
//
// 依赖 ffmpeg 的用例在 ffmpeg 缺失时显式 skip —— 不静默通过。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { readWav, medianF0, measureF0, measureLoudness, ffmpegHasFilter, normalizeBatch, normalizeSegment } from '../lib/audio.mjs';
import { resolveBin } from '../lib/narrate.mjs';

const FFMPEG = resolveBin('ffmpeg', 'FFMPEG_BIN');
const FFPROBE = resolveBin('ffprobe', 'FFPROBE_BIN');
const HAVE_FFMPEG = Boolean(FFMPEG && FFPROBE)
  && ffmpegHasFilter(FFMPEG, 'rubberband')
  && ffmpegHasFilter(FFMPEG, 'loudnorm');
const SKIP = HAVE_FFMPEG ? false : '本机没有带 rubberband+loudnorm 的 ffmpeg，归一化用例跳过';

function workDir(tag) {
  const dir = join(tmpdir(), `hyperframes-audio-${tag}-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 写一个 16bit 单声道 WAV。 */
function writeWav(file, samples, rate = 24000) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-32768, Math.min(32767, Math.round(samples[i])));
    data.writeInt16LE(v, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);          // PCM
  header.writeUInt16LE(1, 22);          // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

/** 合成一段类语音信号：基频 + 两个共振峰包络 + 轻微噪声。 */
function synthVoice(f0, seconds = 1.2, rate = 24000, noise = 0) {
  const n = Math.round(rate * seconds);
  const out = new Float64Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    phase += (2 * Math.PI * f0) / rate;
    // 基频 + 二次谐波（类人声谱倾斜），加慢包络避免整段等幅
    const env = 0.6 * (0.7 + 0.3 * Math.sin(2 * Math.PI * 2.3 * t));
    let v = Math.sin(phase) * 0.6 + Math.sin(phase * 2) * 0.25 + Math.sin(phase * 3) * 0.1;
    if (noise) v += (Math.random() * 2 - 1) * noise;
    out[i] = v * env * 9000;
  }
  return out;
}

function durationOf(file) {
  const out = execFileSync(FFPROBE, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file,
  ], { encoding: 'utf8' });
  return Number(out.trim());
}

test('readWav 解析 16bit 单声道 WAV', () => {
  const dir = workDir('wav');
  try {
    const f = writeWav(join(dir, 'a.wav'), [0, 1000, -1000, 32767]);
    const { pcm, sampleRate, channels } = readWav(f);
    assert.equal(sampleRate, 24000);
    assert.equal(channels, 1);
    assert.equal(pcm.length, 4);
    assert.equal(pcm[0], 0);
    assert.equal(pcm[1], 1000);
    assert.equal(pcm[3], 32767);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readWav 拒绝非 RIFF/WAVE 文件', () => {
  const dir = workDir('bad');
  try {
    const f = join(dir, 'x.wav');
    writeFileSync(f, 'not a wav at all');
    assert.throws(() => readWav(f), /RIFF|WAVE/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('medianF0 测准已知频率（偏低/偏高/女声区间）', () => {
  const dir = workDir('f0');
  try {
    for (const target of [95, 150, 200, 260]) {
      const f = writeWav(join(dir, `s${target}.wav`), synthVoice(target));
      const { pcm, sampleRate } = readWav(f);
      const got = medianF0(pcm, sampleRate);
      assert.ok(
        Math.abs(got - target) <= 3,
        `目标 ${target} Hz 实测 ${got.toFixed(1)} Hz，超出 ±3 Hz 容差`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('medianF0 在带噪信号上仍准（±6 Hz）', () => {
  const dir = workDir('f0noise');
  try {
    const f = writeWav(join(dir, 'n.wav'), synthVoice(180, 1.2, 24000, 0.02));
    const { pcm, sampleRate } = readWav(f);
    const got = medianF0(pcm, sampleRate);
    assert.ok(Math.abs(got - 180) <= 6, `实测 ${got.toFixed(1)} Hz 超出 ±6 Hz`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('medianF0 对静音返回 0', () => {
  const dir = workDir('f0silence');
  try {
    const f = writeWav(join(dir, 'z.wav'), new Float64Array(24000));
    assert.equal(measureF0(f), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeSegment 不改时长（字幕时间轴零风险）', { skip: SKIP }, () => {
  const dir = workDir('dur');
  try {
    const src = writeWav(join(dir, 'in.wav'), synthVoice(180));
    const dst = join(dir, 'out.wav');
    const before = durationOf(src);
    normalizeSegment(FFMPEG, src, dst, { targetF0: 200, targetLufs: -16 });
    const after = durationOf(dst);
    assert.ok(
      Math.abs(after - before) < 0.02,
      `归一化前后时长 ${before} → ${after}，漂移超过 20ms`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeSegment 把基频移到目标附近（±8 Hz）', { skip: SKIP }, () => {
  const dir = workDir('pitch');
  try {
    const src = writeWav(join(dir, 'in.wav'), synthVoice(160));
    const dst = join(dir, 'out.wav');
    // 目标在默认移调限幅（±10%）内 —— 超限幅会被刻意压住，另有专门用例守着
    normalizeSegment(FFMPEG, src, dst, { targetF0: 175, targetLufs: -16 });
    const got = measureF0(dst);
    assert.ok(Math.abs(got - 175) <= 8, `目标 175 Hz 实测 ${got.toFixed(1)} Hz`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeSegment 的移调限幅生效（超限不硬移）', { skip: SKIP }, () => {
  const dir = workDir('clamp');
  try {
    const src = writeWav(join(dir, 'in.wav'), synthVoice(160));
    const dst = join(dir, 'out.wav');
    const res = normalizeSegment(FFMPEG, src, dst, { targetF0: 220, targetLufs: -16 });
    assert.ok(res.pitch_ratio <= 1.1 + 1e-6, `移调系数 ${res.pitch_ratio} 超过 ±10% 限幅`);
    const got = measureF0(dst);
    assert.ok(got <= 180, `实测 ${got.toFixed(1)} Hz，超限幅后不该接近 220 Hz`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeBatch 让基频离散度收敛（极差至少减半）', { skip: SKIP }, () => {
  const dir = workDir('batch');
  try {
    const items = [150, 180, 210].map((f0, i) => ({
      id: `s${i}`,
      wavPath: writeWav(join(dir, `s${i}.wav`), synthVoice(f0)),
    }));
    const before = items.map((it) => measureF0(it.wavPath));
    const beforeRange = Math.max(...before) - Math.min(...before);
    const res = normalizeBatch(FFMPEG, items, { targetLufs: -16 });
    const after = items.map((it) => measureF0(it.wavPath));
    const afterRange = Math.max(...after) - Math.min(...after);
    assert.ok(
      afterRange < beforeRange / 2,
      `极差 ${beforeRange.toFixed(1)} → ${afterRange.toFixed(1)} Hz，没有收敛`,
    );
    // 目标基频取批次中位数（估计器有零点几赫兹的偏置，用容差而不是严格相等）
    assert.ok(
      Math.abs(res.target_f0_hz - 180) <= 2,
      `目标基频 ${res.target_f0_hz} Hz 偏离 180 Hz 超过 2 Hz`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeBatch 把响度统一到目标（±0.6 LU）', { skip: SKIP }, () => {
  const dir = workDir('loud');
  try {
    const items = [0.5, 1.0, 2.0].map((amp, i) => ({
      id: `s${i}`,
      wavPath: writeWav(join(dir, `s${i}.wav`), synthVoice(180).map((v) => v * amp)),
    }));
    normalizeBatch(FFMPEG, items, { targetLufs: -16 });
    const after = items.map((it) => measureLoudness(FFMPEG, it.wavPath));
    for (const [i, l] of after.entries()) {
      assert.ok(l, `第 ${i} 段测不到响度`);
      assert.ok(
        Math.abs(l.input_i - -16) <= 0.6,
        `第 ${i} 段响度 ${l.input_i} LUFS 偏离 -16 超过 0.6 LU`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ffmpegHasFilter 能分辨滤镜在不在', { skip: SKIP }, () => {
  assert.equal(ffmpegHasFilter(FFMPEG, 'rubberband'), true);
  assert.equal(ffmpegHasFilter(FFMPEG, 'loudnorm'), true);
  assert.equal(ffmpegHasFilter(FFMPEG, 'definitely_not_a_filter_xyz'), false);
});
