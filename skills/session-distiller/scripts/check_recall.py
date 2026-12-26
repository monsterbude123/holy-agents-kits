#!/usr/bin/env python3
# reuse-check: skills/session-distiller/scripts/check_warden_table.py
"""子 agent 召回对账（session-distiller 配套）。

复用说明：裁决表的表格切分直接 import 同技能既有的 `check_warden_table.parse_tables`
（同一权威实现，不另造第二套表格解析）；会话枚举 / 编排器派工集合走 orca CLI 现场探测
（无仓内等价件）；其余（台账状态机、回报分段、双向差集）仓内无现成件。
语料真源探测不在本脚本职责内 → 同技能 `host_corpus.py`（唯一实现）。

**为什么有它**：蒸馏的原料是整轮工作（主 agent 的过程 + 每个子 agent 的过程）。
子 agent 的过程默认被丢掉（主 agent 只看见回报），而漏蒸没有任何机制会暴露。
本脚本把「召回」变成可执行的判据：

  J1 三数对账（对账域 = **成熟行**：status=done ∪ 已有可读回报）：成熟派发数 = 回报数 = 成熟落库数
      （dispatch_id 去重计数），任一不等 ⇒ 非零退出；在跑的派工（dispatched/linked 且尚无回报）
      归「尚未回报」（not_yet_reported），不进三数、不判红（协调者裁决 2026-12-27：worker 还在跑
      或还没回报，台账本来就没有回报行，判「漏蒸」是假红）；
      **可见面口径**：三数对账用的三个数在 payload 里分别是 matured_dispatched / reported /
      distilled（对账域 = 成熟行）；dispatched 是台账行总数（**含**在跑行），它与 reported
      不相等是正常的（差值 = not_yet_reported），不许拿 dispatched 当对账用的派发数；
  J2 每个 done 的 report_path 存在且可读（落点约定 `.local/subagent-reports/<dispatchId>.md`），
     **且归属必须可证**：落点串（台账 report_path 原文 / 落点约定路径，**不比工作区目录名**）里
     出现的 id token 必须逐字等于台账那一行的 dispatch_id，或文件名逐字等于 `<dispatch_id>.md`
     —— 两者都不成立 ⇒ 判红「回报落点与台账 dispatch_id 不符」
     （否则一份不带 id 的回报可以顶两个派工：判据空转 = 假绿）；
  J3 每份回报含固定 7 段，第 3 段「证据」与第 5 段「踩坑账」非空（防应付性汇报）、
      第 5 段**逐条**含「当时以为/实际是/教训是」三要素、第 1 段逐字复述台账里的 done_means；
  J4 每个**成熟行**派工在裁决表里 ≥1 行（有回报却没落库 = 漏蒸；在跑行还没落库是正常的，不判）；
      措辞按 status 分流（在成熟行域内保留）：成熟行没落库 = 「漏蒸」；**在跑行**
      （dispatched/linked 且尚无回报）= 「尚未回报」（not_yet_reported，可见、不判红），
      不许被说成「漏蒸」；
  J5 台账每行是合法 JSON、必填字段齐、status 合法；同一 dispatch_id 的多行按**字段级合并**
      （后行只覆盖它带来的字段）⇒ §1.5 的三阶段写法成立；派工列只在**首行**要求齐全，
      压成末行时该派工仍计入派发数（并被点名，不静默丢弃）；
  J6 台账里仍是 dispatched（未链接）的派工被点名（可见面；在跑未回报归 not_yet_reported，不判红）；
  J7 台账与编排器事实源**双向差集**：编排器有台账无 = 派工未记账；台账有编排器无 = 漂移
      （判红红线：① 该 id 的 run == 被检查的这次 run；② 该 id 不在编排器已知的派工集合里；
      第三态：查不到该 id 的 run ⇒ 记 unverified_scope，可见、不点名漂移——宁可不红，不许假红）；
  J8 裁决表来源列里每一个 `子代理:<dispatch_id>` 都必须 ∈ 派发集合（来源锚零缺失门禁）；
      来源列**整格**只认 `主 agent` / `子代理:<dispatch_id>` / 裸已知 id，其余形态只报**一条**
      「来源列格式非法」（不许把错字当 id 报成幽灵锚 = 又一条假红）；
  J9 链接后的派工必须带召回把手（status ∈ {linked,done} ⇒ orca_session_id 非空）——**台账侧硬判据**；
      会话 id 当前是否还在 `orca agent list --json` 枚举里 = **报告项、不判红**：
      枚举是有界活视图（已释放的 worker 会掉出列表，实测 `orca agent read <id>` 仍能读），
      查不到的记进 unverified_session（点名，不静默）。
  J10 转录召回截断：worker-read 的 warnings 里有截断信号（Older/Oversized）⇒ 该派工的转录
      召回不完整 ⇒ 判红，**除非**裁决表里显式标注了该 id 的「仅取到尾部 N 条」。
  J12 「有回报但没落库」= **有回报** ∧ **没落库**（严格）：「既没回报也没落库」的 **done** 派工只由
      「缺回报的派工」与 J4 点名（在跑的 dispatched/linked 行归 not_yet_reported，不判红——
      协调者裁决 2026-12-27）⇒ 同一条 dispatch 不许被两条语义相反的消息同时点名
      （文案说「有回报」就必须是 reported − distilled，不能是 dispatch − distilled）。
  J13 域判定与会话回收（D1/D3，第十四封口径）：
      D1 三档（out_of_scope_pre_mechanism / in_domain / undetermined）——**只有 LB 能证明在域内**；
      D3 四条（status==linked ∧ liveness==live ∧ truncated==false ∧ host 在 hostScope 内）
      ⇒ 会话在枚举里查不到**不等于**召回链断了：只有四条同时成立才判红。
  J14 三数对账的取数域（D4）：派发/回报/落库三数只从**被检查的那一个台账文件**的 dispatch_ids 算；
      别的会话的派工只出现在 D1/D2 的可见字段里（不进三数、不判漏蒸）。
  J15 语料存在性（D8）：台账行带 workspace ⇒ 按工作区 join 宿主语料库；命中 = 有语料
      （进 recalled_corpus）；**不命中 ⇒ 判红并点名**（子代理的活儿没留下语料 ⇒ 召不回来），
      两个例外**不判红**：① 库被轮转/重建（台账行记的语料会话创建时刻早于库里最早可用时刻）
      ⇒ unavailable；② 派工刚发生（status=dispatched 且在宽限窗口内，默认 1440 分钟）⇒ pending。

**为什么台账不是唯一事实源**：台账是主 agent 手写的——台账漏写一行 ⇒ 那个派工完全不在对账
视野里 ⇒ 漏蒸不可检出（洞只是从 A 挪到 B）。所以本脚本另取一路独立输入：**编排器的派发集合**
（`orca orchestration worker-list --json`），两路做**双向差集**，任一侧有缺口 ⇒ 非零退出并点名。

**落库数按 dispatch_id 去重算、不按裁决表行数算**：一个子 agent 可能产出多个独立工作簇
（裁决表两行都写它的 dispatch_id），按行数算会把「产出多簇」误判成「多派了工」。
每个 dispatch 的行数照样报在 rows_by_dispatch 里，并要求 ≥1 行（= J4）。

台账格式与回报契约正文 → skills/session-distiller/references/subagent-recall.md。

I/O 契约：stdout 只输出一行 JSON
{ok, dispatched, matured_dispatched, reported, distilled, recalled_corpus, recalled_session, linked,
 transcript_recalled, transcript_unreadable, transcript_truncated, rows_by_dispatch,
 main_agent_rows, pending_dispatch, not_yet_reported, orchestrator, agent_list,
 worker_read, out_of_scope, unverified_scope,
 unverified_session, threshold, threshold_source, scope_by_dispatch, dispatch_facts_status,
 dispatch_facts_count, dispatch_facts_conflicts, dispatch_facts_only, session_evicted,
 unverifiable_host, corpus_status, corpus_missing_detail, corpus_unavailable, corpus_pending,
 problems}；
**退出码口径（0/1/2）**：0 = 通过（对平）；1 = 有缺口（三数不平 / 判据红）；2 = **用法错**
（缺 --ledger 或 --warden）——与正文 references/subagent-recall.md §4.5 一致；
stdout 强制 UTF-8（Windows cp1252/gbk 直跑不崩）。
--self-test：离线夹具回归（先红后绿：缺召回的夹具必须非零退出），不碰真实台账、不调外部命令。

两路输入的分工（**不许含糊**，正文同口径在 references/subagent-recall.md §4.5）：
  --orchestrator   = 编排器派工集合 = **事实源**（谁真的派过工）⇒ 决定派发集合与 J7 双向差集；
  --dispatch-facts = 每个派工的**附加事实**（时间界 / 状态 / 宿主 / 工作区 / 语料会话）= **补充**，
                     **不改变派发集合**；同一 dispatch 的状态类字段冲突时 facts 优先，
                     冲突记进 dispatch_facts_conflicts（点名，不静默）。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# 裁决表的表格切分复用 check_warden_table（同一权威实现，不另造第二套表格解析）
from check_warden_table import parse_tables  # noqa: E402

STATUSES = {"dispatched", "linked", "done", "cancelled"}
# 派工列：派工时就必须齐
REQUIRED_DISPATCH = ("dispatch_id", "task_id", "agent", "worktree", "task_brief",
                     "done_means", "started_at", "status")
# 回报列：status=done 时必须齐
REQUIRED_DONE = ("ended_at", "report_path")
# 链接列：status=linked / done 时必须齐（链接 = 派工 ↔ worker 会话 id 的机器 join 面）
REQUIRED_LINKED = ("orca_session_id", "workspace", "linked_at")

SECTION_TITLES = {
    1: "任务与判据",
    2: "交付物清单",
    3: "证据",
    4: "偏离与未决项",
    5: "踩坑账",
    6: "经验候选",
    7: "成本账",
}
# 第 3/5 段的标题关键词不许改（核销脚本按关键词定位这两段）
KEYWORD_TITLES = {3: "证据", 5: "踩坑"}

# 「非空」的否定标记：只剩这些 = 当作空（应付性汇报的典型形态）
NEGATION_MARKERS = {"", "无", "无。", "n/a", "na", "none", "-", "--", "—", "（无）", "(无)", "暂无", "暂时无"}

# 段标题 = 「标题 + 单段号」：`## 3. 证据`（契约规定的 7 段形态，见 §二）。
# **小节编号形式（`### 3.1 需求合同`）不是段标题**：旧正则 `#{2,4}` 会把它误认成「第 3 段」并
# **覆盖**掉真段落的标题/正文 ⇒ 忠实回报反被报「第 3 段标题缺『证据』」+「第 3 段为空」＝假红
# （方向安全，但误伤每个按契约把小节编号化写回报的真实用户）。
# 判据：段号后不许紧跟另一个数字（N.M = 小节 ⇒ 归入所在段的正文，不另起一段）。
SECTION_RE = re.compile(r"^#{2,4}\s*(\d)\s*[.、]\s*(?!\d)(.+?)\s*$")
PLACEHOLDER_LINE_RE = re.compile(r"^<[^<>]*>$")
SRC_RE = re.compile(r"子代理[:：]\s*([^\s|]+)")
# 来源列的合法形态：**整格**必须等于 `主 agent` 或 `子代理:<dispatch_id>`（id 只吃 token 字符）。
# 为什么不再用贪婪的 SRC_RE：`子代理:ctx_x（独立簇）` 会被截成 `ctx_x（独立簇）` ⇒ 造出幽灵锚
# + 一串假问题（错字当 id 报出去 = 又一条假红）。整格匹配 ⇒ 非法格只报**一条**格式问题。
SRC_CELL_RE = re.compile(r"^子代理[:：]\s*([A-Za-z0-9_]+)$")
MAIN_SOURCE_CELL = "主 agent"
# 回报路径里的 dispatchId（防串号：路径里的 id 必须 == 台账那一行的 dispatch_id）
DISPATCH_ID_RE = re.compile(r"ctx_[A-Za-z0-9]+")
# 踩坑账条目：一个条目 = 一个列表项（可带缩进续行）；三要素逐条必填
ENTRY_RE = re.compile(r"^\s*(?:[-*+]\s+|\d+[.)]\s+)")
PITFALL_ELEMENTS = {
    "当时以为": ("当时以为", "原以为", "以为"),
    "实际是": ("实际是", "实际"),
    "教训是": ("教训是", "教训"),
}

# 回报文件落点约定：路径自带 dispatchId ⇒ 对账不需要任何索引字段
REPORT_SUBDIR = Path(".local") / "subagent-reports"


def _norm(text: str) -> str:
    """空白归一（换行/多空格折叠）——done_means 逐字比对用，容忍排版差异。"""
    return re.sub(r"\s+", " ", (text or "").strip())


def _norm_quote(text: str) -> str:
    """引用块归一：逐行去掉行首的 markdown 引用标记（`>`），再折叠空白。

    模板要求 worker 把 `done_means`「原样粘成引用块」（多行每行带 `>`，见
    templates/subagent-completion-report.md 第 1 段）。只折叠空白 ⇒ 逐字比对必假红：
    **模板自己要求的写法**被判「未逐字复述 done_means」＝假红（误伤每个照模板写的真实用户）。
    """
    stripped = [re.sub(r"^\s*>+\s?", "", ln) for ln in (text or "").splitlines()]
    return _norm(" ".join(stripped))


def _strip_md(text: str) -> str:
    """去掉 markdown 强调/代码标记（`**当时以为**` → `当时以为`），关键词匹配用。"""
    return re.sub(r"[*_`]", "", text or "")


def _id_in_line(dispatch_id: str, line: str) -> bool:
    """这一行里是否**逐字**出现了这个 dispatch id（**子串不算**）。

    为什么必须精确比对：`ctx_ab` 的转录截断**不许**被 `ctx_abc` 的标注豁免
    （子串判 ⇒ 判据漏检自己：真正的截断被另一个 id 的标注顶掉 ⇒ 静默漏蒸）。
    """
    if not dispatch_id:
        return False
    pattern = r"(?<![A-Za-z0-9_])%s(?![A-Za-z0-9_])" % re.escape(dispatch_id)
    return re.search(pattern, line or "") is not None


def reply(payload: dict, exit_code: int = 0) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.exit(exit_code)


# ---------------------------------------------------------------------------
# 台账
# ---------------------------------------------------------------------------

def parse_ledger(path: Path) -> tuple[dict[str, dict], list[str]]:
    """读台账 → (effective entries by dispatch_id, problems)。

    **字段级合并**（不是整行覆盖）：同一 dispatch_id 的多行按行序合并，后一行只覆盖
    它带来的字段 ⇒ §1.5 的三阶段写法成立：首行写全派工列，后续行只写本阶段新增的列
    （linked 行只带 orca_session_id/workspace/linked_at，done 行只带 report_path/ended_at）。
    为什么必须字段级合并：旧实现是**整行 last-wins** + 后续行缺派工列就整行丢弃 ⇒
    按正文 §1.5 字面写的三阶段台账，linked/done 行全被丢掉，最终行停在 dispatched ⇒
    误报「缺回报」（**假红**：用户照正文写就被自己的脚本判红）。

    派工列只在**该 dispatch_id 的首行**要求齐全（首行判据缺失仍要点名，并说清它被算成什么
    ⇒ 不许静默从三数里消失）；阶段列（链接列/回报列）在**合并后的最终行**上判。
    """
    problems: list[str] = []
    entries: dict[str, dict] = {}        # dispatch_id → 合并后的最终行
    first_line: dict[str, int] = {}      # dispatch_id → 首行行号
    last_line: dict[str, int] = {}       # dispatch_id → 最后一行行号
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        return {}, ["读不了台账文件：%s" % exc]
    for lineno, line in enumerate(raw.splitlines(), 1):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            problems.append("台账第 %d 行不是合法 JSON：%s" % (lineno, exc))
            continue
        if not isinstance(obj, dict):
            problems.append("台账第 %d 行不是 JSON 对象" % lineno)
            continue
        dispatch_id = str(obj.get("dispatch_id") or "").strip()
        if not dispatch_id:
            # 连主键都没有 ⇒ 无法归属到任何派工 ⇒ 点名（不许静默丢行）
            problems.append("台账第 %d 行缺必填字段：dispatch_id（无法归属到任何派工，不静默丢弃）"
                            % lineno)
            continue
        status = str(obj.get("status") or "").strip()
        if status not in STATUSES:
            problems.append("台账第 %d 行 status 非法：「%s」（只认 %s）"
                            % (lineno, status, "/".join(sorted(STATUSES))))
        if dispatch_id not in entries:
            # 首行：派工列必须齐。缺了仍**计入派发数**（不许静默从三数里消失），
            # 判词说清它被算成什么。
            blank = [k for k in REQUIRED_DISPATCH if not str(obj.get(k) or "").strip()]
            missing = [k for k in blank if k != "done_means"]
            if missing:
                problems.append("台账第 %d 行缺必填字段：%s（派工 %s 按这行计入派发数，不静默丢弃）"
                                % (lineno, "、".join(sorted(set(missing))), dispatch_id))
            if "done_means" in blank:
                problems.append("台账第 %d 行 done_means 为空（完成判据不许空；"
                                "派工 %s 按这行计入派发数，不静默丢弃）" % (lineno, dispatch_id))
            entries[dispatch_id] = dict(obj)
            first_line[dispatch_id] = lineno
        else:
            # 后续行：**只覆盖它带来的字段**（字段级合并）；空串/None 不算覆盖（别把已有值抹掉）
            merged = entries[dispatch_id]
            for key, val in obj.items():
                if key == "dispatch_id":
                    continue
                if val is None:
                    continue
                if isinstance(val, str) and not val.strip():
                    continue
                merged[key] = val
        last_line[dispatch_id] = lineno
    # 阶段列（链接列/回报列）在**合并后的最终行**上判：首行 dispatched + linked 行 + done 行
    # 合并后才是完整的最终态（分开判每一行会把「字段分散在多行」的合法写法判红）。
    for did in sorted(entries):
        merged = entries[did]
        merged_status = str(merged.get("status") or "").strip()
        lineno = last_line.get(did, first_line.get(did, 0))
        soft_missing: list[str] = []
        if merged_status in ("linked", "done"):
            soft_missing += [k for k in REQUIRED_LINKED if not str(merged.get(k) or "").strip()]
        if merged_status == "done":
            soft_missing += [k for k in REQUIRED_DONE if not str(merged.get(k) or "").strip()]
        if soft_missing:
            problems.append("台账第 %d 行缺必填字段：%s（合并后的最终行）"
                            % (lineno, "、".join(sorted(set(soft_missing)))))
    return entries, problems


def _landing_string(path: Path, roots: list[Path]) -> str:
    """落点串：判归属时比对的那一段路径（**不比工作区目录名**里的 id token）。

    · 相对路径 ⇒ 取**台账原文**（report_path 写什么就比什么）；
    · 绝对路径落在候选根之下 ⇒ 取相对段（根目录里碰巧带别的 ctx_ token 是假红来源）；
    · 取不到相对段 ⇒ 退到文件名（工作区目录名不是落点 id，不许拿它比对）。
    为什么要有存在性规则（落点必须带本派工 id）：落点串不带 id ⇒ 一份**不带 id** 的回报
    可以被两个派工同时指认，两边都「比不出问题」⇒ 一份回报顶两个派工而 exit 0 假绿。
    """
    if not path.is_absolute():
        return str(path)
    best: str | None = None
    for root in roots:
        try:
            rel = str(path.relative_to(root))
        except ValueError:
            continue
        if best is None or len(rel) < len(best):
            best = rel
    return best if best is not None else path.name


def resolve_report(ledger_path: Path, dispatch_id: str, report_path: str,
                   roots: list[Path]) -> tuple[Path | None, list[str]]:
    """把回报文件解析成实际文件 → (路径, problems)。

    取数顺序：台账的 report_path → 落点约定 `.local/subagent-reports/<dispatchId>.md`
    （路径自带 dispatchId ⇒ 不需要索引字段）。相对路径按候选根解析。

    防串号比对的是**落点串**（台账 `report_path` 原文 / 落点约定路径），不是解析后的绝对路径——
    绝对路径里出现的别的 id 是工作区目录名，不是落点 id（拿它比对 = 假红）。
    **归属强制校验**（J2 防串号不许空转）：命中之后必须能证明这份回报属于这个派工——
      ① 落点串里出现的 id token **逐字**等于台账 `dispatch_id`，或
      ② 文件名逐字等于 `<dispatch_id>.md`（落点约定）；
    两者都不成立 ⇒ 判红「回报落点与台账 dispatch_id 不符」。
    为什么必须强制：旧实现只在路径里**恰好**有个 `ctx_` token 时才比对 ⇒ 路径里没有 token
    （例：`reports/shared.md`）时整条判据**空转** ⇒ 一份回报可以顶两个派工（假绿）。
    """
    problems: list[str] = []
    candidates: list[tuple[Path, str]] = []
    if report_path:
        p = Path(report_path)
        if p.is_absolute():
            candidates.append((p, _landing_string(p, roots)))
        else:
            for root in roots:
                candidates.append((root / p, str(p)))
    for root in roots:
        candidates.append((root / REPORT_SUBDIR / ("%s.md" % dispatch_id),
                           "%s/%s.md" % (REPORT_SUBDIR.as_posix(), dispatch_id)))

    found: Path | None = None
    landing = ""
    for cand, landing_str in candidates:
        try:
            if cand.is_file():
                found = cand
                landing = landing_str
                break
        except OSError:
            continue
    if found is None:
        return None, problems

    # 归属校验（防串号不许空转）+ 防串号（两侧判据叠加）：
    #   ① 落点串里出现的 id token 必须逐字等于台账那一行的 dispatch_id（串号 ⇒ 判红）；
    #   ② 落点串**不带任何 id token** ⇒ 归属只能靠文件名逐字等于 `<dispatch_id>.md`（落点约定）
    #      来证，否则判红（落点与台账 dispatch_id 不符）。
    # 比对面 = **落点串**（台账 report_path 原文 / 落点约定路径），不是解析后的绝对路径——
    # 绝对路径里出现的别的 id 是工作区目录名，不是落点 id（拿它比对 = 假红）。
    tokens = DISPATCH_ID_RE.findall(landing)
    if tokens and all(token == dispatch_id for token in tokens):
        return found, problems
    if tokens:
        problems.append("回报路径里的 dispatchId 与台账不一致（防串号）：%s ≠ %s（%s）"
                        % ("、".join(tokens), dispatch_id, found.name))
        return found, problems
    # 防串号（补漏）：落点串里**必须带**本派工的 dispatch_id。
    # 上一条只在落点串带 ctx_ token 时才比对 ⇒ 一份**不带 id** 的回报可以被两个派工同时指认，
    # 两边都「比不出问题」⇒ 一份回报顶两个派工而 exit 0 假绿。
    # （J2「落点 id == 台账 dispatch_id」；实测缺陷：两份 done 行都指向同一个 shared.md）
    if found.name == ("%s.md" % dispatch_id):
        return found, problems
    if not tokens and dispatch_id not in landing:
        problems.append("回报落点与台账 dispatch_id 不符（防串号·一份回报不能顶多个派工）："
                        "%s（落点没有带本派工的 dispatch_id %s）" % (found.name, dispatch_id))
    return found, problems


# ---------------------------------------------------------------------------
# 编排器事实源（派发集合的独立一路）
# ---------------------------------------------------------------------------

class OrchestratorView:
    """编排器派发集合视图（第十四封 D2：编排器是**事实源**的一路）。

    comparable = 与本会话同 run 的派工集合（**可比集**：差集判定的取数面）；
    known      = 编排器知道的全部派工（跨 run 也在内）——用来判「台账有、编排器完全没有」；
    states     = dispatch → {state, liveness, outcome, host, workspace}（D3/D1 的判据输入）。
    """

    def __init__(self, status: str = "unavailable", reason: str = "",
                 comparable: set[str] | None = None, known: set[str] | None = None,
                 run_id: str = "", scope_source: str = "",
                 task_ids: dict[str, str] | None = None,
                 states: dict[str, dict] | None = None,
                 pages: int = 0, page_cap_hit: bool = False,
                 run_scoped: bool = False) -> None:
        self.status = status
        self.reason = reason
        self.comparable = comparable if comparable is not None else set()
        self.known = known if known is not None else set()
        self.run_id = run_id
        self.scope_source = scope_source
        self.task_ids = task_ids if task_ids is not None else {}
        self.states = states if states is not None else {}
        self.pages = pages
        self.page_cap_hit = page_cap_hit
        # 可比集是否**按 run 收窄过**（scope=bound/flag 或按 --run 收窄）
        # ⇒ 收窄过 ⇒ 可比集按构造就是本 run 的派工（「可归到本 run」直接成立）
        self.run_scoped = run_scoped

    def state_of(self, dispatch_id: str) -> dict:
        return self.states.get(dispatch_id, {})

    def is_terminal(self, dispatch_id: str) -> bool:
        """派工是否**已收尾**（worker 退出）。

        D1 的红只在「已收尾且在域内」时成立：还在跑的派工此刻没有回报可落，
        台账那一行也可能还没落盘 ⇒ 拿它判「未记账」是假红。
        """
        st = self.state_of(dispatch_id)
        if str(st.get("liveness") or "") == "exited":
            return True
        return str(st.get("state") or "") in ("succeeded", "stopped", "failed", "abandoned")


def _checked_run_id(orch: OrchestratorView, entries: dict[str, dict]) -> str:
    """被检查的这次 run 的 id（编排器 scope 的 run；没有 ⇒ 台账行里的 run_id）。"""
    run = str(orch.run_id or "").strip()
    if run:
        return run
    runs = {str(e.get("run_id") or "").strip() for e in entries.values()}
    runs.discard("")
    return runs.pop() if len(runs) == 1 else ""


def _dispatch_run_id(dispatch_id: str, orch: OrchestratorView,
                     show_map: dict[str, dict]) -> str:
    """某个派工自己的 run id（事实 > worker-show > 空）。"""
    st = orch.state_of(dispatch_id)
    for key in ("run_id", "runId"):
        val = str(st.get(key) or "").strip()
        if val:
            return val
    return str((show_map.get(dispatch_id) or {}).get("runId") or "").strip()


def _same_run(dispatch_id: str, orch: OrchestratorView, show_map: dict[str, dict],
              checked_run: str) -> bool | None:
    """该派工是否可归到被检查的这次 run（True/False/**None=未知**）。

    · 可比集本来就按 run 收窄过（scope=bound/flag 或按 --run 收窄）⇒ 构造上就是本 run；
    · 它的 run id 已知且被检查的 run 也已知 ⇒ 直接比对（不同 ⇒ 串台，不是漏记）；
    · 任一未知 ⇒ **不判**（宁可不红，不许假红）。
    """
    if orch.scope_source in ("bound", "flag") or orch.run_scoped:
        return True
    run = _dispatch_run_id(dispatch_id, orch, show_map)
    if not run or not checked_run:
        return None
    return run == checked_run


def parse_orchestrator(payload: dict | None, reason: str = "") -> OrchestratorView:
    """把 worker-list JSON 解析成视图。payload 为 None ⇒ unavailable。"""
    if not isinstance(payload, dict):
        return OrchestratorView("unavailable", reason or "取不到编排器派发集合（无输出）")
    result = payload.get("result")
    if not isinstance(result, dict):
        return OrchestratorView("unavailable", reason or "编排器输出里没有 result 段")
    workers = result.get("workers")
    if not isinstance(workers, list):
        return OrchestratorView("unavailable", reason or "编排器输出里没有 result.workers 列表")
    scope = result.get("scope") if isinstance(result.get("scope"), dict) else {}
    known: set[str] = set()
    task_ids: dict[str, str] = {}
    states: dict[str, dict] = {}
    for w in workers:
        if not isinstance(w, dict):
            continue
        did = str(w.get("dispatchId") or "").strip()
        if not did:
            continue
        known.add(did)
        tid = str(w.get("taskId") or "").strip()
        if tid:
            task_ids[did] = tid
        states[did] = {
            "state": str(w.get("state") or ""),
            "outcome": str(w.get("outcome") or ""),
            "liveness": str(w.get("liveness") or ""),
            "terminal": str(w.get("terminal") or ""),
            "terminal_state": str(w.get("terminalState") or ""),
            "host": str(w.get("host") or ""),
            "workspace": str(w.get("workspace") or ""),
        }
    scope_source = str(scope.get("source") or "")
    run_id = str(scope.get("run") or "")
    # scope=bound/flag ⇒ 列出的就是本 run 的派工；scope=all ⇒ 列出的是所有 run 的
    comparable = set(known) if scope_source in ("bound", "flag", "all") else set()
    # 翻页撞上限 ⇒ 「不在 known 里」不可靠（可能只是没翻到）⇒ 接进视图，漂移红线据此降级。
    # 探测端 probe_worker_list 已置 result["_page_cap_hit"]=True；这里只接 page_cap_hit（_pages 不接，判红用不上）。
    return OrchestratorView("ok", "", comparable, known, run_id, scope_source, task_ids, states,
                            page_cap_hit=bool(result.get("_page_cap_hit")))


def merge_run_scoped(view: OrchestratorView, run_payload: dict | None) -> OrchestratorView:
    """把「按 run 收窄」的 worker-list 结果并进视图（scope=all 时用来定出可比集）。"""
    if not isinstance(run_payload, dict):
        return view
    result = run_payload.get("result")
    if not isinstance(result, dict):
        return view
    scope = result.get("scope") if isinstance(result.get("scope"), dict) else {}
    run_id = str(scope.get("run") or view.run_id)
    comparable: set[str] = set()
    task_ids = dict(view.task_ids)
    for w in result.get("workers") or []:
        if not isinstance(w, dict):
            continue
        did = str(w.get("dispatchId") or "").strip()
        if not did:
            continue
        comparable.add(did)
        tid = str(w.get("taskId") or "").strip()
        if tid:
            task_ids[did] = tid
    view.comparable = comparable
    view.known |= comparable
    view.run_id = run_id or view.run_id
    view.scope_source = view.scope_source or "flag"
    view.run_scoped = True
    return view


# ---------------------------------------------------------------------------
# 编排器 CLI 探测（只在没传文件时用；探测不到 ⇒ unavailable，不静默）
# ---------------------------------------------------------------------------

def _run_cli(args: list[str], timeout: int = 60) -> tuple[dict | None, str]:
    try:
        proc = subprocess.run(["orca"] + args, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout)
    except (OSError, subprocess.SubprocessError) as exc:
        return None, "调用 orca %s 失败：%s" % (" ".join(args), exc)
    if proc.returncode != 0:
        return None, "orca %s 退出码 %d：%s" % (" ".join(args), proc.returncode,
                                                (proc.stderr or "").strip()[:200])
    try:
        return json.loads(proc.stdout), ""
    except json.JSONDecodeError as exc:
        return None, "orca %s 输出不是合法 JSON：%s" % (" ".join(args), exc)


def probe_worker_list(run_id: str = "") -> tuple[dict | None, str]:
    """探测编排器派发集合（worker-list --json，**必须翻页取到底**）。

    第十四封 D2：`nextCursor` 一路取到 undefined 为止（只读第一页会漏派工）；
    行的上限默认 100（`--limit 100`），页数上限 `MAX_WORKER_LIST_PAGES`（撞上限 ⇒
    如实标 page_cap_hit，不许假装取完了）。
    """
    args = ["orchestration", "worker-list", "--json", "--limit", str(WORKER_LIST_LIMIT)]
    if run_id:
        args += ["--run", run_id]
    payload, reason = _run_cli(args)
    if payload is None:
        return None, reason
    result = payload.get("result") if isinstance(payload, dict) else None
    if not isinstance(result, dict):
        return payload, reason
    cursor = result.get("nextCursor")
    pages = 1
    while cursor and pages < MAX_WORKER_LIST_PAGES:
        more, reason = _run_cli(["orchestration", "worker-list", "--json",
                                 "--limit", str(WORKER_LIST_LIMIT), "--cursor", str(cursor)])
        if more is None:
            break
        mresult = more.get("result") if isinstance(more, dict) else None
        if not isinstance(mresult, dict):
            break
        workers = result.setdefault("workers", [])
        for w in mresult.get("workers") or []:
            workers.append(w)
        nxt = mresult.get("nextCursor")
        pages += 1
        if not nxt or nxt == cursor:
            cursor = None
            break
        cursor = nxt
    if cursor:
        result["_page_cap_hit"] = True
    result["_pages"] = pages
    return payload, reason


def probe_agent_list() -> tuple[dict | None, str]:
    """探测会话枚举（orca agent list --json）——**发现通道**（workspace → orcaSessionId）。"""
    return _run_cli(["agent", "list", "--json"], timeout=120)


# 转录召回（worker-read）：单次上限 50 条；页数上限（超出 ⇒ 如实标截断，不许静默）
WORKER_READ_LIMIT = 50
DEFAULT_MAX_PAGES = 5
# 编排器派发集合的行数上限与翻页上限（第十四封 D2：必须翻页取到 nextCursor 为 undefined）
WORKER_LIST_LIMIT = 100
MAX_WORKER_LIST_PAGES = 20
# D8「派工刚发生」的宽限窗口（分钟）：status=dispatched 且刚派不久 ⇒ 语料可能还没落库
DEFAULT_PENDING_WINDOW_MINUTES = 1440
# 截断信号（只出现在 warnings 里——实测本机这版 CLI 的 cursor 翻页取不到更早内容）
TRUNCATION_MARKERS = (
    "Older journal items were omitted",
    "Oversized transcript text was clipped",
    "Oversized tool input was clipped",
)
# 裁决表里允许对「截断派工」显式标注的措辞（标注了就免红——不标注就是静默截断）
#
# 为什么只认**显式指认转录**的措辞：实测真实裁决表里有一行主题就叫「构建输出截断」，
# 同一行的来源列带着那个 dispatch id ⇒ 若把泛用词「截断」当标注，那行会被误读成
# 「已承认该派工的转录截断」⇒ 静默漏蒸（判据自己漏检自己）。泛用词一律不算标注。
ANNOTATION_MARKERS = (
    "仅取到尾部",
    "转录截断",
    "转录被截断",
    "转录只取到尾部",
    "transcript truncated",
    "truncated transcript",
)
# 现场探测 worker-read 的派工数上限（批量作业必须自带上限——见全局规则 H36）
MAX_WORKER_READ_PROBES = 50


def probe_worker_read(dispatch_id: str, max_pages: int = DEFAULT_MAX_PAGES) -> dict:
    """按 dispatch 读 worker 的完整转录——**核验通道**（召回链到底通不通）。

    实测（本机 2026-12-26，`ctx_bfba935e08c7`）：
      · `--limit` 上限 50 条；
      · 输出里 **不出现 `nextCursor`**（这版 CLI 不给翻页游标）；
      · 把 `cursor` 手动传回去 ⇒ 返回 **0 条消息**（翻页取不到更早内容）；
      · 截断信号**只在 `warnings` 里**（Older journal items were omitted / Oversized … clipped）。
    ⇒ 「翻页取完」在本机只能判成：nextCursor 为空（CLI 没给出更多页）**且** warnings 无截断信号；
      页数撞上限或有截断信号 ⇒ 如实标 `truncated`（静默截断 = 又一次漏蒸）。
    """
    pages = 0
    cursor = None
    ended = False
    warnings: list[str] = []
    kinds = {"reasoning": 0, "tool-call": 0, "tool-result": 0}
    messages = 0
    while pages < max_pages:
        args = ["orchestration", "worker-read", "--dispatch", dispatch_id, "--json",
                "--limit", str(WORKER_READ_LIMIT)]
        if cursor:
            args += ["--cursor", str(cursor)]
        payload, reason = _run_cli(args, timeout=180)
        if payload is None:
            return {"ok": False, "reason": reason, "pages": pages, "truncated": False,
                    "warnings": warnings, "kinds": kinds, "messages": messages, "ended": False}
        result = payload.get("result") if isinstance(payload, dict) else None
        if not isinstance(result, dict):
            return {"ok": False, "reason": "worker-read 输出里没有 result 段", "pages": pages,
                    "truncated": False, "warnings": warnings, "kinds": kinds,
                    "messages": messages, "ended": False}
        warnings.extend(str(w) for w in (result.get("warnings") or []))
        transcript = result.get("transcript") if isinstance(result.get("transcript"), dict) else {}
        for msg in transcript.get("messages") or []:
            if not isinstance(msg, dict):
                continue
            messages += 1
            for block in msg.get("blocks") or []:
                if isinstance(block, dict) and block.get("type") in kinds:
                    kinds[block["type"]] += 1
        cursor = result.get("nextCursor")
        pages += 1
        if not cursor:
            ended = True
            break
    truncated = any(marker in w for w in warnings for marker in TRUNCATION_MARKERS)
    if not ended:
        # 页数撞上限（还有下一页没取）⇒ 截断，如实标注
        truncated = True
    return {"ok": True, "reason": "", "pages": pages, "truncated": truncated, "warnings": warnings,
            "kinds": kinds, "messages": messages, "ended": ended}


def probe_worker_show(dispatch_id: str) -> tuple[dict | None, str]:
    payload, reason = _run_cli(["orchestration", "worker-show", "--dispatch", dispatch_id, "--json"])
    if payload is None:
        return None, reason
    result = payload.get("result") if isinstance(payload, dict) else None
    if not isinstance(result, dict):
        return None, "worker-show 输出里没有 result 段"
    return result, ""


def parse_agent_list(payload: dict | None) -> tuple[set[str], str]:
    """解析 orca agent list → (orcaSessionId 集合, 状态说明)。"""
    if not isinstance(payload, dict):
        return set(), "unavailable"
    result = payload.get("result")
    if not isinstance(result, dict):
        return set(), "unavailable"
    agents = result.get("agents")
    if not isinstance(agents, list):
        return set(), "unavailable"
    ids = {str(a.get("orcaSessionId") or "").strip() for a in agents if isinstance(a, dict)}
    ids.discard("")
    return ids, "ok"


# ---------------------------------------------------------------------------
# 回报（7 段）
# ---------------------------------------------------------------------------

def parse_sections(text: str) -> dict[int, dict]:
    """按 `## N. 标题` 切段 → {段号: {title, body}}。段号缺失的正文归 preamble。"""
    sections: dict[int, dict] = {}
    cur: dict | None = None
    for line in text.splitlines():
        m = SECTION_RE.match(line.strip())
        if m:
            num = int(m.group(1))
            cur = {"title": m.group(2), "body": []}
            sections[num] = cur
            continue
        if cur is not None:
            cur["body"].append(line)
    return sections


def section_state(body_lines: list[str]) -> str:
    """段落内容状态：ok / empty / placeholder。

    empty = 只剩空行或否定标记（「无」/「N/A」/「-」…）——当没写；
    placeholder = 非空行全是模板占位符（`<...>` 独占一行）——当没填。
    """
    content = [ln.strip() for ln in body_lines if ln.strip()]
    if not content:
        return "empty"
    real = [c for c in content if c.lower() not in NEGATION_MARKERS]
    if not real:
        return "empty"
    if all(PLACEHOLDER_LINE_RE.match(c) for c in real):
        return "placeholder"
    return "ok"


def parse_entries(body_lines: list[str]) -> list[tuple[int, str]]:
    """把一段拆成条目 → [(行号, 条目文本)]。

    一个条目 = 一个列表项（`-` / `*` / `1.`）及其缩进续行；子标题（`### 死路`）不算条目。
    **首个列表项之前的散文行 = 段说明，忽略**（不是条目 ⇒ 不进逐条三要素门禁）
    ——旧实现把散文也当成一条 ⇒ 报告完全合规却拿到「缺要素」的假红。
    """
    entries: list[tuple[int, str]] = []
    cur: tuple[int, list[str]] | None = None
    for idx, line in enumerate(body_lines):
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#"):
            continue
        if ENTRY_RE.match(line):
            if cur is not None:
                entries.append((cur[0], " ".join(cur[1])))
            cur = (idx, [stripped])
        elif cur is not None:
            cur[1].append(stripped)
        # else：首个列表项之前的散文 ⇒ 段说明，忽略（不是条目）
    if cur is not None:
        entries.append((cur[0], " ".join(cur[1])))
    return entries


def check_pitfall_entries(section_body: list[str]) -> list[str]:
    """第 5 段逐条校验：每条必须同时含「当时以为/实际是/教训是」三要素。

    整段非空太松（「试了 A 不行、试了 B 也不行」也算过）⇒ 逐条判、逐条点名。
    """
    problems: list[str] = []
    for lineno, text in parse_entries(section_body):
        flat = _strip_md(text)
        missing = [name for name, aliases in PITFALL_ELEMENTS.items()
                   if not any(a in flat for a in aliases)]
        if missing:
            problems.append("第 5 段第 %d 条缺要素：%s（每条必须写「当时以为/实际是/教训是」三要素）"
                            % (lineno + 1, "、".join(missing)))
    return problems


def parse_subsection(body_lines: list[str], heading: str) -> tuple[bool, list[str]]:
    """找段内的小节（`### 死路`）→ (小节是否存在, 小节内容行)。

    小节从标题行之后开始，到下一个标题行（#~######）为止；段内没有下一级标题时到段尾。
    """
    found = False
    content: list[str] = []
    in_sub = False
    for line in body_lines:
        stripped = line.strip()
        if stripped.startswith("#"):
            if in_sub:
                break                      # 下一个标题 ⇒ 小节结束
            if heading in stripped.lstrip("#").strip():
                found = True
                in_sub = True
            continue
        if in_sub:
            content.append(line)
    return found, content


def dead_end_state(content: list[str]) -> str:
    """死路小节状态：ok / empty / placeholder。

    与踩坑账**故意不同**：踩坑账里写「无」= 判红（没踩坑本身也是一条经验）；
    死路里写「无」= **显式声明没有死路** = 这个字段被回答了 ⇒ 判绿。
    判据只要求「不许整段留空、不许留模板占位符」（Kb manager：死路是最常被压缩丢掉的字段）。
    """
    lines = [ln.strip() for ln in content if ln.strip()]
    if not lines:
        return "empty"
    real = [c for c in lines if c.lower() not in NEGATION_MARKERS]
    if not real:
        return "ok"                        # 只写了「无」⇒ 显式声明 ⇒ 算写了
    if all(PLACEHOLDER_LINE_RE.match(c) for c in real):
        return "placeholder"
    return "ok"


def check_report(report_path: Path, done_means: str) -> list[str]:
    """核一份回报：7 段齐 + 第 3/5 段非空 + 第 5 段逐条三要素 + 死路小节被回答
    + 第 1 段逐字复述 done_means。"""
    problems: list[str] = []
    try:
        text = report_path.read_text(encoding="utf-8")
    except OSError as exc:
        return ["读不了回报文件 %s：%s" % (report_path.name, exc)]
    sections = parse_sections(text)
    for num in sorted(SECTION_TITLES):
        if num not in sections:
            problems.append("回报 %s 缺第 %d 段「%s」" % (report_path.name, num, SECTION_TITLES[num]))
    for num, keyword in KEYWORD_TITLES.items():
        sec = sections.get(num)
        if sec is None:
            continue
        if keyword not in sec["title"]:
            problems.append("回报 %s 第 %d 段标题应为「%s」（含「%s」）"
                            % (report_path.name, num, SECTION_TITLES[num], keyword))
        state = section_state(sec["body"])
        if state == "empty":
            problems.append("回报 %s 第 %d 段「%s」为空（不许空：应付性汇报的典型形态）"
                            % (report_path.name, num, SECTION_TITLES[num]))
        elif state == "placeholder":
            problems.append("回报 %s 第 %d 段「%s」仍是模板占位符未填"
                            % (report_path.name, num, SECTION_TITLES[num]))
    sec5 = sections.get(5)
    if sec5 is not None and section_state(sec5["body"]) == "ok":
        for p in check_pitfall_entries(sec5["body"]):
            problems.append("回报 %s %s" % (report_path.name, p))
    # J11 死路小节必须被明确回答（与踩坑账分开判：踩坑账「无」判红，死路「无」判绿）
    sec4 = sections.get(4)
    if sec4 is not None:
        has_dead_end, dead_end_body = parse_subsection(sec4["body"], "死路")
        if not has_dead_end:
            problems.append("回报 %s 缺第 4 段的「死路」小节（试过但走不通的路不许整段留空；"
                            "确实没有死路就写「无」）" % report_path.name)
        else:
            state = dead_end_state(dead_end_body)
            if state == "empty":
                problems.append("回报 %s 第 4 段「死路」小节为空（试过但走不通的路不许整段留空；"
                                "确实没有死路就写「无」）" % report_path.name)
            elif state == "placeholder":
                problems.append("回报 %s 第 4 段「死路」小节仍是模板占位符未填" % report_path.name)
    sec1 = sections.get(1)
    if sec1 is not None and done_means:
        # 比对前两侧都做引用块归一：模板要求 done_means 贴成 `> ` 引用块，不归一 ⇒ 假红。
        body = _norm_quote("\n".join(sec1["body"]))
        if _norm_quote(done_means) not in body:
            problems.append("回报 %s 第 1 段未逐字复述 done_means（派工方与执行方对「做完」的理解不一致）"
                            % report_path.name)
    return problems


# ---------------------------------------------------------------------------
# 裁决表（落库数）
# ---------------------------------------------------------------------------

def pick_recall_table(tables: list[dict]) -> dict | None:
    """选带「来源」列的裁决表（来源列是落库数的取数面）。没有则退回首张。"""
    for t in tables:
        head = "".join(t["header"])
        if "来源" in head:
            return t
    for t in tables:
        head = "".join(t["header"])
        if "工作簇" in head and "裁决" in head:
            return t
    return tables[0] if tables else None


def extract_sources(table: dict | None, known_ids: set[str]) -> tuple[set[str], dict[str, int], int,
                                                                  list[str], list[str]]:
    """从裁决表的来源列取 dispatch_id → (落库 id 集合, 每个 id 的行数, 主 agent 行数,
    来源锚列表, **格式非法的来源格列表**)。

    来源列口径（**整格匹配**，不许贪婪截取）：
      · `主 agent`            = 主 agent 的行（计入 main_agent_rows）；
      · `子代理:<dispatch_id>` = 子代理的行（id 只吃 token 字符：`[A-Za-z0-9_]+`）；
      · 裸 `<dispatch_id>`     = 已知派工的 id（等价写法）；
      · 其余                   = **格式非法** ⇒ 记进 bad_cells（调用方单报一条
        「来源列格式非法」），**不许**当成幽灵锚报出去（错字当 id = 又一条假问题）。

    来源锚零缺失门禁：合法形态解析出的**每一个** id 都要能被解析出来，
    解析不出（即不是合法形态）的由调用方逐条点名为格式问题。
    """
    ids: set[str] = set()
    rows_by: dict[str, int] = {}
    main_rows = 0
    anchors: list[str] = []
    bad_cells: list[str] = []
    if not table:
        return ids, rows_by, main_rows, anchors, bad_cells
    header = table["header"]
    idx = None
    for i, cell in enumerate(header):
        if "来源" in cell:
            idx = i
            break
    if idx is None:
        return ids, rows_by, main_rows, anchors, bad_cells
    for cells in table["rows"]:
        if idx >= len(cells):
            continue
        cell = cells[idx].strip()
        if not cell:
            continue                      # 空来源格 = 这一行没有来源（既不是主 agent 也不是子代理）
        m = SRC_CELL_RE.match(cell)
        if m:
            did = m.group(1)
        elif re.sub(r"\s+", "", cell) == re.sub(r"\s+", "", MAIN_SOURCE_CELL):
            main_rows += 1
            continue
        elif cell in known_ids:
            did = cell
        else:
            bad_cells.append(cell)
            continue
        if not did:
            continue
        anchors.append(did)
        ids.add(did)
        rows_by[did] = rows_by.get(did, 0) + 1
    return ids, rows_by, main_rows, anchors, bad_cells


# ---------------------------------------------------------------------------
# D1 机制生效时刻 + 域判定（第十四封 §一）
# ---------------------------------------------------------------------------

# 台账文件名就是协调者 session id（真源形如 ses_xxx.jsonl）⇒ 阈值取该 session 的创建时刻
SESSION_FILE_RE = re.compile(r"^ses_[A-Za-z0-9]+$")
THRESHOLD_SOURCE_COORDINATOR = "coordinator_session"
THRESHOLD_SOURCE_CLI = "cli"
THRESHOLD_SOURCE_LEDGER_MIN = "ledger_min"
# 域判定的三种结论（只有这三种）
SCOPE_OUT_OF_SCOPE = "out_of_scope_pre_mechanism"
SCOPE_IN_DOMAIN = "in_domain"
SCOPE_UNDETERMINED = "undetermined"


def parse_instant(value: str | int | float | None) -> float | None:
    """把 ISO8601 / epoch 毫秒解析成 epoch 秒；解析不了返回 None（不当 0）。"""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        # 大到 1e11 ⇒ 毫秒
        return float(value) / 1000.0 if value > 1e11 else float(value)
    text = str(value).strip()
    if not text:
        return None
    if text.isdigit():
        num = int(text)
        return num / 1000.0 if num > 1e11 else float(num)
    iso = text.replace("Z", "+00:00").replace("z", "+00:00")
    try:
        from datetime import datetime
        return datetime.fromisoformat(iso).timestamp()
    except ValueError:
        return None


def resolve_threshold(ledger_path: Path, entries: dict[str, dict], mechanism_since: str = "",
                      corpus_lookup=None) -> tuple[str, str, str]:
    """机制生效时刻 T ⇒ (iso, source, note)。

    取值优先级（第十四封 §一）：
      ① 台账文件名就是协调者 session id（`ses_xxx.jsonl`）⇒ 查该 session 的创建时刻；
      ② CLI `--mechanism-since`；
      ③ 兜底 = 台账并集 `min(started_at)`（此时必须说清「阈值随台账漂移」）。
    """
    stem = ledger_path.stem
    if SESSION_FILE_RE.match(stem) and corpus_lookup is not None:
        try:
            created = corpus_lookup(stem)
        except Exception as exc:  # 探测失败不许静默当「没有」
            created = ""
            note_lookup = "（查协调者会话 %s 的创建时刻失败：%s）" % (stem, exc)
        else:
            note_lookup = ""
        if created:
            return (str(created), THRESHOLD_SOURCE_COORDINATOR,
                    "阈值 T = 协调者会话 %s 的创建时刻%s" % (stem, note_lookup))
    if mechanism_since:
        return (str(mechanism_since), THRESHOLD_SOURCE_CLI,
                "阈值 T = --mechanism-since 传入值")
    stamps = [str(e.get("started_at") or "").strip() for e in entries.values()]
    stamps = [s for s in stamps if s]
    if stamps:
        best = min(stamps, key=lambda s: parse_instant(s) or 0.0)
        return (best, THRESHOLD_SOURCE_LEDGER_MIN,
                "阈值 T = 台账并集 min(started_at) ⇒ **阈值随台账内容漂移**，"
                "D1 对「被删掉的行」无牙（删掉最早那行会把阈值一起带走）")
    return ("", "", "取不到机制生效时刻（T 未知）⇒ D1 一律 undetermined，不判红")


def scope_verdict(lb: str, ub: str, threshold: str) -> str:
    """D1 判定（只有三种结论）。

      UB 已知 且 UB < T   ⇒ out_of_scope_pre_mechanism（可见，不判红）
      LB 已知 且 LB >= T  ⇒ in_domain（**只有 LB 能证明在域内**；UB 只能证明在域外）
      其它                ⇒ undetermined（可见，不判红）
    """
    t = parse_instant(threshold)
    if t is None:
        return SCOPE_UNDETERMINED
    ub_t = parse_instant(ub)
    if ub_t is not None and ub_t < t:
        return SCOPE_OUT_OF_SCOPE
    lb_t = parse_instant(lb)
    if lb_t is not None and lb_t >= t:
        return SCOPE_IN_DOMAIN
    return SCOPE_UNDETERMINED


# ---------------------------------------------------------------------------
# 派工事实（--dispatch-facts：离线夹具入口；第十四封 D1/D3 的判据输入）
# ---------------------------------------------------------------------------

# 事实字段别名：第十四封用 lb/ub；D1/D3 的事实清单用 corpus_session_created_at /
# worker_read_ub ⇒ 两套名字指向同两个时间界，别造第三套。
FACT_ALIASES = {
    "lb": ("lb", "corpus_session_created_at", "corpus_created_at"),
    "ub": ("ub", "worker_read_ub", "transcript_ub"),
    "corpus_session_id": ("corpus_session_id", "session_id"),
    "corpus_parts_count": ("corpus_parts_count", "parts_count"),
    "run_id": ("run_id", "runId"),
    "host": ("host", "host_id"),
    "workspace": ("workspace", "workspace_dir"),
    "state": ("state",),
    "liveness": ("liveness",),
    "outcome": ("outcome",),
    "truncated": ("truncated",),
    "corpus_present": ("corpus_present", "corpus_hit"),
}
# facts 与编排器可能同时提供的字段（冲突时 facts 优先，冲突记进 dispatch_facts_conflicts）
FACT_STATE_FIELDS = ("state", "liveness", "outcome", "host", "workspace", "run_id")


def _fact_value(raw: dict, key: str):
    """按别名取事实字段；取不到返回 None（不当空串以外的假值）。"""
    for name in FACT_ALIASES.get(key, (key,)):
        if name in raw and raw[name] is not None and raw[name] != "":
            return raw[name]
    return None


def normalize_fact(dispatch_id: str, raw: dict) -> dict:
    """归一化一条派工事实（字段名对齐 + 类型归一）。"""
    fact: dict = {"dispatch_id": dispatch_id}
    for key in ("lb", "ub", "corpus_session_id", "run_id", "host", "workspace",
                "state", "liveness", "outcome"):
        value = _fact_value(raw, key)
        fact[key] = "" if value is None else str(value)
    parts = _fact_value(raw, "corpus_parts_count")
    fact["corpus_parts_count"] = int(parts) if isinstance(parts, (int, float)) else None
    trunc = _fact_value(raw, "truncated")
    fact["truncated"] = None if trunc is None else bool(trunc)
    present = _fact_value(raw, "corpus_present")
    fact["corpus_present"] = None if present is None else bool(present)
    return fact


def load_dispatch_facts(path: str) -> tuple[dict[str, dict], str]:
    """读派工事实文件（离线夹具入口）。三种形态都吃：

    ① 映射形：``{"<dispatchId>": {"lb": "<ISO>", "ub": "<ISO>"}}``（第十四封 §一）
    ② 列表形：``[{"dispatch_id": ..., "run_id": ..., "host": ..., "corpus_session_id": ...,
       "corpus_session_created_at": ..., "worker_read_ub": ..., "workspace": ...,
       "state": ..., "liveness": ...}]``
    ③ 包一层：``{"ok": true, "result": {"dispatchFacts": [...]}}``

    读不了 / 形状不认识 ⇒ unavailable（不静默、不假装有事实）。
    """
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return {}, "unavailable: %s" % exc
    entries: list = []
    if isinstance(payload, list):
        entries = payload
    elif isinstance(payload, dict):
        result = payload.get("result")
        if isinstance(result, dict):
            for key in ("dispatchFacts", "dispatch_facts", "facts", "workers"):
                if isinstance(result.get(key), list):
                    entries = result[key]
                    break
            else:
                entries = []
        else:
            # 映射形：{"<dispatchId>": {...}}
            for did, raw in payload.items():
                if isinstance(raw, dict):
                    entries.append({"dispatch_id": did, **raw})
    else:
        return {}, "unavailable: 派工事实文件形状不认识"
    facts: dict[str, dict] = {}
    for raw in entries:
        if not isinstance(raw, dict):
            continue
        did = str(raw.get("dispatch_id") or raw.get("dispatchId") or "").strip()
        if not did:
            continue
        facts[did] = normalize_fact(did, raw)
    return facts, ("ok" if facts else "unavailable: 文件里没有可用事实")


def merge_dispatch_facts(view: OrchestratorView, facts: dict[str, dict]) -> tuple[OrchestratorView, list[dict], list[str]]:
    """把派工事实并进编排器视图（**补充**，不改派工集合）。

    口径（正文同口径在 references/subagent-recall.md §4.5，冲突不许静默）：
      · **派工集合**（谁被派过）：编排器是事实源 ⇒ facts **不改变**它；
        facts 里编排器没有的 id 记进 dispatch_facts_only（可见、不进派发集合）。
      · **同一 dispatch 的状态类字段**（state/liveness/outcome/host/workspace/run_id）：
        facts 优先（facts 是本次检查显式喂入的、含离线时间界），
        与编排器同名字段冲突 ⇒ 记进 dispatch_facts_conflicts（点名）。
      · **时间界**（lb/ub）：只有 facts 提供，编排器不提供。
    """
    conflicts: list[dict] = []
    facts_only: list[str] = []
    states = dict(view.states)
    for did, fact in sorted(facts.items()):
        if did not in view.known:
            facts_only.append(did)
        cur = states.get(did)
        if cur is None:
            states[did] = {k: fact[k] for k in FACT_STATE_FIELDS if fact.get(k)}
            continue
        merged = dict(cur)
        for key in FACT_STATE_FIELDS:
            fv = fact.get(key) or ""
            ov = str(cur.get(key) or "")
            if fv and ov and fv != ov:
                conflicts.append({"dispatch_id": did, "field": key,
                                  "orchestrator": ov, "facts": fv})
            if fv:
                merged[key] = fv
        states[did] = merged
    merged_view = OrchestratorView(view.status, view.reason, set(view.comparable),
                                   set(view.known), view.run_id, view.scope_source,
                                   dict(view.task_ids), states, view.pages, view.page_cap_hit,
                                   run_scoped=view.run_scoped)
    return merged_view, conflicts, facts_only


def d3_verdict(status: str, liveness: str, truncated, host_ok: bool) -> tuple[str, list[str]]:
    """D3 四条（第十四封 §五）：**四条同时成立**才判「会话被回收 ⇒ 召回链断了」。

    返回 (结论, 未成立的条件列表)；结论 ∈ {evicted_confirmed, not_evicted}。
    任一条件**查不到**（未知）⇒ 视同未成立 ⇒ 不判红（宁可不红，不许假红）。
    """
    failed: list[str] = []
    if str(status or "") != "linked":
        failed.append("status!=linked")
    if str(liveness or "") != "live":
        failed.append("liveness!=live")
    if truncated is not False:
        failed.append("truncated!=false")
    if not host_ok:
        failed.append("host_out_of_scope")
    return ("evicted_confirmed" if not failed else "not_evicted"), failed


def parse_host_scope(payload: dict | None) -> dict:
    """解析 orca agent list 的 hostScope → {host_ids, omitted, known}。

    D3 第四条判据用：跨机派工（host 在 omittedHostIds 里）默认查不到 ⇒ 判红 = 假红。
    """
    out: dict = {"host_ids": set(), "omitted": set(), "known": False}
    if not isinstance(payload, dict):
        return out
    result = payload.get("result")
    if not isinstance(result, dict):
        return out
    scope = result.get("hostScope")
    if not isinstance(scope, dict):
        return out
    out["known"] = True
    out["host_ids"] = {str(h) for h in (scope.get("hostIds") or []) if str(h)}
    out["omitted"] = {str(h) for h in (scope.get("omittedHostIds") or []) if str(h)}
    return out


def host_in_scope(host: str, scope: dict) -> bool:
    """D3 第四条：派工的 host 是否在本次枚举的 hostScope 内。

    口径：**查不到 ⇒ 判据不成立**（宁可不红，不许假红）：
      hostScope 未知（agent list 里没这一段）⇒ 不成立；
      host 为空 ⇒ 不成立；
      host 在 omittedHostIds 里（跨机容器）⇒ 不成立；
      hostScope 已知但没列这个 host ⇒ 不成立；
      其余 ⇒ 在 scope 内。
    """
    host = str(host or "").strip()
    if not host:
        return False
    if not scope.get("known"):
        return False
    if host in (scope.get("omitted") or set()):
        return False
    ids = scope.get("host_ids") or set()
    if ids and host not in ids:
        return False
    return True


def probe_corpus_facts(entries: dict[str, dict], db_path: str) -> tuple[dict[str, dict], dict[str, dict], str]:
    """按工作区目录 join 语料会话（只读）⇒ 每个派工有没有可召回语料（D8 取数面）。

    语料探测的**单一真源**是同技能 `host_corpus.py`（这里不许另写一份 sqlite 查询）。
    探测不到语料真源 ⇒ unavailable（不静默、不假装有语料）。

    返回三元组 `(命中, 未命中, 状态)`：
      · 命中 = 那个工作区在语料库里有一个 `parts_count > 0` 的会话（= 有语料，可召回）；
      · 未命中 = 工作区带得出、但语料库里 join 不到 ⇒ D8 要判的「召不回来」那一类；
        里面记着台账行**自称**的语料会话创建时刻（轮转/重建例外要拿它比对库里最早时刻）。
    """
    try:
        import host_corpus
    except Exception as exc:  # 导入失败不许静默当「没有语料」
        return {}, {}, "unavailable: %s" % exc
    out: dict[str, dict] = {}
    misses: dict[str, dict] = {}
    for did, entry in sorted(entries.items()):
        # 工作区归一走 host_corpus 的**唯一实现**（本仓不许有第二份：两份行为不同 ⇒
        # 「小写盘符无关」的注释与实现对不上 ⇒ join 时好时坏）。
        ws = host_corpus.normalize_workspace(str(entry.get("workspace") or ""))
        if not ws:
            continue
        try:
            sessions = host_corpus.sessions_by_workspace(ws, db_path)
        except Exception as exc:
            return out, misses, "unavailable: %s" % exc
        hit = None
        for sess in sessions:
            if int(sess.get("parts_count") or 0) > 0:
                hit = sess
                break
        if hit is None:
            misses[did] = {
                "workspace": ws,
                "expected_at": str(entry.get("corpus_session_created_at") or ""),
            }
            continue
        out[did] = {"corpus_session_id": str(hit.get("session_id") or ""),
                    "lb": str(hit.get("created_at") or ""),
                    "ub": str(hit.get("last_part_at") or ""),
                    "corpus_parts_count": int(hit.get("parts_count") or 0)}
    return out, misses, "ok"


# ---------------------------------------------------------------------------
# 主检查
# ---------------------------------------------------------------------------

def check(ledger_path: Path, warden_path: Path, orchestrator: OrchestratorView | None = None,
          agent_ids: set[str] | None = None, agent_status: str = "unavailable",
          worker_show: dict[str, dict] | None = None,
          ignore_dispatch: set[str] | None = None,
          workspace_root: Path | None = None,
          worker_read: dict[str, dict] | None = None,
          worker_read_status: str = "unavailable",
          dispatch_facts: dict[str, dict] | None = None,
          dispatch_facts_status: str = "skipped",
          mechanism_since: str = "",
          host_scope: dict | None = None,
          corpus_facts: dict[str, dict] | None = None,
          corpus_status: str = "skipped",
          corpus_lookup=None,
          corpus_missing: dict[str, dict] | None = None,
          corpus_earliest: str = "",
          pending_window_minutes: int = DEFAULT_PENDING_WINDOW_MINUTES,
          now_epoch: float | None = None) -> dict:
    problems: list[str] = []
    entries, ledger_problems = parse_ledger(ledger_path)
    problems.extend(ledger_problems)

    orch = orchestrator if orchestrator is not None else OrchestratorView("unavailable", "未提供编排器输入")
    # 派工事实并进编排器视图（**补充**：不改派工集合；状态类字段冲突时 facts 优先）
    facts = dispatch_facts or {}
    orch, facts_conflicts, facts_only = merge_dispatch_facts(orch, facts)
    agent_set = agent_ids if agent_ids is not None else set()
    show_map = worker_show or {}
    # 转录核验结果（D3 的 truncated 判据要读它）⇒ 必须**先**绑定。
    # 为什么：之前它在函数后半段才赋值，而 D3 段在前面读它 ⇒ 只要走到「linked 行的会话
    # 不在枚举里」那条分支（= D3 本来就要判的场景），就 UnboundLocalError 崩掉。
    read_map = worker_read or {}
    ignored = ignore_dispatch or set()

    # 候选根：显式工作区根 → 台账目录的上上级（= 会话工作区根）→ 当前工作目录 → 台账目录
    roots: list[Path] = []
    if workspace_root is not None:
        roots.append(Path(workspace_root))
    ledger_dir = ledger_path.resolve().parent
    roots += [ledger_dir.parent.parent, Path.cwd(), ledger_dir]

    # 派工集合 = 台账（被校验的一路）∪ 编排器可比集（事实源）
    ledger_active = {d: e for d, e in entries.items()
                     if e.get("status") in ("dispatched", "linked", "done")}
    ledger_ids = set(ledger_active)
    comparable = set(orch.comparable) - ignored
    dispatch_set = ledger_ids | comparable
    # D4（第十四封）：派发/回报/落库三数**只从被检查的这一个台账文件的 dispatch_ids 算**。
    #   dispatch_set 仍留给 D1/D2 的可见字段与差集（跨会话的派工只出现在可见面，不进三数）。
    #   为什么必须这样：三数随**别人的派工**变化 ⇒ 同一份代码两个时刻两个结论 ⇒ 基线不可复跑。
    dispatched = len(ledger_ids)

    # D1 阈值 T（机制生效时刻）：台账文件名 = 协调者 session id ⇒ 查它的创建时刻；
    # 查不到 ⇒ --mechanism-since ⇒ 台账 min(started_at)（此时必须说清「阈值随台账漂移」）。
    threshold, threshold_source, threshold_note = resolve_threshold(
        ledger_path, entries, mechanism_since, corpus_lookup)

    # D8 语料存在性 + D1 域判定（每个派工一条）
    #   LB = 语料会话创建时刻（**只有 LB 能证明在域内**）；UB = 语料尾部窗口上界。
    #   时间界的优先级：--dispatch-facts 显式给的 lb/ub 优先于语料探测出来的。
    scope_by_dispatch: dict[str, str] = {}
    recalled_corpus_ids: set[str] = set()
    for did in sorted(dispatch_set):
        fact = facts.get(did, {})
        corpus = (corpus_facts or {}).get(did, {})
        entry = ledger_active.get(did, {})
        # LB（语料会话创建时刻）的取数优先级：显式事实 > 台账行自带的
        # corpus_session_created_at > 语料探测结果。台账行自带那一份是**同一个量**
        # （第十四封 §五的 LB 定义就是「语料 time_created」）⇒ 用它不必每次重扫语料库，
        # 域判定也就不随「此刻语料库里有没有那条会话」漂移。
        lb = str(fact.get("lb") or entry.get("corpus_session_created_at")
                 or corpus.get("lb") or "")
        ub = str(fact.get("ub") or corpus.get("ub") or "")
        scope_by_dispatch[did] = scope_verdict(lb, ub, threshold)
        if corpus.get("corpus_session_id"):
            recalled_corpus_ids.add(did)

    # D8 语料存在性（第十四封 D8 / 判据 J15）：台账行带 workspace ⇒ 按工作区 join 语料库；
    #   join 不到 ⇒ **判红并点名**（子代理的活儿没留下语料 ⇒ 召不回来）。
    # 两个例外**不判红**（只记可见结论）：
    #   ① 库被轮转/重建：台账行自称的语料会话创建时刻**早于**库里最早可用时刻 ⇒ `unavailable`；
    #   ② 派工刚发生：`status == dispatched` 且还在宽限窗口内（默认 1440 分钟）⇒ `pending`（语料可能还没落库）。
    # 另外两道「宁可不红，不许假红」的闸：
    #   · 域判定 `undetermined`（连 LB 都查不到 ⇒ 连是不是本机制的派工都不知道）⇒ 只记可见结论；
    #   · 不在被检查的这一个台账文件里（别的会话的派工）⇒ 只记可见结论（D4 取数域一致）。
    corpus_missing_detail: list[dict] = []
    corpus_unavailable: list[str] = []
    corpus_pending: list[str] = []
    now = now_epoch if now_epoch is not None else time.time()
    for did in sorted(corpus_missing or {}):
        info = (corpus_missing or {}).get(did) or {}
        expected = str(info.get("expected_at") or "")
        scope = scope_by_dispatch.get(did, SCOPE_UNDETERMINED)
        entry = ledger_active.get(did, {})
        detail = {"dispatch_id": did, "workspace": str(info.get("workspace") or ""),
                  "expected_at": expected, "scope": scope,
                  "in_ledger": did in ledger_ids}
        exp_ts = parse_instant(expected)
        earliest_ts = parse_instant(corpus_earliest)
        if exp_ts is not None and earliest_ts is not None and exp_ts < earliest_ts:
            detail["verdict"] = "unavailable"
            corpus_unavailable.append(did)
            corpus_missing_detail.append(detail)
            continue
        started_ts = parse_instant(entry.get("started_at"))
        if (entry.get("status") == "dispatched" and started_ts is not None
                and (now - started_ts) <= pending_window_minutes * 60):
            detail["verdict"] = "pending"
            corpus_pending.append(did)
            corpus_missing_detail.append(detail)
            continue
        detail["verdict"] = "missing"
        corpus_missing_detail.append(detail)
        if did in ledger_ids and scope == SCOPE_IN_DOMAIN:
            problems.append("派工 %s 的工作区在宿主语料库里 join 不到会话"
                            "（子代理的活儿没留下语料 ⇒ 召不回来）" % did)

    # J7 双向差集：编排器有、台账无 ⇒ 派工未记账（最该抓的一类漏）
    #
    # **判红要三道闸同时成立**（第十四封 D1 + J13）：
    #   ① 在域内（in_domain：只有 LB 能证明；机制生效**之前**的派工不算漏记）；
    #   ② 派工**已收尾**（还在跑的兄弟派工此刻没有回报可落、台账那行也可能还没落盘
    #      ⇒ 拿它判「未记账」是假红）；
    #   ③ 可归到被检查的这次 run（别的 run 的派工落到这台账上是**串台**，不是漏记）。
    # 不满足的只记**可见结论**（unaccounted_deferred），不判红——宁可不红，不许假红。
    unaccounted_all = sorted(comparable - ledger_ids)
    unaccounted: list[str] = []
    unaccounted_deferred: list[dict] = []
    checked_run = _checked_run_id(orch, entries)
    for did in unaccounted_all:
        scope = scope_by_dispatch.get(did, SCOPE_UNDETERMINED)
        gates = {
            "in_domain": scope == SCOPE_IN_DOMAIN,
            "terminal": orch.is_terminal(did),
            "same_run": _same_run(did, orch, show_map, checked_run),
        }
        if all(gates.values()):
            unaccounted.append(did)
        else:
            unaccounted_deferred.append({
                "dispatch_id": did, "scope": scope,
                "in_domain": gates["in_domain"], "terminal": gates["terminal"],
                "same_run": gates["same_run"],
            })
    if orch.status == "ok" and unaccounted:
        problems.append("派工未记账（编排器有、台账无）：%s" % "、".join(unaccounted))
    # 台账有、编排器无 ⇒ 漂移（跨 run 的不算漂移，列进 out_of_scope）
    # 判红红线（两条任一成立）：① 该 id 的 run id == 被检查的这次 run（同 run 里有、台账外没有
    #   ⇒ 编排器根本没派过它）；② 该 id **不在编排器已知的派工集合里**（known，含跨 run）
    #   ⇒ 编排器压根不认这个派工。第三态：查不到该 id 的 run（id 在 known 里但对不上 run）
    #   ⇒ 记 unverified_scope（**可见、不点名漂移**）——判据查不到就不判红（宁可不红，不许假红）。
    #   第四种「查不到」：编排器这一路整体**不可得**（unavailable）⇒ 同样不判漂移
    #   （说「编排器没有它」是凭空断言）。
    out_of_scope: list[str] = []
    unverified: list[str] = []
    for did in sorted(ledger_ids - comparable):
        if did in ignored:
            # 显式豁免（--ignore-dispatch）⇒ 可见、不判红（不许无声消失）
            out_of_scope.append(did)
            continue
        info = show_map.get(did)
        run_id = str((info or {}).get("runId") or "")
        if run_id and checked_run and run_id == checked_run:
            problems.append("台账与事实源漂移（台账有、同 run 的编排器没有）：%s" % did)
            continue
        if run_id and checked_run and run_id != checked_run:
            out_of_scope.append(did)
            continue
        if did not in orch.known:
            if orch.page_cap_hit or orch.status != "ok":
                # 「不在 known 里」不可靠：① 编排器列表撞页数上限；② 编排器这一路**不可得**
                #   （unavailable ⇒ 压根没拿到派工集合，说「编排器没有它」是凭空断言）
                # ⇒ 只记可见结论，不判红（宁可不红，不许假红）
                unverified.append(did)
            else:
                problems.append("台账与事实源漂移（台账有、编排器没有这个派工）：%s" % did)
            continue
        # 查不到该 id 的 run ⇒ unverified_scope（可见、不点名漂移）
        unverified.append(did)

    # 任务号交叉核对：台账的 task_id 与编排器给的 taskId 不一致 ⇒ 点名（抄错号了）
    for did in sorted(ledger_ids & set(orch.task_ids)):
        ledger_task = str(entries[did].get("task_id") or "").strip()
        orch_task = orch.task_ids[did]
        if ledger_task and orch_task and ledger_task != orch_task:
            problems.append("台账 %s 的 task_id 与编排器不一致：%s ≠ %s" % (did, ledger_task, orch_task))

    # 回报数：status=done 且回报文件可读
    reported_ids: set[str] = set()
    for did, entry in sorted(ledger_active.items()):
        if entry.get("status") != "done":
            continue
        report, rp_problems = resolve_report(ledger_path, did, str(entry.get("report_path") or ""), roots)
        problems.extend(rp_problems)
        if report is None:
            problems.append("派工 %s 的回报文件读不到：%s" % (did, entry.get("report_path")))
            continue
        reported_ids.add(did)
        problems.extend(check_report(report, str(entry.get("done_means") or "")))

    # 链接数 / 召回数：status ∈ {linked, done} 且带上了召回把手（orca_session_id 非空）
    #
    # 枚举命中与否 = **报告项、不判红**。实测事实：`orca agent list --json` 是**有界活视图**
    # （当前只列 kind=chat 的会话），已释放的 worker 会掉出列表，但 `orca agent read <id>` 仍能读
    # ⇒ 把「查不到」判红 = 把活视图当完整性判据 ⇒ 假红。硬判据留在台账侧：
    # linked/done 行必须带 orca_session_id（REQUIRED_LINKED，见台账格式校验）。
    linked_ids: set[str] = set()
    recalled_ids: set[str] = set()
    unverified_session: list[dict[str, str]] = []
    for did, entry in sorted(ledger_active.items()):
        if entry.get("status") not in ("linked", "done"):
            continue
        linked_ids.add(did)
        session_id = str(entry.get("orca_session_id") or "").strip()
        if not session_id:
            continue
        if agent_status != "ok":
            continue
        if session_id in agent_set:
            recalled_ids.add(did)
        else:
            # 不判红，但必须被点名（不许静默）：召回把手在，枚举暂时看不到而已
            unverified_session.append({"dispatch_id": did, "orca_session_id": session_id})

    # D3 会话回收判定（第十四封 §五）：**四条同时成立**才判红。
    #   status==linked ∧ liveness==live ∧ truncated==false ∧ host 在 hostScope 内
    # ⇒ 「枚举里查不到」只有在「worker 还活着 + 没截断 + 宿主在范围内」时才是真的断了；
    #   任一条**查不到**（未知）⇒ 视同未成立 ⇒ 不判红（宁可不红，不许假红）。
    session_evicted: list[str] = []
    d3_verdicts: dict[str, dict] = {}
    scope_host = host_scope or {}
    for did in sorted(ledger_active):
        entry = ledger_active[did]
        if entry.get("status") != "linked":
            continue                      # done 的 worker 会正常掉出枚举（不是被回收）
        session_id = str(entry.get("orca_session_id") or "").strip()
        if not session_id or agent_status != "ok" or session_id in agent_set:
            continue
        st = orch.state_of(did)
        info = read_map.get(did) or {}
        truncated = info.get("truncated") if info.get("ok") else None
        verdict, failed = d3_verdict(
            str(entry.get("status") or ""),
            str(st.get("liveness") or ""),
            truncated,
            host_in_scope(str(st.get("host") or ""), scope_host))
        d3_verdicts[did] = {"verdict": verdict, "failed": failed}
        if verdict == "evicted_confirmed":
            session_evicted.append(did)
            problems.append(
                "派工 %s 的会话在枚举里查不到，且四条判据同时成立"
                "（status=linked ∧ liveness=live ∧ 未截断 ∧ host 在 hostScope 内）"
                "⇒ 召回链断了（会话被回收）" % did)

    # 宿主可核验性：host 缺失 / hostScope 已知却不列它 ⇒ D3 第四条判不了（可见，不判红）
    unverifiable_host: list[str] = []
    for did in sorted(dispatch_set):
        host = str(orch.state_of(did).get("host") or "").strip()
        if not host:
            unverifiable_host.append(did)
            continue
        if scope_host.get("known") \
                and host not in (scope_host.get("host_ids") or set()) \
                and host not in (scope_host.get("omitted") or set()):
            unverifiable_host.append(did)

    # 转录召回核验（worker-read 通道）：这才是「召回链通不通」的权威探针
    # 探测范围 = 台账里的本会话派工（编排器里别的会话的派工不探——省时且不串味）。
    # read_map 已在函数开头绑定（D3 段要用它）。
    transcript_recalled: set[str] = set()
    transcript_unreadable: list[str] = []
    transcript_truncated: list[str] = []
    transcript_pages: dict[str, int] = {}
    for did in sorted(ledger_active):
        info = read_map.get(did)
        if info is None:
            continue
        transcript_pages[did] = int(info.get("pages") or 0)
        if info.get("ok"):
            transcript_recalled.add(did)
            if info.get("truncated"):
                transcript_truncated.append(did)
        else:
            transcript_unreadable.append(did)

    # 落库数：裁决表来源列里出现过的 dispatch_id（去重）
    try:
        warden_text = warden_path.read_text(encoding="utf-8")
    except OSError as exc:
        problems.append("读不了裁决表文件：%s" % exc)
        warden_text = ""
    table = pick_recall_table(parse_tables(warden_text))
    if table is None:
        problems.append("找不到裁决表（markdown 表格，表头含 工作簇/裁决/来源 列）")
    elif not any("来源" in cell for cell in table["header"]):
        problems.append("裁决表没有「来源」列（Step 1.5 增列要求：来源列是落库数的取数面）")
    anchors_ids, rows_by, main_rows, anchors, bad_cells = extract_sources(table, dispatch_set)
    # D4：落库数只算**被检查的这一个台账文件**里的派工（别的会话的派工不进三数、
    # 也不判漏蒸——它们出现在 rows_by_dispatch / anchors 这些可见字段里）。
    distilled_ids = anchors_ids & ledger_ids
    distilled = len(distilled_ids)

    # 来源列格式非法（整格既不是 `主 agent`、也不是 `子代理:<id>`、也不是已知 id）
    # ⇒ **单报一条**（不许把错字当幽灵锚报出去：那是同一格造出的一串假问题）。
    for cell in bad_cells:
        problems.append("来源列格式非法（只认 `主 agent` / `子代理:<dispatch_id>`）：%s" % cell)

    # J8 来源锚零缺失门禁：每个 子代理:<id> 都必须 ∈ 派发集合
    # （这条**已经**覆盖「锚指向台账与编排器都没有的 id」＝幽灵锚 ⇒ 不再另报一条同义的）
    for did in sorted(set(anchors)):
        if did not in dispatch_set:
            problems.append("来源锚指向不存在的派工：%s" % did)

    # J10 转录截断门禁：worker-read 的 warnings 里有截断信号 ⇒ 该派工的转录召回不完整
    #     ⇒ 判红，**除非**裁决表里显式标注了该 id 的截断（标注 = 承认，不静默）。
    #     标注判据：措辞与该 dispatch id **同行** + 措辞显式指认转录（泛用词不算，
    #     实测真实裁决表的「构建输出截断」行就带该 id，泛用词会把静默截断放过）；
    #     id **逐字**比对（`ctx_ab` 不许被 `ctx_abc` 的标注豁免 —— 子串判 = 判据漏检自己）。
    for did in transcript_truncated:
        annotated = any(_id_in_line(did, line) and any(mark in line for mark in ANNOTATION_MARKERS)
                        for line in warden_text.splitlines())
        if annotated:
            continue
        problems.append("派工 %s 的转录召回被截断（worker-read 有截断信号）——"
                        "须在裁决表里显式标注「仅取到尾部 N 条」，否则不许判绿" % did)

    # J1 三数对账（对账域 = **成熟行**，协调者裁决 2026-12-27）：
    #   成熟行 = status=done ∪ 已有可读回报（reported_ids）；在跑的派工（dispatched/linked
    #   且尚无回报）台账里本来就没有回报行 ⇒ 判「漏蒸/缺回报」是假红 ⇒ 归「尚未回报」
    #   （not_yet_reported 可见字段），不进三数、不判红。
    not_yet_reported = sorted(
        did for did in ledger_ids - reported_ids
        if str(ledger_active[did].get("status") or "") != "done")
    matured_ids = ledger_ids - set(not_yet_reported)
    matured_distilled = anchors_ids & matured_ids
    if not (len(matured_ids) == len(reported_ids) == len(matured_distilled)):
        problems.append("三数对账不平（成熟行）：派发数 %d ≠ 回报数 %d ≠ 落库数 %d" %
                        (len(matured_ids), len(reported_ids), len(matured_distilled)))
        # 「缺回报」只判 done 行（协调者裁决 2026-12-27）：status=done 却既没有回报列、
        # 也没有对应报告文件 ⇒ 真缺回报；dispatched/linked 未回报归 not_yet_reported。
        missing_report = sorted(
            did for did in ledger_ids - reported_ids
            if str(ledger_active[did].get("status") or "") == "done")
        # 「有回报但没落库」= **有回报** ∧ **没落库**（严格，J12）：
        #   集合必须是 reported_ids − distilled_ids。若写成 dispatch_set − distilled_ids，
        #   「既没回报也没落库」的派工会同时出现在「缺回报」与「有回报但没落库」两条
        #   **语义相反**的消息里（文案说有回报，实际没有）⇒ 自相矛盾。
        #   「既没回报也没落库」的 done 行由「缺回报的派工」与 J4（裁决表里没有任何来源行）覆盖。
        missing_landing = sorted(reported_ids - distilled_ids)
        if missing_report:
            problems.append("缺回报的派工：%s" % "、".join(missing_report))
        if missing_landing:
            problems.append("有回报但没落库的派工（漏蒸）：%s" % "、".join(missing_landing))

    # J4 每个**成熟行**派工在裁决表里 ≥1 行（有回报却没落库 = 漏蒸）
    #   D4：只针对**被检查的这个台账文件**里的派工（别的会话的派工没有来源行是正常的）
    #   协调者裁决 2026-12-27：只判成熟行；在跑行（dispatched/linked 且尚无回报）还没落库是
    #   正常的 ⇒ 归「尚未回报」（not_yet_reported，可见、不判红），**不许**被说成「漏蒸」。
    #   措辞按 status 分流（在成熟行域内保留）：成熟行没落库 = 「漏蒸」。
    for did in sorted(matured_ids):
        if did not in distilled_ids:
            problems.append("派工 %s 在裁决表里没有任何来源行（漏蒸）" % did)

    # J6 未回报/未链接的派工被点名（**可见面**，本身不判死）：
    #   pending = 还没回报（在跑的归 not_yet_reported，不判红）；
    #   unlinked = 召回链还没接上（没到 linked 态，或缺 orca_session_id）
    pending = sorted(d for d, e in ledger_active.items() if e.get("status") == "dispatched")
    unlinked = sorted(d for d, e in ledger_active.items()
                      if e.get("status") == "dispatched"
                      or not str(e.get("orca_session_id") or "").strip())

    result = {
        "ok": not problems,
        "dispatched": dispatched,
        # 对账域 = 成熟行（done ∪ 已有可读回报）里的派工数；J1 比的是它与 reported / distilled，
        # 不是 dispatched（dispatched 含在跑行，与 reported 不相等是正常的）
        "matured_dispatched": len(matured_ids),
        "reported": len(reported_ids),
        "distilled": distilled,
        # 召回数**拆成两个**（第十四封 §五）：枚举命中 vs 语料命中，别混成一个数
        "recalled_session": len(recalled_ids),
        "recalled_corpus": len(recalled_corpus_ids),
        "linked": len(linked_ids),
        "rows_by_dispatch": rows_by,
        "main_agent_rows": main_rows,
        "pending_dispatch": pending,
        # 在跑还没回报的派工（协调者裁决 2026-12-27）：可见、不判红、不进三数
        "not_yet_reported": not_yet_reported,
        "unlinked_dispatch": unlinked,
        "orchestrator": orch.status,
        "orchestrator_scope": orch.scope_source,
        "orchestrator_run": orch.run_id,
        "orchestrator_dispatch_count": len(orch.comparable),
        "orchestrator_known_count": len(orch.known),
        "agent_list": agent_status,
        "agent_count": len(agent_set),
        "worker_read": worker_read_status,
        "transcript_recalled": len(transcript_recalled),
        "transcript_unreadable": transcript_unreadable,
        "transcript_truncated": transcript_truncated,
        "transcript_pages": transcript_pages,
        "out_of_scope": out_of_scope,
        "unverified_scope": unverified,
        # 派工未记账的三道闸没全过的那些（可见、不判红；不许静默消失）
        "unaccounted_deferred": unaccounted_deferred,
        "checked_run": checked_run,
        "unverified_session": unverified_session,
        "ignored_dispatch": sorted(ignored),
        # D1 域判定 / D3 会话回收 / D8 语料存在性（第十四封）
        "threshold": threshold,
        "threshold_source": threshold_source,
        "threshold_note": threshold_note,
        "scope_by_dispatch": scope_by_dispatch,
        "session_evicted": session_evicted,
        "session_evicted_detail": d3_verdicts,
        "unverifiable_host": unverifiable_host,
        "corpus_status": corpus_status,
        "corpus_hit": sorted(recalled_corpus_ids),
        # D8 语料存在性（第十四封 D8 / 判据 J15）：join 不到的那些，逐条留判定记录
        "corpus_missing_detail": corpus_missing_detail,
        "corpus_unavailable": corpus_unavailable,
        "corpus_pending": corpus_pending,
        "corpus_earliest": corpus_earliest,
        # 派工事实（--dispatch-facts）：补充，不改派工集合
        "dispatch_facts_status": dispatch_facts_status,
        "dispatch_facts_count": len(facts),
        "dispatch_facts_conflicts": facts_conflicts,
        "dispatch_facts_only": facts_only,
        "problems": problems,
    }
    return result


# ---------------------------------------------------------------------------
# 自检（先红后绿：缺召回的夹具必须非零退出）
# ---------------------------------------------------------------------------

REPORT_TEMPLATE = """# 子 agent 工作回报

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
- 未决项：无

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
| 评审轮次 | 1 / 1 |
| 是否复用同一上下文 | 是 |
"""

WARDEN_TEMPLATE = """| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 | 来源 |
|---|---|---|---|---|---|
| 台账格式 | 两阶段台账怎么写 | 提炼 | 用过 | 进 Step 2 | 主 agent |
| 踩坑账格式 | 踩坑账字段口径 | 提炼 | 用过 | 进 Step 4 | 子代理:{did} |
"""


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def session_id_for(dispatch_id: str) -> str:
    """夹具里 worker 会话 id 的约定（自检用；真实值由 orca agent list 枚举给出）。"""
    return "sess-" + dispatch_id


def _fixtures(root: Path) -> tuple[Path, Path, list[str]]:
    """造一套绿夹具：2 个派工、2 份回报、裁决表 3 行（2 子代理 + 1 主 agent）。"""
    reports = root / "reports"
    ids = ["ctx_aaa111", "ctx_bbb222"]
    lines = []
    for did in ids:
        _write(reports / ("task-%s.md" % did),
               REPORT_TEMPLATE.format(did=did, done_means="跑通 check_recall.py --self-test 并贴出输出"))
        lines.append(json.dumps({
            "dispatch_id": did, "task_id": "task_" + did[-3:], "agent": "builder",
            "worktree": "wt-demo", "task_brief": "做一件小事",
            "done_means": "跑通 check_recall.py --self-test 并贴出输出",
            "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
            "status": "done", "report_path": "reports/task-%s.md" % did, "outcome": "succeeded",
            "orca_session_id": session_id_for(did), "workspace": "wt-demo",
            "linked_at": "2026-12-26T10:05:00+08:00",
        }, ensure_ascii=False))
    ledger = _write(root / ".local" / "subagent-ledger" / "sess-demo.jsonl",
                    "\n".join(lines) + "\n")
    warden = _write(root / "warden.md",
                    WARDEN_TEMPLATE.format(did=ids[0])
                    + "| 第二簇 | 别的子 agent 的簇 | 提炼 | 用过 | 进 Step 3 | 子代理:%s |\n" % ids[1])
    return ledger, warden, ids


def _orch_payload(ids: list[str], scope_source: str = "bound", run_id: str = "run_demo",
                  extra: list[str] | None = None) -> dict:
    """造一份编排器 worker-list 形状的输入（字段名照 CLI 实测：camelCase）。"""
    workers = []
    for did in list(ids) + list(extra or []):
        workers.append({"dispatchId": did, "taskId": "task_" + did[-3:], "state": "succeeded",
                        "outcome": "succeeded", "liveness": "exited", "agent": "builder",
                        "terminal": "structworker_x", "terminalState": "released",
                        "workspace": "wt::C:/tmp/wt", "host": "local"})
    scope = {"source": scope_source}
    if run_id:
        scope["run"] = run_id
    return {"ok": True, "result": {"workers": workers, "scope": scope}}


def _agent_payload(session_ids: list[str]) -> dict:
    return {"ok": True, "result": {"agents": [
        {"orcaSessionId": sid, "kind": "chat", "agent": "opencode2", "state": "done",
         "workspace": "wt", "hostId": "local"} for sid in session_ids]}}


def _green_baseline3(root: Path) -> dict:
    """绿基线③ 的**仓内自造**夹具：单 dispatch 编排器快照 + 4 子代理行 + 5 主 agent 行。

    为什么自造而不是引仓外夹具：仓外 `.local/fixtures/` 属过程产物、不入库
    ⇒ 换台机器就复跑不了这条基线；夹具形状进仓内自检 ⇒ 任何机器都能复跑。
    形状对齐真实那一轮（1 个派工 / 裁决表 9 行 = 4 子代理 + 5 主 agent）。
    """
    root.mkdir(parents=True, exist_ok=True)
    did = "ctx_green003"
    done_means = "跑通 check_recall.py --self-test 并贴出输出"
    _write(root / "reports" / ("task-%s.md" % did),
           REPORT_TEMPLATE.format(did=did, done_means=done_means))
    ledger = _write(root / ".local" / "subagent-ledger" / "sess-gb3.jsonl", json.dumps({
        "dispatch_id": did, "task_id": "task_003", "agent": "builder", "worktree": "wt-gb3",
        "task_brief": "做一件小事", "done_means": done_means,
        "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
        "status": "done", "report_path": "reports/task-%s.md" % did, "outcome": "succeeded",
        "orca_session_id": session_id_for(did), "workspace": "wt-gb3",
        "linked_at": "2026-12-26T10:05:00+08:00",
    }, ensure_ascii=False) + "\n")
    rows = ["| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 | 来源 |",
            "|---|---|---|---|---|---|"]
    for i in range(5):
        rows.append("| 主簇%d | 主 agent 的工作簇 | 提炼 | 用过 | 进 Step 2 | 主 agent |" % (i + 1))
    for i in range(4):
        rows.append("| 子簇%d | 子 agent 的独立簇 | 提炼 | 用过 | 进 Step 2 | 子代理:%s |" % (i + 1, did))
    warden = _write(root / "warden.md", "\n".join(rows) + "\n")
    orch = _write(root / "orch.json", json.dumps({
        "ok": True, "result": {"workers": [{
            "dispatchId": did, "taskId": "task_003", "state": "succeeded",
            "outcome": "succeeded", "liveness": "exited", "agent": "builder",
            "terminal": "structworker_gb3", "terminalState": "released",
            "workspace": "wt-gb3::/tmp/wt-gb3", "host": "local"}],
            "scope": {"source": "bound", "run": "run_gb3"}}}, ensure_ascii=False))
    return {"ledger": ledger, "warden": warden, "orch": orch, "did": did}


def selftest() -> None:
    problems: list[str] = []
    tmp = Path(tempfile.mkdtemp(prefix="check-recall-test-"))
    ledger, warden, ids = _fixtures(tmp)

    def expect(cond: bool, msg: str) -> None:
        if not cond:
            problems.append(msg)

    orch = parse_orchestrator(_orch_payload(ids))
    agent_ids, agent_status = parse_agent_list(_agent_payload([session_id_for(d) for d in ids]))

    # ① 绿夹具：三个数都是 2
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(r["ok"], "绿夹具应通过，实际 problems=%s" % r["problems"])
    expect(r["dispatched"] == 2 and r["reported"] == 2 and r["distilled"] == 2,
           "绿夹具三数应为 2/2/2，实际 %s/%s/%s" % (r["dispatched"], r["reported"], r["distilled"]))
    expect(r["rows_by_dispatch"].get(ids[0]) == 1, "rows_by_dispatch 应记每个 id 的行数")
    expect(r["main_agent_rows"] == 1, "主 agent 行数应为 1，实际 %d" % r["main_agent_rows"])
    expect(r["orchestrator"] == "ok", "编排器这一路的状态字段应为 ok")

    # ② 红：回报文件丢了 ⇒ 回报数 1 ⇒ 三数不平
    missing_report = tmp / "reports" / ("task-%s.md" % ids[1])
    saved = missing_report.read_text(encoding="utf-8")
    missing_report.unlink()
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "回报文件缺失时应判不通过")
    expect(any("三数对账" in p for p in r["problems"]), "应点名三数对账不平")
    missing_report.write_text(saved, encoding="utf-8")

    # ③ 红：踩坑账空（只剩「无」）⇒ J3 抓
    empty_pit = tmp / "reports" / ("task-%s.md" % ids[0])
    saved = empty_pit.read_text(encoding="utf-8")
    empty_pit.write_text(saved.replace(
        "- 当时以为：台账要回写改 dispatched 行\n"
        "  实际是：last-wins 追加即可\n"
        "  教训是：别为省一行去改旧行", "无"), encoding="utf-8")
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "踩坑账为空时应判不通过")
    expect(any("踩坑账" in p for p in r["problems"]), "应点名踩坑账为空")
    empty_pit.write_text(saved, encoding="utf-8")

    # ③b 红：死路小节整段留空 ⇒ J11 抓（死路是最常被压缩丢掉的字段）
    empty_dead_end = tmp / "reports" / ("task-%s.md" % ids[0])
    saved = empty_dead_end.read_text(encoding="utf-8")
    empty_dead_end.write_text(saved.replace(
        "### 死路\n\n- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通", "### 死路"),
        encoding="utf-8")
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "死路小节为空时应判不通过")
    expect(any("死路" in p for p in r["problems"]), "应点名死路小节为空")
    empty_dead_end.write_text(saved, encoding="utf-8")

    # ③c 绿：死路写「无」= 显式声明没有死路 ⇒ 不判红（与踩坑账「无」判红**故意不同**）
    none_dead_end = tmp / "reports" / ("task-%s.md" % ids[1])
    saved = none_dead_end.read_text(encoding="utf-8")
    none_dead_end.write_text(saved.replace(
        "- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通", "无"), encoding="utf-8")
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(r["ok"], "死路写「无」（显式声明）时应判绿，实际 problems=%s" % r["problems"])
    none_dead_end.write_text(saved, encoding="utf-8")

    # ④ 红：证据段标题被改 ⇒ J3 抓
    no_evidence = tmp / "reports" / ("task-%s.md" % ids[1])
    saved = no_evidence.read_text(encoding="utf-8")
    no_evidence.write_text(saved.replace("## 3. 证据", "## 3. 别的段"), encoding="utf-8")
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "证据段标题被改时应判不通过")
    no_evidence.write_text(saved, encoding="utf-8")

    # ⑤ 红：裁决表漏掉一个子代理 ⇒ 落库数 1 ⇒ 漏蒸
    short_warden = _write(tmp / "warden-short.md", WARDEN_TEMPLATE.format(did=ids[0]))
    r = check(ledger, short_warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "裁决表漏落库时应判不通过")
    expect(any("漏蒸" in p for p in r["problems"]), "应点名漏蒸")

    # ⑥ 红：台账行不是合法 JSON / 缺字段 ⇒ J5 抓
    bad_ledger = _write(tmp / "bad.jsonl", "not json\n" + json.dumps({"dispatch_id": "ctx_x"}) + "\n")
    r = check(bad_ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "坏台账应判不通过")
    expect(any("合法 JSON" in p or "缺必填字段" in p for p in r["problems"]), "应点名台账格式问题")

    # ⑦ 绿：派工还没回报（status=dispatched）⇒ 归「尚未回报」（not_yet_reported），
    #     不进三数、不判红（协调者裁决 2026-12-27：worker 还在跑/还没回报，
    #     台账本来就没有回报行，判「缺回报/漏蒸」是假红）。
    #     夹具注意：orch 必须用 unavailable 形态（全量夹具 scope_source=bound，
    #     ctx_pending 不在 known 里 ⇒ 会假红「台账与事实源漂移」）；warden 只盖
    #     ctx_pending（全量 warden 的锚不属于派发集合 ⇒ 会假红 J8 来源锚）。
    pending_ledger = _write(tmp / "pending.jsonl", json.dumps({
        "dispatch_id": "ctx_pending", "task_id": "task_p", "agent": "builder",
        "worktree": "wt-demo", "task_brief": "做一件小事", "done_means": "做完",
        "started_at": "2026-12-26T10:00:00+08:00", "status": "dispatched",
    }, ensure_ascii=False) + "\n")
    pending_warden = _write(tmp / "warden-pending.md", WARDEN_TEMPLATE.format(did="ctx_pending"))
    r = check(pending_ledger, pending_warden,
              OrchestratorView("unavailable", "未提供编排器输入"), agent_ids, agent_status)
    expect(r["ok"], "未回报的在跑派工应判绿（裁决 2026-12-27），实际 problems=%s" % r["problems"])
    expect(r["pending_dispatch"] == ["ctx_pending"], "未回报派工应被点名（可见面）")
    expect(r["not_yet_reported"] == ["ctx_pending"], "在跑未回报应归 not_yet_reported")
    expect(r["matured_dispatched"] == 0,
           "成熟派发数（对账域）应排除在跑行，实际=%s" % r["matured_dispatched"])
    expect(r["dispatched"] == 1,
           "dispatched 是台账行总数（含在跑行），不应等于成熟派发数，实际=%s" % r["dispatched"])
    expect(not any("缺回报" in p for p in r["problems"]),
           "未回报派工不许判「缺回报」（裁决 3），实际=%s" % r["problems"])

    # ⑦b 红：落库数对不上号（总数相等但换了 dispatch_id）⇒ J4 + J8 抓
    swapped_warden = _write(tmp / "warden-swapped.md", (WARDEN_TEMPLATE.format(did=ids[0])
                   + "| 第二簇 | 别的子 agent 的簇 | 提炼 | 用过 | 进 Step 3 | 子代理:ctx_ghost999 |\n"))
    r = check(ledger, swapped_warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "落库对不上号时应判不通过（三数相等也不许放过）")
    expect(any("漏蒸" in p for p in r["problems"]), "应点名漏蒸（总数相等但换了 id）")
    expect(any("来源锚指向不存在的派工" in p and "ctx_ghost999" in p for p in r["problems"]),
           "应点名来源锚指向不存在的派工 ctx_ghost999")

    # ⑦c 红：台账缺必填字段（worktree）⇒ J5 点名字段名
    one_entry = {"dispatch_id": ids[0], "task_id": "task_a", "agent": "builder",
                 "task_brief": "做一件小事", "done_means": "跑通 check_recall.py --self-test 并贴出输出",
                 "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
                 "status": "done", "report_path": "reports/task-%s.md" % ids[0]}
    expect("worktree" not in one_entry, "夹具前提：这条台账行确实缺 worktree")
    one_ledger = _write(tmp / "one.jsonl", json.dumps(one_entry, ensure_ascii=False) + "\n")
    one_warden = _write(tmp / "warden-one.md", "| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 | 来源 |\n"
                    "|---|---|---|---|---|---|\n"
                    "| 踩坑账格式 | 踩坑账字段口径 | 提炼 | 用过 | 进 Step 4 | 子代理:%s |\n" % ids[0])
    r = check(one_ledger, one_warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "缺必填字段时应判不通过")
    expect(any("缺必填字段" in p and "worktree" in p for p in r["problems"]),
           "应点名缺必填字段 worktree，实际=%s" % r["problems"])

    # ⑧ 红：踩坑账某条缺「教训是」⇒ 逐条三要素门禁点名
    pit_no_lesson = tmp / "reports" / ("task-%s.md" % ids[0])
    saved = pit_no_lesson.read_text(encoding="utf-8")
    pit_no_lesson.write_text(saved.replace("  教训是：别为省一行去改旧行", ""), encoding="utf-8")
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "踩坑账缺三要素时应判不通过")
    expect(any("第 5 段" in p and "缺要素" in p for p in r["problems"]),
           "应点名第 5 段缺要素，实际=%s" % r["problems"])
    pit_no_lesson.write_text(saved, encoding="utf-8")

    # ⑨ 红：编排器有、台账无 ⇒ 派工未记账（台账漏写一行 = 那个派工不在召回视野里）
    #     判红要**三道闸同时成立**（第十四封 D1 + J13）：在域内（LB ≥ T）∧ 已收尾 ∧ 属于本 run。
    orch_extra = parse_orchestrator(_orch_payload(ids, extra=["ctx_ccc333"]))
    # ① 有 LB（≥ T）⇒ 在域内 ⇒ 判红并点名
    r = check(ledger, warden, orch_extra, agent_ids, agent_status,
              dispatch_facts={"ctx_ccc333": {"lb": "2026-12-26T11:00:00+08:00"}})
    expect(not r["ok"], "编排器有台账无 + 在域内 + 已收尾时应判不通过")
    expect(any("派工未记账" in p and "ctx_ccc333" in p for p in r["problems"]),
           "应点名派工未记账 ctx_ccc333，实际=%s" % r["problems"])
    # ② 没有 LB ⇒ 域判定 undetermined ⇒ **不判红**，但必须可见（unaccounted_deferred）
    r = check(ledger, warden, orch_extra, agent_ids, agent_status)
    expect(not any("派工未记账" in p for p in r["problems"]),
           "域判定 unknown 时不该判派工未记账（宁可不红，不许假红），实际=%s" % r["problems"])
    expect(any(d.get("dispatch_id") == "ctx_ccc333" and d.get("in_domain") is False
               for d in r["unaccounted_deferred"]),
           "域判定 unknown 的派工应进 unaccounted_deferred（可见，不静默），实际=%s"
           % r["unaccounted_deferred"])
    # ③ 在域内但**还在跑**（未收尾）⇒ 不判红（兄弟派工此刻还没回报可落）
    live_payload = {"ok": True, "result": {"workers": [
        {"dispatchId": ids[0], "taskId": "task_111", "state": "running", "liveness": "live"},
        {"dispatchId": "ctx_live004", "taskId": "task_004", "state": "running",
         "liveness": "live"}], "scope": {"source": "bound", "run": "run_demo"}}}
    r = check(ledger, warden, parse_orchestrator(live_payload), agent_ids, agent_status,
              dispatch_facts={"ctx_live004": {"lb": "2026-12-26T11:00:00+08:00"}})
    expect(not any("派工未记账" in p for p in r["problems"]),
           "还在跑的派工不该判派工未记账（此刻没有回报可落），实际=%s" % r["problems"])
    expect(any(d.get("dispatch_id") == "ctx_live004" and d.get("terminal") is False
               for d in r["unaccounted_deferred"]),
           "还在跑的派工应进 unaccounted_deferred，实际=%s" % r["unaccounted_deferred"])
    # ④ 串台：可比集没收窄（scope=all）且该派工属于别的 run ⇒ 不判红（是串台，不是漏记）
    cross_payload = {"ok": True, "result": {"workers": [
        {"dispatchId": ids[0], "taskId": "task_111", "state": "succeeded", "liveness": "exited"},
        {"dispatchId": "ctx_cross005", "taskId": "task_005", "state": "succeeded",
         "liveness": "exited"}], "scope": {"source": "all", "run": "run_demo"}}}
    r = check(ledger, warden, parse_orchestrator(cross_payload), agent_ids, agent_status,
              dispatch_facts={"ctx_cross005": {"lb": "2026-12-26T11:00:00+08:00",
                                              "run_id": "run_other"}},
              worker_show={"ctx_cross005": {"runId": "run_other"}})
    expect(not any("派工未记账" in p for p in r["problems"]),
           "别的 run 的派工不该判派工未记账（那是串台），实际=%s" % r["problems"])
    # ⑤ D4：编排器多出来的派工不许把**派发数**带上去（三数只从被检查的台账算）
    r = check(ledger, warden, orch_extra, agent_ids, agent_status,
              dispatch_facts={"ctx_ccc333": {"lb": "2026-12-26T11:00:00+08:00"}})
    expect(r["dispatched"] == 2,
           "派发数只算被检查的台账（2）；编排器多出来的派工不许带进三数，实际=%d" % r["dispatched"])

    # ⑩ 红：台账有、编排器没有（同 run）⇒ 台账与事实源漂移
    one_only = parse_orchestrator(_orch_payload([ids[0]]))
    r = check(ledger, warden, one_only, agent_ids, agent_status,
              worker_show={ids[1]: {"runId": "run_demo"}})
    expect(not r["ok"], "台账有编排器无时应判不通过")
    expect(any("漂移" in p and ids[1] in p for p in r["problems"]),
           "应点名台账与事实源漂移，实际=%s" % r["problems"])
    expect(any("同 run" in p and ids[1] in p for p in r["problems"]),
           "同 run 漂移必须由「同 run」判词点名（与「编排器没有这个派工」形态可区分），实际=%s" % r["problems"])

    # ⑪ 不红：台账多一行但属于别的 run ⇒ 列 out_of_scope
    r = check(ledger, warden, one_only, agent_ids, agent_status,
              worker_show={ids[1]: {"runId": "run_other"}})
    expect(r["ok"], "别的 run 的台账 id 不该判红，实际 problems=%s" % r["problems"])
    expect(ids[1] in r["out_of_scope"], "别的 run 的 id 应列进 out_of_scope，实际=%s" % r["out_of_scope"])

    # ⑫ 不红：编排器不可用 ⇒ 标 unavailable（不许假装 ok）
    r = check(ledger, warden, OrchestratorView("unavailable", "命令失败"), agent_ids, agent_status)
    expect(r["orchestrator"] == "unavailable", "编排器不可用时应标 unavailable")
    expect(not any("派工未记账" in p for p in r["problems"]),
           "编排器不可用时不该判派工未记账，实际=%s" % r["problems"])

    # ⑬ 不红：同 task_id 两个不同 dispatch_id（续派）⇒ 不许判重复派工
    follow_ledger = _write(tmp / "followup.jsonl",
                           json.dumps({"dispatch_id": ids[0], "task_id": "task_same",
                                       "agent": "builder", "worktree": "wt-demo",
                                       "task_brief": "做一件小事",
                                       "done_means": "跑通 check_recall.py --self-test 并贴出输出",
                                       "started_at": "2026-12-26T10:00:00+08:00",
                                       "ended_at": "2026-12-26T10:20:00+08:00", "status": "done",
                                       "report_path": "reports/task-%s.md" % ids[0],
                                       "orca_session_id": session_id_for(ids[0]),
                                       "workspace": "wt-demo",
                                       "linked_at": "2026-12-26T10:05:00+08:00"},
                                      ensure_ascii=False) + "\n" +
                           json.dumps({"dispatch_id": ids[1], "task_id": "task_same",
                                       "agent": "builder", "worktree": "wt-demo",
                                       "task_brief": "做一件小事",
                                       "done_means": "跑通 check_recall.py --self-test 并贴出输出",
                                       "started_at": "2026-12-26T10:00:00+08:00",
                                       "ended_at": "2026-12-26T10:20:00+08:00", "status": "done",
                                       "report_path": "reports/task-%s.md" % ids[1],
                                       "orca_session_id": session_id_for(ids[1]),
                                       "workspace": "wt-demo",
                                       "linked_at": "2026-12-26T10:05:00+08:00"},
                                      ensure_ascii=False) + "\n")
    follow_orch = parse_orchestrator({"ok": True, "result": {"workers": [
        {"dispatchId": ids[0], "taskId": "task_same"}, {"dispatchId": ids[1], "taskId": "task_same"}],
        "scope": {"source": "bound", "run": "run_demo"}}})
    r = check(follow_ledger, warden, follow_orch, agent_ids, agent_status)
    expect(r["ok"], "同 task 两个 dispatch 不该判红，实际 problems=%s" % r["problems"])

    # ⑭ 红：回报路径里的 dispatchId 与台账不一致 ⇒ 防串号
    swap_ledger = _write(tmp / "swap.jsonl", json.dumps({
        "dispatch_id": ids[0], "task_id": "task_111", "agent": "builder", "worktree": "wt-demo",
        "task_brief": "做一件小事", "done_means": "跑通 check_recall.py --self-test 并贴出输出",
        "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
        "status": "done", "report_path": "reports/task-%s.md" % ids[1],
        "orca_session_id": session_id_for(ids[0]), "workspace": "wt-demo",
        "linked_at": "2026-12-26T10:05:00+08:00"}, ensure_ascii=False) + "\n")
    r = check(swap_ledger, warden, parse_orchestrator(_orch_payload([ids[0]])), agent_ids, agent_status)
    expect(not r["ok"], "回报路径串号时应判不通过")
    expect(any("防串号" in p for p in r["problems"]),
           "应点名回报路径防串号，实际=%s" % r["problems"])

    # ⑭b 红：两份 done 行指向**同一个不带 id** 的回报文件 ⇒ 判红（一份回报不能顶多个派工）
    #     实测缺陷：防串号只在落点串带 ctx_ token 时才比对 ⇒ 两边都「比不出问题」
    #     ⇒ 一份回报顶两个派工而 exit 0 假绿（修前实测：exit=0）。
    _write(tmp / "reports" / "shared.md",
           REPORT_TEMPLATE.format(did=ids[0],
                                  done_means="跑通 check_recall.py --self-test 并贴出输出"))
    shared_ledger = _write(tmp / "shared.jsonl", "\n".join(
        json.dumps({
            "dispatch_id": did, "task_id": "task_" + did[-3:], "agent": "builder",
            "worktree": "wt-demo", "task_brief": "做一件小事",
            "done_means": "跑通 check_recall.py --self-test 并贴出输出",
            "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
            "status": "done", "report_path": "reports/shared.md", "outcome": "succeeded",
            "orca_session_id": session_id_for(did), "workspace": "wt-demo",
            "linked_at": "2026-12-26T10:05:00+08:00",
        }, ensure_ascii=False) for did in ids) + "\n")
    r = check(shared_ledger, warden, parse_orchestrator(_orch_payload(ids)), agent_ids, agent_status)
    expect(not r["ok"], "一份回报顶两个派工时应判不通过（修前实测是 exit 0 假绿）")
    named = [p for p in r["problems"] if "没有带本派工的 dispatch_id" in p]
    expect(len(named) == 2,
           "两个派工都该被点名（落点没带 id），实际=%s" % r["problems"])

    # ⑮ 不红但要报告：台账里的 orca_session_id 在当前枚举里查不到
    #    （实测：`orca agent list --json` 是有界活视图，已释放的 worker 会掉出列表，
    #     但 `orca agent read <orcaSessionId>` 仍能读 ⇒ 枚举查不到 ≠ 召回链断）
    #    ⇒ 不判红，但必须被点名到 unverified_session（不许静默）。
    linked_ledger = _write(tmp / "linked.jsonl", json.dumps({
        "dispatch_id": ids[0], "task_id": "task_111", "agent": "builder", "worktree": "wt-demo",
        "task_brief": "做一件小事", "done_means": "跑通 check_recall.py --self-test 并贴出输出",
        "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
        "status": "done", "report_path": "reports/task-%s.md" % ids[0],
        "orca_session_id": "sess-missing", "workspace": "wt-demo",
        "linked_at": "2026-12-26T10:05:00+08:00"}, ensure_ascii=False) + "\n")
    # 只含一个派工的裁决表（避免来源锚零缺失门禁把另一个 id 算进来）
    warden_one = _write(tmp / "warden-one.md", WARDEN_TEMPLATE.format(did=ids[0]))
    r = check(linked_ledger, warden_one, parse_orchestrator(_orch_payload([ids[0]])), agent_ids, agent_status)
    expect(r["ok"], "枚举查不到不该判红（枚举是有界活视图），实际 problems=%s" % r["problems"])
    expect(any(u.get("dispatch_id") == ids[0] and u.get("orca_session_id") == "sess-missing"
               for u in r["unverified_session"]),
           "枚举查不到的会话应被点名到 unverified_session，实际=%s" % r["unverified_session"])
    expect(not any("查不到" in p for p in r["problems"]),
           "枚举查不到不该进 problems，实际=%s" % r["problems"])
    expect(r["recalled_session"] == 0,
           "枚举查不到时 recalled_session 应为 0，实际 %d" % r["recalled_session"])
    expect(r["recalled_corpus"] == 0,
           "没喂语料事实时 recalled_corpus 应为 0，实际 %d" % r["recalled_corpus"])

    # ⑯ 红：status=linked 缺 orca_session_id ⇒ 链接列必填
    no_session = _write(tmp / "nosession.jsonl", json.dumps({
        "dispatch_id": ids[0], "task_id": "task_111", "agent": "builder", "worktree": "wt-demo",
        "task_brief": "做一件小事", "done_means": "跑通 check_recall.py --self-test 并贴出输出",
        "started_at": "2026-12-26T10:00:00+08:00", "status": "linked",
        "workspace": "wt-demo", "linked_at": "2026-12-26T10:05:00+08:00"},
        ensure_ascii=False) + "\n")
    r = check(no_session, warden, parse_orchestrator(_orch_payload([ids[0]])), agent_ids, agent_status)
    expect(not r["ok"], "linked 缺 orca_session_id 时应判不通过")
    expect(any("缺必填字段" in p and "orca_session_id" in p for p in r["problems"]),
           "应点名缺必填字段 orca_session_id，实际=%s" % r["problems"])

    # ⑰ 不红：会话枚举不可用 ⇒ 标 unavailable，不静默也不误判
    r = check(linked_ledger, warden, parse_orchestrator(_orch_payload([ids[0]])), set(), "unavailable")
    expect(r["agent_list"] == "unavailable", "会话枚举不可用时应标 unavailable")
    expect(not any("查不到" in p for p in r["problems"]),
           "会话枚举不可用时不该判查不到，实际=%s" % r["problems"])

    # ⑱b J10 红：worker-read 报截断（warnings 里有截断信号）⇒ 判红并点名
    trunc_read = {ids[0]: {"ok": True, "pages": 1, "truncated": True,
                            "warnings": ["Older journal items were omitted from this page."],
                            "kinds": {"reasoning": 1}, "messages": 3, "ended": True},
                   ids[1]: {"ok": True, "pages": 1, "truncated": False, "warnings": [],
                            "kinds": {"tool-call": 2}, "messages": 2, "ended": True}}
    r = check(ledger, warden, orch, agent_ids, agent_status, worker_read=trunc_read,
              worker_read_status="ok")
    expect(not r["ok"], "worker-read 报截断时应判不通过")
    expect(any("转录召回被截断" in p and ids[0] in p for p in r["problems"]),
           "应点名转录召回被截断 + dispatch id，实际=%s" % r["problems"])
    expect(r["transcript_truncated"] == [ids[0]],
           "被截断的派工应进 transcript_truncated，实际=%s" % r["transcript_truncated"])
    expect(r["transcript_recalled"] == 2,
           "两个派工都读得到时 transcript_recalled 应为 2，实际 %d" % r["transcript_recalled"])

    # ⑱c J10 绿：裁决表里显式标注了「仅取到尾部 N 条」⇒ 截断免红（承认，不静默）
    annotated_warden = _write(tmp / "warden-annot.md",
                              WARDEN_TEMPLATE.format(did=ids[0])
                              + "| 第二簇 | 别的子 agent 的簇 | 提炼 | 用过 | 进 Step 3 | 子代理:%s |\n" % ids[1]
                              + "| 截断说明 | 该派工仅取到尾部 12 条 | 提炼 | 用过 | 进 Step 4 | 子代理:%s |\n" % ids[0])
    r = check(ledger, annotated_warden, orch, agent_ids, agent_status, worker_read=trunc_read,
              worker_read_status="ok")
    expect(r["ok"], "裁决表显式标注截断时不该判红，实际 problems=%s" % r["problems"])

    # ⑱d 报告项：worker-read 读不到某个派工 ⇒ 点名到 transcript_unreadable，不判红
    unread_read = {ids[0]: {"ok": False, "reason": "orca 退出码 1", "pages": 0,
                             "truncated": False, "warnings": [], "kinds": {}, "messages": 0,
                             "ended": False},
                   ids[1]: {"ok": True, "pages": 1, "truncated": False, "warnings": [],
                            "kinds": {}, "messages": 1, "ended": True}}
    r = check(ledger, warden, orch, agent_ids, agent_status, worker_read=unread_read,
              worker_read_status="ok")
    expect(r["ok"], "转录读不到不该判红（读不到 ≠ 漏蒸），实际 problems=%s" % r["problems"])
    expect(r["transcript_unreadable"] == [ids[0]],
           "读不到的派工应进 transcript_unreadable，实际=%s" % r["transcript_unreadable"])
    expect(r["transcript_recalled"] == 1,
           "只读到一个时 transcript_recalled 应为 1，实际 %d" % r["transcript_recalled"])

    # ⑱ CLI 级：绿夹具 exit 0、红夹具 exit 非 0（先红后绿的可执行证据）
    # 子进程 stdout 是 UTF-8（PYTHONIOENCODING=utf-8），父进程必须按 UTF-8 解码——
    # 不指定 encoding 会走 Windows 区域码页（cp1252/gbk）→ 中文 JSON 直接 UnicodeDecodeError。
    script = str(Path(__file__).resolve())
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    # CLI 级用例必须喂夹具输入：现场探测会连到本机真实 orca（真实枚举里没有夹具的会话 id）
    orch_file = _write(tmp / "orch.json", json.dumps(_orch_payload(ids), ensure_ascii=False))
    agent_file = _write(tmp / "agents.json",
                        json.dumps(_agent_payload([session_id_for(d) for d in ids]), ensure_ascii=False))
    cli_args = [sys.executable, script, "--ledger", str(ledger), "--warden", str(warden),
                "--orchestrator", str(orch_file), "--agent-list", str(agent_file)]
    green = subprocess.run(cli_args, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", env=env)
    expect(green.returncode == 0, "绿夹具 CLI 应 exit 0，实际 %d：%s" % (green.returncode, green.stdout))
    expect(json.loads(green.stdout.strip().splitlines()[-1])["ok"] is True, "绿夹具 CLI 应输出 ok=true")
    missing_report.unlink()
    red = subprocess.run(cli_args, capture_output=True, text=True, encoding="utf-8",
                         errors="replace", env=env)
    expect(red.returncode != 0, "红夹具 CLI 必须非零退出，实际 %d" % red.returncode)
    missing_report.write_text(saved, encoding="utf-8")

    # ⑱e CLI 级：--worker-read 喂截断夹具 ⇒ 非零退出；喂未截断夹具 ⇒ exit 0
    wr_trunc = _write(tmp / "wr-trunc.json", json.dumps({
        ids[0]: {"ok": True, "pages": 1, "truncated": True,
                 "warnings": ["Older journal items were omitted from this page."],
                 "messages": 2, "ended": True},
        ids[1]: {"ok": True, "pages": 1, "truncated": False, "warnings": [],
                 "messages": 2, "ended": True}}, ensure_ascii=False))
    wr_ok = _write(tmp / "wr-ok.json", json.dumps({
        ids[0]: {"ok": True, "pages": 1, "truncated": False, "warnings": [], "messages": 2,
                 "ended": True},
        ids[1]: {"ok": True, "pages": 1, "truncated": False, "warnings": [], "messages": 2,
                 "ended": True}}, ensure_ascii=False))
    wr_cli = cli_args + ["--worker-read", str(wr_trunc)]
    wr_red = subprocess.run(wr_cli, capture_output=True, text=True, encoding="utf-8",
                            errors="replace", env=env)
    expect(wr_red.returncode != 0,
           "worker-read 报截断的 CLI 必须非零退出，实际 %d：%s" % (wr_red.returncode, wr_red.stdout))
    wr_green = subprocess.run(cli_args + ["--worker-read", str(wr_ok)],
                              capture_output=True, text=True, encoding="utf-8",
                              errors="replace", env=env)
    expect(wr_green.returncode == 0,
           "worker-read 未截断的 CLI 应 exit 0，实际 %d：%s" % (wr_green.returncode, wr_green.stdout))
    expect(json.loads(wr_green.stdout.strip().splitlines()[-1])["transcript_recalled"] == 2,
           "CLI 输出的 transcript_recalled 应为 2")
    # 单条形态：--worker-read 配 --worker-read-dispatch
    wr_single = _write(tmp / "wr-single.json", json.dumps(
        {"ok": True, "pages": 1, "truncated": False, "warnings": [], "messages": 1,
         "ended": True}, ensure_ascii=False))
    wr_one = subprocess.run(cli_args + ["--worker-read", str(wr_single),
                                        "--worker-read-dispatch", ids[0]],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", env=env)
    expect(wr_one.returncode == 0,
           "worker-read 单条形态（带 --worker-read-dispatch）应 exit 0，实际 %d：%s"
           % (wr_one.returncode, wr_one.stdout))
    expect(json.loads(wr_one.stdout.strip().splitlines()[-1])["transcript_recalled"] == 1,
           "单条形态的 transcript_recalled 应为 1")

    # ⑲ 裁决 3 判定用例 + 源码哨兵（变异注入防线）
    #     协调者裁决 2026-12-27：「缺回报」只判 **done** 行——status=done 却既没有回报列、
    #     也没有对应报告文件 ⇒ 真缺回报（判红 + J4 点名），但**绝不**出现在「有回报但没落库」里
    #     （那是语义相反的话）；dispatched/linked 未回报 ⇒ 归 not_yet_reported（判绿、可见），
    #     不判漏蒸。旧夹具拿 dispatched 行判「缺回报」红——那正是裁决要消灭的假红。
    judge_id = "ctx_judge001"
    # 红侧：done 行 + 报告文件不存在 ⇒ 缺回报 + J4 点名（task_001 = _orch_payload 按
    # did[-3:] 推导的 taskId，必须对齐，否则先撞「task_id 不一致」那条）
    judge_ledger = _write(tmp / "judge.jsonl", json.dumps({
        "dispatch_id": judge_id, "task_id": "task_001", "agent": "builder",
        "worktree": "wt-demo", "task_brief": "做一件小事", "done_means": "做完",
        "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
        "status": "done", "report_path": "reports/task-%s.md" % judge_id,
        "outcome": "succeeded", "orca_session_id": session_id_for(judge_id),
        "workspace": "wt-demo", "linked_at": "2026-12-26T10:05:00+08:00",
    }, ensure_ascii=False) + "\n")
    judge_warden = _write(tmp / "judge-warden.md",
                          "| 工作簇 | 主题指纹（一句话） | 裁决 | 本次是否用过 | 去向 / 跳过理由 | 来源 |\n"
                          "|---|---|---|---|---|---|\n"
                          "| 台账格式 | 两阶段台账怎么写 | 提炼 | 用过 | 进 Step 2 | 主 agent |\n")
    r = check(judge_ledger, judge_warden, parse_orchestrator(_orch_payload([judge_id])),
              set(), "unavailable")
    expect(not r["ok"], "done 却缺回报的派工应判不通过")
    expect(any("缺回报的派工" in p and judge_id in p for p in r["problems"]),
           "该派工必须出现在「缺回报的派工」里，实际=%s" % r["problems"])
    expect(any("在裁决表里没有任何来源行" in p and judge_id in p for p in r["problems"]),
           "该派工必须被 J4 点名（done 且没落库 = 漏蒸），实际=%s" % r["problems"])
    expect(not any("尚未回报" in p and judge_id in p for p in r["problems"]),
           "done 行不许被说成「尚未回报」（那是 in-flight 行的措辞），实际=%s" % r["problems"])
    expect(not any("有回报但没落库" in p and judge_id in p for p in r["problems"]),
           "「既没回报也没落库」的派工不许出现在「有回报但没落库」里（语义相反），实际=%s" % r["problems"])
    expect(not any("有回报但没落库" in p for p in r["problems"]),
           "一个回报都没有时不该出现「有回报但没落库」这条消息，实际=%s" % r["problems"])
    # 绿侧对照：同一行改成 dispatched（去掉回报/链接列）⇒ 尚未回报，判绿 + 归 not_yet_reported
    judge_ctrl_ledger = _write(tmp / "judge-ctrl.jsonl", json.dumps({
        "dispatch_id": judge_id, "task_id": "task_001", "agent": "builder",
        "worktree": "wt-demo", "task_brief": "做一件小事", "done_means": "做完",
        "started_at": "2026-12-26T10:00:00+08:00", "status": "dispatched",
    }, ensure_ascii=False) + "\n")
    r_nyd = check(judge_ctrl_ledger, judge_warden,
                  parse_orchestrator(_orch_payload([judge_id])), set(), "unavailable")
    expect(r_nyd["ok"], "dispatched 未回报的派工应判绿（裁决 3），实际 problems=%s" % r_nyd["problems"])
    expect(r_nyd["not_yet_reported"] == [judge_id],
           "未回报的 dispatched 行应归 not_yet_reported，实际=%s" % r_nyd["not_yet_reported"])
    expect(not any("漏蒸" in p and judge_id in p for p in r_nyd["problems"]),
           "还没回报的派工不许被说成「漏蒸」（措辞按 status 分流），实际=%s" % r_nyd["problems"])
    expect(not any("尚未回报" in p and judge_id in p for p in r_nyd["problems"]),
           "「尚未回报」只进 not_yet_reported 可见字段，不许进 problems，实际=%s" % r_nyd["problems"])
    # 对照组：有回报但没落库 ⇒ **该**出现在「有回报但没落库」里（判据不许被改瞎）
    r_ctrl = check(ledger, short_warden, orch, agent_ids, agent_status)
    expect(any("有回报但没落库" in p for p in r_ctrl["problems"]),
           "对照组：有回报但没落库时必须出现该判词，实际=%s" % r_ctrl["problems"])

    # 源码哨兵：missing_landing 的集合必须写成 reported_ids − distilled_ids
    # （有人改回 dispatch_set − distilled_ids ⇒ 这条哨兵直接红 = 变异注入被抓住）
    src = Path(__file__).resolve().read_text(encoding="utf-8")
    land_lines = [ln.strip() for ln in src.splitlines()
                  if not ln.strip().startswith("#")
                  and re.match(r"^missing_landing\s*=", ln.strip())]
    expect(len(land_lines) == 1,
           "missing_landing 的赋值点应恰好一处，实际 %d 处：%s" % (len(land_lines), land_lines))
    for line in land_lines:
        expect("reported_ids" in line and "distilled_ids" in line,
               "missing_landing 必须是 reported_ids − distilled_ids，实际：%s" % line)
        expect("dispatch_set" not in line,
               "missing_landing 不许写成 dispatch_set − distilled_ids（既没回报也没落库的派工会"
               "同时出现在「缺回报」与「有回报但没落库」两条相反的消息里），实际：%s" % line)

    # ⑳ D1 三档 + D3 四条（离线判定，不碰真库）
    T = "2026-12-26T06:41:28.645Z"
    expect(scope_verdict("", "2026-12-24T08:36:23.727Z", T) == SCOPE_OUT_OF_SCOPE,
           "UB < T ⇒ out_of_scope_pre_mechanism")
    expect(scope_verdict("2026-12-26T06:57:53.629Z", "", T) == SCOPE_IN_DOMAIN,
           "LB >= T ⇒ in_domain（只有 LB 能证明在域内）")
    expect(scope_verdict("", "", T) == SCOPE_UNDETERMINED,
           "LB/UB 都查不到 ⇒ undetermined")
    expect(scope_verdict("2026-12-26T06:57:53.629Z", "", "") == SCOPE_UNDETERMINED,
           "T 查不到 ⇒ undetermined（不许拿未知当在域内）")
    expect(scope_verdict("", "2026-12-24T08:36:23.727Z", "") == SCOPE_UNDETERMINED,
           "T 查不到 ⇒ 不得凭 UB 判域外")
    v, failed = d3_verdict("linked", "live", False, True)
    expect(v == "evicted_confirmed" and not failed,
           "D3 四条同时成立 ⇒ evicted_confirmed，实际=%s/%s" % (v, failed))
    for bad in (("dispatched", "live", False, True), ("linked", "exited", False, True),
                ("linked", "live", True, True), ("linked", "live", False, False)):
        v2, f2 = d3_verdict(*bad)
        expect(v2 == "not_evicted" and f2,
               "D3 有一条不成立 ⇒ 不判红：%s 实际=%s/%s" % (bad, v2, f2))
    v3, _f3 = d3_verdict("linked", "live", None, True)
    expect(v3 == "not_evicted", "截断状态未知 ⇒ 视同未成立 ⇒ 不判红")

    # ㉑ 绿基线③（仓内自造夹具，不依赖仓外 .local/fixtures/）
    #     1 个派工 + 真实回报 + 裁决表 9 行（4 子代理 + 5 主 agent）+ 单 dispatch 编排器快照
    #     ⇒ EXIT=0、1/1/1、rows_by_dispatch=4、main_agent_rows=5
    g3 = _green_baseline3(tmp / "gb3")
    g3_run = subprocess.run([sys.executable, script, "--ledger", str(g3["ledger"]),
                              "--warden", str(g3["warden"]), "--orchestrator", str(g3["orch"]),
                              "--no-corpus"],
                             capture_output=True, text=True, encoding="utf-8",
                             errors="replace", env=env)
    expect(g3_run.returncode == 0,
           "绿基线③ 必须 exit 0，实际 %d：%s" % (g3_run.returncode, g3_run.stdout))
    try:
        g3_payload = json.loads(g3_run.stdout.strip().splitlines()[-1])
    except Exception as exc:
        g3_payload = {}
        expect(False, "绿基线③ 输出不是一行 JSON：%s（原文 %s）" % (exc, g3_run.stdout[:400]))
    expect(g3_payload.get("dispatched") == 1 and g3_payload.get("reported") == 1
           and g3_payload.get("distilled") == 1,
           "绿基线③ 三数应为 1/1/1，实际=%s"
           % {k: g3_payload.get(k) for k in ("dispatched", "reported", "distilled")})
    expect(g3_payload.get("rows_by_dispatch", {}).get(g3["did"]) == 4,
           "绿基线③ 该派工的裁决行数应为 4，实际=%s" % g3_payload.get("rows_by_dispatch"))
    expect(g3_payload.get("main_agent_rows") == 5,
           "绿基线③ 主 agent 行数应为 5，实际=%s" % g3_payload.get("main_agent_rows"))
    expect(g3_payload.get("ok") is True,
           "绿基线③ ok 应为 true，实际=%s" % g3_payload.get("problems"))

    # ㉒ --dispatch-facts：三种形态都吃；**补充**不改派工集合；冲突点名
    facts_map = _write(tmp / "facts-map.json", json.dumps({
        ids[0]: {"lb": "2026-12-26T10:00:00+08:00", "ub": "2026-12-26T10:30:00+08:00"},
    }, ensure_ascii=False))
    r_facts = subprocess.run(cli_args + ["--dispatch-facts", str(facts_map), "--no-corpus"],
                              capture_output=True, text=True, encoding="utf-8",
                              errors="replace", env=env)
    expect(r_facts.returncode == 0,
           "--dispatch-facts 不该改变绿夹具的结论，实际 %d：%s" % (r_facts.returncode, r_facts.stdout))
    fp = json.loads(r_facts.stdout.strip().splitlines()[-1])
    expect(fp.get("dispatch_facts_count") == 1,
           "映射形态应读出 1 条事实，实际=%s" % fp.get("dispatch_facts_count"))
    expect(fp.get("dispatched") == 2,
           "facts 是**补充**：派工集合不该被它改变，实际=%s" % fp.get("dispatched"))
    expect(fp.get("scope_by_dispatch", {}).get(ids[0]) == SCOPE_IN_DOMAIN,
           "facts 的 lb/ub 应参与 D1 域判定，实际=%s" % fp.get("scope_by_dispatch"))
    # 列表形态
    facts_list = _write(tmp / "facts-list.json", json.dumps([
        {"dispatch_id": ids[1], "corpus_session_created_at": "2026-12-26T10:00:00+08:00",
         "worker_read_ub": "2026-12-26T10:30:00+08:00", "host": "local"},
    ], ensure_ascii=False))
    r_list = subprocess.run(cli_args + ["--dispatch-facts", str(facts_list), "--no-corpus"],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", env=env)
    lp = json.loads(r_list.stdout.strip().splitlines()[-1])
    expect(r_list.returncode == 0 and lp.get("dispatch_facts_count") == 1,
           "列表形态应读出 1 条事实，实际=%s" % lp.get("dispatch_facts_count"))
    expect(lp.get("scope_by_dispatch", {}).get(ids[1]) == SCOPE_IN_DOMAIN,
           "列表形态的别名（corpus_session_created_at/worker_read_ub）应参与 D1，实际=%s"
           % lp.get("scope_by_dispatch"))
    # 包一层形态（result.dispatchFacts）
    facts_wrapped = _write(tmp / "facts-wrapped.json", json.dumps(
        {"ok": True, "result": {"dispatchFacts": [
            {"dispatchId": ids[0], "lb": "2026-12-26T10:00:00+08:00"}]}}, ensure_ascii=False))
    r_wrap = subprocess.run(cli_args + ["--dispatch-facts", str(facts_wrapped), "--no-corpus"],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", env=env)
    wp = json.loads(r_wrap.stdout.strip().splitlines()[-1])
    expect(r_wrap.returncode == 0 and wp.get("dispatch_facts_count") == 1,
           "包一层形态应读出 1 条事实，实际=%s" % wp.get("dispatch_facts_count"))
    # facts 里编排器没有的 id ⇒ 记 dispatch_facts_only，**不进派发集合**
    facts_only = _write(tmp / "facts-only.json", json.dumps(
        {"ctx_facts999": {"lb": "2026-12-26T10:00:00+08:00"}}, ensure_ascii=False))
    r_only = subprocess.run(cli_args + ["--dispatch-facts", str(facts_only), "--no-corpus"],
                             capture_output=True, text=True, encoding="utf-8",
                             errors="replace", env=env)
    op = json.loads(r_only.stdout.strip().splitlines()[-1])
    expect(op.get("dispatch_facts_only") == ["ctx_facts999"],
           "编排器没有的 facts id 应进 dispatch_facts_only，实际=%s" % op.get("dispatch_facts_only"))
    expect(op.get("dispatched") == 2,
           "facts 不该凭空扩大派工集合，实际=%s" % op.get("dispatched"))
    # 状态类字段冲突 ⇒ 记 dispatch_facts_conflicts（点名，不静默）
    facts_conflict = _write(tmp / "facts-conflict.json", json.dumps(
        {ids[0]: {"host": "runtime:other", "state": "ready"}}, ensure_ascii=False))
    r_conf = subprocess.run(cli_args + ["--dispatch-facts", str(facts_conflict), "--no-corpus"],
                             capture_output=True, text=True, encoding="utf-8",
                             errors="replace", env=env)
    cp = json.loads(r_conf.stdout.strip().splitlines()[-1])
    conflict_fields = sorted({c.get("field") for c in cp.get("dispatch_facts_conflicts", [])})
    expect(conflict_fields == ["host", "state"],
           "冲突字段应被点名（host/state），实际=%s" % cp.get("dispatch_facts_conflicts"))
    # 读不了的事实文件 ⇒ 明确报错（不静默）
    r_bad = subprocess.run(cli_args + ["--dispatch-facts", str(tmp / "no-such-facts.json"),
                                       "--no-corpus"],
                            capture_output=True, text=True, encoding="utf-8",
                            errors="replace", env=env)
    expect(r_bad.returncode != 0, "读不了 --dispatch-facts 文件必须非零退出")

    # ㉓ D3 分支不崩：linked 行的会话不在枚举里 ⇒ 走 D3（这里之前 UnboundLocalError 崩）
    evict_ledger = _write(tmp / "evict.jsonl", json.dumps({
        "dispatch_id": ids[0], "task_id": "task_111", "agent": "builder",
        "worktree": "wt-demo", "task_brief": "做一件小事",
        "done_means": "跑通 check_recall.py --self-test 并贴出输出",
        "started_at": "2026-12-26T10:00:00+08:00", "status": "linked",
        "orca_session_id": "sess-evicted", "workspace": "wt-demo",
        "linked_at": "2026-12-26T10:05:00+08:00"}, ensure_ascii=False) + "\n")
    warden_evict = _write(tmp / "warden-evict.md", WARDEN_TEMPLATE.format(did=ids[0]))
    r = check(evict_ledger, warden_evict, parse_orchestrator(_orch_payload([ids[0]])),
              set(), "ok")
    expect(ids[0] in r["session_evicted_detail"],
           "D3 分支应真的跑到（会话查不到 ⇒ 留判定记录），实际=%s" % r["session_evicted_detail"])
    expect(not any("会话被回收" in p for p in r["problems"]),
           "D3 四条未同时成立时不该判会话被回收，实际=%s" % r["problems"])

    # ㉓b D3 四条同时成立 ⇒ 判红（会话被回收）：
    #      status=linked ∧ liveness=live ∧ 未截断 ∧ host 在 hostScope 内
    live_orch = parse_orchestrator({"ok": True, "result": {"workers": [
        {"dispatchId": ids[0], "taskId": "task_111", "state": "running",
         "liveness": "live", "host": "local"}],
        "scope": {"source": "bound", "run": "run_demo"}}})
    r = check(evict_ledger, warden_evict, live_orch, set(), "ok",
              worker_read={ids[0]: {"ok": True, "truncated": False, "warnings": [],
                                    "pages": 1, "messages": 3, "ended": True}},
              worker_read_status="ok",
              host_scope={"known": True, "host_ids": {"local"}, "omitted": set()})
    expect(not r["ok"], "D3 四条同时成立时应判红")
    expect(any("会话被回收" in p and ids[0] in p for p in r["problems"]),
           "应点名会话被回收，实际=%s" % r["problems"])
    expect(ids[0] in r["session_evicted"], "被回收的派工应进 session_evicted")

    # ㉓c 源码哨兵：read_map 必须在 D3 段**之前**绑定（绑定晚了 ⇒ UnboundLocalError）
    src_lines = [ln.strip() for ln in src.splitlines() if ln.strip().startswith("read_map =")]
    expect(len(src_lines) == 1,
           "read_map 的赋值点应恰好一处，实际 %d 处：%s" % (len(src_lines), src_lines))
    expect(src.index("read_map = worker_read or {}") < src.index("info = read_map.get(did)"),
           "read_map 必须在 D3 段读它之前绑定（否则一走到 D3 就崩）")

    # ㉔ D8 语料存在性（第十四封 D8 / 判据 J15）：
    #     台账行带 workspace 却 join 不到语料会话 ⇒ 判红并点名；
    #     两个例外不判红：① 库被轮转/重建（自称的语料会话创建时刻早于库里最早可用时刻）
    #     ⇒ unavailable；② 派工刚发生（status=dispatched 且在宽限窗口内，默认 1440 分钟）
    #     ⇒ pending。窗口两侧各有边界用例（⑥ 窗口内 1439 分钟 ⇒ pending 全绿；
    #     ⑦ 窗口外 1441 分钟 ⇒ missing 判红）——窗口值被人改成任意数都躲不过这两条。
    #     再加两道「宁可不红」：域判定 unknown ⇒ 只记可见结论；不在被检查的台账里 ⇒ 只记可见结论。
    def _corpus_row(did: str, status: str = "linked",
                    created: str = "2026-12-26T10:00:00+08:00",
                    started: str = "2026-12-26T10:00:00+08:00") -> str:
        row = {
            "dispatch_id": did, "task_id": "task_" + did[-3:], "agent": "builder",
            "worktree": "wt-demo", "task_brief": "做一件小事",
            "done_means": "跑通 check_recall.py --self-test 并贴出输出",
            "started_at": started, "status": status,
            "orca_session_id": session_id_for(did), "workspace": "wt-miss",
            "linked_at": "2026-12-26T10:05:00+08:00",
        }
        if created:
            row["corpus_session_created_at"] = created
        return json.dumps(row, ensure_ascii=False) + "\n"

    # ① 红：join 不到语料 + 在域内 + 不在两个例外里 ⇒ 判红并点名
    led_red = _write(tmp / "corpus-red.jsonl", _corpus_row("ctx_corp001"))
    r = check(led_red, _write(tmp / "warden-c1.md", WARDEN_TEMPLATE.format(did="ctx_corp001")),
              OrchestratorView("unavailable", "未提供编排器输入"), set(), "unavailable",
              mechanism_since="2026-12-01T00:00:00+00:00",
              corpus_missing={"ctx_corp001": {"workspace": "wt-miss",
                                             "expected_at": "2026-12-26T10:00:00+08:00"}},
              corpus_earliest="2026-12-05T00:00:00+00:00")
    expect(any("join 不到会话" in p and "ctx_corp001" in p for p in r["problems"]),
           "join 不到语料且不在例外里时应判红并点名，实际=%s" % r["problems"])
    expect(any(d.get("dispatch_id") == "ctx_corp001" and d.get("verdict") == "missing"
               for d in r["corpus_missing_detail"]),
           "应留下 join 不到语料的判定记录，实际=%s" % r["corpus_missing_detail"])
    # ② 不红：库被轮转/重建（自称的创建时刻早于库里最早可用时刻）⇒ unavailable
    led_rot = _write(tmp / "corpus-rot.jsonl", _corpus_row("ctx_corp002", created="2026-12-02T00:00:00+00:00"))
    r = check(led_rot, _write(tmp / "warden-c2.md", WARDEN_TEMPLATE.format(did="ctx_corp002")),
              OrchestratorView("unavailable", "未提供编排器输入"), set(), "unavailable",
              mechanism_since="2026-12-01T00:00:00+00:00",
              corpus_missing={"ctx_corp002": {"workspace": "wt-miss",
                                             "expected_at": "2026-12-02T00:00:00+00:00"}},
              corpus_earliest="2026-12-20T00:00:00+00:00")
    expect(not any("join 不到会话" in p for p in r["problems"]),
           "库被轮转/重建时不该判红（unavailable），实际=%s" % r["problems"])
    expect(r["corpus_unavailable"] == ["ctx_corp002"],
           "轮转/重建应记进 corpus_unavailable，实际=%s" % r["corpus_unavailable"])
    # 裁决 3 的 linked 侧：linked 未回报 ⇒ 归 not_yet_reported（可见、不判红、不进三数）
    expect(r["not_yet_reported"] == ["ctx_corp002"],
           "linked 未回报的行应归 not_yet_reported，实际=%s" % r["not_yet_reported"])
    # ③ 不红：派工刚发生（status=dispatched 且在宽限窗口内）⇒ pending
    led_pend = _write(tmp / "corpus-pend.jsonl", _corpus_row("ctx_corp003", status="dispatched"))
    now_fixed = parse_instant("2026-12-26T10:00:00+08:00")
    r = check(led_pend, _write(tmp / "warden-c3.md", WARDEN_TEMPLATE.format(did="ctx_corp003")),
              OrchestratorView("unavailable", "未提供编排器输入"), set(), "unavailable",
              mechanism_since="2026-12-01T00:00:00+00:00",
              corpus_missing={"ctx_corp003": {"workspace": "wt-miss",
                                             "expected_at": "2026-12-26T10:00:00+08:00"}},
              corpus_earliest="2026-12-05T00:00:00+00:00",
              now_epoch=now_fixed)
    expect(not any("join 不到会话" in p for p in r["problems"]),
           "刚派不久时不该判红（pending），实际=%s" % r["problems"])
    expect(r["corpus_pending"] == ["ctx_corp003"],
           "刚派不久应记进 corpus_pending，实际=%s" % r["corpus_pending"])
    # ④ 不红：域判定 unknown（连 LB 都查不到 ⇒ 是不是本机制的派工都不知道）⇒ 只记可见结论
    led_unk = _write(tmp / "corpus-unk.jsonl", _corpus_row("ctx_corp004", created=""))
    r = check(led_unk, _write(tmp / "warden-c4.md", WARDEN_TEMPLATE.format(did="ctx_corp004")),
              OrchestratorView("unavailable", "未提供编排器输入"), set(), "unavailable",
              mechanism_since="2026-12-01T00:00:00+00:00",
              corpus_missing={"ctx_corp004": {"workspace": "wt-miss", "expected_at": ""}},
              corpus_earliest="2026-12-05T00:00:00+00:00")
    expect(not any("join 不到会话" in p for p in r["problems"]),
           "域判定 unknown 时不该判红（宁可不红，不许假红），实际=%s" % r["problems"])
    expect(any(d.get("dispatch_id") == "ctx_corp004" and d.get("scope") == SCOPE_UNDETERMINED
               for d in r["corpus_missing_detail"]),
           "域判定 unknown 的应留可见记录，实际=%s" % r["corpus_missing_detail"])
    # ⑤ 不红：不在被检查的这一个台账里的派工（别的会话）⇒ 只记可见结论（D4 取数域一致）
    r = check(led_red, _write(tmp / "warden-c5.md", WARDEN_TEMPLATE.format(did="ctx_corp001")),
              OrchestratorView("unavailable", "未提供编排器输入"), set(), "unavailable",
              mechanism_since="2026-12-01T00:00:00+00:00",
              corpus_missing={"ctx_corp001": {"workspace": "wt-miss",
                                             "expected_at": "2026-12-26T10:00:00+08:00"},
                              "ctx_other999": {"workspace": "wt-other",
                                               "expected_at": "2026-12-26T10:00:00+08:00"}},
              corpus_earliest="2026-12-05T00:00:00+00:00")
    expect(not any("ctx_other999" in p for p in r["problems"]),
           "别的会话的派工不该由本台账判红，实际=%s" % r["problems"])
    # ⑥ 窗口内侧边界（裁决 2：1440 分钟写明 + 两侧用例）：started 距 now 恰好 1439 分钟
    #    （< 1440）⇒ 仍在宽限窗口 ⇒ pending，全绿。窗口常量被人改小（如 10 分钟）⇒ 这条红。
    led_win_in = _write(tmp / "corpus-win-in.jsonl",
                        _corpus_row("ctx_corp005", status="dispatched",
                                    started="2026-12-25T10:01:00+08:00"))
    r = check(led_win_in, _write(tmp / "warden-c6.md", WARDEN_TEMPLATE.format(did="ctx_corp005")),
              OrchestratorView("unavailable", "未提供编排器输入"), set(), "unavailable",
              mechanism_since="2026-12-01T00:00:00+00:00",
              corpus_missing={"ctx_corp005": {"workspace": "wt-miss",
                                              "expected_at": "2026-12-26T10:00:00+08:00"}},
              corpus_earliest="2026-12-05T00:00:00+00:00",
              now_epoch=now_fixed)
    expect(r["ok"], "窗口内（1439 分钟 < 1440）的 dispatched 应全绿，实际 problems=%s" % r["problems"])
    expect(r["corpus_pending"] == ["ctx_corp005"],
           "窗口内应记 corpus_pending，实际=%s" % r["corpus_pending"])
    expect(r["not_yet_reported"] == ["ctx_corp005"],
           "窗口内未回报应归 not_yet_reported，实际=%s" % r["not_yet_reported"])
    # ⑦ 窗口外侧边界：started 距 now 恰好 1441 分钟（> 1440）⇒ 超出宽限 ⇒ missing 判红。
    #    窗口常量被人改大（如 99999 分钟）⇒ 这条绿 = 窗口形同虚设，被抓住。
    led_win_out = _write(tmp / "corpus-win-out.jsonl",
                         _corpus_row("ctx_corp006", status="dispatched",
                                     started="2026-12-25T09:59:00+08:00"))
    r = check(led_win_out, _write(tmp / "warden-c7.md", WARDEN_TEMPLATE.format(did="ctx_corp006")),
              OrchestratorView("unavailable", "未提供编排器输入"), set(), "unavailable",
              mechanism_since="2026-12-01T00:00:00+00:00",
              corpus_missing={"ctx_corp006": {"workspace": "wt-miss",
                                              "expected_at": "2026-12-26T10:00:00+08:00"}},
              corpus_earliest="2026-12-05T00:00:00+00:00",
              now_epoch=now_fixed)
    expect(not r["ok"], "窗口外（1441 分钟 > 1440）应判红，实际 problems=%s" % r["problems"])
    expect(any("join 不到会话" in p and "ctx_corp006" in p for p in r["problems"]),
           "窗口外 join 不到语料应判红并点名，实际=%s" % r["problems"])
    expect(any(d.get("dispatch_id") == "ctx_corp006" and d.get("verdict") == "missing"
               for d in r["corpus_missing_detail"]),
           "窗口外应留 missing 判定记录，实际=%s" % r["corpus_missing_detail"])
    expect("ctx_corp006" not in r["corpus_pending"],
           "窗口外不该进 corpus_pending，实际=%s" % r["corpus_pending"])

    # ㉕ 缺陷 1：字段级合并（§1.5 的三阶段写法必须成立）
    #     首行带全派工列 + linked 行只带 4 列 + done 行只带 3 列 ⇒ 合并后是完整的 done 态。
    stage_id = "ctx_stage001"
    _write(tmp / "reports" / ("task-%s.md" % stage_id),
           REPORT_TEMPLATE.format(did=stage_id,
                                  done_means="跑通 check_recall.py --self-test 并贴出输出"))
    stage_rows = [
        {"dispatch_id": stage_id, "task_id": "task_001", "agent": "builder",
         "worktree": "wt-demo", "task_brief": "做一件小事",
         "done_means": "跑通 check_recall.py --self-test 并贴出输出",
         "started_at": "2026-12-26T10:00:00+08:00", "status": "dispatched"},
        {"dispatch_id": stage_id, "status": "linked",
         "orca_session_id": session_id_for(stage_id), "workspace": "wt-demo",
         "linked_at": "2026-12-26T10:05:00+08:00"},
        {"dispatch_id": stage_id, "status": "done",
         "report_path": "reports/task-%s.md" % stage_id,
         "ended_at": "2026-12-26T10:20:00+08:00"},
    ]
    stage_ledger = _write(tmp / "stage.jsonl",
                          "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in stage_rows))
    stage_warden = _write(tmp / "warden-stage.md", WARDEN_TEMPLATE.format(did=stage_id))
    r = check(stage_ledger, stage_warden, parse_orchestrator(_orch_payload([stage_id])),
              set(), "unavailable")
    expect(r["dispatched"] == 1 and r["reported"] == 1 and r["distilled"] == 1,
           "§1.5 字面写法的三阶段台账三数应为 1/1/1，实际 %s/%s/%s，problems=%s"
           % (r["dispatched"], r["reported"], r["distilled"], r["problems"]))
    expect(not any("缺必填字段" in p for p in r["problems"]),
           "§1.5 的增量行不该被判「缺必填字段」，实际=%s" % r["problems"])
    expect(not any("缺回报" in p for p in r["problems"]),
           "§1.5 的增量行不该被冤枉成「缺回报」，实际=%s" % r["problems"])
    # 压成末行（只剩 done 行）⇒ 派工不许从三数里消失，且要被点名
    compressed_ledger = _write(tmp / "compressed.jsonl",
                               json.dumps(stage_rows[-1], ensure_ascii=False) + "\n")
    r = check(compressed_ledger, stage_warden, parse_orchestrator(_orch_payload([stage_id])),
              set(), "unavailable")
    expect(r["dispatched"] == 1,
           "台账压成末行时派工仍应计入派发数（不许静默消失），实际=%s" % r["dispatched"])
    expect(any("缺必填字段" in p and stage_id in p for p in r["problems"]),
           "压成末行必须点名这个派工，实际=%s" % r["problems"])
    expect(any("计入派发数" in p for p in r["problems"]),
           "判词必须说清它被算成什么（计入派发数），实际=%s" % r["problems"])

    # ㉖ 缺陷 2：回报落点归属强制（一份无 id 路径的回报不许顶两个派工）
    shared = _write(tmp / "reports" / "shared.md",
                    REPORT_TEMPLATE.format(did=ids[0],
                                           done_means="跑通 check_recall.py --self-test 并贴出输出"))
    shared_rows = [json.dumps({
        "dispatch_id": did, "task_id": "task_" + did[-3:], "agent": "builder",
        "worktree": "wt-demo", "task_brief": "做一件小事",
        "done_means": "跑通 check_recall.py --self-test 并贴出输出",
        "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
        "status": "done", "report_path": "reports/shared.md", "outcome": "succeeded",
        "orca_session_id": session_id_for(did), "workspace": "wt-demo",
        "linked_at": "2026-12-26T10:05:00+08:00"}, ensure_ascii=False) for did in ids]
    shared_ledger = _write(tmp / "shared.jsonl", "\n".join(shared_rows) + "\n")
    r = check(shared_ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "一份回报顶两个派工必须判不通过（假绿洞）")
    expect(any("回报落点与台账 dispatch_id 不符" in p for p in r["problems"]),
           "应点名「回报落点与台账 dispatch_id 不符」，实际=%s" % r["problems"])

    # ㉗ 缺陷 5：来源格不合法 ⇒ 只报一条「来源列格式非法」，且不造幽灵锚
    bad_cell = "子代理:ctx_x（独立簇）"
    bad_warden = _write(tmp / "warden-badcell.md", WARDEN_TEMPLATE.format(did=ids[0])
                        + "| 说明簇 | 来源列带了说明文字 | 提炼 | 用过 | 进 Step 2 | %s |\n" % bad_cell)
    r = check(ledger, bad_warden, orch, agent_ids, agent_status)
    bad_problems = [p for p in r["problems"] if "来源列格式非法" in p]
    expect(len(bad_problems) == 1,
           "一个非法来源格只许报一条格式问题，实际 %d 条：%s" % (len(bad_problems), r["problems"]))
    expect(any(bad_cell in p for p in bad_problems),
           "格式问题必须原文点名那一格，实际=%s" % bad_problems)
    expect(not any("来源锚指向不存在的派工" in p and "ctx_x" in p for p in r["problems"]),
           "错字不许被当成幽灵锚报出去，实际=%s" % r["problems"])

    # ㉘ 缺陷 9：J10 标注的 id 逐字比对（ctx_ab 不许被 ctx_abc 的标注豁免）
    ab_id, abc_id = "ctx_ab", "ctx_abc"
    ab_ledger = _write(tmp / "ab.jsonl", "".join(
        json.dumps({
            "dispatch_id": did, "task_id": "task_" + did[-3:], "agent": "builder",
            "worktree": "wt-demo", "task_brief": "做一件小事",
            "done_means": "跑通 check_recall.py --self-test 并贴出输出",
            "started_at": "2026-12-26T10:00:00+08:00", "ended_at": "2026-12-26T10:20:00+08:00",
            "status": "done", "report_path": "reports/task-%s.md" % did, "outcome": "succeeded",
            "orca_session_id": session_id_for(did), "workspace": "wt-demo",
            "linked_at": "2026-12-26T10:05:00+08:00"}, ensure_ascii=False) + "\n"
        for did in (ab_id, abc_id)))
    for did in (ab_id, abc_id):
        _write(tmp / "reports" / ("task-%s.md" % did),
               REPORT_TEMPLATE.format(did=did, done_means="跑通 check_recall.py --self-test 并贴出输出"))
    ab_warden = _write(tmp / "warden-ab.md", WARDEN_TEMPLATE.format(did=ab_id)
                       + "| 第二簇 | 别的子 agent 的簇 | 提炼 | 用过 | 进 Step 3 | 子代理:%s |\n" % abc_id
                       + "| 截断说明 | 该派工仅取到尾部 12 条 | 提炼 | 用过 | 进 Step 4 | 子代理:%s |\n" % abc_id)
    r = check(ab_ledger, ab_warden, parse_orchestrator(_orch_payload([ab_id, abc_id])),
              set(), "unavailable",
              worker_read={ab_id: {"ok": True, "truncated": True,
                                   "warnings": ["Older journal items were omitted from this page."],
                                   "pages": 1, "messages": 2, "ended": True},
                           abc_id: {"ok": True, "truncated": False, "warnings": [],
                                    "pages": 1, "messages": 2, "ended": True}},
              worker_read_status="ok")
    expect(any("转录召回被截断" in p and ab_id in p for p in r["problems"]),
           "ctx_ab 的截断不许被写给 ctx_abc 的标注豁免（子串判 = 假绿），实际=%s" % r["problems"])

    # ㉙ 缺陷 10：第 5 段首个列表项前的散文 = 段说明（不是条目 ⇒ 不进三要素门禁）
    prose_report = tmp / "reports" / ("task-%s.md" % ids[0])
    saved = prose_report.read_text(encoding="utf-8")
    prose_report.write_text(saved.replace(
        "## 5. 踩坑账\n\n- 当时以为：",
        "## 5. 踩坑账\n\n本段逐条记录当时以为与实际的偏差。\n\n- 当时以为："), encoding="utf-8")
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(r["ok"], "第 5 段里的段说明（散文）不该判红，实际 problems=%s" % r["problems"])
    prose_report.write_text(saved, encoding="utf-8")

    # ㉚ 缺陷 12：漂移红线（scope=all 也红）+ 第三态（查不到 run ⇒ 可见、不红）
    drift_view = parse_orchestrator(_orch_payload([ids[0]], scope_source="all"))
    r = check(ledger, warden, drift_view, agent_ids, agent_status)
    expect(not r["ok"], "scope=all 下台账有、编排器没有 ⇒ 必须判红（漂移）")
    expect(any("漂移" in p and ids[1] in p for p in r["problems"]),
           "应点名台账与事实源漂移 %s，实际=%s" % (ids[1], r["problems"]))
    # 第三态：id 在编排器已知的集合里、但它的 run 查不到 ⇒ 记 unverified_scope（可见、不红）
    narrow_view = OrchestratorView("ok", "", set([ids[0]]), set(ids), "run_demo", "all", {}, {})
    r = check(ledger, warden, narrow_view, agent_ids, agent_status)
    expect(r["ok"], "第三态（查不到 run）不该判红（宁可不红，不许假红），实际 problems=%s" % r["problems"])
    expect(ids[1] in r["unverified_scope"],
           "查不到该 id 的 run ⇒ 应记 unverified_scope，实际=%s" % r["unverified_scope"])
    expect(not any("漂移" in p and ids[1] in p for p in r["problems"]),
           "查不到 run 时不许点名漂移（宁可不红，不许假红），实际=%s" % r["problems"])

    # ㉛ 缺陷 14：完全没有「死路」小节 ⇒ 判红点名（与「留空」形态必须可区分）
    missing_dead_end = tmp / "reports" / ("task-%s.md" % ids[0])
    saved = missing_dead_end.read_text(encoding="utf-8")
    missing_dead_end.write_text(saved.replace(
        "### 死路\n\n- 试过先建索引再对账 → 卡在索引需要先有落库集合 → 走不通\n\n", ""),
        encoding="utf-8")
    r = check(ledger, warden, orch, agent_ids, agent_status)
    expect(not r["ok"], "完全没有「死路」小节时应判不通过")
    dead_end_problems = [p for p in r["problems"] if "死路" in p]
    expect(any("缺第 4 段" in p for p in dead_end_problems),
           "缺小节这一形态必须单独点名，实际=%s" % dead_end_problems)
    expect(not any("为空" in p for p in dead_end_problems),
           "缺小节不许说成「小节为空」（两种失败形态必须可区分），实际=%s" % dead_end_problems)
    missing_dead_end.write_text(saved, encoding="utf-8")

    # ㉜ 缺陷 11：工作区归一只许有一份实现（不许 check_recall 自己再写一份）
    expect(not re.search(r"^def normalize_workspace\(", src, re.M),
           "check_recall.py 不许自己再写一份 normalize_workspace（两份行为不同 ⇒ join 时好时坏）")
    expect("host_corpus.normalize_workspace(" in src,
           "check_recall.py 必须复用 host_corpus.normalize_workspace（唯一实现）")

    # ㉝ 缺陷 12（补全）：编排器列表撞页数上限（_page_cap_hit）⇒「不在 known」不可靠 ⇒ 记 unverified_scope、不红。
    #    探测端 probe_worker_list 已置 result["_page_cap_hit"]=True；parse_orchestrator 必须把它接进视图，
    #    否则漂移红线里的 page_cap 分支是死代码（改坏它两套断言仍全绿）。
    capped = _orch_payload([ids[0]])
    capped["result"]["_page_cap_hit"] = True
    capped_view = parse_orchestrator(capped)
    expect(capped_view.page_cap_hit,
           "_page_cap_hit 必须被 parse_orchestrator 接进视图（否则页数上限分支是死代码）")
    r = check(ledger, warden, capped_view, agent_ids, agent_status)
    expect(r["ok"], "撞页数上限时「不在 known」不可靠 ⇒ 不许判红（宁可不红），实际 problems=%s" % r["problems"])
    expect(ids[1] in r["unverified_scope"],
           "撞页数上限 ⇒ ids[1] 应记 unverified_scope（可见、不点名漂移），实际=%s" % r["unverified_scope"])
    expect(not any("漂移" in p and ids[1] in p for p in r["problems"]),
           "撞页数上限时不许点名漂移（宁可不红，不许假红），实际=%s" % r["problems"])

    if problems:
        print("check_recall 自检失败：", file=sys.stderr)
        for p in problems:
            print("  ✗ " + p, file=sys.stderr)
        sys.exit(1)
    print("check_recall 自检：三数对账（成熟行域）+ 尚未回报不判红 + 编排器双向差集 + 来源锚 + "
          "踩坑账逐条三要素 + 回报契约 + 漏蒸点名 + 台账格式（字段级合并/压成末行）+ "
          "回报落点归属强制 + 来源列整格口径 + J4 措辞分流 + J10 标注 id 逐字比对 + "
          "J7 漂移红线与第三态 + "
          "「死路」小节两种失败形态 + CLI 先红后绿 + 「有回报但没落库」语义闸 + "
          "D1 三档/D3 四条/D4 取数域/D8 语料存在性（1440 分钟窗口两侧边界）+ 派工事实三形态 + "
          "防串号（串号 + 落点不带 id） + "
          "绿基线③（仓内自造夹具）全过")
    sys.exit(0)


def main() -> None:
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="子 agent 召回对账（session-distiller 配套）")
    parser.add_argument("--ledger", help="派工台账 .jsonl 路径")
    parser.add_argument("--warden", help="蒸馏裁决表 .md 路径（来源列标 dispatch_id）")
    parser.add_argument("--orchestrator", help="编排器 worker-list JSON（省略则现场探测）")
    parser.add_argument("--agent-list", help="orca agent list JSON（省略则现场探测）")
    parser.add_argument("--worker-show", help="worker-show 结果 JSON（省略则现场探测）")
    parser.add_argument("--run", default="", help="编排器 run 作用域（scope=all 时用来收窄可比集）")
    parser.add_argument("--ignore-dispatch", action="append", default=[],
                        help="显式声明不属于本会话的派工（可重复；会记进输出，不静默）")
    parser.add_argument("--workspace-root", help="相对路径解析根（默认：台账目录上上级 → cwd → 台账目录）")
    parser.add_argument("--worker-read", help="worker-read 召回核验结果 JSON（夹具/离线；省略则不核验）")
    parser.add_argument("--worker-read-dispatch", default="",
                        help="配合 --worker-read 的单条形态：该条核验结果属于哪个 dispatch_id")
    parser.add_argument("--dispatch-facts", default="",
                        help="派工事实 JSON（**补充**，不改派工集合）："
                             "映射形 {dispatchId:{lb,ub}} 或列表形 [{dispatch_id,run_id,host,"
                             "corpus_session_created_at,worker_read_ub,workspace,state,liveness}]")
    parser.add_argument("--mechanism-since", default="",
                        help="机制生效时刻 T（ISO8601）；省略则按台账文件名里的协调者 session id 查语料库")
    parser.add_argument("--no-corpus", action="store_true",
                        help="跳过语料探测（离线夹具用：自检不许碰真库）")
    parser.add_argument("--probe-worker-read", action="store_true",
                        help="现场探测：按台账里的本会话派工逐个跑 worker-read（核验召回链）")
    parser.add_argument("--max-pages", type=int, default=DEFAULT_MAX_PAGES,
                        help="现场探测 worker-read 的页数上限（撞上限 ⇒ 如实标截断）")
    parser.add_argument("--self-test", action="store_true", help="离线夹具回归，不需要 --ledger/--warden")
    args = parser.parse_args()

    if args.self_test:
        selftest()
    if not args.ledger or not args.warden:
        # 用法错 = 退出码 2（正文 §4.5 的口径；旧实现给 1 ⇒ 正文与实现互相打脸）
        reply({"ok": False, "dispatched": 0, "reported": 0, "distilled": 0,
               "rows_by_dispatch": {}, "problems": ["缺 --ledger 或 --warden（或用 --self-test）"]}, 2)

    ledger_path = Path(args.ledger)
    warden_path = Path(args.warden)

    # 编排器这一路：显式文件优先，否则现场探测；探测不到 ⇒ unavailable（不许静默）
    orch_payload: dict | None = None
    orch_reason = ""
    if args.orchestrator:
        try:
            orch_payload = json.loads(Path(args.orchestrator).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            orch_reason = "读不了编排器输入文件：%s" % exc
    else:
        orch_payload, orch_reason = probe_worker_list(args.run)
    view = parse_orchestrator(orch_payload, orch_reason)
    if view.status != "ok" and not orch_reason:
        orch_reason = "编排器派发集合不可得"
        view = OrchestratorView("unavailable", orch_reason)

    # scope=all（worker 终端没有绑定 run）⇒ 用 --run 或台账里的派工反查本会话的 run
    if view.status == "ok" and view.scope_source == "all" and not view.run_id:
        run_id = args.run
        if not run_id:
            entries, _ = parse_ledger(ledger_path)
            for did in sorted(entries):
                if args.worker_show:
                    info = _load_worker_show(args.worker_show)
                    if info.get(did, {}).get("runId"):
                        run_id = str(info[did]["runId"])
                        break
                else:
                    info, reason = probe_worker_show(did)
                    if info:
                        run_id = str(info.get("runId") or "")
                        if run_id:
                            break
        if run_id:
            run_payload, reason = probe_worker_list(run_id)
            if run_payload is None:
                view = OrchestratorView("unavailable", "按 run 收窄编排器视图失败：%s" % reason)
            else:
                view = merge_run_scoped(view, run_payload)

    # 会话枚举这一路：显式文件优先，否则现场探测
    agent_ids: set[str] = set()
    agent_status = "unavailable"
    agent_payload: dict | None = None
    if args.agent_list:
        try:
            agent_payload = json.loads(Path(args.agent_list).read_text(encoding="utf-8"))
            agent_ids, agent_status = parse_agent_list(agent_payload)
        except (OSError, json.JSONDecodeError):
            agent_status = "unavailable"
    else:
        agent_payload, _agent_reason = probe_agent_list()
        agent_ids, agent_status = parse_agent_list(agent_payload)
    # hostScope（D3 第四条）：在 agent list 的 result.hostScope 里（查不到 ⇒ 判据不成立）
    host_scope = parse_host_scope(agent_payload)

    # 派工事实（--dispatch-facts）：**补充**，不改变派工集合；读不了 ⇒ 明确报错（不静默）
    facts: dict[str, dict] = {}
    facts_status = "skipped"
    if args.dispatch_facts:
        facts, facts_status = load_dispatch_facts(args.dispatch_facts)
        if facts_status != "ok":
            reply({"ok": False, "dispatched": 0, "reported": 0, "distilled": 0,
                   "rows_by_dispatch": {}, "main_agent_rows": 0,
                   "dispatch_facts_status": facts_status,
                   "problems": ["读不了派工事实文件：%s（%s）"
                                % (args.dispatch_facts, facts_status)]}, 1)

    # 语料真源（第十四封 §五）：按宿主探测；探测不到 ⇒ unavailable（不静默回退）
    corpus_status = "skipped"
    corpus_facts: dict[str, dict] = {}
    corpus_missing: dict[str, dict] = {}
    corpus_earliest = ""
    corpus_lookup = None
    db_path = ""
    if args.no_corpus:
        corpus_status = "skipped"
    else:
        try:
            import host_corpus
            db_path = str(host_corpus.resolve().get("path") or "")
        except Exception as exc:
            corpus_status = "unavailable: %s" % exc
    if db_path:
        def corpus_lookup(session_id: str) -> str:      # noqa: F811 - 局部闭包（阈值查库）
            try:
                return host_corpus.session_created_at(session_id, db_path)
            except Exception:
                return ""
        # 库里最早可用的会话时刻（D8 的轮转/重建例外要拿它比对）
        try:
            corpus_earliest = str(host_corpus.earliest_session_time(db_path) or "")
        except Exception:
            corpus_earliest = ""
        # 语料探测的取数面 = 每个派工的工作区（优先级：facts > 编排器 > 台账）
        ledger_entries, _ = parse_ledger(ledger_path)
        probe_entries: dict[str, dict] = {}
        for did, entry in ledger_entries.items():
            probe_entries[did] = {
                "workspace": str(entry.get("workspace") or ""),
                # 台账行自称的语料会话创建时刻 = 轮转/重建例外的比对基准
                "corpus_session_created_at": str(entry.get("corpus_session_created_at") or ""),
            }
        for did, st in view.states.items():
            if st.get("workspace"):
                probe_entries[did] = {"workspace": str(st["workspace"])}
        for did, fact in facts.items():
            if fact.get("workspace"):
                probe_entries[did] = {
                    "workspace": str(fact["workspace"]),
                    "corpus_session_created_at": str(fact.get("corpus_session_created_at")
                                                    or fact.get("lb") or ""),
                }
        corpus_facts, corpus_missing, corpus_status = probe_corpus_facts(probe_entries, db_path)

    show_map: dict[str, dict] = {}
    if args.worker_show:
        show_map = _load_worker_show(args.worker_show)

    # 转录召回核验这一路（worker-read）：显式文件优先，否则现场探测；不核验 ⇒ skipped（不静默）
    read_map: dict[str, dict] = {}
    worker_read_status = "skipped"
    if args.worker_read:
        read_map, worker_read_status = _load_worker_read(args.worker_read, args.worker_read_dispatch)
        if worker_read_status != "ok":
            result_early = {"ok": False, "dispatched": 0, "reported": 0, "distilled": 0,
                            "rows_by_dispatch": {}, "main_agent_rows": 0,
                            "worker_read": worker_read_status,
                            "problems": ["读不了 worker-read 核验结果文件：%s" % args.worker_read]}
            reply(result_early, 1)
    elif args.probe_worker_read:
        entries, _ = parse_ledger(ledger_path)
        targets = [d for d in sorted(entries)
                   if entries[d].get("status") in ("dispatched", "linked", "done")]
        if len(targets) > MAX_WORKER_READ_PROBES:
            targets = targets[:MAX_WORKER_READ_PROBES]
        for did in targets:
            read_map[did] = probe_worker_read(did, max(1, args.max_pages))
        worker_read_status = "ok" if read_map else "unavailable"

    result = check(ledger_path, warden_path, view, agent_ids, agent_status, show_map,
                   set(args.ignore_dispatch),
                   Path(args.workspace_root) if args.workspace_root else None,
                   read_map, worker_read_status,
                   facts, facts_status,
                   args.mechanism_since,
                   host_scope,
                   corpus_facts, corpus_status,
                   corpus_lookup,
                   corpus_missing, corpus_earliest)
    if view.status != "ok":
        result["orchestrator_reason"] = orch_reason
    reply(result, 0 if result["ok"] else 1)


def _norm_read_info(value: dict) -> dict:
    """归一化一条 worker-read 核验记录。

    截断信号有两个来源：**显式 truncated 标志** 与 **warnings 里的截断措辞**
    （实测本机 CLI 只给 warnings，不给 nextCursor）⇒ 任一命中都算截断。
    """
    warnings = [str(w) for w in (value.get("warnings") or [])]
    truncated = bool(value.get("truncated"))
    if not truncated:
        truncated = any(marker in w for w in warnings for marker in TRUNCATION_MARKERS)
    kinds_raw = value.get("kinds")
    kinds = {k: int(v) for k, v in kinds_raw.items() if isinstance(v, (int, float))} \
        if isinstance(kinds_raw, dict) else {}
    return {
        "ok": bool(value.get("ok")),
        "reason": str(value.get("reason") or ""),
        "pages": int(value.get("pages") or 0),
        "truncated": truncated,
        "warnings": warnings,
        "kinds": kinds,
        "messages": int(value.get("messages") or 0),
        "ended": bool(value.get("ended")),
    }


def _load_worker_read(path: str, dispatch_id: str = "") -> tuple[dict[str, dict], str]:
    """读 worker-read 核验结果文件。

    两种形态都吃：
      ① 映射形（多派工）：``{"<dispatch_id>": {ok, pages, truncated, warnings, kinds, messages, ended}}``
      ② 单条形（单派工）：``{ok, pages, truncated, warnings, …}`` ⇒ 必须配 ``--worker-read-dispatch <id>``
    读不了 ⇒ unavailable（不静默、不假装核验过）。
    """
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}, "unavailable"
    if not isinstance(payload, dict):
        return {}, "unavailable"
    if isinstance(payload.get("ok"), bool):
        if not dispatch_id:
            return {}, "unavailable"
        return {dispatch_id: _norm_read_info(payload)}, "ok"
    out: dict[str, dict] = {}
    for key, value in payload.items():
        if isinstance(value, dict):
            out[str(key)] = _norm_read_info(value)
    return out, ("ok" if out else "unavailable")


def _load_worker_show(path: str) -> dict[str, dict]:
    """读 worker-show 结果（dict：dispatchId → {runId, taskId, …}）。"""
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if isinstance(payload, dict) and isinstance(payload.get("result"), dict):
        payload = payload["result"]
    if not isinstance(payload, dict):
        return {}
    out: dict[str, dict] = {}
    for key, value in payload.items():
        if isinstance(value, dict):
            out[str(key)] = value
    return out


if __name__ == "__main__":
    main()
