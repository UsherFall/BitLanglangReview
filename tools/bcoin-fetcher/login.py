#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""刷新登录态（token）。用法：

    python3 login.py 13800000000 '你的密码'
    # 或环境变量
    BCOIN_PHONE=13800000000 BCOIN_PASSWORD=xxx python3 login.py

会 POST /user/login（明文密码，不需要签名），拿到 token 后写入 session.json。
注意：走接口登录可能把 App 端挤下线。
"""
import os
import sys

import bcoin_client as bc

phone = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("BCOIN_PHONE", "")
password = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("BCOIN_PASSWORD", "")
if not phone or not password:
    print(__doc__)
    sys.exit(1)
res = bc.login(phone, password)
print("login ok, uid =", res["uid"], "token saved to", bc.SESSION_FILE)
