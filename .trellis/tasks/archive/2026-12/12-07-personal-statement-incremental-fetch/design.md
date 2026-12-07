# 技术设计：个人交割单自动增量拉新

## 1. 边界与数据流

保持现有三层职责，不引入新依赖、数据库表或后台任务：

```text
BitgetControlBar
  自动续拉：POST /api/bitget/sync {}
  显式区间：POST /api/bitget/sync { startTime }
        ↓
registerBitgetRoutes
  自动：maxUtime 与 now-90d 取较晚者
  显式：startTime 优先，wipe 语义不变
        ↓
BitgetSyncService.sync({ fromMs })
  history-position 拉取并幂等 upsert
  orders-history 覆盖 fromMs，并向本次新仓位最早 ctime 扩展
        ↓
onDataChanged → tradeRefreshToken → GET /api/bitget/trades
```

- UI 只表达“自动”或“显式区间”意图，不读取缓存、不计算最新一单，也不复制服务端锚点规则。
- 路由拥有缓存锚点和 90 天可查询边界；同步服务继续拥有交易所窗口切分、分页与幂等写入。
- Store 增加轻量存在性查询，供同步服务识别本次新仓位；不改表结构。

## 2. UI 契约

`src/ui/BitgetControlBar.tsx`：

- 同步范围下拉默认值为 `auto`，文案明确为“自动续拉（空库近 90 天）”；保留最近 7/30/90 天三个显式选项。
- 给下拉增加稳定的可访问名称“同步范围”。
- `auto` 点击同步时请求体为 `{}`，不要在浏览器发送伪造的 `startTime`。
- 选择固定天数时保持现有 `Date.now() - days * DAY` 请求方式。
- 按钮名称、加载态、结果提示、错误提示、清除密钥和成功后的 `onDataChanged()` 均保持不变。

这样空缓存可以直接使用默认 auto（服务端兜底 90 天），已有缓存时也可显式选固定区间补历史。

## 3. 自动起点与边界

`src/server/bitget-routes.ts` 在调用 `createSyncService(...).sync(...)` 前解析：

```ts
const now = Date.now();
const retentionFloor = now - 90 * DAY;
const fromMs = hasValidExplicitStartTime
  ? explicitStartTime
  : Math.max(bitgetPositionStore.maxUtime() ?? retentionFloor, retentionFloor);
```

- 有近期缓存：从精确的 `maxUtime` 开始，包含边界。
- 空缓存：从 `now - 90d` 开始。
- 缓存过旧：钳制到 `now - 90d`，不请求超出 history-position 保留范围。
- 显式 `startTime` 始终优先；现有负数 400、`wipe` 透传和异常 502 行为不变。
- 不新增 `incremental: true` 字段：省略 `startTime` 即表示自动模式，固定区间请求保持向后兼容。

## 4. 新仓位的订单完整性

仅从 `maxUtime` 拉订单会漏掉“早就开仓、最近才平仓”的新增仓位开仓单。处理顺序如下：

1. `collectRange(fromMs, toMs)` 返回本轮仓位。
2. 在 `upsertRows` 之前，通过 `BitgetPositionStore.hasPosition(id)` 区分已缓存行与本次新行。
3. 取本次新行的有效 `ctime`，计算 `ordersFromMs = min(fromMs, ...newCtimes)`；无新行时就是 `fromMs`。
4. 先按现有逻辑 upsert 仓位，再用 `collectOrders(ordersFromMs, toMs)` 拉订单。

该设计同时覆盖：

- 与最后一单同一 `utime`、此前未缓存的新行；即使 `utime == fromMs`，也会被识别为新行并覆盖其开仓时间。
- 已缓存的长持仓边界行不会导致每次自动同步都回拉到其旧 `ctime`。
- 普通短持仓新单的订单范围仍从 `fromMs` 开始，不改变现有分页与限频节奏。

`hasPosition` 使用主键 `select 1 ... limit 1`，不需要 migration；订单继续按 `orderId` 幂等 upsert。

## 5. 兼容、错误与回滚

- 不改变 `/api/bitget/trades` 响应、Trade ID、批注关联、队列排序/筛选。
- 不改变显式区间同步与 `wipe` 删除重拉语义。
- 仓位成功、订单失败时仍返回仓位结果和 `ordersError`。
- 无持久化结构迁移；回滚只需还原 UI、路由、store/service 与相应测试。
- 真实账户验证是可选手工烟测，自动化不得读取 `data/bitget-keys.json`。
