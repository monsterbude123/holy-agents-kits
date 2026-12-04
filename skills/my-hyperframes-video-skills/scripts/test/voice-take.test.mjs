// 「整段一条录音」路径的单测：ASR 对齐 + 切句。
//
// 守住的不变量：
//   ① 对齐能扛住 ASR 错字（错字不该让句界错位）；
//   ② ASR 念的不是这段文本时**不信任**（一致率低 → 降级，不猜边界）；
//   ③ ASR 的词时间戳有误差时，句界要吸附到真实静音上（不能切在字中间）；
//   ④ 没有 ASR 时降级到「静音间隙切分」，仍然切得出来；
//   ⑤ 切出来的每句首尾静音要裁掉 —— 句间停顿由脚本的 pause_after 精确填。
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { alignSentences, alignSequences, buildHyp, buildRef, normalizeChars, sentenceSpans } from '../lib/align.mjs';
import { boundariesFromGaps, boundariesFromSpans, planTakes, snapToGap, splitTake } from '../lib/take.mjs';
import { detectGaps, encodeWav, readWav, trimEdges } from '../lib/audio.mjs';

const RATE = 24000;

/** 造一段「类语音」信号（带包络的基频 + 谐波）。 */
function synthVoice(seconds, f0 = 150, amp = 9000, rate = RATE) {
  const n = Math.round(rate * seconds);
  const out = new Int16Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    phase += (2 * Math.PI * f0) / rate;
    const env = 0.6 + 0.4 * Math.sin((2 * Math.PI * 3 * i) / rate);
    const v = Math.sin(phase) * 0.7 + Math.sin(phase * 2) * 0.2;
    out[i] = Math.round(v * env * amp);
  }
  return out;
}

function concat(chunks) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Int16Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** 造一条「三句话 + 句间静音」的录音，返回 { pcm, sentenceSpans }。 */
function makeTake() {
  const chunks = [];
  const bounds = [];
  let cursor = 0;
  for (let i = 0; i < 3; i++) {
    const speech = synthVoice(1.0, 140 + i * 20);
    bounds.push([cursor / RATE, (cursor + speech.length) / RATE]);
    chunks.push(speech);
    cursor += speech.length;
    if (i < 2) {
      const sil = new Int16Array(Math.round(RATE * 0.5));
      chunks.push(sil);
      cursor += sil.length;
    }
  }
  return { pcm: concat(chunks), bounds };
}

/** 给某句话造 ASR 词（中文按字），时间戳铺满该句的真实语音跨度，再整体偏移。 */
function fakeWords(sentences, bounds, offset = 0) {
  const words = [];
  sentences.forEach((s, si) => {
    const chars = [...s.text];
    const [b0, b1] = bounds[si];
    const step = chars.length > 1 ? (b1 - b0) / chars.length : 0;
    chars.forEach((ch, ci) => {
      const start = b0 + offset + ci * step;
      words.push({ word: ch, start, end: start + step });
    });
  });
  return words;
}

test('normalizeChars 去掉标点与空白并转小写', () => {
  assert.deepEqual(normalizeChars('快速排序，的 思路。'), ['快', '速', '排', '序', '的', '思', '路']);
  assert.deepEqual(normalizeChars('Hello, World!'), ['h', 'e', 'l', 'l', 'o', 'w', 'o', 'r', 'l', 'd']);
});

test('alignSequences 完全一致时一一对上', () => {
  const a = alignSequences([...'abcde'], [...'abcde']);
  assert.equal(a.ratio, 1);
  assert.equal(a.agree, 5);
  assert.equal(a.mapping.get(0), 0);
  assert.equal(a.mapping.get(4), 4);
});

test('alignSentences 能扛住 ASR 错字，句界仍然正确', () => {
  const sentences = ['递归地排一次', '层数是对数级别'];
  // ASR 把「地」听成「递」、把「层」听成「乘」
  const words = fakeWords([{ text: '递归递排一次' }, { text: '乘数是对数级别' }], [[0, 1], [1, 2]]);
  const r = alignSentences(sentences, words, { minRatio: 0.6 });
  assert.ok(r, '应当对齐成功');
  assert.ok(r.ratio > 0.8, `一致率应足够高，实际 ${r.ratio}`);
  assert.equal(r.spans.length, 2);
  assert.ok(r.spans[0].end <= r.spans[1].start + 1e-6, '句界应单调');
});

test('alignSentences 文本对不上时返回 null（不猜边界）', () => {
  const sentences = ['快速排序的思路'];
  const words = fakeWords([{ text: '完全不同的另一句话内容' }], [[0, 1]]);
  const r = alignSentences(sentences, words, { minRatio: 0.6 });
  assert.equal(r, null);
});

test('alignSentences 没有 ASR 词时返回 null', () => {
  assert.equal(alignSentences(['任意一句话'], []), null);
  assert.equal(alignSentences(['任意一句话'], null), null);
});

test('buildHyp 把整词摊平成字符并继承时间戳', () => {
  const h = buildHyp([{ word: 'ab', start: 1, end: 2 }]);
  assert.deepEqual(h.chars, ['a', 'b']);
  assert.deepEqual(h.times, [[1, 2], [1, 2]]);
});

test('sentenceSpans 某句完全没对上时返回 null', () => {
  const ref = buildRef(['甲乙丙', '丁戊己']);
  const al = alignSequences(ref.chars, ['丁', '戊', '己']);
  assert.equal(sentenceSpans(ref.owner, al.mapping, buildHyp([{ word: '丁', start: 0, end: 1 }]).times, 2), null);
});

test('planTakes 按字符上限分组，且不拆散句子', () => {
  const segs = [
    { id: 's1', text: '一二三四五' },
    { id: 's2', text: '六七八九十' },
    { id: 's3', text: '十一十二' },
  ];
  const g = planTakes(segs, 12);
  assert.equal(g.length, 2);
  assert.deepEqual(g[0].segments.map((s) => s.id), ['s1', 's2']);
  assert.deepEqual(g[1].segments.map((s) => s.id), ['s3']);
  assert.equal(g[0].text, '一二三四五 六七八九十');
});

test('planTakes 上限为 0 时不分组（整段一条）', () => {
  const segs = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, text: '很长的句子' }));
  const g = planTakes(segs, 0);
  assert.equal(g.length, 1);
  assert.equal(g[0].segments.length, 20);
});

test('snapToGap 落在间隙内取中点，离得太远不动', () => {
  const gaps = [{ start: 1.0, end: 1.4 }, { start: 3.0, end: 3.2 }];
  assert.equal(snapToGap(1.2, gaps), 1.2);
  assert.equal(snapToGap(3.05, gaps), 3.1);
  assert.equal(snapToGap(2.0, gaps), 2.0);
});

test('splitTake 用 ASR 对齐切句，并把边界吸附到真实静音', () => {
  const { pcm, bounds } = makeTake();
  const sentences = [
    { id: 's1', text: '第一句话' },
    { id: 's2', text: '第二句话' },
    { id: 's3', text: '第三句话' },
  ];
  // 时间戳整体提前 0.25s（ASR 常见偏差）→ 必须靠吸附纠正
  const words = fakeWords(sentences, bounds, -0.25);
  const out = splitTake({ takePcm: pcm, sampleRate: RATE, sentences, words });
  assert.ok(out, '应当切得出');
  assert.equal(out.length, 3);
  assert.equal(out[0].method, 'asr-align');
  // 每段都应有语音内容（裁边后长度接近 1s 语音，不含首尾静音）
  for (const s of out) {
    const dur = s.pcm.length / RATE;
    assert.ok(dur > 0.8 && dur < 1.25, `句长应接近 1s 语音，实际 ${dur.toFixed(3)}s`);
  }
  // 句界落在静音里：相邻两段的边界应远离语音
  const gaps = detectGaps(pcm, RATE, { minLen: 0.08 });
  assert.ok(gaps.length >= 2, '录音里应有句间静音');
  assert.ok(out[0].end > bounds[0][1] - 0.1 && out[0].end < bounds[1][0] + 0.3,
    `句界应落在句间静音附近，实际 ${out[0].end}`);
});

test('snapToGap 只向前吸，绝不往回吸', () => {
  const gaps = [{ start: 1.0, end: 1.4 }, { start: 3.0, end: 3.2 }];
  // 落在间隙里 → 用间隙正中
  assert.equal(snapToGap(1.2, gaps), 1.2);
  assert.equal(snapToGap(3.05, gaps), 3.1);
  // 紧跟在后的间隙（0.12s 内）→ 吸进去（ASR 收尾偏早）
  assert.equal(snapToGap(2.88, gaps), 3.1);
  // 后面的间隙太远 → 不吸
  assert.equal(snapToGap(2.0, gaps), 2.0);
  // 已经在间隙之后（往回吸会把上一句的词划走）→ 不动
  assert.equal(snapToGap(1.5, gaps), 1.5);
});

test('splitTake 不会把切点吸到句内的短停顿上', () => {
  // 句界处**没有**停顿（第一句的语音直接接第二句的首字）；
  // 句中有个 0.3s 的逗号停顿 —— 比吸附容差（0.25s）近，但比句间门槛（0.4s）短
  const pcm = concat([
    synthVoice(1.0, 150),                   // 0.00 → 1.00 第一句
    synthVoice(0.2, 150),                   // 1.00 → 1.20 第二句首字（紧接句界，无停顿）
    new Int16Array(Math.round(RATE * 0.3)), // 1.20 → 1.50 句内逗号停顿
    synthVoice(1.0, 150),                   // 1.50 → 2.50 第二句其余
  ]);
  const sentences = [{ id: 's1', text: '第一句' }, { id: 's2', text: '第二句' }];
  const words = [
    { word: '第', start: 0.0, end: 0.4 },
    { word: '一', start: 0.4, end: 0.7 },
    { word: '句', start: 0.7, end: 1.0 },
    { word: '第', start: 1.0, end: 1.2 },
    { word: '二', start: 1.5, end: 2.0 },
    { word: '句', start: 2.0, end: 2.5 },
  ];
  const out = splitTake({ takePcm: pcm, sampleRate: RATE, sentences, words });
  assert.ok(out);
  assert.equal(out[0].method, 'asr-align');
  // 切点必须留在 ASR 给的句界（1.0s），不能被句内逗号停顿（1.35s）吸走
  assert.ok(out[0].end <= 1.05, `切点应停在句界，实际 ${out[0].end}`);
  // 第二句不能被砍掉开头（它的首字在 1.00→1.20）
  assert.ok(out[1].pcm.length / RATE > 1.3, `第二句应完整，实际 ${(out[1].pcm.length / RATE).toFixed(3)}s`);
});

test('splitTake 没有 ASR 时降级到静音间隙切分', () => {
  const { pcm } = makeTake();
  const sentences = [
    { id: 's1', text: '第一句话' },
    { id: 's2', text: '第二句话' },
    { id: 's3', text: '第三句话' },
  ];
  const out = splitTake({ takePcm: pcm, sampleRate: RATE, sentences, words: [] });
  assert.ok(out);
  assert.equal(out[0].method, 'gap-fallback');
  assert.equal(out.length, 3);
});

test('splitTake ASR 念错内容时降级而不是乱切', () => {
  const { pcm, bounds } = makeTake();
  const sentences = [
    { id: 's1', text: '第一句话' },
    { id: 's2', text: '第二句话' },
    { id: 's3', text: '第三句话' },
  ];
  const words = fakeWords([{ text: '完全无关的内容甲' }, { text: '完全无关的内容乙' }, { text: '完全无关的内容丙' }], bounds);
  const out = splitTake({ takePcm: pcm, sampleRate: RATE, sentences, words });
  assert.ok(out);
  assert.equal(out[0].method, 'gap-fallback');
});

test('boundariesFromGaps 间隙不够时返回 null', () => {
  const gaps = [{ start: 1, end: 1.2 }];
  assert.equal(boundariesFromGaps(gaps, 4, 10), null);
  const b = boundariesFromGaps(gaps, 2, 10);
  assert.equal(b.length, 3);
  assert.equal(b[2], 10);
});

test('boundariesFromSpans 切点单调递增', () => {
  const spans = [{ start: 0, end: 1 }, { start: 1.02, end: 2 }, { start: 2.01, end: 3 }];
  const b = boundariesFromSpans(spans, [], 3);
  for (let i = 1; i < b.length; i++) assert.ok(b[i] > b[i - 1], `第 ${i} 个切点应递增`);
});

test('detectGaps 能找出已知长度的静音', () => {
  const pcm = concat([synthVoice(0.5), new Int16Array(Math.round(RATE * 0.4)), synthVoice(0.5)]);
  const gaps = detectGaps(pcm, RATE, { minLen: 0.08 });
  assert.equal(gaps.length, 1);
  assert.ok(Math.abs((gaps[0].end - gaps[0].start) - 0.4) < 0.05, `静音长度应约 0.4s，实际 ${(gaps[0].end - gaps[0].start).toFixed(3)}`);
});

test('trimEdges 裁掉首尾静音并留下余量', () => {
  const sil = new Int16Array(Math.round(RATE * 0.3));
  const pcm = concat([sil, synthVoice(0.8), sil]);
  const t = trimEdges(pcm, RATE);
  assert.ok(t.trimmed);
  const dur = t.pcm.length / RATE;
  assert.ok(dur > 0.75 && dur < 0.95, `裁完应接近 0.8s 语音，实际 ${dur.toFixed(3)}s`);
});

test('trimEdges 全静音时不毁掉音频', () => {
  const pcm = new Int16Array(Math.round(RATE * 0.5));
  const t = trimEdges(pcm, RATE);
  assert.equal(t.pcm.length, pcm.length);
  assert.equal(t.trimmed, false);
});

test('encodeWav 与 readWav 往返一致', () => {
  const src = synthVoice(0.2, 120);
  const buf = encodeWav(src, RATE);
  const file = join(tmpdir(), `hyperframes-wav-${process.pid}-${Date.now()}.wav`);
  writeFileSync(file, buf);
  const back = readWav(file);
  assert.equal(back.sampleRate, RATE);
  assert.equal(back.pcm.length, src.length);
  for (let i = 0; i < src.length; i += 97) assert.equal(back.pcm[i], src[i]);
});
