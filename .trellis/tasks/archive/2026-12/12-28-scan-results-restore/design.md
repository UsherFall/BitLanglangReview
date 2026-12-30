# 设计：选品扫描结果刷新后保留

## 1. 结论与边界

把每次成功的选品扫描视为一份**不可变的结果快照**，在服务端按方法保存最新一份，页面进入选品时读回；扫描表单与结果由同一个 `ScanSnapshot` 描述。恢复不调用 `/api/scan`，只有用户点击「扫描」才产生新请求并覆盖对应方法的快照。

- 存储：`data/review.sqlite` 新增独立表 `scan_snapshots`，每个方法一行（`shrink` / `watch` / `heat`）。不修改现有任何表。
- 数据流：`GET /api/scan` 成功 → 路由构造快照并写入 SQLite → 原响应返回（附加 heat 的 `scannedAt`）；页面进入选品 → `GET /api/scan/snapshots` → 前端水合。
- UI：新建 `useScanWorkspace` 统一拥有扫描表单、当前方法/结果、快照表与水合/扫描请求；`CoinScanPanel` 改为受控表单，不再自己持有扫描状态。`CoinScanResults` / `HeatScanResults` 保持结果展示职责，并显示快照语境。
- AI 行情分析：服务端 runs 已持久化（含 PNG、items、events），只把浏览器丢失的**指针** `visualAnalysisRunId` 存到 localStorage 并在加载时恢复；不新增 AI 后端、不自动新建 run。
- 顶层入口不变：打开应用仍是交易复盘；用户点「选品」时恢复全部选品现场。不改 `reviewMode` 的默认值。

## 2. 快照模型（`src/domain/scan-snapshot.ts`，新文件）

```ts
export const SCAN_SNAPSHOT_VERSION = 1 as const;
export const SCAN_SNAPSHOT_METHODS = ['shrink', 'watch', 'heat'] as const;
export type ScanSnapshotMethod = (typeof SCAN_SNAPSHOT_METHODS)[number];

type ScanSnapshotBase = {
  version: typeof SCAN_SNAPSHOT_VERSION;
  scope: ScanScope;
  source: MarketDataSource;
  anchor: number;             // 已解析的扫描锚点 epoch ms
  anchorExplicit: boolean;    // 请求里是否明确带了合法 anchor
  scannedAt: string;          // 该结果生成时间，等于响应 scannedAt
  savedAt: string;            // 服务端首次落库时间（只用于排序/审计）
};

export type ScanSnapshot =
  | (ScanSnapshotBase & { method: 'shrink'; data: ScanResponse })
  | (ScanSnapshotBase & { method: 'watch'; data: LevelWatchResponse })
  | (ScanSnapshotBase & { method: 'heat'; data: HeatScanPayload });

export type ScanSnapshots = Partial<Record<ScanSnapshotMethod, ScanSnapshot>>;
export type ScanSnapshotsResponse = { snapshots: ScanSnapshots };
```

- `HeatScanPayload` 补上必需的 `scannedAt: string`：`GET /api/scan?method=heat` 在 `{...result, source, anchor, scannedAt}` 中返回；`/api/market-heat` 不返回它，不受影响。
- 三个扫描响应类型增加可选的瞬态 `snapshotWarning?: string`（只在快照写入失败时出现，不写入快照）。
- 导出 `isScanSnapshot` / `isScanSnapshotMethod` 运行时守卫：校验 version、method、scope/source、正数 anchor、布尔 `anchorExplicit`、ISO 字符串，以及 data 的方法匹配；并校验渲染直接读取的行/统计字段（价格与涨跌、`levelAlerts` 的五个扫描周期、`alertTimeframes`/`drawnTimeframes`、`drawnLineCount`、可选 `coarse`、Heat 行与统计/skips/warnings/activity）。损坏/版本不符在边界返回 `null`；不校验不会渲染的深层字段（如 alert 的 line 明细）。
- 不在快照中保存：龙头/降权（继续 localStorage，渲染时应用）、展开行、显示更多、热度排序/筛选、选中的 AI run（单独指针）、当前 `reviewMode`。

### 2.1 快照如何由请求构造

| 字段 | shrink | watch | heat |
| --- | --- | --- | --- |
| `method` | `'shrink'` | `'watch'` | `'heat'` |
| `scope` | route 解析后的 scope（也在 `params.scope`） | route 解析后的 scope（watch 响应不回显 scope，写元数据） | `'crypto'`（heat 只允许 crypto） |
| `source` | route 解析后的 source（`params.source`） | route 解析后的 source | route 解析后的 source |
| `anchor` | `response.params.anchor`（已解析） | `response.params.anchor` | `response.anchor`（route 附加） |
| `anchorExplicit` | route 的 `anchor !== undefined` | 同左 | 同左 |
| `scannedAt` | `response.scannedAt` | `response.scannedAt` | route 新生成 `scannedAt` |
| `savedAt` | 落库时刻 | 落库时刻 | 落库时刻 |

`anchorExplicit` 不能从 `anchor` 是否等于当前时间推断；它必须来自请求是否带 anchor。这是实时扫描恢复后「扫描时间点」仍为空、手动重扫=现在的依据。非法 anchor 字符串按现有解析规则等同未提供（`parseOptionalNumber` → undefined），因此 `anchorExplicit=false`。

## 3. 服务端存储（`src/server/scan-snapshot-store.ts`，新文件）

```sql
create table if not exists scan_snapshots (
  method text primary key check (method in ('shrink', 'watch', 'heat')),
  version integer not null,
  saved_at text not null,
  snapshot_json text not null
);
```

```ts
class ScanSnapshotStore {
  constructor(filename = resolveDataPath('review.sqlite'));
  save(snapshot: ScanSnapshot): void;      // INSERT ... ON CONFLICT(method) DO UPDATE
  list(): ScanSnapshots;                   // 逐行解析，坏行跳过，不让一行坏数据拖垮其它方法
  close(): void;
}
```

- `PRAGMA journal_mode=WAL`；独立表，不 `ALTER`/读写现有表。`save` 按 `method` 覆盖 → 天然“每方法最新一份”。
- `list()` 对每行：`version === SCAN_SNAPSHOT_VERSION`，JSON.parse 不抛，`isScanSnapshot` 通过，且 `snapshot.method === row.method`；否则忽略该行（不抛到路由）。读取永远不删除坏行；下一次成功扫描会覆盖它。
- 数据库打开/查询本身抛出的错误由路由转成可读 500；页面据此降级为空且仍可扫描（见 §6）。
- `app-plugin.ts` 在现有 store 旁构造 `scanSnapshotStore` 传入 `registerScanRoutes`；在 `httpServer` close 时关闭。它不依赖服务端进程内缓存，因此重启后仍可恢复。

## 4. HTTP 契约（`src/server/scan-routes.ts`）

### 4.1 路由顺序

`/api/scan/config` → `/api/scan/snapshots` → `/api/scan` → `/api/market-heat`

Connect 按前缀匹配；`/api/scan/snapshots` 必须放在 `/api/scan` 之前，否则会被扫描路由吞掉。同步更新 `.trellis/spec/server/api-plugin.md` 的注册顺序表。

### 4.2 `GET /api/scan/snapshots`

- 仅 `GET`；否则 405。
- 200 `{ snapshots: ScanSnapshots }`（只含有效方法）。
- 读取失败：500 `{ error: 'Failed to load scan snapshots' }`（可读信息）；不修改任何状态。
- 不提供写/删端点：快照只由成功扫描产生，不能由客户端伪造覆盖。

### 4.3 `GET /api/scan` 的保存语义

路由在成功拿到结果后、`send(200, ...)` 前保存快照：

1. `shrink`：`scanShrink` 成功后保存，`data = response`。失败/400/502 不保存，旧快照保留。
2. `watch`：`scanWatch` 成功后保存，`data = response`。`scope` 取请求解析值；`anchorExplicit` 取请求 anchor 是否有效。
3. `heat`：`computeHeat` 成功后先 `scannedAt = new Date(now()).toISOString()`，响应 `{...result, source, anchor: resolvedAnchor, scannedAt}`，再用它作为 `data` 保存。heat 请求的 topN/volume 参数不存在，不存；`scope` 为已校验的 crypto。
4. `box`：当前无面板入口，不在本次快照范围；保持原行为，不写快照。
5. 保存失败（SQLite 或校验错误）：`scan` 仍返回 200 和结果，附 `snapshotWarning`，不覆盖旧快照（SQLite 写入失败时旧行不动）；记下错误，UI 显示“本次结果未能保存，刷新后可能只看到上次结果”。不静默成功。
6. 保存字段以服务端已解析的响应为准，不用客户端回传值。

保存前需要把 `now`（可注入）用于 `scannedAt`/`savedAt`，便于测试确定时间。

## 5. 前端工作区（`src/ui/use-scan-workspace.ts`，新文件）

### 5.1 拥有的状态

```ts
useScanWorkspace(active: boolean): {
  ready: boolean;                 // 首次读取快照已完成（成功或降级）
  hydrationWarning: string | null;
  snapshots: ScanSnapshots;
  result: ScanSnapshot | null;    // 当前显示的那一份（可与 snapshots 里最新一份不同）
  method: ScanSnapshotMethod;
  scope: ScanScope;
  source: MarketDataSource;
  topN: string;
  minQuoteVolume24h: string;
  anchorInput: string;
  scanning: boolean;
  error: string | null;
  warnings: string[];
  changeMethod(method): void;
  changeScope(scope): void;
  changeSource(source): void;
  setTopN(value: string): void;
  setMinQuoteVolume24h(value: string): void;
  setAnchorInput(value: string): void;
  scan(): Promise<void>;
}
```

- App 的 `scanResult`、`scanScope`、`scanSource` 移除，改由该 hook 提供。App 保留 `reviewMode`、visual-analysis、drawing 等职责；画线抽屉的 `candleSource` 用 hook 的 `source`。
- `CoinScanPanel` 改为受控组件：接收上述值 + `scanning/error/warnings` + change 回调，不再自己 fetch `/api/scan` 或 `/api/scan/config`。验证/请求构造/请求放在 hook（或从 `CoinScanPanel` 抽出的纯 helper）中。`CoinScanResults` 仍接收结果数据，`HeatScanResults` 仍接收 `MarketHeatResult` + `label`。
- 当前 `method` 的本地 state 删除；不再存在 App 与面板两份参数状态。

### 5.2 进入选品与历史恢复

1. 当 `active` 第一次变为 true：并行 `GET /api/scan/snapshots` 和 `GET /api/scan/config`（后者失败沿用旧规则，默认源）。`ready=false` 时 App 显示「正在恢复上次扫描…」，不渲染可交互表单，避免水合与用户输入竞态。
2. 读取快照成功：用 `isScanSnapshot`/响应守卫筛选；失败或非法响应 → 快照 `{}` + `hydrationWarning`，仍置 `ready=true`，允许正常扫描。成功快照的 `data.warnings` 也随结果恢复（例如限频退避）。
3. 选初始 method：localStorage `scan-active-method` 若是合法方法且该次选择仍应生效则使用；否则取 `savedAt` 最新的快照方法；否则 `shrink`。不使用最新快照的 `savedAt` 覆盖已保存的当前方法选择。
4. 如果初始方法有快照：用快照重建 `scope`、`source` 与表单值，显示该快照；忽略 config 返回的 source（恢复的是当时的来源，不是当前启动默认）。如果该方法的快照不存在：用 config/source 默认值和默认参数（`defaultScanParams(source, scope)`），`anchorInput=''`，结果 `null`。
5. 若 localStorage 选择的是 `heat` 但当前 scope 为 equity（不应出现），以 crypto 初始化或回落到 `shrink`；规则与现有 heat 仅 crypto 的限制一致。
6. 快照读回失败不阻塞手动扫描；不要因为快照 GET 失败让 `scan()` 失败。
7. localStorage 读写 helper 全部 try/catch（现有 `loadStoredStringList` 风格）；坏 key 忽略。

**水合后的表单还原**（`snapshotToForm`）：

- `scope = snapshot.scope`、`source = snapshot.source`、`method = snapshot.method`。
- `shrink`：`topN = params.topN == null ? '' : String(params.topN)`；`minQuoteVolume24h = String(params.minQuoteVolume24h)`。
- 其它方法：`topN` / `minQuoteVolume24h` 取当前 source+scope 的默认值（这两个输入不显示，仅保持状态一致）。
- `anchorInput = snapshot.anchorExplicit ? toLocalDateTimeInput(snapshot.anchor) : ''`。`toLocalDateTimeInput` 用浏览器本地时间生成 `YYYY-MM-DDTHH:mm`（与现有 `datetime-local` 输入一致）；`anchorInput` 空表示下次扫描取现在。`anchor` 本身仍用于结果页展示的「锚点/扫描时点」。

### 5.3 方法、来源、品种的变化（不自动扫描）

- `changeMethod(next)`：持久化 `scan-active-method`；清 error 与先前 warnings。若 `snapshots[next]` 存在，把表单和水合到该快照并显示结果及其 `data.warnings`；不存在则清结果、锚点输入、套用当前 source/scope 的默认参数。切回先前方法会重新显示它的快照与 warnings。
- `changeScope(next)`：保持现有行为——更新 scope，按新 scope 重算当前 source 的默认参数，清结果显示（不删除也不改写已存快照），清 error/warnings；若当前为 `heat` 且 next 为 `equity`，把当前方法切到 `shrink`（现有行为）。此操作不改写服务端快照，刷新后仍恢复上次成功扫描（这是接受的行为）。
- `changeSource(next)`：更新 source；按新 source/scope 重算默认参数；不自动扫描，也不删除已存快照。结果区仍显示旧结果自己的来源（见 §5.4）。不清空显示的结果（保持现有行为）。
- 编辑 `topN` / `minQuoteVolume24h` / `anchorInput`：只改表单，不触发请求，不改写已有快照。只有下一次成功扫描才覆盖它。
- 上述“未扫描的表单变化”不会被持久化；刷新后按上次成功扫描（当前 method 若有快照）恢复。若用户在 `shrink` 快照上切到 `watch` 再切回 `shrink`，显示的是 `shrink` 上次成功快照与表单。

### 5.4 手动扫描

- 保留现有校验/请求参数语义：`method`、`scope`、`source`；shrink 带 `topN`（留空不发）与 `minQuoteVolume24h`；有合法 `anchorInput` 时作为 epoch ms 发 `anchor`。参数错误只设置 `error`，不发请求、不动结果。
- 请求开始时 `scanning=true`、清 error/warnings；旧结果保留在屏幕上直到成功响应（不要清空）。
- 成功：按 §2.1 响应构造 `ScanSnapshot`（`savedAt` 可先用完成时 ISO；下一次水合以服务端 `savedAt` 为准），合入 `snapshots[method]`，当前显示结果指向它。`anchorExplicit` 取本次请求是否带 anchor。警告 = `data.warnings + data.snapshotWarning`（瞬态提示，不放进快照）。
- 失败：设置 `error`，`scanning=false`，旧 `snapshots` 与 `result` 完全保留。**不得清空**。
- 竞态：用递增请求 token 保护；若扫描在途时切走方法，响应回来只更新对应 `method` 的快照（不把当前方法的显示/表单覆盖），或按 token 丢弃显示；新请求总是替换旧 token。切换/卸载后旧响应不能覆盖新状态。
- 除 `active=false` 离开选品时保留内存态以便切回，不重新请求快照；重新进入后 `ready` 仍为 true。
- 重载=新 hook 实例：只 GET 快照，不自动 scan。

### 5.5 快照结果语境

新增纯 helper（放 `src/ui/scan-snapshot-view.ts` 或同 hook 文件，需单测）：

- `anchorScanLabel(snapshot)`：显式锚点 → `锚点 YYYY-MM-DD HH:mm`；非显式 → `扫描时点 YYYY-MM-DD HH:mm`（不再使用「当前」，避免恢复后被误读成现在）。
- `snapshotContextLabel(snapshot)`：`扫描于 {scannedAt 本地时间} · {币安/OKX/Bitget} · {锚点/扫描时点 ...}`；`scannedAt` 用 `snapshot.scannedAt`，不是 `Date.now()`。
- `CoinScanResults` 的 header 增加一行快照语境（`scope`、来源、`scannedAt`、锚点/扫描时点）；媒体展示用结果自身数据，不读表单 source/scope。原有计数/提示不变。传参可以是 `snapshot` 或 `meta`，别让结果组件读全局状态。
- `HeatScanResults` 的 `label` 由 App 用 `snapshot` 生成（包含扫描时间/来源/时点）；保留 `label` prop 以免测试/组件契约大改。
- 结果页明确区分旧快照（时间可见）与刚扫描结果都只是“扫描于 …”；不显示「当前」相对词。没有自动刷新，因此 `scannedAt` 就是唯一时间真相。

### 5.6 AI 行情分析恢复

- localStorage key `visual-analysis-run-id`（string）。`App` 的 `visualAnalysisRunId` 初始值从该 key 读取；`startVisualAnalysis` 成功拿到 `runId` 后写 key。其它状态（`visualAnalysisActive`）由 `VisualAnalysisPanel` 的轮询回调恢复，不缓存旧的 active 布尔值。
- 刷新后若 key 有值，渲染 `VisualAnalysisPanel runId=...`，它用现有 `/api/visual-analysis/run?id=` 拉取快照：运行中继续轮询（也可取消），终态显示结果；不会 POST 新 run。用户点击 AI 分析仍走现有创建流程，成功后覆盖 key。
- 有效性回落（最终实现）：带已存 runId 时 `visualAnalysisActive` 初始为 `true`，首轮 poll 前 AI 入口禁用，避免误发 POST；`fetchVisualAnalysisRun`/`cancelVisualAnalysisRun` 抛带 HTTP status 的 `VisualAnalysisApiError`。`useVisualAnalysisRun` 把 404 视为终态：停止轮询、`onActiveChange(false)`、调用 `onMissingRun`；App 清除 `runId` 与 localStorage key，入口恢复可用。除 404 外的轮询失败继续按现有 `useVisualAnalysisRun` 重试，不清 key。
- 不做：AI 历史列表、runId 服务端化、自动重跑、把结果并入热度快照。

## 6. 失败与降级矩阵

| 场景 | 必须的结果 |
| --- | --- |
| `/api/scan` 成功，DB 写快照成功 | 返回结果；新快照覆盖该 method；后续 GET 能读回 |
| `/api/scan` 参数错/服务失败/418 | 不写快照；旧快照保留；UI 旧结果保留；显示错误 |
| `/api/scan` 成功，快照写失败 | 返回 200 + 结果 + `snapshotWarning`；不覆盖旧行（如可能）；UI 显示警告；刷新可能读回旧快照 |
| GET snapshots 单行 JSON 坏/版本旧/方法不符 | store 跳过该行；其它方法仍返回；UI 对应方法空态 |
| GET snapshots 整体失败 | 路由 500；UI ready + 空快照 + 警告；手动 scan 可用 |
| 快照中 `anchorExplicit=false` | 还原 anchorInput `''`；结果页显示真实锚点/扫描时点；下次扫描=现在 |
| 快照中 `anchorExplicit=true` | 还原 anchorInput 为该本地时刻；下次扫描仍面向该锚点，除非用户修改 |
| 无任何快照 | 正常默认空态；行为与现在相同（只是表单在 hook 里） |
| 切换方法没有对应快照 | 清结果；保留当前 source/scope（heat 强制 crypto）；不请求网络 |
| 扫描在途离开选品 / 重载 | 离开：完成后更新内存快照；重载：只做 GET，旧快照仍可用，未完成的结果不落盘 |
| 扫描在途切换方法 | 不把 A 方法响应显示到 B 方法；可更新对应 map，token 守卫 |
| 恢复后点龙头/降权 | 标记独立持久化生效；快照 `scannedAt`/内容不变 |
| 恢复后画线、行情变化 | 快照不放宽/重算；显示扫描时间；手动重扫才更新 |

## 7. 文件边界（预计）

- 新增：`src/domain/scan-snapshot.ts`；`src/server/scan-snapshot-store.ts`；`src/ui/use-scan-workspace.ts`；`src/ui/scan-snapshot-view.ts`（如抽出展示 helper）；对应新测试与任务产物。
- 修改：`src/domain/coin-scan.ts`（可选 `snapshotWarning`）；`src/domain/market-heat.ts`（`HeatScanPayload.scannedAt`）；`src/server/scan-routes.ts`（快照路由/保存）；`src/server/app-plugin.ts`（构造/注入/关闭 store）；`src/ui/CoinScanPanel.tsx`（受控表单、header 语境）；`src/ui/App.tsx`（换用 hook、AI runId 持久化）；`tests/*`（见 `implement.md`）。
- 不改：`coin-scan-service.ts` / 扫描算法 / 行情源 / drawing store / market-heat computation / VisualAnalysis 服务与存储。
- 文档：`coin-scan.md`、`market-heat.md`（scannedAt/语境）、`api-plugin.md`（新路由/顺序）、`state-management.md`（新持久化与 hook 边界）、`visual-analysis.md`（指针恢复）、`persistence-and-imports.md`（新表）。

## 8. 兼容性与权衡

- **为何服务端 SQLite 而不是 localStorage**：结果是大 JSON，放 localStorage 有同步写/配额/清缓存风险，也不符合“持久状态走 SQLite”的现有约束。快照由服务端在扫描成功后写入权威响应，不依赖浏览器回传；跨浏览器清缓存、服务重启仍可恢复。代价是新增一张表与 store/route 测试。
- **为何不自动重扫**（用户决定）：避免每次打开都付整池请求/等待，且浏览中的列表不会自行跳变。代价是旧快照可能过时：用 `scannedAt`/来源/锚点明示，并拒绝显示「当前」相对词。
- **为何按方法存整份 JSON 而不是拆表**：结果已经是自描述纯 JSON、只留每方法最新一份；拆字段表迁移与查询复杂度没有收益。版本号 + 读取守卫给出向后兼容边界；未来 payload 不兼容时 bump version，旧数据忽略即可。
- **为何只保留最新一份**：当前只要求恢复上次现场，不做历史/对比；每个方法一行限制存储量。
- **AI 只持久化 runId 指针**：runs/items/views/PNG 已有服务端持久化和现有轮询/取消契约；重做会越过范围。指针放 localStorage，因为它是本浏览器的“当前查看对象”，不是结果数据。
- **不持久化顶层 reviewMode**：保持“应用先开交易复盘”的现有入口；进入选品才恢复扫描现场，避免扫描持久化改变其它模块默认行为。

## 9. 风险、未决与缓解

- **旧结果过时**：必须显示时间语境；手动重扫是唯一更新方式。验收中检查不出现「当前」误标。
- **扫描进行中切换/重载**：token 守卫 + 旧快照保留；未完成结果不持久化，这是预期（没有成功结果可存）。
- **快照体积**：每方法一份、整份 JSON；若未来三份明显过大，可改成按方法懒加载（当前 GET 全量；本地 SQLite/JSON 量级可接受）。若需要，GET 加 `method` 参数的优化列为 follow-up，不进 MVP。
- **测试隔离**：新增 localStorage key 和 App 进入选品时的 `/api/scan/snapshots` 请求会触及大量 App 测试；用例的 beforeEach 必须清理 `scan-active-method`、`visual-analysis-run-id`、龙头的旧 storage，fetch stub 要接住新 GET（可返回 `{snapshots:{}}` 或让 hook 对失败降级）。不能通过让新请求静默悬挂来规避。
- **Vite 后端热更新**：扫描路由/服务端 store 改完后必须重启实际 dev server 并验证真实 `/api/scan/snapshots` 响应及刷新流程，不能只看前端源码热替换；见 `visual-analysis.md` 的 dev-server gotcha。
- **旧页面标签页**：改造前端与路由后，旧标签页刷新即新代码；不兼容的旧快照会被版本守卫忽略。没有旧快照历史需要迁移。
- **回滚**：新增表/路由/hook 可独立回退；回退应用代码后 `scan_snapshots` 表留存无副作用（未引用）；不需要数据迁移。若已生成新快照，回滚版本读取时直接忽略。
