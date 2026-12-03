# 风控升级与兜底梯子

经常使用本功能时的可持续性设计。原则：**不做对抗性签名逆向，不做高频批量**，
用分层兜底保证顺畅，用 CDP 接缝保证可升级。

## 为什么浏览器路径是最可持续的

抖音 web 端 detail 接口的风控依赖 a_bogus/X-Bogus 等请求签名，
签名由页面内运行的安全 SDK（sec-sdk）基于浏览器指纹现场计算。
**本技能在页面上下文里 fetch，请求会被抖音自己的 SDK 自动签名**——
这就是裸脚本被 "Blocked by" 拦截而本技能能过的原因。
跟随这个路线意味着签名算法升级时，只要页面还能正常访问，本技能就还能用。

## 风控三维度（社区共识 + 实测对照）

| 维度 | 触发条件 | 本技能现状 |
|---|---|---|
| IP 访问频率 | 单位时间请求过多 | 每次运行仅 1 个 detail 请求 + N 个媒体请求，串行 |
| 账号行为 | 登录账号异常操作 | 不涉及——独立匿名 profile，**不碰用户登录态** |
| 浏览器指纹/签名 | 指纹异常或签名缺失 | 真实 Chrome + 无头 UA 伪装 + AutomationControlled 关闭 |

触发后的表现（实测）：detail 返回 "Blocked by..." 非 JSON、空数据、或弹验证码。

## 兜底梯子（按升级顺序）

### L0 · 现状（已建成）

真实 Chrome 独立 profile + 无头 + UA 伪装 + `--disable-blink-features=AutomationControlled`
（`navigator.webdriver=false`）+ profile 复用 cookie（表现为回访者）+ 串行请求。

### L1 · 人工过验证（风控弹验证码时）

验证码需要真人交互。做法：

```bash
node ~/.agents/skills/social-media-video-download/scripts/download-douyin.mjs "<链接>" --show-browser --keep-browser
```

在弹出的窗口里手动过一次验证/滑动，然后 Ctrl+C 结束脚本
（浏览器留着，cookie 写进 profile）。**下一次正常运行即可过**——
cookie 复用让验证结果延续。这是零风险、可持续的兜底。

### L2 · 节奏调整（频率维度被盯上时）

- 拉大使用间隔，避免连续高频下载
- 换网络（IP 维度被标记时换网/换出口，由用户自行决定，脚本不内置代理）

### L3 · 指纹浏览器接入（指纹维度被盯上时的升级通道）

已内置 **CDP 接缝**：`.agents/.env` 加 `DOUYIN_CDP_URL=http://127.0.0.1:9222`
（或运行时 `--cdp <url>`），脚本即改为连接外部浏览器取数据——不再自己起浏览器、
不杀进程、UA 由外部浏览器自己管理。

任何支持 CDP 的浏览器都能接入。指纹浏览器实测结论（2026-11-29 调研）：

- **比特浏览器**：10 个环境永久免费，免费档含本地 API/CDP，约 $7/月起，中文支持
- **AdsPower**：2~5 个免费环境，内置 RPA + REST API
- 两者均通过本地 API 打开环境后暴露 CDP 端点，配成 `DOUYIN_CDP_URL` 即接入

选型与价格详情见来源：[比特浏览器对比文](https://www.bitbrowser.cn/blog/best-fingerprint-browser-tools-compare)、
[AdsPower vs 比特浏览器](https://woaichuhai.com/blog/adspower-vs-bitbrowser)。

**当前不需要装**——L0/L1 够用时别引入第三方依赖；升级触发器见下。

## 升级触发器（什么信号升级到哪层）

| 信号 | 动作 |
|---|---|
| 偶发 "Blocked by"，重试能过 | 停在 L0 |
| 连续多次 "Blocked by" / 弹验证码 | L1 人工过验证一次 |
| 过验证后仍频繁被拦 | L2 拉大间隔 |
| 长期被拦（指纹级封禁） | L3 接指纹浏览器 |

## 已证伪的兜底路径（不要重复调研）

2026-11-29 实测：

- **iesdouyin 分享页 HTML 解析**：页面是 SPA 壳（65KB 无内联数据），
  数据靠 XHR 加载，纯 HTML 解析拿不到播放地址
- **iteminfo 接口**（`iesdouyin.com/web/api/v2/aweme/iteminfo/`）：
  HTTP 200 但响应 0 字节，社区老接口已废

结论：不依赖浏览器渲染的免费数据通路目前不存在，
浏览器上下文（自动签名）就是最可靠的通路。

## 红线（可持续性的前提）

- **不碰用户登录态**：独立匿名 profile 与用户账号完全隔离，
  风控后果由匿名指纹承担，不影响用户账号
- **不做高频批量**：批量采集不在本技能范围；本技能单链接单次
- **不做签名逆向**：跟随页面 SDK 路线，不走 X-Bogus/a_bogus 逆向
  （那是 GitHub 上 f2/TikTokDownloader 等项目的高维护成本路线）
