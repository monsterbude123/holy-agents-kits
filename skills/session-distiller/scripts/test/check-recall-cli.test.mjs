// reuse-check: skills/session-distiller/scripts/check_recall.py
// check_recall.py 的黑盒用例（session-distiller 配套）。
//
// 复用说明：本文件不实现对账逻辑，只驱动既有脚本 `scripts/check_recall.py` 的 CLI
//（退出码 + stdout JSON）——判据在脚本里，断言在用例里。
//
// 为什么是黑盒：判据要指向可观测事实（退出码、JSON 字段、点名了哪个 dispatch_id），
// 不碰脚本内部实现 ⇒ 换实现不改用例。
//
// 恒真防护：每个用例开头都先断言脚本存在（脚本缺失时「红夹具非零退出」会假绿——
// 不存在时退出码同样非 0）——先红后绿必须从「绿夹具 exit 0」这一侧锚定。
//
// 夹具是**封闭**的：编排器派工集合与会话枚举都用夹具文件喂进去（--orchestrator/--agent-list），
// 不现场探测本机 orca —— 否则用例结果取决于本机此刻派过什么工（不可复跑）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(SKILL_DIR, 'scripts', 'check_recall.py');
const HOST_SCRIPT = join(SKILL_DIR, 'scripts', 'host_corpus.py');
const EXTRACT_SCRIPT = join(SKILL_DIR, 'scripts', 'extract_signals.py');

const DONE_MEANS = '跑通 check_recall.py --self-test 并贴出输出';
const IDS = ['ctx_aaa111', 'ctx_bbb222'];
const SESSION = (id) => `sess-${id}`;

const REPORT = `# 子 agent 工作回报

## 1. 任务与判据

done_means 原文：{done_means}

## 2. 交付物清单

- 文件：reports/task-{did}.md

## 3. 证据

- 命令：python scripts/check_recall.py --self-test
- 输出：自检全过（exit 0）
- 定位：skills/session-distiller/scripts/check_recall.py:1

## 4. 偏离与未决项

- 偏离：无

### 死路

- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通

## 5. 踩坑账

- 当时以为：台账要回写改 dispatched 行
  实际是：last-wins 追加即可
  教训是：别为省一行去改旧行

## 6. 经验候选

- 触发信号：派工后进程崩了
  规则：先写 dispatched 行再派工

## 7. 成本账

| 项 | 值 |
|---|---|
| 耗时 | 10 分钟 |
`;

function wardenFor(ids) {
  const rows = ids.map((did, i) => `| 簇${i + 1} | 主题${i + 1} | 提炼 | 用过 | 进 Step 2 | 子代理:${did} |`);
  return `| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 | 来源 |
|---|---|---|---|---|---|
| 台账格式 | 两阶段台账怎么写 | 提炼 | 用过 | 进 Step 2 | 主 agent |
${rows.join('\n')}
`;
}

function mustHaveScript() {
  assert.ok(existsSync(SCRIPT), `check_recall.py 不存在（路径：${SCRIPT}）——红夹具会假绿`);
}

function ledgerRow(did, extra = {}) {
  return {
    dispatch_id: did,
    task_id: `task_${did.slice(-3)}`,
    agent: 'builder',
    worktree: 'wt-demo',
    task_brief: '做一件小事',
    done_means: DONE_MEANS,
    started_at: '2026-12-26T10:00:00+08:00',
    ended_at: '2026-12-26T10:20:00+08:00',
    status: 'done',
    report_path: `reports/task-${did}.md`,
    outcome: 'succeeded',
    orca_session_id: SESSION(did),
    workspace: 'wt-demo',
    linked_at: '2026-12-26T10:05:00+08:00',
    ...extra,
  };
}

function orchPayload(ids, extraIds = [], scope = 'bound', run = 'run_demo') {
  const workers = [...ids, ...extraIds].map((did) => ({
    dispatchId: did,
    taskId: `task_${did.slice(-3)}`,
    state: 'succeeded',
    outcome: 'succeeded',
    liveness: 'exited',
    agent: 'builder',
    terminal: 'structworker_x',
    workspace: 'wt::C:/tmp/wt',
    host: 'local',
  }));
  return { ok: true, result: { workers, scope: { source: scope, run } } };
}

function agentPayload(sessionIds) {
  return {
    ok: true,
    result: {
      agents: sessionIds.map((sid) => ({
        orcaSessionId: sid,
        kind: 'chat',
        agent: 'opencode2',
        state: 'done',
        workspace: 'wt',
        hostId: 'local',
      })),
    },
  };
}

function buildFixtures(ids = IDS) {
  const root = mkdtempSync(join(tmpdir(), 'check-recall-'));
  const lines = [];
  for (const did of ids) {
    const report = join(root, 'reports', `task-${did}.md`);
    mkdirSync(join(root, 'reports'), { recursive: true });
    writeFileSync(report, REPORT.replace('{done_means}', DONE_MEANS).replaceAll('{did}', did), 'utf8');
    lines.push(JSON.stringify(ledgerRow(did)));
  }
  const ledger = join(root, '.local', 'subagent-ledger', 'sess-demo.jsonl');
  mkdirSync(join(root, '.local', 'subagent-ledger'), { recursive: true });
  writeFileSync(ledger, lines.join('\n') + '\n', 'utf8');
  const warden = join(root, 'warden.md');
  writeFileSync(warden, wardenFor(ids), 'utf8');
  const orch = join(root, 'orch.json');
  writeFileSync(orch, JSON.stringify(orchPayload(ids)), 'utf8');
  const agents = join(root, 'agents.json');
  writeFileSync(agents, JSON.stringify(agentPayload(ids.map(SESSION))), 'utf8');
  return { root, ledger, warden, orch, agents };
}

function runScriptAt(scriptPath, ledger, warden, extra = {}) {
  const args = [scriptPath, '--ledger', ledger, '--warden', warden];
  if (extra.orchestrator !== undefined) args.push('--orchestrator', extra.orchestrator);
  if (extra.agentList !== undefined) args.push('--agent-list', extra.agentList);
  if (extra.workerShow !== undefined) args.push('--worker-show', extra.workerShow);
  if (extra.workerRead !== undefined) args.push('--worker-read', extra.workerRead);
  if (extra.dispatchFacts !== undefined) args.push('--dispatch-facts', extra.dispatchFacts);
  if (extra.mechanismSince !== undefined) args.push('--mechanism-since', extra.mechanismSince);
  // 默认**关掉**语料探测：黑盒用例要封闭（结果不许取决于本机此刻语料库里有什么）。
  // 真语料那一路由 check_recall.py 自己的自检（绿基线③ 仓内自造夹具）覆盖。
  if (!extra.corpus) args.push('--no-corpus');
  for (const id of extra.ignore || []) args.push('--ignore-dispatch', id);
  const r = spawnSync('python', args, {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...(extra.env || {}) },
  });
  let payload = {};
  const lines = String(r.stdout || '').trim().split('\n').filter((x) => x.trim());
  if (lines.length) {
    try {
      payload = JSON.parse(lines[lines.length - 1]);
    } catch {
      payload = { _raw: lines[lines.length - 1] };
    }
  }
  return { code: r.status, payload, stderr: String(r.stderr || '') };
}

function runScript(ledger, warden, extra = {}) {
  return runScriptAt(SCRIPT, ledger, warden, extra);
}

// ── 变异注入：把被测条件改回「修复前」的形态，用例必须翻红 ─────────────────
// 假红修复最危险的失败模式是「用例恒真」：判据其实没被测到，绿是假的。
// ⇒ 每条假红修复的回归用例都带一次变异注入（改回旧行为 ⇒ 必须重新报红）。
//
// opts.target  = 被变异的脚本（默认 check_recall.py）
// opts.extra   = 变异体还需要一起复制过去的同目录模块（脚本 import 同目录模块）
function mutateScript(mutator, opts = {}) {
  const source = opts.target || SCRIPT;
  const root = mkdtempSync(join(tmpdir(), 'check-recall-mut-'));
  const src = readFileSync(source, 'utf8');
  const patched = mutator(src);
  assert.notEqual(patched, src, '变异注入没有生效（源码没变）——变异自证失效，用例可能恒真');
  const target = join(root, basename(source));
  writeFileSync(target, patched, 'utf8');
  // 脚本 import 同目录的模块 ⇒ 一并复制（否则变异体起不来，报错不是判红）
  const extras = opts.extra || (basename(source) === 'check_recall.py' ? ['check_warden_table.py'] : []);
  for (const name of extras) {
    writeFileSync(join(root, name), readFileSync(join(SKILL_DIR, 'scripts', name), 'utf8'), 'utf8');
  }
  return target;
}

// 默认喂夹具编排器与夹具会话枚举（不现场探测）
function runFixture(fx, extra = {}) {
  return runScript(fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    ...extra,
  });
}

test('脚本存在且自检通过（先红后绿的正向锚点）', () => {
  mustHaveScript();
  const r = spawnSync('python', [SCRIPT, '--self-test'], {
    encoding: 'utf8',
    timeout: 180_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 0, `自检未通过：${r.stdout}${r.stderr}`);
});

test('绿夹具：三数对账通过（2/2/2）且编排器/会话枚举两路都通', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const r = runFixture(fx);
  assert.equal(r.code, 0, `绿夹具必须 exit 0：${JSON.stringify(r.payload)}`);
  assert.equal(r.payload.ok, true);
  assert.equal(r.payload.dispatched, 2);
  assert.equal(r.payload.reported, 2);
  assert.equal(r.payload.distilled, 2);
  assert.equal(r.payload.main_agent_rows, 1);
  // 召回链两路：编排器派工集合 + 会话枚举
  assert.equal(r.payload.orchestrator, 'ok');
  assert.equal(r.payload.agent_list, 'ok');
  assert.equal(r.payload.linked, 2);
  assert.equal(r.payload.recalled_session, 2);
  // 召回数拆成两个：枚举命中 vs 语料命中（第十四封 §五）
  assert.equal(r.payload.recalled_corpus, 0, '没喂语料事实时 recalled_corpus 应为 0');
  assert.equal(r.payload.recalled, undefined, '旧的歧义字段 recalled 必须已移除');
});

test('红：回报文件缺失 ⇒ 三数不平 ⇒ 非零退出', () => {
  mustHaveScript();
  const fx = buildFixtures();
  rmSync(join(fx.root, 'reports', `task-${IDS[1]}.md`), { force: true });
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '缺回报必须非零退出');
  assert.equal(r.payload.ok, false);
  assert.equal(r.payload.reported, 1);
  assert.ok(r.payload.problems.some((p) => p.includes('三数对账')), '应点名三数对账不平');
});

test('红：踩坑账为空 ⇒ 被点名', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const p = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  writeFileSync(
    p,
    readFileSync(p, 'utf8').replace(
      '- 当时以为：台账要回写改 dispatched 行\n  实际是：last-wins 追加即可\n  教训是：别为省一行去改旧行',
      '无'
    ),
    'utf8'
  );
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '踩坑账为空必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('第 5 段') && p.includes('踩坑账')),
    `应点名第 5 段踩坑账为空，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：踩坑账某条缺「教训是」⇒ 逐条三要素门禁点名那一条', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const p = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  const text = readFileSync(p, 'utf8');
  // 加一条**只写两要素**的踩坑 ⇒ 逐条判据必须点名第 2 条（不是只判整段非空）
  writeFileSync(
    p,
    text.replace(
      '## 6. 经验候选',
      '- 当时以为：台账要回写改 dispatched 行\n  实际是：last-wins 追加即可\n\n## 6. 经验候选'
    ),
    'utf8'
  );
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '踩坑账某条缺三要素必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('第 5 段') && p.includes('教训是')),
    `应点名缺「教训是」的那一条，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：证据段被改 ⇒ 被点名', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const p = join(fx.root, 'reports', `task-${IDS[1]}.md`);
  writeFileSync(p, readFileSync(p, 'utf8').replace('## 3. 证据', '## 3. 别的段'), 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '证据段缺失必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('第 3 段') && p.includes('证据')),
    `应点名第 3 段证据，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：裁决表漏掉一个子代理 ⇒ 漏蒸被点名', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const short = fx.warden.replace(/\n\| 簇2[^\n]*\n/, '\n');
  writeFileSync(fx.warden, short, 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '漏蒸必须非零退出');
  assert.ok(r.payload.problems.some((p) => p.includes('漏蒸')), '应点名漏蒸');
});

test('红：台账行坏 ⇒ 格式问题被点名（坏行与缺字段行都要点名）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  // 一行坏 JSON + 一行缺必填字段：两类格式问题都必须被点名（只点一类 = 漏判）
  writeFileSync(fx.ledger, 'not json\n{"dispatch_id":"ctx_x"}\n', 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '坏台账必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('合法 JSON')),
    `应点名「不是合法 JSON」，实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    r.payload.problems.some((p) => p.includes('缺必填字段')),
    `应点名「缺必填字段」，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：台账行不是合法 JSON ⇒ 点名「合法 JSON」', () => {
  mustHaveScript();
  const fx = buildFixtures();
  // 只有一行坏 JSON（不混别的违规）——否则「缺必填字段」也会命中，点名不精确
  writeFileSync(fx.ledger, 'not json\n', 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '坏台账必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('合法 JSON')),
    `应点名「不是合法 JSON」，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：台账缺必填字段（worktree）⇒ 点名字段名', () => {
  mustHaveScript();
  // 单派工夹具：缺 worktree 时三个数仍能对上（否则测的是三数对账不是字段判据）
  const fx = buildFixtures([IDS[0]]);
  const { ledgerRow: _unused } = { ledgerRow: null };
  const entry = ledgerRow(IDS[0]);
  delete entry.worktree;
  writeFileSync(fx.ledger, JSON.stringify(entry) + '\n', 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '缺必填字段必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('缺必填字段') && p.includes('worktree')),
    `应点名缺必填字段 worktree，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：落库数对不上号（总数相等但换了 dispatch_id）⇒ 漏蒸 + 来源锚被点名', () => {
  mustHaveScript();
  const fx = buildFixtures();
  // 把第二个子代理的来源换成台账之外的 id：落库数仍是 2，但真实派工 ctx_bbb222 没落库
  const swapped = readFileSync(fx.warden, 'utf8').replace(IDS[1], 'ctx_ghost999');
  writeFileSync(fx.warden, swapped, 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '落库对不上号必须非零退出（三数相等也不许放过）');
  assert.ok(
    r.payload.problems.some((p) => p.includes('漏蒸')),
    `应点名漏蒸，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 来源锚零缺失门禁：那个查无此派工的 id 必须被点名
  assert.ok(
    r.payload.problems.some((p) => p.includes('来源锚') && p.includes('ctx_ghost999')),
    `应点名来源锚 ctx_ghost999，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('绿：派工还没回报（dispatched）⇒ 归「尚未回报」not_yet_reported，不判红（协调者裁决 2026-12-27）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  writeFileSync(
    fx.ledger,
    JSON.stringify(ledgerRow('ctx_pending', {
      status: 'dispatched',
      ended_at: undefined,
      report_path: undefined,
      outcome: undefined,
      orca_session_id: undefined,
      linked_at: undefined,
    })) + '\n',
    'utf8'
  );
  // 编排器必须把 ctx_pending 也盖进去（否则台账有、编排器无 ⇒ 假红「台账与事实源漂移」）；
  // IDS 留在编排器里是为了让夹具 warden 的来源锚仍属于派发集合（否则假红 J8）。
  // IDS 在编排器有、台账无 ⇒ 「派工未记账」要过三道闸（在域内∧已收尾∧同 run），
  // 这里 LB 查不到（域判定 undetermined）⇒ 只记可见结论，不判红。
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, ['ctx_pending'])), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `在跑未回报的派工应判绿：${JSON.stringify(r.payload.problems)}`);
  assert.deepEqual(r.payload.pending_dispatch, ['ctx_pending']);
  assert.deepEqual(r.payload.not_yet_reported, ['ctx_pending']);
  assert.ok(
    !r.payload.problems.some((p) => p.includes('缺回报')),
    `未回报的在跑派工不许判「缺回报」（裁决 3），实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：编排器有、台账无 + 在域内 + 已收尾 ⇒ 「派工未记账」被点名', () => {
  mustHaveScript();
  const fx = buildFixtures();
  // 编排器（事实源）多派了一个工，台账没记 ⇒ 漏蒸不可检出 ⇒ 必须红。
  // 判红要三道闸同时成立（第十四封 D1 + J13）：在域内（LB ≥ T）∧ 已收尾 ∧ 属于本 run。
  // 夹具的 T = 台账 min(started_at) = 2026-12-26T10:00:00+08:00 ⇒ LB 取 11:00（≥ T）。
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, ['ctx_extra999'])), 'utf8');
  const facts = join(fx.root, 'facts.json');
  writeFileSync(facts, JSON.stringify({
    ctx_extra999: { lb: '2026-12-26T11:00:00+08:00', ub: '2026-12-26T12:00:00+08:00' },
  }), 'utf8');
  const r = runFixture(fx, { dispatchFacts: facts });
  assert.notEqual(r.code, 0, '派工未记账必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('派工未记账') && p.includes('ctx_extra999')),
    `应点名派工未记账 ctx_extra999，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('绿：编排器有、台账无但域判定 unknown ⇒ 不判红，但必须可见（unaccounted_deferred）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, ['ctx_extra999'])), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `域判定 unknown 时不该判红：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    !r.payload.problems.some((p) => p.includes('派工未记账')),
    `域判定 unknown 时不该出现「派工未记账」：${JSON.stringify(r.payload.problems)}`
  );
  const deferred = (r.payload.unaccounted_deferred || []).find(
    (d) => d.dispatch_id === 'ctx_extra999'
  );
  assert.ok(deferred, '未判红的差集必须可见（unaccounted_deferred），不许静默消失');
  assert.equal(deferred.in_domain, false, '域判定 unknown ⇒ in_domain 闸没过');
});

test('绿：D4 取数域 —— 别的会话的派工（编排器有、台账无）不许进三数、不许判漏蒸/缺回报', () => {
  mustHaveScript();
  const fx = buildFixtures();
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, ['ctx_extra999'])), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `别的会话的派工不该让本台账判红：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    !r.payload.problems.some((p) => p.includes('ctx_extra999')),
    `别的会话的派工不许出现在本台账的判词里：${JSON.stringify(r.payload.problems)}`
  );
  assert.equal(r.payload.dispatched, 2);
  assert.equal(r.payload.reported, 2);
  assert.equal(r.payload.distilled, 2);
});

test('绿：D4 —— 编排器多出来的派工不许把派发数带上去（三数只从被检查的台账算）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, ['ctx_extra999'])), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.payload.dispatched, 2, `派发数只算被检查的台账（2），实际 ${r.payload.dispatched}`);
  assert.equal(r.payload.reported, 2);
  assert.equal(r.payload.distilled, 2);
});

test('显式豁免（--ignore-dispatch）⇒ 不红但要记进输出（不许无声消失）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, ['ctx_extra999'])), 'utf8');
  const r = runFixture(fx, { ignore: ['ctx_extra999'] });
  assert.equal(r.code, 0, `豁免后应绿：${JSON.stringify(r.payload)}`);
  assert.ok(r.payload.ignored_dispatch.includes('ctx_extra999'), '豁免的派工必须记进输出');
});

test('红：台账有、同 run 的编排器没有 ⇒ 「台账与事实源漂移」被点名', () => {
  mustHaveScript();
  const fx = buildFixtures();
  // 编排器只认第一个派工；第二个台账里有 ⇒ 同 run 内漂移
  writeFileSync(fx.orch, JSON.stringify(orchPayload([IDS[0]])), 'utf8');
  const show = join(fx.root, 'show.json');
  writeFileSync(show, JSON.stringify({ [IDS[1]]: { runId: 'run_demo' } }), 'utf8');
  const r = runFixture(fx, { workerShow: show });
  assert.notEqual(r.code, 0, '同 run 漂移必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('漂移') && p.includes(IDS[1])),
    `应点名台账与事实源漂移 ${IDS[1]}，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 判词必须落到「同 run」这一支（worker-show 已证明该派工属本 run）——与 :1414 的
  // 「编排器没有这个派工」可区分；否则把 :1408 同 run 红线改坏（if False）会静默漂移到 :1414 而逃过断言。
  assert.ok(
    r.payload.problems.some((p) => p.includes('同 run 的编排器没有') && p.includes(IDS[1])),
    `同 run 漂移必须由「同 run 的编排器没有」判词点名（不许与「编排器没有这个派工」混同），实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('绿：跨 run 的台账派工记 out_of_scope（不是漂移，不红）', () => {
  mustHaveScript();
  const cross = 'ctx_otherrun';
  const fx = buildFixtures([...IDS, cross]);
  // 编排器只认本 run 的两个；第三个属别的 run（worker-show 给出别的 runId）
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS)), 'utf8');
  const show = join(fx.root, 'show.json');
  writeFileSync(show, JSON.stringify({ [cross]: { runId: 'run_other' } }), 'utf8');
  const r = runFixture(fx, { workerShow: show });
  assert.equal(r.code, 0, `跨 run 不该判红：${JSON.stringify(r.payload)}`);
  assert.ok(r.payload.out_of_scope.includes(cross), `跨 run 的派工应记 out_of_scope：${JSON.stringify(r.payload)}`);
});

test('绿：会话 id 不在当前枚举里 ⇒ 不判红，但必须点名到 unverified_session（枚举是有界活视图）', () => {
  mustHaveScript();
  const fx = buildFixtures([IDS[0]]);
  writeFileSync(fx.ledger, JSON.stringify(ledgerRow(IDS[0], { orca_session_id: 'sess-missing' })) + '\n', 'utf8');
  const r = runFixture(fx);
  // 实测：`orca agent list --json` 是有界活视图，已释放的 worker 会掉出列表，
  // 但 `orca agent read <orcaSessionId>` 仍能读 ⇒ 枚举查不到 ≠ 召回链断 ⇒ 不判红。
  assert.equal(r.code, 0, `枚举查不到不该判红：${JSON.stringify(r.payload)}`);
  assert.equal(r.payload.ok, true);
  assert.ok(
    (r.payload.unverified_session || []).some(
      (u) => u.dispatch_id === IDS[0] && u.orca_session_id === 'sess-missing'
    ),
    `枚举查不到的会话应被点名到 unverified_session，实际：${JSON.stringify(r.payload.unverified_session)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('查不到')),
    `枚举查不到不该进 problems，实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.equal(r.payload.recalled_session, 0, '枚举查不到时 recalled_session（枚举命中数）应为 0');
  assert.equal(r.payload.recalled_corpus, 0, '没喂语料事实时 recalled_corpus（语料命中数）应为 0');
});

test('绿：D3 分支不崩 —— linked 行的会话不在枚举里 ⇒ 出 JSON 判定，不出 traceback', () => {
  mustHaveScript();
  const fx = buildFixtures([IDS[0]]);
  // status=linked + 会话不在枚举里 = D3 本来就要判的那条分支。
  // 之前 read_map 在 D3 段之后才绑定 ⇒ 走到这里直接 UnboundLocalError（脚本崩，不出判定）。
  writeFileSync(
    fx.ledger,
    JSON.stringify(ledgerRow(IDS[0], {
      status: 'linked',
      orca_session_id: 'sess-evicted',
      report_path: undefined,
      ended_at: undefined,
      outcome: undefined,
    })) + '\n',
    'utf8'
  );
  const r = runFixture(fx);
  assert.ok(
    !/Traceback|UnboundLocalError/.test(r.stderr),
    // 报错信息带 stderr 的**头尾**两截：异常类型在 traceback 末尾（UnboundLocalError
    // 之类），只截头 400 字会把它截掉 ⇒ 复现者看不到「到底是哪个错」。
    `不该崩（traceback）：${r.stderr.slice(0, 400)} …尾… ${r.stderr.slice(-300)}`
  );
  assert.ok(r.payload.problems, '脚本必须输出 JSON 判定（problems 段存在）');
  assert.ok(
    Object.prototype.hasOwnProperty.call(r.payload, 'session_evicted_detail'),
    'D3 分支应留下判定记录（session_evicted_detail）'
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('会话被回收')),
    `D3 四条未同时成立时不该判会话被回收，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：回报路径串号（指向别的 dispatch 的回报）⇒ 防串号被点名', () => {
  mustHaveScript();
  const fx = buildFixtures();
  writeFileSync(
    fx.ledger,
    JSON.stringify(ledgerRow(IDS[0], { report_path: `reports/task-${IDS[1]}.md` })) + '\n' +
      JSON.stringify(ledgerRow(IDS[1])) + '\n',
    'utf8'
  );
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '回报串号必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('防串号')),
    `应点名回报路径防串号，实际：${JSON.stringify(r.payload.problems)}`
  );
});

// ── 防串号补漏：一份回报顶两个派工（落点不带 id）不许假绿 ─────────────────────
// 为什么要有这条用例：防串号原来只在「落点串里出现 ctx_ token」时才比对
// ⇒ 一份**不带 id** 的回报被两个 done 行同时指认时，两边都「比不出问题」
// ⇒ exit 0 假绿（实测缺陷：两份 done 行都指向同一个 shared.md）。
// 落点不带本派工 id = J2「落点 id == 台账 dispatch_id」违约 ⇒ 判红且两个派工都点名。
test('红：两份派工指向同一个不带 id 的回报 ⇒ 判红且两个派工都点名', () => {
  mustHaveScript();
  const root = mkdtempSync(join(tmpdir(), 'check-recall-shared-'));
  const reports = join(root, 'reports');
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, 'shared.md'),
    REPORT.replace('{done_means}', DONE_MEANS).replaceAll('{did}', IDS[0]), 'utf8');
  const lines = IDS.map((did) => JSON.stringify(ledgerRow(did, { report_path: 'reports/shared.md' })));
  const ledger = join(root, '.local', 'subagent-ledger', 'sess-shared.jsonl');
  mkdirSync(join(root, '.local', 'subagent-ledger'), { recursive: true });
  writeFileSync(ledger, lines.join('\n') + '\n', 'utf8');
  const warden = join(root, 'warden.md');
  writeFileSync(warden, wardenFor(IDS), 'utf8');
  const orch = join(root, 'orch.json');
  writeFileSync(orch, JSON.stringify(orchPayload(IDS)), 'utf8');
  const agents = join(root, 'agents.json');
  writeFileSync(agents, JSON.stringify(agentPayload(IDS.map(SESSION))), 'utf8');

  const r = runScript(ledger, warden, { orchestrator: orch, agentList: agents });
  assert.notEqual(r.code, 0, '一份回报顶两个派工必须非零退出（修前实测是 0 = 假绿）');
  const named = r.payload.problems.filter((p) => p.includes('没有带本派工的 dispatch_id'));
  assert.equal(named.length, 2, `两个派工都该被点名，实际：${JSON.stringify(r.payload.problems)}`);
  for (const did of IDS) {
    assert.ok(
      r.payload.problems.some((p) => p.includes('没有带本派工的 dispatch_id') && p.includes(did)),
      `必须点名 ${did}，实际：${JSON.stringify(r.payload.problems)}`
    );
  }

  // 变异注入：把「落点必须带本派工 id」那半改回修复前 ⇒ 必须回到 exit 0（证明本用例不是恒绿）
  const mutated = mutateScript((src) => {
    const out = src.replace('if not tokens and dispatch_id not in landing:', 'if False:');
    assert.notEqual(out, src, '变异注入没有生效（源码没变）——变异自证失效');
    return out;
  });
  const m = runScriptAt(mutated, ledger, warden, {
    orchestrator: orch, agentList: agents, corpus: false,
  });
  assert.equal(
    m.code, 0,
    `变异体（删掉「落点必带本派工 id」判据）必须回到 exit 0：${JSON.stringify(m.payload.problems)}`
  );
});

// 防串号的比对面 = **落点串**（台账 report_path 原文 / 落点约定路径），不是解析后的绝对路径：
// 绝对路径里出现的别的 ctx_ token 是工作区目录名，不是落点 id ⇒ 拿它比对会假红。
// （夹具目录名故意带一个别的 ctx_ token，模拟「工作区目录名里恰好有 id 字样」。）
test('绿：落点串带本派工 id、但绝对路径里含别的 ctx_ token ⇒ 不误判串号', () => {
  mustHaveScript();
  const root = mkdtempSync(join(tmpdir(), 'ctx_other999-'));
  const reports = join(root, 'reports');
  mkdirSync(reports, { recursive: true });
  const did = IDS[0];
  writeFileSync(join(reports, `task-${did}.md`),
    REPORT.replace('{done_means}', DONE_MEANS).replaceAll('{did}', did), 'utf8');
  const ledger = join(root, '.local', 'subagent-ledger', 'sess-land.jsonl');
  mkdirSync(join(root, '.local', 'subagent-ledger'), { recursive: true });
  writeFileSync(ledger, JSON.stringify(ledgerRow(did)) + '\n', 'utf8');
  const warden = join(root, 'warden.md');
  writeFileSync(warden, wardenFor([did]), 'utf8');
  const orch = join(root, 'orch.json');
  writeFileSync(orch, JSON.stringify(orchPayload([did])), 'utf8');
  const agents = join(root, 'agents.json');
  writeFileSync(agents, JSON.stringify(agentPayload([SESSION(did)])), 'utf8');

  assert.ok(root.includes('ctx_other999'), '夹具目录名必须带一个别的 ctx_ token，否则本用例测不到');
  const r = runScript(ledger, warden, { orchestrator: orch, agentList: agents });
  assert.equal(r.code, 0, `不该因目录名里的 ctx_ token 判红：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    !r.payload.problems.some((p) => p.includes('防串号')),
    `不该报防串号：${JSON.stringify(r.payload.problems)}`
  );
});

// M1（issue #193）：_landing_string 的**绝对路径去根**分支回归用例。
// 缺口：本文件其它用例的 report_path 全是相对路径，resolve_report 对相对路径不调用
// _landing_string ⇒ 把去根机制改坏（返回绝对路径）测试也不翻红。
// 夹具：report_path 写绝对路径，工作区根目录名带一个别的 ctx_ token，落点文件名逐字 = <dispatch_id>.md。
// 正确行为：去根后落点串 = reports/<dispatch_id>.md（不带工作区目录名的 token）⇒ exit 0 不报防串号。
test('绿：report_path 写绝对路径 + 工作区目录名带别的 ctx_ token ⇒ 去根后不误判串号（M1 去根分支回归）', () => {
  mustHaveScript();
  const root = mkdtempSync(join(tmpdir(), 'ctx_other999-'));
  const did = IDS[0];
  const reports = join(root, 'reports');
  mkdirSync(reports, { recursive: true });
  const reportAbs = join(reports, `${did}.md`);
  writeFileSync(reportAbs,
    REPORT.replace('{done_means}', DONE_MEANS).replaceAll('{did}', did), 'utf8');
  const ledger = join(root, '.local', 'subagent-ledger', 'sess-abs.jsonl');
  mkdirSync(join(root, '.local', 'subagent-ledger'), { recursive: true });
  writeFileSync(ledger,
    JSON.stringify(ledgerRow(did, { report_path: reportAbs })) + '\n', 'utf8');
  const warden = join(root, 'warden.md');
  writeFileSync(warden, wardenFor([did]), 'utf8');
  const orch = join(root, 'orch.json');
  writeFileSync(orch, JSON.stringify(orchPayload([did])), 'utf8');
  const agents = join(root, 'agents.json');
  writeFileSync(agents, JSON.stringify(agentPayload([SESSION(did)])), 'utf8');

  assert.ok(root.includes('ctx_other999'), '工作区目录名必须带一个别的 ctx_ token，否则测不到去根分支');
  assert.equal(basename(reportAbs), `${did}.md`, '落点文件名必须逐字等于 <dispatch_id>.md');
  const r = runScript(ledger, warden, { orchestrator: orch, agentList: agents });
  assert.equal(r.code, 0, `绝对路径去根后不该判红：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    !r.payload.problems.some((p) => p.includes('防串号') || p.includes('dispatch_id 不符')),
    `不该报防串号/落点不符：${JSON.stringify(r.payload.problems)}`
  );

  // 变异自证：改坏 _landing_string 的去根机制（绝对路径直接返回原文）⇒ 本用例必须翻红
  const mutated = mutateScript((src) => {
    const out = src.replace(
      '    if not path.is_absolute():\n        return str(path)\n',
      '    return str(path)\n'
    );
    assert.notEqual(out, src, '变异注入没有生效（源码没变）——变异自证失效');
    return out;
  });
  const m = runScriptAt(mutated, ledger, warden, {
    orchestrator: orch, agentList: agents, corpus: false,
  });
  assert.notEqual(m.code, 0, `变异体（绝对路径不去根）必须翻红：${JSON.stringify(m.payload)}`);
  assert.ok(
    m.payload.problems.some((p) => p.includes('防串号')),
    `变异体应按防串号判红：${JSON.stringify(m.payload.problems)}`
  );
});

test('绿：同一个 task 的两个 dispatch（追问轮次）⇒ 不判重复', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const rows = IDS.map((did) => ledgerRow(did, { task_id: 'task_same' }));
  writeFileSync(fx.ledger, rows.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  const same = orchPayload(IDS);
  for (const w of same.result.workers) w.taskId = 'task_same';
  writeFileSync(fx.orch, JSON.stringify(same), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `同 task 两个 dispatch 不该判红：${JSON.stringify(r.payload)}`);
  assert.equal(r.payload.dispatched, 2, '按 dispatch_id 计数，不按 task_id');
});

test('红：台账的 task_id 与编排器给的 taskId 不一致 ⇒ 点名（抄错号了）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  writeFileSync(fx.ledger, JSON.stringify(ledgerRow(IDS[0], { task_id: 'task_wrong' })) + '\n', 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, 'task_id 不一致必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('task_id') && p.includes('编排器')),
    `应点名 task_id 与编排器不一致，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('红：链接后的派工缺 orca_session_id ⇒ 台账侧硬判据点名（召回把手缺失）', () => {
  mustHaveScript();
  const fx = buildFixtures([IDS[0]]);
  // status=done 但 orca_session_id 为空 ⇒ 召回链没接上（枚举查不查得到都算断）
  const row = ledgerRow(IDS[0]);
  delete row.orca_session_id;
  writeFileSync(fx.ledger, JSON.stringify(row) + '\n', 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '缺 orca_session_id 必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('缺必填字段') && p.includes('orca_session_id')),
    `应点名缺必填字段 orca_session_id，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('绿：worker-read 核验通过 ⇒ transcript_recalled 计入且退出码 0', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const wr = join(fx.root, 'wr.json');
  writeFileSync(wr, JSON.stringify(Object.fromEntries(IDS.map((did) => [did, {
    ok: true, pages: 1, truncated: false, warnings: [], messages: 3, ended: true,
  }]))), 'utf8');
  const r = runFixture(fx, { workerRead: wr });
  assert.equal(r.code, 0, `worker-read 未截断必须绿：${JSON.stringify(r.payload)}`);
  assert.equal(r.payload.worker_read, 'ok');
  assert.equal(r.payload.transcript_recalled, 2);
  assert.deepEqual(r.payload.transcript_truncated, []);
});

test('红：worker-read 报截断 ⇒ 判红并点名该 dispatch_id（静默截断 = 又一次漏蒸）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const wr = join(fx.root, 'wr.json');
  writeFileSync(wr, JSON.stringify({
    [IDS[0]]: {
      ok: true, pages: 1, truncated: true,
      warnings: ['Older journal items were omitted from this page.'],
      messages: 2, ended: true,
    },
    [IDS[1]]: { ok: true, pages: 1, truncated: false, warnings: [], messages: 2, ended: true },
  }), 'utf8');
  const r = runFixture(fx, { workerRead: wr });
  assert.notEqual(r.code, 0, '转录被截断必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('转录召回被截断') && p.includes(IDS[0])),
    `应点名转录召回被截断 ${IDS[0]}，实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.deepEqual(r.payload.transcript_truncated, [IDS[0]]);
});

test('绿：裁决表显式标注「仅取到尾部 N 条」⇒ 截断免红（承认，不静默）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const wr = join(fx.root, 'wr.json');
  writeFileSync(wr, JSON.stringify({
    [IDS[0]]: {
      ok: true, pages: 1, truncated: true,
      warnings: ['Older journal items were omitted from this page.'],
      messages: 2, ended: true,
    },
    [IDS[1]]: { ok: true, pages: 1, truncated: false, warnings: [], messages: 2, ended: true },
  }), 'utf8');
  // 在裁决表里显式标注该派工只取到尾部 ⇒ 判据承认这个事实 ⇒ 不红
  const annotated = readFileSync(fx.warden, 'utf8')
    + `| 截断说明 | 该派工仅取到尾部 12 条 | 提炼 | 用过 | 进 Step 4 | 子代理:${IDS[0]} |\n`;
  writeFileSync(fx.warden, annotated, 'utf8');
  const r = runFixture(fx, { workerRead: wr });
  assert.equal(r.code, 0, `显式标注截断后不该红：${JSON.stringify(r.payload)}`);
  assert.deepEqual(r.payload.transcript_truncated, [IDS[0]], '截断事实仍要报出来');
});

test('红：标注行讲的是别的事（主题叫「构建输出截断」）⇒ 仍判红（泛用词不算标注）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const wr = join(fx.root, 'wr.json');
  writeFileSync(wr, JSON.stringify({
    [IDS[0]]: {
      ok: true, pages: 1, truncated: true,
      warnings: ['Older journal items were omitted from this page.'],
      messages: 2, ended: true,
    },
    [IDS[1]]: { ok: true, pages: 1, truncated: false, warnings: [], messages: 2, ended: true },
  }), 'utf8');
  // 实测踩过的坑：真实裁决表有一行主题叫「构建输出截断」、来源列带着该 dispatch id
  // ⇒ 若泛用词「截断」就算标注，转录截断会被静默放过（判据自己漏检自己）
  const misleading = readFileSync(fx.warden, 'utf8')
    + `| 构建输出截断 | tail -N 吞失败明细 | 合并 | 用过 | 进 Step 4 | 子代理:${IDS[0]} |\n`;
  writeFileSync(fx.warden, misleading, 'utf8');
  const r = runFixture(fx, { workerRead: wr });
  assert.notEqual(r.code, 0, '泛用词（与转录无关的截断）不得当成标注放行');
  assert.ok(
    r.payload.problems.some((p) => p.includes('转录召回被截断') && p.includes(IDS[0])),
    `应仍点名转录召回被截断 ${IDS[0]}，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('绿：worker-read 读不到某个派工 ⇒ 报告项（点名）不判红', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const wr = join(fx.root, 'wr.json');
  writeFileSync(wr, JSON.stringify({
    [IDS[0]]: { ok: false, reason: 'orca 退出码 1', pages: 0, truncated: false, warnings: [], messages: 0, ended: false },
    [IDS[1]]: { ok: true, pages: 1, truncated: false, warnings: [], messages: 1, ended: true },
  }), 'utf8');
  const r = runFixture(fx, { workerRead: wr });
  assert.equal(r.code, 0, `读不到不该判红：${JSON.stringify(r.payload)}`);
  assert.deepEqual(r.payload.transcript_unreadable, [IDS[0]], '读不到的派工必须被点名');
  assert.equal(r.payload.transcript_recalled, 1);
});

test('绿：不核验转录时 worker_read 标 skipped（不许假装核验过）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const r = runFixture(fx);
  assert.equal(r.code, 0, `不核验时不该红：${JSON.stringify(r.payload)}`);
  assert.equal(r.payload.worker_read, 'skipped', '未核验必须显式标 skipped');
  assert.equal(r.payload.transcript_recalled, 0);
});

test('红：死路小节整段留空 ⇒ 点名（死路是最常被压缩丢掉的字段）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const report = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  const text = readFileSync(report, 'utf8');
  writeFileSync(report, text.replace(
    '### 死路\n\n- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通',
    '### 死路'
  ), 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '死路小节整段留空必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('死路')),
    `应点名死路小节为空，实际：${JSON.stringify(r.payload.problems)}`
  );
});

test('绿：死路写「无」（显式声明没有死路）⇒ 不判红（与踩坑账「无」判红故意不同）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const report = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  const text = readFileSync(report, 'utf8');
  writeFileSync(report, text.replace(
    '- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通',
    '无'
  ), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `死路写「无」不该红：${JSON.stringify(r.payload)}`);
});

// ── 裁决 3：「缺回报」只判 done 行；「有回报但没落库」不许把没回报的也算进去 ──────────
// 判据语义闸：文案说「有回报」⇒ 集合必须是 reported − distilled（不是 dispatch − distilled）。
// 写错 ⇒ 同一条派工同时出现在「缺回报」与「有回报但没落库」两条**语义相反**的消息里。
// 协调者裁决 2026-12-27：status=done 却既没回报列也没报告文件 ⇒ 真缺回报（红）；
// dispatched/linked 未回报 ⇒ 归 not_yet_reported（绿，见上面「绿：派工还没回报」用例）。
test('红：done 却没回报没落库的派工 ⇒ 只出现在「缺回报」+ J4，不出现在「有回报但没落库」', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const noreport = 'ctx_noreport1';
  // 台账里加一个「已 done、回报文件不存在、没落库」的派工；裁决表里没有它 ⇒ J4 必须点名。
  // ledgerRow 的 report_path 指向 reports/task-<id>.md，buildFixtures 只为 IDS 造了回报文件
  // ⇒ 这一行的回报文件天然缺失（done 态要求 ended_at/report_path/orca_session_id 齐，schema 满足）。
  writeFileSync(fx.ledger,
    JSON.stringify(ledgerRow(IDS[0])) + '\n'
    + JSON.stringify(ledgerRow(IDS[1])) + '\n'
    + JSON.stringify(ledgerRow(noreport)) + '\n', 'utf8');
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, [noreport])), 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, 'done 却没回报 ⇒ 必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('缺回报的派工') && p.includes(noreport)),
    `该派工必须出现在「缺回报的派工」里，实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    r.payload.problems.some((p) => p.includes('在裁决表里没有任何来源行') && p.includes(noreport)),
    `该派工必须被 J4 点名，实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('尚未回报') && p.includes(noreport)),
    `done 行不许被说成「尚未回报」（那是 in-flight 行的措辞），实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('有回报但没落库')),
    `「既没回报也没落库」不许出现在「有回报但没落库」里（语义相反），实际：${JSON.stringify(r.payload.problems)}`
  );
  // done 行不进「尚未回报」（那是 dispatched/linked 的归处）
  assert.deepEqual(r.payload.not_yet_reported, [],
    `done 行不该进 not_yet_reported，实际：${JSON.stringify(r.payload.not_yet_reported)}`);
});

// ── 缺陷 2：--dispatch-facts 离线入口（补充，不改派工集合） ─────────────────────
test('--dispatch-facts：映射形态 ⇒ 事实数与域判定可见，且派工集合不变', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const facts = join(fx.root, 'facts.json');
  writeFileSync(facts, JSON.stringify({
    [IDS[0]]: { lb: '2026-12-26T10:00:00+08:00', ub: '2026-12-26T10:30:00+08:00' },
  }), 'utf8');
  const r = runFixture(fx, { dispatchFacts: facts });
  assert.equal(r.code, 0, `喂事实不该改变结论：${JSON.stringify(r.payload)}`);
  assert.equal(r.payload.dispatch_facts_count, 1, '应读出 1 条派工事实');
  assert.equal(r.payload.dispatched, 2, 'facts 是补充：派工集合不许被它改变');
  assert.equal(r.payload.scope_by_dispatch[IDS[0]], 'in_domain',
    'facts 的 lb/ub 应参与 D1 域判定（lb >= T ⇒ in_domain）');
});

test('--dispatch-facts：列表形态 + 包一层形态都吃', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const list = join(fx.root, 'facts-list.json');
  writeFileSync(list, JSON.stringify([
    {
      dispatch_id: IDS[1],
      corpus_session_created_at: '2026-12-26T10:00:00+08:00',
      worker_read_ub: '2026-12-26T10:30:00+08:00',
      host: 'local',
    },
  ]), 'utf8');
  const r1 = runFixture(fx, { dispatchFacts: list });
  assert.equal(r1.code, 0, `列表形态不该红：${JSON.stringify(r1.payload)}`);
  assert.equal(r1.payload.dispatch_facts_count, 1);
  assert.equal(r1.payload.scope_by_dispatch[IDS[1]], 'in_domain',
    '别名（corpus_session_created_at / worker_read_ub）应参与 D1 域判定');

  const wrapped = join(fx.root, 'facts-wrapped.json');
  writeFileSync(wrapped, JSON.stringify({
    ok: true,
    result: { dispatchFacts: [{ dispatchId: IDS[0], lb: '2026-12-26T10:00:00+08:00' }] },
  }), 'utf8');
  const r2 = runFixture(fx, { dispatchFacts: wrapped });
  assert.equal(r2.code, 0, `包一层形态不该红：${JSON.stringify(r2.payload)}`);
  assert.equal(r2.payload.dispatch_facts_count, 1);
});

test('--dispatch-facts：编排器没有的 id ⇒ 记 dispatch_facts_only，不扩大派工集合', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const facts = join(fx.root, 'facts-only.json');
  writeFileSync(facts, JSON.stringify({ ctx_facts999: { lb: '2026-12-26T10:00:00+08:00' } }), 'utf8');
  const r = runFixture(fx, { dispatchFacts: facts });
  assert.deepEqual(r.payload.dispatch_facts_only, ['ctx_facts999'],
    '编排器没有的 facts id 必须被点名');
  assert.equal(r.payload.dispatched, 2, 'facts 不许凭空扩大派工集合');
});

test('--dispatch-facts：状态字段冲突 ⇒ 记 dispatch_facts_conflicts（点名，不静默）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const facts = join(fx.root, 'facts-conflict.json');
  writeFileSync(facts, JSON.stringify({
    [IDS[0]]: { host: 'runtime:other', state: 'ready' },
  }), 'utf8');
  const r = runFixture(fx, { dispatchFacts: facts });
  const fields = (r.payload.dispatch_facts_conflicts || []).map((c) => c.field).sort();
  assert.deepEqual(fields, ['host', 'state'],
    `冲突字段必须被点名，实际：${JSON.stringify(r.payload.dispatch_facts_conflicts)}`);
});

test('--dispatch-facts：文件读不了 ⇒ 明确报错（不静默）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const r = runFixture(fx, { dispatchFacts: join(fx.root, 'no-such-facts.json') });
  assert.notEqual(r.code, 0, '读不了事实文件必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('派工事实')),
    `应点名读不了派工事实文件，实际：${JSON.stringify(r.payload.problems)}`
  );
});

// ── 缺陷 4：绿基线③ 的单 dispatch 编排器快照（仓内自造，不依赖仓外夹具） ─────────
test('绿基线③：单 dispatch 快照 + 4 子代理行 + 5 主 agent 行 ⇒ exit 0 / 1-1-1', () => {
  mustHaveScript();
  const root = mkdtempSync(join(tmpdir(), 'check-recall-gb3-'));
  const did = 'ctx_green003';
  const reports = join(root, 'reports');
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, `task-${did}.md`),
    REPORT.replace('{done_means}', DONE_MEANS).replaceAll('{did}', did), 'utf8');
  const ledger = join(root, '.local', 'subagent-ledger', 'sess-gb3.jsonl');
  mkdirSync(join(root, '.local', 'subagent-ledger'), { recursive: true });
  writeFileSync(ledger, JSON.stringify({
    dispatch_id: did, task_id: 'task_003', agent: 'builder', worktree: 'wt-gb3',
    task_brief: '做一件小事', done_means: DONE_MEANS,
    started_at: '2026-12-26T10:00:00+08:00', ended_at: '2026-12-26T10:20:00+08:00',
    status: 'done', report_path: `reports/task-${did}.md`, outcome: 'succeeded',
    orca_session_id: `sess-${did}`, workspace: 'wt-gb3',
    linked_at: '2026-12-26T10:05:00+08:00',
  }) + '\n', 'utf8');
  const rows = ['| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 | 来源 |',
    '|---|---|---|---|---|---|'];
  for (let i = 1; i <= 5; i += 1) {
    rows.push(`| 主簇${i} | 主 agent 的工作簇 | 提炼 | 用过 | 进 Step 2 | 主 agent |`);
  }
  for (let i = 1; i <= 4; i += 1) {
    rows.push(`| 子簇${i} | 子 agent 的独立簇 | 提炼 | 用过 | 进 Step 2 | 子代理:${did} |`);
  }
  const warden = join(root, 'warden.md');
  writeFileSync(warden, rows.join('\n') + '\n', 'utf8');
  const orch = join(root, 'orch.json');
  writeFileSync(orch, JSON.stringify({
    ok: true,
    result: {
      workers: [{
        dispatchId: did, taskId: 'task_003', state: 'succeeded', outcome: 'succeeded',
        liveness: 'exited', agent: 'builder', terminal: 'structworker_gb3',
        terminalState: 'released', workspace: 'wt-gb3::/tmp/wt-gb3', host: 'local',
      }],
      scope: { source: 'bound', run: 'run_gb3' },
    },
  }), 'utf8');

  const r = runScript(ledger, warden, { orchestrator: orch });
  assert.equal(r.code, 0, `绿基线③ 必须 exit 0：${JSON.stringify(r.payload)}`);
  assert.equal(r.payload.dispatched, 1);
  assert.equal(r.payload.reported, 1);
  assert.equal(r.payload.distilled, 1);
  assert.equal(r.payload.rows_by_dispatch[did], 4, '该派工的裁决行数应为 4');
  assert.equal(r.payload.main_agent_rows, 5, '主 agent 行数应为 5');
});

// ── 假红修复：段标题识别（小节编号 N.M 不是段标题） ───────────────────────────
test('绿：第 3 段里的编号小节（`### 3.1 …`）⇒ 不判「第 3 段标题缺证据」', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const p = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  // 忠实回报：第 3 段下面用编号小节展开（契约的小节写法）——小节**不是**段标题
  writeFileSync(
    p,
    readFileSync(p, 'utf8').replace(
      '## 4. 偏离与未决项',
      '### 3.1 需求合同不是从 diff 反推来的\n\n- 合同原文：8 个问题逐条有证据\n\n## 4. 偏离与未决项'
    ),
    'utf8'
  );
  const r = runFixture(fx);
  assert.equal(r.code, 0, `带编号小节的忠实回报必须 exit 0：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    !r.payload.problems.some((x) => x.includes('第 3 段标题')),
    `编号小节不该触发「第 3 段标题」判红，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：段标题正则改回修复前形态 ⇒ 必须重新报出那条假红（证明用例不是恒真）
  const mutated = mutateScript((src) =>
    src.replace(/^SECTION_RE = re\.compile\(.*\)$/m,
      'SECTION_RE = re.compile(r"^#{2,4}\\s*(\\d)\\s*[.、]\\s*(.+?)\\s*$")')
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.notEqual(m.code, 0, '变异体（段标题正则回退）必须非零退出');
  assert.ok(
    m.payload.problems.some((x) => x.includes('第 3 段标题')),
    `变异体必须重新报出「第 3 段标题」假红，实际：${JSON.stringify(m.payload.problems)}`
  );
});

// ── 假红修复：done_means 逐字比对要认引用块（模板要求的写法） ─────────────────
test('绿：done_means 按模板贴成多行引用块（每行带 `>`）⇒ 不判「未逐字复述」', () => {
  mustHaveScript();
  const did = 'ctx_quote001';
  const dm = [
    '### 必须交付的东西',
    '',
    '1. **报告文件**：`<worktree>/.local/review-reports/x.md`，结构：',
    '   - 缺陷清单：每条含编号',
    '2. **worker_done 摘要**：缺陷条数。',
  ].join('\n');
  // 模板（templates/subagent-completion-report.md 第 1 段）要求的写法：原样贴成引用块
  const quoted = dm.split('\n').map((l) => (l.trim() ? `> ${l}` : '>')).join('\n');

  const root = mkdtempSync(join(tmpdir(), 'check-recall-qm-'));
  const reports = join(root, 'reports');
  mkdirSync(reports, { recursive: true });
  writeFileSync(
    join(reports, `task-${did}.md`),
    REPORT.replace('done_means 原文：{done_means}', `done_means 原文：\n\n${quoted}`).replaceAll('{did}', did),
    'utf8'
  );
  const ledger = join(root, '.local', 'subagent-ledger', 'sess-qm.jsonl');
  mkdirSync(join(root, '.local', 'subagent-ledger'), { recursive: true });
  writeFileSync(ledger, JSON.stringify(ledgerRow(did, { done_means: dm })) + '\n', 'utf8');
  const warden = join(root, 'warden.md');
  writeFileSync(warden, wardenFor([did]), 'utf8');
  const orch = join(root, 'orch.json');
  writeFileSync(orch, JSON.stringify(orchPayload([did])), 'utf8');
  const agents = join(root, 'agents.json');
  writeFileSync(agents, JSON.stringify(agentPayload([SESSION(did)])), 'utf8');

  const r = runScript(ledger, warden, { orchestrator: orch, agentList: agents });
  assert.equal(r.code, 0, `按模板贴引用块的忠实回报必须 exit 0：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    !r.payload.problems.some((x) => x.includes('未逐字复述')),
    `引用块写法不该被判「未逐字复述 done_means」，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：比对退回「只折叠空白」⇒ 必须重新报出那条假红（证明用例不是恒真）
  const mutated = mutateScript((src) => {
    let out = src.replace('body = _norm_quote("\\n".join(sec1["body"]))',
      'body = _norm("\\n".join(sec1["body"]))');
    out = out.replace('if _norm_quote(done_means) not in body:',
      'if _norm(done_means) not in body:');
    return out;
  });
  const m = runScriptAt(mutated, ledger, warden, {
    orchestrator: orch,
    agentList: agents,
    corpus: false,
  });
  assert.notEqual(m.code, 0, '变异体（比对退回只折叠空白）必须非零退出');
  assert.ok(
    m.payload.problems.some((x) => x.includes('未逐字复述')),
    `变异体必须重新报出「未逐字复述」假红，实际：${JSON.stringify(m.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 1（major，阻塞）——§1.5 字面写法的三阶段台账被自己的判据脚本判红
//
// 现象（复现）：按 references/subagent-recall.md §1.5 字面写三行
//   ① dispatched 行带全派工列 ② linked 行只带 4 列 ③ done 行只带 3 列
// ⇒ 旧实现逐行要求全量派工列 ⇒ 后两行整行丢弃 ⇒ 末态停在 dispatched
// ⇒ 三数 1 ≠ 0 ≠ 1 并冤枉「缺回报」（那份回报其实存在）。
//
// 修法：字段级合并（后行只覆盖它带来的字段）+ 派工列只在**首行**要求齐全。
// ═══════════════════════════════════════════════════════════════════════════

/** 按 §1.5 字面写法造三阶段台账（首行全列，后续行只带本阶段新增的列）。 */
function stageLedgerRows(did) {
  const first = ledgerRow(did, {
    status: 'dispatched',
    ended_at: undefined,
    report_path: undefined,
    outcome: undefined,
    orca_session_id: undefined,
    workspace: undefined,
    linked_at: undefined,
  });
  delete first.report_path;
  delete first.ended_at;
  delete first.outcome;
  delete first.orca_session_id;
  delete first.workspace;
  delete first.linked_at;
  const linked = {
    dispatch_id: did,
    status: 'linked',
    orca_session_id: SESSION(did),
    workspace: 'wt-demo',
    linked_at: '2026-12-26T10:05:00+08:00',
  };
  const done = {
    dispatch_id: did,
    status: 'done',
    report_path: `reports/task-${did}.md`,
    ended_at: '2026-12-26T10:20:00+08:00',
  };
  return [first, linked, done];
}

test('缺陷 1：按正文 §1.5 字面写的三阶段台账 ⇒ exit 0 / 1-1-1（不许冤枉「缺回报」）', () => {
  mustHaveScript();
  const did = 'ctx_stage001';
  const fx = buildFixtures([did]);
  // 首行带全派工列 + linked 行只带 4 列 + done 行只带 3 列（= §1.5 的写法）
  writeFileSync(fx.ledger, stageLedgerRows(did).map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `§1.5 字面写法必须绿：${JSON.stringify(r.payload.problems)}`);
  assert.equal(r.payload.dispatched, 1, '派发数应为 1');
  assert.equal(r.payload.reported, 1, '回报数应为 1（回报文件真的在）');
  assert.equal(r.payload.distilled, 1, '落库数应为 1');
  assert.ok(
    !r.payload.problems.some((p) => p.includes('缺回报')),
    `不该冤枉「缺回报」：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('缺必填字段')),
    `§1.5 的增量行不该被判「缺必填字段」：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：字段级合并退回**整行 last-wins**（= 修复前形态）⇒ 必须重新报红
  const mutated = mutateScript((src) =>
    src.replace(
      `            merged = entries[dispatch_id]
            for key, val in obj.items():
                if key == "dispatch_id":
                    continue
                if val is None:
                    continue
                if isinstance(val, str) and not val.strip():
                    continue
                merged[key] = val`,
      '            entries[dispatch_id] = dict(obj)  # 变异：整行 last-wins（修复前形态）'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.notEqual(m.code, 0, '变异体（整行 last-wins）必须非零退出（证明用例不是恒真）');
});

test('缺陷 1：台账被压成末行（只剩 done 行）⇒ 派工不许从三数里消失，且要被点名', () => {
  mustHaveScript();
  const did = 'ctx_compress01';
  const fx = buildFixtures([did]);
  // 只留 §1.5 的最后一行（done 行只带 3 列）⇒ 首行缺派工列
  const rows = stageLedgerRows(did);
  writeFileSync(fx.ledger, JSON.stringify(rows[rows.length - 1]) + '\n', 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '压成末行 ⇒ 缺派工列，必须非零退出');
  assert.equal(r.payload.dispatched, 1, '派工不许从三数里消失（仍计入派发数）');
  assert.ok(
    r.payload.problems.some((p) => p.includes('缺必填字段') && p.includes(did)),
    `必须点名这个派工（不许静默丢弃），实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    r.payload.problems.some((p) => p.includes('计入派发数')),
    `判词必须说清它被算成什么（计入派发数），实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：首行缺派工列就整行丢弃（= 修复前形态）⇒ 派工从三数里消失
  const mutated = mutateScript((src) =>
    src.replace(
      '            entries[dispatch_id] = dict(obj)\n            first_line[dispatch_id] = lineno',
      '            first_line[dispatch_id] = lineno\n            continue  # 变异：缺派工列整行丢弃（修复前形态）'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.equal(
    m.payload.dispatched,
    0,
    `变异体（缺派工列整行丢弃）必须让派工从三数里消失（证明用例不是恒真），实际 ${m.payload.dispatched}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 2（major，阻塞）——防串号在路径无 id 时整条空转 ⇒ 一份回报顶两个派工（假绿）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 2：两个派工共用一份无 id 路径的回报 ⇒ 必须判红并点名「落点与 dispatch_id 不符」', () => {
  mustHaveScript();
  const fx = buildFixtures();
  // 两个派工的 report_path 都写 reports/shared.md（路径里没有 ctx_ token ⇒ 旧判据空转）
  const shared = join(fx.root, 'reports', 'shared.md');
  writeFileSync(shared, REPORT.replace('{done_means}', DONE_MEANS).replaceAll('{did}', IDS[0]), 'utf8');
  writeFileSync(
    fx.ledger,
    IDS.map((did) => JSON.stringify(ledgerRow(did, { report_path: 'reports/shared.md' }))).join('\n') + '\n',
    'utf8'
  );
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '一份回报顶两个派工必须非零退出（假绿洞）');
  assert.ok(
    r.payload.problems.some((p) => p.includes('回报落点与台账 dispatch_id 不符')),
    `应点名「回报落点与台账 dispatch_id 不符」，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：归属校验空转（= 修复前形态）⇒ 不再报落点不符 ⇒ 回到 exit 0 假绿
  const mutated = mutateScript((src) =>
    src.replace(
      '    if tokens and all(token == dispatch_id for token in tokens):',
      '    if True:  # 变异：归属校验空转（修复前形态）'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.ok(
    !m.payload.problems.some((p) => p.includes('回报落点与台账 dispatch_id 不符')),
    `变异体（归属校验空转）必须不再报「落点不符」，实际：${JSON.stringify(m.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 4 ——「落库数里有台账之外的 dispatch_id」与 J8 同义双报（判词自相矛盾）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 4：来源锚指向台账与编排器都没有的派工 ⇒ 只报一条（J8），不许同义双报', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const ghost = 'ctx_ghost999';
  const warden = readFileSync(fx.warden, 'utf8')
    + `| 幽灵簇 | 查无此派工的来源行 | 提炼 | 用过 | 进 Step 2 | 子代理:${ghost} |\n`;
  writeFileSync(fx.warden, warden, 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '幽灵锚必须非零退出');
  const hits = r.payload.problems.filter((p) => p.includes(ghost));
  assert.equal(
    hits.length,
    1,
    `同一个幽灵锚只许报一条（J8），实际 ${hits.length} 条：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    hits[0].includes('来源锚'),
    `幽灵锚必须由 J8 点名，实际：${JSON.stringify(hits)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('落库数里有台账之外的 dispatch_id')),
    `同义双报必须删掉（旧判词「落库数里有台账之外的 dispatch_id」），实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：把旧的双报判词加回来 ⇒ 必须重新出现两条
  const mutated = mutateScript((src) =>
    src.replace(
      '    # J8 来源锚零缺失门禁',
      '    problems.append("落库数里有台账之外的 dispatch_id：%s" % "、".join(sorted(anchors_ids - dispatch_set)))  # 变异：旧双报判词\n    # J8 来源锚零缺失门禁'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.ok(
    m.payload.problems.some((p) => p.includes('落库数里有台账之外的 dispatch_id')),
    `变异体（旧双报判词）必须重新报出同义双报，实际：${JSON.stringify(m.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 5 ——来源列贪婪匹配：跟着说明文字的 id 被改坏 ⇒ 假红 + 幽灵锚误报
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 5：来源格不合法（`子代理:ctx_x（独立簇）`）⇒ 只报一条「来源列格式非法」，不许造幽灵锚', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const badCell = '子代理:ctx_x（独立簇）';
  const warden = readFileSync(fx.warden, 'utf8')
    + `| 说明簇 | 来源列带了说明文字 | 提炼 | 用过 | 进 Step 2 | ${badCell} |\n`;
  writeFileSync(fx.warden, warden, 'utf8');
  const r = runFixture(fx);
  const bad = r.payload.problems.filter((p) => p.includes('来源列格式非法'));
  assert.equal(
    bad.length,
    1,
    `一个非法来源格只许报一条格式问题，实际 ${bad.length} 条：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    bad[0].includes(badCell),
    `格式问题必须原文点名那一格，实际：${JSON.stringify(bad)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('来源锚指向不存在的派工') && p.includes('ctx_x')),
    `错字不许被当成幽灵锚报出去，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：整格匹配退回贪婪匹配（= 修复前形态）⇒ 幽灵锚回来、格式问题消失
  const mutated = mutateScript((src) =>
    src.replace(
      '        m = SRC_CELL_RE.match(cell)',
      '        m = SRC_RE.search(cell)  # 变异：贪婪匹配（修复前形态）'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.ok(
    !m.payload.problems.some((p) => p.includes('来源列格式非法')),
    `变异体（贪婪匹配）必须不再报「来源列格式非法」，实际：${JSON.stringify(m.payload.problems)}`
  );
  assert.ok(
    m.payload.problems.some((p) => p.includes('来源锚指向不存在的派工')),
    `变异体（贪婪匹配）必须重新造出幽灵锚，实际：${JSON.stringify(m.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 6 ——J4 措辞按 status 分流：还没回报的派工不许被说成「漏蒸」
//   （按协调者裁决 2026-12-27 改写：对账域 = **成熟行**（done ∪ 已有可读回报）；
//     在跑行（linked/dispatched 且尚无回报）⇒ 归「尚未回报」（not_yet_reported，可见、不判红），
//     不许被说成「漏蒸」——worker 还在跑时台账本来就没有回报行，判「漏蒸」是假红。）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 6（按裁决 3 改写）：已链接但还没回报的派工 ⇒ 归「尚未回报」不判红，也不许被说成「漏蒸」', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const linked = 'ctx_linked01';
  writeFileSync(
    fx.ledger,
    JSON.stringify(ledgerRow(IDS[0])) + '\n'
      + JSON.stringify(ledgerRow(IDS[1])) + '\n'
      + JSON.stringify({
        dispatch_id: linked, task_id: 'task_d01', agent: 'builder', worktree: 'wt-demo',
        task_brief: '做一件小事', done_means: DONE_MEANS,
        started_at: '2026-12-26T10:00:00+08:00', status: 'linked',
        orca_session_id: SESSION(linked), workspace: 'wt-demo',
        linked_at: '2026-12-26T10:05:00+08:00',
      }) + '\n',
    'utf8'
  );
  writeFileSync(fx.orch, JSON.stringify(orchPayload(IDS, [linked])), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `还没回报的 linked 行不该判红：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    (r.payload.not_yet_reported || []).includes(linked),
    `linked 行必须归 not_yet_reported（可见），实际：${JSON.stringify(r.payload.not_yet_reported)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('漏蒸') && p.includes(linked)),
    `还没回报的派工不许被说成「漏蒸」（措辞按 status 分流），实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('尚未回报') && p.includes(linked)),
    `「尚未回报」只进 not_yet_reported 可见字段，不许进 problems，实际：${JSON.stringify(r.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 7 ——用法错与「有缺口」共用退出码 1（正文 §4.5 写的是 2）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 7：不带参数调用 ⇒ exit 2（用法错，与正文 §4.5 一致）', () => {
  mustHaveScript();
  const r = spawnSync('python', [SCRIPT], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 2, `用法错必须 exit 2，实际 ${r.status}：${r.stdout}${r.stderr}`);
  // 变异注入：退出码退回 1 ⇒ 必须不再满足「exit 2」
  const mutated = mutateScript((src) =>
    src.replace(
      '"problems": ["缺 --ledger 或 --warden（或用 --self-test）"]}, 2)',
      '"problems": ["缺 --ledger 或 --warden（或用 --self-test）"]}, 1)  # 变异：用法错退回 1'
    )
  );
  const m = spawnSync('python', [mutated], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(m.status, 1, `变异体（用法错退回 1）必须 exit 1，实际 ${m.status}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 8 ——extract_signals：--db 找不到库给 1、探测失败给 2（同一语义两个退出码）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 8：extract_signals --db 指向不存在的库 ⇒ exit 2（与探测失败同码）', () => {
  assert.ok(existsSync(EXTRACT_SCRIPT), `extract_signals.py 不存在（路径：${EXTRACT_SCRIPT}）`);
  const missing = join(mkdtempSync(join(tmpdir(), 'extract-db-')), 'no-such.sqlite');
  const r = spawnSync('python', [EXTRACT_SCRIPT, '--db', missing], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 2, `语料真源不可得必须 exit 2，实际 ${r.status}：${r.stdout}${r.stderr}`);
  assert.ok(
    String(r.stdout || '').includes('语料真源探测失败'),
    `应明确说「语料真源探测失败」，实际：${r.stdout}`
  );
  // 变异注入：--db 分支退回 exit 1 ⇒ 必须不再满足「exit 2」
  const mutated = mutateScript(
    (src) =>
      src.replace(
        `            resolved = resolve_corpus_db(explicit=args.db)
        except CorpusDbError as exc:
            reply({"ok": False, "error": "语料真源探测失败：%s" % exc,
                   "hint": "用 --host opencode|zcode 指定宿主，或用 --db 显式给路径（不回退到旧库）"}, 2)`,
        `            resolved = resolve_corpus_db(explicit=args.db)
        except CorpusDbError as exc:
            reply({"ok": False, "error": "语料真源探测失败：%s" % exc,
                   "hint": "用 --host opencode|zcode 指定宿主，或用 --db 显式给路径（不回退到旧库）"}, 1)  # 变异：--db 分支退回 1（修复前形态）`
      ),
    { target: EXTRACT_SCRIPT, extra: ['host_corpus.py'] }
  );
  const m = spawnSync('python', [mutated, '--db', missing], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(m.status, 1, `变异体（--db 分支退回 1）必须 exit 1，实际 ${m.status}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 9 ——J10 标注用子串比对：ctx_ab 的截断能被 ctx_abc 的标注豁免掉（假绿面）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 9：标注写给别的 id（ctx_abc）⇒ 不许豁免 ctx_ab 的转录截断', () => {
  mustHaveScript();
  const ab = 'ctx_ab';
  const abc = 'ctx_abc';
  const fx = buildFixtures([ab, abc]);
  const wr = join(fx.root, 'wr.json');
  writeFileSync(wr, JSON.stringify({
    [ab]: {
      ok: true, pages: 1, truncated: true,
      warnings: ['Older journal items were omitted from this page.'],
      messages: 2, ended: true,
    },
    [abc]: { ok: true, pages: 1, truncated: false, warnings: [], messages: 2, ended: true },
  }), 'utf8');
  // 标注行里写的是 ctx_abc —— 子串判会把 ctx_ab 的截断也豁免掉（判据漏检自己）
  const annotated = readFileSync(fx.warden, 'utf8')
    + `| 截断说明 | 该派工仅取到尾部 12 条 | 提炼 | 用过 | 进 Step 4 | 子代理:${abc} |\n`;
  writeFileSync(fx.warden, annotated, 'utf8');
  const r = runFixture(fx, { workerRead: wr });
  assert.notEqual(r.code, 0, 'ctx_ab 的截断不许被 ctx_abc 的标注豁免（子串判 = 假绿）');
  assert.ok(
    r.payload.problems.some((p) => p.includes('转录召回被截断') && p.includes(ab)),
    `应仍点名 ctx_ab 的转录截断，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：标注 id 退回子串比对（= 修复前形态）⇒ ctx_ab 被豁免、不再报红
  const mutated = mutateScript((src) =>
    src.replace(
      'annotated = any(_id_in_line(did, line) and any(mark in line for mark in ANNOTATION_MARKERS)',
      'annotated = any(did in line and any(mark in line for mark in ANNOTATION_MARKERS)  # 变异：子串比对（修复前形态）'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    workerRead: wr,
    corpus: false,
  });
  assert.ok(
    !m.payload.problems.some((p) => p.includes('转录召回被截断') && p.includes(ab)),
    `变异体（子串比对）必须豁免掉 ctx_ab，实际：${JSON.stringify(m.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 10 ——第 5 段里一句合法的引导语被当成一条踩坑 ⇒ 「缺要素」假红
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 10：第 5 段首个列表项前的引导语 ⇒ 不判「第 5 段缺要素」（散文不是条目）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const p = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  const text = readFileSync(p, 'utf8');
  writeFileSync(
    p,
    text.replace(
      '## 5. 踩坑账\n\n- 当时以为：',
      '## 5. 踩坑账\n\n本段逐条记录当时以为与实际的偏差，每条都要能落到动作上。\n\n- 当时以为：'
    ),
    'utf8'
  );
  const r = runFixture(fx);
  assert.equal(r.code, 0, `段说明（散文）不该判红：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    !r.payload.problems.some((x) => x.includes('第 5 段')),
    `散文不该触发「第 5 段」判红，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：散文又当条目（= 修复前形态）⇒ 必须重新报出那条假红
  const mutated = mutateScript((src) =>
    src.replace(
      `        elif cur is not None:
            cur[1].append(stripped)
        # else：首个列表项之前的散文 ⇒ 段说明，忽略（不是条目）`,
      `        elif cur is not None:
            cur[1].append(stripped)
        else:
            cur = (idx, [stripped])  # 变异：散文当条目（修复前形态）`
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.notEqual(m.code, 0, '变异体（散文当条目）必须非零退出（证明用例不是恒真）');
  assert.ok(
    m.payload.problems.some((x) => x.includes('第 5 段')),
    `变异体必须重新报出「第 5 段」假红，实际：${JSON.stringify(m.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 11 ——同一 join key 归一写了两份且行为不同（违反「一个领域一个权威实现」）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 11：工作区归一只许有一份实现（check_recall 复用 host_corpus 的）', () => {
  mustHaveScript();
  const src = readFileSync(SCRIPT, 'utf8');
  assert.ok(
    !/^def normalize_workspace\(/m.test(src),
    'check_recall.py 不许自己再写一份 normalize_workspace（两份行为不同 ⇒ join 时好时坏）'
  );
  assert.ok(
    /host_corpus\.normalize_workspace\(/.test(src),
    'check_recall.py 必须复用 host_corpus.normalize_workspace（唯一实现）'
  );
  // 变异注入：把一份本地实现塞回去 ⇒ 哨兵必须抓到（证明用例不是恒真）
  const mutated = mutateScript((src) =>
    src.replace(
      'def resolve_threshold(',
      `def normalize_workspace(value):  # 变异：本地第二份实现
    return str(value or "").strip().lower()


def resolve_threshold(`
    )
  );
  const mSrc = readFileSync(mutated, 'utf8');
  assert.ok(
    /^def normalize_workspace\(/m.test(mSrc),
    '变异体（塞回本地实现）必须被哨兵抓到（证明用例不是恒真）'
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 12 ——scope=all（现场默认路径）下「台账与事实源漂移」永不出现
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 12：scope=all 下台账有、编排器没有 ⇒ 必须点名「漂移」（默认路径也要红）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  // 编排器（scope=all，现场默认形态）只列第一个派工；台账里有两个 ⇒ 漂移
  writeFileSync(fx.orch, JSON.stringify(orchPayload([IDS[0]], [], 'all')), 'utf8');
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, 'scope=all 下的漂移必须非零退出');
  assert.ok(
    r.payload.problems.some((p) => p.includes('漂移') && p.includes(IDS[1])),
    `应点名台账与事实源漂移 ${IDS[1]}，实际：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    r.payload.problems.some((p) => p.includes('漂移')),
    `漂移判词必须点名「漂移」，实际：${JSON.stringify(r.payload.problems)}`
  );
  // 变异注入：漂移红线退回「只在 scope=bound/flag 时」（= 修复前形态）⇒ 不再报漂移
  const mutated = mutateScript((src) =>
    src.replace(
      '        if did not in orch.known:\n            if orch.page_cap_hit or orch.status != "ok":',
      '        if did not in orch.known and orch.scope_source in ("bound", "flag"):  # 变异：漂移红线退回（修复前形态）\n            if orch.page_cap_hit or orch.status != "ok":'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.ok(
    !m.payload.problems.some((p) => p.includes('漂移')),
    `变异体（漂移红线退回）必须不再报漂移，实际：${JSON.stringify(m.payload.problems)}`
  );
});

test('缺陷 12 补完：编排器列表撞页数上限（_page_cap_hit）⇒「不在 known」不可靠 ⇒ 记 unverified_scope、不判红（带反向对照）', () => {
  mustHaveScript();
  const fx = buildFixtures(); // 台账有 IDS[0]、IDS[1]
  // 编排器只列 IDS[0]，且结果带 _page_cap_hit（列表被页数上限截断 ⇒「IDS[1] 不在 known」可能是没翻到的假象）
  const capped = orchPayload([IDS[0]]);
  capped.result._page_cap_hit = true;
  writeFileSync(fx.orch, JSON.stringify(capped), 'utf8');
  const r = runFixture(fx);
  assert.equal(r.code, 0, `撞页数上限时不许判红（「不在 known」不可靠，宁可不红）：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    (r.payload.unverified_scope || []).includes(IDS[1]),
    `撞页数上限 ⇒ IDS[1] 应记 unverified_scope（可见、不点名漂移）：${JSON.stringify(r.payload)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('漂移') && p.includes(IDS[1])),
    `撞页数上限时不许点名漂移：${JSON.stringify(r.payload.problems)}`
  );
  // 反向对照：同样只列 IDS[0]、但**不带** _page_cap_hit ⇒ 列表完整 ⇒「不在 known」可靠 ⇒ 必须判红（漂移）
  writeFileSync(fx.orch, JSON.stringify(orchPayload([IDS[0]])), 'utf8');
  const r2 = runFixture(fx);
  assert.notEqual(r2.code, 0, '没有页数上限信号时，台账有、编排器没有 ⇒ 必须判红（漂移）');
  assert.ok(
    r2.payload.problems.some((p) => p.includes('漂移') && p.includes(IDS[1])),
    `无页数上限信号应点名漂移 ${IDS[1]}：${JSON.stringify(r2.payload.problems)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 14 ——J11 两个失败形态里「完全没有该小节 ⇒ 红」这一半没有用例
//            （把分支改成 if False 后自检与黑盒双双保持全绿）
// ═══════════════════════════════════════════════════════════════════════════

test('缺陷 14：回报里完全没有「### 死路」小节 ⇒ 非零退出且判词含「死路」', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const report = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  const text = readFileSync(report, 'utf8');
  // 整段小节连标题一起删掉（= 第一种失败形态：缺小节；不是第二种：留空）
  writeFileSync(
    report,
    text.replace('### 死路\n\n- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通\n\n', ''),
    'utf8'
  );
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '缺「死路」小节必须非零退出');
  const deadEnd = r.payload.problems.filter((p) => p.includes('死路'));
  assert.ok(deadEnd.length >= 1, `应点名死路，实际：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    deadEnd.some((p) => p.includes('缺第 4 段')),
    `缺小节这一形态必须单独点名（不许与「留空」合并成一句话），实际：${JSON.stringify(deadEnd)}`
  );
  // 变异注入：缺小节分支判成「没缺」（= 修复前形态：if False）⇒ 「缺小节」这半的判词必须消失
  const mutated = mutateScript((src) =>
    src.replace(
      '    if not has_dead_end:',
      '    if False:  # 变异：缺小节分支不判红（修复前形态）'
    )
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    corpus: false,
  });
  assert.ok(
    !m.payload.problems.some((p) => p.includes('缺第 4 段')),
    `变异体（缺小节分支不判红）必须不再说「缺第 4 段」，实际：${JSON.stringify(m.payload.problems)}`
  );
});

test('缺陷 14（第二种形态）：「### 死路」小节留空 ⇒ 判词与「缺小节」形态必须可区分', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const report = join(fx.root, 'reports', `task-${IDS[0]}.md`);
  const text = readFileSync(report, 'utf8');
  writeFileSync(
    report,
    text.replace(
      '### 死路\n\n- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通',
      '### 死路'
    ),
    'utf8'
  );
  const r = runFixture(fx);
  assert.notEqual(r.code, 0, '死路小节留空必须非零退出');
  const deadEnd = r.payload.problems.filter((p) => p.includes('死路'));
  assert.ok(deadEnd.length >= 1, `应点名死路，实际：${JSON.stringify(r.payload.problems)}`);
  assert.ok(
    deadEnd.some((p) => p.includes('为空')),
    `留空这一形态必须单独点名，实际：${JSON.stringify(deadEnd)}`
  );
  assert.ok(
    !deadEnd.some((p) => p.includes('缺第 4 段')),
    `留空不许说成「缺小节」（两种失败形态必须可区分），实际：${JSON.stringify(deadEnd)}`
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 3 —— 正文断言「拿不到 worker 对话正文」，与仓内自己的探测结果相反
//
//   旧口径（已作废）：「message/part 里 0 行 ⇒ 没有 worker 正文」——只看旧形态
//   的表就断言「库里没有正文」⇒ 下一轮又按旧表判「召不回来」⇒ 取数面永远错。
//   新口径（三条事实）：① 能按工作区 join 出 worker 会话 ② join 到的会话有正文
//   （正文在 v2 的 session_part，旧表 0 行只是另一代表）③ 取数面只有一处
//   （host_corpus.sessions_by_workspace，check_recall.py 不许自己写 sqlite 查询）。
//
//   为什么是黑盒：这条缺陷的本体是**正文与实现的相反**⇒ 只断言正文措辞不够，
//   必须真的拿一个「旧表 0 行 / v2 有正文」的库跑一遍 join，看 parts_count。
// ═══════════════════════════════════════════════════════════════════════════

// v2 形态的语料库：正文在 session_part；旧形态的 message/part 0 行
// （真实库里两代表并存：message 的 session_id 全落在 session 里、
//  session_message 的全落在 session_v2 里 ⇒ 拿旧表查 worker 正文必然查空）。
const MAKE_V2_DB = [
  'import sqlite3,os,sys',
  'p=sys.argv[1]',
  'os.makedirs(os.path.dirname(p),exist_ok=True)',
  'c=sqlite3.connect(p)',
  'c.execute("create table session (id text primary key, directory text, time_created integer, time_updated integer)")',
  'c.execute("create table message (id text primary key, session_id text, data text)")',
  'c.execute("create table part (id text primary key, session_id text, time_created integer, data text)")',
  'c.execute("create table session_v2 (id text primary key, directory text, time_created integer, time_updated integer)")',
  'c.execute("create table session_part (message_id text, session_id text, ordinal integer, type text, time_created integer)")',
  'c.execute("insert into session_v2 values (?,?,?,?)",("ses_w1","/wt/alpha",1798200000000,1798200001000))',
  'c.execute("insert into session_part values (?,?,?,?,?)",("m1","ses_w1",1,"text",1798200001000))',
  'c.execute("insert into session_part values (?,?,?,?,?)",("m2","ses_w1",2,"text",1798200002000))',
  'c.commit()',
  'c.close()',
].join(';');

const PROBE_BY_WS = [
  'import sys,json',
  'sys.path.insert(0,sys.argv[1])',
  'import host_corpus',
  'print(json.dumps(host_corpus.sessions_by_workspace(sys.argv[2],sys.argv[3]),ensure_ascii=False))',
].join(';');

const COUNT_TABLES = [
  'import sqlite3,sys,json',
  'c=sqlite3.connect(sys.argv[1])',
  'print(json.dumps({"part":c.execute("select count(*) from part").fetchone()[0],'
  + '"message":c.execute("select count(*) from message").fetchone()[0],'
  + '"session_part":c.execute("select count(*) from session_part").fetchone()[0]}))',
].join(';');

function makeV2Db(dbPath) {
  const r = spawnSync('python', ['-c', MAKE_V2_DB, dbPath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 0, `造 v2 形态夹具库失败：${r.stderr}`);
}

function countTables(dbPath) {
  const r = spawnSync('python', ['-c', COUNT_TABLES, dbPath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 0, `数表行数失败：${r.stderr}`);
  return JSON.parse(String(r.stdout || '').trim().split('\n').filter((x) => x.trim()).pop());
}

// 按工作区 join 语料会话（scriptsDir 可换 ⇒ 变异体也能跑同一句探针）
function probeSessionsByWorkspace(scriptsDir, workspace, dbPath) {
  const r = spawnSync('python', ['-c', PROBE_BY_WS, scriptsDir, workspace, dbPath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 0, `按工作区 join 语料失败：${r.stderr}${r.stdout}`);
  const lines = String(r.stdout || '').trim().split('\n').filter((x) => x.trim());
  return JSON.parse(lines[lines.length - 1]);
}

test('缺陷 3：v2 形态库（正文在 session_part、旧表 0 行）按工作区 join 必命中且 parts_count > 0；正文三条事实 + 取数面只有一处', () => {
  mustHaveScript();
  const root = mkdtempSync(join(tmpdir(), 'corpus-v2-'));
  const db = join(root, 'corpus.db');
  makeV2Db(db);

  // 夹具前提（旧口径的成因）：旧表 0 行、v2 的 session_part 有正文
  const counts = countTables(db);
  assert.equal(counts.part, 0, '夹具前提：旧表 part 必须是 0 行');
  assert.equal(counts.message, 0, '夹具前提：旧表 message 必须是 0 行');
  assert.ok(counts.session_part > 0, '夹具前提：v2 的 session_part 必须有正文行');

  // ① 能按工作区 join 出 worker 会话 ② join 到的会话**有正文**（parts_count > 0）
  const rows = probeSessionsByWorkspace(join(SKILL_DIR, 'scripts'), '/wt/alpha', db);
  assert.equal(rows.length, 1, `按工作区 join 必须命中该工作区的会话：${JSON.stringify(rows)}`);
  assert.ok(
    rows[0].parts_count > 0,
    `命中会话必须有正文（session_part 行数 > 0）：${JSON.stringify(rows[0])}`
  );

  // ③ 正文三条事实必须在位；旧口径「拿不到 worker 对话正文」不许留着
  const doc = readFileSync(join(SKILL_DIR, 'references', 'corpus-locating.md'), 'utf8');
  assert.ok(doc.includes('能按工作区 join 出 worker 会话'), '正文缺事实①「能按工作区 join 出 worker 会话」');
  assert.ok(doc.includes('不代表库里没有正文'), '正文缺事实②「旧表没填 ≠ 库里没有正文」');
  assert.ok(doc.includes('取数面只有一处'), '正文缺事实③「取数面只有一处」');
  assert.ok(doc.includes('sessions_by_workspace'), '正文缺唯一取数面的 API 名（sessions_by_workspace）');
  assert.ok(
    !doc.includes('拿不到 worker 对话正文'),
    '正文还在断言「拿不到 worker 对话正文」（旧口径已作废，留着就是教下一轮取错数）'
  );

  // ③ 取数面只有一处 ⇒ check_recall.py 只许复用 host_corpus，不许自己写 sqlite 查询
  const src = readFileSync(SCRIPT, 'utf8');
  assert.ok(
    src.includes('host_corpus.sessions_by_workspace('),
    'check_recall.py 必须复用 host_corpus.sessions_by_workspace（唯一取数面）'
  );
  assert.ok(!/sqlite3/.test(src), 'check_recall.py 不许自己写 sqlite 查询（取数面只有一处）');
});

test('缺陷 3（变异自证）：正文计数从 session_part 退回旧表 part ⇒ parts_count 变 0（用例不许恒绿）', () => {
  mustHaveScript();
  const root = mkdtempSync(join(tmpdir(), 'corpus-v2-mut-'));
  const db = join(root, 'corpus.db');
  makeV2Db(db);

  // 对照锚：未变异体必须命中且有正文
  const good = probeSessionsByWorkspace(join(SKILL_DIR, 'scripts'), '/wt/alpha', db);
  assert.ok(
    good.length === 1 && good[0].parts_count > 0,
    `未变异体必须命中且有正文（对照锚）：${JSON.stringify(good)}`
  );

  // 变异注入：正文行数改从旧表 part 取（旧口径的取数面）⇒ 正文行数必然变 0
  //   锚点 = `host_corpus._part_table` 的取表顺序（新代表优先 ⇒ 旧代表优先 = 旧口径）
  const mutated = mutateScript(
    (src) => src.replace(
      '    for table in ("session_part", "part"):',
      '    for table in ("part", "session_part"):  # 变异：正文计数退回旧表 part',
    ),
    { target: HOST_SCRIPT }
  );
  const bad = probeSessionsByWorkspace(dirname(mutated), '/wt/alpha', db);
  assert.equal(bad.length, 1, `变异体仍应命中同一会话（只是正文行数口径变了）：${JSON.stringify(bad)}`);
  assert.equal(
    bad[0].parts_count,
    0,
    '变异体（按旧表 part 计数）必须 parts_count=0 ⇒ 证明上面那条断言真的在测 v2 正文表'
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 缺陷 13 —— SKILL.md 摘要层把「都判红并点名」写成无条件，与三道闸口径不一致
//
//   「派工未记账」判红要三道闸同时成立（① in_domain ② 已收尾 ③ 可归到这次 run），
//   不齐只记 unaccounted_deferred（可见结论，不假红）。SKILL.md 是 agent 的第一入口，
//   摘要层写「都判红并点名」⇒ 读摘要的人会把「三道闸不全」也当成红 ⇒ 假红。
// ═══════════════════════════════════════════════════════════════════════════

// 造一个「编排器有、台账无、还在跑」的派工：看着像漏记，实际还没收尾 ⇒ 判红是假红
function buildRunningExtra(fx, did = 'ctx_extra999') {
  const payload = orchPayload(IDS, [did]);
  const worker = payload.result.workers.find((w) => w.dispatchId === did);
  worker.state = 'running';
  worker.outcome = 'running';
  worker.liveness = 'live';
  writeFileSync(fx.orch, JSON.stringify(payload), 'utf8');
  const facts = join(fx.root, 'facts.json');
  writeFileSync(
    facts,
    JSON.stringify({
      [did]: { lb: '2026-12-26T11:00:00+08:00', ub: '2026-12-26T12:00:00+08:00' },
    }),
    'utf8'
  );
  return facts;
}

test('缺陷 13：还在跑的派工只进 unaccounted_deferred（不判红、但可见）；SKILL.md 摘要必须写明三道闸', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const facts = buildRunningExtra(fx);
  const r = runFixture(fx, { dispatchFacts: facts });
  assert.equal(
    r.code,
    0,
    `还在跑的派工不该判红（第②道闸「已收尾」不成立 ⇒ 假红）：${JSON.stringify(r.payload.problems)}`
  );
  assert.ok(
    !r.payload.problems.some((p) => p.includes('派工未记账')),
    `还在跑的派工不许被点名「派工未记账」：${JSON.stringify(r.payload.problems)}`
  );
  const deferred = (r.payload.unaccounted_deferred || []).find(
    (d) => d.dispatch_id === 'ctx_extra999'
  );
  assert.ok(deferred, '未判红的差集必须可见（unaccounted_deferred），不许静默消失');
  assert.equal(deferred.in_domain, true, '第①道闸 in_domain 应成立（LB ≥ T）');
  assert.equal(deferred.terminal, false, '第②道闸 terminal 应不成立（还在跑）');
  assert.equal(deferred.same_run, true, '第③道闸 same_run 应成立（scope=bound ⇒ 本 run）');

  // 摘要层口径：三道闸必须写全（不许复述成无条件的「都判红并点名」）
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  for (const [needle, why] of [
    ['三道闸同时成立', '「派工未记账」判红要三道闸同时成立'],
    ['in_domain', '第①道闸 in_domain'],
    ['已收尾', '第②道闸 已收尾'],
    ['可归到被检查的这次 run', '第③道闸 可归到被检查的这次 run'],
    ['不全 ⇒ 不判红', '闸不全 ⇒ 不判红'],
    ['unaccounted_deferred', '闸不全 ⇒ 记 unaccounted_deferred（可见结论）'],
  ]) {
    assert.ok(skill.includes(needle), `SKILL.md 摘要缺${why}：${needle}`);
  }
});

test('缺陷 13（变异自证）：把「已收尾」那道闸写死 True ⇒ 变异体必须改判红（不许恒绿）', () => {
  mustHaveScript();
  const fx = buildFixtures();
  const facts = buildRunningExtra(fx);
  const mutated = mutateScript((src) =>
    src.replace('"terminal": orch.is_terminal(did),', '"terminal": True,')
  );
  const m = runScriptAt(mutated, fx.ledger, fx.warden, {
    orchestrator: fx.orch,
    agentList: fx.agents,
    dispatchFacts: facts,
  });
  assert.notEqual(m.code, 0, '变异体（第②道闸写死 True）必须改判红');
  assert.ok(
    m.payload.problems.some((p) => p.includes('派工未记账') && p.includes('ctx_extra999')),
    `变异体必须点名派工未记账 ctx_extra999，实际：${JSON.stringify(m.payload.problems)}`
  );
});
