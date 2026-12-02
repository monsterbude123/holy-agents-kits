# 经验出处 —— 按需测试与「卡住不等于失败」

每条都注明出处（哪个仓、哪次实测、哪句原话），避免下次当成空谈。

## 1. 按改动挑测试 —— 出自 `ai-short-studio-monster-2/scripts/test-changed.mjs`

该仓有 911 个 `.test` 文件，全量一次跑 5–10 分钟，开发期改一个文件根本不需要全量。
它的 `package.json` 暴露五个入口：

```
test:unit:changed      = node scripts/test-changed.mjs run
test:unit:list         = node scripts/test-changed.mjs list
test:unit:list:staged  = node scripts/test-changed.mjs list --staged
test:unit:all:guarded  = node scripts/test-changed.mjs all
test:unit:pick         = node scripts/test-changed.mjs pick
```

**可直接迁移的三条判据**：

1. **影响面不可判才回落全量**（它的 `shouldRunFull()`）：只有当改动碰到
   `package.json`（且动了依赖相关字段——只改 scripts 别名/版本号/描述不算）、
   测试配置文件、或 fallback 清单里的路径时，才回落全量；改业务文件只跑相关用例。
   本仓的对应实现见 `scripts/test-changed.mjs` 的 `FULL_FALLBACK`。
2. **改动的集合要含未提交部分**：只看 `base...HEAD` 会漏掉工作区与暂存区的改动。
3. **退出码四态**：0 成功 / 1 有失败 / 2 warning(没匹配但有改动) / 124 超时强杀。
   本仓按 gate-craft 的三态做（0 干净 / 1 有命中 / 2 环境错误）。

## 2. run 级预算必须下沉到「无论怎么启动都会被加载」的地方

同仓 `vitest.config.ts` 的头注写得很直接：

> 裸跑也自动获得 run 级保护，调用方是否自觉不再重要。

它把 run 级预算写进 vitest 配置文件——**这个文件无论以什么方式启动 vitest 都会被主进程加载**，
所以裸跑（无人值守的 agent 凌晨发起）也自动有保护。

**本仓的等价物**：`node --test` 的单用例超时必须走**命令行参数**
（`--test-timeout`，Node ≥ 20.11），因为「测试运行器每次都带这个参数」才等价于
「预算下沉到必然加载处」；指望调用方记得传就等于没有。

## 3. 心跳与反馈 —— 用户原话

> 「目前主要的问题就是反馈完全没有死卡10min，浪费10min没有任何意义的运行」

该仓的做法是 60s 强超时 + 5s 心跳。本仓对应的两点：

- **批次超时 2 分钟**（`scripts/run-tests.mjs` 的 `BATCH_TIMEOUT_MS`）：
  实测正常整批 ~25s，2 分钟是 5 倍余量；再长就回到「死卡十分钟」的形态。
- **心跳不需要另写代码**：`node --test` 的 TAP 输出是**增量**写出的，
  配合「输出重定向到文件 + 轮询读尾部」就能看到进度（win-shell-craft 的既有条目）。

## 4. 「卡住」的三分类 —— 2026-12-02 本仓实测

一次真实的 `npm test` 卡住 10+ 分钟，逐层查出来：

| 层 | 现象 | 判定 |
|---|---|---|
| 管道缓冲 | 前台 `npm test \| grep` 看着「什么都没输出」 | 假象 —— grep 攥着缓冲到 EOF 才吐 |
| 环境饱和 | 进程 CPU 20 秒只涨 0.36s（空等 I/O），同机有 4 个大文件传输进程在跑 | **不是用例失败** —— 隔离单跑 0.2s 通过 |
| 真挂死 | `node --test` 无超时，一个卡死的用例拖死整批 | 真问题 —— 但项目原本没点名机制 |

修完后的机器判定（`scripts/run-tests.mjs`）：
`判定=真挂死，卡在：<文件>` / `判定=环境饱和（不是用例失败，别改代码）`。

## 5. 本仓已有的按需入口（别重复造）

`scripts/check-skill.mjs` 的头注已写明实测差距：

> 实测单技能校验 0.4s vs 全仓门禁 25.4s。

它跑：单技能的 `validate_skill.py` + 该技能自己的测试 + 该技能自己的全量自检；
`--full` 追加跨技能的三项（死引用 / 文档底线 / vibe 行数）。
本仓的 `test-changed.mjs` **直接复用它**，不重写任何判定逻辑。
