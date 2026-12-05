// 参考音色法（ref-anchor）的锚点规划单测。
//
// 守住的不变量：
//   ① 锚点文本取自脚本开头，**至少一句**（第一句超长也照用 —— 转写必须精确）；
//   ② 累加到接近目标字数就停，不把整份脚本塞进锚点；
//   ③ 空句子跳过，全空返回 null（让上层报「没有可合成的句子」而不是合成空锚点）；
//   ④ 参考音频超过上游 max_ref_seconds（20s）时**不能带转写** —— 带了会被 400 拒掉。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_ANCHOR_CHARS,
  MAX_REF_TEXT_SECONDS,
  estimateSeconds,
  planAnchorText,
  shouldSendRefText,
} from '../lib/anchor.mjs';

const seg = (id, text) => ({ id, text });

test('锚点取脚本开头的若干句，累加到接近目标字数就停', () => {
  const segments = [
    seg('s1', '快速排序的思路，是把数组分区。'),      // 15
    seg('s2', '选一个基准元素，放在最左边。'),        // 14
    seg('s3', '然后从右往左，找一个比基准小的数。'),  // 17
    seg('s4', '再从左往右，找一个比基准大的数。'),    // 17
  ];
  const plan = planAnchorText(segments, { chars: 40 });
  assert.ok(plan, '应当给出锚点');
  assert.equal(plan.sentences, 2, '40 字目标下应当只取前两句（15+1+14=30，第三句会到 48）');
  assert.equal(plan.text, '快速排序的思路，是把数组分区。 选一个基准元素，放在最左边。');
  assert.equal(plan.chars, plan.text.length);
});

test('默认目标字数下锚点不会吞掉整份脚本', () => {
  const segments = Array.from({ length: 30 }, (_, i) => seg(`s${i + 1}`, `这是第${i + 1}句，用来把脚本撑长一点。`));
  const plan = planAnchorText(segments);
  assert.ok(plan.sentences >= 1 && plan.sentences < segments.length, '锚点必须是脚本的一个真前缀');
  assert.ok(plan.chars <= DEFAULT_ANCHOR_CHARS + 40, `锚点字数应当接近目标，实际 ${plan.chars}`);
});

test('第一句就超长时也照用（锚点至少一句）', () => {
  const long = '这'.repeat(300);
  const plan = planAnchorText([seg('s1', long), seg('s2', '短句')], { chars: 60 });
  assert.equal(plan.sentences, 1);
  assert.equal(plan.text, long);
});

test('空句子被跳过，全空返回 null', () => {
  assert.equal(planAnchorText([]), null);
  assert.equal(planAnchorText([seg('s1', '  '), seg('s2', '')]), null);
  const plan = planAnchorText([seg('s1', '  '), seg('s2', '有效句'), seg('s3', '')], { chars: 60 });
  assert.equal(plan.sentences, 1);
  assert.equal(plan.text, '有效句');
});

test('chars 非法时回到默认目标', () => {
  const segments = Array.from({ length: 10 }, (_, i) => seg(`s${i + 1}`, `第${i + 1}句。`));
  for (const bad of [0, -5, NaN, 'abc', null, undefined]) {
    const plan = planAnchorText(segments, { chars: bad });
    assert.ok(plan && plan.sentences >= 1, `chars=${String(bad)} 时仍应给出锚点`);
  }
});

test('参考音频 ≤20s 才带转写（超过会被上游 400 拒）', () => {
  assert.equal(MAX_REF_TEXT_SECONDS, 20);
  assert.equal(shouldSendRefText(10.8), true);
  assert.equal(shouldSendRefText(20), true, '正好 20s 仍可带转写');
  assert.equal(shouldSendRefText(20.01), false, '超过 max_ref_seconds 不能带转写');
  assert.equal(shouldSendRefText(27.1), false);
});

test('时长未知或非法时保守地不带转写', () => {
  for (const bad of [0, -1, NaN, null, undefined, 'x']) {
    assert.equal(shouldSendRefText(bad), false, `duration=${String(bad)} 不应带转写`);
  }
});

test('估时长只做粗判：非法输入返回 0', () => {
  assert.ok(Math.abs(estimateSeconds(62) - 10.8) < 0.5, '实测 62 字 → 10.8s');
  assert.equal(estimateSeconds(0), 0);
  assert.equal(estimateSeconds(NaN), 0);
  assert.equal(estimateSeconds(-3), 0);
});
