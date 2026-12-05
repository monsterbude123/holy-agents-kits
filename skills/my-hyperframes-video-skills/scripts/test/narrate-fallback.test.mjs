// 配音主流程（narrate.mjs）的机器判定 —— stub 掉 fetch，零 GPU、零网络。
//
// 守住的正是「降级链诚实性」这条最容易破、而此前**完全没有测试**的契约：
//   ① mode 必须与实际走的路径一致（不许「实际降级但元数据写 ref-anchor」）
//   ② 每一次降级都要写明原因，且**根因不能被下一级覆盖**
//   ③ 锚点超上游 20s 上限时，/generate 请求里不能带 ref_text（带了上游 400）
//   ④ total_duration === narration_duration（时间轴与音轨一致）
//   ⑤ 句间停顿真的进了音轨
//   ⑥ 产物里不留本机绝对路径、拼接中间件、失败尝试的残留
//
// 依赖 ffmpeg 的用例在 ffmpeg 缺失时显式 skip —— 不静默通过。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { narrate, probeAudio, resolveBin } from '../lib/narrate.mjs';
import { encodeWav } from '../lib/audio.mjs';

const FFMPEG = resolveBin('ffmpeg', 'FFMPEG_BIN');
const FFPROBE = resolveBin('ffprobe', 'FFPROBE_BIN');
const HAVE_FFMPEG = Boolean(FFMPEG && FFPROBE);
const SKIP_FFMPEG = HAVE_FFMPEG ? false : '本机没有 ffmpeg，用例跳过';
// 路径大小写是否等价：Linux 上大小写不同就是两个目录，那条断言不成立
const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';
const SKIP_CASE_INSENSITIVE = CASE_INSENSITIVE ? false : '本机文件系统区分大小写，用例跳过';
const RATE = 24000;

const SCRIPT = {
  voice: 'test-voice',
  segments: [
    { id: 's1', text: '第一句用来测试配音流程。', pause_after: 0.4 },
    { id: 's2', text: '第二句也在这里。', pause_after: 0.6 },
    { id: 's3', text: '第三句收尾。', pause_after: 0 },
  ],
};
const PAUSE_SUM = 1.0;

/** 连续正弦（没有静音间隙 —— 用来逼 one-take 的间隙降级也切不出来）。 */
function tonePcm(seconds, f0 = 150) {
  const n = Math.round(RATE * seconds);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = Math.round(Math.sin((2 * Math.PI * f0 * i) / RATE) * 8000);
  return pcm;
}

function wavBuf(seconds, f0 = 150) {
  return encodeWav(tonePcm(seconds, f0), RATE);
}

function jsonRes(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(obj),
    json: async () => obj,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function wavRes(buf) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'audio/wav' },
    text: async () => Buffer.from(buf).toString('utf8'),
    json: async () => ({}),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

function errRes(status, body) {
  return {
    ok: false,
    status,
    headers: { get: () => 'application/json' },
    text: async () => body,
    json: async () => ({}),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

/**
 * 可配置的 fetch stub。
 *
 * ⚠️ 时长默认**故意用带小数尾巴的值**（1.234567）：断言「stdout 时长取整到毫秒」
 * 只在数值本身不是整数时才咬得住 —— 整数累加出来的浮点误差恰好为 0，
 * 取整与否输出完全一样，断言就成了空断言（这坑真踩过一次：
 * 变异测试把 per-sentence 路径的取整删掉，stub 下竟然全绿）。
 * cfg:
 *   speechSeconds   兼容口合成时长（锚点与 take 都用它）
 *   sentenceSeconds /generate 每句时长
 *   generateStatus  /generate 的 HTTP 状态（≠200 即失败，用来逼降级）
 *   asrGarbage      ASR 返回对不上的词（对齐一致率低 → 不信任 → 走间隙降级）
 *   asrFail         ASR 直接不可用（用来逼出「没有转写可用」那档）
 *   instruct        /profiles/{id} 返回的 instruct
 */
function makeStub(cfg) {
  const seen = { generate: [], speech: [], asr: 0 };
  const speechSeconds = cfg.speechSeconds === undefined ? 1.234567 : cfg.speechSeconds;
  const handler = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/profiles/')) {
      return jsonRes({ id: 'test-voice', instruct: cfg.instruct === undefined ? 'male, young adult' : cfg.instruct });
    }
    if (u.includes('/v1/audio/transcriptions')) {
      seen.asr++;
      if (cfg.asrFail) return errRes(500, 'asr unavailable');
      const last = seen.speech[seen.speech.length - 1];
      if (!last) return jsonRes({ words: [] });
      if (cfg.asrGarbage) return jsonRes({ words: [{ word: '嗯', start: 0, end: 0.01 }] });
      const chars = [...last.text].filter((c) => !/\s/.test(c));
      const step = last.seconds / Math.max(1, chars.length);
      return jsonRes({
        words: chars.map((c, i) => ({ word: c, start: i * step, end: (i + 1) * step })),
      });
    }
    if (u.endsWith('/generate')) {
      const form = opts.body;
      const refText = form.get('ref_text');
      const refAudio = form.get('ref_audio');
      seen.generate.push({
        text: form.get('text'),
        has_ref_text: form.has('ref_text'),
        ref_text: refText === null ? null : String(refText),
        ref_audio_name: refAudio ? refAudio.name : null,
        ref_audio_size: refAudio ? refAudio.size : 0,
        instruct: form.get('instruct') === null ? null : String(form.get('instruct')),
      });
      if (cfg.generateStatus && cfg.generateStatus !== 200) {
        return errRes(cfg.generateStatus, JSON.stringify({ error: 'clone_ref_too_long' }));
      }
      return wavRes(wavBuf(cfg.sentenceSeconds === undefined ? 1.234567 : cfg.sentenceSeconds));
    }
    if (u.endsWith('/v1/audio/speech')) {
      const body = JSON.parse(opts.body);
      seen.speech.push({ text: body.input, seconds: speechSeconds });
      return wavRes(wavBuf(speechSeconds));
    }
    return errRes(404, 'not found');
  };
  return { handler, seen };
}

function workDir(tag) {
  const dir = join(tmpdir(), `hyperframes-narrate-${tag}-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 跑一次 narrate，stub 期间不碰网络。 */
async function runNarrate(tag, cfg, extraOpts = {}) {
  const dir = workDir(tag);
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  const { handler, seen } = makeStub(cfg);
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    const res = await narrate({
      scriptPath,
      outDir,
      key: 'stub-key',
      baseUrl: 'http://stub.local',
      voice: 'test-voice',
      ...extraOpts,
    });
    const captions = JSON.parse(readFileSync(res.captions_json, 'utf8'));
    // 目录在 finally 里就被删了，所以独立复量音轨必须在这里做
    const realNarration = probeAudio(FFPROBE, res.narration);
    const files = readdirSync(outDir);
    return { dir, outDir, res, captions, seen, realNarration, files };
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('默认路径是参考音色法：每句都带锚点音频 + 精确转写 + profile 的 instruct', { skip: SKIP_FFMPEG }, async () => {
  const { res, captions, seen, files } = await runNarrate('ref', { speechSeconds: 1.234567 });
  assert.equal(captions.voice_synthesis.mode, 'ref-anchor');
  assert.equal(captions.voice_synthesis.anchor.ref_text_sent, true);
  assert.equal(captions.voice_synthesis.anchor.ref_text_source, 'script');
  assert.equal(captions.voice_synthesis.anchor.instruct_used, true);
  assert.equal(seen.generate.length, SCRIPT.segments.length, '每句一次 /generate 调用');
  for (const g of seen.generate) {
    assert.equal(g.has_ref_text, true, '每句都要带 ref_text');
    assert.ok(g.ref_text && g.ref_text.length > 0, 'ref_text 不能是空串');
    assert.ok(g.ref_audio_size > 1000, '每句都要带锚点音频');
    assert.equal(g.ref_audio_name, 'anchor.wav');
    assert.equal(g.instruct, 'male, young adult', 'instruct 必须来自 profile');
  }
  assert.equal(captions.voice_synthesis.anchor.path, '_ref-anchor.wav', '只写文件名，不写绝对路径');
  assert.ok(files.includes(captions.voice_synthesis.anchor.path),
    'anchor.path 指的文件必须真的存在（不能指向一个被句音频覆盖掉的同名文件）');
});

test('时间轴与音轨一致，句间停顿真的进了音轨', { skip: SKIP_FFMPEG }, async () => {
  const { res, captions, realNarration } = await runNarrate('timeline', { speechSeconds: 1.234567 });
  const speech = captions.segments.reduce((n, s) => n + s.duration, 0);
  assert.ok(
    Math.abs(captions.total_duration - (speech + PAUSE_SUM)) < 0.02,
    `总时长 ${captions.total_duration} 应等于语音 ${speech.toFixed(3)} + 停顿 ${PAUSE_SUM}`,
  );
  assert.ok(Math.abs(captions.total_duration - captions.narration_duration) < 0.005,
    'total_duration 必须等于 narration_duration');
  // 独立复量音轨文件本身，不看 narrate 自己报的数字
  assert.ok(Math.abs(realNarration.duration - captions.total_duration) < 0.05,
    `实际音轨 ${realNarration.duration}s 与时间轴 ${captions.total_duration}s 不符`);
  assert.equal(res.total_duration, Number(res.total_duration.toFixed(3)), 'stdout 的时长要取整到毫秒');
});

test('参考音色法失败 → 降级到一条录音，mode 如实变化且写明原因', { skip: SKIP_FFMPEG }, async () => {
  const { captions, seen } = await runNarrate('fallback-take', { generateStatus: 400, speechSeconds: 1.234567 });
  assert.equal(captions.voice_synthesis.mode, 'one-take', 'mode 必须如实反映实际路径');
  assert.ok(captions.voice_synthesis.fallback_reason, '降级必须写明原因');
  assert.match(captions.voice_synthesis.fallback_reason, /参考音色法失败/, '原因里要能看出是哪一档挂的');
  assert.equal(captions.voice_synthesis.fallback_reasons.length, 1);
  assert.ok(seen.generate.length > 0, '确实先试过参考音色法');
  assert.ok(seen.asr > 0, '降级到一条录音后要走 ASR 对齐');
});

test('连续降级时根因不被覆盖：两条原因都在', { skip: SKIP_FFMPEG }, async () => {
  // /generate 全败（→ one-take），ASR 又对不上（→ 间隙切分），而音频没有静音间隙 → 切不出边界 → 逐句
  const { captions, res, files } = await runNarrate('fallback-all', { generateStatus: 400, asrGarbage: true, speechSeconds: 1.234567 });
  assert.equal(captions.voice_synthesis.mode, 'per-sentence');
  const reasons = captions.voice_synthesis.fallback_reasons;
  assert.equal(reasons.length, 2, `应有两级降级原因，实际 ${JSON.stringify(reasons)}`);
  assert.match(reasons[0], /参考音色法失败/);
  assert.match(reasons[1], /整段一条录音失败/);
  assert.ok(captions.voice_synthesis.fallback_reason.includes('参考音色法失败'),
    '最初的根因不能被最后一环覆盖掉');
  // 兜底路径的 stdout 时长也必须取整 —— 否则 stdout 与 captions.json 精度不一致
  assert.equal(res.total_duration, Number(res.total_duration.toFixed(3)), 'per-sentence 路径的 stdout 时长也要取整到毫秒');
  assert.equal(res.narration_duration, Number(res.narration_duration.toFixed(3)), 'per-sentence 路径的 stdout 音轨时长也要取整到毫秒');
  assert.equal(res.total_duration, captions.total_duration, 'stdout 与 captions.json 的总时长必须一致');
  assert.equal(res.narration_duration, captions.narration_duration, 'stdout 与 captions.json 的音轨时长必须一致');
  // 产物目录必须是**精确集合**：多一个文件都是中间件或残留，少一个文件都是坏产物
  const expected = new Set(['s1.wav', 's2.wav', 's3.wav', 'narration.wav', 'captions.json', 'captions.srt']);
  const extra = files.filter((f) => !expected.has(f));
  const missing = [...expected].filter((f) => !files.includes(f));
  assert.deepEqual(extra, [], `产物目录里不该有多余文件：${JSON.stringify(extra)}`);
  assert.deepEqual(missing, [], `产物目录里不该缺文件：${JSON.stringify(missing)}`);
});

test('锚点超上游 20s 上限时不能带 ref_text，且元数据不说谎', { skip: SKIP_FFMPEG }, async () => {
  const { captions, seen } = await runNarrate('toolong', { speechSeconds: 21 });
  assert.ok(captions.voice_synthesis.anchor.duration > 20, '锚点确实超了 20s');
  assert.equal(captions.voice_synthesis.anchor.ref_text_sent, false);
  assert.equal(captions.voice_synthesis.anchor.ref_text_source, 'none', '没发转写就不能写成 script');
  assert.equal(captions.voice_synthesis.anchor.ref_text_omitted_reason, 'over_limit', '成因就是「超过上游 20s 上限」');
  assert.match(captions.voice_synthesis.note, /20s 上限/, 'note 要说清是超上限');
  assert.doesNotMatch(captions.voice_synthesis.note, /精确转写/, 'note 不能宣称带了精确转写');
  for (const g of seen.generate) {
    assert.equal(g.has_ref_text, false, '超 20s 的锚点带 ref_text 会被上游 400');
    assert.ok(g.ref_audio_size > 1000, '仍然要带锚点音频');
  }
});

test('产物里不留绝对路径、拼接中间件与失败尝试的残留', { skip: SKIP_FFMPEG }, async () => {
  const dir = workDir('clean');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  const { handler } = makeStub({ generateStatus: 400, speechSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await narrate({ scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local', voice: 'test-voice' });
    const files = readdirSync(outDir);
    const raw = readFileSync(join(outDir, 'captions.json'), 'utf8');
    assert.doesNotMatch(raw, /[A-Za-z]:\\\\/, 'captions.json 不能含盘符绝对路径');
    assert.ok(!files.includes('_concat.txt'), '拼接清单是中间件，不该留在工程目录');
    assert.ok(!files.some((f) => f.startsWith('_silence-')), '停顿静音片段是中间件');
    assert.ok(!files.some((f) => f.startsWith('_take-')), '整段录音的 take 是中间件，切句后就不该留');
    assert.ok(!files.includes('_ref-anchor.wav'), '降级后失败尝试的锚点不该留在最终产物里');
    assert.ok(files.includes('narration.wav') && files.includes('captions.json'));
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('参考音频通过 symlink 指向输出目录时也要拦住', { skip: SKIP_FFMPEG }, async () => {
  // 词法路径不同、物理路径相同 —— 只比词法路径会被绕过：
  // 工具写 outDir/narration.wav 实际写到用户真实目录里的那个文件
  const dir = workDir('symlink');
  const scriptPath = join(dir, 'script.json');
  const realDir = join(dir, 'real');
  const linkDir = join(dir, 'link');
  mkdirSync(realDir, { recursive: true });
  try {
    symlinkSync(realDir, linkDir, 'junction');
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return; // 本机不允许建 symlink/junction，这条用不了
  }
  const refPath = join(linkDir, 'narration.wav');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  const userBytes = wavBuf(4);
  writeFileSync(join(realDir, 'narration.wav'), userBytes);
  const { handler } = makeStub({ generateStatus: 400, speechSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await assert.rejects(
      () => narrate({
        scriptPath, outDir: realDir, key: 'stub-key', baseUrl: 'http://stub.local',
        voice: 'test-voice', refAudio: refPath,
      }),
      /输出目录/,
      '物理路径落在输出目录里就必须报错（symlink 不能绕过护栏）',
    );
    assert.equal(readFileSync(join(realDir, 'narration.wav')).length, userBytes.length,
      '用户自己的文件不能被覆盖');
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('未知的合成路径直接报错，不静默按默认跑', { skip: SKIP_FFMPEG }, async () => {
  await assert.rejects(
    () => runNarrate('badmode', { speechSeconds: 1.234567 }, { voiceMode: 'nope' }),
    /未知的合成路径/,
  );
});

test('压根没有转写可用时，note 说真话，不冒充「超过 20s 上限」', { skip: SKIP_FFMPEG }, async () => {
  const dir = workDir('notext');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  const refPath = join(dir, 'my-voice.wav');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  writeFileSync(refPath, wavBuf(4));
  const { handler } = makeStub({ asrFail: true, sentenceSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await narrate({
      scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local',
      voice: 'test-voice', refAudio: refPath,
    });
    const captions = JSON.parse(readFileSync(join(outDir, 'captions.json'), 'utf8'));
    const a = captions.voice_synthesis.anchor;
    assert.equal(a.ref_text_sent, false);
    assert.equal(a.ref_text_source, 'none');
    assert.equal(a.ref_text_omitted_reason, 'no_text', '成因是「没有转写可用」，不是「超上限」');
    assert.doesNotMatch(captions.voice_synthesis.note, /20s 上限/, 'note 不能谎称超过 20s 上限');
    assert.match(captions.voice_synthesis.note, /没有可用的转写/);
    assert.ok(a.duration < 20, '锚点本身没超 20s');
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('用户的 --ref-audio 放在输出目录里时直接报错，不静默覆盖或删除', { skip: SKIP_FFMPEG }, async () => {
  // 输出目录是本次运行的地盘：工具会写 narration.wav / captions.* / ${id}.wav，
  // 也会删 _concat.txt / _take-*.wav —— 用户的参考音频放这儿可能被吃掉
  const dir = workDir('userref');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  mkdirSync(outDir, { recursive: true });
  const refPath = join(outDir, '_anchor.wav');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  const userBytes = wavBuf(4);
  writeFileSync(refPath, userBytes);
  const { handler, seen } = makeStub({ generateStatus: 400, speechSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await assert.rejects(
      () => narrate({
        scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local',
        voice: 'test-voice', refAudio: refPath,
      }),
      /输出目录/,
      '参考音频在输出目录里必须报错，而不是跑完再覆盖它',
    );
    assert.equal(seen.generate.length, 0, '校验没过就不该发任何合成请求');
    assert.ok(existsSync(refPath), '用户自己的参考音频不能被删');
    assert.equal(readFileSync(refPath).length, userBytes.length, '用户自己的参考音频内容不能被改');
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('段 id 与内部产物同名时直接报错，不让句音频覆盖整轨', { skip: SKIP_FFMPEG }, async () => {
  // 三个删除/覆盖族都要拦：narration（整轨）、_take-*（整段录音中间件）、
  // _silence-*（句间停顿中间件 —— 漏了它，那句话会在成片里变成静音且 exit 0）
  for (const badId of ['narration', '_take-1', '_silence-s1', 'NARRATION', '_TAKE-1', '_SILENCE-S1']) {
    const dir = workDir(`segid-${badId}`);
    const scriptPath = join(dir, 'script.json');
    const outDir = join(dir, 'audio');
    writeFileSync(scriptPath, JSON.stringify({
      voice: 'test-voice',
      segments: [{ id: badId, text: '段 id 撞上了内部产物的名字。', pause_after: 0 }],
    }), 'utf8');
    const { handler, seen } = makeStub({ speechSeconds: 1.234567 });
    const orig = globalThis.fetch;
    globalThis.fetch = handler;
    try {
      await assert.rejects(
        () => narrate({ scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local', voice: 'test-voice' }),
        /段 id/,
        `段 id "${badId}" 必须被拦住`,
      );
      assert.equal(seen.generate.length, 0, '校验没过就不该发任何合成请求');
    } finally {
      globalThis.fetch = orig;
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('输出目录与参考音频的路径大小写不同也要拦住', { skip: SKIP_FFMPEG || SKIP_CASE_INSENSITIVE }, async () => {
  // Windows / macOS 的文件系统不区分大小写：只比词法路径会漏，
  // 必须比物理路径（realpath）才拦得住 —— 否则用户文件照样被整轨覆盖
  const dir = workDir('case');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'AUDIO');
  mkdirSync(outDir, { recursive: true });
  const refPath = join(outDir, 'my-voice.wav');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  const userBytes = wavBuf(4);
  writeFileSync(refPath, userBytes);
  const { handler } = makeStub({ generateStatus: 400, speechSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await assert.rejects(
      () => narrate({
        scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local',
        voice: 'test-voice', refAudio: refPath.toLowerCase(),
      }),
      /输出目录/,
      '路径大小写不同也必须报错',
    );
    assert.ok(existsSync(refPath), '用户自己的参考音频不能被删');
    assert.equal(readFileSync(refPath).length, userBytes.length, '用户自己的参考音频内容不能被改');
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('既没转写又超 20s 时，reason 与 note 必须说同一件事', { skip: SKIP_FFMPEG }, async () => {
  // 根因是「压根没有转写可用」；锚点超上限是另一回事 ——
  // reason 说 no_text 而 note 说「超过 20s 上限」就是自相矛盾
  const dir = workDir('both');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  const refPath = join(dir, 'long.wav');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  writeFileSync(refPath, wavBuf(21)); // 21s > 上游 20s
  const { handler } = makeStub({ asrFail: true, sentenceSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await narrate({
      scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local',
      voice: 'test-voice', refAudio: refPath,
    });
    const captions = JSON.parse(readFileSync(join(outDir, 'captions.json'), 'utf8'));
    const a = captions.voice_synthesis.anchor;
    assert.equal(a.ref_text_sent, false);
    assert.ok(a.duration > 20, '锚点确实超了 20s');
    assert.equal(a.ref_text_omitted_reason, 'no_text', '根因是「压根没有转写可用」');
    assert.match(captions.voice_synthesis.note, /没有可用的转写/);
    assert.doesNotMatch(captions.voice_synthesis.note, /20s 上限/,
      'note 不能说「超过 20s 上限」—— 那与 reason 不一致');
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('锚点时长读不出来时，note 说真话，不谎称「超过 20s 上限」', { skip: SKIP_FFMPEG }, async () => {
  const dir = workDir('durunknown');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  // 0 采样 WAV：ffprobe 量不出时长 → probeAudio 兜底成 0
  const refPath = join(dir, 'zero.wav');
  writeFileSync(scriptPath, JSON.stringify(SCRIPT), 'utf8');
  writeFileSync(refPath, encodeWav(new Int16Array(0), RATE));
  const { handler } = makeStub({ sentenceSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await narrate({
      scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local',
      voice: 'test-voice', refAudio: refPath, refText: '这是锚点的精确转写。',
    });
    const captions = JSON.parse(readFileSync(join(outDir, 'captions.json'), 'utf8'));
    const a = captions.voice_synthesis.anchor;
    assert.equal(a.ref_text_sent, false);
    assert.equal(a.duration, null, '量不出来的时长不能编一个数出来');
    assert.equal(a.ref_text_omitted_reason, 'duration_unknown', '成因是「时长读不出来」，不是「超上限」');
    assert.doesNotMatch(captions.voice_synthesis.note, /20s 上限/, 'note 不能谎称超过 20s 上限');
    assert.match(captions.voice_synthesis.note, /时长读不出来/);
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('锚点文件名不与段 id 撞名（大小写变体也算撞名）', { skip: SKIP_FFMPEG }, async () => {
  const dir = workDir('collide2');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  // Windows / macOS 文件系统不区分大小写：段 id 是 _REF-ANCHOR 时，磁盘上仍是同一个文件
  writeFileSync(scriptPath, JSON.stringify({
    voice: 'test-voice',
    segments: [{ id: '_REF-ANCHOR', text: '大小写变体也撞名。', pause_after: 0 }],
  }), 'utf8');
  const { handler } = makeStub({ speechSeconds: 1.234567, sentenceSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await narrate({ scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local', voice: 'test-voice' });
    const captions = JSON.parse(readFileSync(join(outDir, 'captions.json'), 'utf8'));
    const a = captions.voice_synthesis.anchor;
    assert.notEqual(a.path.toLowerCase(), '_ref-anchor.wav', '大小写变体也算撞名，必须换名');
    assert.ok(existsSync(join(outDir, a.path)), 'anchor.path 指的文件必须真的存在');
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('锚点文件名不与段 id 撞名，锚点内容不被同名句音频覆盖', { skip: SKIP_FFMPEG }, async () => {
  const dir = workDir('collide');
  const scriptPath = join(dir, 'script.json');
  const outDir = join(dir, 'audio');
  writeFileSync(scriptPath, JSON.stringify({
    voice: 'test-voice',
    segments: [{ id: '_ref-anchor', text: '这一句的段 id 正好撞锚点文件名。', pause_after: 0 }],
  }), 'utf8');
  const { handler } = makeStub({ speechSeconds: 1.234567, sentenceSeconds: 1.234567 });
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await narrate({ scriptPath, outDir, key: 'stub-key', baseUrl: 'http://stub.local', voice: 'test-voice' });
    const captions = JSON.parse(readFileSync(join(outDir, 'captions.json'), 'utf8'));
    const a = captions.voice_synthesis.anchor;
    assert.notEqual(a.path, '_ref-anchor.wav', '锚点文件名必须避开段 id');
    assert.equal(a.path, '_ref-anchor-2.wav');
    // 锚点时长是锚点自己的长度，不是那句的
    assert.ok(a.duration > 1.0, `锚点时长应约 1.23s，实际 ${a.duration}`);
    const seg = captions.segments[0];
    assert.ok(seg.duration < 2, `该句时长应约 1.23s，实际 ${seg.duration}`);
  } finally {
    globalThis.fetch = orig;
    rmSync(dir, { recursive: true, force: true });
  }
});
