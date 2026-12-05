#!/usr/bin/env node
// teaching-video CLI —— 教学视频流水线。
//
// I/O 契约：stdout 只输出一行 JSON；日志走 stderr；成功退出 0、失败退出 1。
// 子命令：doctor | new | narrate | fonts | captions | check | render
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { loadEnv, traceKey, SKILL_DIR } from './lib/env.mjs';
import { nodeAtLeast, resolveHyperframes, runHyperframes } from './lib/hf.mjs';
import { ffmpegHasFilter } from './lib/audio.mjs';
import { syncCjkFonts } from './lib/fonts.mjs';
import { narrate, probeAudio, resolveBin } from './lib/narrate.mjs';
import { applyCaptions, applyPoints, LAYOUTS, newProject } from './lib/project.mjs';

loadEnv();

const log = (...a) => console.error('[my-hyperframes-video-skills]', ...a);

function reply(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(exitCode);
}

const SHORT_FLAGS = {
  o: 'output', f: 'fps', q: 'quality', c: 'composition', h: 'help',
  w: 'workers',
};

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      // 选项名里的连字符归一成下划线：--out-dir 与 --out_dir 是同一个选项
      const key = a.slice(2).replace(/-/g, '_');
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { args[key] = true; }
      else { args[key] = next; i++; }
    } else if (a.startsWith('-') && a.length === 2) {
      // 短选项：-o / -f / -q，与长选项同名归一
      const key = SHORT_FLAGS[a[1]] || a[1].replace(/-/g, '_');
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) { args[key] = true; }
      else { args[key] = next; i++; }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function voiceStudioKey() {
  const t = traceKey('OMNIVOICE_API_KEY');
  if (t.value) return t;
  // 本机惯用位置（技能自产私产，只记路径不记值）
  const fallback = join(process.env.USERPROFILE || '', '.agents', 'voicestudio-local.env');
  if (existsSync(fallback)) {
    const raw = readFileSync(fallback, 'utf8').replace(/^\uFEFF/, '');
    const m = raw.match(/^OMNIVOICE_API_KEY=(.+)$/m);
    if (m) return { key: 'OMNIVOICE_API_KEY', value: m[1].trim(), source: 'local_env', path: fallback };
  }
  return t;
}

async function vsGet(baseUrl, key, path) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!res.ok) throw new Error(`VoiceStudio HTTP ${res.status} ${path}`);
  return res.json();
}

// ── 子命令 ───────────────────────────────────────────────────────────────

async function cmdDoctor() {
  const report = { node: {}, hyperframes: {}, ffmpeg: {}, voicestudio: {}, chrome: {} };

  const cur = process.versions.node;
  report.node = { version: cur, ok: nodeAtLeast(cur), required: '>=22.19.0' };

  const hf = resolveHyperframes();
  report.hyperframes = hf.ok
    ? { ok: true, cmd: hf.cmd, source: hf.source, node_version: hf.nodeVersion }
    : { ok: false, reason: hf.reason };

  const ff = resolveBin('ffmpeg', 'FFMPEG_BIN');
  const fp = resolveBin('ffprobe', 'FFPROBE_BIN');
  report.ffmpeg = { ffmpeg: ff, ffprobe: fp, ok: Boolean(ff && fp) };
  // 音色归一化依赖这两个滤镜：缺 rubberband 只能修响度，缺 loudnorm 只能修基频
  if (ff) {
    report.ffmpeg.filters = {
      rubberband: ffmpegHasFilter(ff, 'rubberband'),
      loudnorm: ffmpegHasFilter(ff, 'loudnorm'),
    };
    report.ffmpeg.note = report.ffmpeg.filters.rubberband && report.ffmpeg.filters.loudnorm
      ? null
      : '缺滤镜 → 音色归一化会降级（rubberband 修基频 / loudnorm 修响度）';
  }

  // 系统 Chrome 的常见安装位置随 ProgramFiles 走，不写死盘符
  const pf = process.env.ProgramFiles || process.env['ProgramFiles(x86)'] || '';
  const chromeCandidates = [
    process.env.HYPERFRAMES_BROWSER_PATH,
    pf && join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  report.chrome = {
    system: chromeCandidates.find((p) => existsSync(p)) || null,
    note: '不设则用 hyperframes 自带浏览器（确定性更好）；系统 Chrome 只省一次下载',
  };

  const baseUrl = process.env.VOICESTUDIO_URL || 'http://127.0.0.1:3900';
  const keyInfo = voiceStudioKey();
  if (!keyInfo.value) {
    report.voicestudio = { ok: false, reason: '找不到 OMNIVOICE_API_KEY（系统环境变量 / .agents/.env / ~/.agents/voicestudio-local.env）' };
  } else {
    try {
      const health = await vsGet(baseUrl, keyInfo.value, '/health');
      const models = await vsGet(baseUrl, keyInfo.value, '/v1/models');
      const tts = (models.data || models.models || []).filter(
        (m) => m.role === 'TTS' || /tts|speech/i.test(m.id || '')
      );
      const installed = tts.filter((m) => {
        const acc = m.license_acceptance || m.license_acceptance_state;
        return !acc || acc.state === 'accepted' || acc.accepted === true;
      });
      const voices = await vsGet(baseUrl, keyInfo.value, '/v1/audio/voices');
      report.voicestudio = {
        ok: true,
        url: baseUrl,
        device: health.device,
        engine: health.engine,
        key_source: keyInfo.source,
        tts_ready: installed.length > 0,
        tts_note: installed.length ? null : 'TTS 模型许可未接受，需用户本人在设置页确认（agent 不得代点）',
        voices: (voices.data || voices.voices || []).map((v) => ({
          id: v.id, name: v.name, language: v.language, kind: v.kind,
        })),
      };
    } catch (e) {
      report.voicestudio = { ok: false, reason: String(e.message || e) };
    }
  }

  const blocking = [];
  if (!report.node.ok && !report.hyperframes.ok) blocking.push('Node < 22.19 且找不到可用 hyperframes');
  if (!report.hyperframes.ok) blocking.push('hyperframes CLI 不可用');
  if (!report.ffmpeg.ok) blocking.push('ffmpeg / ffprobe 缺失');
  report.ready = blocking.length === 0;
  report.blocking = blocking;

  log('体检完成：', JSON.stringify({ ready: report.ready, blocking }));
  return { ok: true, data: report };
}

async function cmdNew(args) {
  // 位置参数是 argv.slice(1) 之后的第一个 —— 写成 args._[1] 会静默落到当前目录
  const raw = args._[0] || args.dir;
  if (!raw || raw === true) {
    throw new Error('用法：new <工程目录> [--aspect landscape|portrait|square]');
  }
  const dir = resolve(String(raw));
  const aspect = args.aspect || 'landscape';
  if (!LAYOUTS[aspect]) throw new Error(`未知画幅 ${aspect}，可选：${Object.keys(LAYOUTS).join(' / ')}`);

  // 防呆：往非本技能生成的目录里写会覆盖别人的文件，必须显式 --force
  if (existsSync(dir) && !args.force) {
    const entries = readdirSync(dir);
    const generated = new Set(['assets', 'compositions', 'renders', 'hyperframes.json',
      'index.html', 'meta.json', 'package.json']);
    const looksLikeProject = existsSync(join(dir, 'hyperframes.json'))
      || entries.every((e) => generated.has(e));
    if (entries.length && !looksLikeProject) {
      throw new Error(`目标目录非空且不是本技能生成的工程：${dir}。确认要覆盖请加 --force`);
    }
  }

  let captions = null;
  if (args.captions) {
    const p = resolve(args.captions);
    if (!existsSync(p)) throw new Error(`找不到 captions 文件：${p}`);
    captions = JSON.parse(readFileSync(p, 'utf8'));
  }
  let script = null;
  if (args.script) {
    const p = resolve(args.script);
    if (!existsSync(p)) throw new Error(`找不到 script 文件：${p}`);
    script = JSON.parse(readFileSync(p, 'utf8'));
  }
  const points = typeof args.points === 'string'
    ? args.points.split('|').map((s) => s.trim()).filter(Boolean)
    : null;

  const result = newProject({
    dir, aspect, captions, script, points,
    title: typeof args.title === 'string' ? args.title : undefined,
    eyebrow: typeof args.eyebrow === 'string' ? args.eyebrow : undefined,
    duration: args.duration ? Number(args.duration) : undefined,
  });
  log('已生成工程：', result.dir);
  return { ok: true, data: result };
}

async function cmdPoints(args) {
  if (!args.project || !args.captions) {
    throw new Error('用法：points --project <工程目录> --captions captions.json [--script script.json]');
  }
  const projectDir = resolve(args.project);
  const captions = JSON.parse(readFileSync(resolve(args.captions), 'utf8'));
  let script = null;
  if (args.script) script = JSON.parse(readFileSync(resolve(args.script), 'utf8'));
  const layout = LAYOUTS[args.aspect || 'landscape'] || LAYOUTS.landscape;
  const result = applyPoints(projectDir, captions, script, layout);
  log('要点子合成已重写：', result.points_file);
  return { ok: true, data: result };
}

async function cmdNarrate(args) {
  if (!args.script || !args.out_dir) {
    throw new Error('用法：narrate --script script.json --out-dir <工程>/assets/audio [--voice profile_id] [--voice-mode ref|take|sentence] [--no-normalize]');
  }
  const keyInfo = voiceStudioKey();
  if (!keyInfo.value) {
    throw new Error('找不到 OMNIVOICE_API_KEY：在系统环境变量、<项目根>/.agents/.env 或 ~/.agents/voicestudio-local.env 配置');
  }
  const result = await narrate({
    scriptPath: resolve(args.script),
    outDir: resolve(args.out_dir),
    voice: typeof args.voice === 'string' ? args.voice : undefined,
    baseUrl: process.env.VOICESTUDIO_URL || 'http://127.0.0.1:3900',
    key: keyInfo.value,
    // 默认走「参考音色法」：每句都带同一段锚点音频 + 精确转写，说话人由锚点钉死。
    // 失败时依次降级到「整段一条录音」与「逐句 + 归一化」，captions.json 里如实记录走了哪条路。
    voiceMode: typeof args.voice_mode === 'string' ? args.voice_mode : undefined,
    anchorChars: typeof args.anchor_chars === 'string' ? Number(args.anchor_chars) : undefined,
    anchorText: typeof args.anchor_text === 'string' ? args.anchor_text : undefined,
    refAudio: typeof args.ref_audio === 'string' ? resolve(args.ref_audio) : undefined,
    refText: typeof args.ref_text === 'string' ? args.ref_text : undefined,
    take: args.no_take ? false : true,
    takeChars: typeof args.take_chars === 'string' ? Number(args.take_chars) : undefined,
    asr: args.no_asr ? false : true,
    // 归一化默认开：逐句独立合成会让基频与响度一路漂，耳朵听成「每句话换个人」
    normalize: args.no_normalize ? false : true,
    targetF0: typeof args.target_f0 === 'string' ? Number(args.target_f0) : undefined,
    targetLufs: typeof args.target_lufs === 'string' ? Number(args.target_lufs) : undefined,
    maxPitchRatio: typeof args.max_pitch_ratio === 'string' ? Number(args.max_pitch_ratio) : undefined,
    speed: typeof args.speed === 'string' ? Number(args.speed) : undefined,
    numStep: typeof args.num_step === 'string' ? Number(args.num_step) : undefined,
    guidanceScale: typeof args.guidance_scale === 'string' ? Number(args.guidance_scale) : undefined,
  });
  const vn = result.voice_normalization;
  const vs = result.voice_synthesis || {};
  const modeNote = vs.mode === 'ref-anchor'
    ? `（参考音色法：锚点 ${vs.anchor.source} ${vs.anchor.chars}字/${vs.anchor.duration == null ? '时长未知' : vs.anchor.duration + 's'}，${vs.anchor.ref_text_sent ? '带精确转写' : '未带转写'}）`
    : vs.mode === 'one-take'
      ? `（整段一条录音：${(vs.takes || []).length} 条 take，表达连续${vs.fallback_reason ? '，降级原因：' + vs.fallback_reason : ''}）`
      : `（逐句独立合成${vs.fallback_reason ? '，原因：' + vs.fallback_reason : ''}）`;
  log('配音完成：', `${result.segments} 句 / ${result.total_duration}s`, modeNote,
    vn && vn.enabled && vn.scope !== 'track'
      ? `（音色已归一：目标基频 ${vn.target_f0_hz} Hz / ${vn.target_lufs} LUFS）`
      : (vn && vn.enabled ? `（整条音轨响度对齐 ${vn.lufs_after} LUFS）` : '（未做音色归一）'));
  return { ok: true, data: result };
}

async function cmdFonts(args) {
  if (!args.project) throw new Error('用法：fonts --project <工程目录> [--weight 400,700]');
  const result = await syncCjkFonts(resolve(args.project), {
    weights: typeof args.weight === 'string' ? args.weight : '400,700',
  });
  log('字体分片就绪：', `${result.faces} 面 / ${(result.total_bytes / 1048576).toFixed(1)}MB`);
  return { ok: true, data: result };
}

async function cmdCaptions(args) {
  if (!args.captions || !args.project) {
    throw new Error('用法：captions --captions captions.json --project <工程目录> [--aspect landscape]');
  }
  const projectDir = resolve(args.project);
  const captions = JSON.parse(readFileSync(resolve(args.captions), 'utf8'));
  const aspect = args.aspect || 'landscape';
  const layout = LAYOUTS[aspect] || LAYOUTS.landscape;
  const result = applyCaptions(projectDir, captions, layout);
  log('字幕子合成已重写：', result.caption_file);
  return { ok: true, data: result };
}

async function cmdCheck(args) {
  if (!args.project) throw new Error('用法：check --project <工程目录>');
  const projectDir = resolve(args.project);
  const hf = resolveHyperframes();
  if (!hf.ok) throw new Error(hf.reason);
  const res = runHyperframes(hf, ['check', projectDir], projectDir);
  const out = `${res.stdout}\n${res.stderr}`;
  const errors = (out.match(/(\d+) error\(s\)/g) || []).map((s) => Number(s.match(/\d+/)[0]));
  const warnings = (out.match(/(\d+) warning\(s\)/g) || []).map((s) => Number(s.match(/\d+/)[0]));
  const reportMatch = out.match(/Report:\s*(.+)/);
  const passed = /Check passed/.test(out);
  log(res.status === 0 ? '检查通过' : '检查未通过');
  return {
    ok: true,
    data: {
      passed,
      status: res.status,
      max_errors: errors.length ? Math.max(...errors) : 0,
      max_warnings: warnings.length ? Math.max(...warnings) : 0,
      report: reportMatch ? reportMatch[1].trim() : null,
      spawn_error: res.error,
      tail: (out + (res.error ? `\n${res.error}` : '')).split(/\r?\n/).slice(-40).join('\n'),
    },
  };
}

async function cmdRender(args) {
  if (!args.project) throw new Error('用法：render --project <工程目录> [-o out.mp4] [--fps 30] [--quality draft|looks|delivery]');
  const projectDir = resolve(args.project);
  const hf = resolveHyperframes();
  if (!hf.ok) throw new Error(hf.reason);
  const cliArgs = ['render', projectDir];
  if (typeof args.output === 'string') cliArgs.push('-o', resolve(args.output));
  if (args.fps) cliArgs.push('-f', String(args.fps));
  if (args.quality) cliArgs.push('-q', String(args.quality));
  const res = runHyperframes(hf, cliArgs, projectDir);
  const out = `${res.stdout}\n${res.stderr}`;
  const done = out.match(/◇\s+(.+?\.(?:mp4|webm|mov|gif))/);
  const sizeMatch = out.match(/([\d.]+\s*[KMG]?B)\s*·\s*([\d.]+s video)/);
  log(res.status === 0 ? '渲染完成' : '渲染失败');
  return {
    ok: true,
    data: {
      status: res.status,
      output: done ? done[1].trim() : null,
      size: sizeMatch ? sizeMatch[1] : null,
      duration: sizeMatch ? sizeMatch[2] : null,
      spawn_error: res.error,
      tail: (out + (res.error ? `\n${res.error}` : '')).split(/\r?\n/).slice(-25).join('\n'),
    },
  };
}

function usage() {
  return [
    'teaching-video —— 教学脚本 → 中文配音 → 字幕轨 → HTML 合成 → MP4',
    '',
    '用法：node scripts/run.mjs <子命令> [选项]',
    '',
    '  doctor                                  体检：node / hyperframes / ffmpeg / VoiceStudio',
    '  new <dir> [--aspect landscape|portrait|square] [--script script.json]',
    '         [--captions captions.json] [--title T] [--eyebrow E] [--points "a|b|c"]',
    '                                         生成工程骨架（index.html + compositions/ + assets/）',
    '  narrate --script script.json --out-dir <dir> [--voice id]',
    '         [--voice-mode ref|take|sentence] [--anchor-chars N] [--anchor-text T]',
    '         [--ref-audio file.wav] [--ref-text T] [--no-take] [--take-chars N] [--no-asr]',
    '         [--no-normalize] [--target-f0 Hz] [--target-lufs N] [--max-pitch-ratio R]',
    '         [--speed N] [--num-step N] [--guidance-scale N]',
    '                                         默认参考音色法：每句都带同一段锚点音频 + 精确转写，',
    '                                         说话人由锚点钉死，句界天然精确（不需要 ASR 切句）',
    '                                         --voice-mode take 整段一条录音（句界靠 ASR 对齐切出）',
    '                                         --voice-mode sentence 逐句合成 + 基频/响度归一化',
    '                                         --anchor-chars N 锚点目标字数（默认 50，约 8.9s）',
    '                                         --ref-audio/--ref-text 直接指定参考音频与它的转写',
    '                                         （参考音频不能放在输出目录里：那是产物目录，会被覆盖）',
    '                                         参考音色配音（默认），产出 narration.wav + captions.json + captions.srt',
    '                                         失败自动降级，降级原因写进 captions.json 的 fallback_reason',
    '  fonts --project <dir> [--weight 400,700]',
    '                                         按工程实际字符拉中文字体分片 + 生成 @font-face',
    '  captions --captions captions.json --project <dir> [--aspect X]',
    '                                         由 captions.json 重写字幕子合成 + 同步音轨时长',
    '  points --project <dir> --captions captions.json [--script script.json]',
    '                                         由脚本的 point 文案 + 时间轴重写要点子合成',
    '  check --project <dir>                   跑 hyperframes 完整闸门（lint+运行时+布局+对比度）',
    '  render --project <dir> [-o out.mp4] [--fps 30] [--quality draft|looks|delivery]',
    '                                         渲染出片',
  ].join('\n');
}

// ── 入口 ─────────────────────────────────────────────────────────────────

const COMMANDS = {
  doctor: cmdDoctor,
  new: cmdNew,
  narrate: cmdNarrate,
  fonts: cmdFonts,
  captions: cmdCaptions,
  points: cmdPoints,
  check: cmdCheck,
  render: cmdRender,
};

const argv = process.argv.slice(2);
const cmd = argv[0];

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.error(usage());
  reply({ ok: true, data: { usage: usage().split('\n') } });
}

const handler = COMMANDS[cmd];
if (!handler) {
  console.error(usage());
  reply({ ok: false, error: `未知子命令：${cmd}。可用：${Object.keys(COMMANDS).join(', ')}` }, 1);
}

const args = parseArgs(argv.slice(1));
try {
  const out = await handler(args);
  reply(out);
} catch (err) {
  log('失败：', err && err.stack ? err.stack : String(err));
  reply({ ok: false, error: (err && err.message) || String(err) }, 1);
}
