// reuse-check: node:test node:assert node:fs node:path node:url
// 判据断言：计划任务「无窗口拉起」的形态判定（issue #175）。
//
// 断言三档形态（#137 缺口 4 的要求）：本文件落在**纯函数断言**档——判定逻辑写成纯函数
// judgeAction(action, vbsSource)，喂正确形态过、喂已知错形态红（同一个函数两头都用，
// 判定逻辑恒真的风险被对消）。文档扫描哨兵只负责挡口径漂移，不替代判定。
//
// 扫描范围（哨兵口径，写明以免口径漂移照样漏）：
//   skills/win-shell-craft/SKILL.md（主轴表 + 判定式自检）
//   skills/win-shell-craft/references/pitfalls.md（第 35 条案例）
// 两个文件都是本技能自带的两处落点；不含其它技能的文档——跨技能漂移不该由本断言误伤。
//
// 为什么要有断言：这坑的判据是**形态**（「action 走没走 wscript //B」「窗口样式是不是 0」），
// 形状对不对可以机器判；光在正文写「注意 X」既不可判定也拦不住改回错形态。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = join(HERE, '..', '..');
const SCAN_SCOPE = {
  skill: join(SKILL_DIR, 'SKILL.md'),
  pitfalls: join(SKILL_DIR, 'references', 'pitfalls.md'),
};

const read = (p) => readFileSync(p, 'utf8');

/**
 * 判定一条计划任务 action + 它的 launcher 内容，是不是「无窗口拉起」的正确形态。
 *
 * 正确形态（#175 实测修法）：
 *   action   = wscript.exe //B <launcher.vbs>
 *   launcher = WScript.Shell.Run "<cmd>", 0, False   （0 = 隐藏窗口样式）
 *
 * 已知错形态（判定必须红）：
 *   action 直跑 pwsh.exe / powershell.exe —— 任务计划程序先给它分配控制台，
 *   `-WindowStyle Hidden` 要等进程起来之后才生效，压不住首次分配那一刻的首闪；
 *   launcher 窗口样式写成 1（正常显示）—— 首闪会回来。
 *
 * @returns {{ok: boolean, reasons: string[]}}
 */
export function judgeAction(action, vbsSource) {
  const reasons = [];
  const act = String(action || '').trim();

  // ① action 必须经 wscript.exe //B 转发（wscript 属 GUI 子系统，计划程序不给它分配控制台）
  if (!/^wscript\.exe\s+\/\/B\s+\S/i.test(act)) {
    if (/(?:^|[\s"'])(?:pwsh|powershell|cmd)\.exe/i.test(act)) {
      reasons.push(
        'action 直跑控制台子系统宿主：任务计划程序先给它分配控制台，-WindowStyle Hidden 压不住首闪'
      );
    } else {
      reasons.push('action 不是 `wscript.exe //B <launcher.vbs>` 形态');
    }
    return { ok: false, reasons };
  }

  // ② launcher 必须在场，否则核不到窗口样式
  const vbs = typeof vbsSource === 'string' ? vbsSource : '';
  if (!vbs.trim()) {
    reasons.push('缺 launcher 内容：核不到窗口样式（须验 `WScript.Shell.Run <cmd>, 0, False`）');
    return { ok: false, reasons };
  }

  // ③ 必须用 WScript.Shell 转发
  if (!/WScript\.Shell/i.test(vbs)) {
    reasons.push('launcher 未用 WScript.Shell 转发');
  }

  // ④ Run 的窗口样式必须是 0（1 = 正常显示，首闪会回来）
  const run = /\.Run\s+[^,\r\n]*,\s*(\d)\s*,\s*(True|False)/i.exec(vbs);
  if (!run) {
    reasons.push('launcher 里没有 `WScript.Shell.Run <cmd>, <窗口样式>, <等待>` 调用');
  } else if (run[1] !== '0') {
    reasons.push(`launcher 的窗口样式是 ${run[1]}，必须是 0（0 = 隐藏；1 = 正常显示，首闪会回来）`);
  }

  return { ok: reasons.length === 0, reasons };
}

/** 从 markdown 里取出第一段含 WScript.Shell 的 vbs 样板（文档正解样例必须留在文档里）。 */
export function extractVbsSample(markdown) {
  const blocks = [...markdown.matchAll(/```vbs\r?\n([\s\S]*?)```/g)].map((m) => m[1]);
  return blocks.find((b) => /WScript\.Shell/i.test(b)) || '';
}

const PITFALLS = read(SCAN_SCOPE.pitfalls);
const SKILL = read(SCAN_SCOPE.skill);
const VBS = extractVbsSample(PITFALLS);

test('判据：正解形态（wscript //B + 窗口样式 0）判通过', () => {
  const r = judgeAction('wscript.exe //B <launcher>.vbs', VBS);
  assert.equal(r.ok, true, `正解形态应通过，实际拦下：${r.reasons.join('；')}`);
});

test('判据：已知错形态（直跑 pwsh + -WindowStyle Hidden）判不通过', () => {
  const r = judgeAction(
    'pwsh.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File <task>.ps1',
    VBS
  );
  assert.equal(r.ok, false, '直跑控制台宿主的形态必须判不通过');
  assert.match(r.reasons.join('；'), /首闪|控制台/, `理由要指向首闪成因，实际：${r.reasons.join('；')}`);
});

test('判据：launcher 窗口样式写成 1（正常显示）判不通过', () => {
  const broken = VBS.replace(/,\s*0\s*,\s*False/i, ', 1, False');
  assert.notEqual(broken, VBS, '变异注入失败：没找到窗口样式参数，变异无效则本断言恒真');
  const r = judgeAction('wscript.exe //B <launcher>.vbs', broken);
  assert.equal(r.ok, false, '窗口样式 1 判不通过');
  assert.match(r.reasons.join('；'), /窗口样式/);
});

test('判据：action 形态不认识（非 wscript 转发）判不通过', () => {
  const r = judgeAction('python.exe <task>.py', VBS);
  assert.equal(r.ok, false);
  assert.match(r.reasons.join('；'), /wscript\.exe \/\/B/);
});

test('判据：缺 launcher 内容时判「核不到」而不是默默放行', () => {
  const r = judgeAction('wscript.exe //B <launcher>.vbs', '');
  assert.equal(r.ok, false, '核不到窗口样式不得放行（恒真陷阱）');
  assert.match(r.reasons.join('；'), /缺 launcher 内容/);
});

test('口径哨兵：两处落点都在，且正解样例本身通过形态判定', () => {
  assert.match(SKILL, /wscript\.exe \/\/B/, 'SKILL.md 主轴表缺 `wscript.exe //B` 口径');
  assert.match(SKILL, /-WindowStyle Hidden/, 'SKILL.md 主轴表缺「-WindowStyle Hidden 压不住首闪」的判据');
  assert.match(SKILL, /WScript\.Shell\.Run/, 'SKILL.md 主轴表缺 `WScript.Shell.Run` 形态');
  assert.match(PITFALLS, /## 35 /, 'pitfalls.md 缺第 35 条案例');
  assert.ok(VBS, 'pitfalls.md 里找不到 vbs 正解样板');
  const r = judgeAction('wscript.exe //B <launcher>.vbs', VBS);
  assert.equal(r.ok, true, `文档里的正解样板必须自己过判定：${r.reasons.join('；')}`);
});

test('非恒真自检：判定器对正反两形必须给出相反结论', () => {
  // 变异注入（#137 缺口 4 的硬要求）：拿判定器自己判过的正解当基线，改成错的值必须红。
  const good = judgeAction('wscript.exe //B <launcher>.vbs', VBS);
  const bad = judgeAction('pwsh.exe -File <task>.ps1', VBS);
  assert.equal(good.ok, true, '正解形态必须通过（基线侧非空，非 0==0 假绿）');
  assert.equal(bad.ok, false, '错形态必须红');
  assert.notEqual(good.ok, bad.ok, '判定器对正反两形给不出相反结论 = 恒真');
});
