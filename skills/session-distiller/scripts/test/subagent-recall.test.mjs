// reuse-check: skills/skill-creator-v2/tests/test_scaffold_footer.py
// 子 agent 召回契约的内容哨兵（session-distiller / pyramid-orchestration / adversarial-design-review）。
//
// 复用说明：仓内现成的「对仓内文件做内容哨兵断言」范式见
// skills/skill-creator-v2/tests/test_scaffold_footer.py；本文件不实现任何新能力，
// 只用 node:test 内置断言 + node:fs 读目标文件。
//
// 为什么是「内容哨兵」而不是散文检查：召回机制的口径分布在三个技能里，
// 口径漂移（同一条规则两处各说各话、轮次上限写着 3 轮、模板少一段）肉眼很难发现，
// 于是落成「目标文件必须含某句 / 不得含某句」的机器断言。
//
// 恒真防护：① 只扫目标文件，不扫本测试文件（否则断言句自己命中自己 = 恒真）；
//            ② 否定型断言先断言权威侧为正（对比型断言先断言基线侧非零/非空）；
//            ③ 每个否定断言都配一条「反向对照」——权威侧必须含同一句。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const SD = join(ROOT, 'skills', 'session-distiller');
const PY = join(ROOT, 'skills', 'pyramid-orchestration');
const ADR = join(ROOT, 'skills', 'adversarial-design-review');

function read(rel) {
  const p = join(ROOT, rel);
  assert.ok(existsSync(p), `目标文件不存在：${rel}`);
  return readFileSync(p, 'utf8');
}

test('召回契约正文在位：台账字段 + 三数对账 + 7 段回报', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  for (const field of [
    'dispatch_id', 'task_id', 'agent', 'worktree', 'task_brief',
    'done_means', 'started_at', 'ended_at', 'status', 'report_path',
  ]) {
    assert.ok(text.includes(field), `台账字段缺失：${field}`);
  }
  assert.ok(text.includes('.local/subagent-ledger/'), '台账路径约定缺失');
  assert.ok(text.includes('三数对账'), '三数对账口径缺失');
  for (const n of ['派发数', '回报数', '落库数']) {
    assert.ok(text.includes(n), `三数之一缺失：${n}`);
  }
  assert.ok(text.includes('check_recall.py'), '机械对账脚本引用缺失');
});

test('召回口径对账（协调者裁决 2026-12-27）：1440 分钟窗口 + 成熟行/尚未回报两侧同口径', () => {
  // 裁决 2：D8 宽限窗口必须在代码常量与正文里都写明 1440 分钟（不许只写「有窗口」）
  const code = read('skills/session-distiller/scripts/check_recall.py');
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(code.includes('DEFAULT_PENDING_WINDOW_MINUTES = 1440'),
    '代码里宽限窗口常量必须是 DEFAULT_PENDING_WINDOW_MINUTES = 1440（改成任意值会被边界用例抓住，但口径也要对得上）');
  assert.ok(text.includes('1440 分钟'), '正文必须写明「1440 分钟」（不许只写「有窗口」）');
  // 裁决 3：在跑未回报归「尚未回报」（not_yet_reported），代码字段与正文口径必须同词
  assert.ok(code.includes('not_yet_reported'), '代码缺 not_yet_reported 字段');
  assert.ok(text.includes('not_yet_reported'), '正文缺 not_yet_reported 字段口径');
  assert.ok(text.includes('尚未回报'), '正文缺「尚未回报」口径');
  // 对账域 = 成熟行（J1/J4 只判 done ∪ 已有回报；在跑行不判漏蒸）
  assert.ok(text.includes('成熟行'), '正文缺「成熟行」对账域口径');
});

test('召回契约：三阶段台账（linked 态）+ 链接列字段 + 回报落点', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  // 三阶段：派工 → 链接（回填会话 id）→ 回报落地
  for (const status of ['dispatched', 'linked', 'done', 'cancelled']) {
    assert.ok(text.includes(status), `状态机缺 ${status}`);
  }
  for (const field of ['orca_session_id', 'workspace', 'linked_at']) {
    assert.ok(text.includes(field), `链接列字段缺失：${field}`);
  }
  // 回报落点：路径里的 id 必须等于台账 dispatch_id（防张冠李戴）
  assert.ok(text.includes('.local/subagent-reports/'), '回报落点约定缺失');
  assert.ok(text.includes('防张冠李戴'), '缺「回报 id 必须等于台账 dispatch_id」的防串号口径');
  // 计数按 dispatch_id，不按 task_id（followUpOf = 同一 task 多轮）
  assert.ok(text.includes('不按 `task_id`'), '缺「计数按 dispatch_id 不按 task_id」口径');
});

test('召回契约：编排器是事实源（台账不是唯一事实源）+ 双向差集 + 跨 run 不红', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('台账不是唯一事实源'), '缺「台账不是唯一事实源」口径');
  assert.ok(text.includes('双向差集'), '缺双向差集口径');
  assert.ok(text.includes('派工未记账'), '缺「派工未记账」判词');
  assert.ok(text.includes('台账与事实源漂移'), '缺「台账与事实源漂移」判词');
  assert.ok(text.includes('out_of_scope'), '缺跨 run 的 out_of_scope 口径');
  assert.ok(text.includes('unavailable'), '缺「编排器这一路不可得 ⇒ 显式报，不静默」口径');
});

test('召回契约：来源锚零缺失门禁 + 踩坑账逐条三要素', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('来源锚零缺失'), '缺来源锚零缺失门禁');
  assert.ok(text.includes('ctx_ghost999'), '缺「查无此派工的锚必须红」的实例');
  assert.ok(text.includes('每条'), '缺「踩坑账逐条判定」口径');
  for (const el of ['当时以为', '实际是', '教训是']) {
    assert.ok(text.includes(el), `踩坑账三要素缺：${el}`);
  }
  assert.ok(text.includes('死路'), '缺「死路与踩坑账分开」口径');
});

test('召回契约：转录截断当 red flag + 两条召回通道', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('Older journal items were omitted from this page.'),
    '缺转录截断的 red flag 原文');
  assert.ok(text.includes('worker-read'), '缺 worker-read 通道');
  assert.ok(text.includes('orca agent read'), '缺 orca agent read 补充通道');
  assert.ok(text.includes('召回链'), '缺召回链口径');
});

test('召回契约：为什么必须召回 —— Kb manager 三个真实丢失实例 + 机器层根因', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('Kb manager'), '缺一手证据来源标注');
  for (const key of ['根因诊断型', '死路型', '半死型']) {
    assert.ok(text.includes(key), `缺丢失实例：${key}`);
  }
  assert.ok(text.includes('parent_id'), '缺机器层根因（parent_id 全 NULL）');
  // 派发侧契约与召回侧契约要划清边界（防两份全文）
  assert.ok(text.includes('subagent-contract.md'), '缺派发侧契约指路');
  assert.ok(text.includes('派发侧契约'), '缺「派发侧 vs 召回侧」的边界说明');
});

test('宿主语料真源：按宿主探测 + 明确报错不回退 + 第三库不是真源', () => {
  const recall = read('skills/session-distiller/references/subagent-recall.md');
  const corpus = read('skills/session-distiller/references/corpus-locating.md');
  assert.ok(recall.includes('host_corpus.py'), '召回契约缺 host_corpus 指路');
  for (const text of [recall, corpus]) {
    assert.ok(text.includes('opencode.db'), '缺 opencode 宿主真源路径');
    assert.ok(text.includes('rune-opencode.stable'), '缺第三宿主形态警告');
    assert.ok(text.includes('不回退'), '缺「探测不到明确报错、不回退旧库」口径');
  }
  // extract_signals.py 不许再写死 zcode 默认路径
  const extract = read('skills/session-distiller/scripts/extract_signals.py');
  assert.ok(extract.includes('host_corpus'), 'extract_signals.py 未复用 host_corpus');
  assert.ok(extract.includes('resolve_corpus_db'), 'extract_signals.py 未走按宿主探测的入口');
  assert.ok(!extract.includes('DEFAULT_DB = Path.home()'),
    'extract_signals.py 仍写死默认库路径（写死 = 在别的宿主上取到旧库）');
});

test('host_corpus.py 在位且自检挂在测试链上（不许成孤儿脚本）', () => {
  assert.ok(existsSync(join(SD, 'scripts', 'host_corpus.py')), 'host_corpus.py 不存在');
  const pkg = read('package.json');
  assert.ok(
    /python skills\/session-distiller\/scripts\/host_corpus\.py --self-test/.test(pkg),
    'package.json 的 test 脚本必须挂 host_corpus.py --self-test'
  );
  const corpus = read('skills/session-distiller/references/corpus-locating.md');
  assert.ok(corpus.includes('host_corpus.py'), 'corpus-locating.md 缺 host_corpus 指路');
});

test('回报模板固定 7 段在位（第 3/5 段关键词不许改）', () => {
  const text = read('skills/session-distiller/templates/subagent-completion-report.md');
  const heads = [
    '## 1. 任务与判据', '## 2. 交付物清单', '## 3. 证据', '## 4. 偏离与未决项',
    '## 5. 踩坑账', '## 6. 经验候选', '## 7. 成本账',
  ];
  for (const h of heads) {
    assert.ok(text.includes(h), `回报模板缺段：${h}`);
  }
  assert.ok(text.includes('当时以为'), '踩坑账三段式（当时以为/实际是/教训是）缺失');
  // 落点与防串号：文件名里的 id 必须等于 dispatch_id
  assert.ok(text.includes('.local/subagent-reports/<dispatchId>.md'), '回报模板缺落点约定');
  assert.ok(text.includes('防张冠李戴'), '回报模板缺「id 必须等于 dispatch_id」的防串号口径');
  // 死路与踩坑账分开成两处
  assert.ok(text.includes('### 死路'), '回报模板缺「死路」小节');
  assert.ok(text.includes('每条一行'), '死路小节缺「每条一行」口径');
});

test('#180 三条派发纪律逐字落地（task-brief.md = 派发纪律权威正文）', () => {
  const text = read('skills/adversarial-design-review/references/task-brief.md');
  // ① 轮次 = 同一 Judge 上下文内的追加，不等于子代理数
  assert.ok(text.includes('「轮次」指评审轮次，不等于子代理数'), '约束①（轮次≠子代理数）缺失');
  assert.ok(text.includes('一次对抗门只应存在一个 Judge 角色'), '约束①（单一 Judge 角色）缺失');
  // ② 禁止用提示词冒充上下文连续
  assert.ok(text.includes('禁止用提示词冒充上下文连续'), '约束②（禁止提示词冒充接力）缺失');
  assert.ok(text.includes('降级模式'), '约束②（降级模式标注）缺失');
  // ③ 轮次成本与上限
  assert.ok(text.includes('注入体积'), '约束③（注入体积记账）缺失');
  assert.ok(text.includes('上一轮裁决条数'), '约束③（上一轮裁决条数）缺失');
  assert.ok(text.includes('致命项'), '约束③（致命项当轮必修）缺失');
  assert.ok(text.includes('issue #180'), '约束③未标注判据来源 issue #180');
  assert.ok(text.includes('轮次上限 2 轮'), '轮次上限未收紧到 2 轮');
  assert.ok(!text.includes('最多 3 轮'), '旧轮次上限「最多 3 轮」残留（与 #180 冲突）');
  assert.ok(!text.includes('轮次上限 3 轮'), '轮次上限被改回 3 轮（与 #180 冲突）');
});

test('SSOT：#153 正文只在 task-brief.md 一处，session-distiller 只指路', () => {
  const brief = read('skills/adversarial-design-review/references/task-brief.md');
  const sd = read('skills/session-distiller/SKILL.md');
  const marker = '回填的表是下一轮的输入，不是废弃产物';
  // 对比型断言：先断言权威侧为正，再断言消费侧不再复述正文
  assert.ok(brief.includes(marker), '权威侧（task-brief.md）必须含 #153 正文');
  assert.ok(!sd.includes(marker), '消费侧（session-distiller/SKILL.md）不得复述 #153 正文（两处全文 = 口径漂移）');
  assert.ok(sd.includes('task-brief.md'), 'session-distiller 必须指路 task-brief.md');
});

test('session-distiller：Step 1.5 子代理独立簇 + 来源列 + 行数判据', () => {
  const sd = read('skills/session-distiller/SKILL.md');
  assert.ok(sd.includes('子代理独立簇数'), 'Step 1.5 缺「裁决行数 = 工作簇数 + 子代理独立簇数」判据');
  assert.ok(sd.includes('来源'), 'Step 1.5 缺裁决表「来源」列要求');
  assert.ok(sd.includes('subagent-recall.md'), '缺台账/回报契约正文指路');
  assert.ok(sd.includes('subagent-completion-report.md'), '缺回报契约模板指路');
  assert.ok(sd.includes('check_recall.py'), '缺机械对账脚本指路');
});

test('session-distiller：召回节口径更新（三阶段 + 事实源 + 落点 + 宿主探测）', () => {
  const sd = read('skills/session-distiller/SKILL.md');
  assert.ok(sd.includes('台账不是唯一事实源'), '召回节缺「台账不是唯一事实源」口径');
  assert.ok(sd.includes('双向差集'), '召回节缺双向差集口径');
  assert.ok(sd.includes('.local/subagent-reports/'), '召回节缺回报落点约定');
  assert.ok(sd.includes('来源锚零缺失'), '召回节缺来源锚零缺失门禁');
  assert.ok(sd.includes('host_corpus.py'), '召回节缺宿主语料探测指路');
  // 对比型断言：先断言新口径为正，再断言写死 zcode 真源的旧口径不存在
  assert.ok(sd.includes('真源**按宿主探测**'), '多会话语料复盘节缺「真源按宿主探测」口径');
  assert.ok(!sd.includes('真源是 `~/.zcode/cli/db/db.sqlite`'), '旧口径「真源是写死的 zcode 路径」残留');
});

test('session-distiller：轮次上限正文只在 task-brief.md 一处（SKILL.md 只指路）', () => {
  const brief = read('skills/adversarial-design-review/references/task-brief.md');
  const sd = read('skills/session-distiller/SKILL.md');
  assertRoundCapSingleSource(sd, brief);
});

// 恒绿防护：上面那条哨兵配一条变异注入自证（把复述塞回消费侧 ⇒ 哨兵必须翻红）。
// 为什么必须配：这条哨兵是**否定型**断言（消费侧不得含某句）——不配守卫的话，
// 「正文里根本没这句」与「正文里那句被删了」两种情况都恒绿，测不出任何东西。
function assertRoundCapSingleSource(sd, brief) {
  // 对比型断言：先断言权威侧为正，再断言消费侧不再复述正文
  // （D8：SKILL.md 曾逐字复述 task-brief.md 的「轮次上限 2 轮」正文，而它自己写着「权威正文，本技能不复述」）
  assert.ok(brief.includes('轮次上限 2 轮'), '权威侧（task-brief.md）必须含「轮次上限 2 轮」正文');
  assert.ok(!sd.includes('轮次上限 2 轮'),
    '消费侧（session-distiller/SKILL.md）不得复述「轮次上限 2 轮」正文（两处各写一遍必然漂移）');
  assert.ok(sd.includes('task-brief.md'), 'session-distiller 必须指路 task-brief.md');
  assert.ok(!sd.includes('最多 3 轮'), '旧轮次上限「最多 3 轮」残留（与 #180 冲突）');
  assert.ok(!sd.includes('轮次上限 3 轮'), '轮次上限被改回 3 轮（与 #180 冲突）');
}

test('变异注入自证：把「轮次上限 2 轮」复述塞回 session-distiller/SKILL.md ⇒ 上面那条哨兵必须翻红（不许恒绿）', () => {
  const brief = read('skills/adversarial-design-review/references/task-brief.md');
  const sd = read('skills/session-distiller/SKILL.md');
  const anchor = '  `references/task-brief.md` §派发纪律（issue #153，权威正文，本技能不复述——两处各写一遍必然漂移）。';
  const mutated = sd.replace(
    anchor,
    anchor + '\n- **轮次上限 2 轮**（issue #180）——第 1 轮未达门槛 → 返工并只验证「已裁定已修」条目。'
  );
  assert.notEqual(mutated, sd, '变异没生效（SKILL.md 已不含锚点句）');
  assert.throws(
    () => assertRoundCapSingleSource(mutated, brief),
    /不得复述/,
    '把轮次上限复述塞回消费侧时哨兵必须翻红',
  );
});

test('裁决表模板带「来源」列（check_recall.py 的取数面有模板可抄）', () => {
  const steps = read('skills/session-distiller/references/distillation-steps.md');
  assert.ok(steps.includes('| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 | 来源 |'),
    'distillation-steps.md §十一 裁决表模板缺「来源」列');
  assert.ok(steps.includes('子代理:<dispatch_id>'), '模板未给「来源」列的取值口径');
});

test('pyramid-orchestration：派工即记账 + 依赖声明', () => {
  const text = read('skills/pyramid-orchestration/SKILL.md');
  assert.ok(text.includes('派工即记账'), '缺「派工即记账」操作口径');
  assert.ok(text.includes('.local/subagent-ledger/'), '缺台账路径约定');
  assert.ok(text.includes('subagent-recall.md'), '缺台账格式正文指路');
  const fm = text.slice(0, text.indexOf('\n---', 3));
  assert.ok(/requires-optional:[^\n]*session-distiller/.test(fm), 'frontmatter 未声明 session-distiller');
});

test('pyramid-orchestration：三阶段台账 + 台账不是唯一事实源（写侧口径）', () => {
  const text = read('skills/pyramid-orchestration/SKILL.md');
  assert.ok(text.includes('status=linked'), '缺 linked 阶段（回填 orca_session_id）');
  assert.ok(text.includes('orca_session_id'), '缺链接列字段说明');
  // 对比型断言：先断言权威口径为正，再断言旧口径（台账=唯一事实源）不存在
  assert.ok(text.includes('台账是「被校验的一路」，不是唯一事实源'), '缺「台账不是唯一事实源」口径');
  assert.ok(!text.includes('台账是唯一事实源'), '旧口径「台账是唯一事实源」残留');
  assert.ok(text.includes('双向差集'), '缺双向差集口径');
  assert.ok(text.includes('.local/subagent-reports/'), '缺回报落点约定');
  assert.ok(text.includes('踩坑账逐条写'), '缺「踩坑账逐条写」的写侧口径');
});

test('npm test 链挂着 check_recall 自检（断言不许漂出链外）', () => {
  const pkg = read('package.json');
  assert.ok(
    /python skills\/session-distiller\/scripts\/check_recall\.py --self-test/.test(pkg),
    'package.json 的 test 脚本必须挂 check_recall.py --self-test'
  );
});

test('check_recall.py 存在且被 SKILL.md 引用（不许成孤儿脚本）', () => {
  assert.ok(existsSync(join(SD, 'scripts', 'check_recall.py')), 'check_recall.py 不存在');
  const sd = read('skills/session-distiller/SKILL.md');
  assert.ok(sd.includes('check_recall.py'), 'SKILL.md 未引用 check_recall.py');
  assert.ok(existsSync(join(PY, 'SKILL.md')) && existsSync(join(ADR, 'SKILL.md')), '涉及的两个技能目录缺失');
});

test('召回契约：发现通道 vs 核验通道分开 + 翻页实测事实 + J10', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  // ① 两通道模型：发现 = agent list（有界活视图，不能当完整性判据）；核验 = worker-read
  assert.ok(text.includes('发现通道'), '缺「发现通道」角色定义');
  assert.ok(text.includes('核验通道'), '缺「核验通道」角色定义');
  assert.ok(text.includes('有界活视图'), '缺「枚举是有界活视图」的实测口径');
  // ② 翻页实测事实：不出现 nextCursor / cursor 传回 0 条消息 / 截断只在 warnings
  assert.ok(text.includes('不出现 `nextCursor`'), '缺「实测输出里不出现 nextCursor」的事实');
  assert.ok(text.includes('0 条消息'), '缺「cursor 传回去返回 0 条消息」的事实');
  assert.ok(text.includes('只出现在 `warnings` 里'), '缺「截断信号只出现在 warnings 里」的事实');
  assert.ok(text.includes('静默截断 = 又一次漏蒸'), '缺「静默截断 = 又一次漏蒸」的判词');
  // ③ J10 判据行必须进判据清单
  assert.ok(text.includes('| J10 |'), '判据清单缺 J10 行');
  assert.ok(text.includes('仅取到尾部 N 条'), '缺「显式标注截断」的免红措辞');
});

test('召回契约：准入纪律 C1–C5（召回 ≠ 采信）', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  for (const c of ['C1', 'C2', 'C3', 'C4', 'C5']) {
    assert.ok(text.includes(`| ${c} |`), `准入纪律缺 ${c} 行`);
  }
  assert.ok(text.includes('自报完成 ≠ 落地'), '缺 C1 的判词');
  assert.ok(text.includes('对当前 HEAD 重验'), '缺 C3 的判词（对当前 HEAD 重验）');
  assert.ok(text.includes('不得直接变成对外 PR'), '缺 C5 的判词');
});

test('召回契约 + 派工技能：归属 trailer（写入时刻留痕，不建镜像台账）', () => {
  const recall = read('skills/session-distiller/references/subagent-recall.md');
  const py = read('skills/pyramid-orchestration/SKILL.md');
  assert.ok(recall.includes('Worker: dispatch:'), '召回契约缺归属 trailer 口径');
  assert.ok(recall.includes('### 3.5'), '召回契约缺 §3.5 归属 trailer 小节');
  assert.ok(py.includes('Worker: dispatch:'), 'pyramid-orchestration 缺归属 trailer 写侧口径');
  assert.ok(py.includes('§3.5'), 'pyramid-orchestration 未指路归属 trailer 小节（§3.5）');
  // 对比型断言：写侧必须明说不建镜像台账/索引
  assert.ok(py.includes('不为此建镜像台账'), '派工侧缺「不建镜像台账/索引」口径');
  assert.ok(recall.includes('第二套清单，必然漂移'), '召回契约缺「镜像清单必然漂移」的判词');
});

test('召回契约：J12 语义闸（回报数−落库数，不许写成派发数−落库数）', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('| J12 |'), '判据清单缺 J12 行');
  assert.ok(text.includes('回报数 − 落库数'), '缺「有回报但没落库」= 回报数 − 落库数 的集合口径');
  // 对比型断言：新口径为正 + 旧口径（派发数 − 落库数）必须被显式否掉
  assert.ok(text.includes('**不是** `派发数 − 落库数`'), '缺「不许写成派发数 − 落库数」的否定口径');
  assert.ok(text.includes('语义相反'), '缺「两条语义相反的消息同时点名」的判词');
  assert.ok(text.includes('源码哨兵'), '缺「missing_landing 有源码哨兵」的自证口径');
});

test('召回契约：J13 域判定三档 + 会话回收四条（宁可不红，不许假红）', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('| J13 |'), '判据清单缺 J13 行');
  for (const v of ['out_of_scope_pre_mechanism', 'in_domain', 'undetermined']) {
    assert.ok(text.includes(v), `D1 域判定缺一档：${v}`);
  }
  assert.ok(text.includes('只有 LB 能证明在域内'), '缺「只有 LB 能证明在域内」的判据口径');
  assert.ok(text.includes('liveness == live'), '缺 D3 四条之一（liveness == live）');
  assert.ok(text.includes('hostScope'), '缺 D3 第四条（host 在 hostScope 内）');
  assert.ok(text.includes('宁可不红，不许假红'), '缺 D3「未知 ⇒ 视同未成立 ⇒ 不判红」的口径');
});

test('召回契约：两个召回数拆开（枚举命中 vs 语料命中），旧字段 recalled 已删', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('recalled_session'), '缺 recalled_session（枚举命中数）');
  assert.ok(text.includes('recalled_corpus'), '缺 recalled_corpus（语料命中数）');
  assert.ok(text.includes('两个召回数不许混成一个数'), '缺「两个召回数不许混成一个数」的判词');
  // 对比型断言：stdout 字段清单里不许再出现旧的歧义字段 recalled（独立键）
  const stdoutLine = text.slice(text.indexOf('- stdout：一行 JSON'));
  const fieldList = stdoutLine.slice(stdoutLine.indexOf('{') + 1, stdoutLine.indexOf('}'));
  const keys = fieldList.split(',').map((k) => k.trim()).filter(Boolean);
  assert.ok(!keys.includes('recalled'), 'stdout 字段清单里旧字段 recalled 残留');
  assert.ok(keys.includes('recalled_session') && keys.includes('recalled_corpus'),
    'stdout 字段清单缺两个召回数');
});

test('召回契约：--dispatch-facts 是补充（不改派工集合）+ 三形态 + 冲突点名', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('--dispatch-facts'), '缺 --dispatch-facts 参数说明');
  assert.ok(text.includes('--mechanism-since'), '缺 --mechanism-since 参数说明');
  assert.ok(text.includes('--no-corpus'), '缺 --no-corpus 参数说明');
  assert.ok(text.includes('dispatch_facts_conflicts'), '缺冲突点名字段说明');
  assert.ok(text.includes('dispatch_facts_only'), '缺「facts 里编排器没有的 id」口径');
  assert.ok(text.includes('**不会**（**补充**：只补事实，不增不减派工）'),
    '缺「--dispatch-facts 不改变派发集合」的分工口径');
  assert.ok(text.includes('corpus_session_created_at'), '缺 lb/ub 别名说明');
});

// 语料 join 的口径哨兵：**两半都要在**——
//   ① 「语料 join 是**只读**的」（不改库）；
//   ② 「唯一**影响退出码」+ D8（join 的结果在**唯一**一处影响退出码 = 语料存在性 J15）。
// 为什么拆成两半断言：旧文案「永远不影响退出码」是错的（语料存在性确实影响退出码），
// 但新文案也不能只留后半句——只留「唯一影响退出码」而不留「只读」，就等于允许探测方改库。
// 两半任一被删 ⇒ 下面那条用例必须翻红（恒绿防护见文件头）。
function assertJoinWording(text) {
  assert.ok(text.includes('语料 join 是**只读**的'), '缺「语料 join 是**只读**的」的口径');
  assert.ok(text.includes('唯一**影响退出码'), '缺「唯一影响退出码的地方是 D8」的口径');
  assert.ok(text.includes('D8'), '缺 D8（语料存在性）的口径');
}

test('召回契约：语料 join 的键与取法（工作区去 `::` + 多会话取第一个有正文的）', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  assert.ok(text.includes('sessions_by_workspace'), '缺语料 join API 说明');
  assert.ok(text.includes('session_created_at'), '缺「按 session id 查创建时刻」API 说明');
  assert.ok(text.includes('::'), '缺「join 键 = workspace 去掉 :: 之后那半」的说明');
  assert.ok(text.includes('parts_count > 0'), '缺「多会话取第一个有正文的」的取法');
  assertJoinWording(text);
});

test('变异注入自证：把正文那两半各改掉一次 ⇒ 上面那条哨兵必须翻红（不许恒绿）', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  // 变异一：删掉「只读」那半
  const mutatedReadonly = text.replace('语料 join 是**只读**的', '语料 join 是随便的');
  assert.notEqual(mutatedReadonly, text, '变异没生效（正文已不含「语料 join 是**只读**的」）');
  assert.throws(
    () => assertJoinWording(mutatedReadonly),
    /只读/,
    '删掉「只读」那半时哨兵必须翻红',
  );
  // 变异二：把「唯一影响退出码」改成「完全不影响退出码」
  const mutatedExit = text.replace('唯一**影响退出码', '完全不影响退出码');
  assert.notEqual(mutatedExit, text, '变异没生效（正文已不含「唯一**影响退出码」）');
  assert.throws(
    () => assertJoinWording(mutatedExit),
    /唯一/,
    '改掉「唯一影响退出码」那半时哨兵必须翻红',
  );
});

// 第③道「可归到被检查的这次 run」的三档口径哨兵——
//   ① 按构造成立（可比集按 run 收窄过 ⇒ 第③道直接成立）；② 直接比对（run id 都已知 ⇒ 相同即成立、
//   不同即串台）；③ 查不到不判（任一 run id 查不到 ⇒ 不判红，**宁可不红**，不是漏判）。
// 为什么要有这条哨兵：run-scoping 是**判据层**改动；「宁可不红」的取舍如果只留在代码里，
// 下一个人读正文会以为「查不到 run id 也要判红」⇒ 正文必须写清三档。
// 恒绿防护：下面配一条变异注入自证（删掉「查不到不判」那档 ⇒ 哨兵必须翻红）。
function assertRunScopeWording(text) {
  assert.ok(text.includes('按构造成立'), '缺「按构造成立」那档（可比集按 run 收窄过 ⇒ 第③道直接成立）');
  assert.ok(text.includes('直接比对'), '缺「直接比对」那档（run id 都已知 ⇒ 相同即成立、不同即串台）');
  assert.ok(text.includes('查不到不判'), '缺「查不到不判」那档（宁可不红，不是漏判）');
  assert.ok(text.includes('same_run'), '缺 same_run 字段说明（哪一闸没过要看得见）');
}

test('召回契约：第③道「可归到本次 run」的三档口径必须写在正文（宁可不红的取舍不许只留在代码里）', () => {
  assertRunScopeWording(read('skills/session-distiller/references/subagent-recall.md'));
});

test('变异注入自证：删掉「查不到不判」那档 ⇒ 上面那条哨兵必须翻红（不许恒绿）', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  const mutated = text.replace('查不到不判', '一律判红');
  assert.notEqual(mutated, text, '变异没生效（正文已不含「查不到不判」）');
  assert.throws(
    () => assertRunScopeWording(mutated),
    /查不到不判/,
    '删掉「查不到不判」那档时哨兵必须翻红',
  );
});

// 独立审查缺陷②（防串号假绿）的口径哨兵——比对面必须写清是**落点串**：
//   ① 「防串号的比对面 = 落点串」（不比解析后绝对路径——根目录里碰巧带别的 ctx_ token 是假红来源）；
//   ② 「存在性规则」（落点串必须含 ctx_ token 或本派工 id；一份不带 id 的回报被两个派工
//   同时指认 ⇒ 判红，否则 exit 0 假绿）。
// 为什么要有这条哨兵：这两条是**判据层**口径，只留在 check_recall.py 代码里，
// 下一个人读正文会以为「比的是绝对路径」「id 对上就行」⇒ 正文必须写清。
// 恒绿防护：下面配两条变异注入自证（改比对面 / 删存在性规则 ⇒ 哨兵必须翻红）。
function assertLandingStringWording(text) {
  assert.ok(text.includes('防串号的比对面 = 落点串'), '缺「防串号的比对面 = 落点串」的口径');
  assert.ok(text.includes('不是解析后的绝对路径'), '缺「不比解析后绝对路径」的口径（根目录 token 假红来源）');
  assert.ok(text.includes('存在性规则'), '缺「存在性规则：落点必须带本派工 id」的口径');
  assert.ok(text.includes('一份回报不能顶多个派工'), '缺「一份回报不能顶多个派工」的判红文案');
}

test('召回契约：防串号比对面 = 落点串 + 落点必须带本派工 id（缺陷②口径必须写在正文）', () => {
  assertLandingStringWording(read('skills/session-distiller/references/subagent-recall.md'));
  // J2 判据行同步（判据清单不许与正文脱节）
  const text = read('skills/session-distiller/references/subagent-recall.md');
  const j2 = text.split('\n').find((l) => l.startsWith('| J2 |'));
  assert.ok(j2, '判据清单缺 J2 行');
  assert.ok(j2.includes('落点串'), 'J2 行缺「比对面 = 落点串」');
  assert.ok(j2.includes('落点没带 id'), 'J2 行失败形态缺「落点没带 id」');
  // 代码侧对账：正文说的两件事在 check_recall.py 里必须真的实现（防文档漂移）
  const code = read('skills/session-distiller/scripts/check_recall.py');
  assert.ok(code.includes('防串号（补漏）'), 'check_recall.py 缺存在性规则的实现注释');
  assert.ok(code.includes('没有带本派工的 dispatch_id'), 'check_recall.py 缺存在性规则的判红文案');
});

test('变异注入自证：改掉比对面/删存在性规则 ⇒ 缺陷②哨兵必须翻红（不许恒绿）', () => {
  const text = read('skills/session-distiller/references/subagent-recall.md');
  // 变异一：把比对面改回「绝对路径」（缺陷②修前的错误口径）
  const mutatedSurface = text.replace('防串号的比对面 = 落点串', '防串号的比对面 = 绝对路径');
  assert.notEqual(mutatedSurface, text, '变异没生效（正文已不含「防串号的比对面 = 落点串」）');
  assert.throws(
    () => assertLandingStringWording(mutatedSurface),
    /落点串/,
    '改回「绝对路径」比对面时哨兵必须翻红',
  );
  // 变异二：删掉存在性规则那半
  const mutatedPresence = text.replace('**存在性规则**', '**可选规则**');
  assert.notEqual(mutatedPresence, text, '变异没生效（正文已不含「**存在性规则**」）');
  assert.throws(
    () => assertLandingStringWording(mutatedPresence),
    /存在性规则/,
    '删掉存在性规则时哨兵必须翻红',
  );
});

// 独立审查缺陷③（corpus-locating.md 陈旧断言）的口径哨兵——worker 正文**拿得到**：
//   老断言「拿不到 worker 对话正文」是错的：老表 message/part 只覆盖老代 session，
//   worker 正文在新代表 session_message/session_part（按 session_v2.id join）。
//   schema 判定必须认两代表（只认老表 ⇒ 新代库被判「不是语料真源」⇒ 假红）。
// 恒绿防护：正向断言先立（拿得到），否定断言（不许再出现「拿不到 worker 对话正文」）
// 配变异注入自证（把「拿得到」改回「拿不到」⇒ 哨兵必须翻红）。
function assertWorkerCorpusWording(text) {
  assert.ok(text.includes('worker 对话正文拿得到'), '缺「worker 对话正文拿得到」的更正口径');
  assert.ok(text.includes('session_message'), '缺新代表 session_message（worker 正文取数面）');
  assert.ok(text.includes('session_part'), '缺新代表 session_part（worker 正文取数面）');
  assert.ok(text.includes('两套表任一齐即算真源'), '缺「schema 判定认两代表」的口径');
  // 否定断言：修前的错误结论不许回潮（正向对照 = 上面的「拿得到」已在）
  assert.ok(!text.includes('拿不到 worker 对话正文'),
    '陈旧断言「拿不到 worker 对话正文」回潮（实测 worker 正文在新代表里，拿得到）');
}

test('语料定位：worker 正文拿得到（新代表）+ schema 判定认两代表（缺陷③更正不许回潮）', () => {
  assertWorkerCorpusWording(read('skills/session-distiller/references/corpus-locating.md'));
  // 代码侧对账：host_corpus.py 必须真的认两代表（防文档漂移）
  const code = read('skills/session-distiller/scripts/host_corpus.py');
  assert.ok(code.includes('REQUIRED_TABLE_SETS'), 'host_corpus.py 缺两代表判定（REQUIRED_TABLE_SETS）');
  assert.ok(code.includes('session_v2') && code.includes('session_message') && code.includes('session_part'),
    'host_corpus.py 缺新代表三表');
});

test('变异注入自证：把「拿得到」改回「拿不到」⇒ 缺陷③哨兵必须翻红（不许恒绿）', () => {
  const text = read('skills/session-distiller/references/corpus-locating.md');
  const mutated = text.replace('worker 对话正文拿得到', 'worker 对话正文拿不到');
  assert.notEqual(mutated, text, '变异没生效（正文已不含「worker 对话正文拿得到」）');
  assert.throws(
    () => assertWorkerCorpusWording(mutated),
    /拿得到/,
    '改回「拿不到」时哨兵必须翻红',
  );
});

// —— 缺陷 3：corpus-locating §〇 的「worker 正文」旧口径 ————————————————
// 旧口径（旧判断，已作废）：「message/part 0 行 ⇒ 没有 worker 正文」——
//   只看旧形态的表就断言「库里没有正文」⇒ 下一轮又按旧表判「召不回来」⇒ 取数面永远错。
// 新口径（三条事实，必须都在正文里）：① 能 join 出 worker 会话 ② 有正文（旧表没填 ≠ 没有）
//   ③ 取数面只有一处（host_corpus.sessions_by_workspace，别自己写 sqlite 查询）。
// 恒绿防护：每个否定断言都配「反向对照」（三条事实必须为正），下面再配一条变异注入自证。
function assertCorpusFactsWording(text) {
  assert.ok(text.includes('能按工作区 join 出 worker 会话'), '缺事实①「能按工作区 join 出 worker 会话」');
  assert.ok(text.includes('不代表库里没有正文'), '缺事实②「不代表库里没有正文」（旧表没填 ≠ 没有正文）');
  assert.ok(text.includes('取数面只有一处'), '缺事实③「取数面只有一处」');
  assert.ok(text.includes('sessions_by_workspace'), '缺唯一取数面的 API 名（sessions_by_workspace）');
  assert.ok(!text.includes('拿不到 worker 对话正文'),
    '正文还在断言「拿不到 worker 对话正文」（旧口径已作废，留着就是教下一轮取错数）');
}

test('召回契约：worker 正文口径必须是三条事实（旧口径「拿不到正文」不许留在正文里）', () => {
  assertCorpusFactsWording(read('skills/session-distiller/references/corpus-locating.md'));
});

test('变异注入自证：把「旧表没填 ≠ 没有正文」那半改掉 ⇒ 上面那条哨兵必须翻红（不许恒绿）', () => {
  const text = read('skills/session-distiller/references/corpus-locating.md');
  const mutated = text.replace('不代表库里没有正文', '代表库里确实没有正文');
  assert.notEqual(mutated, text, '变异没生效（正文已不含「不代表库里没有正文」）');
  assert.throws(
    () => assertCorpusFactsWording(mutated),
    /不代表库里没有正文/,
    '把旧口径那半改成「确实没有正文」时哨兵必须翻红',
  );
});

// —— 缺陷 13：SKILL.md 的「派工未记账」三道闸 ————————————————————
// 「派工未记账」判红要三道闸同时成立（① in_domain ② 已收尾 ③ 可归到这次 run）——
// 口径只写在 references 里、SKILL.md 这条摘要却写「都判红并点名」⇒ 摘要教人把
// 「三道闸不全」也当成红 ⇒ 假红。摘要必须带上三道闸。
// 恒绿防护：三条闸各自为正（反向对照）＋ 变异注入自证（删掉任一闸 ⇒ 哨兵翻红）。
function assertThreeGatesWording(text) {
  assert.ok(text.includes('三道闸同时成立'), '缺「三道闸同时成立」的措辞');
  assert.ok(text.includes('in_domain'), '缺第①道闸「in_domain」');
  assert.ok(text.includes('已收尾'), '缺第②道闸「已收尾」');
  assert.ok(text.includes('可归到被检查的这次 run'), '缺第③道闸「可归到被检查的这次 run」');
  assert.ok(text.includes('unaccounted_deferred'), '缺「三道闸不全 ⇒ 记 unaccounted_deferred（可见结论，不假红）」');
}

test('召回契约：SKILL.md 摘要必须带上「派工未记账」的三道闸（宁可不红不许假红）', () => {
  assertThreeGatesWording(read('skills/session-distiller/SKILL.md'));
});

test('变异注入自证：改掉「已收尾」那道闸 ⇒ 上面那条哨兵必须翻红（不许恒绿）', () => {
  const text = read('skills/session-distiller/SKILL.md');
  const mutated = text.replace('② 派工已收尾', '② 派工收没收尾都行');
  assert.notEqual(mutated, text, '变异没生效（SKILL.md 已不含「② 派工已收尾」）');
  assert.throws(
    () => assertThreeGatesWording(mutated),
    /已收尾/,
    '改掉「已收尾」那道闸时哨兵必须翻红',
  );
});
