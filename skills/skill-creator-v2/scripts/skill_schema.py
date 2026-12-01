#!/usr/bin/env python3
"""Skill 定义的固有解析逻辑（schema）。

被 validate_skill.py / split_skill.py / scaffold_skill.py / quick_validate.py 共用。
只依赖标准库：PyYAML 可用则用，缺失则退化到内置的最小 YAML 解析器，
保证在裸 Python 环境下也能解析 SKILL.md frontmatter。

术语
----
frontmatter  SKILL.md 顶部的 `---` YAML 块，承载 name / description 等元数据
body         frontmatter 之后的正文，是 agent 触发后才会读进上下文的部分
reference    references/ 下的文档，按需读取，用于承载 SKILL.md 放不下的细节
script       scripts/ 下的可执行程序，固化确定性流程，避免每次让模型重写代码
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

# --------------------------------------------------------------------------
# 唯一标准来源：scripts/gates/standards.json
# 其余脚本共用本文件的常量，因此读一次即可让所有调用者继承同一阈值。
# --------------------------------------------------------------------------

def load_harness_standards():
    """读取仓级标准配置；缺文件时回退内置值，保证本模块可独立导入。"""
    path = Path(__file__).resolve().parents[3] / "scripts" / "gates" / "standards.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}

_STANDARDS = load_harness_standards()
_COMPONENTS = _STANDARDS.get("components", {})

FRONTMATTER_DELIM = "---"

# frontmatter 允许出现的顶层键
ALLOWED_FRONTMATTER_KEYS = frozenset(
    {"name", "description", "license", "allowed-tools", "metadata", "compatibility",
     # 职责登记与依赖声明（scripts/check-skill-graph.mjs 门禁的数据源，2026-11-30）
     "owns", "requires-skills", "requires-optional"}
)
REQUIRED_FRONTMATTER_KEYS = ("name", "description")

MAX_NAME_LEN = _STANDARDS.get("name", {}).get("max_chars", 64)
MAX_DESCRIPTION_LEN = _STANDARDS.get("description", {}).get("max_chars", 1024)
MAX_COMPATIBILITY_LEN = 500

# 本仓约定：SKILL.md 正文行数上限（不含 frontmatter），来自唯一标准配置
DEFAULT_SKILL_MD_MAX_LINES = _COMPONENTS.get("skill_md", {}).get("max_lines", 150)

# skill_md 组件的口径开关（同一份标准里取值，改标准即改判定）
SKILL_MD_COMPONENT = _COMPONENTS.get("skill_md", {})
# 行数是否只算正文（true ⇒ 排除 frontmatter）
COUNTS_BODY_ONLY = SKILL_MD_COMPONENT.get("counts_body_only", True)
# 是否禁止出现本机绝对路径（文档 + 代码注释）
FORBID_WINDOWS_PATHS = SKILL_MD_COMPONENT.get("forbid_windows_paths", True)
# references/ 的最大层级（1 ⇒ references/ 下的文件不得再链 references/ 下的文件）
MAX_REFERENCE_DEPTH = SKILL_MD_COMPONENT.get("max_reference_depth", 1)
# 两项检查的等级由标准里的 enforcement 驱动（"warn" ⇒ 不拦工；"error" ⇒ 拦工）
_ENFORCEMENT = SKILL_MD_COMPONENT.get("enforcement", {})


def _enforcement_level(key: str, default: str = "warn") -> str:
    """读标准里声明的等级；声明缺失时用默认（不猜）。"""
    level = str(_ENFORCEMENT.get(key, default)).strip().lower()
    return level if level in ("warn", "error") else default

# references/ 下的单文件行数上限；超过应继续拆分
MAX_REFERENCE_LINES = _STANDARDS.get("references", {}).get("max_lines", 300)

# 文档长度门禁的容忍指数（standards.json doc_gate）：warn 线 = 基准(base_lines) × multiplier
DOC_GATE_MULTIPLIER = _STANDARDS.get("doc_gate", {}).get("multiplier", 1.5)

# description 偏短警告线
DESCRIPTION_MIN_CHARS = _STANDARDS.get("description", {}).get("min_chars", 40)

# references/ 下免于「必须被正文引用」检查的文件（索引与目录说明）
EXEMPT_REFERENCE_NAMES = frozenset({"INDEX.md", "README.md"})

# scripts/ 下免于「必须被正文引用」检查的文件（包标记）
EXEMPT_SCRIPT_NAMES = frozenset({"__init__.py"})

# 本仓约定：每个 SKILL.md 末尾必须带仓库级反馈入口，随技能分发到任何机器
FEEDBACK_URL = "https://github.com/monsterbude123/holy-agents-kits/issues/new"
FEEDBACK_FOOTER_PREFIX = "> 反馈："

# SKILL.md 正文里不允许内嵌可执行代码块——代码必须落在 scripts/
CODE_FENCE_LANGUAGES = ("python", "py", "bash", "sh", "shell", "javascript", "ts", "typescript")

NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
FRONTMATTER_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.DOTALL)
FENCED_BLOCK_RE = re.compile(
    r"^```([A-Za-z0-9_+-]*)[ \t]*$.*?^```[ \t]*$", re.MULTILINE | re.DOTALL
)
REFERENCE_LINK_RE = re.compile(r"references/([A-Za-z0-9_./-]+\.md)")
# 引用**存在性**只认 markdown 链接：正文里的裸路径（代码块里的产出包结构、写作指引）
# 不是链接，不该判成死引用；孤儿检测仍用上面的宽正则（提到即算被提到）。
REFERENCE_MD_LINK_RE = re.compile(r"\]\(\s*references/([A-Za-z0-9_./-]+\.md)")
SCRIPT_LINK_RE = re.compile(r"scripts/([A-Za-z0-9_./-]+\.(?:py|mjs))")

# 本机绝对路径判定：复用 skills/idea-backend/scripts/check-experiment.js 的 LOCAL_PATH_RE 口径
# （盘符形态 <盘符>:/... 与 URL 编码形态 <盘符>%3A/...；盘符字母前面不能是字母数字，否则 JSON 转义假阳性）。 <!-- doc-hygiene:allow -->
LOCAL_PATH_RE = re.compile(r"(?<![A-Za-z0-9])(?:[A-Za-z]:[\\/]|[A-Za-z]%3[Aa][\\/])")

# 行内豁免标记：教学示例与「字面量即证据」的行打在行尾，该行整行豁免。
# 与 human-docs 的 check-doc-hygiene.sh 共用同一标记（登记处说明见 scripts/gates/EXCEPTIONS.md）。
DOC_HYGIENE_ALLOW = "<!-- doc-hygiene:allow -->"

# 正文里出现这类变量名说明技能需要密钥配置，应配套 .env.example（运行时协议 §5.2）
ENV_HINT_RE = re.compile(r"\b[A-Z][A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD)\b")

# 正文命令含这类占位符 = 不可直接复制运行（运行时协议 §5.3）。
# Agent 需要二次猜测替换语义，实测会诱导先读脚本源码甚至绕过脚本重写逻辑（issue #25）。
UNRUNNABLE_RE = re.compile(r"<skill_dir>|<skill_directory>|<skill_path>|<技能目录>", re.IGNORECASE)


# --------------------------------------------------------------------------
# YAML 解析：PyYAML 优先，缺失时退化
# --------------------------------------------------------------------------


def _minimal_yaml(text: str) -> Dict[str, str]:
    """最小 YAML 解析：只处理顶层 `key: value` 与 `key: >` / `key: |` 块标量。

    足以覆盖本仓的 frontmatter（name / description 等单行或块文本字段）。
    """
    data: Dict[str, str] = {}
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        raw = lines[i]
        i += 1
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        if raw[:1] in (" ", "\t", "-"):
            # 嵌套结构（metadata 等）最小解析器不处理，整体跳过
            continue
        if ":" not in raw:
            continue
        key, _, value = raw.partition(":")
        key = key.strip()
        value = value.strip()
        if value in (">", "|", ">-", "|-"):
            block: List[str] = []
            while i < len(lines) and (not lines[i].strip() or lines[i][:1] in (" ", "\t")):
                block.append(lines[i].strip())
                i += 1
            joined = " ".join(x for x in block if x) if value.startswith(">") else "\n".join(block)
            data[key] = joined.strip()
            continue
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        data[key] = value
    return data


def _frontmatter_list(value: object) -> Optional[List[str]]:
    """owns / requires-* 的取值归一与形状校验。

    PyYAML 路径给 list[str]；极简解析器路径给 "[a, b]" 原始串。两种都收；
    owns 要求非空（登记标记），requires-* 允许空列表（显式声明「无依赖」）。
    非法形状返回 None，由调用方记 error。
    """
    if isinstance(value, list):
        items = value
    elif isinstance(value, str):
        s = value.strip()
        if not (s.startswith("[") and s.endswith("]")):
            return None
        inner = s[1:-1].strip()
        items = [x.strip() for x in inner.split(",")] if inner else []
    else:
        return None
    if not all(isinstance(x, str) and x.strip() for x in items):
        return None
    return [x.strip() for x in items]


def parse_frontmatter(content: str) -> Tuple[Optional[Dict], str, Optional[str]]:
    """切分 SKILL.md 内容。

    返回 (frontmatter_dict | None, body, error | None)。
    frontmatter_dict 为 None 表示没有合法的 frontmatter 块。
    """
    match = FRONTMATTER_RE.match(content)
    if not match:
        # 允许 frontmatter 出现在文件开头之外的情况被明确判错
        return None, content, "缺少 YAML frontmatter（文件应以 `---` 开头）"

    raw_fm = match.group(1)
    body = content[match.end():]

    try:
        import yaml  # type: ignore

        loaded = yaml.safe_load(raw_fm)
        if loaded is None:
            loaded = {}
        if not isinstance(loaded, dict):
            return None, body, "frontmatter 必须是 YAML 字典"
        return loaded, body, None
    except ImportError:
        return _minimal_yaml(raw_fm), body, None
    except Exception as exc:  # yaml.YAMLError 及其他
        return None, body, "frontmatter YAML 解析失败：%s" % exc


def _frontmatter_offset(content: str) -> Tuple[int, int]:
    """返回 (正文起始行号（文件内 1 基）, frontmatter 占用行数)。

    正文第 i 行（0 基）在文件里的行号 = 正文起始行号 + i。
    """
    match = FRONTMATTER_RE.match(content)
    if not match:
        return 1, 0
    prefix = content[: match.end()]
    consumed = prefix.count("\n") + (0 if prefix.endswith("\n") else 1)
    return consumed + 1, consumed


def _link_lines(
    body_lines: List[str], body_start_line: int, pattern: "re.Pattern[str]"
) -> Dict[str, int]:
    """正文里各链接目标首次出现的文件行号（1 基）。"""
    found: Dict[str, int] = {}
    for idx, line in enumerate(body_lines):
        for match in pattern.finditer(line):
            found.setdefault(match.group(1), body_start_line + idx)
    return found


# --------------------------------------------------------------------------
# 数据结构
# --------------------------------------------------------------------------


@dataclass
class Issue:
    level: str  # "error" | "warn"
    code: str
    message: str
    file: Optional[str] = None  # 相对 skill 目录的路径
    line: Optional[int] = None  # 文件内 1 基行号；0 = 整文件级问题

    def to_dict(self) -> Dict[str, object]:
        return {
            "level": self.level,
            "code": self.code,
            "message": self.message,
            "file": self.file,
            "line": self.line,
        }


@dataclass
class Section:
    """SKILL.md 正文的章节（按标题切分）。"""

    title: str
    level: int
    start: int  # 在 body 中的起始行号（0 基）
    end: int  # 在 body 中的结束行号（不含）
    lines: List[str] = field(default_factory=list)

    @property
    def line_count(self) -> int:
        return len(self.lines)


@dataclass
class SkillInfo:
    path: Path
    frontmatter: Dict[str, object]
    body: str
    body_lines: List[str]
    issues: List[Issue] = field(default_factory=list)
    sections: List[Section] = field(default_factory=list)
    referenced_references: Set[str] = field(default_factory=set)
    referenced_scripts: Set[str] = field(default_factory=set)
    body_start_line: int = 1  # 正文起始行号（文件内 1 基）
    frontmatter_line_count: int = 0  # frontmatter 占用行数（counts_body_only=False 时计入行数）
    linked_references: Dict[str, int] = field(default_factory=dict)  # markdown 链接目标 → 文件行号
    linked_scripts: Dict[str, int] = field(default_factory=dict)  # 同上（scripts/）

    # -- 便捷属性 ---------------------------------------------------------
    @property
    def name(self) -> str:
        value = self.frontmatter.get("name")
        return value.strip() if isinstance(value, str) else ""

    @property
    def description(self) -> str:
        value = self.frontmatter.get("description")
        return value.strip() if isinstance(value, str) else ""

    @property
    def body_line_count(self) -> int:
        """计入行数的行数：口径由标准 components.skill_md.counts_body_only 决定。

        true（默认）⇒ 只算正文（排除 frontmatter）；false ⇒ 整文件计数。
        """
        if COUNTS_BODY_ONLY:
            return len(self.body_lines)
        return len(self.body_lines) + self.frontmatter_line_count

    @property
    def references_dir(self) -> Path:
        return self.path / "references"

    @property
    def scripts_dir(self) -> Path:
        return self.path / "scripts"

    def reference_files(self) -> List[Path]:
        if not self.references_dir.is_dir():
            return []
        return sorted(p for p in self.references_dir.rglob("*.md") if p.is_file())

    def script_files(self) -> List[Path]:
        if not self.scripts_dir.is_dir():
            return []
        files = [p for pattern in ("*.py", "*.mjs") for p in self.scripts_dir.rglob(pattern)]
        return sorted(p for p in files if p.is_file())

    def relative(self, target: Path) -> str:
        try:
            return str(target.relative_to(self.path)).replace("\\", "/")
        except ValueError:
            return str(target).replace("\\", "/")


# --------------------------------------------------------------------------
# 章节切分
# --------------------------------------------------------------------------


def split_sections(body_lines: List[str], split_level: int = 2) -> List[Section]:
    """按 Markdown 标题把正文切成章节。

    只在 `split_level` 及以上的标题处切分（H2 为默认），更深的小节（H3/H4）
    跟随所属章节一起搬走——拆分的单位是「一章」，不是一个子标题。

    标题之前的前言内容作为第一个 level=0 的无名章节保留。
    """
    sections: List[Section] = []
    current = Section(title="", level=0, start=0, end=0)
    in_fence = False
    for idx, line in enumerate(body_lines):
        if re.match(r"^\s*(```|~~~)", line):
            in_fence = not in_fence
            current.lines.append(line)
            continue
        heading = None if in_fence else re.match(r"^(#{1,6})\s+(.*\S)\s*$", line)
        if heading and len(heading.group(1)) <= split_level:
            current.end = idx
            if current.lines or current.title:
                sections.append(current)
            current = Section(
                title=heading.group(2).strip(),
                level=len(heading.group(1)),
                start=idx,
                end=len(body_lines),
            )
            current.lines.append(line)
        else:
            current.lines.append(line)
    current.end = len(body_lines)
    sections.append(current)
    return [s for s in sections if s.lines]


IMPLEMENTATION_MARKER_RE = re.compile(
    r"^\s*(def\s|class\s|import\s|from\s|function\s|async\s+def\s|const\s|let\s|var\s|public\s|private\s|package\s)"
    r"|=>|#!/",
    re.MULTILINE,
)


def find_code_blocks(body: str) -> List[Tuple[str, str]]:
    """返回正文内嵌的**实现型**代码块 [(language, code)]。

    只调用脚本的命令块（如 `python scripts/x.py --all`）是允许的——正文要留调用方式。
    判定依据是块内是否出现函数/类/导入等实现特征。
    """
    blocks: List[Tuple[str, str]] = []
    for match in FENCED_BLOCK_RE.finditer(body):
        language = (match.group(1) or "").strip().lower()
        code = match.group(0)
        if language not in CODE_FENCE_LANGUAGES:
            continue
        if IMPLEMENTATION_MARKER_RE.search(code):
            blocks.append((language, code))
    return blocks


# --------------------------------------------------------------------------
# 读取与校验
# --------------------------------------------------------------------------


def load_skill(skill_dir: Path) -> SkillInfo:
    """读取一个技能目录，解析 frontmatter / 正文 / 引用关系。"""
    skill_dir = Path(skill_dir)
    skill_md = skill_dir / "SKILL.md"
    if not skill_md.is_file():
        raise FileNotFoundError("缺少 SKILL.md：%s" % skill_md)

    content = skill_md.read_text(encoding="utf-8")
    frontmatter, body, error = parse_frontmatter(content)
    body_start_line, frontmatter_line_count = _frontmatter_offset(content)

    info = SkillInfo(
        path=skill_dir,
        frontmatter=frontmatter or {},
        body=body,
        body_lines=body.splitlines(),
        body_start_line=body_start_line,
        frontmatter_line_count=frontmatter_line_count,
    )
    if error:
        info.issues.append(Issue("error", "frontmatter", error, file="SKILL.md", line=0))
        return info

    info.sections = split_sections(info.body_lines)
    info.referenced_references = set(REFERENCE_LINK_RE.findall(info.body))
    info.referenced_scripts = set(SCRIPT_LINK_RE.findall(info.body))
    info.linked_references = _link_lines(info.body_lines, body_start_line, REFERENCE_MD_LINK_RE)
    info.linked_scripts = _link_lines(info.body_lines, body_start_line, SCRIPT_LINK_RE)
    return info


def _reference_depth(rel: str) -> int:
    """reference 文件的层级：references/x.md → 1，references/sub/x.md → 2。"""
    return max(len(rel.split("/")) - 1, 0)


def _markdown_files(info: SkillInfo) -> List[Tuple[str, Path]]:
    """SKILL.md 与 references/ 下的 md 文件 [(相对 skill 目录的路径, 实体)]。"""
    files = [(info.relative(info.path / "SKILL.md"), info.path / "SKILL.md")]
    files.extend((info.relative(p), p) for p in info.reference_files())
    return files


# 代码扫描的排除目录：测试夹具里的盘符是**测试数据**（如 "E:\\media"），不是硬编码路径。 <!-- doc-hygiene:allow -->
_CODE_SCAN_SKIP_DIRS = ("test", "tests", "fixtures", "__pycache__")


def _code_comment_files(info: SkillInfo) -> List[Tuple[str, Path]]:
    """scripts/ 下参与「本机绝对路径」检查的代码文件 [(相对路径, 实体)]。

    只扫技能自己写的脚本；测试目录排除（盘符字面量是测试数据）。
    """
    out: List[Tuple[str, Path]] = []
    for path in info.script_files():
        rel = info.relative(path)
        parts = rel.split("/")
        if any(part in _CODE_SCAN_SKIP_DIRS for part in parts):
            continue
        out.append((rel, path))
    return out


def _iter_code_comments(path: Path):
    """逐行产出代码文件里的**注释文本** [(行号, 注释内容)]。

    只取注释，不取字符串字面量与正则 —— 后者常含盘符样式的字符类（如 [\\\\/]），
    是模式描述而非真实路径。py 取 # 之后；mjs/js 取 // 之后与 /* */ 块注释。
    """
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return
    suffix = path.suffix.lower()
    in_block = False
    for idx, line in enumerate(text.splitlines(), start=1):
        if suffix == ".py":
            pos = line.find("#")
            if pos != -1:
                yield idx, line[pos + 1:]
            continue
        # mjs / js
        stripped = line.strip()
        if in_block:
            yield idx, stripped
            if "*/" in stripped:
                in_block = False
            continue
        if stripped.startswith("/*"):
            body = stripped[2:]
            if "*/" in body:
                yield idx, body.split("*/")[0]
            else:
                in_block = True
                yield idx, body
            continue
        pos = line.find("//")
        if pos != -1:
            yield idx, line[pos + 2:]


def validate_skill(
    skill_dir: Path,
    max_lines: int = DEFAULT_SKILL_MD_MAX_LINES,
    require_feedback: bool = False,
    repo_mode: bool = False,
) -> SkillInfo:
    """执行全部校验，返回带 issues 的 SkillInfo。

    require_feedback=True 时检查 SKILL.md 末尾的反馈入口（issue #39）：
    「> 反馈：」前缀形态是 error；URL 缺失在仓扫（repo_mode=True，npm run check）
    下是 error——防 re-scaffold 静默换掉本仓页脚；单技能校验下只 warn，
    自产技能用中性占位即可过。
    """
    skill_dir = Path(skill_dir)
    info = load_skill(skill_dir)

    def add(
        level: str,
        code: str,
        message: str,
        file: str = "SKILL.md",
        line: int = 0,
    ) -> None:
        """记一条问题。file 相对 skill 目录；line 为文件内 1 基行号，0 = 整文件级。"""
        info.issues.append(Issue(level, code, message, file=file, line=line))

    # ---- frontmatter 键 ------------------------------------------------
    if info.frontmatter:
        unexpected = sorted(set(info.frontmatter) - ALLOWED_FRONTMATTER_KEYS)
        if unexpected:
            add(
                "error",
                "frontmatter.keys",
                "frontmatter 出现未定义键：%s（允许：%s）"
                % (", ".join(unexpected), ", ".join(sorted(ALLOWED_FRONTMATTER_KEYS))),
            )
        for key in REQUIRED_FRONTMATTER_KEYS:
            if key not in info.frontmatter:
                add("error", "frontmatter.missing", "frontmatter 缺少 `%s`" % key)

    # ---- 职责登记与依赖声明（owns / requires-*）--------------------------
    # PyYAML 给 list；极简解析器给 "[a, b]" 原始串——两种形态都收（check-skill-graph 用自己的解析器，
    # 这里只管 schema 层的形状合法性）。
    for key in ("owns", "requires-skills", "requires-optional"):
        if key not in (info.frontmatter or {}):
            continue
        items = _frontmatter_list(info.frontmatter[key])
        if items is None:
            add("error", "frontmatter.%s" % key,
                "`%s` 必须是字符串列表（内联 [a, b] 或逐行 `- item`）" % key)
        elif key == "owns" and not items:
            add("error", "frontmatter.owns",
                "`owns` 必须非空——空列表不算登记（不想登记就不声明，由 check-skill-graph 棘轮管）")

    # 登记成套：写了 requires-* 却不写 owns = 半声明（门禁 G2 对它静默、依赖信息半真、环检测漏边）
    fm = info.frontmatter or {}
    has_requires = any(k in fm for k in ("requires-skills", "requires-optional"))
    if has_requires and not _frontmatter_list(fm.get("owns")):
        add("error", "frontmatter.requires",
            "声明了 requires-* 就必须同时声明非空 `owns`（登记成套；不想登记就两个都别写）")

    # ---- name ----------------------------------------------------------
    name = info.name
    if not name:
        add("error", "name.empty", "name 为空")
    else:
        if not NAME_RE.match(name):
            add("error", "name.format", "name 必须是 kebab-case（小写字母、数字、单个连字符）：%r" % name)
        if len(name) > MAX_NAME_LEN:
            add("error", "name.length", "name 超过 %d 字符（实际 %d）" % (MAX_NAME_LEN, len(name)))
        if name != skill_dir.name:
            add(
                "error",
                "name.mismatch",
                "name (%s) 与目录名 (%s) 不一致" % (name, skill_dir.name),
            )

    # ---- description ---------------------------------------------------
    description = info.description
    if not description:
        add("error", "description.empty", "description 为空")
    else:
        if len(description) > MAX_DESCRIPTION_LEN:
            add(
                "error",
                "description.length",
                "description 超过 %d 字符（实际 %d）" % (MAX_DESCRIPTION_LEN, len(description)),
            )
        if "<" in description or ">" in description:
            add("error", "description.brackets", "description 不能包含尖括号 < >")
        if len(description) < DESCRIPTION_MIN_CHARS:
            add(
                "warn",
                "description.short",
                "description 偏短（%d 字符），触发描述通常需要写清「做什么 + 何时用」" % len(description),
            )

    # ---- 正文行数 ------------------------------------------------------
    # 文档长度不做硬门禁（standards.json doc_gate）：max_lines 是「基准 × 容忍指数」的
    # warn 线，线内沉默，超线提示拆分交人裁决；等级由 standards.json enforcement 驱动。
    if info.body_line_count > max_lines:
        base = round(max_lines / DOC_GATE_MULTIPLIER)
        add(
            _enforcement_level("body.length", "warn"),
            "body.length",
            "SKILL.md 正文 %d 行，超过容忍线 %d 行（基准 %d × 容忍指数 %.1f）；建议把溢出内容抽到 references/ 并在原处留引用"
            % (info.body_line_count, max_lines, base, DOC_GATE_MULTIPLIER),
        )

    # ---- 引用完整性 ----------------------------------------------------
    # 存在性只认 markdown 链接：正文里的裸路径不是链接，不判死引用。
    # 报错指向 SKILL.md 里那行链接（缺失的文件本身不是「要打开的文件」）。
    for rel, line in sorted(info.linked_references.items()):
        if not (skill_dir / "references" / rel).is_file():
            add(
                "error",
                "reference.missing",
                "SKILL.md 引用了不存在的 references/%s" % rel,
                file="SKILL.md",
                line=line,
            )

    for rel, line in sorted(info.linked_scripts.items()):
        if not (skill_dir / "scripts" / rel).is_file():
            add(
                "error",
                "script.missing",
                "SKILL.md 引用了不存在的 scripts/%s" % rel,
                file="SKILL.md",
                line=line,
            )

    # ---- 孤儿文件 ------------------------------------------------------
    for path in info.reference_files():
        rel = info.relative(path)
        if path.name in EXEMPT_REFERENCE_NAMES:
            continue  # INDEX.md / README.md 是索引与说明，天然无需在正文点名
        ref_key = rel[len("references/"):] if rel.startswith("references/") else rel
        if ref_key not in info.referenced_references and path.name not in info.referenced_references:
            add(
                "warn",
                "reference.orphan",
                "%s 未被 SKILL.md 引用（孤立文档不会被读到）" % rel,
                file=rel,
                line=0,
            )
        line_count = len(path.read_text(encoding="utf-8").splitlines())
        if line_count > MAX_REFERENCE_LINES:
            base = round(MAX_REFERENCE_LINES / DOC_GATE_MULTIPLIER)
            add(
                _enforcement_level("reference.length", "warn"),
                "reference.length",
                "%s 有 %d 行，超过容忍线 %d 行（基准 %d × 容忍指数 %.1f），该看一眼是否按主题拆分"
                % (rel, line_count, MAX_REFERENCE_LINES, base, DOC_GATE_MULTIPLIER),
                file=rel,
                line=0,
            )

    for path in info.script_files():
        rel = info.relative(path)
        if path.name in EXEMPT_SCRIPT_NAMES:
            continue
        # 与 references 同口径：认完整路径（scripts/langs/ts/detect.mjs）、相对 scripts/ 的路径，也认文件名
        matched = any(
            r == path.name
            or r == rel.split("/")[-1]
            or r == rel
            or r.endswith("/" + path.name)
            for r in info.referenced_scripts
        )
        if not matched:
            add(
                "warn",
                "script.orphan",
                "%s 未被 SKILL.md 引用（脚本不会被执行）" % rel,
                file=rel,
                line=0,
            )

    # ---- 本机绝对路径（warn） ------------------------------------------
    # 口径复用 idea-backend 的 LOCAL_PATH_RE（不另造正则）；扫 SKILL.md 与 references/ 下的 md，
    # 以及 scripts/ 下代码文件的**注释部分**（代码里的盘符字面量多为正则/测试数据，不算硬编码）。
    if FORBID_WINDOWS_PATHS:
        for rel, path in _markdown_files(info):
            for idx, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
                if DOC_HYGIENE_ALLOW in line:
                    continue  # 行内豁免：教学示例 / 字面量即证据的行
                found = LOCAL_PATH_RE.search(line)
                if found:
                    add(
                        _enforcement_level("forbid_windows_paths"),
                        "path.windows",
                        "%s 含本机绝对路径「%s」：文档里只写仓库相对路径" % (rel, found.group(0)),
                        file=rel,
                        line=idx,
                    )

        for rel, path in _code_comment_files(info):
            for idx, comment in _iter_code_comments(path):
                if DOC_HYGIENE_ALLOW in comment:
                    continue
                found = LOCAL_PATH_RE.search(comment)
                if found:
                    add(
                        _enforcement_level("forbid_windows_paths"),
                        "path.windows",
                        "%s 注释里含本机绝对路径「%s」：绝对路径只进 .env，代码与注释都不写死"
                        % (rel, found.group(0)),
                        file=rel,
                        line=idx,
                    )

    # ---- 引用层级（warn） ----------------------------------------------
    # 口径：references/ 下的文件不得再用 markdown 链接链 references/ 下的文件
    # （SKILL.md → references/x.md 是第 1 层合规；references/x.md → references/y.md 是第 2 层超限）。
    for path in info.reference_files():
        rel = info.relative(path)
        if _reference_depth(rel) + 1 <= MAX_REFERENCE_DEPTH:
            continue
        for idx, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            found = REFERENCE_MD_LINK_RE.search(line)
            if found:
                add(
                    _enforcement_level("max_reference_depth"),
                    "reference.depth",
                    "%s 用 markdown 链接链到 references/%s（超过 %d 层）"
                    % (rel, found.group(1), MAX_REFERENCE_DEPTH),
                    file=rel,
                    line=idx,
                )

    # ---- 代码外泄到正文 ------------------------------------------------
    blocks = find_code_blocks(info.body)
    if blocks:
        langs = ", ".join(sorted({lang for lang, _ in blocks}))
        add(
            "error",
            "body.code",
            "SKILL.md 正文内嵌了 %d 段实现型代码（%s）；实现必须固化到 scripts/，正文只留调用方式"
            % (len(blocks), langs),
        )

    # ---- 不可运行占位符（运行时协议 §5.3，issue #25） -------------------
    if UNRUNNABLE_RE.search(info.body):
        add(
            "error",
            "body.unrunnable",
            "正文命令含占位符（<skill_dir> / <技能目录> 等）：命令必须写成可直接复制运行的真实路径，"
            "否则 Agent 会先读脚本源码而不是执行（运行时协议 §5.3/§5.4）",
        )

    # ---- 密钥文件防护（运行时协议 §5.2） -------------------------------
    # 真实 .env 不入库、不入包（分发泄密）；入库的只有 .env.example 模板。
    if (skill_dir / ".env").is_file():
        add(
            "error",
            "env.committed",
            "技能目录存在真实 .env（可能含密钥）：只提交 .env.example，.env 留在本地（git rm --cached 后加入 .gitignore）",
        )
    if not (skill_dir / ".env.example").is_file() and ENV_HINT_RE.search(info.body):
        add(
            "warn",
            "env.example-missing",
            "正文提到密钥型环境变量但缺 .env.example 模板；按运行时协议补一份（scaffold 生成的骨架自带）",
        )

    # ---- 反馈入口（issue #39:来源不该被模板/门禁硬编码） ----------------
    # 放在正文最后一行，技能被复制到任何机器的技能目录时都带着它。
    if require_feedback:
        tail = next((line for line in reversed(info.body_lines) if line.strip()), "")
        if not tail.lstrip().startswith(FEEDBACK_FOOTER_PREFIX):
            add(
                "error",
                "feedback.footer",
                "SKILL.md 末尾缺少反馈入口：最后一行应为「%s本技能来自 <你的反馈渠道>…」形态"
                "（scaffold --source <url> 可显式指定来源）" % FEEDBACK_FOOTER_PREFIX,
            )
        elif FEEDBACK_URL not in tail:
            if repo_mode:
                add(
                    "error",
                    "feedback.footer",
                    "本仓技能的反馈页脚必须包含 %s（防 re-scaffold 静默换掉页脚；"
                    "自产技能用 scaffold --source 指定自己的渠道）" % FEEDBACK_URL,
                )
            else:
                add(
                    "warn",
                    "feedback.footer-source",
                    "反馈页脚未指向具体渠道（scaffold --source <url> 可显式指定）",
                )

    return info


# --------------------------------------------------------------------------
# 仓库扫描
# --------------------------------------------------------------------------


def discover_skill_dirs(root: Path) -> List[Path]:
    """在仓库中找出所有技能目录：`skills/*` 与 `.agents/skills/*`。"""
    root = Path(root)
    found: List[Path] = []
    for container in (root / "skills", root / ".agents" / "skills"):
        if not container.is_dir():
            continue
        for child in sorted(container.iterdir()):
            if child.is_dir() and (child / "SKILL.md").is_file():
                found.append(child)
    return found
