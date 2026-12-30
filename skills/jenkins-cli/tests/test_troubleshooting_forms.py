# reuse-check: re pathlib pytest
"""§4.1 / §4.4 的判据断言（issue #176 / #177）。

断言三档形态（#137 缺口 4 的要求）：本文件落在**纯函数断言**档——判定逻辑写成纯函数
judge_session_form() / judge_output_capture() / judge_report_freshness()，
喂正确形态过、喂已知错形态红（同一个函数两头都用，恒真风险被对消）。
文档扫描哨兵只负责挡口径漂移，不替代判定。

扫描范围（哨兵口径，写明以免口径漂移照样漏）：
    skills/jenkins-cli/references/troubleshooting.md 的 §4.1 / §4.1.1 / §4.4 三节
只扫本技能自带的这一个 references 文件——不含其它技能的文档，跨技能漂移不由本断言误伤。

为什么要有断言：这两条坑的判据都是**形态**（会话 cookie 是走 jar 落盘还是手动直传；
构建输出是落盘再分析还是 `tail -N` 直读），形状可以机器判；正文只写「注意 X」既不可判定，
也拦不住改回错形态。
"""

from __future__ import annotations

import re
from pathlib import Path

DOC = Path(__file__).resolve().parents[1] / "references" / "troubleshooting.md"


# ---------------------------------------------------------------------------
# 纯函数判定
# ---------------------------------------------------------------------------
def judge_session_form(recipe: str, env: dict) -> dict:
    """判定一份 curl 会话配方在给定环境下，靠什么形态绑定会话 cookie、是否可靠。

    env 字段：
        curl_version  客户端 curl 版本串（如 "8.12.1"）
        client        客户端构建（"mingw64" / 其它）
        host          访问形态（"ip" / "domain" / "other"）

    规则（issue #176 实测）：curl ≥ 8.12 的 mingw64 构建对 IP / 域名直连
    **不把会话 cookie 写进 -c jar 文件**（cookie 到了、jar 是空的）⇒ jar 形态在这类
    环境下不可靠，必须手动 Set-Cookie 捕获 + `Cookie:` 头直传。
    """
    text = recipe or ""
    uses_jar = bool(re.search(r"-c\s+\S*jar", text))
    manual = bool(re.search(r"set-cookie", text, re.I)) and bool(
        re.search(r'-H\s+"?Cookie:', text)
    )
    digits = re.findall(r"\d+", str(env.get("curl_version", "0")))[:2]
    version = tuple(int(d) for d in digits) or (0,)
    jar_unreliable = (
        env.get("client") == "mingw64"
        and version >= (8, 12)
        and env.get("host") in ("ip", "domain")
    )

    reasons = []
    if jar_unreliable and uses_jar and not manual:
        reasons.append(
            "curl ≥8.12 mingw64 对 IP/域名直连不把会话 cookie 写进 `-c jar`："
            "jar 是空的 ⇒ POST 不带会话 cookie ⇒ 403 No valid crumb"
        )
    if not uses_jar and not manual:
        reasons.append("配方既没走 `-c jar` 也没手动直传 Set-Cookie：会话 cookie 无处可依")

    form = "manual" if manual else ("jar" if uses_jar else "none")
    return {"ok": not reasons, "reasons": reasons, "form": form}


def judge_output_capture(command: str) -> dict:
    """判定一条构建/测试命令的输出捕获形态（issue #177 实测）。

    规则：构建/测试输出一律**落盘再分析**；`| tail -N` 直读会吞掉失败明细，
    且可能让人引用隔夜旧报告误判「全绿」。
    """
    text = command or ""
    reasons = []
    if re.search(r"\|\s*tail\b", text):
        reasons.append("命令把输出接进 `tail -N`：失败明细会被截掉，还可能读到隔夜旧报告")
    # 重定向到**文件**（`> 路径`）；`2>&1` 这种流重定向不算落盘
    if not re.search(r">\s*[\w./\\-]+", text):
        reasons.append("命令没把输出重定向到文件：构建/测试输出一律落盘再分析")
    return {"ok": not reasons, "reasons": reasons}


def judge_report_freshness(command: str) -> dict:
    """判定一条读构建报告（surefire XML 等）的命令有没有核对文件时间戳。

    规则：读报告前先核对文件时间戳——stale 报告 ≠ 本轮结果（issue #177 实测误判「全绿」）。
    """
    text = command or ""
    reads_report = bool(re.search(r"(surefire|target/|report)", text, re.I))
    checks_time = bool(
        re.search(
            r"(stat\b|ls\s+-[a-zA-Z]*l\b|Get-Item|--newer|-newermt|LastWriteTime)",
            text,
            re.I,
        )
    )
    if reads_report and not checks_time:
        return {
            "ok": False,
            "reasons": ["读构建报告前没核对文件时间戳：stale 报告 ≠ 本轮结果"],
        }
    return {"ok": True, "reasons": []}


# ---------------------------------------------------------------------------
# 文档扫描（哨兵）
# ---------------------------------------------------------------------------
def read_doc() -> str:
    return DOC.read_text(encoding="utf-8")


def section(markdown: str, heading_prefix: str) -> str:
    """取某节正文：从匹配 heading_prefix 的标题行到下一个同级标题为止。"""
    lines = markdown.splitlines()
    start = None
    level = 0
    for i, line in enumerate(lines):
        if line.startswith("#") and heading_prefix in line:
            start = i + 1
            level = len(line) - len(line.lstrip("#"))
            break
    if start is None:
        return ""
    out = []
    for line in lines[start:]:
        if line.startswith("#"):
            cur = len(line) - len(line.lstrip("#"))
            if cur <= level:
                break
        out.append(line)
    return "\n".join(out)


def bash_blocks(text: str) -> list[str]:
    """取节内的命令块：```bash 与无语言标记的裸代码块都算（仓内两种写法并存）。"""
    return re.findall(r"```(?:bash)?\r?\n(.*?)```", text, re.S)


MINGW_IP_ENV = {"curl_version": "8.12.1", "client": "mingw64", "host": "ip"}


# ---------------------------------------------------------------------------
# #176：§4.1 会话 cookie 形态
# ---------------------------------------------------------------------------
def test_4_1_1_variant_section_exists():
    """§4.1 必须补出「jar 形态不可靠」的变体节与触发条件。"""
    doc = read_doc()
    assert "### 4.1.1" in doc, "troubleshooting.md 缺 §4.1.1 变体节"
    body = section(doc, "### 4.1.1")
    assert "8.12" in body, "§4.1.1 没写触发条件（curl 版本）"
    assert re.search(r"set-cookie", body, re.I), "§4.1.1 没写 Set-Cookie 捕获形态"
    assert re.search(r'-H\s+"?Cookie:', body), "§4.1.1 没写 Cookie 头直传形态"
    assert "jar" in body, "§4.1.1 没写清 jar 形态为何不可靠"


def test_manual_header_form_is_accepted_in_mingw_ip_env():
    """§4.1.1 的手动直传形态在 mingw64 + IP 直连环境下判通过。"""
    body = section(read_doc(), "### 4.1.1")
    blocks = bash_blocks(body)
    assert blocks, "§4.1.1 缺 bash 配方样例"
    r = judge_session_form(blocks[0], MINGW_IP_ENV)
    assert r["ok"], f"手动直传形态应判通过，实际拦下：{r['reasons']}"
    assert r["form"] == "manual", f"形态判定应为 manual，实得 {r['form']}"


def test_jar_form_is_rejected_in_mingw_ip_env():
    """§4.1 标准 jar 形态在 mingw64 + IP 直连环境下判不通过（非恒真：正反两形结论相反）。"""
    body = section(read_doc(), "### 4.1 ")
    blocks = bash_blocks(body)
    assert blocks, "§4.1 缺 bash 标准动作样例"
    r = judge_session_form(blocks[0], MINGW_IP_ENV)
    assert not r["ok"], "jar 形态在本机环境必须判不通过"
    assert any("jar" in x for x in r["reasons"]), f"理由要指向 jar 落盘：{r['reasons']}"


def test_jar_form_is_accepted_outside_mingw_env():
    """同一份 jar 配方在非 mingw64 客户端（非本机环境）判通过——判定器不是「一律红」。"""
    body = section(read_doc(), "### 4.1 ")
    blocks = bash_blocks(body)
    r = judge_session_form(blocks[0], {"curl_version": "8.11.0", "client": "linux", "host": "ip"})
    assert r["ok"], f"jar 形态在 curl 8.11 / 非 mingw64 下应判通过：{r['reasons']}"


def test_manual_form_without_cookie_header_is_rejected():
    """变异注入：把 §4.1.1 配方里的 Cookie 头直传去掉，判定必须翻红。"""
    body = section(read_doc(), "### 4.1.1")
    blocks = bash_blocks(body)
    mutated = blocks[0].replace('-H "Cookie: $SESS"', "")
    assert mutated != blocks[0], "变异注入失败：没找到 Cookie 头直传片段，变异无效则断言恒真"
    r = judge_session_form(mutated, MINGW_IP_ENV)
    assert not r["ok"], "去掉 Cookie 头直传后必须判不通过"
    assert r["form"] == "none", f"去掉直传后应退化成无绑定形态，实得 {r['form']}"


# ---------------------------------------------------------------------------
# #177：§4.4 构建输出落盘纪律
# ---------------------------------------------------------------------------
def test_4_4_has_capture_discipline():
    """§4.4 必须补出「输出一律落盘再分析」的条目与判据。"""
    body = section(read_doc(), "### 4.4")
    assert "tail" in body, "§4.4 没点名 `tail -N` 直读这个坑"
    assert re.search(r"落盘", body), "§4.4 没写「落盘再分析」的纪律"
    assert "时间戳" in body, "§4.4 没写读报告前核对时间戳"
    assert re.search(r"\.scratch/build\.log", body), "§4.4 没给落盘再筛的正解命令"


def test_tail_pipe_form_is_rejected():
    """issue #177 的原始错形态（`| tail -N` 直读）判不通过。"""
    r = judge_output_capture("mvn -q test 2>&1 | tail -4")
    assert not r["ok"], "tail 直读形态必须判不通过"
    assert any("tail" in x for x in r["reasons"]), f"理由要指向 tail 截断：{r['reasons']}"


def test_capture_to_file_form_is_accepted():
    """§4.4 给的正解命令（落盘再筛）判通过。"""
    body = section(read_doc(), "### 4.4")
    m = re.search(r"`([^`]*\.scratch/build\.log[^`]*)`", body)
    assert m, "§4.4 没给可复制的落盘命令"
    r = judge_output_capture(m.group(1))
    assert r["ok"], f"落盘再筛形态应判通过，实际拦下：{r['reasons']}"


def test_capture_without_redirect_is_rejected():
    """变异注入：去掉落盘重定向后，判定必须翻红。"""
    body = section(read_doc(), "### 4.4")
    m = re.search(r"`([^`]*\.scratch/build\.log[^`]*)`", body)
    mutated = re.sub(r">\s*[\w./\\-]+", "", m.group(1))
    assert mutated != m.group(1), "变异注入失败：没去掉落盘重定向，变异无效则断言恒真"
    r = judge_output_capture(mutated)
    assert not r["ok"], "不落盘的形态必须判不通过"


def test_report_read_without_timestamp_check_is_rejected():
    """读构建报告不核对时间戳 → 判不通过（stale 报告误判「全绿」的防线）。"""
    r = judge_report_freshness("grep -c 'failures' target/surefire-reports/TEST-x.xml")
    assert not r["ok"], "不核对时间戳的读报告命令必须判不通过"


def test_report_read_with_timestamp_check_is_accepted():
    """核对时间戳后再读报告 → 判通过。"""
    r = judge_report_freshness("ls -l target/surefire-reports/TEST-x.xml")
    assert r["ok"], f"核对时间戳的读报告命令应判通过：{r['reasons']}"


# ---------------------------------------------------------------------------
# #189：§4.4 判据① 的时间戳核对命令必须有文档消费者（判定器读文档，而非硬编码）
# ---------------------------------------------------------------------------
def timestamp_check_command_from_doc() -> str:
    """从 §4.4 正文抽出「核对 surefire 报告时间戳」那条可复制命令（后引号包住、含报告目录）。"""
    body = section(read_doc(), "### 4.4")
    m = re.search(r"`([^`]*target/surefire-reports[^`]*)`", body)
    assert m, "§4.4 没给可复制的时间戳核对命令（读报告前核对时间戳这条规则无机器守卫）"
    return m.group(1)


def test_4_4_timestamp_check_command_is_accepted():
    """§4.4 判据① 的时间戳核对命令（文档原文）必须通过 judge_report_freshness。"""
    cmd = timestamp_check_command_from_doc()
    r = judge_report_freshness(cmd)
    assert r["ok"], f"§4.4 的时间戳核对命令应判通过，实际拦下：{r['reasons']}（命令：{cmd}）"


def test_4_4_timestamp_check_command_without_timestamp_check_is_rejected():
    """变异注入：把 §4.4 那条命令的核对时间戳标志去掉，判定必须翻红（非恒真）。"""
    cmd = timestamp_check_command_from_doc()
    mutated = re.sub(r"ls\s+-[a-zA-Z]*l\b", "ls", cmd)
    assert mutated != cmd, "变异注入失败：命令里没找到核对时间戳的形态，变异无效则断言恒真"
    r = judge_report_freshness(mutated)
    assert not r["ok"], "去掉时间戳核对后必须判不通过"
    assert any("时间戳" in x for x in r["reasons"]), f"理由要指向时间戳核对：{r['reasons']}"
