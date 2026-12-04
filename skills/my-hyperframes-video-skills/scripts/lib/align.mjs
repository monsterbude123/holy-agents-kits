// 强制对齐：把「已知脚本」对齐到「ASR 词级时间戳」上。
//
// 为什么需要它：一条录音（one take）是整段一次合成的连续音频，句与句之间
// 没有可依赖的静音标记。要把字幕时间轴对上，必须知道每句在音频里的位置。
// 用 ASR 的**词级时间戳** + 字符级对齐来定位，而不是用 ASR 自己的分段
// （ASR 会把「退化成平方」单独切一段，边界和字幕句边界不重合）。
//
// 对齐算法是字符级 Needleman-Wunsch：脚本字符流 vs ASR 字符流。
// 容忍 ASR 错字（「递归地排」被听成「递归递排」、「层数」被听成「乘数」）。
//
// 三条硬约定：
//   ① 只用 ASR 定位**粗**边界，精确边界由音频自己给（切完再裁首尾静音）——
//      ASR 的词时间戳有几十毫秒误差（实测偏早 0.5s 的也有），不能当精确值用；
//   ② 对齐一致率太低（说明 ASR 念的不是这段文本）就**不信任**，交给调用方降级；
//   ③ 纯函数、零依赖，可单测。
//
// 标点与空白在对齐时不参与比较：ASR 不输出标点，脚本的标点也不该影响切分。
const PUNCT = /[\s，。、；：？！“”‘’（）《》「」【】〈〉〔〕,.;:?!"'()[\]{}<>`~@#$%^&*_+=|/\\—–…·「」]/;

/** 去掉标点与空白并转小写 —— 对齐用的「字符流」。 */
export function normalizeChars(text) {
  const out = [];
  for (const ch of String(text == null ? '' : text)) {
    if (PUNCT.test(ch)) continue;
    out.push(ch.toLowerCase());
  }
  return out;
}

/** 脚本侧：把所有句子的字符拼成一条流，并记住每个字符属于第几句。 */
export function buildRef(sentences) {
  const chars = [];
  const owner = [];
  sentences.forEach((s, i) => {
    for (const ch of normalizeChars(typeof s === 'string' ? s : s.text)) {
      chars.push(ch);
      owner.push(i);
    }
  });
  return { chars, owner };
}

/**
 * ASR 侧：把词级时间戳摊平成字符流。
 * 中文 ASR 的「词」就是单字；英文是整词 —— 摊平成字符后两种语言同一条路径。
 */
export function buildHyp(words) {
  const chars = [];
  const times = [];
  for (const w of words || []) {
    const word = String((w && (w.word || w.text)) || '');
    if (!word) continue;
    const st = Number(w.start);
    const en = Number(w.end);
    if (!Number.isFinite(st) || !Number.isFinite(en)) continue;
    for (const ch of word.toLowerCase()) {
      chars.push(ch);
      times.push([st, en]);
    }
  }
  return { chars, times };
}

/**
 * 字符级 Needleman-Wunsch：match +2 / mismatch -1 / gap -1。
 * 返回 ref 下标 → hyp 下标的映射，以及一致率。
 * 规模上限 2e6 格：超大文本交给调用方降级，不在这里硬扛。
 */
export function alignSequences(refChars, hypChars, opts = {}) {
  const n = refChars.length;
  const m = hypChars.length;
  const maxCells = opts.maxCells || 2e6;
  if (!n || !m) return null;
  if (n * m > maxCells) return null;

  const score = new Int32Array((n + 1) * (m + 1));
  const at = (i, j) => i * (m + 1) + j;
  for (let i = 1; i <= n; i++) score[at(i, 0)] = score[at(i - 1, 0)] - 1;
  for (let j = 1; j <= m; j++) score[at(0, j)] = score[at(0, j - 1)] - 1;
  for (let i = 1; i <= n; i++) {
    const ri = refChars[i - 1];
    for (let j = 1; j <= m; j++) {
      const diag = score[at(i - 1, j - 1)] + (ri === hypChars[j - 1] ? 2 : -1);
      const up = score[at(i - 1, j)] - 1;
      const left = score[at(i, j - 1)] - 1;
      score[at(i, j)] = diag >= up ? (diag >= left ? diag : left) : (up >= left ? up : left);
    }
  }

  // 回溯：只记「相等」的配对（mismatch 的配对不能用来定位时间）
  const mapping = new Map();
  let agree = 0;
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const cur = score[at(i, j)];
    const same = refChars[i - 1] === hypChars[j - 1];
    if (cur === score[at(i - 1, j - 1)] + (same ? 2 : -1)) {
      if (same) { mapping.set(i - 1, j - 1); agree++; }
      i -= 1;
      j -= 1;
    } else if (cur === score[at(i - 1, j)] - 1) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return { mapping, agree, total: n, ratio: agree / n, score: score[at(n, m)] };
}

/**
 * 由对齐结果给出每句在音频里的时间范围。
 * 每句取「该句首个对齐字符的起始时间」到「该句末个对齐字符的结束时间」。
 * 某句一个字符都没对上 → 返回 null（调用方降级，不猜）。
 */
export function sentenceSpans(refOwner, mapping, hypTimes, count) {
  const spans = [];
  for (let i = 0; i < count; i++) spans.push(null);
  for (const [ri, hi] of mapping) {
    const si = refOwner[ri];
    if (si == null || si < 0 || si >= count) continue;
    const t = hypTimes[hi];
    if (!t) continue;
    const cur = spans[si];
    if (!cur) spans[si] = { start: t[0], end: t[1], chars: 1 };
    else {
      if (t[0] < cur.start) cur.start = t[0];
      if (t[1] > cur.end) cur.end = t[1];
      cur.chars += 1;
    }
  }
  for (let i = 0; i < count; i++) if (!spans[i]) return null;
  // 单调性检查：后面的句子不能早于前面的
  for (let i = 1; i < count; i++) {
    if (spans[i].start < spans[i - 1].end - 0.001) {
      // 重叠多半是 ASR 时间戳抖动，按前一句的结束时间夹一下
      spans[i].start = spans[i - 1].end;
      if (spans[i].end < spans[i].start) spans[i].end = spans[i].start;
    }
  }
  return spans;
}

/**
 * 一站式：脚本句子 + ASR 词 → 每句时间范围。
 * 一致率低于 minRatio 视为「ASR 念的不是这段文本」→ 返回 null。
 */
export function alignSentences(sentences, words, opts = {}) {
  const minRatio = opts.minRatio ?? 0.6;
  const ref = buildRef(sentences);
  const hyp = buildHyp(words);
  const al = alignSequences(ref.chars, hyp.chars, opts);
  if (!al) return null;
  if (al.ratio < minRatio) return null;
  const spans = sentenceSpans(ref.owner, al.mapping, hyp.times, sentences.length);
  if (!spans) return null;
  return { spans, ratio: al.ratio, agree: al.agree, total: al.total, ref_chars: ref.chars.length, hyp_chars: hyp.chars.length };
}
