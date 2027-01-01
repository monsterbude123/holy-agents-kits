# holy-agents-kits

> 40 个可直接加载的 Agent Skill。装完即生效：agent 读 SKILL.md 的 description 判断要不要加载，不需要注册。
> 一个命令装一个，或一次装多个。

```bash
npx holy-agents-kits list                    # 看有哪些
npx holy-agents-kits install jenkins-cli     # 装一个（默认 ~/.agents/skills）
```

## 技能一览

```mermaid
mindmap
  root((holy-agents-kits))
    analysis-codegraph
      符号定位与调用链
      改名 / 废弃的影响面
      陌生子系统摸底
    idea-backend
      IDEA 作为语义后端
      PSI 符号与调用链
      inspection 门禁含 P3C
      审查 → 修复流水线
      语言分册 多语言通用
      版本门禁 / 能力档位
      可溯源配置清单 逐条 verify
    vscode-backend
      VS Code 能力经 MCP 通道
      窗口外走 agent-lsp 直跑 LSP
      能力档位表 逐格实测
      代价与边界 写清窗口依赖
    git-selective-branch-sync
      三方合并保两侧改动
      不同步台账
      逐路径完整性核对
    git-conflict-craft
      merge 与 rebase 通用五步
      逐文件一次读全双方变更
      语义碰撞藏自动合并区
    jenkins-cli
      写 / 改 Jenkinsfile
      DooD 构建与部署
      GitLab 凭据与 webhook
      lint 校验与排障
    jenkins-controller
      控制器容器部署
      宿主 Jenkins 迁移
      nginx 切流与回滚
      全量体检
    fy-new-api-app-framework
      身份接入 OAuth / OIDC
      AI relay 与计费
      Next.js + Supabase + Vercel
      参考 demo 应用
    fy-newapi-cli
      用户 / 渠道 / Token 管理
      日志与服务器选项
      订阅套餐与 OAuth 应用
      无面板脚本化运维
    human-docs
      面向人的渐进披露
      图形与伪代码表达
      过程产物禁入
      agent 手记与时效分层
    knowledge-surface
      Markdown 库一眼全图
      canvas 树披露式明细
      关联边有据可查
      单文件离线交付
    doc-map-manager
      docs 目录结构化索引
      新鲜度反幻觉验证
      影响面分析
      语义检索可选增强
    skill-creator-v2
      Skill 骨架生成
      正文拆分 references
      规范校验
      触发率评测
    codebase-slimming
      全景摸底 五张账本
      三权分立 定唯一靶心
      剪断寄生 整包拔除
      门禁棘轮 只紧不松
    session-distiller
      会话历史蒸馏技能包
      错误路径诊断
      反向提示词
    session-memory-backfill
      历史会话回填记忆条目
      准入四问 分层落点
      写入回读闭环
    runtime-experience
      Kits自有可选能力与Event捕获
      RX-D默认关闭并显式启用
      Guard与项目接线待后续批次
    vibe-coding-standards
      规则四归宿
      体积红线与治理六步
      防上下文击穿
    website-helper-skill
      子域名发布 HTTPS
      DNS Nginx SSL 一条命令
      回滚上一版
    baidu-netdisk-mcp
      网盘本地盘点库
      目录体积 dirsize
      原生分片传输
      进度 续传 sha256
      重复隔离与分类重排
      反例驱动的避坑
    github-kownledge-helper
      仓库全量镜像
      索引与文档地图
      版本快照与知识沉淀
      CLI 查询与影响面
    github-issue-loop
      检测 res n res 0
      幂等修复闭环
      评论并关闭 issue
      新增提交增量审核
    generic-storage-sync
      驱动 SPI 抽象
      索引账本与快照
      两阶段提交协调
      生命周期淘汰清理
    media-study
      视频音频图片转可溯源笔记
      章节深挖抽关键帧
      kb-entry 标签与入库
      复用宿主媒体工具
    study-plan
      笔记按画像裁剪学习包
      原理深挖与术语速查
      题库验收标准前置清单
      不可溯源笔记打回
    win-shell-craft
      Windows 跑任务的工程坑
      stdin 挂死与限时
      正则引擎风味差异
      路径形态与转义
    gate-craft
      检查器假阴性优先
      截断视图禁删
      活实例探测
      文档口径纪律
    adversarial-design-review
      红队子代理逐条攻击
      裁决者不等于提出者
      盲区挖掘最高产出
      升版依赖清单防漂移
    pyramid-orchestration
      多票 DAG 波次同波零重叠
      固定角色团队复用与返工归属
      门禁收口与失败集合差分
    web-harvest
      网页原样搬回本机
      微信文章一等公民
      sidecar 契约与 zip 校验
      采集与学习解耦
    social-media-video-download
      链接直下免装插件
      抖音无头 Chrome / B站 yt-dlp
      作者文件夹 + sidecar 元数据
    everything-filesys-index
      健康闸门 exit 0 / exit 2
      DPAPI 凭据 明文不落盘
      查询解析与原始精度
      目录树用索引上报值
    kb-distill
      采集条目蒸馏成语料
      trafilatura 抽正文
      契约 frontmatter 溯源
      图集补全不丢图
    kb-rag
      段落级向量召回
      双分块按 doc_type 路由
      manifest 幂等增量
      入口层合并 docmap 关键词腿
    kb-mcp
      知识库 MCP 接口面
      三工具薄壳零状态
      驻留会话热查询
      路径逃逸防护
    kb-flow
      流水线统一入口
      采集蒸馏索引一键串
      两腿检索带溯源
      语料更新必重建索引
    my-hyperframes-video-skills
      教学片快路径 脚本到成片
      参考音色配音 说话人钉死
      字幕轨同源
      中文字体分片落地
      闸门过审再出片
      上游官方包 vendor 自包含
    jev-local-stack
      读出方式能不能接
      分布形状与阈值
      题型区分度
      校准与达标门槛
      换裁判流水线
    jev-usage
      工具选择表
      概率分布怎么读
      批量核验优先用工具
      浏览器取样的咬合时序
    uiux-topology-audit
      五维扫描
      可达性 BFS
      孤儿三分类
      临时入口单独审
      工具中立
```

| Skill | 解决什么 | 你会怎么说 |
|---|---|---|
| `analysis-codegraph` | 按符号与调用链查代码，一次调用拿到源码与影响面 | 「这个函数谁在调」「改这个字段会影响哪」 |
| `idea-backend` | 把本机 IDEA 当 agent 的多语言语义后端，分两段用：把项目接进 IDEA（按语言分册给版本门禁、项目侧清单、IDE 侧设置、模板，每条带真跑的 verify 与官方出处），用 IDEA 的语义能力干活（PSI 检索、inspection 门禁含阿里 P3C、审查到修复流水线、IDE 级重构与运行配置）。语言不是前提，档位才是：装上对应插件就能用这门语言，能到哪一档由能力矩阵判定并可探测 | 「用 IDEA 查这个符号」「按 P3C 审一遍」「这个仓怎么接进 IDEA」「tsconfig 改了 IDE 不生效」「社区版能不能跑 TS」 |
| `vscode-backend` | 把 VS Code 与语言服务器当 agent 的语义后端，多条腿并行用：借 VS Code 自己的能力（BifrostMCP 原生 MCP 通道）、借宿主聚合好的诊断与原生改名（vsc-lsp-mcp，给全项目问题清单与全局改名落盘）、不依赖窗口直跑 LSP（agent-lsp，给引用、影响面、改名）、直连语言服务器（仓内脚本，给抽方法落盘）。能力到哪一档以实测数字为准 | 「用 VS Code 查这个符号」「这个仓的引用有哪些」「这个仓有哪些问题」「改一个方法名全局一起改」「把这段抽成一个函数」「关掉 VS Code 还能查吗」 |
| `git-selective-branch-sync` | 两个分支差距大时只搬指定部分，保住目标分支已有改动 | 「把这个分支的功能并过来，文档不要」 |
| `git-conflict-craft` | git merge/rebase 冲突通用解算：溯源双方变更集意图→逐文件一次读全双方 diff→以文件为单位一次解完全部 hunk（不兼容按合并目标选边，禁 --abort）→跑自动检查→收尾提交/续 rebase；语义碰撞藏在自动合并区，逐文件通读才看得见 | 「合并冲突」「解冲突」「both modified」「rebase 卡住」 |
| `jenkins-cli` | 写/改/校验 Jenkinsfile，DooD 构建部署，接 GitLab | 「帮我写条流水线」「这个 Jenkinsfile 报错」 |
| `jenkins-controller` | 控制器容器的部署、迁移、切流、口令轮换、体检 | 「Jenkins 容器起不来」「切回宿主机」 |
| `fy-new-api-app-framework` | 用 new-api 做身份与 AI 网关，开发外部 Web 应用（含参考 demo） | 「用 new-api 做登录」「接 new-api 的计费和充值」 |
| `fy-newapi-cli` | 在终端运维 new-api：用户、渠道、Token、日志、套餐 | 「登进 new-api 看下渠道」「给它建个 API key」 |
| `human-docs` | 文档按读者分离：给人看的表达层 + 给 agent 的记忆层 | 「写份给人看的文档」「这笔记下个上下文就忘了」 |
| `knowledge-surface` | 把 Markdown 文档库变成一眼全图 + 披露式明细的可探索界面 | 「把这堆文档做成脑图」「给我个能钻进去的知识图谱」 |
| `doc-map-manager` | 给 docs/ 建结构化索引（SQLite + 链接图谱 + 新鲜度评分），agent 检索文档的唯一入口：grab/lookup/语义搜索（限 docs/ 项目文档；KB 语料语义检索走 kb-rag）+ 影响面分析 | 「文档索引」「这篇文档被谁引用」「改它影响哪些文档」「语义搜索文档」 |
| `skill-creator-v2` | 开发、拆分、校验、评测 Skill 本身 | 「写一个 skill」「SKILL.md 太长」 |
| `codebase-slimming` | 巨石代码库消肿与安全拔除：全景摸底五张账本 → 三权分立定靶心 → 剪断寄生 → 整包拔除 → 门禁棘轮，数万行真实净减 | 「代码库太臃肿」「老代码整包下线」「死代码排查」「代码分布摸底」 |
| `session-distiller` | 从完整会话历史蒸馏可验证、可复用的技能包，附错误路径诊断与反向提示词 | 「把这次会话提炼成 skill」「蒸馏会话」「诊断 agent 反复道歉」 |
| `session-memory-backfill` | 把已结束的历史会话提炼成长期记忆条目：准入四问筛选、项目/Agent/用户分层落点、写入记忆库并回读校验；运行时已捕获的会话改做质量校正 | 「提炼历史会话记忆」「回填记忆」「把以前的经验记进记忆库」 |
| `runtime-experience` | Kits 自有 Runtime Experience 可选能力：已实现默认关闭、由调用方显式启用的 Event capture；真实项目接线、Guard 与启用流程待后续批次 | 「Runtime Experience 现在有哪些能力」「Runtime Experience 的来源和许可」 |
| `vibe-coding-standards` | Vibe Coding 宪法：规则四归宿（通用铁律→AGENTS.md / 领域铁律→skill Constraints / 流程→skill / 机器可验证→门禁）、体积阶梯与容忍门禁（AGENTS.md 300 / SKILL.md 225 / Subagent 300，线内沉默、超线 warn 不阻断）、治理六步、存量 Rule 文件退役迁移 | 「写 AGENTS.md 怎么组织」「skill 最多多少行」「防上下文击穿」「规则治理」「AGENTS.md 太肥了」 |
| `website-helper-skill` | 本地网页或已有后端发布到子域名（HTTPS 自动证书），DNS / Nginx / SSL 一条命令走完；多台机器与多个主域拆成两个独立的池，部署前问用户选哪套 | 「发布上线」「部署子域名」「更新网站」「回滚上一版」 |
| `baidu-netdisk-mcp` | 盘点并整理百度网盘：目录树灌进本地 SQLite 后做体量汇总、md5 重复检测、路径深度检查，再执行隔离/重排/索引；传输走百度原生分片协议（进度/速度/断点续传/sha256 校验）；模型库按角色分类迁网盘（保留原结构、超限自动分卷） | 「网盘很乱」「网盘占了多少」「找重复文件」「整理网盘」「腾空间」「上传看不到进度」「大文件传到一半断了」「本地模型太多搬上云」 |
| `github-kownledge-helper` | 把 GitHub 仓库做成可检索的本地知识库：全量镜像 + 索引 + 文档地图，按需生成版本快照，沉淀讨论产出的知识；带 CLI 直接查仓、查索引、算影响面 | 「把这个仓的代码拉到本地」「这个仓有哪些文档」「这个改动会影响什么」「把这个仓的某个版本存下来」 |
| `github-issue-loop` | GitHub issue 幂等闭环：检测（res n/res 0）→ 逐 issue 修复→commit→push→评论并关闭→记账，并对上次基线以来的新增提交做增量审核（首次审最新 20 条）；脚本只做检测与记账两件机械事 | 「定时巡检 issue」「拉 issue 修复闭环」「幂等修 issue」「新增提交审核」 |
| `generic-storage-sync` | 通用异构存储同步引擎：驱动 SPI 抽象（本地/网盘/云盘各写一份即可接入）、索引账本、两阶段提交协调器、快照生命周期淘汰与安全清理；物理删除只有一个出口且需显式确认 | 「把这些东西同步到网盘」「同步失败了怎么续上」「旧快照什么时候能清」「接一个新介质怎么写驱动」 |
| `media-study` | 把一个媒体（视频/播客/音频/图片图集）加工成可溯源、可入库的图文笔记：转写+摸底+深挖抽帧 → `note.md`（kb-entry frontmatter、`[mm:ss]` 时间戳、tags）+ `transcript.md` + 关键帧，可选建索引入知识库；机械层复用宿主已有工具，不剪辑不渲染 | 「整理视频」「收录」「入库」「归档」「做笔记」「打标签」「这个视频讲了什么」「播客笔记」 |
| `study-plan` | 把一份可溯源笔记（media-study 产物）按学习者画像加工成结构化学习包 `study/`：导航、原理深挖、术语速查必产；概念迁移表、题库、动手验收标准、前置知识清单按画像裁剪；不可溯源的笔记打回不加工 | 「学」「消化」「教我」「面试」「上手」「学习计划」「出题」「验收标准」 |
| `win-shell-craft` | Windows/Git Bash/MSYS 环境跑 agent 任务的工程坑与铁律：stdin 管道挂死、路径形态互认、正则引擎风味、printf 与内联脚本转义、usage 切片联动——每条对应真实翻车案例 | 「后台跑测试卡住」「命令挂住」「grep 结果可疑」「脚本转义报错」「Windows 写检查器」 |
| `gate-craft` | 写检查器/门禁脚本与做代码审计的工程铁律：路径防逃逸真包含、截断视图禁删、活实例探测、selftest 契约、豁免标记双消费者、文档口径四反模式——假阴性比误报贵 | 「写检查器」「门禁脚本」「selftest」「代码审计」「路径防逃逸」「文档口径」 |
| `adversarial-design-review` | 设计方案/技能/文档的对抗式评审：派红队子代理逐条攻击（任务书工程化：放行禁令/攻击前置/盲区配额）、裁决表定案（裁决者≠提出者）、盲区挖掘；方案升版带依赖章节清单防编辑漂移，AI 评审链要异构 | 「评审架构方案」「方案定稿前审查」「派红队」「方案升版」「对抗评审」 |
| `pyramid-orchestration` | 金字塔子代理编排：长任务多票施工时主上下文只管 DAG 与门禁——契约先行、同波文件零重叠、固定角色团队复用与返工归属、门禁收口 + 失败集合差分判回归；随附 regression-diff.sh 固化脚本（三态退出码 + 双向自检） | 「把这个长任务拆开派工」「并行施工波次」「这是回归还是既存噪音」「多票编排」 |
| `kb-distill` | 采集条目蒸馏成 KB 语料：trafilatura 抽正文出 article.md（契约 frontmatter + archive_sha 溯源幂等），assets 随行，图片流文章自动补图集；只做格式归一，与学习解耦 | 「入库知识库」「蒸馏文章」「采集转markdown」「文章入库」 |
| `kb-rag` | KB 语料语义检索唯一权威（块级召回+标题导航）：双分块（article 按标题、transcript/study-note 按时间窗）、bge 起步可切模型、manifest 幂等增量；search 带 provenance，关键词腿内置（rapidfuzz），--nav 标题级导航 | 「知识库检索」「语义搜索」「kb搜索」「向量检索」 |
| `kb-mcp` | 知识库 MCP 接口面：kb_search / kb_fetch / kb_stats / kb_list / kb_status / kb_show 六工具薄壳，驻留会话热查询，路径逃逸防护；检索逻辑在 kb-rag、运营逻辑在 kb-flow | 「知识库 MCP」「注册知识库服务器」「kb-mcp」 |
| `kb-flow` | 知识库流水线编排：kb.mjs 一条命令串 采集→蒸馏→双索引→混合检索，流程纪律与全局配置契约的可见面；纯转发零业务逻辑 | 「知识库流水线」「入库知识库」「知识库检索」「重建索引」「跑一遍知识库」 |
| `web-harvest` | 网页采集存档：原站内容原样爬回本机（原始 HTML + 图片资产 + metadata sidecar + zip 包），微信公众号一等公民；只管采集，与学习解耦 | 「爬微信文章」「采集这个网页」「存档这个链接」「离线保存文章」 |
| `social-media-video-download` | 社媒视频下载采集：抖音/B站/百度链接直下（按作者分文件夹 + Civitai 式同名 .json 元数据 sidecar + 封面），抖音走独立无头 Chrome、B站复用 yt-dlp；只管下载与元数据采集，不做内容分析 | 「下载抖音」「下载B站」「下载百度视频」「b23.tv」「BV号」「无水印」「图集下载」「发链接给 Agent」 |
| `everything-filesys-index` | Everything 索引数据源层：健康闸门（服务可达/认证生效/体积可算/索引新鲜度/卷元数据，exit 0 放行、exit 2 阻塞）、DPAPI 凭据管理（明文永不落盘）、查询与解析封装（引号与前缀语义、原始精度累加）、目录树采集（节点体积用索引上报值）、索引新鲜度判定与进程/ini/DB 运维事实；零磁盘 IO 只读取数 | 「查某目录多大」「目录体积统计」「文件计数」「Everything 索引还能用吗」「索引是不是过期了」「Everything 认证失败」「改了 ini 不生效」「取大文件排行」 |
| `my-hyperframes-video-skills` | 用 HyperFrames（HTML 原生、确定性渲染）做视频，agent 全程可操作：教学片走「脚本→配音→字幕轨→合成→本地渲染出 MP4」快路径（配音走**参考音色法**：先合成一段锚点，每句都带这段锚点 + 精确转写，说话人由锚点钉死，不会「每句话换个人」），通用视频走内置的官方技能包；中文字体分片落地。上游官方技能包已 vendor 进技能内，装完自包含 | 「做教学视频」「出教学动画」「把这份讲稿做成视频」「做支片头」「做竖屏短视频」「做个图表动画视频」 |
| `jev-local-stack` | 决策模型（decision model / Jev 类判断引擎）的选型、接入与评测：读出方式能不能接（生成式 vs 首 token logprob vs 专用决策头）、分数分布形状能不能设阈值、题型区分度、思考模型怎么关、校准（ECE）与达标门槛、怎么换裁判、怎么接成 hook 守卫 | 「这模型能做判断吗」「判断结果可信吗」「怎么让判断准一点」「换裁判要做什么」「校准是什么意思」 |
| `jev-usage` | jev-local 判断工具的调用规约：每个工具何时用/何时不用、概率分布怎么读（读结论不够，要读分布）、哪些场景禁用；含「一堆声明 × 一堆证据」的批量核验形态（先用 MCP 工具层，客户端没连上才退到 HTTP 入口）与浏览器取样的咬合时序、取样侧硬边界 | 「这条声明有没有证据支撑」「这几个判断工具该用哪个」「概率 0.9 能当事实吗」「要核一批声明怎么批量」「浏览器取证要不要过 jev」 |
| `uiux-topology-audit` | UI/UX 交互树与业务流程的拓扑审计方法论：五维扫描（入站引用 / 可达性 BFS / 临时入口暴露 / 生产屏蔽 / 设计稿与生产差异），从用户主路径出发评估「能不能完成核心任务」；孤儿分绝对（有引用为 0）/ 软（有引用但走不到）/ 硬（无引用且走不到）三类分列，每维给数字与决策清单，不适用的维度显式声明跳过；工具中立，符号级检索走调用方指定的语义后端 | 「这套交互逻辑合理吗」「用户能走完这个流程吗」「哪些页面是孤儿」「临时入口在生产暴露吗」「改完断了哪些链」 |

KB 四件套互相边界：`web-harvest`/`media-study` 只管采集与学习笔记，`kb-distill` 只管网页条目→markdown 的格式归一，`kb-rag` 只管段落级向量检索（导航级归 doc-map-manager），`kb-mcp` 只是接口面不含逻辑；统一契约见 kb-distill 的 collection-entry-contract。

两个 Jenkins 技能互为边界：`jenkins-cli` 只管流水线，`jenkins-controller` 只管控制器本身，触发时不会互相抢。
两个 new-api 技能同样分工：`fy-new-api-app-framework` 管「在 new-api 外面写应用」，`fy-newapi-cli` 管「运维已经在跑的 new-api」。
治理边界：`vibe-coding-standards` 只治 agent 配置层（AGENTS.md / SKILL.md / 门禁）的规则归宿与瘦身，`human-docs` 管普通文档怎么写、agent 手记怎么记。
两个存储技能也是一对，但**零代码耦合**：`github-kownledge-helper` 只管仓库收录与知识沉淀，`generic-storage-sync` 只管介质上的快照与生命周期，跨技能调用只留命令指针（管家技能侧路径走 `$GSS` 变量，两种安装位置都对）。

## 安装

```bash
# 查看可安装的 skill
npx holy-agents-kits list

# 安装指定 skill（默认装到 ~/.agents/skills）
npx holy-agents-kits install jenkins-cli

# 一次装多个
npx holy-agents-kits install jenkins-cli jenkins-controller

# 装到当前项目，而不是用户目录
npx holy-agents-kits install jenkins-cli --dir .agents/skills

# 已存在时覆盖
npx holy-agents-kits install jenkins-cli --force
```

| 参数 | 作用 |
|---|---|
| `--dir <path>` | 安装目录，默认 `~/.agents/skills` |
| `--force` | 目标已存在时覆盖 |
| `list` | 列出全部 skill 与一句话说明 |
| `feedback` | 打印 issue 上报入口与必填信息 |

安装完即生效：agent 读取 `SKILL.md` 的 `description` 判断是否加载，不需要额外注册。安装时会在目标目录根下写入一份 `FEEDBACK.md`，让 agent 知道反馈该提到哪。

**技能只装这一处。** 项目里再放一份副本会让 agent 加载到旧版，遮蔽全局那份，所以项目内不留技能副本。

**卸载**：删除 `~/.agents/skills/<skill-name>` 目录即可。安装器不会写注册表，不会留残留。

## 四十个技能分别做什么
### jev-local-stack —— 决策模型的选型、接入与评测

判断引擎给的是**带校准概率的类型化答案**。这个技能讲三件事：**怎么选一个能接的**（读出方式 / 分布形状 / 题型区分度 / 思考开关）、**怎么用才算高效**（三步自检、三个高频动作的正确顺序）、**达到什么标准才敢让它上生产**（门禁与判断的门槛、命中/误拦/漏放三张数）。

关键判据一句话：**同一批评测题上，它的概率分布能不能支撑你要的阈值**——准确率高但分布糊的模型做不了门禁，分布漂亮但准确率低的模型做不了判断。

细节对比与数据 → `skills/jev-local-stack/references/`。

### jev-usage —— 判断工具的调用规约

上一个技能讲「怎么选一个能接的判断引擎」，这个技能讲**「接上之后怎么用才算数」**：每个工具何时用/何时不用、概率分布怎么读、哪些场景根本不该问它。

关键纪律一句话：**验证与门禁类判断，即使答案「看起来明显」也必须调工具**——工具提建议，你执行策略；高置信 + 说不出它凭什么知道 = 危险信号。

附带两套现成打法：「一堆声明 × 一堆证据」优先用 MCP 工具层一次批量核完（客户端没连上才退到 HTTP 入口，附驱动脚本）；浏览器只取样、jev 只判断的咬合时序与取样侧硬边界。

规约正文 → `skills/jev-usage/SKILL.md`；实测与踩坑 → `skills/jev-usage/references/`。

### analysis-codegraph —— 按符号查代码

**做什么**：一次查询返回按文件分组的源码、调用关系与影响面；定位符号、追调用链、评估改名/删除的波及范围。

**边界**：git 历史、文档、配置文件和字面量搜索不走它。

### idea-backend —— 把本机 IDEA 当 agent 的多语言语义后端

**做什么**：两段式——配置侧：按语言分册给出可执行接入清单，每条带真跑的 `verify` 与官方出处；运行侧：经 IDEA 的两个 MCP server 做 PSI 检索、inspection 检视（含阿里 P3C）、「审查 → 修复」流水线。语言不是前提，档位才是：装上对应插件就能用，能到哪一档由能力矩阵判定并可探测。

**边界**：语言插件社区版装不了的要换 Ultimate/WebStorm 等对应产品；门禁是每个插件一行，不是每门语言一行；机器事实写本地 `config.json`（不入库）。旧版 `idea-ts-setup` 已并入为 TS 语言分册，装过旧版的机器删旧目录重装本技能。

### git-selective-branch-sync —— 只搬该搬的那部分

**做什么**：三方合并保住目标分支既有改动；不迁的部分进台账可核对；迁移后逐路径比对证明「该迁的迁了、不该迁的没动」。

**边界**：跨仓库搬运不适用。

### git-conflict-craft —— merge/rebase 冲突通用解算

**做什么**：溯源双方变更集意图（提交信息/PR/issue）→ 逐文件一次读全双方变更 diff → 以文件为单位一次解完全部冲突 hunk（不兼容按本次合并的目标选边并记录取舍，不发明新行为，禁 `--abort`）→ 跑项目自动检查修复合并破坏 → 暂存提交/续 rebase 收尾。冲突 marker 只标文本碰撞，语义碰撞藏在自动合并成功的区域——用 `merge-tree` 预演 + 两侧 hunk 同函数判定落成可执行核对，另查迁移/版本号撞号、甄别环境假失败（CRLF/缺 CGO/runner 崩溃）、回扫失真引用；实测案例见 references/real-cases.md。

**边界**：只处理进行中的合并冲突；分支策略、提交规范、发布流程不在职责内。

### jenkins-cli —— 流水线怎么写

**做什么**：让 agent 产出结构完整、能过 lint 的 Jenkinsfile；判断 lint 告警该不该修；按症状定位流水线故障。

**边界**：控制器容器本身的问题不归它管；K8s、云厂商托管 Jenkins、插件开发不在范围内。

### jenkins-controller —— 控制器容器的生命周期

**做什么**：五个阶段（prepare / migrate / deploy / switch / finalize）可单独重跑；每次判断都落到真实断言：容器 healthy、匿名 403、登录 200、上游指向新端口。

**边界**：写流水线、改 Jenkinsfile 用 `jenkins-cli`。

### fy-new-api-app-framework —— 用 new-api 做身份与 AI 网关

**做什么**：产出一套可运行的外部 Web 应用：new-api 登录（OAuth 2.0 / OIDC）、AI relay 调用、配额与计费，附 Next.js + Supabase + Vercel 参考 demo。

**边界**：new-api 自身的后台功能不在这里改；默认栈只是默认值，不是强制项。

### fy-newapi-cli —— new-api 的终端运维

**做什么**：一条命令管理运行中的 new-api：用户、渠道、API Token、日志、服务器选项、订阅套餐、OAuth 应用；也能给 agent 建 API key。

**边界**：不改 new-api 源码，不直接碰数据库。

### human-docs —— 文档按读者分离

**做什么**：文档分两层：面向人的表达层（渐进披露、图形与伪代码、过程产物禁入、单一事实来源）与面向 agent 的记忆层（DAG 任务表、分层索引地图、时效分层与「用完即焚」）；落地附机器自检清单——禁词扫描靠脚本不靠自觉。

**边界**：不管文档内容正确性，也不替项目决定文档放哪；管的是表达方式与记忆结构。

### knowledge-surface —— 文档库变成一眼全图的可探索界面

**做什么**：一条命令把 Markdown 目录构建成单文件 HTML（双击即开）：canvas 树、hover 摘要、点开全文；关联边只由共享概念词推出；自带构建自检（摘要缺失、孤儿节点必须为 0）。

**边界**：只管「结构 → 图 → 披露」的呈现；语料超 800 节点要按组拆多张图。

### vscode-backend —— 把 VS Code 与语言服务器当语义后端

**做什么**：两条腿并行：窗口开着借 VS Code 自身能力（BifrostMCP 原生通道），窗口关着直跑 LSP（agent-lsp：引用/诊断/影响面/改名）；全项目问题清单与抽方法落盘走扩展与仓内脚本。能力按 L0-L5 档位逐格实测，数字可对账。

**边界**：窗口腿的诊断与改名两个工具在扩展 0.0.14 实测是坏的；全项目批检视是协议级缺口（LSP 无 scope 参数）。

### skill-creator-v2 —— 技能本身的开发与评测

**做什么**：生成技能骨架（`--runtime` 三选一、`--source` 指定反馈来源）；超长正文拆到 `references/` 原处留指针；规范校验（行数、frontmatter、引用完整性、密钥泄漏）；按反馈迭代 description。

**边界**：不生产业务技能的内容，只提供生产技能的方法。

### codebase-slimming —— 巨石代码库消肿与安全拔除

**做什么**：五张全景账本摸底 → 三权分立锁定唯一拔除靶心 → 新端建自包含组件剪断寄生 → 老地层整包物理拔除 → 增量门禁棘轮锁死，数万行真实净减。

**边界**：只管巨石治理主线，不做单模块小型重构与性能优化；语义判定委托 `vscode-backend`；比例数字仅作量级先验。

### session-distiller —— 会话蒸馏成技能包

**做什么**：从完整会话历史蒸馏出可验证、可复用、非空泛的技能包（SKILL.md + references + templates）；附错误路径诊断（反复道歉 → 反向提示词）与输入端情绪中性化。

### session-memory-backfill —— 历史会话回填记忆条目

**做什么**：把已结束的历史会话提炼成长期记忆条目——准入四问筛选（附排除清单与隐私红线）、分层落点（项目 AGENTS.md / Agent 记忆 / 用户记忆）、写入并回读校验；运行时已捕获的会话不重复提炼，改做质量校正。与 session-distiller 分工：技能包归蒸馏，记忆条目归本技能。

### runtime-experience —— Runtime Experience 与事件捕获

**做什么**：登记由 Kits 持有的可选 Runtime Experience 能力，并提供默认关闭、调用方显式启用的 Event capture。真实项目 hook 与启用流程、Guard 和晋升仍待后续批次。

**所有者已裁定**：Guard 需人工批准后才能转为阻断；Guard 自身失败时统一 fail-open；项目身份与数据隔离由该能力负责并按项目本地生成、验证。这些决定留待后续批次实现。

### vibe-coding-standards —— Vibe Coding 宪法与规则治理

**做什么**：规则四归宿（通用铁律→AGENTS.md / 领域铁律→skill Constraints / 流程→skill 主体 / 机器可验证→门禁脚本）+ 体积阶梯与容忍门禁（线内沉默、超线 warn 不阻断）+ 治理六步（盘点→立法→模板化→下沉→复核→记账）+ 存量 Rule 文件退役迁移。

**边界**：只治 agent 配置层（AGENTS.md / SKILL.md / 门禁）；代码规范归项目自己的技能。门禁脚本由技能内 `templates/` 生成，落到项目里再按项目路径改。

### baidu-netdisk-mcp —— 百度网盘的盘点与治理

**做什么**：网盘目录树灌进本地 SQLite，体量汇总/md5 重复/路径深度全是本地查询，不再反复打接口；治理走「隔离 → 重排 → 索引」三步全是服务端 move、可逆。传输走百度原生分片协议（进度/ETA/服务端驱动断点续传/sha256 端到端校验）；哈希两级：片级标准 md5 对齐协议，文件级 sha256 记自己的账；模型库可按角色分类（llm/diffusion/vae/lora/…）+ 保留原结构迁到网盘，超单文件上限自动分卷；自带 33 个反例避坑清单。

**边界**：网盘返回的 md5 是闭源变种，只当身份标识不参与本地校验；盘点器/移动器/传输层零依赖；模型权重已熵编码，压缩省不了空间，价值在「一个模型一个包 + manifest + 可还原」。

### website-helper-skill —— 子域名发布

**做什么**：自带 publish CLI，本地网页或已有后端发布到子域名（HTTPS 自动证书），DNS / Nginx / SSL 一条命令；多台机器与多个主域拆成两个独立的池，部署前列出可选套名停下让用户选，不猜。Nginx/SSL 由别的体系管时，`scripts/dns-add.py` 只改 DNS 解析记录（幂等、逐把钥匙做域级权限自证），不动 Nginx 与证书。

**边界**：凭据只从仓库根 `.agents/.env` 与 `~/.publish/config.yaml` 读取，绝不回显。

### doc-map-manager —— 文档结构化索引与新鲜度验证

**做什么**：为 docs/ 建 SQLite 索引（标题/行号/面包屑 + 链接图谱 + 标签 + 新鲜度评分）；`--grab`/`--lookup` 毫秒级取正文、`--impact` 影响面分析、`--detect-changes` 找需同步的关联文档、`--tag` 按标签检索；语义检索可选增强，缺失自动降级标准库。

**边界**：只管「建索引 + 查询 + 新鲜度/影响面」；可视化全图走 `knowledge-surface`，代码符号图走 `analysis-codegraph`；索引库 SQLite 禁止直接 Read，必须走 `query-index.py`。

### github-kownledge-helper —— 本地 GitHub 仓库管家

> **拼写说明**：`kownledge` 是历史拼写，目录名与安装名都用它，**不要**修正为 `knowledge`：改名会断已装用户的安装路径。见到保持原样。

**做什么**：把第三方仓库收录成可检索的本地知识库：完整克隆、同步顶层文档、建索引与文档地图、原子维护 `manifest.json` 唯一事实源；`query` 走本地 git 实测回答 commit/tag/版本号问题并附新鲜度标注；`sync-to` 镜像到任意绝对路径。

**边界**：只读追踪，绝不改第三方仓库源码；本机路径一律走项目根 `.agents/.env`；`repos/`、`docs/`、`manifest.json` 是使用者项目的数据，不随技能分发。

### github-issue-loop —— GitHub issue 幂等闭环 + 新增提交审核

**做什么**：把一个仓库的 open issues 从「检测」跑到「修完关掉」：检测脚本输出 `res n`/`res 0`（processed 记账幂等），逐 issue 修复→commit→push→评论并关闭→`--mark-done` 记账；再对 `last-reviewed-commit.txt` 基线以来的新增提交做增量审核（首次审最新 20 条），报告落 `review-reports/`。

**边界**：只管 GitHub（GitLab 仓走 gitlab-issue-fix-loop）；脚本只做检测与记账两件机械事，修复、push、关 issue 是流程判断；发版归 kit-release 且须用户确认收敛。

### generic-storage-sync —— 通用异构存储同步

**做什么**：介质透明的快照引擎：`pack`（git bundle + SHA-256）→ `push` 两阶段提交到介质 → `pull` 还原；索引账本记每仓当前版本，`diff` 出漂移清单，`prune`/`clean-trash` 淘汰与回收；新介质按驱动 SPI 继承 `BaseDriver` 跑合规套件即接入。

**边界**：**物理删除只有一个出口**（`clean-trash --yes` 且冷却期满），其余一律软删除进 `.trash/`；`prune`/`clean-trash` 默认 dry-run。第三方网盘驱动必须跑通合规套件。

### media-study —— 媒体 → 笔记 + 标签 + 入库（视频/播客/音频/图片图集）

**做什么**：转写+摸底+逐章深挖抽帧 → `note.md`（kb-entry frontmatter、`[mm:ss]` 时间戳、tags）+ `transcript.md` + 关键帧；时间戳按「画面编号卡/烧录字幕 > 转写时间轴」取；交付前跑自检（note-only 自动降级）；建索引后按标签可检索。**不问学习者画像**——入库归档是无状态沉淀。

**边界**：机械层复用宿主已有媒体工具，既无 ASR 又无字幕文件才停下；不做剪辑渲染；**不做定制学习**——走 study-plan。

### study-plan —— 笔记 → 学习计划（按画像裁剪学习包）

**做什么**：输入可溯源笔记，按学习者画像三问裁剪产出 `study/` 学习包——导航、原理深挖、术语速查必产；迁移表、题库、验收标准、前置清单按画像选配。不可溯源的笔记打回补锚，不加工。

**边界**：输入是**笔记而非媒体**；笔记太薄时明说「学习包质量受笔记质量上限约束」；学习目标没说必问。

### win-shell-craft —— Windows/MSYS 环境跑 agent 任务的工程坑

**做什么**：可判定的环境铁律与反例对照——后台跑链喂 EOF 加限时；正则扫描不信机器 grep；含 `\` 的脚本落成文件；printf 数据走 `%s`；原生 git 走 cygpath 真实路径；`$0` 先绝对化；usage 切片联动。

**边界**：只覆盖 Windows/Git Bash/MSYS/PowerShell 环境差异层；业务域的坑在各域技能自己的 references 里。

### gate-craft —— 检查器/门禁脚本与代码审计的工程铁律

**做什么**：检查器可信度 = 假阴性率，铁律全由此推出——路径防逃逸真包含；截断视图禁删；活实例探测；lookbehind 承重墙 + 阴性样本集；外部命令逐条查退出码；selftest 契约；豁免标记双消费者；文档口径四反模式（权威表滞后/fix 禁 docs-only/合并回潮/工具面不同步）。

**边界**：管检查器与审计工程纪律；规则立法流程归 vibe-coding-standards，文档读者口径归 human-docs，会话蒸馏归 session-distiller。

### adversarial-design-review —— 设计方案/技能/文档的对抗式评审

**做什么**：派红队子代理对设计方案/技能/文档逐条攻击——任务书工程化三件套（宁可推翻不可放行 / 每条先论证最强反方再裁决 / 盲区硬性配额 ≥2）；裁决表定案（裁决者 ≠ 提出者、行数 = 意见条数）；方案升版必带依赖章节清单（字段级也触发）+ 双向 grep 防编辑漂移；AI 评审链要异构（同模型收敛 ≠ 稳）。

**用法**：说「评审这个方案」「方案定稿前过一遍红队」「方案升版了」，agent 填任务书派对抗子代理，回收裁决表逐条处置，定稿前跑独立工具评审。

**边界**：审的是方案/文档，不是代码实现（方案-实现漂移归代码审查）；不质询用户需求本身；规则落盘决策归 vibe-coding-standards。

### pyramid-orchestration —— 金字塔子代理编排

**做什么**：长任务多票施工时主上下文只管 DAG 与门禁——契约先行（派工前定死共享 API 签名/文件清单）、同波并行文件零重叠（附 brief 清单互斥自检命令）、固定角色团队（一个方向一个常驻子代理，返工回原执行者）、末波门禁收口（typecheck/lint/test/失败集合差分四类清单）、批量验证 ≤2 轮。随附 `scripts/regression-diff.sh`：把失败集合差分固化为三态退出码脚本、带双向自检——本技能唯一可机械执行能力。

**边界**：管 `mm-gsd-exec`（单票施工）与 `mm-gsd-verify`（独立验收）之间的派活与波次编排；gaps_found 闭环机制与轮次预算住在 mm-gsd-verify 侧并由那边机器判定，本技能不重复实现；并发上限归宿主 harness 层规定，本技能不设上限；三五张独立小票走轻路径，不起全套仪式。

### kb-distill —— 采集条目蒸馏成 KB 语料

**做什么**：读 web-harvest 采集条目 → trafilatura 抽正文出 `article.md`（契约 frontmatter + archive_sha 溯源幂等）→ assets 随行、图片引用重写为本地路径；图片流文章自动补图集节。增量扫描有界。

**边界**：只做格式归一，不做摘要/学习蒸馏；KB 是派生层，随时可用采集 zip 全量重建。

### kb-rag —— KB 语料段落级向量检索

**做什么**：按 doc_type 分块嵌入 ChromaDB（article 按标题层级、transcript/study-note 按时间窗、chunk 带时间戳可回跳）；manifest 幂等增量、自动清理失效条目；search 带 provenance，`--with-docmap` 入口层合并关键词腿。

**边界**：只做段落级召回，导航/新鲜度/影响面归 doc-map-manager；不自建 BM25；换 embedding 模型 = 全量重建。

### kb-mcp —— 知识库 MCP 接口面

**做什么**：stdio MCP 服务器暴露六工具（kb_search / kb_fetch / kb_stats / kb_list / kb_status / kb_show），薄壳零状态转发兄弟技能 kb-rag；`--serve` 驻留会话热查询。

**边界**：只做接口面不含检索逻辑；MCP 不自动建索引——语料更新后先跑 kb-rag 的 ingest。

### kb-flow —— 知识库流水线编排

**做什么**：`node scripts/kb.mjs <命令>` 统一入口（harvest / distill / index / search / nav / status / list / show / related / verify / doctor / remove / config / sync），失败即中止并透传退出码；纯转发零业务逻辑，配置走用户级环境变量。

**边界**：各阶段逻辑全在兄弟技能；语料有任何更新必先 index（幂等）；数据放置表/配置契约/MCP 注册 → `references/pipeline-map.md`。

### web-harvest —— 网页采集存档

**做什么**：给一个 URL 把原站内容原样爬回本机「Web 采集」文件夹：来源/日期_标题组织 + metadata sidecar + zip 包（PK 魔数校验）；微信公众号一等公民；stdout 一行 JSON 契约。

**边界**：只管采集，学习/摘要/markdown 转换归学习技能，两边不耦合；JS 渲染页需先经浏览器拿到渲染后完整 HTML。

### social-media-video-download —— 社媒视频下载采集

**做什么**：给一个抖音/B站/百度视频链接（短链、完整链接、BV/av 号、含 emoji 的分享文本、百度 vsearch 聚合页均可）直接下载到配置目录：按作者分文件夹 + Civitai 式同名 `.json` 元数据 sidecar（作者/标题/标签/原链/时长/大小/SHA-256）+ 同名封面；不装浏览器扩展、不碰用户日常浏览器会话。stdout 一行 JSON 契约。

**边界**：只管下载与元数据采集，内容分析与学习加工归学习技能；B站高画质需用户手动导出 cookies（永不自动读浏览器登录态）；抖音风控兜底靠人工过验证与外部 CDP 接缝，不做批量。

### everything-filesys-index —— Everything 索引数据源层

**做什么**：把 Everything 的 HTTP 索引变成可编程的只读数据源：健康闸门（服务可达 / 认证生效 / 目录体积可算 / 索引新鲜度 / 卷元数据，exit 0 放行、exit 2 阻塞）、DPAPI 凭据管理（明文永不落盘、永不进 argv）、查询与解析封装（引号与前缀语义、尾反斜杠严格前缀、原始精度累加不做逐项舍入）、目录树采集（节点体积用索引上报值，不用子目录求和）、索引新鲜度判定与 Everything 进程 / ini / DB 运维事实。零磁盘 IO。

**边界**：只管只读取数与只读运维事实 —— 清理分级、报告渲染、基线管理、增量归因归上层编排技能；索引不可用时**阻塞上报**，绝不降级到递归扫描。
### my-hyperframes-video-skills —— 用 HyperFrames 做视频

**做什么**：两条路。**教学片快路径**：教学脚本（一句一个知识点，同时给念白与画面要点）→ 配音（**参考音色法**：先合成一段锚点，每句都带这段锚点 + 精确转写，说话人由锚点钉死，不再「每句话换个人」；时长仍逐句得出，字幕天然帧级对齐）→ 生成三子合成工程 → 落中文字体分片 → 过闸门 → 本地渲染出 MP4。**通用视频**（片头 / 竖屏 / 图表动画 / 照现有视频复刻）：走 vendor 进来的官方技能包，自己写 `index.html` + `compositions/`，再用同一套 `check` / `render` 收尾。渲染引擎是 HTML 原生的 HyperFrames——同一份输入永远出同一帧，可进 CI。

**边界**：只管「脚本 → 成片」这条流水线的编排（脚本拆分、配音、字幕时间轴、中文字体落地、成片验收）；转场/图表/素材等通用视觉能力归 vendor 的官方包，不重造。上游官方包是**只读**副本——上游有错去上游提 issue，不在本机改副本。

### uiux-topology-audit —— UI/UX 交互树拓扑审计

**做什么**：五维扫描（入站引用 / 可达性 BFS / 临时入口暴露 / 生产屏蔽 / 设计稿与生产差异）评估交互树与业务流程的可达性：从用户主路径出发走完整交互链，把孤儿分绝对（有引用为 0）/ 软（有引用但走不到）/ 硬（无引用且走不到）三类分列；每维给数字与决策清单，用户点名关注的那类单独成章，不适用的维度显式声明跳过。工具中立：符号级检索走调用方指定的语义后端。

**边界**：纯方法论，不绑定任何具体工具、不含任何项目内容；项目侧的页面清单、临时入口名、启发式映射表与扫描脚本归项目自己的 skill。

## 仓库结构

```
holy-agents-kits/
├── skills/
│   ├── analysis-codegraph/         SKILL.md + references/
│   ├── idea-backend/               SKILL.md + references/（含 langs/<语言> 分册）+ scripts/（含 langs/<语言>）+ templates/
│   ├── vscode-backend/             SKILL.md + references/（含 measurements/）+ scripts/
│   ├── git-selective-branch-sync/  SKILL.md + references/ + scripts/
│   ├── git-conflict-craft/         SKILL.md
│   ├── jenkins-cli/                SKILL.md + references/ + scripts/
│   ├── jenkins-controller/         SKILL.md + references/ + scripts/
│   ├── fy-new-api-app-framework/   SKILL.md + references/（含参考 demo）+ scripts/
│   ├── fy-newapi-cli/              SKILL.md
│   ├── human-docs/                 SKILL.md + references/
│   ├── knowledge-surface/          SKILL.md + references/ + scripts/ + assets/
│   ├── doc-map-manager/            SKILL.md + references/ + scripts/
│   ├── skill-creator-v2/           SKILL.md + references/ + scripts/ + assets/templates/
│   ├── codebase-slimming/          SKILL.md + references/（含实证案例库）
│   ├── session-distiller/          SKILL.md + references/ + scripts/ + templates/ + examples/
│   ├── session-memory-backfill/    SKILL.md + references/ + scripts/ + drafts/
│   ├── runtime-experience/         SKILL.md + references/provenance.md + LICENSE
│   ├── vibe-coding-standards/      SKILL.md + references/ + scripts/ + templates/
│   ├── website-helper-skill/       SKILL.md + publish CLI + scripts/ + tests/ + references/
│   ├── baidu-netdisk-mcp/          SKILL.md + references/ + scripts/（网盘点库 + 移动器 + 传输层）
│   ├── github-kownledge-helper/    SKILL.md + references/ + scripts/（CLI + 库 + 命令 + 测试）
│   ├── github-issue-loop/          SKILL.md + references/ + scripts/（检测记账 + 测试）
│   ├── generic-storage-sync/       SKILL.md + references/ + SPEC.md + scripts/（驱动 + 协调器 + 生命周期 + CLI）
│   ├── web-harvest/                SKILL.md + references/ + scripts/（含 test/）+ .env.example
│   ├── media-study/                SKILL.md + references/（工具对照 + 笔记格式 + frontmatter 模板）+ scripts/（产物自检）
│   ├── study-plan/                 SKILL.md + references/（学习包规范）
│   ├── win-shell-craft/            SKILL.md + references/（环境坑案例集）
│   ├── gate-craft/                 SKILL.md + references/（审计翻车案例集）
│   ├── adversarial-design-review/  SKILL.md + references/（红队任务书模板）
│   ├── pyramid-orchestration/      SKILL.md + references/ + scripts/（regression-diff.sh + 自检）
│   ├── kb-distill/                 SKILL.md + references/ + scripts/ + tests/ + .env.example
│   ├── kb-rag/                     SKILL.md + references/ + scripts/ + tests/ + .env.example
│   ├── kb-mcp/                     SKILL.md + references/ + scripts/kb_mcp.py + .env.example
│   ├── social-media-video-download/ SKILL.md + references/（平台排错与风控兜底）+ scripts/（路由 + 三平台 + 端口自测）
│   ├── everything-filesys-index/   SKILL.md + references/ + scripts/（含 lib/ + test/）+ .env.example
│   ├── kb-flow/                    SKILL.md + references/（流水线全景）+ scripts/kb.mjs + test/
│   ├── my-hyperframes-video-skills/ SKILL.md + references/ + scripts/ + assets/（模板）+ vendor/（上游官方包只读副本 + 清单）
│   ├── jev-local-stack/            SKILL.md + references/ + scripts/（9 个：launcher/shim/probe/hooks/门禁基准）+ .env.example
│   ├── jev-usage/                  SKILL.md + references/（批量核验与浏览器咬合的实测踩坑）+ scripts/（批量核验驱动 + 自检）
│   ├── uiux-topology-audit/        SKILL.md + references/（五维算法 + 维度路由）
├── bin/cli.js                      安装器（零依赖）
├── FEEDBACK.md                     issue 上报入口与必填信息
└── package.json
```

## 反馈

技能由 agent 直接执行，写错、缺步骤、命令跑不通，直接开 issue，不用先问维护者：

```bash
# 打开 issue 页
https://github.com/monsterbude123/holy-agents-kits/issues/new

# 或者让安装器把入口和必填项打出来
npx holy-agents-kits feedback
```

这个入口跟着技能走：每个 `SKILL.md` 末尾自带它（自产技能走 skill-creator-v2 的 `scaffold --source` 写自己的来源），安装器装完打印入口并写 `FEEDBACK.md`，`list`/`feedback` 命令也会打印。

标题前缀写技能名（如 `[git-selective-branch-sync]`），跨技能问题写 `[kit]`。正文写清：哪份文件、任务原话、实际报错原文、期望结果、环境。不要贴凭据、token、内网地址或私有代码。

完整说明见 [FEEDBACK.md](FEEDBACK.md)。

## 前提与边界

缺环境先扫这张表：缺了对应环境，多数技能会降级或停下。各技能自己的行为边界（不做什么、什么情况例外）在上一节逐个技能写明。

| 技能 | 需要什么 |
|---|---|
| `jenkins-cli` · `jenkins-controller` | Docker、SSH 可达的服务器、`<服务器IP>/jenkins` 部署包（两级布局 `<服务器IP>/<应用名>`） |
| `fy-new-api-app-framework` · `fy-newapi-cli` | 一个已部署好的 new-api 实例；CLI 另需一条 `nap_` 开头的个人访问令牌；参考 demo 另需 Node.js、Supabase 与 Vercel 账号 |
| `analysis-codegraph` | 目标仓库已装 codegraph 并建好索引（`.codegraph/`）；没有索引时走技能内的降级路径 |
| `idea-backend` | 本机 IDEA 2026.2.5（社区版）与 MCP server；用什么语言还要装对应插件（社区版装不了的要换 Ultimate/WebStorm 等对应产品）；机器事实由技能内 `setup-env.sh` 写本地 `config.json`（不入库、不分发），没有 IDEA 时只能读 `references/` |
| `vscode-backend` | 本机 VS Code（BifrostMCP 扩展 + `CJL.lsp-mcp` 扩展）与语言服务器（agent-lsp + typescript-language-server + TypeScript 5.x）；`.mcp.json` 由安装脚本生成；机器事实写本地 `config.json`（不入库） |
| `git-selective-branch-sync` | 同一个 git 仓库内的两个分支；跨仓库搬运不适用 |
| `skill-creator-v2` | 触发率评测脚本依赖 `claude` CLI；本机没有时走人工跑用例的降级路径 |
| `doc-map-manager` | Python ≥ 3.9（精确查询仅标准库，语义检索为可选增强依赖） |
| `knowledge-surface` | Node ≥ 18；`--echarts` 指定本地 `echarts.min.js` 则产物离线自包含，不给则走 CDN（需联网打开） |
| `github-kownledge-helper` | Node ≥ 22（零构建、零 npm 依赖，只用内置模块）与 git；机器事实一律读项目根 `.agents/.env`（真实 .env 不入库）；`repos/` `docs/` `manifest.json` 是使用者项目的数据，不随技能分发 |
| `github-issue-loop` | Node ≥ 20.12（零依赖）；公开仓匿名检测，私有仓/提限额配 `GITHUB_TOKEN`；评论/关 issue 需 gh CLI 登录或 token |
| `generic-storage-sync` | Node ≥ 18 与可写的缓冲盘；介质端点、保留策略、TTL 全部走项目根 `.agents/.env`；第三方网盘驱动须跑通技能自带合规套件 |
| `website-helper-skill` | 一台可部署的服务器与可控 DNS 的域名（HTTPS 证书自动申请）；凭据只从仓库根 `.agents/.env` 读取，绝不回显 |
| `web-harvest` | 本机 Node（采集脚本零 npm 依赖，自带单元测试）；JS 渲染页需先经浏览器拿到渲染后完整 HTML |
| `social-media-video-download` | Node ≥ 22（脚本用全局 WebSocket）；抖音路线需本机 Chrome/Chromium（自动探测 Windows/macOS/Linux）；B站路线需 yt-dlp 与 ffmpeg（DASH 音视频合流） |
| `everything-filesys-index` | Windows + Node ≥ 20.12（零依赖）；需装 Everything 并开启 HTTP 服务（默认端口 12380，可用 `EV_HOST`/`EV_PORT` 覆盖）；卷容量用 `fs.statfsSync` 读卷元数据，不枚举文件；开了 HTTP 用户名/密码时用 `auth.mjs --set` 写 DPAPI 凭据（明文永不落盘） |
| `media-study` | 宿主已有的媒体工具（video-agent-kit / video2code / 多模态 ASR / OCR / ffmpeg 降级）；既无 ASR 又无字幕文件时才停下报告 |
| `kb-distill` · `kb-rag` · `kb-mcp` | Python 环境（`uv run`）；`kb-rag` 与 `kb-mcp` 的检索子进程需装 chromadb 与 sentence-transformers |
| `human-docs` · `codebase-slimming` · `session-distiller` · `vibe-coding-standards` · `study-plan` · `win-shell-craft` · `gate-craft` · `adversarial-design-review` · `pyramid-orchestration` · `uiux-topology-audit` | 纯方法论/自带脚本技能；死引用/文档底线门禁的脚本模板随 `vibe-coding-standards` 分发，落到项目里再按项目路径改；`codebase-slimming` 的语义判定委托 `vscode-backend`；`uiux-topology-audit` 工具中立，符号级检索由调用方指定语义后端 |

缺环境时，多数技能仍可先读各自 `references/` 里的做法与排障表；`idea-backend` 没有 IDEA 时同样只能走这条路。

本仓库只放技能与方法，不含业务代码、部署包和任何真实凭据。

## 许可

MIT
