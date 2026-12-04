// 整段一条录音（one take）—— 修「音色每句话都在变」的**根因**做法。
//
// 为什么不是「逐句合成 + 事后归一化」：
//   逐句合成 = 每次调用独立抽一次**表达**，所以听着像换了个人；
//   事后归一化只能把**基频和响度**拉齐，压不掉表达差异，而且基频差异里很大一部分
//   是文本的自然语调（实测一条连续录音里逐句基频极差 93 Hz，比逐句合成的 52 Hz 还大），
//   硬压等于压掉正常语调。
//   整段一次合成 = 同一个人在连续说，**表达天然连续**。这正是上游自己的做法：
//   `/generate` 的「one take」长旁白模式（docs/expressive-speech.md：Long narration
//   in one take），OpenAI 兼容口 `/v1/audio/speech` 同样把整段文本交给一次引擎调用。
//
// 句边界怎么来：一条连续录音里没有可依赖的静音标记，用 ASR 的**词级时间戳**
// 做字符级强制对齐（见 align.mjs）定位粗边界，再把边界吸附到真实静音上，
// 最后按包络裁掉每句首尾静音 —— 精确边界由音频自己给，不依赖 ASR 的时间精度。
// 对齐不可用时降级到「取最长的 N-1 个间隙」切分。
//
// 对外契约不变：每句一个 wav，句间停顿由脚本的 pause_after 精确填上，
// 所以时间轴、narration.wav 长度与逐句版完全一致。
import { detectGaps, trimEdges } from './audio.mjs';
import { alignSentences } from './align.mjs';

// 一次引擎调用最多带多少字符。
// 上游自己的分片上限是 800 字（DEFAULT_MAX_CHUNK_CHARS），并提醒「1000+ 字的整段
// 一次投喂会退化」；这里取 500 字留出余量，同时尽量少切几次 —— 切得越多，
// take 的接缝越多（每个 take 是一次独立的表达抽取）。
export const DEFAULT_TAKE_CHARS = 500;
// 边界吸附到静音的最大容差（秒）：超过就不吸，直接用 ASR 给的位置
const SNAP_TOLERANCE = 0.25;
// 每句的最短时长（秒）：太短的切分说明对齐出了问题
const MIN_SEGMENT_S = 0.08;

/**
 * 把脚本分组：每组 = 一次引擎调用 = 一条连续录音。
 * 组内句子按顺序拼成一段文本（用空格分隔，避免无标点句子黏在一起）。
 */
export function planTakes(segments, maxChars = DEFAULT_TAKE_CHARS) {
  // 兼容口单次 input 上限 4096 字符（上游 SpeechRequest.input 的约束），
  // 超了会被 422 拒掉 —— 这里自己先卡住，别等请求失败才发现。
  const cap = 4000;
  const limit = Math.min(Number(maxChars) > 0 ? Number(maxChars) : cap, cap);
  const groups = [];
  let cur = null;
  let curChars = 0;
  for (const seg of segments) {
    const text = String(seg.text || '').trim();
    if (!text) continue;
    // 只有一处 push：组在「开新组」时进数组，结束时不重复进（重复进会把同一组算两次）
    const add = cur ? text.length + 1 : text.length;
    if (!cur || curChars + add > limit) {
      cur = { segments: [], text: '', chars: 0 };
      groups.push(cur);
      curChars = 0;
    }
    cur.segments.push(seg);
    curChars += add;
    cur.chars = curChars;
    cur.text = cur.segments.map((s) => String(s.text || '').trim()).join(' ');
  }
  return groups;
}

/** 边界吸附到附近的静音间隙（优先落在间隙正中）。t 落在某个间隙里时直接用该间隙。 */
export function snapToGap(t, gaps, tolerance = SNAP_TOLERANCE) {
  let best = null;
  for (const g of gaps) {
    const mid = (g.start + g.end) / 2;
    const inside = t >= g.start && t <= g.end;
    const d = inside ? 0 : Math.min(Math.abs(mid - t), Math.abs(t - g.start), Math.abs(t - g.end));
    if (!best || (inside && !best.inside) || (inside === best.inside && d < best.d)) {
      best = { mid, d, inside };
    }
  }
  if (!best) return t;
  if (best.inside) return best.mid;
  return best.d <= tolerance ? best.mid : t;
}

/**
 * 由 ASR 词级时间戳算出每句的粗边界（相邻两句之间的切点）。
 * 切点取「上句末字结束」与「下句首字开始」的中点，再吸附到静音。
 */
export function boundariesFromSpans(spans, gaps, duration) {
  const bounds = [0];
  for (let i = 1; i < spans.length; i++) {
    const t = (spans[i - 1].end + spans[i].start) / 2;
    bounds.push(snapToGap(t, gaps));
  }
  bounds.push(duration);
  // 单调化：切点必须严格递增，且给每句留一点长度
  for (let i = 1; i < bounds.length; i++) {
    if (bounds[i] <= bounds[i - 1]) bounds[i] = bounds[i - 1] + MIN_SEGMENT_S;
  }
  const last = bounds[bounds.length - 1];
  if (last > duration) {
    // 总时长不够分：按比例回退，最后一段兜住剩余
    const scale = duration / last;
    for (let i = 1; i < bounds.length - 1; i++) bounds[i] *= scale;
    bounds[bounds.length - 1] = duration;
  }
  return bounds;
}

/** 降级切分：没有 ASR 时，取最长的 N-1 个间隙当句边界（句内停顿比句间停顿短）。 */
export function boundariesFromGaps(gaps, count, duration) {
  if (!gaps.length || gaps.length < count - 1) return null;
  const picked = [...gaps].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, count - 1);
  picked.sort((a, b) => a.start - b.start);
  const bounds = [0];
  for (const g of picked) bounds.push((g.start + g.end) / 2);
  bounds.push(duration);
  for (let i = 1; i < bounds.length; i++) {
    if (bounds[i] <= bounds[i - 1]) bounds[i] = bounds[i - 1] + MIN_SEGMENT_S;
  }
  return bounds;
}

/**
 * 把一条连续录音切成若干句。
 *
 * opts:
 *   takePcm / sampleRate  整段录音
 *   sentences              [{ id, text }]，顺序即录音里的顺序
 *   words                  ASR 词级时间戳（可空 → 走间隙降级）
 *   minRatio               ASR 一致率下限（低于此值不信任 ASR）
 *
 * 返回 [{ id, pcm, start, end, method, ratio }]；切不出来返回 null。
 */
export function splitTake(opts) {
  const { takePcm, sampleRate, sentences, words } = opts;
  const duration = takePcm.length / sampleRate;
  const gaps = detectGaps(takePcm, sampleRate, { minLen: 0.08 });

  let bounds = null;
  let method = 'asr-align';
  let ratio = null;

  if (words && words.length) {
    const al = alignSentences(sentences, words, { minRatio: opts.minRatio ?? 0.6 });
    if (al) {
      bounds = boundariesFromSpans(al.spans, gaps, duration);
      ratio = al.ratio;
    } else {
      method = 'gap-fallback';
    }
  } else {
    method = 'gap-fallback';
  }
  if (!bounds) {
    bounds = boundariesFromGaps(gaps, sentences.length, duration);
    method = 'gap-fallback';
  }
  if (!bounds) return null;

  const out = [];
  for (let i = 0; i < sentences.length; i++) {
    const a = Math.max(0, Math.round(bounds[i] * sampleRate));
    const b = Math.min(takePcm.length, Math.round(bounds[i + 1] * sampleRate));
    if (b - a < Math.round(MIN_SEGMENT_S * sampleRate)) return null;
    const cut = takePcm.slice(a, b);
    const trimmed = trimEdges(cut, sampleRate);
    if (!trimmed.pcm.length) return null;
    out.push({
      id: sentences[i].id,
      text: sentences[i].text,
      pcm: trimmed.pcm,
      start: bounds[i],
      end: bounds[i + 1],
      method,
      ratio,
    });
  }
  return out;
}
