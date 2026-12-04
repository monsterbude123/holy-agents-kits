// 由模板生成教学视频工程，以及把 captions.json 转成字幕子合成。
// 画幅只改一组版式常量（LAYOUTS），模板与子合成结构不变。
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = resolve(HERE, '..', '..');
const TEMPLATES = join(SKILL_DIR, 'assets', 'templates');
const VENDOR = join(SKILL_DIR, 'assets', 'vendor');

export const LAYOUTS = {
  landscape: {
    width: 1920, height: 1080, margin: '240px', content_width: '1440px',
    eyebrow_size: '34px', title_size: '92px', title_top: '190px',
    point_size: '46px', point_top: '560px', point_gap: '110px',
    caption_size: '40px', caption_bottom: '70px',
  },
  portrait: {
    width: 1080, height: 1920, margin: '90px', content_width: '900px',
    eyebrow_size: '36px', title_size: '76px', title_top: '340px',
    point_size: '44px', point_top: '900px', point_gap: '150px',
    caption_size: '40px', caption_bottom: '150px',
  },
  square: {
    width: 1080, height: 1080, margin: '80px', content_width: '920px',
    eyebrow_size: '28px', title_size: '68px', title_top: '140px',
    point_size: '38px', point_top: '440px', point_gap: '92px',
    caption_size: '34px', caption_bottom: '56px',
  },
};

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fill(template, values) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, key) =>
    (key in values ? String(values[key]) : m)
  );
}

function readTemplate(name) {
  return readFileSync(join(TEMPLATES, name), 'utf8');
}

/** 由 captions.json 生成字幕子合成 HTML（数据源单一：captions.json） */
export function captionScene(captions, layout) {
  const segs = captions.segments || [];
  const clips = segs.map((s, i) =>
    `    <div id="cap-${s.id}" class="clip cap" data-start="${s.start}" data-duration="${Number((s.end - s.start).toFixed(3))}">${escapeHtml(s.text)}</div>`
  ).join('\n');
  const anim = segs.map((s) =>
    `    tl.fromTo("#cap-${s.id}", { opacity: 0 }, { opacity: 1, duration: 0.15, ease: "none" }, ${s.start});`
  ).join('\n');
  return fill(readTemplate('scene-captions.html'), {
    WIDTH: layout.width, HEIGHT: layout.height, CLIPS: clips, ANIM: anim,
  });
}

/**
 * 用 captions.json 刷新字幕子合成，并把 index.html 里 <audio> 的 data-duration 对齐音轨长度。
 * 时间轴单一来源：captions.json。画面上的要点时间也由它推导（要点 n ↔ 第 n 句念白）。
 */
export function applyCaptions(projectDir, captions, layout) {
  const audioDuration = Number((captions.narration_duration || captions.total_duration || 0).toFixed(3));
  const html = captionScene(captions, layout);
  const capPath = join(projectDir, 'compositions', 'captions.html');
  writeFileSync(capPath, html, 'utf8');

  let indexPath = join(projectDir, 'index.html');
  let audioPatched = false;
  if (existsSync(indexPath)) {
    const index = readFileSync(indexPath, 'utf8');
    const patched = index.replace(
      /(<audio\b[^>]*\bdata-duration=")([\d.]+)(")/,
      (m, a, _old, c) => `${a}${audioDuration || _old}${c}`
    );
    if (patched !== index) { writeFileSync(indexPath, patched, 'utf8'); audioPatched = true; }
  }

  return {
    caption_file: capPath,
    segments: (captions.segments || []).length,
    audio_duration: audioDuration,
    total_duration: Number((captions.total_duration || audioDuration).toFixed(3)),
    index_audio_patched: audioPatched,
  };
}

/**
 * 由「脚本 segment 的 point 文案 + captions.json 的时间」生成要点子合成。
 * 画面要点的出场时间不手写：第 n 条要点 = 第 n 句念白的 start。
 * 要点**累积停留到片尾**：教学上学生要看得到逐条垒起来的全貌，
 * 而且每条都得够读完（check 的 line_unread 规则：停留 ≥ 0.5s + 0.3s×字数）。
 */
export function buildPointsScene(captions, script, layout, videoDuration) {
  const segs = (captions && captions.segments) || [];
  const rows = ((script && script.segments) || []).slice(0, 3);
  const text = (i) => {
    const r = rows[i];
    return r ? (r.point || r.text || `要点${i + 1}`) : `要点${i + 1}`;
  };
  const startOf = (i) => (segs[i] ? Number(segs[i].start.toFixed(3)) : Number((i * 3).toFixed(3)));
  const end = videoDuration && videoDuration > 0
    ? videoDuration
    : (segs.length ? segs[segs.length - 1].end : 12);
  const durOf = (i) => Number(Math.max(0.5, end - startOf(i)).toFixed(3));
  return fill(readTemplate('scene-points.html'), {
    WIDTH: layout.width, HEIGHT: layout.height,
    PT1: escapeHtml(text(0)), PT2: escapeHtml(text(1)), PT3: escapeHtml(text(2)),
    PT1_START: startOf(0), PT1_DURATION: durOf(0),
    PT2_START: startOf(1), PT2_DURATION: durOf(1),
    PT3_START: startOf(2), PT3_DURATION: durOf(2),
  });
}

/** 重写要点子合成（片长从 index.html 根合成的 data-duration 读） */
export function applyPoints(projectDir, captions, script, layout) {
  const indexPath = join(projectDir, 'index.html');
  let videoDuration = null;
  if (existsSync(indexPath)) {
    const index = readFileSync(indexPath, 'utf8');
    const m = index.match(/data-composition-id="main"[\s\S]*?data-duration="([\d.]+)"/);
    if (m) videoDuration = Number(m[1]);
  }
  const html = buildPointsScene(captions, script, layout, videoDuration);
  const out = join(projectDir, 'compositions', 'points.html');
  writeFileSync(out, html, 'utf8');
  return {
    points_file: out,
    points: ((script && script.segments) || []).slice(0, 3).length,
    video_duration: videoDuration,
  };
}

/**
 * 生成完整教学视频工程。
 * captions: { segments:[{id,text,start,end}], narration_duration } | null
 * points:   与 segments 等长的文案数组（每条一个要点）
 */
export function newProject(opts) {
  const dir = resolve(opts.dir);
  const layout = LAYOUTS[opts.aspect] || LAYOUTS.landscape;
  const captions = opts.captions || null;
  const script = opts.script || null;
  const segs = captions ? captions.segments || [] : [];
  const audioDuration = captions ? Number((captions.narration_duration || captions.total_duration || 0).toFixed(3)) : 0;
  const duration = opts.duration || Math.max(12, Math.ceil(audioDuration + 1.5));

  const scriptRows = (script && script.segments) || [];
  const explicitPoints = (opts.points && opts.points.length ? opts.points : null);
  const pointsSource = explicitPoints
    ? { segments: explicitPoints.map((p, i) => ({ point: p, text: p, id: `p${i + 1}` })) }
    : script;

  mkdirSync(join(dir, 'compositions'), { recursive: true });
  mkdirSync(join(dir, 'assets', 'fonts'), { recursive: true });
  mkdirSync(join(dir, 'assets', 'audio'), { recursive: true });

  const index = fill(readTemplate('index.html'), {
    WIDTH: layout.width, HEIGHT: layout.height,
    DURATION: duration,
    AUDIO_DURATION: audioDuration || duration,
    MARGIN: layout.margin, CONTENT_WIDTH: layout.content_width,
    EYEBROW_SIZE: layout.eyebrow_size, TITLE_SIZE: layout.title_size,
    TITLE_TOP: layout.title_top, POINT_SIZE: layout.point_size,
    POINT_TOP: layout.point_top, POINT_GAP: layout.point_gap,
    CAPTION_SIZE: layout.caption_size, CAPTION_BOTTOM: layout.caption_bottom,
  });

  const title = fill(readTemplate('scene-title.html'), {
    WIDTH: layout.width, HEIGHT: layout.height, DURATION: duration,
    EYEBROW: escapeHtml(opts.eyebrow || (script && script.eyebrow) || '课程名 · 第 01 讲'),
    TITLE: escapeHtml(opts.title || (script && script.title) || '在这里写标题'),
  });

  const pointScene = buildPointsScene(captions, pointsSource, layout, duration);

  const caps = captions
    ? captionScene(captions, layout)
    : fill(readTemplate('scene-captions.html'), {
        WIDTH: layout.width, HEIGHT: layout.height,
        CLIPS: '    <div id="cap-placeholder" class="clip cap" data-start="0" data-duration="2">字幕占位</div>',
        ANIM: '    tl.fromTo("#cap-placeholder", { opacity: 0 }, { opacity: 1, duration: 0.15, ease: "none" }, 0);',
      });

  writeFileSync(join(dir, 'index.html'), index, 'utf8');
  writeFileSync(join(dir, 'compositions', 'title.html'), title, 'utf8');
  writeFileSync(join(dir, 'compositions', 'points.html'), pointScene, 'utf8');
  writeFileSync(join(dir, 'compositions', 'captions.html'), caps, 'utf8');

  const gsapSrc = join(VENDOR, 'gsap.min.js');
  if (existsSync(gsapSrc)) {
    copyFileSync(gsapSrc, join(dir, 'assets', 'gsap.min.js'));
  }

  writeFileSync(join(dir, 'hyperframes.json'), JSON.stringify({
    $schema: 'https://hyperframes.heygen.com/schema/hyperframes.json',
    registry: 'https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry',
    paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' },
    media: { autoProxy: true },
  }, null, 2), 'utf8');

  const applied = captions ? applyCaptions(dir, captions, layout) : null;

  return {
    dir,
    aspect: opts.aspect || 'landscape',
    width: layout.width,
    height: layout.height,
    duration,
    audio_duration: audioDuration,
    captions_applied: applied,
    files: ['index.html', 'compositions/title.html', 'compositions/points.html',
      'compositions/captions.html', 'hyperframes.json'],
    gsap_vendored: existsSync(gsapSrc),
  };
}
