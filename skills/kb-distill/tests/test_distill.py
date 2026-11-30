# kb-distill 纯函数单测（不依赖 trafilatura——脚本对它惰性导入）。
# 跑法：pytest skills/kb-distill/tests/ 或仓库门禁 check-skill.mjs 自动跑。
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from distill import (  # noqa: E402
    VERSION,
    append_gallery,
    asset_url_map,
    build_frontmatter,
    decide_status,
    kb_entry_dir,
    quality_ratio,
    read_anchors,
    rewrite_images,
)

SHA_A = "a" * 64
SHA_B = "b" * 64


def test_build_frontmatter_flat_dict_list():
    fm = build_frontmatter({
        "schema": "kb-entry/1",
        "title": "标题：带冒号",
        "ratio_flag": 0.5,
        "quality": {"ratio": 0.83, "warnings": ["w1"]},
        "notes": [],
        "tags": ["a", "b"],
    })
    assert fm.startswith("---\n") and fm.endswith("\n---")
    assert 'schema: "kb-entry/1"' in fm
    assert "quality:" in fm and '  ratio: 0.83' in fm
    assert "notes: []" in fm
    assert "  - \"a\"" in fm


def test_quality_ratio_ignores_script_style():
    html = "<html><head><style>p{}</style><script>var x=1;</script></head><body><p>正文内容</p></body></html>"
    assert quality_ratio("正文内容", html) == 1.0
    assert quality_ratio("", html) == 0.0
    assert quality_ratio("x", "<p></p>") == 0.0  # 无可见文本时分母为 0


def test_asset_url_map_only_assets_with_source():
    meta = {"files": [
        {"file": "raw.html", "bytes": 1, "role": "raw"},
        {"file": "assets/img-001.jpg", "bytes": 2, "role": "asset", "source": "https://mmbiz.qpic.cn/a?wx_fmt=jpeg"},
        {"file": "assets/img-002.png", "bytes": 3, "role": "asset"},  # 无 source（老版 sidecar）→ 跳过
    ]}
    m = asset_url_map(meta)
    assert m == {"https://mmbiz.qpic.cn/a?wx_fmt=jpeg": "assets/img-001.jpg"}


def test_rewrite_images_plain_and_escaped():
    md = "![](https://x.cn/a.jpg) 和 ![](https://x.cn/b.jpg&amp;wx_fmt=png)"
    out = rewrite_images(md, {"https://x.cn/a.jpg": "assets/a.jpg", "https://x.cn/b.jpg&wx_fmt=png": "assets/b.png"})
    assert "https://x.cn" not in out
    assert "![](assets/a.jpg)" in out and "![](assets/b.png)" in out


def test_append_gallery_fills_unreferenced_assets():
    meta = {"files": [
        {"file": "assets/img-001.jpg", "role": "asset"},
        {"file": "assets/img-002.png", "role": "asset"},
        {"file": "raw.html", "role": "raw"},
    ]}
    md_with_one = "正文\n\n![](assets/img-001.jpg)\n"
    out = append_gallery(md_with_one, meta)
    assert "## 图集" in out and "![](assets/img-002.png)" in out
    assert out.count("assets/img-001.jpg") == 1  # 已引用的不重复
    assert append_gallery("正文\n\n![](assets/img-001.jpg)\n![](assets/img-002.png)\n", meta) == \
        "正文\n\n![](assets/img-001.jpg)\n![](assets/img-002.png)\n"  # 全引用不加节


def test_decide_status_and_read_anchors(tmp_path):
    art = tmp_path / "article.md"
    assert decide_status(art, SHA_A) == "new"
    art.write_text(f"---\narchive_sha: \"{SHA_A}\"\nextracted_by: \"kb-distill/{VERSION} trafilatura/1.12\"\n---\n\n正文\n", encoding="utf-8")
    sha, ver = read_anchors(art)
    assert sha == SHA_A and ver == VERSION
    assert decide_status(art, SHA_A) == "skipped"  # sha + 版本都一致才 skip
    assert decide_status(art, SHA_B) == "updated"
    assert decide_status(art, "") == "updated"  # 采集侧缺 sha 时不误判为 skipped
    art.write_text(f"---\narchive_sha: \"{SHA_A}\"\nextracted_by: \"kb-distill/0.1.0 trafilatura/1.12\"\n---\n\n正文\n", encoding="utf-8")
    assert decide_status(art, SHA_A) == "updated"  # 旧版本蒸馏 → 升级后自动刷新


def test_kb_entry_dir_mirror_and_single(tmp_path):
    col = tmp_path / "Web采集"
    entry = col / "黑柿Ai" / "2026-11-29_标题"
    entry.mkdir(parents=True)
    kb = tmp_path / "知识库"
    assert kb_entry_dir(kb, entry, col) == kb / "黑柿Ai" / "2026-11-29_标题"
    assert kb_entry_dir(kb, entry, None) == kb / "黑柿Ai" / "2026-11-29_标题"  # 单条目模式：父目录当来源
