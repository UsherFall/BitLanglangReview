# 技术设计：删掉主升浪候选与标线监控（选品只留热度）

## 1. 边界与总览

**删除（shrink / watch 专属）**

- 领域：`src/domain/coin-scan.ts`（粗筛、`ScanRow`、`ScanResponse`、`ShrinkScanParams`、`LevelWatchResponse/Params` 等）、`src/domain/level-alert.ts`（距线、尺子、跨所换算；`chart-drawing.tsx` 只在注释提到它，无 import）。
- 服务：`CoinScanService.scanShrink` / `scanWatch`，及只被它们使用的 `scanWindowFor`、`completedCandles`、`loadLinesByTimeframe`、`closeAt`、`measureLevelAlert`、`drawnLineSummary`、`closestRatio`、`drawingStore` 构造参数。保留 `scanBoxBrace`、`boxBraceOf`、`mapLimit`、`isIpBanned`、`BoxBrace*` 类型。
- 路由：`/api/scan` 的 `watch` / `shrink` 分支。`method=shrink|watch` 落入既有的 `Unsupported scan method` 400。保留 `heat`、`box`、`/api/scan/config`、`/api/scan/snapshots`。
- UI：`CoinScanPanel.tsx` 的 `CoinScanResults` 组件及其行渲染/format 函数；`src/ui/coin-scan-rows.ts`；`App.tsx` 的 `CoinScanResults` 分支、`demotedCoins`/`SCAN_DEMOTED_KEY`/`toggleDemotedCoin`、`drawTarget`/`drawTimeframe`/`openLevelDrawer` 与选品页 `level-drawer` 浮层、`toggleLeaderCoin`（仅 CoinScanResults 使用；`addLeaderCoin`/`removeLeaderCoin` 仍供复盘 `LeaderCoinPanel` 使用）。`CoinScanPanel` 的 `shrink` 参数与 `topN`/`minQuoteVolume24h` 状态/校验/query 拼接。`useScanWorkspace` 的 `method` 选择、`latestMethodTokenRef`、`shrink` 回退。
- 快照：`shrink`/`watch` 联合类型与守卫；`scan_snapshots` 的旧 method 允许值与旧行（迁移清理）；`SCAN_ACTIVE_METHOD_STORAGE_KEY` / `scan-active-method` 读写（单方法后不再需要；旧 localStorage 键留着无害、被忽略）。
- 测试：`tests/coin-scan-coarse.test.ts`、`coin-scan-results.test.tsx`、`coin-scan-rows.test.ts`、`coin-scan-service.test.ts`、`level-alert.test.ts`、`level-alert-parity.test.ts` 删除；其余按 §6 改写。
- 文档：`CONTEXT.md` 与 `.trellis/spec/**` 中已不存在的 Shrink Method / Level Alert / Level Watch / Coarse Screen 等术语与契约；`coin-scan.md` 重写为「选品 = 热度 + box API + 快照 + 范围偏好」。

**保留**

- 热度全链路：`MarketHeatService`、`HeatScanResults`、`HeatReviewDrawer`、`useHeatReview`、`VisualAnalysisPanel`、`CapitalFlowBadge`、`heat-review.ts`；`market-heat-service.ts` 不改池子/算法。
- 画线：`domain/drawing.ts`、`drawing-store.ts`、`chart-drawing.tsx`、`OtherCoinChart`、`TradeChart`、`FreeReplayChart` 不变（仅清理注释里对已删函数的引用）。`scan` 板数据保留（热度筛图抽屉 `board="scan"` + `drawable`，`HeatReviewDrawer.tsx:75-77`）。
- 龙头币：`leaderCoins` state/localStorage/`LeaderCoinPanel`/`addLeaderCoin`/`removeLeaderCoin`。
- 箱体蓄力 `box`：`domain/box-brace.ts`、`CoinScanService.scanBoxBrace`、路由 `box` 分支、`BoxScanResults.tsx`、`tests/box-brace*.test.ts`。
- `domain/scan-scope.ts` 的 `ScanScope`/`SCAN_SCOPES`/`isScanScope`/`scanScopeOf`/`MARKET_DATA_SOURCES`/`isMarketDataSource`/`DEFAULT_MARKET_DATA_SOURCE`/`defaultScanParams`/`ScanParams`（`defaultScanParams` 仍被 box 路由用来取 `minQuoteVolume24h` 默认值；仅删除 `COARSE_*` 常量）。`scan-pool.ts`、`market-session.ts`、`market-class.ts` 不变（heat/box 继续按休市剔除）。
- 用户画线数据、`review.sqlite` 中 heat 快照。

## 2. 契约变更

### 2.1 `/api/scan`

| method | 行为 |
| --- | --- |
| `heat` | `scope` 只接受合法值 `crypto`/`equity`（非法值仍 400，保持 `scan-routes.ts:80-82`）；**两种 scope 都正常计算热度**，不再 `scope !== 'crypto'` 400。热度结果与当前完全一致（全市场、Top80/Top120、休市剔除），`scope` 不进入 Heat payload。保存快照时 `scope` 记请求解析出的 scope（原来硬编码 `'crypto'`）。 |
| `box` | 不变（不写快照）。 |
| `shrink` / `watch` | 走 `Unsupported scan method` 400（不再有专门分支）。 |
| 其他 | 400 `Unsupported scan method`。 |

查询参数不变：`method`、`scope`、`source`、`anchor`；heat 不使用 `topN`/`minQuoteVolume24h`。响应结构不变（Heat payload 仍由 `{...result, source, anchor, scannedAt}` 组成）。

### 2.2 快照

`src/domain/scan-snapshot.ts`：

```ts
export const SCAN_SNAPSHOT_VERSION = 1 as const;
export const SCAN_SNAPSHOT_METHODS = ['heat'] as const;
export type ScanSnapshotMethod = (typeof SCAN_SNAPSHOT_METHODS)[number]; // 'heat'
type ScanSnapshotBase = { version; scope: ScanScope; source: MarketDataSource; anchor: number; anchorExplicit: boolean; scannedAt: string; savedAt: string };
export type ScanSnapshot = ScanSnapshotBase & { method: 'heat'; data: HeatScanPayload };
export type ScanSnapshots = Partial<Record<ScanSnapshotMethod, ScanSnapshot>>;
```

- `isScanSnapshot`：保留 envelope 校验（version/method/scope/source/anchor/anchorExplicit/scannedAt/savedAt、`data.scannedAt === value.scannedAt`），heat 分支原样保留；删除 scan-row 守卫（`isScanRow`/`isScanRows`/`isAlertOrNull`/`ALERT_STATES`/`isOptionalStringArray`）。
- `readScanSnapshots`：非 `'heat'` 的键视为旧数据**静默忽略**（不计 `malformed`）；只有 heat 条目结构非法或 envelope 非法才置 `malformed=true`。→ 旧 shrink/watch 条目不会触发「部分上次扫描结果无效，已忽略」。
- 删除 `selectInitialMethod` / `snapshotForMethod`（单一方法不需要）；`hydrateScanWorkspace` 只看 `snapshots.heat`。
- 旧 heat 快照（`scope='crypto'`）仍通过守卫；新 heat 快照可有 `scope='equity'`。

`src/server/scan-snapshot-store.ts`：

- 新库建表：
  ```sql
  create table if not exists scan_snapshots (
    method text primary key check (method = 'heat'),
    version integer not null,
    saved_at text not null,
    snapshot_json text not null
  );
  ```
- 旧库迁移（构造时，幂等）：读取 `sqlite_master` 中 `scan_snapshots` 的 SQL；若存在且不是 heat-only 约束（含 `'shrink'`/`'watch'`），在事务内：建 `scan_snapshots_next`（heat-only 同构）→ `insert ... select method, version, saved_at, snapshot_json from scan_snapshots where method = 'heat'` → `drop table scan_snapshots` → `alter table scan_snapshots_next rename to scan_snapshots`。**只保留 heat 行**，旧 shrink/watch 行随迁移删除；解析失败的 heat 行可以按原样保留（后续 `list()` 仍跳过），迁移不解析 JSON。必须在事务内完成；失败要抛出（不静默破坏）。
- `save()`：`isScanSnapshot` 校验后 upsert（不变，现在只接受 heat）。
- `list()`：`row.method !== 'heat'` 跳过；`version`/JSON/`isScanSnapshot`/method 一致性检查保持；返回 `{ heat?: … }`。
- `close()`、`:memory:` 行为不变。

### 2.3 UI 表单与状态

`src/ui/CoinScanPanel.tsx`（重写为纯展示受控面板）：

- Props：`scope`、`source`、`anchorInput`、`scanning`、`error`、`warnings`、`onScopeChange`、`onSourceChange`、`onAnchorInputChange`、`onScan`（删除 `method`/`topN`/`minQuoteVolume24h`/对应回调）。
- DOM：保留「品种」（加密/股票）与「行情源」两行按钮；新增静态「方法」行显示「热度」（不再有 `<select>`）；参数区只保留「扫描时间点」`datetime-local`；保留「扫描」按钮、warnings/error；`data-testid`/class 尽量沿用现有 `.coin-scan-*`。
- 帮助文案（heat-only）：
  - 保留原热度说明：`市场温度看整体（成交额 Top80），活跃榜帮你先看图（Top120）：按相对自身的成交额与波幅排序；近4h只提示加速/降温，不判断买卖点。`
  - 范围如实说明：`热度按当前行情源的全市场活跃榜扫描（只剔除休市品种，开市的美股/韩股也在内）；「加密/股票」切换目前只记录偏好，按品种筛选待后续任务。`
  - 删除所有 shrink/watch 文案、粗筛/指标说明、`DEFAULT_COARSE_PARAMS`/`scanTimeframes`/`LevelAlert` 引用。
- 结果区空态由 App 负责（见下）。

`src/ui/use-scan-workspace.ts`（单方法 heat）：

```ts
export type ScanWorkspace = {
  ready: boolean; hydrationWarning: string | null;
  result: ScanSnapshot | null;
  scope: ScanScope; source: MarketDataSource; anchorInput: string;
  scanning: boolean; error: string | null; warnings: string[];
  changeScope: (scope: ScanScope) => void;
  changeSource: (source: MarketDataSource) => void;
  setAnchorInput: (value: string) => void;
  scan: () => Promise<void>;
};
```

- 初始 `scope='crypto'`、`source=DEFAULT_MARKET_DATA_SOURCE`、`anchorInput=''`；删除 `method` 状态、localStorage method 读写、`latestMethodTokenRef`、`applyDefaults`。
- 首次进入选品：并行 `GET /api/scan/snapshots` + `GET /api/scan/config`；`hydrateScanWorkspace({snapshots, configSource})` → 有 heat 快照则恢复 scope/source/anchorInput/result/warnings；否则用 config/default 与空结果。仍**不自动 `/api/scan`**；StrictMode 语义保持现有 hydrate 保护。
- `changeScope(next)`：仅更新 scope 并清 `error`；**不清 result、不清 warnings、不关闭筛图、不回退方法**（scope 不是本期热度的扫描维度）。`changeSource(next)`：仅更新 source 并清 `error`（与现状一致，保留已显示结果与快照）。
- `scan()`：校验 anchor（空 = 实时；无效 → error 且不发请求）；`URLSearchParams({ method: 'heat', scope, source })` + 可选 `anchor`；`scanning=true`、清 error/warnings、保留旧 result；成功后 `buildScanSnapshot({method:'heat', scope: scopeAtStart, source: sourceAtStart, anchor: requestedAnchor}, payload, savedAt)`；当 token 仍是当前请求时更新 `result`、`warnings=collectScanWarnings(payload)`、`error=null`、`scanning=false`、`hydrationWarning=null`；失败且是当前请求 → `error` + `scanning=false`，旧 result/warnings 留存。请求在途时切 scope/source 不使结果作废（token 只看请求新旧）；卸载后忽略响应。
- 离开选品再回来保留内存状态（现状）；不额外 persist scope 到 localStorage（scope 通过 heat 快照恢复；未扫描的 scope 选择不持久，属于表单临时态——与切换 source 类似）。

`src/ui/scan-snapshot-view.ts`：

- 删除 `LevelWatch*`/`ScanResponse`/`ShrinkScanParams`/`defaultScanParams`/`topNInput`/`defaultsFor`/`selectInitialMethod`/`snapshotForMethod`/`SCAN_ACTIVE_METHOD_STORAGE_KEY`。
- `ScanFormState = { scope: ScanScope; source: MarketDataSource; anchorInput: string }`。
- `formFromSnapshot(snapshot)`：`{ scope: snapshot.scope, source: snapshot.source, anchorInput: snapshot.anchorExplicit ? toLocalDateTimeInput(snapshot.anchor) : '' }`（不再强制 heat→crypto）。
- `hydrateScanWorkspace({ snapshots, configSource })`：有 `snapshots.heat` → `{...formFromSnapshot, result}`；否则 `{ scope:'crypto', source: isMarketDataSource(configSource) ? configSource : DEFAULT_MARKET_DATA_SOURCE, anchorInput:'', result: null }`。
- `buildScanSnapshot(context: { scope; source; anchor: number | null }, payload: HeatScanPayload, savedAt)`：heat 分支原逻辑，但 `scope` 用 `context.scope`（而非固定 `'crypto'`）；`source`/`anchor`/`scannedAt` 优先用响应回显，缺失时回退 context/savedAt；剥离 `snapshotWarning`；保留 `warnings`。
- 保留 `SCAN_SCOPE_LABELS`、`SCAN_SOURCE_LABELS`、`anchorScanLabel`、`snapshotContextLabel`、`localDateTimeLabel`、`toLocalDateTimeInput`、`collectScanWarnings`、`SNAPSHOT_LOAD_WARNING`、`SNAPSHOT_PARTIAL_WARNING`。

`src/ui/App.tsx`：

- 扫描结果区：`scan.ready ? (scanResult ? <HeatScanResults .../> : <div className="empty-state">在左侧选择参数并点击「扫描」</div>)`；删除 `CoinScanResults` import/分支。
- 删除 `SCAN_DEMOTED_KEY`、`demotedCoins` state/effect、`toggleDemotedCoin`、`toggleLeaderCoin`、`drawTarget`/`drawTimeframe`/`openLevelDrawer` 与选品页 level-drawer JSX（无入口后为死代码）。保留 `leaderCoins`、`addLeaderCoin`、`removeLeaderCoin`、`LEADER_COINS_KEY` 及复盘 `LeaderCoinPanel`。
- `useHeatReview` 调用/渲染：单方法后 `scanResult?.method === 'heat' ? scanResult : null` 可简化为 `scanResult`（类型已是 heat）；`HeatReviewDrawer` 条件去掉 `!drawTarget` 与 method 判断。
- `CoinScanPanel` 调用改为新 props；`warnings` 拼接 hydrationWarning 不变。
- 删除 `HeatScanResults` 的 `onDrawLevel`/画线相关旧入口无影响（热度本来没有该回调）。

`src/ui/styles.css`：删除只匹配已删 DOM 的规则（如 `.coin-scan-table*`、`.coin-scan-level*`、`.coin-scan-coarse`、`.coin-scan-detail-*`、`.coin-scan-more`、`.coin-scan-drawn`、`.coin-scan-snapshot-context`、`.coin-scan-metric-help`、`.level-drawer*` 若无其他使用者）。**先 grep 使用者**；保留 `.coin-scan-panel`/`.coin-scan-scope*`/`.coin-scan-help`/`.coin-scan-params`/`.save-button` 等仍在用的样式，以及所有 heat/heat-review 样式。CSS 清理是可选低风险项，若不确定就保留。

## 3. 服务端文件细节

### `src/server/coin-scan-service.ts`

- 构造函数：`constructor(tickerSource, candleSource, rateLimitGate: Pick<RateGate, 'takeWarnings' | 'reason'> = binanceRateGate)`（去掉 `drawingStore`）。
- 删除 `scanShrink`、`scanWatch`、`scanWindowFor`、`completedCandles`、`loadLinesByTimeframe`、`closeAt`、`measureLevelAlert`、`drawnLineSummary`、`closestRatio`。
- 保留 `BoxBraceScanParams/Row/Response`、`scanBoxBrace`、`boxBraceOf`、`mapLimit`、`isIpBanned`、模块常量（`SCAN_CONCURRENCY=5`；`SCAN_WINDOW`/`GATED_SCAN_WINDOW` 若仅被删除函数使用可删）。
- 清理 imports：移除 `coin-scan`、`level-alert`、`canonicalInstrument`、`marketSession`、`ReviewTimeframe`、`Candlestick`（若不再用）；`timeframeMs`、`isCandleInSession`、`isMarketOpen`、`scanScopeOf` 仍供 box 使用。
- 更新注释：不再提 shrink/watch/距线。

### `src/server/app-plugin.ts`

- `new CoinScanService(tickerSource, candleSource, gate)`（去掉 `drawingStore` 参数）；`drawingStore` 仍由其他模块使用，不动其创建。

### `src/server/scan-routes.ts`

- 删除 `watch` 分支与 `shrink` 分支；`box` 分支保留（`method !== 'box'` → 400 `Unsupported scan method`）。
- heat：去掉 `scope !== 'crypto'` 400；快照 `scope` 用请求 scope（非硬编码 `'crypto'`）；`anchor`/`source`/`scannedAt`/`saveAndSend` 逻辑不变。
- 顶部仍校验 `scope` 合法性（`isScanScope`）；`defaultScanParams(source, scope)` 仍供 box 默认 `minQuoteVolume24h`。
- 删除未用 imports（`type MarketDataSource` 等仍需按实际保留）。
- 注释更新（不再描述 shrink/watch）。

### `src/domain/scan-scope.ts`

- 删除 `COARSE_SCREEN_WINDOW_DAYS`、`COARSE_SCREEN_PCT_RANGE`、`COARSE_SCREEN_PCT_NET`、`COARSE_POS_RANGE_FLOOR` 及大段粗筛注释；`SCAN_PARAM_DEFAULTS` 保留（box 路由/默认值用，注释改为「选品剩余扫描方法（box）的 minQuoteVolume24h 默认值」）；其余导出不变。
- 删除前 grep 确认没有其他使用者（若仍有，按需保留/移植）。

### `src/domain/scan-snapshot.ts` / `src/server/scan-snapshot-store.ts`

按 §2.2。另：`src/ui/heat-review.ts` 使用 `ScanSnapshot`；单方法后其 `HeatScanSnapshot` 类型仍成立，无需功能改动（可简化 `method === 'heat'` 判断，但非必需）。

### 注释清理

- `src/domain/drawing.ts:54` 注释提到 `pointTimeMs` in `level-alert.ts` → 改为不引用已删文件。
- `src/ui/chart-drawing.tsx:29` 注释提到 `pointTimeMs` → 改为描述「秒→毫秒转换只在一处」或直接删除该引用。
- 其它 grep `level-alert|主升浪|标线监控|shrink|watch` 在 `src/**` 的残留（`watch` 是常见英文词/LevelAlertState 旧值，需人工判断；删除只属于旧功能的）。

## 4. 旧数据 / 兼容

- **旧 SQLite 库**：`ScanSnapshotStore` 构造时迁移（§2.2）；旧 shrink/watch 行被删除；旧 heat 行保留且仍可 `list()`；迁移幂等（已迁移库再次打开不重建）。
- **旧客户端/旧 localStorage**：`scan-active-method` 残留被忽略（不再读取）；旧 heat 快照 `scope='crypto'` 正常水合；旧 shrink/watch 快照即使被某层返回也会被 `readScanSnapshots` 静默忽略。
- **API 兼容**：`method=shrink/watch` 从 200 变 400（按用户要求删除）；`method=heat&scope=equity` 从 400 变 200（保留品种切换的必需变化）；其余不变。
- **回滚**：改动集中在版本控制内，回滚即 `git revert`/恢复分支；迁移会删除旧行（不可逆），但快照只是缓存，无业务损失。

## 5. 测试策略

- 删除专属测试：`coin-scan-coarse.test.ts`、`coin-scan-results.test.tsx`、`coin-scan-rows.test.ts`、`coin-scan-service.test.ts`、`level-alert.test.ts`、`level-alert-parity.test.ts`。
- 重写/精简：
  - `tests/coin-scan-panel.test.tsx`：只测面板（品种/行情源/扫描时间点/静态热度/无旧方法参数/帮助文案/回调/扫描中/error/warnings）。
  - `tests/scan-routes.test.ts`：heat（crypto/equity 均 200；legacy shrink/watch 400；scope 写入快照；参数校验；保存失败 warning；source/anchor 回显；snapshot 读取）；box 路由回归；config 与 snapshots 前缀顺序。删除 shrink/watch/粗筛/距线用例。
  - `tests/scan-snapshot.test.ts`：heat guard（crypto/equity scope 均可；坏 heat 拒；旧 shrink/watch 行/键不再被当作合法；`readScanSnapshots` 静默忽略旧 method 键、坏 heat 标 malformed）。
  - `tests/scan-snapshot-view.test.ts`：`formFromSnapshot`（heat crypto/equity、显式/实时 anchorInput）、`hydrateScanWorkspace`（有/无快照、config 回退）、`buildScanSnapshot`（scope 用 context、响应回显优先、snapshotWarning 剥离）、labels。
  - `tests/scan-snapshot-store.test.ts`：heat 存取/坏行；**旧三方法表迁移**（建旧 schema + 插 heat/shrink/watch 行 → 新 store 构造 → 只剩 heat；再次打开幂等；新 schema 只有 heat 约束）。
  - `tests/use-scan-workspace.test.tsx`：水合不自动扫；`changeScope` 保留结果/不关筛图/不清 warnings；`changeSource` 保留结果；heat 扫描成功/失败/锚点校验/显式与实时 anchor/竞态（旧请求不覆盖新请求）/卸载/StrictMode/恢复 warnings；scope=equity 请求携带正确 query 且成功。
  - `tests/app-scan-persistence.test.tsx`：App 级 heat 快照恢复（scope=equity 也恢复）、不自动 `/api/scan`、旧 shrink/watch 快照数据不报错不显示警告、刷新恢复；保留 AI runId 相关测试（它们用 heat fixture）。
  - `tests/scan-snapshot-fixtures.ts`：只保留 heat fixture 与共用常量；删除 `makeScanRow`/`makeShrinkSnapshot`/`makeWatchSnapshot`。
  - 其他引用旧 fixture 的测试（`app-heat-review.test.tsx`、`heat-review*.test.tsx`、`use-heat-review.test.ts`）只需改 import，行为不变。
  - `tests/scan-scope.test.ts`：删除 coarse constants 用例；其余保留。
  - `tests/box-brace-service.test.ts`：构造参数仍是 2 个（本来就只用 2 个），应无需改；跑通确认。
- 目标：所有删除后留下的测试全绿；`npx tsc --noEmit` 0 errors。

## 6. 文档同步

- `CONTEXT.md`：重写 **Instrument Scan**（只保留 heat 选品 + box API + 快照；说明品种切换当前只记录偏好）、**Activity Candidate**（不再提 Shrink Method 互补）、**Box-braces**（不再对比 Shrink Method）；删除 **Shrink Method**、**Level Alert**、**Level Watch**、**Coarse Screen** 条目；修正 **TradFi Instrument** / **Session Gating** / **Scan Pool Policy** / **Session-only Series** 中只属于 shrink 的句子（例如「never reaches the Coarse Screen」「skippedInstruments」等），按 heat/box 的实际行为改写；搜索 `主升浪|标线监控|标线候选|shrink|watch|距线|粗筛|Coarse` 确保无残留旧术语（`watch` 英文词如「watch list」按语境清理）。
- `.trellis/spec/server/coin-scan.md`：重写为选品当前真实契约：模块范围（选品=热度；box API；shrink/watch 已删除）、签名（heat/box/config/snapshots）、请求参数（含 heat 接受两种 scope、scope 仅记录偏好）、heat 响应引用 `market-heat.md`、box 算法与接口保留、快照 heat-only 与迁移、测试要求、错误矩阵、设计决策（保留有关 box/选题的历史条目；删除 shrink/watch/距线/粗筛条目）。
- `.trellis/spec/server/api-plugin.md`：路由行与 Store 注入说明更新（`shrink/watch` 删除、`heat` 接受 scope 偏好、`ScanSnapshotStore` 只 heat、`CoinScanService` 仅 box）。
- `.trellis/spec/server/persistence-and-imports.md`：`scan_snapshots` 表定义 heat-only、迁移语义、旧行清理。
- `.trellis/spec/server/market-heat.md`：只需核对「选品 heat」仍准确（`scope` 偏好不影响池子）；如有「crypto scope only」表述按新语义更新。
- `.trellis/spec/frontend/state-management.md`：Scan Workspace 段全面改为单方法：表单状态、`changeScope`/`changeSource` 语义、hydrate/build/guard、移除 `scan-active-method`、demoted/drawTarget 删除、leader 保留；Heat Chart Review 段中「switching method」措辞更新。
- `.trellis/spec/frontend/component-guidelines.md`：Instrument Scan Panel 段按新面板重写（无方法下拉、无 shrink 参数、品种切换保留但仅记录偏好、热度说明）；画线段去掉「距线 scan 测量」相关旧表述但保留 `board` 契约与 `pointTimeMs` 注释清理（或改为通用说明）。
- `.trellis/spec/domain/trade-and-review-model.md`：画线段删除「选品 scan 测量 only scan board」中关于距线测量的旧句/改为「scan 板供热度筛图画线，review 板供复盘/回放」；`brush never becomes LevelLine` 句子改为不再提已删 `LevelLine`/标线监控。
- `.trellis/spec/guides/index.md` 或其他文件若引用旧术语，按 grep 清理。
- 历史归档任务/规范研究目录不改写（history stays）；仅当前 `spec/` 与 `CONTEXT.md`。

## 7. 风险与回滚点

- 删除面大，建议顺序：领域/快照 → 服务端 → hook/面板/App → 测试 → 文档；每步后 `npx tsc --noEmit`。
- 快照迁移必须在事务中，且不能因旧行 JSON 损坏而失败（只按 method 过滤，不解析）。
- 不要在实现时顺手修改 `MarketHeatService` 的池子或 `defaultScanParams` 的数值；品种筛选是下个任务。
- 不动 `alt-review`、`analysis/`、`public/`、`浪浪山寨山地图.html`、`vite.config.ts` 等无关改动。
- 测试基线：`tests/bcoin-sync.test.ts` 的 Windows 路径断言是既有失败（见 12-30 日志），不作为本任务回归；删除 `level-alert-parity` 后不再有缺 fixture 失败。
