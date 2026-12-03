# 抖音下载排障

下载失败、命名异常时读这份。

## detail 接口参数集（已验证可用）

页面上下文（带 cookie）调 `/aweme/v1/web/aweme/detail/`，公共参数集固定为：
`aid=6383`、`device_platform=webapp`、`channel=channel_pc_web`、`version_code=170400`、
`update_version_code=170400`、`version_name=17.4.0`、`pc_client_type=1`、
`pc_libra_divert=Windows`、`support_dash=1`、`support_h265=1`、`cookie_enabled=true`、
`platform=PC`、`browser_language`/`browser_platform`/`browser_online` 取自 navigator、
`screen_width`/`screen_height` 取自 window.screen。实测公开作品未登录返回
`status_code: 0`（参数集变化会表现为「拿不到数据」，先核对这一组常量）。

## 错误对照

| 现象 | 原因 | 处理 |
|---|---|---|
| `Failed to fetch` | 并发/高频触发风控，或 cookie 未预热 | 单请求 + 3 秒间隔重试 3 次（脚本已内置）；仍失败等几分钟 |
| `status_code: 2` / UserId 不合法 | 传了错误的 aweme_id | 检查链接解析是否取错数字 |
| 拿不到数据、无 status_msg | 作品已删除/私密/仅粉丝可见 | 预期失败；稍后重试或换公开作品 |
| 播放地址 403 | 网关参数过期 | 播放网关按 `aweme/video/play_addr/uri` 拼 `https://www.douyin.com/aweme/v1/play/?video_id=<uri>`；该网关不需要 cookie，但**不要**带 `credentials: include`（会触发 CORS 预检失败） |
| 文件名是「未知作者」 | 接口数据里 author.nickname 为空 | 正常回落，文件仍含唯一 ID 可区分 |
| Chrome 端点未就绪 | 端口被占/Chrome 启动失败 | 脚本自动换端口；查 stderr 日志 |
| 日志出现「端口 undefined」 | **端口探测 bug（已修）**：旧实现 `resolveP(tryPort(p+1))` 里 tryPort 非 async、返回 undefined——端口被占时把 undefined 当端口返回，Chrome 拿到 `--remote-debugging-port=undefined` 静默不开端口，最终只报「30 秒未就绪」 | 已修为共享模块 `scripts/port-scan.mjs`（显式循环 + 耗尽报明确错误 + 自测门禁）。若仍出现，设 `DOUYIN_DEBUG_PORT` 换起始端口 |
| detail 返回 "Blocked by..."（非 JSON） | **无头模式被抖音风控识别** | 脚本已内置 UA 伪装（HeadlessChrome→Chrome）后导航；
  实测 2026-11-29 加伪装后通过。若风控升级仍拦，加 `--show-browser` 有头重试 |
| 短链解析出 iesdouyin.com/share/ 页面 | 正常——手机分享重定向到移动分享页 | 脚本从最终 URL 提取 ID（实测通过） |

## 短链与分享文本

手机分享出来的文本形如：
`7.66 Kgx:/ 复制打开抖音... https://v.douyin.com/AbCdEfG/ 复制此链接...`

脚本处理顺序：
1. 正则提取第一个 URL
2. 已含 `/video/ID`、`/note/ID`、`?modal_id=ID` → 直接取 ID
3. 否则当短链：Node fetch 跟随重定向（移动端 UA），从最终 URL 取 ID
4. 仍取不到 → 从响应 HTML 里正则兜底 → 都失败则报错让用户发完整链接

## 命名与去重

- 文件名 `作者-唯一ID`；清洗规则：去掉符号（保留中日韩文与 `._-`），截 20 字
  （去符号、保留中日韩文、截 20 字），两套工具产物可互相去重
- 已存在同名文件默认跳过；`--force` 覆盖
- 图集为 `{name}-图N.png`；封面/音乐场景本技能未覆盖

## 边界

- 图集路径（`media_type === 2` 逐张下载）**未实测**——首次遇到真实图集时验证，
  失败先看 images 数组的 url_list 是否有值
- 直播、需登录的付费内容、私密作品：不支持
- 只发 1 个 detail 请求 + N 个媒体请求，不做批量；
  批量采集不在本技能范围内（一次一个链接）
- 浏览器窗口会短暂弹出（独立 profile），用完自动关闭；
  只按 PID 清理自己起的实例，绝不用 `/IM` 按映像名扫射用户的 Chrome
- 同 profile 残留实例会让下次启动静默失败——脚本用 pidfile + 进程名核验
  自动清理；若手动 `--keep-browser` 过，留意这一点
