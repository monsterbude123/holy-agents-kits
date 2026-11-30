# 报错码与排错路径

stdout JSON 的 `error` 字段带报错码（`CODE: 描述`）。分级：**可停可重试**（等一等再试一次）
/ **换路**（换实现路线，不是换参数死试）/ **终态**（放弃并如实上报）。

| 码 | 含义 | 处置 |
|---|---|---|
| `INVALID_INPUT` | 参数不是合法 URL / pack 的文件不存在 | 修正输入 |
| `FETCH_FAILED` | 网络层失败（DNS/超时/TLS） | 可重试一次；仍失败 → 换浏览器路线 |
| `HTTP_STATUS` | 页面 4xx/5xx | 404/410 终态（文章没了）；403 换浏览器路线 |
| `WX_VERIFY_PAGE` | 微信反爬验证页 | 隔几分钟可试一次；连续失败 → 停，转浏览器路线（weixin.md） |
| `PAGE_TOO_LARGE` | 主 HTML 超过 10MB 上限 | 换浏览器路线看是否渲染后更小；一般终态 |
| `ZIP_FAILED` | zip 引擎后备链全失败 | stderr 会逐级列出各引擎报错（pwsh-zipfile → bsdtar → zip）；条目文件夹已保留，可手工压缩。中文条目名的合规引擎只有 pwsh-zipfile，见 related-tools.md 实测结论 |
| `NO_HTML` | pack 的文件解析不出任何内容 | 确认浏览器另存的是「网页，全部/仅 HTML」而非 mht/pdf |

## 失败形态分级

- **部分资产失败**：不是错误——`ok:true` + `counts.assets_failed>0` + `failed_assets[]`，
  条目照常产出，消费方自行决定是否补采
- **占位图混入**：微信图片域名规则失效时的症状是图片 URL 返回占位图而非 403，
  脚本靠 Referer 规则规避；排查见 weixin.md
- **整页失败**：`ok:false`，此时采集根不会留下半成品文件夹（先入临时目录，成功才搬正）

## 产物健康自检（zip 契约验收）

PK 魔数只证明「是个 zip」，**证明不了条目名没被 ANSI 化**（Compress-Archive 事故教训：
魔数通过、中文名已损坏）。验收一个产物的固定动作：

1. `cd` 到 zip 所在目录再校验（`.sha256` 里记的是裸文件名）：
   `sha256sum -c "<条目名>.zip.sha256"`
2. 条目名抽查用 PowerShell .NET 输出**布尔**（直接打中文名会被控制台编码误导成 `??`）：
   - `entries` 数 = metadata `files[]` 数
   - 无反斜杠分隔符（`FullName.Contains('\\')` 应为 False）
   - 中文条目名不含 `?`（`-notmatch '\?'`）
3. 任一不达标 → zip 重建（用 makeZip 主引擎），条目文件夹内容不用动

## 遇问题查 GitHub（用户红线：不盲试）

排查顺序固定：

1. 先对照 `weixin.md` / 本表的已知结论——多数问题已有答案
2. 需要新结论时搜 GitHub（WebSearch/WebFetch）：
   - 微信解析失效 → 搜 `mp.weixin.qq.com` 相关仓库的近期 issue（改版信号）
   - 防盗链 → 搜 `mmbiz.qpic.cn referer`（已有实测结论，先看 weixin.md）
   - 通用站 → 搜该站名 + `scraper github`，看有没有现成 extractor
3. 把查到的结论**写回 references**（weixin.md / generic-pages.md 对应小节），
   下次不再查第二遍
4. 仍然无解 → 开 issue 到 holy-agents-kits，附报错码与 stderr 关键行
