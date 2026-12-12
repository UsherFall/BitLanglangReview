# 基础资产行情源公开接口核查

核查日期：2026-12-12。仅调用项目已有数据源的无鉴权公开元数据接口；结果是当时的快照，实现时仍须在运行中验证合约状态，不能把本表当作永久事实。

## 方法与接口

- Binance：`GET https://fapi.binance.com/fapi/v1/exchangeInfo`，检查 `symbol`、`baseAsset`、`underlyingType`、`status`。
- Bitget：`GET https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES`，检查 `symbol`、`baseCoin`、`isRwa`。
- OKX：`GET https://www.okx.com/api/v5/public/instruments?instType=SWAP`，检查 `instId`、`ctType`、`state`。
- 使用 BTC / XAU / XAG / PAXG / XAUT / NAS / NDX / NQ / USTEC / US100 / SPX / SP500 等关键词初筛，再读取分类，不仅凭名称猜测资产。

## 观察结果

| 逻辑资产 | Binance | Bitget | OKX |
| --- | --- | --- | --- |
| BTC | `BTCUSDT`，`COIN`，`TRADING` | `BTCUSDT`，`isRwa=NO` | `BTC-USDT-SWAP`，`live` |
| 黄金 | `XAUUSDT`，`COMMODITY`，`TRADING`；另有 PAXG/XAUT | `XAUUSDT`，`isRwa=YES`；另有 PAXG/XAUT | `XAU-USDT-SWAP`，`live` |
| 纳指 | 本次未找到可确认的纳指合约 | `NDX100USDT`，`isRwa=YES` | `US100-USDT-SWAP`，`live` |

## 防止误映射

- Binance 和 Bitget 的 `SPXUSDT` 本次均为 `underlyingType=COIN` / `isRwa=NO`，不得仅凭 `SPX` 字样把它当作标普 500 或纳指。
- Binance 本次也存在 `SPXUSDT`，但分类不是 `INDEX`；关键词命中不是资产身份验证。
- 上述命名不跨来源互换；分析载荷和图片元数据必须保留实际 `source + instrument`。

## 对产品决策的影响

若基础资产必须与热度扫描使用同一来源，Binance 热度运行将无法按当前元数据加入纳指。若允许基础资产使用预先配置、结果明确展示的备用来源，则可在 Binance 热度运行中通过 Bitget `NDX100USDT` 或 OKX `US100-USDT-SWAP` 补充纳指，同时保持热度品种不换源。
