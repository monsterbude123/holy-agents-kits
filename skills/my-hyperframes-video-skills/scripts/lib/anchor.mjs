// 参考音色法（ref-anchor）—— 修「音色每句话都在变」的**原生**做法。
//
// 为什么是它：
//   逐句独立合成时每次调用都重抽一次说话人，耳朵就判成「每句话换个人」。
//   事后 DSP 归一化只能拉齐基频与响度，压不掉表达差异；
//   而「整段一条录音」虽然天然连续，却要靠 ASR 对齐把句界切回来，
//   脚本一长还会被上游按 max_chunk_chars 分片，分片接缝处又会漂。
//
//   参考音色法把**同一段参考音频**连同它的转写一起喂给每一句
//   （POST /generate 的 ref_audio + ref_text），说话人由参考音频钉死，
//   句界天然精确（一句一次调用），不需要 ASR、不需要切句。
//
// 两条上游硬约束（实测 + 源码核实，VoiceStudio 0.5.8 / OmniVoice）：
//   ① OmniVoice 的 max_ref_seconds = 20、ref_strategy = "best_window"：
//      参考音频**超过 20s** 时引擎自己挑 15s 片段，此时**传 ref_text 会直接 400**
//      （clone_ref_transcript_too_long_message）。所以锚点要么 ≤20s 且带精确转写，
//      要么 >20s 且**不传**转写。
//   ② 参考音频**没有转写**时服务端会调 ASR 自动转写并缓存，而这份转写跨容器重启
//      不稳定（实测同一请求在重启前后产出不同字节）。所以锚点必须自带精确转写 ——
//      这正是「自己合成锚点」比「拿 profile 自带样本」更可靠的原因：
//      profile 的 design 样本 ref_text 是空的。
//
// 锚点文本直接取脚本开头的若干句：文本已知 → 转写精确，不需要 ASR。

/**
 * 锚点目标字数。实测本机语速约 0.178 秒/字（106 字 → 18.97s），50 字 ≈ 8.9s。
 *
 * 锚点长度是**实测出来的最优点**，不是拍脑袋（本机同场对照，10 句，WavLM x-vector）：
 *   2.6s（1 句）  两两余弦均值 0.911 / 最低 0.759 / 基频 std 13.5 / 响度极差 2.19 LU
 *   7.8s（3 句）  两两余弦均值 0.907 / 最低 0.802 / 基频 std 11.3 / 响度极差 2.34 LU  ← 最优
 *  16.4s（5 句）  两两余弦均值 0.871 / 最低 0.717 / 基频 std 18.5 / 响度极差 2.64 LU
 * 短锚点与中等锚点均值持平，中等锚点的**最差一句**与基频更稳；锚点越长反而越差。
 *
 * 取 50 字有两个理由：① 落在实测最优点附近（约 8.9s）；
 * ② 上游 400 的原文建议是「把音频与转写裁到同一段 **3-10 秒**」——
 * 60 字按实测语速约 10.7s，会顶到那个窗口的上沿之外，所以往下收一点。
 * ⚠️ 实际锚点时长随句子长度浮动（累加到目标字数即停），不是固定秒数。
 */
export const DEFAULT_ANCHOR_CHARS = 50;
/** OmniVoice 的参考音频上限（秒）。超过就不能传 ref_text。 */
export const MAX_REF_TEXT_SECONDS = 20;
/** 实测语速（秒/字），只用于估时长，不当精确值用。两次实盘 0.1778 / 0.17895。 */
export const SECONDS_PER_CHAR = 0.178;

/**
 * 选锚点文本：按脚本顺序累加句子，直到接近目标字数；**至少一句**
 * （第一句超长也照用 —— 锚点必须来自脚本本身，转写才精确）。
 *
 * 返回 { text, chars, sentences }；没有可用句子时返回 null。
 */
export function planAnchorText(segments, opts = {}) {
  const target = Number(opts.chars) > 0 ? Number(opts.chars) : DEFAULT_ANCHOR_CHARS;
  const texts = (segments || [])
    .map((s) => String((s && s.text) || '').trim())
    .filter(Boolean);
  if (!texts.length) return null;

  const picked = [];
  let chars = 0;
  for (const t of texts) {
    const add = picked.length ? t.length + 1 : t.length;
    if (picked.length && chars + add > target) break;
    picked.push(t);
    chars += add;
  }
  return { text: picked.join(' '), chars, sentences: picked.length };
}

/**
 * 这段参考音频能不能带转写。
 * 超过上游 max_ref_seconds 时引擎自己挑窗口，此时传转写会被 400 拒掉。
 */
export function shouldSendRefText(seconds, maxSeconds = MAX_REF_TEXT_SECONDS) {
  const s = Number(seconds);
  return Number.isFinite(s) && s > 0 && s <= maxSeconds;
}

/** 估一段文本的朗读时长（秒），只用于在合成前做粗判。 */
export function estimateSeconds(chars, perChar = SECONDS_PER_CHAR) {
  const n = Number(chars);
  return Number.isFinite(n) && n > 0 ? n * perChar : 0;
}
