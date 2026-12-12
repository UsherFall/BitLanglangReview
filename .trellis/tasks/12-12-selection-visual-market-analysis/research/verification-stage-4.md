# 第 4 阶段实施与验证记录：Pi SDK 单品种真实视觉 Spike

## 范围与结论

- 本轮仅实施 `implement.md` 第 4 阶段；复用第 1–3 阶段的领域窗口规则与 `VisualChartRenderer`，未另造 Renderer、Candle Reader 或 Agent 框架。
- **真实 Pi SDK + 真实 Chromium + 真实视觉模型 smoke 已通过**。模型实际收到 PNG ImageContent，自主选择非预设整数窗口，迭代看图后通过 `save_market_analysis` 保存四周期结果并 `terminate`。
- 未实现第 5 阶段的业务 SQLite、运行服务、路由或运行队列；未实现第 6 阶段 UI；未修改 `app-plugin.ts`，未接入现有复盘服务。
- 全部实施与命令均在 `E:/vibe/bl-review-worktrees/visual-analysis` 完成；未修改主工作区，未执行 commit/push/merge，未采用 direct API fallback。

## 实现文件

### `src/server/pi-visual-agent.ts`

- 固定 `visual-market-analysis-v1` 专用系统提示词与无发现 `ResourceLoader`：扩展、技能、prompt、theme、AGENTS、append-system 均为 0。
- 每个品种使用 `SessionManager.inMemory()` 和 in-memory settings；禁用 compaction、retry、cache warming 和 skill commands，避免隐式额外模型调用。
- `tools: ['get_kline_chart', 'save_market_analysis']` 加 `noTools: 'all'`；模型调用前同时断言 active/callable/registered 三组工具名都恰好是这两个工具。真实 smoke 三组均通过，无 read/bash/edit/write、MCP、个人扩展或技能。
- Pi 实际 system prompt 以专用提示词开头，SDK 自动附加了仅指向当前 worktree 的 `<cwd>` 块；没有加载项目/个人上下文或 append-system 资源。
- `get_kline_chart` 的 TypeBox 参数只有 `timeframe` 与 `bars`，`additionalProperties: false`。source/instrument/anchor 由闭包绑定，模型不能越权指定；`bars` 为任意整数 1–500，没有 enum。
- 取图回调要求先持久化再返回。Runner 校验真实 PNG signature、SHA-256、尺寸、viewId 与绑定身份；成功 content 同时包含元数据文本和 `{ type: 'image', mimeType: 'image/png', data: base64 }`。失败统一 `isError`，不生成空图。
- `save_market_analysis` 使用 TypeBox 和业务校验：四周期各恰好一次、regime/evidence 合法、viewId 属于当前品种且周期匹配；未观察周期只能 `unknown`、不得引用视图，并须说明未观察或信息不足。非 `unknown` 判断必须引用同周期实看图。
- 保存回调成功后才记录结构化 details 并返回 `terminate: true`；重复保存为错误。`viewsUsed` 由成功工具轨迹派生，不接受模型自行上报。
- Agent 未成功保存即结束返回 `failed/missing_save`，自由文本不冒充结构化成功。
- 采集工具 start/end 参数、isError、terminate、content 类型、图片字节数、原始助手文本、实际 provider/model/responseModel 与逐消息/汇总 usage；图片 base64 不写入事件证据。
- 支持外部 AbortSignal、120 秒默认超时、session abort，且 finally 中 unsubscribe + dispose。模型/协议错误和事件值经过凭据清理，不输出认证配置。

### `tools/visual-analysis-smoke.ts`

- 使用真实 `VisualChartRenderer`（Playwright Chromium + 专用 Lightweight Charts 页）和确定性 `binance/BTCUSDT` fixture；不是 mock Renderer、jsdom 或真实交易所行情。
- 复用当前 Pi `ModelRuntime` 与认证。运行前通过模型目录 `input` 和 `getAvailable()` 双重检查图片能力与可用认证，不尝试其他付费模型。
- 模型选择只读取明确的 `VISUAL_ANALYSIS_PROVIDER` / `VISUAL_ANALYSIS_MODEL` / `VISUAL_ANALYSIS_THINKING_LEVEL`，或当前显式 `PI_PROVIDER` / `PI_MODEL` / `PI_REASONING_LEVEL`；不会自动遍历模型。
- PNG 与单图元数据在工具返回前写入 `research/out/stage-4/<smokeId>/`；结构化保存回调先写 `analysis.json`，然后保存工具才终止。
- 安全证据写入 `research/visual-analysis-smoke-evidence.json`，包括原始图片相对引用、工具参数与结果、原始助手文本、结束载荷、实际模型、usage、隔离状态和 gate 结果；不写 auth.json、models.json、请求头或认证值。
- smoke 对原图重新读取并校验字节数、SHA-256、PNG 尺寸；任一 gate 失败会以非零状态报告，不能用 mock 代替真实通过。

### `tests/pi-visual-agent.test.ts`

15 项 mock 工具/Runner 测试覆盖：

- 1、17、77、333、500 等任意整数窗口与文本 + PNG 块；0、501、小数、NaN、Infinity、instrument 越权字段拒绝；bars schema 无 enum。
- Renderer 失败时 `isError` 且无图片；外国/跨周期 viewId 拒绝；未观察周期 unknown 与信息不足说明；viewsUsed 派生、保存终止与重复保存。
- 工具白名单、零资源发现、in-memory、原始文本、实际模型和 usage；未保存即失败；取消、超时和 dispose。
- labelled/JSON/URL/Bearer 等常见凭据文本与事件字段清理。

`tsconfig.json` 仅新增该 smoke 脚本的类型检查入口。

## 真实模型 smoke

### 配置与能力闸

执行一次，未换模型重试：

```bash
VISUAL_ANALYSIS_PROVIDER=zhanlu \
VISUAL_ANALYSIS_MODEL=moma/kimi-k3.1-pro \
VISUAL_ANALYSIS_THINKING_LEVEL=medium \
npx tsx tools/visual-analysis-smoke.ts
```

- 调用前本地模型目录确认 `zhanlu/moma/kimi-k3.1-pro`：`api=openai-completions`、`input=['text','image']`；Pi `getAvailable('zhanlu')` 包含该模型，说明当前 ModelRuntime 有可用的既有认证。
- 实际响应模型与请求模型一致，thinking level 为 medium；未记录或打印任何认证值。
- fixture anchor：`2026-06-15T12:05:00.000Z`（epoch ms `1781525100000`）。所有图片都是 1200×768 的真实 PNG。
- smoke 状态 `completed`，Runner 状态 `completed`，12 项真实 gate 全为 true；总耗时 `107,965ms`，低于 120 秒品种超时。

### 模型自主选择的窗口

| 顺序 | timeframe | requested / actual bars | PNG bytes | 结果 |
| ---: | --- | ---: | ---: | --- |
| 1 | 1D | 173 / 173 | 64,715 | 成功，文本 + PNG |
| 2 | 4H | 167 / 167 | 60,001 | 成功，文本 + PNG |
| 3 | 1H | 143 / 143 | 59,895 | 成功，文本 + PNG |
| 4 | 15m | 127 / 127 | 63,645 | 成功，文本 + PNG |
| 5 | 1D | 77 / 77 | 64,949 | 成功，文本 + PNG |
| 6 | 4H | 61 / 61 | 59,790 | 成功，文本 + PNG |
| 7 | 1H | 53（请求） | — | 达 6 视图上限，`isError`，无图片 |
| 8 | 15m | 47（请求） | — | 达 6 视图上限，`isError`，无图片 |

六个成功窗口互不相同，且均不是 smoke 禁用的旧预设值。第 7、8 次拒绝也保留在工具轨迹中，没有隐藏预算事件或伪造额外图片。模型随后立即保存，未继续无效循环。

### 保存与视觉证据

- 共 18 个工具事件：6 次成功取图（12 个 start/end）、2 次预算拒绝（4 个）、1 次保存（2 个）。每个成功取图 end 都是 `contentTypes=['text','image']`、`imageCount=1`，图片字节数与磁盘原图一致。
- `save_market_analysis` 仅成功一次，`terminate=true`；`viewsUsed` 精确派生为上述六张图。
- 模型保存了 1D/4H/1H/15m 四项 `up` 结果及每项独立 evidence/viewIds。结束载荷描述了 higher highs/higher lows、回撤与不同窗口的区别，不是只复述元数据。
- 原始助手文本保留了其“检查较短窗口以区分回撤与反转”的中间说明；工具参数保存了完整四周期模型原始结束载荷。
- 已通过图像读取工具人工抽查 1D/173、4H/61、15m/127 三张原图：身份栏、截止时间与分析锚点清晰，蜡烛和高低结构可读，未见成交量、指标、画线、交易标记或 crosshair；模型对上升结构与回撤的描述和实际 fixture 图形一致。
- 这些是人为构造的趋势 fixture，**只证明真实视觉协议和模型看图能力，不证明真实市场判断准确率或交易优势**。

### 实际模型与 usage

安全证据中的逐消息 usage 来自真实 Pi `message_end`。汇总如下：

```json
{
  "input": 505,
  "output": 3848,
  "cacheRead": 7424,
  "cacheWrite": 11264,
  "reasoning": 2686,
  "totalTokens": 23041,
  "cost": {
    "input": 0.013130000000000001,
    "output": 0.261664,
    "cacheRead": 0.0096512,
    "cacheWrite": 0,
    "total": 0.28444519999999995,
    "totalFromProvider": false
  }
}
```

`totalFromProvider=false`，因此 0.2844452 是 Pi 按目录计算的估计值，不冒充 provider 实际账单。该单次运行使用了全部 6 个有效视图和 8 次取图调用，耗时接近 120 秒预算；第 5 阶段必须保留这些硬上限和逐品种超时，不能据此宣称固定美元硬上限。

## 证据位置

- 安全汇总：`research/visual-analysis-smoke-evidence.json`
- 本记录：`research/verification-stage-4.md`
- 原始 PNG、逐图元数据和结构化保存载荷（gitignored bulk evidence）：

`research/out/stage-4/2026-12-12T12-33-29-347Z-0d890c18/`

证据中的图片引用均相对于 `research/`，可以直接重新打开；六张原图的 hash/bytes/IHDR 已再次核验。常见认证字段扫描未发现认证值，证据末尾明确记录安全边界。

## 最终质量门

| 命令 | 结果 |
| --- | --- |
| `npx vitest run tests/pi-visual-agent.test.ts tests/visual-analysis-domain.test.ts tests/visual-candle-window.test.ts tests/visual-chart-renderer.test.ts tests/coin-scan-panel.test.tsx tests/scan-routes.test.ts` | **通过**：6 files，90 tests |
| 上述真实 Pi smoke 命令 | **通过**：6 PNG views，18 tool events，真实保存并终止 |
| `npx tsc --noEmit` | **通过**，无输出；包含 smoke 脚本 |
| `npx vite build` | **通过**，111 modules；保留 `dist/index.html` 与 `dist/visual-analysis-chart.html` |
| `git diff --check` | **通过**，无 whitespace 错误 |

## 保留边界

- 真实 smoke 使用一次完整 Pi Agent 运行（多个模型 turn），没有尝试第二个模型，没有用 mock 结果替代真实证据。
- 第 1–3 阶段的全量测试既有失败基线仍见 `verification-stage-1-3.md`；本轮没有把聚焦测试通过表述为全仓测试全部通过。
- 第 5 阶段仍需把本 Runner 的 `renderChart` / `saveAnalysis` 适配到业务 Store、缓存与取消 token，并实现单任务调度、API 和预算持久化；第 6 阶段 UI 尚未开始。
