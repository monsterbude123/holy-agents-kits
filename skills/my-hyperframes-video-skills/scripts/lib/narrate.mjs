// 逐句配音 + 字幕时间轴。
//
// 核心做法：**每句独立合成**，句子时长由合成结果直接给出，字幕时间戳由此推导，
// 不靠 ASR 反推 —— 反推会引入漂移，且中文 ASR 的分段边界与字幕句边界不重合。
//
// 关键坑：pause_after 是「句间停顿」，必须真的写进音频。
// 只把各句音频首尾相接（无静音）会让总音轨比时间轴短，
// 音轨被渲染器按 media 长度截断，字幕与配音整体错位（本机实测 8.47s 时间轴 vs 7.27s 音轨）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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
 * 逐句合成 → 拼接（含句间静音）→ 输出 narration.wav / captions.json / captions.srt
 */
export async function narrate(opts) {
  const baseUrl = opts.baseUrl || 'http://127.0.0.1:3900';
  const key = opts.key;
  if (!key) throw new Error('缺少 VoiceStudio API key');
  const ffmpeg = resolveBin('ffmpeg', 'FFMPEG_BIN');
  const ffprobe = resolveBin('ffprobe', 'FFPROBE_BIN');
  if (!ffmpeg || !ffprobe) throw new Error('找不到 ffmpeg / ffprobe（装好放 PATH，或设 FFMPEG_BIN / FFPROBE_BIN）');

  const script = JSON.parse(readFileSync(opts.scriptPath, 'utf8'));
  const segments = script.segments || [];
  if (!segments.length) throw new Error('script 里没有 segments');
  const voice = opts.voice || script.voice;
  if (!voice) throw new Error('没指定音色：script.voice 或 --voice');

  const outDir = opts.outDir;
  mkdirSync(outDir, { recursive: true });

  const timeline = [];
  const concatFiles = [];
  let cursor = 0;
  let firstFormat = null;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const id = seg.id || `s${String(i + 1).padStart(3, '0')}`;
    const wavPath = join(outDir, `${id}.wav`);
    const buf = await postSpeech(baseUrl, key, {
      model: 'tts-1', voice, input: seg.text, response_format: 'wav',
    });
    writeFileSync(wavPath, buf);

    const info = probeAudio(ffprobe, wavPath);
    if (!firstFormat) firstFormat = info;
    const start = cursor;
    const end = start + info.duration;
    timeline.push({
      id, text: seg.text,
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      duration: Number(info.duration.toFixed(3)),
      audio: `${id}.wav`,
    });
    concatFiles.push(wavPath);
    cursor = end;

    const pause = Number(seg.pause_after || 0);
    if (pause > 0) {
      const silPath = join(outDir, `_silence-${id}.wav`);
      execFileSync(ffmpeg, [
        '-y', '-f', 'lavfi',
        '-i', `anullsrc=r=${firstFormat.sample_rate}:cl=${firstFormat.channels}`,
        '-t', String(pause), '-c:a', 'pcm_s16le', silPath,
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      concatFiles.push(silPath);
      cursor += pause;
    }
  }

  const listPath = join(outDir, '_concat.txt');
  writeFileSync(listPath, concatFiles.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8');
  const narration = join(outDir, 'narration.wav');
  execFileSync(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', narration],
    { stdio: ['ignore', 'ignore', 'pipe'] });

  const narrationInfo = probeAudio(ffprobe, narration);

  const captionsJson = join(outDir, 'captions.json');
  writeFileSync(captionsJson, JSON.stringify({
    voice,
    total_duration: Number(cursor.toFixed(3)),
    narration_duration: Number(narrationInfo.duration.toFixed(3)),
    segments: timeline,
  }, null, 2), 'utf8');

  const captionsSrt = join(outDir, 'captions.srt');
  writeFileSync(captionsSrt, timeline.map((s, i) =>
    `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`
  ).join('\n'), 'utf8');

  return {
    segments: timeline.length,
    total_duration: Number(cursor.toFixed(3)),
    narration_duration: Number(narrationInfo.duration.toFixed(3)),
    narration, captions_json: captionsJson, captions_srt: captionsSrt,
    out_dir: outDir,
  };
}
