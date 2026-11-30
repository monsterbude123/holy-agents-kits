# metadata.json sidecar 字段表（schema: web-harvest/1）

Civitai 式约定：与条目同目录，**所有路径相对 metadata.json 自身**（`../` 开头指向 zip），
文件夹整体搬移后溯源不丢。UTF-8，2 空格缩进。

## 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `schema` | string | 固定 `web-harvest/1`，消费方按此分派解析 |
| `source_type` | string | `weixin` / `generic` / `packed`（浏览器另存后打包） |
| `url` / `final_url` | string | 用户给的 URL / 重定向后的最终 URL（packed 时两者相同或为 null） |
| `site` | string | 站点域名，如 `mp.weixin.qq.com` |
| `title` / `author` / `description` | string\|null | og 与页面锚点解析；取不到为 null，不猜 |
| `publish_time` | string\|null | 微信文章发布时间（ISO 或原文格式） |
| `captured_at` | string | 采集时刻 ISO 8601（本地时区偏移） |
| `captured_by` | string | `web-harvest/<版本>`，方便将来按版本追溯解析行为 |
| `http_status` | number\|null | 主页面 HTTP 状态码 |
| `raw_html_sha256` | string | raw.html 的 SHA-256（完整性基准） |
| `counts` | object | `assets_total` / `assets_ok` / `assets_failed` |
| `files[]` | array | `{file, bytes, role, source?}`，role ∈ raw/offline/asset；file 相对自身；asset 条目额外带 `source`＝资产绝对 URL（供蒸馏侧重写图片引用与溯源） |
| `failed_assets[]` | array | 下载失败的资产 URL（绝对 URL，可重试补采） |
| `zip` | object\|null | `{file: "../….zip", bytes}`；zip 自身哈希在旁边 `.sha256` 文件里（避免自引用） |
| `notes[]` | array | 警告与边界说明（含视频未采、疑似 SPA、超限截断等） |

## 消费方（学习技能）读取顺序

1. 先读 `notes` 与 `counts.assets_failed`——知道这份存档缺什么再开工
2. 内容解析用 `index.html`（图片本地路径可直接定位）；需要字节级溯源/取证时用
   `raw.html`（对照 `raw_html_sha256`）
3. 校验：`files[].bytes` 与磁盘一致 + zip 的 `.sha256` 匹配 ⇒ 条目完整
   （实操：`cd` 到 zip 所在目录执行 `sha256sum -c "<条目名>.zip.sha256"`，
   sidecar 里是裸文件名；zip 条目名健康度验收见 troubleshooting.md「产物健康自检」）
4. 消费方自己做 markdown/摘要/知识提炼，不要要求采集侧预转换
