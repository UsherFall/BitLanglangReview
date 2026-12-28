#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""分层自检：网络 → 登录态 → 签名 → 解密。App 更新后先跑这个，快速定位是哪一层坏了。

    python3 doctor.py
"""
import json

import bcoin_client as bc


def check(name, fn):
    try:
        ok, detail = fn()
    except Exception as e:
        ok, detail = False, f"{type(e).__name__}: {e}"
    print(("PASS " if ok else "FAIL ") + name.ljust(10) + detail)
    return ok


def main():
    results = []

    def net():
        r = bc._http("settingFirmOffer/showAllLeaderList", {"pageNum": "1", "pageSize": "30"},
                     signed=False)
        if r.get("_err") or r.get("_http"):
            return False, str(r)[:200]
        return True, "host reachable"

    def token():
        r = bc._http("settingFirmOffer/showAllLeaderList", {"pageNum": "1", "pageSize": "30"},
                     signed=False)
        if r.get("code") == 4444:
            return False, "token 失效，需要重新 login.py"
        return r.get("code") == 0, f"code={r.get('code')}"

    def signing():
        # 用一个必然需要签名的只读接口验证：有订阅时能拿到数据；没订阅也能从 9997→9012/0 判断签名是否被接受
        r = bc.call("lrBigVIndex/firmOffer/getUserFollowPageDateEncryption", {"pageNum": "1", "pageSize": "30"})
        c = r.get("code")
        if c == 9997:
            return False, "签名被拒(9997)，libns 已不匹配"
        return c in (0, 9005, 9010, 9012), f"code={c} {(r.get('dialog') or {}).get('title')}"

    def decrypt():
        r = bc.call("lrBigVIndex/firmOffer/getUserFollowPageDateEncryption", {"pageNum": "1", "pageSize": "30"})
        if r.get("_decrypted"):
            return True, "解密正常"
        if r.get("code") == 0:
            return False, "拿不到密文或解密失败"
        return True, "无订阅数据，跳过解密验证"

    results.append(check("network", net))
    results.append(check("token", token))
    results.append(check("sign", signing))
    results.append(check("decrypt", decrypt))
    print("=> 全部通过" if all(results) else "=> 有失败层，见上")


if __name__ == "__main__":
    main()
