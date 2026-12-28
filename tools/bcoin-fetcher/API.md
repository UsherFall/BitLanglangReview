# 币coin API 笔记（逆向自 base.apk，v5.4.x / 2026-02 包）

Host：`https://i.bicoin.com.cn`（`bcoin.info` 是幌子，无 DNS 解析；工具和活动中出现的 `square.bicoin.com.cn` 是另一套广场接口）

## 请求约定

- **登录**：`POST /user/login`，JSON `{phone, password, areaCode}`。不需要签名；明文密码。成功 `code=0`，`data.token` 即 token，`data.userData.id` 是 uid。
- **带登录的请求**：HTTP header `token: <token>`（放在 query 参数 `token` 里也可以）。不带时返回 `code=4444 请先登录或注册`。
- **需要签名的接口**：
  - `time` = 当前毫秒时间戳字符串
  - `salt` = `String.valueOf((int)(Math.random()*10))`，即 0~9
  - `sign` = `libns.s(time + salt + 接口路径最后一段)`
  - `time/salt/sign` 放 query 参数；对 `getUserAccountInfoBySecretNew`、`positionsBySecretNew`、`getUserStatisticsInfoBySecretNew`、`/bigvRank/settingFirmOffer/getRecommendRank` 这四个，App 额外把它们放进 HTTP header（同名）。两处都带最稳。
  - 签名不通过 → `code=9997 异常请求`
- **响应**：`{code, data, dialog}`，`code=0` 成功。`dialog.title` 是错误提示。
- **加密响应**：`*Encryption`、`*BySecretNew` 系列返回的 `data` 是 base64 密文，用 `libns.d()` 解密得到 JSON。`bcoin_client.call()` 已自动解密。

## 已跑通的接口（复盘相关）

| 接口 | 方法 | 关键参数 | 说明 |
|---|---|---|---|
| `user/login` | POST | phone, password, areaCode | 登录，免签名 |
| `lrBigVIndex/firmOffer/getUserFollowPageDateEncryption` | GET | pageNum, pageSize | **我订阅的实盘列表**；`data` 解密后含 `bigVList`（leaderId、userName、exchangeName、leaderRodId）和 `operationList.operationDatas`（近期动态，带 label/content 文案） |
| `lrBigVIndex/firmOffer/getUserAccountInfoBySecretNew` | GET | userId, exchange | **某账户概况 + 持仓**：balance/initBalance/profit/monthIncome/allIncome/winningRate/ratioMap/futurePosition/stock… 解密响应 |
| `lrBigVEntrust/entrust/getEntrustByUserIdBySecretNew` | GET | leaderId, offset, sort, exchange | **操作流水**。`offset` 从 1 开始翻页，每页 20 条，响应 `page` = 总页数；返回 `entrustHistList` |
| `lrBigVEntrust/entrust/getOrdersByParamABySecretNew` | GET | paramA, pageNum, pageSize | 历史持仓/历史委托（未见完整用法，参数与返回待验证） |
| `settingFirmOffer/showLeaderInfoById` | GET | leaderId | 高手主页 metadata（非加密、非签名） |
| `settingFirmOffer/showAllLeaderList` | GET | pageNum, pageSize, showStatus… | 公开高手推荐列表（带头像、倍数等） |
| `BigV/entrust/getEntrustByUserId` | GET | — | 旧版接口，需要登录，返回通常为空，不建议用 |

`offset` 例子：`offset=1` 返回最新 20 条，`offset=2` 下一页，直到空或超过 `page`。

## 关键错误码

| code | 含义 |
|---|---|
| 0 | 成功 |
| 4444 | 请先登录或注册（header 没带 token / token 失效） |
| 9997 | 异常请求（签名为空或不对；参数缺失也会） |
| 9998 | 业务错误，看 `dialog.title` |
| 9010 | 当前实盘不存在 |
| 9012 | 当前实盘，非本人实盘，无法查看（= 没订阅该账户 / 未付费） |
| 9005 | 用户不存在 |
| 1004 | 密码错误 |
| 1020 | 手机号或密码为空 |

## 其它已知接口（全量清单见 dex 字符串，未逐一验证）

- 高手主页：`settingFirmOffer/getUserLeaderList`、`getHallOfFame`、`getLeaderPointList`、`getUserLeaderListBySecret`、`showLeaderInfoById`
- 统计：`lrBigVIndex/firmOffer/getUserStatisticsInfo`（非 secret，只允许看自己 → 9012）、`getUserStatisticsInfoBySecretNew`（我们没调通，参数 leaderId；已用 account 里的字段覆盖需求）
- 广场/社区：`square.bicoin.com.cn/square/*`
- IM/推送：RongIM、UMeng（与数据无关）

## 原生库签名函数

`libns.so` 导出：

- `Java_com_bcoin_ns_S_ft(String token)` → 保存 token（内部 `tk = md5(token)`）
- `Java_com_bcoin_ns_S_s(String input)` → 签名（按内部 idxMethod 轮转 axor/jointMd5/cxor 三种输出）
- `Java_com_bcoin_ns_S_d(String cipher)` → 解密
- `Java_com_bcoin_ns_S_concatTokenMd5` / `q` / `gt` / `test` / `stringFromJNI`

`Java_com_bcoin_ns_S_s` 每次调用会递增 `idxMethod`，所以同一进程内多次签名会轮流输出三种前缀（`C…` / `d…` / `b…`），服务端都认。
关键：调用顺序必须是先 `ft(token)` 再 `s(input)`；`bcoin_client.sign()` 每次起新进程执行 `ft`+`s`，等价于 App 里的 `AESUtil.s(input)`。
