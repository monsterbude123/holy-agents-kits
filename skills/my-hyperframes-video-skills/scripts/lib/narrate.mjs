// 配音：参考音色法（ref-anchor）为主路径，整段一条录音与逐句合成为兜底。
//
// 「音色每句话都在变」怎么修 —— 主路径为什么是**参考音色法**：
//   根因是逐句独立合成时**每次调用重抽一次说话人**。参考音色法把同一段锚点音频
//   连同它的精确转写（ref_audio + ref_text）喂给每一句，说话人由锚点钉死，
//   句界天然精确（一句一次调用）—— 不需要 ASR 对齐、不需要切句、不会削字尾。
//   锚点自己合成（取脚本开头若干句，文本已知 → 转写精确），不依赖 profile 自带样本：
//   design profile 的样本 ref_text 是空的，服务端会调 ASR 自动转写并缓存，
//   而那份转写**跨容器重启不稳定**（实测同一请求重启前后产出不同字节）。
//
//   实测（10 句同场对照，WavLM x-vector 说话人相似度 + YIN 基频 + 响度）：
//     现状基线（兼容口 + profile）      两两均值 0.931 / 最低 0.843 / 基频 std 14.9 / 响度极差 3.25 LU
//     参考音色 + 保留 profile instruct  两两均值 0.929 / 最低 0.884 / 基频 std 12.2 / 响度极差 2.75 LU
//     参考音色（丢掉 instruct）         两两均值 0.903 / 最低 0.808 / 基频 std 19.8 / 响度极差 2.08 LU
//   → 均值与基线持平，但**最差一句最好**、基频最稳、可复现、且免掉 ASR 切句这一整类失败。
//   「每句话都在变」本来就是被最差那句暴露的，所以看最低值比看均值更贴题。
//   instruct 只用 profile 自己存的那份（design 音色靠它描述说话人），绝不自己编 ——
//   对克隆来的真人音色凭空加描述会改掉那个人的声音。
//
// 兜底顺序：参考音色法 → 整段一条录音（one take，ASR 对齐切句）→ 逐句合成 + DSP 归一化。
// 每降一级都在 captions.json 的 voice_synthesis 里写明 fallback_reason，不静默换路径。
//
// 关键坑：pause_after 是「句间停顿」，必须真的写进音频。
// 只把各句音频首尾相接（无静音）会让总音轨比时间轴短，
// 音轨被渲染器按 media 长度截断，字幕与配音整体错位（本机实测 8.47s 时间轴 vs 7.27s 音轨）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { encodeWav, ffmpegHasFilter, measureLoudness, normalizeBatch, normalizeSegment, readWav } from './audio.mjs';
import { MAX_REF_TEXT_SECONDS, estimateSeconds, planAnchorText, shouldSendRefText } from './anchor.mjs';
import { planTakes, splitTake } from './take.mjs';

/**
 * 锚点音频的文件名基名。
 *
 * 不用 `_anchor.wav` 是因为**段 id 可能就叫 `_anchor`**：句音频写 `${id}.wav`，
 * 与锚点同名会把锚点覆盖掉（captions.json 的 anchor.path/duration 从此指向一个
 * 不是锚点的文件）。带前缀且撞名时自动加序号。
 */
export const ANCHOR_BASENAME = '_ref-anchor';

/**
 * 挑一个不与任何段 id 撞名的锚点文件名。
 *
 * 比对**大小写不敏感** —— Windows / macOS 的文件系统不区分大小写，
 * 段 id 叫 `_REF-ANCHOR` 时，写出来的 `_ref-anchor.wav` 在磁盘上是同一个文件，
 * 句音频会把锚点覆盖掉（大小写敏感的比对挡不住这一种）。
 */
export function pickAnchorFileName(segments) {
  const ids = new Set((segments || []).map((s) => String((s && s.id) || '').toLowerCase()));
  let base = ANCHOR_BASENAME;
  let n = 1;
  while (ids.has(base.toLowerCase())) {
    n += 1;
    base = `${ANCHOR_BASENAME}-${n}`;
  }
  return `${base}.wav`;
}

/**
 * 段 id 与内部产物同名时会互相覆盖（句音频写 `${id}.wav`）。
 * 返回冲突说明，null 表示不冲突。
 */
export function conflictingSegmentId(id) {
  const lower = String(id || '').toLowerCase();
  if (lower === 'narration') return 'narration.wav（拼接出来的整轨）';
  if (lower.startsWith('_take-')) return '_take-*.wav（整段录音的中间件）';
  if (lower.startsWith('_silence-')) return '_silence-*.wav（句间停顿的中间件）';
  return null;
}

/**
 * 「为什么没带转写」的**唯一**判定 —— `ref_text_omitted_reason` 和 `note` 都用它。
 *
 * 两处各写一份就会顺序不一致：比如「压根没转写」且锚点又超 20s 时，
 * 一处说 `no_text`、另一处说「超过 20s 上限」，自相矛盾。
 * 判定顺序即优先级：没转写是根因，超上限只在有转写时才谈得上。
 */
export function omittedCause({ hasText, overLimit }) {
  if (!hasText) return 'no_text';
  if (overLimit) return 'over_limit';
  return 'duration_unknown';
}

/** 物理路径（解析 symlink / junction），路径不存在时回退词法解析。 */
function physicalPath(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

/**
 * 入口校验：**在写任何东西之前**挡住会互相覆盖 / 删除的名字。
 *
 * 输出目录是本次运行的地盘 —— 工具往里写 `narration.wav` / `captions.*` / `${id}.wav`，
 * 也会删 `_concat.txt` / `_take-*.wav` / `_silence-*.wav`。两种冲突会让用户的数据静默消失：
 *
 *   ① 用户把 `--ref-audio` 放进了输出目录 —— 工具会覆盖同名文件（实测 `narration.wav`
 *      被覆盖、`captions.json` 被覆盖、`_concat.txt` 被**删除**）
 *   ② 段 id 与内部产物同名 —— 句音频把拼接出来的整轨覆盖掉，产物自相矛盾
 *
 * 两种都**直接报错**：宁可报错，也不毁用户文件。
 */
export function assertSafeNames({ segments, opts, outDir }) {
  const problems = [];

  if (opts && opts.refAudio) {
    // 比**物理路径**：symlink / junction 会让词法路径不同、物理路径相同 ——
    // 词法比较能被绕过，用户文件照样被工具的整轨覆盖（实测复现）
    const refDir = dirname(physicalPath(opts.refAudio)).toLowerCase();
    const outAbs = physicalPath(outDir).toLowerCase();
    if (refDir === outAbs) {
      problems.push(`--ref-audio 放在了输出目录里（${resolve(outDir)}）`
        + ' —— 输出目录是本次运行的产物目录，工具会往里写文件并删除同名文件，可能覆盖你的参考音频。'
        + '请把参考音频放到别的目录。');
    }
  }

  for (const s of segments || []) {
    const hit = conflictingSegmentId(s.id);
    if (hit) problems.push(`段 id "${s.id}" 与内部产物同名（${hit}）—— 请换个段 id。`);
  }

  if (problems.length) throw new Error(problems.join('；'));
}

export function resolveBin(name, envKey) {
  const env = process.env[envKey];
  if (env && existsSync(env)) return env;
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(probe, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (first && existsSync(first)) return first;
  } catch { /* 落到报错 */ }
  return null;
}

export function probeAudio(ffprobe, file) {
  const out = execFileSync(
    ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  const data = JSON.parse(out);
  const stream = (data.streams || []).find((s) => s.codec_type === 'audio') || {};
  return {
    duration: Number((data.format && data.format.duration) || stream.duration || 0),
    sample_rate: Number(stream.sample_rate || 24000),
    channels: Number(stream.channels || 1),
  };
}

function srtTime(t) {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

async function postSpeech(baseUrl, key, payload, attempts = 3) {
  let lastErr = null;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        // 4xx 是业务错误（许可、参数、音色不存在），重试没有意义；5xx 与网络抖动可重试
        throw new Error(`TTS HTTP ${res.status}: ${body.slice(0, 400)}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      // 兜底：返回的可能是 JSON 错误体而不是音频
      if (buf.length < 1000 || buf.subarray(0, 4).toString('latin1') !== 'RIFF') {
        throw new Error(`TTS 返回的不是 WAV（${buf.length} bytes）：${buf.subarray(0, 200).toString('utf8')}`);
      }
      return buf;
    } catch (err) {
      lastErr = err;
      const msg = String(err && err.message || err);
      // 业务错误直接抛，不重试
      if (/HTTP 4\d\d/.test(msg)) throw err;
      if (i < attempts) {
        console.error(`[narrate] 第 ${i} 次合成失败（${msg}），${i * 2}s 后重试`);
        await new Promise((r) => setTimeout(r, i * 2000));
      }
    }
  }
  throw lastErr;
}

/**
 * 参考音色合成：POST /generate（multipart）。
 *
 * 兼容口 /v1/audio/speech **没有** ref_audio 字段，所以参考音色法只能走 /generate。
 * 这里**故意不传 profile_id**：传了服务端会自己把 profile 的参考音频、instruct、seed
 * 重新解析一遍（实测 /generate + profile_id 的产物与兼容口不同，组内一致性也更差），
 * 我们要的是「锚点音频 + 精确转写 + profile 自己的 instruct」这三样都由调用方钉死。
 */
async function postGenerate(baseUrl, key, req, attempts = 3) {
  const form = new FormData();
  form.append('text', req.text);
  form.append('wav_bits', '16');
  if (req.refAudio) form.append('ref_audio', new Blob([req.refAudio], { type: 'audio/wav' }), 'anchor.wav');
  if (req.refText) form.append('ref_text', req.refText);
  if (req.instruct) form.append('instruct', req.instruct);
  for (const [k, v] of Object.entries(req.engineOpts || {})) form.append(k, String(v));

  let lastErr = null;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/generate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`TTS HTTP ${res.status}: ${body.slice(0, 400)}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1000 || buf.subarray(0, 4).toString('latin1') !== 'RIFF') {
        throw new Error(`TTS 返回的不是 WAV（${buf.length} bytes）：${buf.subarray(0, 200).toString('utf8')}`);
      }
      return buf;
    } catch (err) {
      lastErr = err;
      const msg = String((err && err.message) || err);
      // 参考音频超长又带了转写会被上游 400（clone_ref_transcript_too_long）—— 重试没意义
      if (/HTTP 4\d\d/.test(msg)) throw err;
      if (i < attempts) {
        console.error(`[narrate] 第 ${i} 次参考音色合成失败（${msg}），${i * 2}s 后重试`);
        await new Promise((r) => setTimeout(r, i * 2000));
      }
    }
  }
  throw lastErr;
}

/**
 * 取 profile 自己存的 instruct（design 音色靠它描述说话人）。
 *
 * 只读不改：拿不到就返回 null，**绝不自己编一个** —— 对克隆来的真人音色
 * 凭空加描述会改掉那个人的声音。实测丢掉 instruct 会让组内一致性从 0.929 掉到 0.903。
 */
async function fetchProfileInstruct(baseUrl, key, voice) {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/profiles/${encodeURIComponent(voice)}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const instruct = typeof data.instruct === 'string' ? data.instruct.trim() : '';
    return instruct || null;
  } catch {
    return null;
  }
}

/**
 * ASR 词级时间戳（用来把已知脚本对齐到一条录音上）。
 * 失败抛错由调用方处理 —— 对齐不可用时降级到「静音间隙切分」，不整条配音作废。
 */
async function postTranscription(baseUrl, key, wavBuffer, filename) {
  const form = new FormData();
  form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), filename);
  form.append('model', 'whisper-1');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ASR HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return Array.isArray(data.words) ? data.words : [];
}

/**
 * 拼接 + 写时间轴 + 写 captions。
 * parts: [{ id, text, wavPath, pause }]，pause 是句间停顿秒数。
 */
function assemble(ctx, parts, meta) {
  const { outDir, voice, ffmpeg, ffprobe } = ctx;
  const timeline = [];
  const concatFiles = [];
  const intermediates = [];
  let cursor = 0;
  let firstFormat = null;

  for (const part of parts) {
    const info = probeAudio(ffprobe, part.wavPath);
    if (!firstFormat) firstFormat = info;
    const start = cursor;
    const end = start + info.duration;
    timeline.push({
      id: part.id, text: part.text,
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      duration: Number(info.duration.toFixed(3)),
      audio: `${part.id}.wav`,
    });
    concatFiles.push(part.wavPath);
    cursor = end;

    if (part.pause > 0) {
      const silPath = join(outDir, `_silence-${part.id}.wav`);
      execFileSync(ffmpeg, [
        '-y', '-f', 'lavfi',
        '-i', `anullsrc=r=${firstFormat.sample_rate}:cl=${firstFormat.channels}`,
        '-t', String(part.pause), '-c:a', 'pcm_s16le', silPath,
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      concatFiles.push(silPath);
      intermediates.push(silPath);
      cursor += part.pause;
    }
  }

  const listPath = join(outDir, '_concat.txt');
  writeFileSync(listPath, concatFiles.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8');
  const narration = join(outDir, 'narration.wav');
  try {
    execFileSync(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', narration],
      { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (err) {
    // 合成失败时**保留**中间文件，好让人查；成功才清
    throw err;
  }
  // 拼接用的中间件不进用户工程目录（工程目录常被提交，绝对路径会跟着进仓）
  // ctx.scratch 是本次运行写下、但**不是最终产物**的文件（如 _take-*.wav）
  for (const p of [listPath, ...intermediates, ...(ctx.scratch || [])]) {
    try { unlinkSync(p); } catch { /* 清不掉也不影响成品 */ }
  }

  const narrationInfo = probeAudio(ffprobe, narration);

  const captionsJson = join(outDir, 'captions.json');
  writeFileSync(captionsJson, JSON.stringify({
    voice,
    total_duration: Number(cursor.toFixed(3)),
    narration_duration: Number(narrationInfo.duration.toFixed(3)),
    segments: timeline,
    ...meta,
  }, null, 2), 'utf8');

  const captionsSrt = join(outDir, 'captions.srt');
  writeFileSync(captionsSrt, timeline.map((s, i) =>
    `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`
  ).join('\n'), 'utf8');

  return { timeline, narration, captionsJson, captionsSrt, narrationInfo, cursor };
}

/**
 * 整条音轨的响度对齐（只调响度，不碰基频与时长），并把结果写回 captions.json。
 *
 * 参考音色法与一条录音路径共用：这两条路径的音色一致性由**合成方式**保证，
 * 不需要逐句移调（逐句移调会把文本的自然语调一起压掉）；整轨对齐只让成品音量落目标。
 */
function alignTrackLoudness(ctx, res, disabledReason) {
  const { opts, ffmpeg, ffprobe } = ctx;
  const targetLufs = Number.isFinite(Number(opts.targetLufs)) ? Number(opts.targetLufs) : -16;
  let normalization = { enabled: false, reason: disabledReason };
  if (ffmpegHasFilter(ffmpeg, 'loudnorm') && opts.normalize !== false) {
    try {
      // 报告用的「归一化前响度」必须是**原文件**上的测量值（移调会改变 K 计权响度）
      const before = measureLoudness(ffmpeg, res.narration);
      const seg = normalizeSegment(ffmpeg, res.narration, res.narration, {
        targetF0: 0,
        targetLufs,
        rubberband: false,
        loudnorm: true,
        lufsBefore: before ? before.input_i : null,
      });
      normalization = {
        enabled: seg.applied.length > 0,
        scope: 'track',
        target_lufs: targetLufs,
        lufs_before: seg.lufs_before,
        lufs_after: seg.lufs_after,
        applied: seg.applied,
        note: '只对齐整条音轨的响度（不移动基频、不改时长）',
      };
    } catch (err) {
      normalization = { enabled: false, reason: `音轨响度归一化失败：${(err && err.message) || err}` };
    }
  }

  const narrationInfo = probeAudio(ffprobe, res.narration);
  const captions = JSON.parse(readFileSync(res.captionsJson, 'utf8'));
  captions.narration_duration = Number(narrationInfo.duration.toFixed(3));
  captions.voice_normalization = normalization;
  writeFileSync(res.captionsJson, JSON.stringify(captions, null, 2), 'utf8');
  return { normalization, narrationInfo };
}

/**
 * 备锚点：优先用调用方给的参考音频，否则自己合成一段。
 *
 * 返回 { buf, text, source, path }：
 *   source = 'file'      调用方给了 --ref-audio（转写来自 --ref-text 或 ASR）
 *   source = 'bootstrap' 自己用 profile 合成脚本开头若干句（转写就是那段文本，精确）
 */
async function resolveAnchor(ctx) {
  const { opts, segments, voice, outDir, baseUrl, key, engineOpts } = ctx;

  if (opts.refAudio) {
    const buf = readFileSync(opts.refAudio);
    let text = typeof opts.refText === 'string' ? opts.refText.trim() : '';
    let textSource = text ? 'given' : 'none';
    // 上游同时限制「转写最多 20 秒朗读时长」（不只是音频时长）。
    // 这里只能按语速估，但估出来超了要**先提醒**，而不是等 400 才降级。
    if (text && estimateSeconds(text.length) > MAX_REF_TEXT_SECONDS) {
      console.error(`[narrate] 参考转写约 ${estimateSeconds(text.length).toFixed(1)}s，超过上游 ${MAX_REF_TEXT_SECONDS}s 上限`
        + ' → 上游可能以 400 拒（clone_ref_too_long），请把转写裁到与音频同一段');
    }
    if (!text && opts.asr !== false) {
      try {
        const words = await postTranscription(baseUrl, key, buf, 'anchor.wav');
        text = words.map((w) => String((w && w.word) || '')).join('').trim();
        textSource = text ? 'asr' : 'none';
      } catch (err) {
        console.error(`[narrate] 参考音频转写失败（${(err && err.message) || err}）→ 不带 ref_text，交给服务端处理`);
      }
    }
    return { buf, text, textSource, source: 'file', path: opts.refAudio, ownFile: false };
  }

  const given = typeof opts.anchorText === 'string' ? opts.anchorText.trim() : '';
  const plan = given ? { text: given, chars: given.length, sentences: 0 } : planAnchorText(segments, { chars: opts.anchorChars });
  if (!plan || !plan.text) throw new Error('没有可用的锚点文本（脚本里没有句子）');
  if (estimateSeconds(plan.chars) > MAX_REF_TEXT_SECONDS) {
    console.error(`[narrate] 锚点文本约 ${plan.chars} 字（估 ${estimateSeconds(plan.chars).toFixed(1)}s），超过上游 ${MAX_REF_TEXT_SECONDS}s 上限` +
      ' → 合成后不带 ref_text，引擎自挑片段；想要精确转写请用 --anchor-text 给一段更短的文本');
  }

  const buf = await postSpeech(baseUrl, key, {
    model: 'tts-1', voice, input: plan.text, response_format: 'wav', ...engineOpts,
  });
  const path = join(outDir, pickAnchorFileName(segments));
  writeFileSync(path, buf);
  // 记下「本次运行自己写的」锚点文件：降级时只清它，
  // 绝不动用户 --ref-audio（哪怕那个文件恰好就叫 _anchor.wav 且放在输出目录里）
  ctx.anchorFile = path;
  return { buf, text: plan.text, textSource: 'script', source: 'bootstrap', path, ownFile: true };
}

/** 参考音色法：先备锚点，再逐句带 ref_audio + ref_text 合成。 */
async function runRefAnchor(ctx) {
  const { opts, segments, outDir, baseUrl, key, engineOpts, ffprobe } = ctx;

  const anchor = await resolveAnchor(ctx);
  const anchorInfo = probeAudio(ffprobe, anchor.path);
  const dur = Number(anchorInfo.duration);
  // 上游硬约束：参考音频 > max_ref_seconds 时引擎自己挑窗口，此时传 ref_text 会被 400 拒
  const hasText = Boolean(anchor.text);
  // **时长读不出来**（ffprobe 量不出 → 0 / NaN）也是一种「没带转写」的成因，
  // 不能一律说成「超过 20s 上限」—— 那句话在 0.00s 时是自相矛盾的
  const durKnown = Number.isFinite(dur) && dur > 0;
  const overLimit = durKnown && dur > MAX_REF_TEXT_SECONDS;
  const sendRefText = hasText && shouldSendRefText(dur, MAX_REF_TEXT_SECONDS);
  // reason 与 note 共用同一个判定（见 omittedCause），两边不许各写一份
  const omittedReason = sendRefText ? null : omittedCause({ hasText, overLimit });
  if (omittedReason === 'over_limit') {
    console.error(`[narrate] 锚点 ${dur.toFixed(2)}s 超过上游 ${MAX_REF_TEXT_SECONDS}s 上限 → 不传 ref_text，由引擎自挑片段`);
  } else if (omittedReason === 'no_text') {
    console.error('[narrate] 没有可用的转写（--ref-text 未给且 ASR 不可用）→ 只带锚点音频，服务端会自行转写锚点（结果可能不稳定）');
  } else if (omittedReason === 'duration_unknown') {
    console.error(`[narrate] 锚点时长读不出来（${dur}）→ 不传 ref_text，服务端会自行转写锚点（结果可能不稳定）`);
  }
  const instruct = await fetchProfileInstruct(baseUrl, key, ctx.voice);

  const parts = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const id = seg.id || `s${String(i + 1).padStart(3, '0')}`;
    const buf = await postGenerate(baseUrl, key, {
      text: seg.text,
      refAudio: anchor.buf,
      refText: sendRefText ? anchor.text : '',
      instruct,
      engineOpts,
    });
    const wavPath = join(outDir, `${id}.wav`);
    writeFileSync(wavPath, buf);
    // 本档写的文件登记下来：这一档失败要降级时清掉（否则会混进最终产物）
    if (ctx.discardOnFallback) ctx.discardOnFallback.push(wavPath);
    parts.push({ id, text: seg.text, wavPath, pause: Number(seg.pause_after || 0) });
  }

  const anchorMeta = {
    source: anchor.source,
    // 只写文件名，不写绝对路径 —— captions.json 躺在用户工程目录里，常被提交进仓
    path: basename(anchor.path),
    chars: anchor.text.length,
    duration: durKnown ? Number(dur.toFixed(3)) : null,
    ref_text_sent: sendRefText,
    // 没真的把转写发出去时不能说成 'script'（那会让人以为转写已生效）
    ref_text_source: sendRefText ? anchor.textSource : 'none',
    // 没带转写的真实成因：
    //   'over_limit'      = 锚点超过上游 20s 上限（传转写会被 400 拒）
    //   'no_text'         = 压根没有转写可用（--ref-text 没给且 ASR 不可用）
    //   'duration_unknown'= 锚点时长读不出来（ffprobe 量不出）
    //   null              = 带了转写
    ref_text_omitted_reason: omittedReason,
    instruct_used: Boolean(instruct),
  };

  // note 必须跟着实际做的事走：没带转写就不能宣称「精确转写」，
  // 而且没带转写的**理由**要说对 —— 「压根没有转写」「超 20s 上限」「时长读不出来」是三回事
  const note = sendRefText
    ? '参考音色法：每句都带同一段锚点音频 + 精确转写，说话人由锚点钉死；句界天然精确，不需要 ASR 对齐'
    : omittedReason === 'over_limit'
      ? `参考音色法：每句都带同一段锚点音频（锚点 ${dur.toFixed(2)}s 超过上游 ${MAX_REF_TEXT_SECONDS}s 上限，未带转写，由引擎自挑片段）；句界天然精确，不需要 ASR 对齐`
      : omittedReason === 'no_text'
        ? '参考音色法：每句都带同一段锚点音频（没有可用的转写：--ref-text 未给且 ASR 不可用，服务端会自行转写锚点，结果可能不稳定）；说话人由锚点钉死，句界天然精确，不需要 ASR 对齐'
        : `参考音色法：每句都带同一段锚点音频（锚点时长读不出来（${dur}），未带转写，服务端会自行转写锚点，结果可能不稳定）；说话人由锚点钉死，句界天然精确，不需要 ASR 对齐`;

  const res = assemble(ctx, parts, {
    voice_synthesis: {
      mode: 'ref-anchor',
      anchor: anchorMeta,
      takes: [],
      note,
    },
  });
  const { normalization, narrationInfo } = alignTrackLoudness(ctx, res, '参考音色路径不做逐句归一化');

  return {
    segments: res.timeline.length,
    total_duration: Number(res.cursor.toFixed(3)),
    narration_duration: Number(narrationInfo.duration.toFixed(3)),
    narration: res.narration,
    captions_json: res.captionsJson,
    captions_srt: res.captionsSrt,
    out_dir: outDir,
    voice_synthesis: { mode: 'ref-anchor', anchor: anchorMeta, takes: [] },
    voice_normalization: normalization,
  };
}

/** 一条录音路径：整段一次合成 → ASR 对齐 → 切句 → 拼停顿。 */
async function runOneTake(ctx, reasons = []) {
  const { opts, segments, voice, outDir, engineOpts, baseUrl, key } = ctx;
  const groups = planTakes(segments, opts.takeChars);
  if (!groups.length) throw new Error('没有可合成的句子');

  const parts = [];
  const takes = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const buf = await postSpeech(baseUrl, key, {
      model: 'tts-1', voice, input: g.text, response_format: 'wav', ...engineOpts,
    });
    const takePath = join(outDir, `_take-${gi + 1}.wav`);
    writeFileSync(takePath, buf);
    // take 是纯中间件（切句后的句 wav 才是产物）→ 登记，拼完即删
    if (ctx.scratch) ctx.scratch.push(takePath);
    const { pcm, sampleRate } = readWav(takePath);

    let words = [];
    if (opts.asr !== false) {
      try {
        words = await postTranscription(baseUrl, key, buf, `take-${gi + 1}.wav`);
      } catch (err) {
        // ASR 不可用不是致命错误：退回静音间隙切分，仍然是一条录音
        console.error(`[narrate] 第 ${gi + 1} 条录音的 ASR 失败（${(err && err.message) || err}）→ 改用静音间隙切句`);
      }
    }

    const split = splitTake({
      takePcm: pcm,
      sampleRate,
      sentences: g.segments.map((s) => ({ id: s.id, text: s.text })),
      words,
    });
    if (!split) throw new Error(`第 ${gi + 1} 条录音切不出句子边界`);

    for (const s of split) {
      const wavPath = join(outDir, `${s.id}.wav`);
      writeFileSync(wavPath, encodeWav(s.pcm, sampleRate));
      if (ctx.discardOnFallback) ctx.discardOnFallback.push(wavPath);
      const seg = g.segments.find((x) => x.id === s.id) || {};
      parts.push({ id: s.id, text: s.text, wavPath, pause: Number(seg.pause_after || 0) });
    }
    takes.push({
      index: gi + 1,
      sentences: g.segments.length,
      chars: g.chars,
      duration: Number((pcm.length / sampleRate).toFixed(3)),
      split: split[0].method,
      align_ratio: split[0].ratio === null || split[0].ratio === undefined
        ? null : Number(split[0].ratio.toFixed(3)),
    });
  }

  const res = assemble(ctx, parts, {
    voice_synthesis: {
      mode: 'one-take',
      takes,
      note: '整段一次合成：表达连续，音色不随句子重抽',
      ...(reasons.length ? { fallback_reason: reasons.join(' → '), fallback_reasons: reasons } : {}),
    },
  });
  const { normalization, narrationInfo } = alignTrackLoudness(ctx, res, 'one-take 路径不做逐句归一化');

  return {
    segments: res.timeline.length,
    total_duration: Number(res.cursor.toFixed(3)),
    narration_duration: Number(narrationInfo.duration.toFixed(3)),
    narration: res.narration,
    captions_json: res.captionsJson,
    captions_srt: res.captionsSrt,
    out_dir: outDir,
    voice_synthesis: {
      mode: 'one-take',
      takes,
      ...(reasons.length ? { fallback_reason: reasons.join(' → '), fallback_reasons: reasons } : {}),
    },
    voice_normalization: normalization,
  };
}

/** 逐句路径（最后兜底）：逐句独立合成 → 音色一致性归一化 → 拼停顿。 */
async function runPerSentence(ctx, reasons = []) {
  const { opts, segments, voice, outDir, engineOpts, baseUrl, key, ffmpeg } = ctx;
  const fallbackMeta = reasons.length
    ? { fallback_reason: reasons.join(' → '), fallback_reasons: reasons }
    : {};

  const parts = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const id = seg.id || `s${String(i + 1).padStart(3, '0')}`;
    const wavPath = join(outDir, `${id}.wav`);
    const buf = await postSpeech(baseUrl, key, {
      model: 'tts-1', voice, input: seg.text, response_format: 'wav', ...engineOpts,
    });
    writeFileSync(wavPath, buf);
    if (ctx.discardOnFallback) ctx.discardOnFallback.push(wavPath);
    parts.push({ id, text: seg.text, wavPath, pause: Number(seg.pause_after || 0) });
  }

  let normalization = null;
  if (opts.normalize !== false) {
    const rubberband = ffmpegHasFilter(ffmpeg, 'rubberband');
    const loudnorm = ffmpegHasFilter(ffmpeg, 'loudnorm');
    if (!rubberband) {
      console.error('[narrate] ffmpeg 缺 rubberband 滤镜 → 只做响度归一化，基频漂移改不了');
    }
    if (!loudnorm) {
      console.error('[narrate] ffmpeg 缺 loudnorm 滤镜 → 只做基频归一化，响度漂移改不了');
    }
    normalization = normalizeBatch(ffmpeg, parts.map((p) => ({ id: p.id, wavPath: p.wavPath })), {
      targetF0: opts.targetF0,
      targetLufs: opts.targetLufs,
      maxPitchRatio: opts.maxPitchRatio,
      rubberband,
      loudnorm,
    });
    const ratios = normalization.segments.map((s) => s.pitch_ratio);
    console.error('[narrate] 一致性归一化：',
      `目标基频 ${normalization.target_f0_hz} Hz / 目标响度 ${normalization.target_lufs} LUFS`,
      `移调系数 ${Math.min(...ratios).toFixed(3)}~${Math.max(...ratios).toFixed(3)}`,
      normalization.enabled ? '' : '（未实际应用任何处理：滤镜缺失或全部句失败）');
    const clamped = normalization.segments.filter((s) => s.pitch_clamped);
    if (clamped.length) {
      console.error('[narrate] 限幅打满（这几句离目标太远，收敛不到目标基频）：',
        clamped.map((s) => s.id).join(', '));
    }
  }

  const res = assemble(ctx, parts, {
    voice_synthesis: {
      mode: 'per-sentence',
      takes: [],
      note: '逐句独立合成（兜底路径）：每次调用重抽表达，靠事后归一化拉齐',
      ...fallbackMeta,
    },
    ...(normalization ? { voice_normalization: normalization } : {}),
  });

  return {
    segments: res.timeline.length,
    total_duration: Number(res.cursor.toFixed(3)),
    narration_duration: Number(res.narrationInfo.duration.toFixed(3)),
    narration: res.narration,
    captions_json: res.captionsJson,
    captions_srt: res.captionsSrt,
    out_dir: outDir,
    voice_synthesis: { mode: 'per-sentence', takes: [], ...fallbackMeta },
    voice_normalization: normalization
      ? {
        enabled: normalization.enabled,
        target_f0_hz: normalization.target_f0_hz,
        target_lufs: normalization.target_lufs,
        max_pitch_ratio: normalization.max_pitch_ratio,
        filters: normalization.filters,
        pitch_ratio_min: Math.min(...normalization.segments.map((s) => s.pitch_ratio)),
        pitch_ratio_max: Math.max(...normalization.segments.map((s) => s.pitch_ratio)),
        clamped: normalization.segments.filter((s) => s.pitch_clamped).map((s) => s.id),
        failed: normalization.segments.filter((s) => s.error).map((s) => s.id),
      }
      : { enabled: false },
  };
}

const MODE_LABEL = { ref: '参考音色法', take: '整段一条录音', sentence: '逐句合成' };

/**
 * 配音主入口。
 * 默认走「参考音色法」（每句带同一段锚点音频 + 精确转写）；
 * 失败时依次降级到「整段一条录音」与「逐句合成 + 归一化」，并如实记录降级原因。
 */
export async function narrate(opts) {
  const baseUrl = opts.baseUrl || 'http://127.0.0.1:3900';
  const key = opts.key;
  if (!key) throw new Error('缺少 VoiceStudio API key');
  const ffmpeg = resolveBin('ffmpeg', 'FFMPEG_BIN');
  const ffprobe = resolveBin('ffprobe', 'FFPROBE_BIN');
  if (!ffmpeg || !ffprobe) throw new Error('找不到 ffmpeg / ffprobe（装好放 PATH，或设 FFMPEG_BIN / FFPROBE_BIN）');

  const script = JSON.parse(readFileSync(opts.scriptPath, 'utf8'));
  const rawSegments = script.segments || [];
  if (!rawSegments.length) throw new Error('script 里没有 segments');
  const voice = opts.voice || script.voice;
  if (!voice) throw new Error('没指定音色：script.voice 或 --voice');

  const outDir = opts.outDir;

  const segments = rawSegments.map((s, i) => ({
    id: s.id || `s${String(i + 1).padStart(3, '0')}`,
    text: s.text,
    pause_after: Number(s.pause_after || 0),
  }));

  // 入口校验：**必须在写任何东西之前**挡住会互相覆盖 / 删除的名字
  assertSafeNames({ segments, opts, outDir });

  mkdirSync(outDir, { recursive: true });

  // 引擎旋钮透传：speed 固定语速、num_step 是模型的 documented 质量档（32）、
  // guidance_scale 收紧对音色 profile 的贴合度。都不给就沿用引擎默认。
  const engineOpts = {};
  for (const [flag, keyName] of [['speed', 'speed'], ['numStep', 'num_step'], ['guidanceScale', 'guidance_scale']]) {
    const v = opts[flag];
    if (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) {
      engineOpts[keyName] = Number(v);
    }
  }

  const ctx = {
    opts, script, segments, voice, outDir, engineOpts, baseUrl, key, ffmpeg, ffprobe,
    // 本次运行写下的中间件（拼完即删）；本次运行自己写的锚点文件（降级时清）；
    // 当前这一档写下的句音频（这一档失败降级时清）
    scratch: [],
    anchorFile: null,
    discardOnFallback: [],
  };

  // 显式 --voice-mode 优先；没给时沿用老开关：--no-take 退回逐句
  const mode = opts.voiceMode || (opts.take === false ? 'sentence' : 'ref');
  const VALID_MODES = ['ref', 'take', 'sentence'];
  if (!VALID_MODES.includes(mode)) {
    // 非法值必须报错，不能静默按 ref 跑 —— 静默换路径正是这个技能一直在防的事
    throw new Error(`未知的合成路径：${mode}（可用：${VALID_MODES.join(' | ')}）`);
  }
  const chain = mode === 'sentence' ? ['sentence']
    : mode === 'take' ? ['take', 'sentence']
      : ['ref', 'take', 'sentence'];

  let lastErr = null;
  // 每一次降级的原因都要留痕：根因不能被下一级的失败覆盖掉
  const reasons = [];
  for (let i = 0; i < chain.length; i++) {
    const m = chain[i];
    const next = chain[i + 1];
    // 每档开始时重置「本档产物登记」：只有这一档失败时才清它自己写的那些文件
    ctx.discardOnFallback = [];
    try {
      if (m === 'ref') {
        const res = await runRefAnchor(ctx);
        const a = res.voice_synthesis.anchor;
        console.error('[narrate] 参考音色法：',
          `锚点 ${a.source} ${a.chars}字/${a.duration == null ? '时长未知' : a.duration + 's'}`,
          a.ref_text_sent ? '带精确转写' : '未带转写',
          a.instruct_used ? '保留 profile instruct' : '无 instruct',
          `→ ${res.segments} 句`);
        return res;
      }
      if (m === 'take') {
        const res = await runOneTake(ctx, reasons);
        const takes = res.voice_synthesis.takes || [];
        console.error('[narrate] 整段一条录音：',
          `${takes.length} 条 take / ${res.segments} 句`,
          takes.map((t) => `#${t.index} ${t.chars}字 ${t.duration}s 切句=${t.split}`).join(' | '),
          reasons.length ? `（降级原因：${reasons.join(' → ')}）` : '');
        return res;
      }
      return await runPerSentence(ctx, reasons);
    } catch (err) {
      lastErr = err;
      const msg = String((err && err.message) || err);
      reasons.push(`${MODE_LABEL[m]}失败：${msg}`);
      // 降级时把这一档的残留清掉：失败尝试的锚点/半成品句音频不该混在最终产物里。
      // 只清**本次运行自己写的** —— 用户 --ref-audio 一个字节都不动
      for (const p of ctx.discardOnFallback || []) {
        try { unlinkSync(p); } catch { /* 没有就算了 */ }
      }
      ctx.discardOnFallback = [];
      if (m === 'ref' && ctx.anchorFile) {
        try { unlinkSync(ctx.anchorFile); } catch { /* 没有就算了 */ }
        ctx.anchorFile = null;
      }
      if (!next) {
        // 最后一档也挂了：把整条降级链写进错误里，别只留最后一环
        const detail = reasons.length ? `（降级链：${reasons.join(' → ')}）` : '';
        const e = new Error(`${msg}${detail}`);
        e.cause = err;
        throw e;
      }
      console.error(`[narrate] ${MODE_LABEL[m]}失败（${msg}）→ 回退到${MODE_LABEL[next]}`);
    }
  }
  throw lastErr;
}
