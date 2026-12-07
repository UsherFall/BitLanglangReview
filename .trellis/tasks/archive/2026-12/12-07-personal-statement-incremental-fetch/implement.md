# 实施计划：个人交割单自动增量拉新

## 有序清单

- [x] 1. 在 `tests/bitget-routes.test.ts` 增加自动同步路由测试：近期 `maxUtime` 精确作为 `fromMs`、空缓存回退 90 天、过旧缓存钳制 90 天、显式 `startTime` 优先。
- [x] 2. 修改 `src/server/bitget-routes.ts`，在省略 `startTime` 时通过 `bitgetPositionStore.maxUtime()` 计算自动起点；保留现有校验、错误与 `wipe` 行为。
- [x] 3. 在 `tests/app-bitget-mode.test.tsx` 覆盖默认 auto 请求体 `{}`、显式最近 7 天请求体包含对应 `startTime`，以及成功后的队列刷新。
- [x] 4. 修改 `src/ui/BitgetControlBar.tsx`：新增默认“自动续拉（空库近 90 天）”选项和“同步范围”可访问名称；auto 省略 `startTime`，固定天数保持原计算。
- [x] 5. 在 `tests/bitget-sync.test.ts` / `tests/bitget-position-store.test.ts` 增加边界与新仓位订单范围测试：同 `utime` 新行可入库且重复同步不重复；新行 `ctime` 早于 `fromMs` 时订单向前覆盖；已缓存边界行不扩大订单范围。
- [x] 6. 修改 `src/server/bitget-position-store.ts` 增加主键存在性查询，并在 `src/server/bitget-sync.ts` 于 upsert 前计算新仓位的订单拉取起点；保持订单失败非阻断。
- [x] 7. 自查 diff，确认没有改动数据源、Trade ID、队列筛选/排序、密钥与无关模块。

## 验证命令

```bash
npx vitest run tests/bitget-routes.test.ts tests/bitget-sync.test.ts tests/bitget-position-store.test.ts tests/app-bitget-mode.test.tsx
npx tsc --noEmit
npm test
git diff --check
```

项目没有独立 lint script；以 TypeScript、聚焦测试、全量 Vitest 和 diff whitespace 检查为质量门。

## 审查重点

- auto 请求的锚点只能来自服务端完整缓存，不得来自当前筛选后的 React 行。
- `fromMs = maxUtime`，不可 `+1ms`；同毫秒新行必须有测试。
- `maxUtime` 早于 90 天保留窗口时必须钳制，显式区间优先规则不能被自动锚点覆盖。
- 新仓位订单起点必须在仓位 upsert 之前确定，否则所有行都会被误判为已缓存。
- 已缓存边界仓位不能导致每次同步都回拉其完整持仓历史。
- 保持现有订单失败提示和成功后 `onDataChanged` 队列刷新。

## 风险文件与回滚点

- `src/server/bitget-routes.ts`：自动/显式起点解析错误会影响整个同步范围；步骤 1–2 可独立回滚。
- `src/ui/BitgetControlBar.tsx`：默认请求契约变化；步骤 3–4 可独立回滚，不影响旧显式请求。
- `src/server/bitget-sync.ts`、`src/server/bitget-position-store.ts`：订单回拉范围风险；无 schema 变更，步骤 5–6 可独立回滚。

## 启动前检查

- `prd.md` 已完成需求收敛，无阻塞问题。
- `design.md` 与本计划覆盖 UI、路由、store/service 和测试边界。
- `implement.jsonl` / `check.jsonl` 已配置真实 spec 与 research 条目。
- 用户明确批准最终规划后，才运行 `task.py start` 并进入实施。

## 验证结果

- 聚焦测试：4 个文件、24 项通过。
- `npx tsc --noEmit`：通过。
- `git diff --check`：通过。
- `npm test`：86 个文件、805 项通过；既有 `tests/level-alert-parity.test.ts` 因当前检出缺少被 gitignore 的 `.trellis/tasks/archive/2026-10/10-20-anomaly-level-tracker/research/pool/` 而在收集阶段失败，与本次 Bitget 改动无关。未伪造或重新生成该批量研究数据。
- 规范同步：`.trellis/spec/server/api-plugin.md` 已记录自动增量同步的七段可执行契约。
