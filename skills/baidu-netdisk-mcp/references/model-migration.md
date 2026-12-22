# 模型迁移方法（本地模型库 → 百度网盘）

把本机的模型库**按角色分类**、保留原目录结构、逐个加密压缩后迁到网盘。
脚本：`../scripts/model-backup.mjs` 的 `migrate` 子命令（备份方法见
[model-backup-method.md](model-backup-method.md)，本文件讲的是「迁移」这一层）。

## 一句话

```
选模型 → 归类 → 加密打包 → 超限分卷 → 上传 → 记账 → 删本地暂存包
```

`migrate` = `pack` + `upload` 一条龙，额外做三件事：分类、保留结构、超限分卷。

## 分类法：角色层 + 结构层

网盘落点 = `/apps/bdpan/model-backup/<角色>/<原结构>/<包名>`。

- **角色层**：模型在这个模型库里扮演什么角色（llm / diffusion / vae / lora /
  text-encoder / upscale / speech / matting / checkpoint / embedding / clip / controlnet / misc）
- **结构层**：模型**原来**在哪（LM Studio 是「发布者/模型名」，ComfyUI 是「角色目录/文件名」）

角色判定顺序（先命中先算）：

1. `--role=<角色>` 显式指定（对本次运行的所有模型生效）
2. 第一个路径段命中角色词表 → 用它，并**把这一段从结构层去掉**
3. 模型库**根目录名**命中角色词表 → 用它（`.latentsync16_models` → `video`，`.u2net` → `matting`）
4. 扩展名兜底：`.gguf`→llm `.onnx`→matting `.safetensors`→diffusion `.ckpt/.pt/.pth/.bin`→checkpoint
5. 都不中 → `misc`

词表（`ROLE_WORDS`）：`loras/lycoris`→lora、`text_encoders`→text-encoder、`vae(s)`→vae、
`diffusion_models/unet`→diffusion、`checkpoints`→checkpoint、`latent_upscale_models/upscalers`→upscale、
`embeddings`→embedding、`clip`→clip、`controlnet`→controlnet、`llm(s)`→llm、`vlm`→vlm、
`matting/u2net`→matting、`latentsync*`/`sync`→video、`whisper*`→speech。

### 落点实例

| 本机 | 角色 | 网盘落点 |
|---|---|---|
| `<LM Studio库>/<发布者>/<模型名>/x.gguf` | llm | `llm/<发布者>/<模型名>/x_<hash>.zip` |
| `<ComfyUI库>/loras/a.safetensors` | lora | `lora/a_<hash>.zip` |
| `<ComfyUI库>/LLM/q.gguf` | llm | `llm/q_<hash>.zip` |
| `<latentsync库>/whisper/tiny.pt` | speech | `speech/tiny_<hash>.zip` |
| `<抠图库>/birefnet-general.onnx` | matting | `matting/birefnet-general_<hash>.zip` |

包名 = `asciiName(原文件名) + '.zip'`：可读部分 + 原名 sha1 前 8 位（同名不同模型不会撞）。
包内一律 ASCII 暂存名 + `manifest.json`（原名 + sha256），还原时按 manifest 换回原名。

## 命令

```bash
SK="${BAIDU_SKILL_DIR:-$HOME/.agents/skills/baidu-netdisk-mcp}"

# 先看会怎么分类、落到哪（不打包不上传）
node "$SK/scripts/model-backup.mjs" pick --root="<模型库根>"

# 迁移一个模型库：分类 → 打包 → 上传 → 记账
node "$SK/scripts/model-backup.mjs" migrate --root="<模型库根>" --work-dir="<暂存目录>"

# 强制角色 / 限定范围 / 演练
node "$SK/scripts/model-backup.mjs" migrate --root=<库> --role=llm --include=gguf --dry-run
```

| 选项 | 作用 |
|---|---|
| `--root` | 模型库根目录（一次一个库；要迁多个库就多次调用） |
| `--work-dir` | 暂存目录。**放得下最大那个包 + 一份暂存副本**（跨盘时 `stage()` 会复制而不是硬链接） |
| `--role` | 强制角色，覆盖自动判定 |
| `--include` | 只处理路径里含该关键字的模型 |
| `--limit` | 只处理前 N 个 |
| `--password` | zip 口令，默认 `MODEL_BACKUP_PASSWORD`（默认 `ai123456`，**大小写敏感**） |
| `--keep-packs` | 上传完**不删**本地暂存包（默认删，原件始终不动） |
| `--dry-run` | 只列计划 |

台账：`--work-dir/ledger.jsonl`，每行一条，含 `model / role / remote / remotes / bytes /
sha256 / parts / files[] / upload_speed_bps`。

## 同步表（本地留着，靠表找回网盘那份）

迁移**不等于搬走**。本地原件留着时，「这份模型网盘上有备份、在哪」要有一张表：

```bash
node "$SK/scripts/model-backup.mjs" sync-table --dir=<台账目录> --out=<同步表.md>
```

生成的表是**台账的投影**（台账是唯一事实源，别手改表，要改就改台账重生成）：

| 角色 | 本地路径 | 网盘路径 | 大小 | sha256 | 上传时间 |
|---|---|---|---|---|---|
| llm | `<模型库>/xxx.gguf` | `/apps/bdpan/model-backup/llm/xxx.zip` | 12.6GB | a1b2c3d4e5f6 | 2026-12-01 |

分卷的模型在表里标成「（N 卷）」。找回流程：

```bash
node "$SK/scripts/transfer.mjs" download --remote=<网盘路径> --to=<本地.zip>
node "$SK/scripts/model-backup.mjs" restore --pack=<本地.zip> --to=<还原目录> --password=<口令>
```

## 单文件上限与分卷

百度单文件上限：**普通 4G / 会员 8G / 超级会员 16G**（`xpan/nas?method=uinfo` 的 `vip_type`
0/1/2 对应三档）。超限的模型**存不下**，所以：

- 打包后 > `PART_MAX`（默认 4 GiB，`MODEL_BACKUP_PART_MAX` 可改）→ 切成 `.001 .002 …`
- 分卷也上传同名分卷：`foo.zip` → `foo.zip.001`、`foo.zip.002`
- 还原时 `restore --pack=foo.zip` 会自动把分卷合并回完整包再解压
- 选 4 GiB 而不是 16 GiB：4 GiB 在**所有档位**都安全，代价是分卷数多几个

## 实测基线（本机，2026-12）

| 项 | 值 |
|---|---|
| 上传速度（32MB 切片） | **~5.1 MB/s**（SVIP 档，200MB 探针实测 4.8–5.3 MB/s） |
| 并发不提速 | 实测同时跑两条上传：各自 ~2.4–2.8 MB/s，**合计仍 ~5.2 MB/s** —— 账号总带宽是共享的，不是每连接一份。并发只能用来「让打包和网络重叠」，不能用来提速 |
| 打包速度（Info-ZIP ZipCrypto） | ~35–50 MB/s（21 GB 的包约 10 分钟） |
| 压缩率（`.onnx`） | 972,666,916 → 816,808,322 = **84.0%**（省 16%） |
| 压缩率（`.gguf`/`.safetensors`） | 约 **100%** —— 这些格式已是熵编码，deflate 几乎压不动，ZipCrypto 还会加 0.03% 开销 |
| 嵌套目录 | `precreate` 会**自动建**（实测 `/model-backup/_probe/nested/deep/` 直接建成） |
| 网盘余量 | SVIP 账号实测 18 TB 总量 / 可用 2.8 TB（**以自己账号的 quota 为准**） |

> **压缩对模型权重几乎不省空间** —— 压缩的价值是「一个模型一个文件 + manifest + sha256 + 可还原」，
> 不是省字节。别拿压缩率当迁移的收益依据。

## 完整闭环：迁移 → 判定完成 → 删本地 → 抽查恢复

四步，**每一步都有机器判据**，别靠「日志说传完了」：

```bash
SK="${BAIDU_SKILL_DIR:-$HOME/.agents/skills/baidu-netdisk-mcp}"
WORK=<暂存目录>          # 台账在这里

# ① 迁移（可重入：台账里已迁的直接跳过）
node "$SK/scripts/model-backup.mjs" migrate --root=<模型库> --work-dir=$WORK

# ② 判定「真的同步完了」—— 走独立路径（另一个 API 把远端整棵树走一遍）与台账逐条比对
node "$SK/scripts/verify-remote.mjs" --dir=$WORK      # exit 0 = 缺失 0 且大小全对

# ③ 删本地原件（破坏性）：先过三道关，全过才删
node "$SK/scripts/prune-local.mjs" --dir=$WORK           # 默认 dry-run，只列清单
node "$SK/scripts/prune-local.mjs" --dir=$WORK --yes     # 真删
#    三道关：① 远端与台账逐条对得上（独立路径）② 本地文件 sha256 == 包内 manifest 记的
#    ③ 台账里有「真传过字节」的记录。只删**模型文件**（含同名附件），目录结构保留。
#    另会报告「同前缀未进包文件」（[warn] 覆盖度缺口）——它们**不会被删、网盘上也没有副本**。

# ④ 抽查恢复：取回几个模型，独立校验还原出来的 sha256
node "$SK/scripts/restore-check.mjs" --model=<台账里记的本地路径> --dir=$WORK
#    判据：还原文件 sha256 == 台账期望；不一致 exit 1
```

**② 为什么必须独立路径**：迁移自己的日志是「自己说自己」。
`verify-remote` 用 openapi `list` 另走一遍远端（字段用 `isdir` 判定目录 ——
用 `dir` 字段就不会下钻，实测踩过），按路径分组求和再与台账比对。
**只核了大小**：网盘的 md5 是闭源变种、本地对不上，内容完整性要靠 ④ 的还原校验兜底。

**覆盖度缺口：不要按模型目录整目录清空**。③ 只删台账包内清单（`files[]`）覆盖的文件；
源目录里同前缀但没进包的文件（预览视频、sha256 旁注等）**网盘上没有副本**，
prune 会把它们显式报告出来但不删。整目录手动清空会把这些漏网文件永久删掉 ——
要么用 prune，要么先单独确认包外文件。

**台账 `verified: skipped` ≠ 包能解开**：>1GB 的包 migrate 跳过本地 `unzip -t`
（`VERIFY_MAX`），记 `skipped` —— 只表示「跳过」，不表示「通过」。
③ 的 sha256 比对能证明「文件对得上」，但证明不了「包能解开」，两者是不同的失败面；
真要确认大包可还原，得实跑一次 ④ 的 restore-check。

**④ 的三种形态都要试**（分卷路径各不相同）：

| 形态 | 验什么 |
|---|---|
| 单卷小包（几百 MB） | 下载 → 解包 → 逐文件 sha256 |
| 多卷包（>4 GiB） | **下载全部卷 → 合并 → 解包 → 逐文件 sha256** |
| 最大的包（十几 GB / 5 卷） | 全流程跑通，确认分卷合并没有错位 |

## 还原
```bash
# 分卷包直接给 .zip 基名即可，restore 会先合并分卷
node "$SK/scripts/model-backup.mjs" restore --pack=<本地.zip> --to=<还原目录> --password=<密码>
# 判据：stderr 出现 `sha256 校验: N/N 通过` 且 exit=0
```

## 坑

- **`.qkdownloading` 这类下载残留不会被当成模型**（扩展名不在模型白名单里），但也**不会自动清掉** ——
  它们是「断点续传残留」，要清得单独确认（80 GB 级别的重下流量）。
- **`mmproj` 投影头**名字和主权重对不上（`mmproj-*.gguf` 或 `*.mmproj-f16.gguf`），
  会被当成独立模型。脚本已按「同目录里归给体积最大的非投影头模型」处理（见 `collect()`）。
- **跨盘 `stage()` 是复制不是硬链接**（`linkSync` 跨卷失败会退回复制）——
  暂存目录要放得下「模型大小 + 包大小」。
- **Git Bash 会把 `/apps/...` 转成 `<Git目录>/apps/...`** —— 从 Git Bash 调用时加
  `MSYS2_ARG_CONV_EXCL='*'`，或用 `model-backup.mjs` 自己的 `normalizeRemote()`（它会还原）。
- **`precreate` 不校验单文件上限** —— 超限的包会一路传到 `create` 才被拒。
  所以上限只能靠「分卷」提前规避，不能指望服务端提前报错。
- **迁移不删模型原件** —— 只删暂存包。删原件是人的决定（要先确认）。
- **长任务会被宿主的后台命令上限杀掉** —— 实测：迁移进程在**第 10 分钟**被宿主回收
  （bash 父进程还活着、node 子进程被单独杀掉，日志里连报错都没有）。
  几小时的迁移要**脱离父进程**启动（Windows：`Start-Process powershell -File driver.ps1 -WindowStyle Hidden`），
  脱离后进程能一直跑（证据：父进程被杀后 node 作为孤儿继续跑了 20+ 分钟）。
  另外：**别用 `echo "$(date) exit=$?"` 记退出码** —— 命令替换会把 `$?` 冲成 0，
  真实退出码要单独存变量。
- **并发上传不会提速** —— 账号总带宽共享，并发只是让「打包」和「上传」重叠。

## 长任务要能扛住「机器重启」

迁移是几小时的活，机器很可能在这期间被关机/重启（实测：一次重启让 10 多小时的传输白跑）。
三道防线，缺一道就白干：

| 防线 | 做什么 | 落点 |
|---|---|---|
| **台账幂等** | 重跑跳过已迁的模型（`[SKIP] 台账里已迁过`），不重复传 | `migrate` 内置 |
| **supervisor** | 每分钟查两路迁移进程还活着吗，死了就重新拉起；两路都 `ALL DONE` 就退出 | 自写看门狗脚本 |
| **开机自启** | supervisor 自己被重启干掉后，靠登录自启把它拉回来 | Windows：`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`（非管理员可用）或启动文件夹（要能写）；`schtasks /SC ONLOGON` 需要管理员 |

**重启会作废「上传续传」——除非打包层不重打包**：续传要求本地文件的 sha256 与上次一致。
而 **ZipCrypto 的加密头是随机的**（每个成员 12 字节随机头存在包里）→
**加密包永远不可能字节确定**，「让包字节确定」这条路走不通。
唯一可行的做法是**内容没变就复用已有的包**（字节不变 → sha256 不变 → 续传照常）：

| 做法 | 结果 |
|---|---|
| 每次重跑都重新打包 | sha256 变 → **续传作废 → 已传的片全部白传**（实测 44/128、94/128 片作废） |
| 内容没变就**复用已有的包** | 字节不变 → sha256 不变 → **续传照常**，只补缺的那几片 |

`migrate` 现在就是这个行为：打包前先算源文件的哈希清单，和已有包里的 `manifest.json` 比对，
一致就复用（`复用已有包（内容未变，sha256 不变 → 断点续传可用）`），不一致才重新打包。

**打包层的「内容层」也必须确定**（否则没法判断「内容没变」）：
`manifest.json` 的 `created_at` 取**源模型的 mtime**（不是「现在」），
暂存文件的 mtime 同步成源文件的 mtime（`copyFileSync` 不保留 mtime），归档成员排序。

