#!/usr/bin/env python3
"""dns-add.py —— 给阿里云域名加 A 记录（images → 指定 IP）

用法：
    python3 dns-add.py <域名> <子域> <IP>
    例：python3 dns-add.py <你的主域> images <服务器IP>

凭据来源（SSOT：用户全局 ~/.agents/.env；同名环境变量优先，不覆盖已有值）：
    ALIYUN_ACCESS_KEY_ID / ALIYUN_ACCESS_KEY_SECRET      —— 主钥匙
    ALIYUN_ACCESS_KEY_ID_2 / ALIYUN_ACCESS_KEY_SECRET_2   —— 第二把（可选）
    ALIYUN_DOMAIN / ALIYUN_DOMAIN_2                      —— 各把钥匙的默认域名标签

**权限必须自证**：一把钥匙能不能操作某个域名，不能靠 env 里的标签猜。
本脚本先用 `DescribeDomainRecords`（域级 API）探测目标域名：
  - 读得通 → 这把钥匙对该域名有权限 → 直接用它；
  - 403 Forbidden.RAM → 该钥匙的策略不覆盖这个域名 → 换下一把；
  - 全部不覆盖 → 报错并提示补该域名所属账号的 AK/SK。
这样既能用上"同一账号多域名共用一把钥匙"，又绝不会拿 A 账号的钥匙去动 B 账号的域名。

注：不能用 `DescribeDomains` 自证——它是账号级 API，域级策略下必然 403。

依赖：aliyun-python-sdk-alidns（V1 签名，publish 同款路径）
退出码：0 = 记录已存在且指向正确 / 已创建；1 = 失败
"""
import json
import os
import pathlib
import sys

# cp1252 控制台兜底（issue #195）：stdout/stderr 强制 UTF-8，不可编码字符 replace 容错。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):  # 无 reconfigure 的极老解释器 / 已关闭句柄
        pass


def load_env_file():
    """把全局 SSOT（~/.agents/.env）读进 os.environ（已有环境变量优先，不覆盖）"""
    env_path = pathlib.Path.home() / ".agents" / ".env"
    if not env_path.exists():
        return
    try:
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if k and v:
                os.environ.setdefault(k, v)
    except Exception:
        pass


def creds():
    """返回 [(域名标签, ak, sk), ...]；标签只是默认归属提示，不代表权限范围"""
    out = []
    pairs = [
        ("", "ALIYUN_DOMAIN", "ALIYUN_ACCESS_KEY_ID", "ALIYUN_ACCESS_KEY_SECRET"),
        ("_2", "ALIYUN_DOMAIN_2", "ALIYUN_ACCESS_KEY_ID_2", "ALIYUN_ACCESS_KEY_SECRET_2"),
    ]
    for suffix, dkey, akey, skey in pairs:
        dom = os.environ.get(dkey, "").strip()
        ak = os.environ.get(akey, "").strip() or os.environ.get("ALIYUN_ACCESS_KEY" + suffix, "").strip()
        sk = os.environ.get(skey, "").strip() or os.environ.get("ALIYUN_ACCESS_KEY_SECRET" + suffix, "").strip()
        if ak and sk:
            out.append((dom or "*", ak, sk))
    return out


def client_for(ak, sk):
    from aliyunsdkcore.client import AcsClient
    return AcsClient(ak, sk, "cn-hangzhou")


def probe(client, domain):
    """用域级只读 API 自证权限。返回 True 表示这把钥匙能操作该域名。"""
    from aliyunsdkalidns.request.v20150109 import DescribeDomainRecordsRequest
    try:
        r = DescribeDomainRecordsRequest.DescribeDomainRecordsRequest()
        r.set_DomainName(domain)
        r.set_PageSize("1")
        client.do_action_with_exception(r)
        return True
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        if "403" in msg or "Forbidden" in msg:
            return False
        # 其它错误（网络/参数）不判定为"无权限"，交给后续操作暴露真实原因
        return True


def usable_creds(domain):
    """挑出对该域名真正有权限的钥匙，返回 [(domain, ak, sk, client), ...]"""
    out = []
    for _, ak, sk in creds():
        c = client_for(ak, sk)
        if probe(c, domain):
            out.append((domain, ak, sk, c))
    return out


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 1
    domain, rr, ip = sys.argv[1], sys.argv[2], sys.argv[3]

    try:
        from aliyunsdkalidns.request.v20150109 import (  # noqa: F401
            AddDomainRecordRequest, DescribeDomainRecordsRequest)
    except ImportError:
        print("缺少 SDK：pip install aliyun-python-sdk-alidns aliyun-python-sdk-core")
        return 1

    load_env_file()

    cands = usable_creds(domain)
    if not cands:
        print(f"没有可操作 {domain} 的凭据（策略不覆盖该域名）。")
        print("当前配置的域名标签:", [d for d, _, _ in creds()] or "(无)")
        print("若该域名在别的阿里云账号，需要补该账号的 AK/SK：")
        print("  ALIYUN_ACCESS_KEY_ID_2 / ALIYUN_ACCESS_KEY_SECRET_2")
        print("或给该 RAM 子账号的策略追加该域名的 Resource（见 references/field-notes.md §7）")
        return 1

    for dom, ak, sk, client in cands:
        try:
            # 已存在则更新/跳过
            r = DescribeDomainRecordsRequest.DescribeDomainRecordsRequest()
            r.set_DomainName(dom)
            r.set_RRKeyWord(rr)
            res = json.loads(client.do_action_with_exception(r))
            # 老版 SDK 的 DescribeDomainRecords 返回键是 DomainRecords（不是 Records）
            recs = (res.get("DomainRecords") or res.get("Records") or {}).get("Record") or []
            for rec in recs:
                if rec.get("Type") == "A":
                    if rec.get("Value") == ip:
                        print(f"记录已存在且指向 {ip}（RecordId={rec['RecordId']}）")
                        return 0
                    print(f"记录已存在但指向 {rec.get('Value')}，删除后重建")
                    from aliyunsdkalidns.request.v20150109 import DeleteDomainRecordRequest
                    d = DeleteDomainRecordRequest.DeleteDomainRecordRequest()
                    d.set_RecordId(rec["RecordId"])
                    client.do_action_with_exception(d)

            a = AddDomainRecordRequest.AddDomainRecordRequest()
            a.set_DomainName(dom)
            a.set_RR(rr)
            a.set_Type("A")
            a.set_Value(ip)
            a.set_TTL("600")
            out = json.loads(client.do_action_with_exception(a))
            print(f"创建成功: {rr}.{dom} → {ip}  (RecordId={out.get('RecordId')})")
            return 0
        except Exception as e:  # noqa: BLE001
            last = str(e)[:200]
            print(f"用 {ak[:6]}… 的凭据失败: {last}")
    print("全部候选凭据都失败")
    return 1


if __name__ == "__main__":
    sys.exit(main())
