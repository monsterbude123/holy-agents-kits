# assets/vendor/ 手工登记（本目录不在 vendor/MANIFEST 清单机制内）

上游 hyperframes 自产模板引用的第三方原件（GSAP）按「逐字节入库」原则放这里，
但 V3 门禁只扫 `vendor/`，本目录走**手工登记**（同仓内其它 assets/vendor 先例）：

| 文件 | 上游/版本 | 许可 | 说明 |
|---|---|---|---|
| gsap.min.js | GSAP 3.15.0（https://gsap.com） | GreenSock 标准许可（https://gsap.com/standard-license，全文见文件头注释） | 上游模板引用的发行版 min 构建 |

纪律：

- **逐字节入库，不改写、不美化、不重新打包**——`.gitattributes` 已对本目录关闭行尾归一
  （`skills/*/assets/vendor/** -text`），否则字节漂移无从对账。
- 更新时替换整文件 + 核对文件头版本号与本表版本列一致，并同步更新本表。
- 许可与来源只登记在本文与文件头注释；升级前核对其许可条款仍允许当前用法。
- 清单机制（`vendor/MANIFEST.json` + 双哈希 + V1–V9 门禁）不覆盖本目录；把 `assets/vendor/`
  纳入引擎扫描面是待办 issue（2026-12-04 审核发现，见 review-reports）。
