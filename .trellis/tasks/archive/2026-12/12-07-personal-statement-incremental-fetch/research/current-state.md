# 现状勘查：Bitget 个人交割单同步

## 已确认现状

1. `src/ui/BitgetControlBar.tsx:60-92` 的 `handleSync` 用下拉天数计算 `startTime`，当前选项只有最近 7/30/90 天；成功后调用 `onDataChanged`。
2. `src/server/bitget-routes.ts:60-73` 接收 `{ startTime?, wipe? }`，省略起点时固定回退 `Date.now() - 90d`；路由依赖中已有 `bitgetPositionStore`，无需改装配根。
3. `src/server/bitget-position-store.ts:117-121` 已有 `maxUtime()`，tests/bitget-position-store.test.ts 已覆盖空库与有数据；仓位 upsert 主键为稳定内容摘要 ID。
4. `src/server/bitget-sync.ts` 同时同步 history-position 和 orders-history。仓位按满页二分窗口，订单按 7 天窗口和 `idLessThan` 分页；两者都幂等，订单失败不阻断仓位。
5. `.trellis/spec/frontend/state-management.md` 明确同步成功后由 `BitgetControlBar` bump `tradeRefreshToken`，App 重新请求 `/api/bitget/trades`，所以无需改 App 数据流。

## 历史决策

`.trellis/tasks/archive/2026-09/09-06-bitget-order-review/design.md` 第 4、9 节记录：首版刻意从固定 90 天窗口起步，`maxUtime` 增量断点留作后续优化；当时建议公式为 `fromMs = max(store.maxUtime(), now - 90d)`。本任务实现该 deferred item。

## 边界发现

- 不能用当前 React 列表最后一行当锚点：列表可能经过筛选或按收益、持仓时长等字段排序；完整缓存的 `maxUtime` 才是稳定的数据断点。
- 起点不能简单 `+1ms`：同一平仓毫秒可能有多行。保留原时间点重拉并靠稳定 ID 去重，才能发现同时间戳的未缓存行。
- 最后缓存可能已超过 Bitget history-position 最近 90 天的可查询范围，因此自动锚点需要与 `now - 90d` 取较晚者。
- 新仓位可能早于 `maxUtime` 开仓、晚于它平仓。若订单也只从 `maxUtime` 拉，会缺开仓单。订单起点需要覆盖“本次新出现仓位”的最早有效 `ctime`；应在仓位 upsert 前识别新行。
- 若直接对所有返回行取最早 `ctime`，已缓存的长持仓边界行会让每次自动同步都回拉很长订单历史。因此只让本次新行扩大订单范围。

## 相关规范

- `.trellis/spec/frontend/state-management.md`
- `.trellis/spec/frontend/component-guidelines.md`
- `.trellis/spec/frontend/quality-guidelines.md`
- `.trellis/spec/server/api-plugin.md`
- `.trellis/spec/server/persistence-and-imports.md`
