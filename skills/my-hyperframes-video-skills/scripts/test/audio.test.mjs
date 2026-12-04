// 音色一致性归一化的单测。
//
// 守住三条不变量：
//   ① 基频估计准：合成已知频率的信号，测出来的基频要落在容差内；
//      并且不能被二次谐波骗成 2 倍（八度错误）。
//   ② 归一化不改时长：字幕时间轴与音轨必须仍然逐毫秒对齐。
//   ③ 归一化确实收敛：基频/响度离散度必须变小。
//
// 另外锁住三条韧性约定（都是审查点出来的真实风险）：
//   · 滤镜缺失要如实降级，不能嘴上说归一了手上没做
//   · 单句失败不能吃掉整批配音
//   · 上一次崩在半路留下的 tmp 文件不能让这次直接失败（粘性故障）
//
// 依赖 ffmpeg 的用例在 ffmpeg 缺失时显式 skip —— 不静默通过。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { readWav, medianF0, measureF0, measureLoudness, ffmpegHasFilter, normalizeBatch, normalizeSegment } from '../lib/audio.mjs';
import { resolveBin } from '../lib/narrate.mjs';

const FFMPEG = resolveBin('ffmpeg', 'FFMPEG_BIN');
const FFPROBE = resolveBin('ffprobe', 'FFPROBE_BIN');
const HAVE_FFMPEG = Boolean(FFMPEG && FFPROBE);
const HAVE_FILTERS = HAVE_FFMPEG && ffmpegHasFilter(FFMPEG, 'rubberband') && ffmpegHasFilter(FFMPEG, 'loudnorm');
const SKIP_FFMPEG = HAVE_FFMPEG ? false : '本机没有 ffmpeg，用例跳过';
const SKIP_FILTERS = HAVE_FILTERS ? false : '本机 ffmpeg 缺 rubberband/loudnorm，用例跳过';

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

/** 合成一段类语音信号：基频 + 二次谐波（类人声谱倾斜）+ 慢包络。 */
function synthVoice(f0, seconds = 1.2, rate = 24000, noise = 0, h2 = 0.25) {
  const n = Math.round(rate * seconds);
  const out = new Float64Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    phase += (2 * Math.PI * f0) / rate;
    const env = 0.6 * (0.7 + 0.3 * Math.sin(2 * Math.PI * 2.3 * t));
    let v = Math.sin(phase) * 0.6 + Math.sin(phase * 2) * h2 + Math.sin(phase * 3) * 0.1;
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

test('readWav 也认 WAVE_FORMAT_EXTENSIBLE（anullsrc 静音片段就是这种）', { skip: SKIP_FFMPEG }, () => {
  const dir = workDir('ext');
  try {
    const f = join(dir, 'sil.wav');
    execFileSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=1',
      '-t', '0.3', '-c:a', 'pcm_s16le', f], { stdio: ['ignore', 'ignore', 'pipe'] });
    const { pcm, sampleRate } = readWav(f);
    assert.ok(pcm.length > 0, 'EXTENSIBLE 文件读出 0 个样本');
    assert.equal(sampleRate, 24000);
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

test('medianF0 不被二次谐波骗成 2 倍（八度错误）', () => {
  const dir = workDir('octave');
  try {
    // 基频弱、二次谐波强：信号仍然是 f0 周期的，但自相关主峰会落在半周期
    const f = writeWav(join(dir, 'h2.wav'), synthVoice(180, 1.2, 24000, 0, 1.0));
    const { pcm, sampleRate } = readWav(f);
    const got = medianF0(pcm, sampleRate);
    assert.ok(
      Math.abs(got - 180) <= 12,
      `真值 180 Hz（H2 主导）实测 ${got.toFixed(1)} Hz —— 八度跳错（应接近 180，不是 360）`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('medianF0 在强噪声信号上仍准（±10 Hz）', () => {
  const dir = workDir('f0noise');
  try {
    const f = writeWav(join(dir, 'n.wav'), synthVoice(180, 1.2, 24000, 0.35));
    const { pcm, sampleRate } = readWav(f);
    const got = medianF0(pcm, sampleRate);
    assert.ok(Math.abs(got - 180) <= 10, `实测 ${got.toFixed(1)} Hz 超出 ±10 Hz`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('medianF0 对静音返回 0（该句会被跳过移调）', () => {
  const dir = workDir('f0silence');
  try {
    const f = writeWav(join(dir, 'z.wav'), new Float64Array(24000));
    assert.equal(measureF0(f), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('medianF0 对太轻的语音返回 0（RMS 门限）', () => {
  const dir = workDir('f0quiet');
  try {
    // 幅度压到 RMS 门限（800）以下 → 判为气声/静音段，不参与基频统计
    const quiet = synthVoice(180).map((v) => v * 0.05);
    const f = writeWav(join(dir, 'q.wav'), quiet);
    assert.equal(measureF0(f), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ffmpegHasFilter 能分辨滤镜在不在', { skip: SKIP_FFMPEG }, () => {
  assert.equal(ffmpegHasFilter(FFMPEG, 'rubberband'), HAVE_FILTERS ? true : false);
  assert.equal(ffmpegHasFilter(FFMPEG, 'loudnorm'), HAVE_FILTERS ? true : false);
  assert.equal(ffmpegHasFilter(FFMPEG, 'definitely_not_a_filter_xyz'), false);
});

test('normalizeSegment 不改时长（字幕时间轴零风险）', { skip: SKIP_FILTERS }, () => {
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

test('normalizeSegment 把基频移到目标附近（±8 Hz）', { skip: SKIP_FILTERS }, () => {
  const dir = workDir('pitch');
  try {
    const src = writeWav(join(dir, 'in.wav'), synthVoice(160));
    const dst = join(dir, 'out.wav');
    // 目标在默认移调限幅（±15%）内 —— 超限幅会被刻意压住，另有专门用例守着
    normalizeSegment(FFMPEG, src, dst, { targetF0: 180, targetLufs: -16 });
    const got = measureF0(dst);
    assert.ok(Math.abs(got - 180) <= 8, `目标 180 Hz 实测 ${got.toFixed(1)} Hz`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeSegment 的移调限幅生效（超限不硬移，并标出打满）', { skip: SKIP_FILTERS }, () => {
  const dir = workDir('clamp');
  try {
    const src = writeWav(join(dir, 'in.wav'), synthVoice(160));
    const dst = join(dir, 'out.wav');
    const res = normalizeSegment(FFMPEG, src, dst, { targetF0: 260, targetLufs: -16 });
    assert.ok(res.pitch_ratio <= 1.15 + 1e-6, `移调系数 ${res.pitch_ratio} 超过 ±15% 限幅`);
    assert.equal(res.pitch_clamped, true, '限幅打满却没有标记出来');
    const got = measureF0(dst);
    assert.ok(got <= 190, `实测 ${got.toFixed(1)} Hz，超限幅后不该接近 260 Hz`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeSegment 不移调时 pitch_ratio 报 1（不夸大数据）', { skip: SKIP_FILTERS }, () => {
  const dir = workDir('noshift');
  try {
    const src = writeWav(join(dir, 'in.wav'), synthVoice(180));
    const dst = join(dir, 'out.wav');
    const res = normalizeSegment(FFMPEG, src, dst, { targetF0: 180.5, targetLufs: -16 });
    assert.equal(res.pitch_applied, false);
    assert.equal(res.pitch_ratio, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeSegment 清掉上一次留下的 tmp（不变成粘性故障）', { skip: SKIP_FILTERS }, () => {
  const dir = workDir('sticky');
  try {
    const src = writeWav(join(dir, 'in.wav'), synthVoice(180));
    const dst = join(dir, 'out.wav');
    // 预置残留：上一次崩在半路留下的两个 tmp
    writeFileSync(`${dst}.pitch.tmp.wav`, 'garbage');
    writeFileSync(`${dst}.loud.tmp.wav`, 'garbage');
    const res = normalizeSegment(FFMPEG, src, dst, { targetF0: 180, targetLufs: -16 });
    assert.ok(res.applied.length > 0, '残留 tmp 导致归一化没跑起来');
    assert.equal(existsSync(`${dst}.pitch.tmp.wav`), false, 'tmp 没被清掉');
    assert.equal(existsSync(`${dst}.loud.tmp.wav`), false, 'tmp 没被清掉');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeBatch 让基频离散度收敛（极差至少减半）', { skip: SKIP_FILTERS }, () => {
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
    assert.equal(res.enabled, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeBatch 把响度统一到目标（±0.6 LU）', { skip: SKIP_FILTERS }, () => {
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

test('normalizeBatch 在滤镜缺失时如实降级（不谎称已归一）', { skip: SKIP_FFMPEG }, () => {
  const dir = workDir('degrade');
  try {
    const items = [150, 210].map((f0, i) => ({
      id: `s${i}`,
      wavPath: writeWav(join(dir, `s${i}.wav`), synthVoice(f0)),
    }));
    const before = items.map((it) => readFileSync(it.wavPath));
    const res = normalizeBatch(FFMPEG, items, {
      targetLufs: -16, rubberband: false, loudnorm: false,
    });
    assert.equal(res.enabled, false, '什么都没做却报 enabled');
    assert.deepEqual(res.filters, { rubberband: false, loudnorm: false });
    for (const [i, it] of items.entries()) {
      assert.deepEqual(res.segments[i].applied, [], '没做处理却有 applied');
      assert.ok(
        Buffer.compare(before[i], readFileSync(it.wavPath)) === 0,
        `第 ${i} 段文件被改动了（降级路径必须原样保留）`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeBatch 单句失败不拖垮整批（保留原句、继续跑完）', { skip: SKIP_FFMPEG }, () => {
  const dir = workDir('onefail');
  try {
    // s0 是坏文件（读不出 WAV），s1 正常 —— s1 必须照样被归一化
    const bad = join(dir, 's0.wav');
    writeFileSync(bad, 'not a wav');
    const good = writeWav(join(dir, 's1.wav'), synthVoice(180));
    const beforeGood = readFileSync(good);
    const res = normalizeBatch(FFMPEG, [{ id: 's0', wavPath: bad }, { id: 's1', wavPath: good }], {
      targetLufs: -16,
    });
    const s1 = res.segments.find((s) => s.id === 's1');
    assert.ok(s1, '没拿到 s1 的结果');
    assert.ok(s1.applied.length > 0, 's1 正常却没被归一化');
    assert.ok(
      Buffer.compare(beforeGood, readFileSync(good)) !== 0,
      's1 根本没被处理（响度应当变了）',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
