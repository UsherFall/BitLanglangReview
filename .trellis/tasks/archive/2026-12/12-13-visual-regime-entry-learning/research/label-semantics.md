# 入场标签语义：代表样本与无未来边界

日期：2026-12-13

## 研究方式

- 主库 `data/review.sqlite` 通过只读连接读取；没有写入主库。
- 没有调用视觉模型，没有修改 Runner、提示词或产品代码。
- 使用现有 `VisualChartRenderer` 生成真实 Chromium 裸 K PNG；每个视图固定 120 根。
- 每个周期只保留 `timestamp < positionOpenTime && timestamp + timeframeMs <= positionOpenTime` 的完成 K 线，与 `visualChartMetadata` 的无未来门一致。
- 图片、完整 metadata、原始记录 hash 与复盘标签保存在 gitignored 的 `research/out/label-semantics-samples/`；标签和笔记仅供人工规划复核，不作为被测 Agent 输入。

## 代表样本

| 样本 | 角色 | 方向 | 入场 anchor（UTC） | 4H PNG | 15m PNG |
| --- | --- | --- | --- | --- | --- |
| `paper:BTCUSDT:2020-05-12 16:00:position-1`（收敛反弹） | 正样本 | 多 | 2020-05-12 12:15 | [4H](out/label-semantics-samples/2020-05-12_position-1_positive_long_4H.png) | [15m](out/label-semantics-samples/2020-05-12_position-1_positive_long_15m.png) |
| `paper:BTCUSDT:2020-05-12 16:00:position-4`（承接短线） | 正样本 | 空 | 2020-05-15 08:00 | [4H](out/label-semantics-samples/2020-05-12_position-4_positive_short_4H.png) | [15m](out/label-semantics-samples/2020-05-12_position-4_positive_short_15m.png) |
| `paper:BTCUSDT:2020-08-03 12:00:position-31`（无逻辑） | 交易负样本 | 空；笔记为“这里应该做多的” | 2020-08-29 11:30 | [4H](out/label-semantics-samples/2020-08-03_position-31_negative_short_4H.png) | [15m](out/label-semantics-samples/2020-08-03_position-31_negative_short_15m.png) |

## 已确认的技术事实

1. 三个样本的 `entryTime == positionOpenTime` 且 `entryPrice == positionOpenPrice`；当前全部 68 个 Round 也满足该相等关系。因此当前数据不会在这两个字段之间产生不同的时间标签，但未来多 leg Round 仍需分别保存 Round origin 与 leg/fill 语义。
2. UI「开」标记使用 `positionOpenTime/positionOpenPrice`（`src/ui/free-replay-paper-trading.ts:245-257`），不是 `exitTime` 或收益反推点。
3. `position-1` 与 `position-31` 的 anchor 分别为 12:15、11:30，位于 4H K 线内部。严格无未来的 4H 图只能分别显示到 12:00、08:00 已完成的 K 线，不能把入场时尚未完成的 4H K 线补入。
4. 三个样本的 15m 最后一根完成 K 线收盘价都等于 `positionOpenPrice`；15m 因而可以表达实际入场触发蜡烛，而较高周期仍只使用当时已经完成的 K 线。
5. 现有图上的 `ANALYSIS ANCHOR` 是精确入场事件时刻，`LAST CLOSED` 是最后一根完成 K 线的开档时间；两者不同不是数据错误或未来泄漏。

## 用户已确认的语义（2026-12-13）

以 UI「开」标记对应的 **`positionOpenTime/positionOpenPrice`** 作为 Round 主入场 anchor 与评估 anchor；各周期独立裁剪完成 K 线。不要用上一根 4H 的收盘时间/价格替换实际 anchor，也不要为了对齐 4H 标记而纳入未完成 K 线。未来若出现加仓，Round 主 anchor 保持首次开仓 origin，额外 leg 的 `entryTime/entryPrice` 另存，不能静默混为一个点。
