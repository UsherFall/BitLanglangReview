#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""命令行工具：

    python3 cli.py subs
    python3 cli.py account 2187682 Bitget-4
    python3 cli.py ops 2187682 Bitget-4 [最大页数]
    python3 cli.py info 2187682
    python3 cli.py login 13800000000 密码
"""
import json
import sys

import bcoin_client as bc


def out(obj):
    print(json.dumps(obj, ensure_ascii=False, indent=1))


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return
    cmd = sys.argv[1]
    if cmd == "subs":
        out(bc.subscriptions())
    elif cmd == "account":
        out(bc.account(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else ""))
    elif cmd == "ops":
        pages = int(sys.argv[4]) if len(sys.argv) > 4 else 100
        out(bc.operations(sys.argv[2], sys.argv[3], max_pages=pages))
    elif cmd == "info":
        out(bc.leader_info(sys.argv[2]))
    elif cmd == "login":
        print(bc.login(sys.argv[2], sys.argv[3]))
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
