#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一键全量抓取当前账号订阅的所有实盘：账户概况 + 持仓 + 全量操作流水。

用法：
    python3 fetch_all.py [输出目录，默认 ./data]
输出：
    subscriptions.json   订阅账户列表 + 近期动态
    account_<leaderId>.json / ops_<leaderId>.json
    accounts.json / accounts.csv / operations.csv
"""
import csv
import json
import os
import sys

import bcoin_client as bc

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")


def main():
    os.makedirs(OUT, exist_ok=True)
    subs = bc.subscriptions()
    json.dump(subs, open(os.path.join(OUT, "subscriptions.json"), "w"), ensure_ascii=False, indent=1)
    accounts, all_ops = [], []
    for x in subs["bigVList"]:
        lid = x["leaderId"]
        ex = x.get("exchangeName") or x.get("exchangeShowName") or ""
        acc_res = bc.account(lid, ex)
        acc = acc_res.get("data") if acc_res.get("code") == 0 else {"_err": acc_res}
        ops = bc.operations(lid, ex)
        accounts.append({"leaderId": lid, "exchange": ex, "userName": x.get("userName"),
                         "account": acc, "opsCount": len(ops)})
        for o in ops:
            o["_leaderId"] = lid
            o["_exchange"] = ex
            o["_userName"] = x.get("userName")
        all_ops += ops
        json.dump(acc, open(os.path.join(OUT, f"account_{lid}.json"), "w"), ensure_ascii=False, indent=1)
        json.dump(ops, open(os.path.join(OUT, f"ops_{lid}.json"), "w"), ensure_ascii=False, indent=1)
        print(f"  {x.get('userName')} {ex} (#{lid}): ops={len(ops)}")
    json.dump(accounts, open(os.path.join(OUT, "accounts.json"), "w"), ensure_ascii=False, indent=1)

    with open(os.path.join(OUT, "operations.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["时间", "币对", "开仓均价", "成交价", "数量", "杠杆", "保证金", "手续费",
                    "收益率%", "盈亏", "type", "id", "高手", "交易所", "leaderId"])
        for o in sorted(all_ops, key=lambda z: -(z.get("firstTime") or 0)):
            w.writerow([o.get("firstTimeStr"), o.get("furture"), o.get("openPrice"), o.get("closePrice"),
                        o.get("maxPosition"), o.get("leveager"), o.get("margin"), o.get("fee"),
                        o.get("benifitRateCoin"), o.get("minBenifit") or o.get("minBenifitCoin"),
                        o.get("type"), o.get("id"), o.get("_userName"), o.get("_exchange"), o.get("_leaderId")])

    with open(os.path.join(OUT, "accounts.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["leaderId", "高手", "交易所", "账户资产", "初始资产", "累计收益", "月收益",
                    "胜率", "仓位状态", "持仓JSON"])
        for a in accounts:
            acc = a["account"] if isinstance(a["account"], dict) else {}
            w.writerow([a["leaderId"], a["userName"], a["exchange"], acc.get("balance"),
                        acc.get("initBalance"), acc.get("profit"), acc.get("monthIncome"),
                        acc.get("winningRate"), acc.get("postionStatusStr"),
                        json.dumps(acc.get("futurePosition"), ensure_ascii=False)])
    print("done ->", OUT, "共", len(all_ops), "条操作")


if __name__ == "__main__":
    main()
