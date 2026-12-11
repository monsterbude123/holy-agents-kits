# Everything 运维事实：进程角色、ini 语义、DB 落盘

> 什么时候读：排查「索引不更新」「改了 ini 不生效」「闸门报索引陈旧」「认证失败」时。
> 查询语法见 `query-syntax.md`；闸门项与环境变量见 `api.md`。

## 一、先分清「谁在干活」，否则会在错的对象上浪费时间

| 角色 | 实际是什么 | 改配置后 |
|---|---|---|
| SCM 服务 | `Everything` 服务（低权限，工作集小） | **不重读 ini**，重启它等于什么都没做 |
| 用户态高权限实例 | `Everything.exe -isrunas -startup`，持数据库与 HTTP 端口 | **它才是真正提供查询的那个** |
| `Everything.db` | 内存索引的磁盘快照 | 只有**干净退出**才会落盘 |

判据（按顺序问自己）：

1. 改了 ini 生效了吗？→ 没生效就**不是配置问题**，是「改错了对象」。
2. 真正在跑的那个实例是哪个？→ 用 `Get-Process -Name Everything` 看谁持有 HTTP 端口
   （`Get-NetTCPConnection -State Listen -LocalPort <端口>`）。
3. 索引是内存里的还是磁盘上的？→ **权威索引在内存里**，db 只是快照。

## 二、正确姿势：退出再拉起，不是「重启服务」

```powershell
# 干净退出（DB 随之落盘，残留 0 实例）
& 'Everything.exe' -exit
# 重新拉起高权限实例
Start-Process 'Everything.exe' -ArgumentList '-isrunas','-startup'
```

- **`Everything.exe -exit` 可用**：退干净后重启，数据库正常落盘，索引随即可用。
- **`Everything.exe -debug-log` 是死路**：运行时开关**不产生日志文件**，别再试。
- **不要用「重启服务」验证配置改动**：改完 ini 必须 `-exit` + 重新拉起，
  否则索引停在旧时间点——闸门的 `index_liveness` 只判「索引在不在」（活性），判不出「停在旧时点」，
  此时取数会拿到旧数据；用 §四 的人工等价命令核对。

## 三、别按 ini 键名猜语义

`Everything.ini` 的键名会骗人。已踩过的坑：`index_size=1` **不是**「索引容量上限」，
而是**「索引文件大小(S)」这个功能开关**。同页一组键与 UI 复选框严格一一对应：

```
db_compress=0                    → 压缩数据库(C) 未勾选
index_size=1          fast_size_sort=1         → 索引文件大小(S) ✓ 快速大小排序(I) ✓
index_date_modified=1 fast_date_modified_sort=1 → 索引修改日期(T) ✓ 快速修改日期排序(O) ✓
index_folder_size=1   fast_path_sort=1         → 索引文件夹大小(Z) ✓ 快速路径排序(P) ✓
```

判断索引是否可用，看 **`ntfs_volume_monitors=1,1,1`** —— NTFS USN journal 监控开着，
索引就持续更新。

另外 `index_attributes=0`（索引属性未勾选）时，`attributes:` 语法会**退化成实时扫描**，
大目录下会超时 —— 排查 junction/稀疏/压缩问题前先确认这一项。

## 四、`Everything.db` 的 mtime 旧 ≠ 索引陈旧（闸门已改用内容式活性探针，issue #118）

db 只是索引的磁盘快照，权威索引在内存里。旧闸门的 `index_freshness` 看 db 的 mtime——它**滞后**
于真实索引状态（db 只在干净退出时落盘），常驻服务的机器上永久 warn，warn 被下游学会忽略 =
门禁失效。2026-12-11 起闸门改为：

- **`index_liveness`（真判据）**：查 `dm:>1d` 命中总数（count=1，服务自报 total，不拉数据）——
  命中 >0 = 索引含近期修改 → info；命中 =0 才 warn（索引可能没跟上，或系统确无文件改动）。
- **`db_snapshot_age`（info）**：db mtime 只作磁盘快照时点参考（异常退出后重建索引才被用到），
  常驻服务下长期旧属正常，不再产生 warn。
- 旧检查名 `index_freshness` 已移除；下游若按名字消费 warn，改读 `index_liveness`。

人工复核等价命令（能返回结果就说明索引是活的）：

```bash
node ~/.agents/skills/everything-filesys-index/scripts/query.mjs "dm:today" 1 dm desc
```

- 想知道 db 的真实位置：设 `EV_DB`；不设时闸门会自己从运行中的 `Everything.exe`
  同目录定位，找不到就报「无法定位」并提示设 `EV_DB`。

## 五、卷容量不来自 Everything

Everything **不提供盘符总容量/剩余空间**（1.4.x 无 `drivesize:` / `drivefree:` 列）。
容量用卷元数据补：闸门的 `drive_meta` 走 `fs.statfsSync()`，
**只读分配表元数据，不枚举文件**，因此不算扫描、不违反「禁止递归遍历」的约束。

可覆盖的环境变量：`EV_DRIVES`（默认 `C,D,E,F`）。

## 六、认证与网络暴露

Everything 的 HTTP 服务若设了用户名/密码，脚本自动带 HTTP Basic 认证。凭据解析顺序：

1. `EV_USER` + `EV_PASS` 环境变量
2. DPAPI 加密凭据文件（`EV_CRED_FILE`，默认 `~/.everything-cred.dat`）

文件里存的是 `[ProtectedData]::Protect(..., "CurrentUser")` 的 base64，
**只有创建它的那个 Windows 账户在这台机器上能解开**；文件 ACL 也已锁到当前用户 + SYSTEM。
用 `[ProtectedData]` 而不是 `ConvertFrom-SecureString`，因为后者依赖
`Microsoft.PowerShell.Security` 模块，在部分主机上无法自动加载。

闸门里与认证相关的三项：

- `auth_credentials` —— 凭据能否解析（解析失败即 BLOCK）
- `auth_enforced` —— 无凭据请求是否被拒（401/403）。返回 200 说明认证其实没生效；
  此时无凭据按 BLOCK 处理（有凭据则 WARN）
- `service_binding` —— 服务是否监听在 `0.0.0.0` / `::`。
  **Basic Auth 走明文 HTTP，密码只是 Base64 不是加密**，局域网抓包即可窃取。
  只有本机需要访问时，在 `Everything.ini` 设 `http_server_bindings=127.0.0.1` 收紧。

## 七、HTTP 服务要显式开

Everything 默认不开 HTTP 服务。要用索引做数据源，需在 `Everything.ini` 里开
`http_server_enabled=1`（端口由 `http_server_port` 指定，本技能默认读 `12380`），
改完**按第二节退出再拉起**才生效。
