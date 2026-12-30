# Journal - UsherFall (Part 1)

> AI development session journal
> Started: 2026-07-13

---



## Session 1: Finish flexible review sidebar

**Date**: 2026-07-13
**Task**: Finish flexible review sidebar
**Branch**: `master`

### Summary

Implemented resizable/collapsible review sidebar and collapsible filter section with localStorage persistence. Verified with npm test and npx tsc --noEmit.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `218f418` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 2: Free Replay no-future progress model

**Date**: 2026-07-28
**Task**: Free Replay no-future progress model
**Branch**: `master`

### Summary

Implemented exact Free Replay progressTime with no-future display cursor across timeframe switches, updated paper trading event timing, tests, specs, and archived the Trellis task.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `89a831f` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 3: Chart scale reset and timeframe zoom

**Date**: 2026-07-29
**Task**: Chart scale reset and timeframe zoom
**Branch**: `master`

### Summary

Implemented chart price scale reset/log toggle and logical-range timeframe switching for Trade Review and Free Replay.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `6843999` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 4: Free Replay chart trading tools

**Date**: 2026-07-29
**Task**: Free Replay chart trading tools
**Branch**: `master`

### Summary

Added Free Replay hover percentage readout, marker visibility toggles, and paper-trading stop loss with tests and frontend spec updates.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `ef6c377` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 5: Fix free replay timeframe chart fill

**Date**: 2026-08-03
**Task**: Free replay timeframe chart fill
**Branch**: `master`

### Summary

When a reviewer zooms the Free Replay chart out and switches timeframe, the preserved wide viewport was partly blank because the fixed initial history load could not cover it and autoload was suppressed during initialization. Added a switch-scoped backfill that reloads earlier candlesticks through the existing `/api/candles` mode=earlier path until the preserved visible bar count is covered, without revealing future candles and without moving the cursor.

### Main Changes

- `src/ui/free-replay-chart.ts`: added `shouldBackfillFreeReplayHistory()` pure helper (visible-through-cursor count vs preserved visible bars minus right padding).
- `src/ui/App.tsx` (FreeReplayChart): capture preserved visible bar count on timeframe switch; after destination data loads, evaluate the backfill decision and call `loadEarlierFreeReplayCandles()` under a uniqueness key until history covers the viewport or the API returns no new candles. Render earlier candles immediately; rely on lightweight-charts native rightOffset preservation instead of restoring an old visible time range (recorded as a design deviation).
- `src/ui/App.tsx` (TradeChart): earlier-load now renders immediately under `suppressAutoLoadRef`; earlier-load decision uses `barsInLogicalRange` via `shouldLoadEarlierByLogicalRange`.
- Bundled UI fixes: segment draft preview follows the pointer before the second click (`draftEndPoint`); Free Replay start-time picker closes on Enter instead of every edit.
- Spec: frontend component-guidelines records the backfill rule and required regression tests.

### Git Commits

| Hash | Message |
|------|---------|
| `b345e90` | feat: backfill Free Replay history after timeframe switch |

### Testing

- [OK] `npm test` full suite: 25 files, 108 tests passed.
- [OK] `npx tsc --noEmit` passed.
- [OK] trellis-check reviewed diff vs PRD/design/spec; all 5 acceptance criteria satisfied; no defects found.

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 5: Free Replay session history + progress restore, sidebar collapse

**Date**: 2026-08-04
**Task**: Free Replay session history + progress restore, sidebar collapse
**Branch**: `master`

### Summary

Add Free Replay session history with progress restore: server store + /api/free-replay/sessions routes, auto-save with debounce+pagehide flush, restore/resume-by-key, delete-active guard, history list UI, explicit sidebar collapse button. Updated CONTEXT.md and specs. 115 tests green.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `9271072` | (see git log) |
| `e333232` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete

**Date**: 2026-08-04
**Task**: 选币模块(缩量方法 V1)
**Branch**: `master`

### Summary

New 选币 (Coin Scan) module as a third review mode alongside Trade Review and Free Replay. V1 ships only the shrink (缩量) method: `GET /api/scan` runs `CoinScanService` — one OKX tickers call filters USDT-settled swaps and takes top-N by 24h quote volume, then serial fetches recent candlesticks through the existing cache and computes sliding volume ratios (`computeShrinkMetrics` in domain). UI is a parameterized panel (timeframe/topN/ratioThreshold/consecutive/window, defaults 5m/50/0.7/3/20) with a ranked results table; qualified rows highlight first; clicking a row opens Free Replay from the newest completed candlestick. All new-module UI is Chinese; site-wide existing-English translation deferred to a separate task. Specs: new `server/coin-scan.md` + CONTEXT.md terms. 126 tests green.

### Main Changes

- `src/domain/coin-scan.ts` — types + `computeShrinkMetrics` (forming bar excluded by caller).
- `src/server/coin-scan-service.ts` — OKX tickers → Top-N → serial candle fetch → ranked rows.
- `src/server/app-plugin.ts` — `/api/scan` route (400/405/502 matrix).
- `src/ui/CoinScanPanel.tsx` — params panel + results table (Chinese).
- `src/ui/App.tsx` — `'scan'` mode, tab, `openScanReplay` click-through.
- `src/ui/chart-time.ts` — `formatReviewInputTime` round-trip helper.
- Specs: `server/coin-scan.md` (code-spec, 7 sections), api-plugin/market-data/index updated, CONTEXT.md terms.

### Git Commits

| Hash | Message |
|------|---------|
| (see git log) | feat: add 选币 module with shrink volume scan |

### Testing

- [OK] `npm test` — 28 files / 126 tests green (new coin-scan, coin-scan-service, chart-time round-trip).
- [OK] `tsc --noEmit` clean.
- [OK] Playwright manual: 选币 tab → scan (50 coins / 15 qualified / 5m) → ranked table → click DOGE → Free Replay at 11:40 (newest completed 5m bar), candles loaded, session auto-saved.

### Status

[OK] **Completed**

### Next Steps

- Separate task: translate existing English UI (Trade Review / Free Replay) to Chinese.
- Future coin scan methods (放量/突破) plug into the existing method dispatch.

**Date**: 2026-08-04
**Task**: 选币模块优化-复制币名与流动性筛选
**Branch**: `master`

### Summary

Reworked 选币 result interactions per user feedback. Removed row-click → Free Replay jump (it polluted Free Replay session history); each row now has a copy button that copies the lowercase short name (BTC-USDT-SWAP → btc) with a 已复制 confirmation. Added a liquidity floor: new `minQuoteVolume24h` param (default 10M USDT) filters the universe before Top-N selection, plus a 成交额 column. While verifying, discovered OKX ticker `volCcy24h` is base-coin volume (not USDT) — confirmed via XLM ratio 100 = contract multiplier — so 24h USDT turnover is now computed as `volCcy24h * last` for both ranking and the floor. Cleaned up now-unused openScanReplay / formatReviewInputTime / lastCandleTime. 126 tests green.

### Main Changes

- `src/domain/coin-scan.ts` — add `minQuoteVolume24h`; add `quoteVolume24h`; remove `lastCandleTime`.
- `src/server/coin-scan-service.ts` — USDT turnover = volCcy24h * last; floor filter before Top-N.
- `src/server/app-plugin.ts` — parse `minQuoteVolume24h` (default 10M).
- `src/ui/CoinScanPanel.tsx` — 最低成交额 input, 成交额 column, copy button (lowercase short + feedback); no row onClick.
- `src/ui/App.tsx` — remove openScanReplay + unused imports.
- `src/ui/chart-time.ts` — remove formatReviewInputTime.
- Specs: `server/coin-scan.md` + `server/market-data.md` (USDT turnover semantics).

### Git Commits

| Hash | Message |
|------|---------|
| (see git log) | feat: coin scan copy button and liquidity floor |

### Testing

- [OK] `npm test` — 126 tests green.
- [OK] `tsc --noEmit` clean.
- [OK] Playwright: scan 50/9 qualified; USDT-ordered 成交额 column; copy → 已复制; row click stays on 选币 (no Free Replay session).

### Status

[OK] **Completed**

### Next Steps

- None

**Date**: 2026-08-04
**Task**: 选币模块-缩量盘整规则优化
**Branch**: `master`

### Summary

Upgraded the 选币 shrink method from volume-only to quiet-consolidation (缩量盘整): a candlestick is now calm only when BOTH its volume ratio (vs its own `window` mean) and its amplitude ratio ((high-low)/low vs its own `window` mean) fall below their thresholds. Qualified = trailing `consecutive` bars all calm. New `volatilityThreshold` param (default 0.7); `intensity` is now the quiet score = mean over last `consecutive` bars of (volumeRatio + amplitudeRatio)/2, ranked ascending (most-quiet first). Results table gained 振幅比 column; 连续缩量 renamed 连续平静. Handled zero-amplitude baseline edge (flat bars stay calm; a moving bar on a flat baseline is not calm). 126 tests green.

### Main Changes

- `src/domain/coin-scan.ts` — `computeQuietMetrics` replacing `computeShrinkMetrics`; params add `volatilityThreshold`; `ScanRow` swaps `consecutiveShrunk` for `amplitudeRatio` + `consecutiveQuiet`.
- `src/server/coin-scan-service.ts` — calls `computeQuietMetrics`.
- `src/server/app-plugin.ts` — parses `volatilityThreshold` (default 0.7).
- `src/ui/CoinScanPanel.tsx` — 波动阈值 input, 振幅比 column, 连续平静 header.
- Spec: `server/coin-scan.md` contract + cases updated.

### Git Commits

| Hash | Message |
|------|---------|
| (see git log) | feat: coin scan quiet-consolidation rule (volume + volatility) |

### Testing

- [OK] `npm test` — 126 tests green (algorithm 6 cases, service 5 cases).
- [OK] `tsc --noEmit` clean.
- [OK] Playwright: 波动阈值 param; scan 50 / qualified 3 (vs 8 volume-only, stricter as expected); SKHYNIX 量比0.40/振幅比0.41/强度分0.40/连续平静3; ranked ascending by quiet intensity.

### Status

[OK] **Completed**

### Next Steps

- None


## Session 6: 选币价格警报 + Server酱通知 + spec 更新

**Date**: 2026-08-05
**Task**: 选币价格警报 + Server酱通知 + spec 更新
**Branch**: `master`

### Summary

watchlist-notify 完成:PriceAlert 域模型、okx-tickers 提取共享、AlertStore、ServerChanNotifier、AlertMonitor(60s 防抖)、/api/alerts CRUD+reactivate、SERVERCHAN_KEY via .env、CoinScanPanel 警报区。check 修了 reactivate 路由前缀 bug(connect strip prefix)。spec 补 price-alert/alert-store/shared tickers。.env gitignore。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `e41315a` | (see git log) |
| `b9df17d` | (see git log) |
| `9c8e00b` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 7: 扫描极致收敛规则 + ServerChan 通知修复

**Date**: 2026-08-05
**Task**: 扫描极致收敛规则 + ServerChan 通知修复
**Branch**: `master`

### Summary

v2 收敛扫描:去振幅相对门(误杀长安静币/放过新鲜旗形),加 scale-free boxTightness(boxWindow=12, maxBoxRatio=0.9),boxWindow 天然排除近期大蜡烛;UI 可调。ServerChan:官方文档确认 sctp=SC3 APP推送、SCT=微信,notify.ts resolveSendUrl 三格式支持;测试用假 key(真 key 曾误入测试,已清理)。用户验证扫描结果 OK。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `b20b7d6` | (see git log) |
| `f8e9c08` | (see git log) |
| `5cf4600` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 8: 扫描收敛 v3/v3.5 + 成型bar修复 + UI滚动修复

**Date**: 2026-08-05
**Task**: 扫描收敛 v3/v3.5 + 成型bar修复 + UI滚动修复
**Branch**: `master`

### Summary

压缩任务进行中(checkpoint)。v3 加 compression 门(最近/之前均幅比<=0.8);v3.5 加 latestTrend 门(最近4/再前4<=0.9)拦走平/放大;修成型bar误删:按时间戳过滤 timestamp+step>anchor 而非无脑 slice(扫描曾落后一根)。UI:侧栏面板滚动+警报列表滚动。待续:CRCL 合格(0.63)但用户眼判不够极致,需确认「太平还是波动大」方向(最小波动下限 vs 绝对上限)。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `33a3f7d` | (see git log) |
| `87ddb27` | (see git log) |
| `3d964a4` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 9: 扫描收敛 v3.5:移除箱体门,收敛=压缩+收窄趋势

**Date**: 2026-08-06
**Task**: 扫描收敛 v3.5:移除箱体门,收敛=压缩+收窄趋势
**Branch**: `master`

### Summary

用户反馈黄金两天前 4h/日线该扫出但没扫到。回溯实测:黄金 4H 收敛窗口(07-31~08-02)compression 0.18~0.68 达标、量缩达标,但全被 boxTightness 1.13~1.81 拒(缓坡压缩非紧箱体被误杀)。决策:目标'现在在收敛且收敛到极致'由 compression+latestTrend 承担,移除 boxTightness 箱体门(计算/参数/UI 列全删,boxWindow 保留为压缩窗口)。实现后黄金 08-01 收敛窗口 6 bar 全 QUALIFIED。黄金 1D 仍卡量缩门(quiet 不足),与 box 无关,另开任务。168 tests 全绿 + tsc 干净。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `2c21aad` | (see git log) |
| `fb292ff` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 10: 选币数据源替换为币安(黄金 XAUUSDT 必检)

**Date**: 2026-08-06
**Task**: 选币数据源替换为币安(黄金 XAUUSDT 必检)
**Branch**: `master`

### Summary

用户反馈黄金 8月4日该扫出但没扫到。根因:OKX SWAP 日线边界 UTC16:00 与用户视图(UTC0:00/北京8点)错位,同一日期标签两套 K 线。决策:选币数据源整体替换为币安 USDT-M 永续(fapi),含真黄金 XAUUSDT(qv 27.4亿);接口+两实现(TickerSource/CandleSource),MARKET_DATA_SOURCE 环境变量切换(默认币安,okx 回退);FreeReplay/TradeReview 保持 OKX 不动;警报切币安。实测:币安边界下 4H 黄金收敛(08-03 comp=0.20 quiet=13)QUALIFIED;8月4日横盘成立。端到端验证:币安 tickers 679 个含 XAUUSDT,扫描链路通。176 tests 全绿 + tsc 干净。1D 关卡(量缩差1根+压缩略超)按用户决定验收后再调。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `58bd68f` | (see git log) |
| `f79966e` | (see git log) |
| `e77c5ad` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete

## Session 11: 扫描收敛 v5:纯价格收敛 + 历史锚 + 全周期方案

**Date**: 2026-08-06
**Task**: 08-06-coin-scan-daily-gate-v5(基座已提交)+ 08-06-08-06-coin-scan-multi-timeframe(新建)
**Branch**: `master`

### Summary

彻底移除交易量维度,纯裸 K 收敛(compression + latestTrend 两门,score 排序)。用户原话「我们看裸k就可以」。默认 boxWindow 12→4、trendWindow 4→3(tr=2 太灵敏:ONUSDT 4H @08-05 16:00 单根放大 lt 1.16 卡,tr=3 变 0.52)。新增可选 anchor 参数(epoch ms),UI 加「扫描时间点」datetime-local,可扫历史点验证收敛。真数据验证:黄金 1D 08-03/08-04(锚 08-04/08-03 起始)qualified ✓(复现 prd 模拟 comp 0.578/0.798, lt 0.347/0.472);黄金 4H AC2 所有 bw 都 fail(日内噪声,待重定义)。

案例库(真数据):C1-C4 当前门全对;C5 HYPE 15m @08-03 19:00+08 箱体顶部收敛被 latestTrend 误杀(lt≈1.1,15m 走平),但切 1H 就扫出(comp 0.61~0.67/lt 0.669,plateau{3,4});C6 撤案。结论:不改 latestTrend(会放回 CRCL 类长期安静误报),改**全周期扫描**——每币在自然周期显形。新任务 `08-06-08-06-coin-scan-multi-timeframe` 建好,prd 粗稿:点扫描跑全周期、每币一行+收敛周期列、plateau≥2 连续窗口滤孤立误报。

### Main Changes

- domain: 纯价格 computeQuietMetrics,删量字段/参数,score=comp+lt,默认 bw4/tr3
- service: limit=2*max(bw,tr)+1,score 升序
- route: 删 ratioThreshold/consecutive/window,加 anchor
- UI: 删量输入/列,加「扫描时间点」输入
- spec: coin-scan.md v5 纯价格+anchor 契约;component-guidelines 同步
- research: case-library.md(6 案例,真数据可重跑)
- 新任务 prd: multi-timeframe

### Git Commits

| Hash | Message |
|------|---------|
| `097d60f` | feat(scan): pure-price convergence, drop volume gate, add historical anchor |
| `a9c50ef` | docs(spec): coin-scan v5 pure-price + anchor contract |
| `927076b` | docs(task): coin-scan case library + multi-timeframe scan prd |

### Testing

- [OK] `npm test`: 173 tests / 34 files 全绿
- [OK] `npx tsc --noEmit`: 干净

### Status

[OK] 基座 **Committed**;多周期任务 planning(prd 粗稿,待 design/implement)

## Session 12: 扫描收敛 v5 收尾 + 归档

**Date**: 2026-08-06
**Task**: 08-06-coin-scan-daily-gate-v5(归档)
**Branch**: `master`

### Summary

收尾 v5:用户决策 **AC2 接受失败,重新定义为「黄金 1D 为目标周期,4H 不保证」**。根因:黄金 4H 日内噪声 + 小 boxWindow(4) 装不下 ~48h 箱体;大 bw 下 latestTrend 走平门仍拒。4H 黄金交给全周期扫描任务。prd 补齐:R7/AC6(anchor,实现中新增)、实现偏差记录(trendWindow 4→3,tr=2 太灵敏)、AC1/3/4/5/6 打勾。复跑 `npm test` 173 绿 + tsc 干净。任务归档至 `archive/2026-08/`。

### Git Commits

| Hash | Message |
|------|---------|
| `3e2cfe1` | docs(task): finish coin-scan v5 — AC2 redefined (4H gold not guaranteed) |
| (archive auto) | chore(task): archive 08-06-coin-scan-daily-gate-v5 |

### Status

[OK] v5 **Archived**。剩余:multi-timeframe(planning,待 design/implement)、box-end(planning)。

## Session 13: multi-timeframe 全周期收敛 — 实施 + 验收

**Date**: 2026-08-06
**Task**: 08-06-08-06-coin-scan-multi-timeframe(in_progress → 待归档)
**Branch**: `master`

### Summary

单周期扫描替换为**全周期唯一模式**(用户决策):一次点扫描跑 5 周期,每币一行 + 收敛周期列。computePlateau 扫 bw∈{3,4,5,6},plateauMin(2) 连续合格窗口滤孤立误报。service 并行池(并发10)拉 topN×5,limit 13 按时间去 forming,排序 qualifiedCount 降序→bestScore 升序。route 删 timeframe/boxWindow 加 plateauMin。UI 删周期选择器/压缩窗口,加连续收敛窗口 + 展开行每周期明细。

**真数据验证(AC1)**:`_tmp-case-library.test.ts`(已删)重跑 C1~C5 全过,数值与案例库精确一致(comp 0.522/0.635/0.669)。**发现并修正设计缺陷**:`tr(bw)=min(tr, boxWindow)` 而非初稿 `bw-1` —— bw=3 用 tr=2 太灵敏(HYPE 1H lt 0.905>0.9 险挂),tr=3 退化(latest==box,compression 门承载)精确复现案例库。C4 仍正确拒(孤立 bw4)。

### Git Commits

| Hash | Message |
|------|---------|
| `e9735bf` | feat(scan): multi-timeframe convergence, one row per coin with 收敛周期 column |

### Testing

- [OK] `npm test`: 181 tests / 34 files 全绿
- [OK] `npx tsc --noEmit`: 干净
- [OK] 案例库真数据回归:C1~C5 全过(AC1)

### Status

[OK] 实施 **Committed**;待归档。剩余:box-end(planning)。

## Session 10: 收敛结构检测(三角/箱体)v1 —— 弃箱体末期,swing 结构重写

**Task**: `08-07-coin-scan-convergence-structure`(废旧建新,弃 08-04-box-end)

**决策**: 缩量扫描从"纯振幅收缩"升级为"swing 结构检测(收敛三角/低波动箱体)"。双向不锁方向。绝对振幅不做门(不同品种振幅天然不同),改相对自身。探测型窗口 = 候选 N=[2,3,4,5,6,8,10,12] 扫描选最规整结构。swing 用 fractal。结果列:结构类型/位置/强度分。UI 极简参数(minScore 主旋钮)。

**实现**: domain(coin-scan.ts 重写:detectSwings/classifyStructure/probeStructure)+ 服务层 + API(minScore)+ UI + 测试。三缺陷修复:①结构陈旧(锚定当前 bar 非最后 swing)②score 饱和(收敛度用当前 bar 宽度)③降/弹/平带误判(单调性 + 区间门)。HEI 深跌腿误判根因:判成 falling 三角后 lows 平边不查单调,补 flat 边区间门。

**实盘对照**: 修复前 14/14 全三角 score 0.9-1.0;修复后 5-7 币 score 0.5-0.9。HEI/HFT 崩后平静误判消除。MRVL/SNDK/SOXX 真三角验证通过。合成箱体 probe 识别 box 0.96。

**spec**: coin-scan.md 全重写(swing 结构契约替换 compression/plateau)。

[OK] 192 tests 全绿 + tsc 干净。spec 已更新。

## Session 10b: 收敛结构-平边判定相对自身振幅(修XRP缓跌误判)

**Task**: `08-07-coin-scan-flat-relative-amplitude`(Session 10 后续 bug)

**问题**: XRP 1H 单边缓跌被误判 falling 三角 score 0.90。swings lows=[1.0388,1.0410,1.0317,1.0292],highs 缓降。lows regression drift 0.9% < slopeTolerance 2%(相对 mean price 判平),但相对自身振幅 0.56% 是 1.6× 明显趋势。

**根因**: flat 边判定只相对 mean price(固定 2%),对低波动币太宽。缓降段 drift 占总价比例小但相对自身振幅大。

**修法(用户选方向 2)**: flat 边判定加 `drift / priorAmplitude <= maxFlatDriftRatio(1.0)`。真箱体边 drift≈0 不误伤;priorAmplitude 缺省回退旧行为。趋势边(highFalling/lowRising)保持原逻辑。

**验证**: XRP 案例回归拒;MRVL 真三角带 priorAmplitude 仍过(不误伤)。实盘重扫 XRP 消失。194 tests 全绿 + tsc 干净。spec coin-scan.md 常量表 + 算法段 + design decision 更新。

[OK] 194 tests + tsc 干净。待归档。

## Session 11: 收敛结构-回溯窗口检测(破斜率终止+容忍度)

**Task**: `08-07-coin-scan-backscan-window`(窗口机制重构)

**决策**: 窗口确定从固定"最近 8 swing"改回溯扫描 —— 从最新 K 往回扫 swing 序列,破斜率终止。swing 检测与形态边界分离(方案 B):大窗口 detectSwings 一次,backscanWindow 扫 swing 序列找连续形态段。破斜率 = 单根插针即破但分毛刺:影线穿透不算,收盘穿透趋势线 > tolerance×结构宽度才算真破。容忍度 = 收盘穿透 ≤ 20% × 结构宽度(DEFAULT_STRUCTURE_TOLERANCE=0.2)。B(最小成形跨度):三角 13 根、箱体 5 根,每周期一致(以根计)。

**实现**: domain(coin-scan.ts):SwingPoint 加 close 字段;backscanWindow 两阶段(先找 base suffix=classify 收下的最晚段,再往回扩展,候选 swing 对**当前段**边线判 close 破位,不重算回归,防 INTC 103 尖峰把回归拉向自己混入;真破/换型即终止)。classifyStructure 不再内窗,加 close 门 + B 门。probeStructure 排序 touchCount 多 > 跨度长 > N 小。旧 monotonicTolerance/isDirectionalMonotonic 全删,统一 close 门。

**校准**(本地 sqlite 真 K 缓存):INTC 15m 真数据 backscan 正确排除 103 尖峰(box 变 falling triangle,扩展在尖峰终止)。容忍度 0.2 成立:HEI 深跌腿/HFT 崩拉/~8% 破位 close 穿低边缘全拒;XRP 缓跌 drift-ratio 门拒。当前实盘快照 5 币无合格结构 = 宁少勿滥(箱体宽于自身 bar 振幅),非 bug。

**测试**: coin-scan.test.ts 45 个适配+新增(backscanWindow describe:已知三角段起点/破斜率终止/毛刺容忍/INTC 尖峰排除/B 门)。服务层接口不变零改动。

[OK] 199 tests 全绿 + tsc 干净。QC 全过。spec coin-scan.md 已更新。待 commit + 归档。


## Session 11: Session 11: 收敛结构-回溯窗口检测(破斜率终止+容忍度)

**Date**: 2026-08-09
**Task**: Session 11: 收敛结构-回溯窗口检测(破斜率终止+容忍度)
**Branch**: `master`

### Summary

窗口机制重构:固定 8-swing 改 backscanWindow 回溯扫描,破斜率终止+容忍度 0.2×结构宽度,B 门(三角13/箱体5)。INTC 103 尖峰排除、HEI 深跌腿拒、毛刺容忍。199 tests + tsc 干净,QC 全过,spec 更新,已 commit。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `11e1678` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete

---

## Session 14: 修复三角近-apex 价格容差塌陷

**Date**: 2026-08-13
**Task**: fix-triangle-price-tolerance
**Branch**: `master`

### Summary

三角「价格在结构内」门容差 `0.1×width` 在 width→0（近 apex）时塌成 ~0，把接近完全收敛的三角误判为「已走完」。加地板 `max(0.1×width, priceToleranceFloorRatio×priorAmplitude×lastPrice)`，默认 ratio=1.0（一根平均 K 的毛刺余量）。真实复现：Binance MUUSDT 15m 8/13 00:30 +08 之前 probeStructure=null（三角候选被 price-inside 门拒：width≈0.02、价 2.56 破下轨、旧容差 0.002），修复后 = 三角 0.812。8/12 07:15 15m 也从 null 变三角 0.855（该结构本就是上升三角，用户想看的 8/12 箱体属另案讨论）。202 tests 全过，新增 3 个回归测试。

### Main Changes

- `src/domain/coin-scan.ts`: StructureParams 加 `priceToleranceFloorRatio`；新常量 `DEFAULT_PRICE_TOLERANCE_FLOOR_RATIO=1.0`；三角分支容差加地板；defaultStructureParams 填默认。
- `tests/coin-scan.test.ts`: defaults 精确匹配 + 常量断言补新字段；新增近-apex floor 放行 / 真突破仍拒 / 无 prior 退回旧行为 三用例。

### Git Commits

| Hash | Message |
|------|---------|
| (见 git log) |

### Testing

- [OK] 202/202 tests (vitest)
- [OK] 真实数据验证 8/13 00:30 15m = 三角 0.812（原 null）

### Status

[OK] **Completed**

### Next Steps

- 箱体另案讨论：用户要「窄箱体/收敛到低波动」，8/12 07:15 15m 箱体受触碰不足 + 低波动门双重阻碍。

---

## Session 15: 窄箱体 → 波动率「收敛」重构

**Date**: 2026-08-13
**Task**: narrow-box-redesign
**Branch**: `master`

### Summary

把 fractal 触碰式「箱体」检测整体换成**波动率驱动的「收敛」检测**（detectConvergence，纯 bar 滑动扫描）。4 道门：自适应平边（漂移≤1.2×coinVol，跨币种缩放）、相对前段收敛（中位数，允许尖刺）、绝对安静（<0.8×coinVol，拒平尾巴）、动态范围（min/max + 当前价在内）。结构类型 box→convergence，UI「箱体」→「收敛」，删 fractal 箱体分支。probeStructure 收敛与三角按分数比大小。真实数据：8/12 07:15-09:45 = 收敛（0.97-0.99，原三角 0.855），10:30 突破后收敛消失，8/13 00:30 = 三角 0.812 保留。196/196 测试 + tsc 干净。

### Main Changes

- `src/domain/coin-scan.ts`: 新增 detectConvergence；删 box 分支/boxConvergenceData/box 参数常量；
  加收敛参数（minRun/flatRatio/convergenceRatio/lengthScale）；类型 box→convergence；
  probeStructure 收敛与三角按分数比大小。
- `src/ui/CoinScanPanel.tsx`: 「箱体」→「收敛」。
- 测试: coin-scan/coin-scan-service 更新（删 box fixture 测试，加收敛回归测试，boxBars→收敛 fixture）。

### Git Commits

| Hash | Message |
|------|---------|
| (见 git log) |

### Testing

- [OK] 196/196 tests (vitest) + tsc --noEmit
- [OK] 真实数据 8/12 07:15/08:00/09:45 = 收敛；8/13 00:30 = 三角；8/12 10:30+ 突破后消失

### Status

[OK] **Completed**

### Next Steps

- 无

---

## Session 15b: 收敛分数饱和修复 + 短带过度检测排查

**Date**: 2026-08-13
**Task**: narrow-box-redesign (follow-up)
**Branch**: `master`

### Summary

用户反馈当前扫描「好多是收敛、很多强度分是 1」。排查 top30：多数是真收敛（市场安静，ETH/XRP/SPCX 等 0.1-0.4% 窄幅），但两个真问题：
1. **分数饱和**：原 `relCalm + 0.5×absCalm + 0.1×length` 权重和 1.6，大量收敛 clamp 到 1.0 失去区分。
2. **短带过度检测**：5-8 根（75-120 分钟）短暂横盘 score≥0.7 入选且时间敏感（NBIS/MU 扫到 1.0 但 15 分钟后价格一动就消失）。

修复：分数改 `0.85×lengthNorm + 0.15×calm`（权重和=1，不饱和）。短带（长度 <16 根按比例）天然 <0.7 不入选。验证：8/12 07:15/09:45 收敛 0.88-0.93 仍压过三角 0.855，8/13 三角保留，当前扫描 0 个分数=1.0，收敛数 16→11。197/197 测试 + tsc 干净。

### Git Commits

| Hash | Message |
|------|---------|
| `c4aed63` | fix(scan): convergence score saturates to 1.0; length-weight it |

### Status

[OK] 已 commit。待办：后续跑 dev server 实际看扫描结果、评估剩余 11 个收敛是否可接受。

### Next Steps

- 跑 dev server 实际验证 UI 扫描结果
- 用户决定剩余收敛数是否可接受 / 是否再收紧


## Session 12: 币安扫描限流与重试优化 + data.zip 清理

**Date**: 2026-08-30
**Task**: 币安扫描限流与重试优化 + data.zip 清理
**Branch**: `master`

### Summary

币安 418 修复: scan 限速(并发10->5, 50ms节流~20req/s), http 层 429/418 退避重试(418等满封禁只试一次)。data.zip 彻底清出历史(git filter-branch + force push), gitignore 加 data/ 与 data.zip。187 测试绿。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `b60e962` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 16: 市场热度复盘 + 全局共享限速 + 删价格警报
<!-- trellis-session: v=2 fp=5e2b138f7b20fea8 -->

**Date**: 2026-09-07
**Task**: 市场热度复盘 + 全局共享限速 + 删价格警报
**Branch**: `master`

### Summary

复盘明细新增「市场温度」面板：以入场时刻为锚点、Binance USDT-M Top-80+复盘币的 24h 已收盘 K 线合成 5 档温度与涨跌榜；删除价格警报功能；Binance 请求改为 defaultBinanceFetchJson 内全局 binanceRatePacer(110ms≈9 req/s) 共享限速。265 测试绿+真机 200 验证。

### Git Commits

| Hash | Message |
|------|---------|
| `98a1534` | 删除价格警报功能 |
| `b5c5347` | 全局共享 Binance 请求节奏器（110ms ≈ 9 req/s） |
| `c6a1231` | 市场温度面板：复盘明细查看锚点时刻的场子冷热 |
| `944e80c` | 市场热度自修：池口径/共享缓存行 flag/零覆盖档位 |
| `40f354d` | docs: 同步 spec/CONTEXT 到价格警报移除与市场热度模块 |
| `6cc7700` | 市场热度面板：移除入场/离场切换，锚点固定为入场时刻 |
| `d1a02b4` | 热度面板切币自动收起：热度只在点击时计算 |

### Status

[OK] **Completed**


## Session 17: 复盘/选币界面视觉与标注优化
<!-- trellis-session: v=2 fp=5dc8e39a9e3f3265 -->

**Date**: 2026-09-11
**Task**: 复盘/选币界面视觉与标注优化
**Branch**: `master`

### Summary

R1 三浮层右上堆叠(.chart-float-stack);R2 OtherCoinChart 开单K线淡色竖线;R3 选币跳过休市提示并入标题消除网格行空白;R4 选币热度内嵌两栏布局. tsc+277 测试全绿;同步 component-guidelines spec.

### Git Commits

| Hash | Message |
|------|---------|
| `5e50ca9` | feat: 复盘浮层右上堆叠、其他币开单参考线,选币提示与热度版式优化 |

### Status

[OK] **Completed**


## Session 18: 个人复盘 K 线符号解析修正(SHIB 无图/RAY 直线)
<!-- trellis-session: v=2 fp=815437ddd0fd6db6 -->

**Date**: 2026-09-17
**Task**: 个人复盘 K 线符号解析修正(SHIB 无图/RAY 直线)
**Branch**: `master`

### Summary

个人交割单复盘图表改走符号候选链(币安别名/机械符号 + OKX 回退): SHIB 与 RAY 拿到真实行情, VANRY 给出明确无行情提示

### Main Changes

- domain: 新增 BINANCE_SYMBOL_ALIASES(RAY→RAYSOLUSDT)与 resolveCandleChain(候选链 + usable/reason), 删除无调用者的 okxInstrumentToBinanceSymbol
- metadata: 新增 symbolStatuses(), 与 load() 共享同一次 exchangeInfo 请求与 6h 缓存; load() 契约不变
- server: 新增 review-candle-source.ts(fetchReviewCandles), getCandlesForMode 迁入复用; 只有状态判定不可交易才换源, 空窗口与请求报错都不换源
- app-plugin: source=binance 分支改走候选链; 无行情 502 + 具体 reason, UI 零改动
- spec: 改写 market-data.md 的 No fallback 段, 同步 api-plugin.md 与 CONTEXT.md, 记录元数据降级残留

### Git Commits

| Hash | Message |
|------|---------|
| `6cc1e15` | fix(review): 个人复盘 K 线改走符号候选链, 币安不可用回退 OKX |

### Testing

- [OK] npx tsc --noEmit 干净; npx vitest run 56 文件/358 测试全绿(基线 54/336)
- [OK] 真机核对(临时 SQLite): RAY→RAYSOLUSDT 150 根有波动; SHIB→OKX 同量纲; VANRY→明确报错; ZEC→仍走币安

### Status

[OK] **Completed**

### Next Steps

- 同类根因仍在 市场热度: market-heat-service.ts:85 的 normalizeToBinance 会把 RAY 交易映射到已下线的 RAYUSDT, 冻结 K 线被当成 0% 波动池成员; 待决定是否另开任务


## Session 19: 选品结果表手动降权(沉底+灰化)
<!-- trellis-session: v=2 fp=976ef8986c3ffe8a -->

**Date**: 2026-09-18
**Task**: 选品结果表手动降权(沉底+灰化)
**Branch**: `master`

### Summary

给选品收敛结果表加人工降权:用户判断某币日线结构不适合做多后一键标记,该行沉底+灰化,标记存 localStorage(key scan-demoted)跨扫描保留,与龙头币标记独立。明确不做自动日线判定——口径由人看。新增纯函数 orderScanRows(稳定分组,不重新排名)+ loadStoredStringList 去重;测试 367 全绿,tsc 干净。

### Git Commits

| Hash | Message |
|------|---------|
| `cead7eb` | feat(scan): 选品结果表手动降权(沉底 + 灰化) |

### Status

[OK] **Completed**


## Session 20: 收敛扫描包含性闸门真正生效(排除被判定那根K线)
<!-- trellis-session: v=2 fp=b0b5f76170214cbc -->

**Date**: 2026-09-20
**Task**: 收敛扫描包含性闸门真正生效(排除被判定那根K线)
**Branch**: `master`

### Summary

发现并修复收敛扫描的包含性闸门死代码。带必须结尾贴住最新一根K线,而真实K线的 close 必在自己的 [low,high] 内,于是 min(band.low) <= lastPrice <= max(band.high) 恒真,闸门从未触发(实测 28200 个候选带 0 次拒绝),突破保护实际由平坦度兜底。改为确认区间取带内前 runLen-1 根(新常量 CONVERGENCE_CONFIRMED_TAIL),闸门与 position 共用该区间;波动率指标刻意保持用整条带,故通过的带分数不变。

### Main Changes

- 包含性闸门的确认区间改为带内前 runLen-1 根,不再包含被判定那根;position 与闸门共用该区间(消除第二套口径)
- 新增导出常量 CONVERGENCE_CONFIRMED_TAIL = 1,结构性规则而非标定旋钮
- 测试:删除依赖非法K线(close 越出自身 [low,high])的旧夹具,新增合法突破被拒的对偶用例 + position 只读确认区间的守卫用例
- 规范 .trellis/spec/server/coin-scan.md 记录失效原因、修复与实测;更正'平坦度兼任突破过滤'的表述

### Git Commits

| Hash | Message |
|------|---------|
| `490e983` | fix(scan): 收敛扫描包含性闸门真正生效(排除被判定那根K线) |
| `d769cd8` | docs(spec): 记录包含性闸门失效与修复(含实测数字与可见影响) |

### Testing

- [OK] npx tsc --noEmit 干净;npm test 57 文件/368 用例全绿(基线 367)
- [OK] 真实行情探针(60 币 × 5 周期,minScore 0.6):包含性拒绝 0→103,在榜币 29→28,合格(币×周期) 46→45;镜像与真实函数决策 0 条不一致
- [OK] 负向对照:临时把尾数改回 0 → 两条新增用例如预期失败,证明不是空绿

### Status

[OK] **Completed**

### Next Steps

- 真正的突破早已被平坦度拦住,本次修复收益在语义归属与被测覆盖;若要让'突破'可见需另开任务(允许带结束在最新一根之前)
- 面板「位置」百分比(CoinScanPanel.tsx:310)在 5/41 合格行变化,最大 25 个百分点、个别显示 0%/100%;用户已确认保持统一口径
- 10% 突破容差在闸门真正生效后尚未重新标定
- .trellis/spec/server/coin-scan.md 多处写 UI default minScore 0.7,实际 CoinScanPanel.tsx:45 是 0.6,与本次无关待修


## Session 21: 收敛评分只保留收缩深度(删除长度项)与门槛重标定
<!-- trellis-session: v=2 fp=a2eafb1d5bd55d96 -->

**Date**: 2026-09-20
**Task**: 收敛评分只保留收缩深度(删除长度项)与门槛重标定
**Branch**: `master`

### Summary

删掉 detectConvergence 评分里的长度项:score 由 0.7×calm+0.3×min(1,带长/16) 改为 score=calm。理由:lengthScale=16 在 16 根后饱和,永远无法区分两条长带,唯一可观察作用是把短带往下压 —— 正好惩罚要尽早发现的早期收敛。同时删除 3 个失效导出常量与 StructureParams.lengthScale;默认门槛数值仍 0.60 但含义变为'振幅 ≤ 前段 40%';minRun 保持 5。门槛与 minRun 全部用本地 sqlite 缓存离线标定(连续探测币安曾触发 HTTP 418)。

### Main Changes

- detectConvergence: score = relativeCalm = clamp01(1 - runMed/preMed),长度项与 3 个权重/刻度常量彻底移除
- StructureParams 删除 lengthScale 字段(类型层面变化);defaultStructureParams 同步
- 测试:新增'同振幅比、不同带长(5 根 vs 11 根)必须同分'的判别用例;service 测试的宽松门槛 0.5→0.4(weakBars 新分数 0.415);修正多处过期注释
- 规范:coin-scan.md 评分公式/常量表/测试清单/Design Decisions 四处同步,并修正三处过期的'UI default minScore 0.7'(实际 0.6)
- 两个离线探针的旧公式基线改为脚本内冻结镜像(生产代码已无旧公式),并新增'真实函数 vs 标定镜像'交叉校验;路径改为 import.meta.url 可移植

### Git Commits

| Hash | Message |
|------|---------|
| `37794c1` | feat(scan): 收敛评分只保留收缩深度(删除长度项) |
| `efc00f1` | docs(spec): 记录评分只保留收缩深度与门槛标定(含离线实测) |

### Testing

- [OK] npx tsc --noEmit 通过;npm test 57 文件/369 用例全绿(基线 368)
- [OK] 离线标定(86 品种 × 5 周期 = 352 窗口):门槛 0.43 是旧结果超集(丢失 0)、0.50 丢 15、0.60 丢 24;实测选 0.60 → 19 窗口/早期 15 条(79%)/新增 8/丢失 24
- [OK] 实现一致性交叉校验:真实 detectConvergence vs 标定镜像 352 窗口 0 条不一致
- [OK] minRun 扫描:≥8 时早期收益归零(+8→0)、5m 归零、1D 仅剩 1 条或全没,故保持 5

### Status

[OK] **Completed**

### Next Steps

- 选中的带系统性变短(带长中位 17→6 根),确认区间中位仅 5 根,position 会更抖;这是主动接受的代价
- 榜单换血:35 条里消失 24 条(门槛口径变化,非回归),已在 spec Design Decisions 与本任务 research 明确记录
- 下一个独立任务是'关键位置收敛':要定'关键位'是哪一类(前高低/水平位/均线),并且 100 根窗口对关键位远远不够,需要拉更长历史;注意 8/13 曾因'用几何给形态贴标签'整体删掉 swing 检测,做'位置'时须守住'客观价位当判断基准'的边界


## Session 22: 选品扫描迁移 Bitget 行情源:源实现/默认切换/isRWA 两类分类/热度随源
<!-- trellis-session: v=2 fp=ab3c93f5d2b208d5 -->

**Date**: 2026-10-12
**Task**: 选品扫描迁移 Bitget 行情源:源实现/默认切换/isRWA 两类分类/热度随源
**Branch**: `master`

### Summary

选品模块从 Binance 默认迁移到 Bitget。用户动机: 币安路径在国内网络频繁 429/418。isRWA 两类分类是用户明确决策(不建商品/地区细分符号表),黄金等 24/7 产品被美股时段门控为用户确认接受的代价。教训: TaskStop 只杀 npm 外壳不杀 node 子进程,7 个 vite 孤儿占 5173-5184,已按命令行核对全部强杀;以后起 dev server 直接用 node vite/bin/vite.js 或按进程树杀。

### Main Changes

- 新增 BitgetTickerSource/BitgetCandleSource/defaultBitgetMarketFetchJson(50ms pacer+gate);MARKET_DATA_SOURCE 加 bitget 且默认值 binance→bitget,vite.config loadEnv 读 .env;isRWA 两类分类(NO→CRYPTO/YES→US_EQUITY, contracts 端点 6h TTL 降级不抛错);MarketHeatService 随源切换;candle store 键 bitget: 前缀隔离;超时自描述报错;稳定币集合抽域

### Git Commits

| Hash | Message |
|------|---------|
| `abe34de` | feat: 选品扫描支持 Bitget 行情源(MARKET_DATA_SOURCE=bitget) |
| `5d10576` | feat(coin-scan): 选品扫描默认源改为 Bitget,.env 提供配置入口 |
| `220c703` | feat(coin-scan): Bitget isRwa 标的分类 + 市场热度随源切换 |
| `ab68ba3` | chore(trellis): 归档 Bitget 标的分类与热度切源 任务 |
| `8c61759` | chore(trellis): 归档 选品扫描切换 Bitget 行情源 任务 |
| `d62d73b` | docs(research): 09-16 会话污染测量文档补记探针脚本已清理 |

### Testing

- [OK] 483 测试 + tsc 全绿;集成实测: 加密扫描零 RWA、股票 scope 锚定美股时段 10 行、闭市全 skipped、market-heat Top80 纯币、binance 模式无回归

### Status

[OK] **Completed**


## Session 23: 选品扫描容错：单个标的取数失败不再中断整轮扫描
<!-- trellis-session: v=2 fp=600823a259a99bb8 -->

**Date**: 2026-10-14
**Task**: 选品扫描容错：单个标的取数失败不再中断整轮扫描
**Branch**: `master`

### Summary

修 Bitget 12s 超时导致整轮选品扫描 502、结果全丢：两阶段逐标的隔离失败（stage1 复用无 measure 路径、stage2 整行淘汰），仅 418 经 gate 判定整轮中止，新增 ScanResponse.failedInstruments 与头部提示行；按用户决定不加重试/熔断、不动 12s。全量 524 测试 + tsc 通过，新测试已用 stash 回退验证非空转。

### Git Commits

| Hash | Message |
|------|---------|
| `7d35a30` | fix(coin-scan): 单个标的取数失败不再中断整轮扫描 |
| `d23fa2f` | docs(spec): coin-scan 记录取数失败隔离与 failedInstruments 通道 |

### Status

[OK] **Completed**


## Session 24: 收敛标注工作台：三类候选抽样 + 可键盘快标的静态页
<!-- trellis-session: v=2 fp=95fc19031ab59aa0 -->

**Date**: 2026-10-15
**Task**: 收敛标注工作台：三类候选抽样 + 可键盘快标的静态页
**Branch**: `master`

### Summary

交付 tools/labeling（sample/build-page/rubric），把 1D 标签扩到几百个的前置工具；判定口径定为结构饱满度（前戏足 + 收缩到位），理由集收缩为 4 项。标签尚未实际采集。

### Main Changes

- 新增 tools/labeling/{shared,sample,build-page}.ts + label-rubric.md；tsx 开发依赖、package.json 两个脚本、tsconfig include 加 tools、.gitignore 忽略 out/

### Git Commits

| Hash | Message |
|------|---------|
| `6ea86aa` | feat(tools): 收敛标注工作台——三类候选抽样 + 可键盘快标的静态页 |
| `a43e258` | refactor(labeling): 理由集收缩到用户的判定两轴（前戏/收缩） |

### Testing

- [OK] tsc --noEmit；npm test 67 文件/524 测试全绿；页面 jsdom 行为断言（键盘/回退/scoreShown/CSV/断点续标/理由键位）全绿；candidates.csv 连续 3 次 md5 相同

### Status

[OK] **Completed**

### Next Steps

- 新任务：把「前期波幅够不够大」做进判据（检测器现在只算相对收缩，测不到这一轴）；用户将提供正面样本（如 2024-10 BTC 突破前高前的收敛）


## Session 25: 标注窗口扩到 1 年：Bitget 往前翻页能力
<!-- trellis-session: v=2 fp=6e3a65062f2580f9 -->

**Date**: 2026-10-15
**Task**: 标注窗口扩到 1 年：Bitget 往前翻页能力
**Branch**: `master`

### Summary

给 BitgetCandleSource 加 opt-in 翻页取长历史（含只有最新页刷新的缓存策略），标注页改显示 1 年。踩到两个端点 endTime 语义不一致导致的死循环并修掉。

### Main Changes

- src/server/{bitget-candles,market-data}.ts 加 allowPaging 与 fetchEarlierPaged；tools/labeling 用 SlimBar + 紧凑 JSON + 1 年历史；新增 paging 单测；spec/server/market-data.md 记录契约与陷阱

### Git Commits

| Hash | Message |
|------|---------|
| `68ca851` | feat(bitget): 往前翻页取长历史 + 标注窗口扩到 1 年 |

### Testing

- [OK] tsc；npm test 68 文件/530 全绿；AC1 同一快照 90 vs 365 的 candidates.csv 逐行一致；页面 jsdom 全绿；线上调用方零改动

### Status

[OK] **Completed**

### Next Steps

- structure-fullness：把判据改成以大行情为分界（依赖本轮翻页能力）；等用户提供正面样本


## Session 26: 标注理由补「顺势」：判据扩到三点
<!-- trellis-session: v=2 fp=76ac33dfb04ac4e4 -->

**Date**: 2026-10-15
**Task**: 标注理由补「顺势」：判据扩到三点
**Branch**: `master`

### Summary

理由集加「还没顺势」，口径模板改成三点；写清「顺势」实际含义是偏向而非顺前一段（用户反例：跌完在箱体顶部收敛→看多）。

### Main Changes

- tools/labeling/{build-page.ts,label-rubric.md}；新增轻量任务 10-15-labeling-trend-bias

### Git Commits

| Hash | Message |
|------|---------|
| `659263a` | feat(labeling): 理由集补「还没顺势」——判据从两轴扩到三点 |

### Testing

- [OK] tsc；npm test 530 全绿；src/ 零改动；jsdom 断言全绿且确认重生成页面后既有进度不丢

### Status

[OK] **Completed**

### Next Steps

- structure-fullness 仍在 planning，等正面样本；「顺势」做成可计算量也归它


## Session 27: 标注页支持导入 labels.csv（跨机器续标）
<!-- trellis-session: v=2 fp=e8545acc988fd281 -->

**Date**: 2026-10-18
**Task**: 标注页支持导入 labels.csv（跨机器续标）
**Branch**: `master`

### Summary

进度只存 localStorage 且 out/ 与 data/ 都 gitignored，换机器带不走标签。加导入：按表头认列、anchor 校验后覆盖式合并，CSV 解析支持 BOM/引号/字段内逗号/CRLF。

### Main Changes

- tools/labeling/build-page.ts 加导入按钮 + parseCsv/importCsv；新增轻量任务 10-18-labeling-import

### Git Commits

| Hash | Message |
|------|---------|
| `a0a41a4` | feat(labeling): 标注页支持导入 labels.csv，可跨机器续标 |

### Testing

- [OK] tsc；npm test 530 全绿；src/ 零改动；jsdom 9 项断言全绿（往返保真、anchor 跳过、坏表头拒收、位置不跳）

### Status

[OK] **Completed**

### Next Steps

- 代理恢复后 push（本地领先 origin/master 17 个提交）；structure-fullness 等正面样本


## Session 28: 标注页加固：localStorage 不可用不再静默中断
<!-- trellis-session: v=2 fp=f6c5a5ecc843255c -->

**Date**: 2026-10-18
**Task**: 标注页加固：localStorage 不可用不再静默中断
**Branch**: `master`

### Summary

导入无反应的根因是 save() 未保护，setItem 抛异常打断 FileReader 回调。改为存储全 try/catch + 内存兜底 + 常驻横幅/状态行 + 已标徽标 + 分类型报错。

### Main Changes

- tools/labeling/build-page.ts

### Git Commits

| Hash | Message |
|------|---------|
| `ff8aa96` | fix(labeling): localStorage 不可用时不再静默中断导入 |

### Testing

- [OK] tsc；npm test 530 全绿；src/ 零改动；node --check 通过；jsdom 双场景 12 项断言全绿

### Status

[OK] **Completed**

### Next Steps

- 用户 git pull + npm run label:page 后重开页面即可看到问题原因


## Session 29: 标注页: 显示 90日位置/前戏幅度 + 排序; 285 条标签分析
<!-- trellis-session: v=2 fp=7451aa11f65ca163 -->

**Date**: 2026-10-18
**Task**: 标注页: 显示 90日位置/前戏幅度 + 排序; 285 条标签分析
**Branch**: `master`

### Summary

285 条手工标签证明现有 converged 精确率 8.6% 低于 12.6% 基线、score 排序方向反了; pos90 80 分位把 Y 占比提到 29.8%。页面改为显示 pos90/priorMove 并支持排序,记录后清空理由。

### Main Changes

- tools/labeling/build-page.ts；新增 structure-fullness/research/label-analysis-285.md 与 labels-285.csv

### Git Commits

| Hash | Message |
|------|---------|
| `863ed15` | feat(labeling): 页头显示 90日位置/前戏幅度，支持按它们排序 |

### Testing

- [OK] tsc；npm test 530 全绿；src/ 零改动；node --check；jsdom 断言全绿

### Status

[OK] **Completed**

### Next Steps

- structure-fullness: 按分析结论重设判据(不用 score，前戏+位置做排序，36 正例不拟合权重)


## Session 30: 只关注收敛: s20 成立、score 反向的根因
<!-- trellis-session: v=2 fp=e5fa120b3bbd38a4 -->

**Date**: 2026-10-18
**Task**: 只关注收敛: s20 成立、score 反向的根因
**Branch**: `master`

### Summary

四种口径试完只有固定窗口的 s20(最近20根/前20根振幅)成立:最低四分位 Y=19.4% vs 最高 7.1%。检测器 score 反向的根因是它搜索一条最优带、偏爱暴跌后停顿。页面加收敛度显示与排序。

### Main Changes

- tools/labeling/build-page.ts；structure-fullness/research/label-analysis-285.md 补第 7 节

### Git Commits

| Hash | Message |
|------|---------|
| `b64b756` | feat(labeling): 页头显示收敛度 s20、n20 超 75 分位打警示，加「按收敛度」排序 |

### Testing

- [OK] tsc；npm test 530 全绿；src/ 零改动；jsdom 断言全绿（显示值/⚠标记数69/N排序/标签不丢）

### Status

[OK] **Completed**

### Next Steps

- 让用户在真实候选上按收敛度排序扫一遍，确认前几张是否真的更像；再决定是否进扫描排序


## Session 31: Trellis 仓库卫生治理：研究数据出 git、孤儿任务补档、根目录与 data 清理
<!-- trellis-session: v=2 fp=321804a4a7459235 -->

**Date**: 2026-10-26
**Task**: Trellis 仓库卫生治理：研究数据出 git、孤儿任务补档、根目录与 data 清理
**Branch**: `master`

### Summary

研究数据(478文件)移出 git 索引并加 gitignore 防复发；孤儿任务 10-18 补档归档；清根目录临时文件/平台残留/data 冗余约 33MB；修 workspace 主索引；提交 .pi/

### Main Changes

- .gitignore 加 research/pool|out 规则；10-18-box-brace-squeeze 补 task.json/prd 后归档；删 _tmp_session*/*.local.bak/.backup-2026-09/review (1).sqlite/review.bak/陈旧日志；annotations-34.json 挪 .scratch；.pi 提交；workspace/index.md 开发者表补全；spec/index.md 记两条经验

### Git Commits

| Hash | Message |
|------|---------|
| `0300a89` | chore(trellis): 归档任务研究原始数据移出 git 索引 |
| `34098e4` | chore: Trellis 仓库卫生清理 |
| `99d61e9` | chore(trellis): 落实 research/pool 与 research/out 移出 git 索引（478 文件，磁盘保留） |
| `da72cf5` | docs(spec): 研究数据卫生约定与 git pathspec 提交陷阱 |
| `54be873` | chore(task): archive 10-18-box-brace-squeeze |

### Testing

- [OK] 验收 8 条全过：ls-files 无 research 数据、task list 正常、git status 干净

### Status

[OK] **Completed**

### Next Steps

- 无；新研究数据默认进 research/pool|out 或 .scratch

## 2026-10-26 · 选品画线板隔离（10-26-scan-drawing-boards）

**问题**：选品抽屉重开看不到之前画的线；距线列数字读起来像「算法扫出来的」。

**根因**：画线按画图图表的 instrument 名存储（复盘图 OKX 名 / 抽屉跟扫描源名），图表可见性是**精确名匹配**，而扫描距线是 **canonical 匹配** —— 两个池在视觉上因命名「意外隔离」，但测量端合并了，数字与线对不上号。

**决策**（用户对齐）：
- 复盘线与扫描线**分板**（board = scan/review），扫描只看抽屉线 —— 不是统一池。
- 「算法不定线」分工（10/21）再确认成立；算法参考线留作未来任务。
- 「已画」徽标放币列名称旁（hover 报线数+周期）；休市测不出的画线行靠徽标与「没画过」的 — 区分。

**实现**：`ChartDrawing.board` 必填 + 全链路打标（抽屉 scan / 复盘·回溯 review）；store 迁移沿用整表重建模式，R4 启发式归板（`trade_id IS NULL AND created_at >= '2026-10-21' AND native 命名` → scan，对真实库精确命中 JUPUSDT/ASTERUSDT）；`listDrawings` 板内 canonical；`ScanRow.drawnLineCount/drawnTimeframes`；`CoinScanResults` 币列徽标。

**验证**：vitest 604 全绿 + tsc 无错；真实库副本迁移验证（scan 板恰好两条抽屉线）；dev server 冒烟（GET/POST 缺 board → 400；scan 板取到抽屉线；review 板 canonical 命中复盘线）。子代理 spawn 在 WSL 下 ENOENT（pi 是 Windows 侧安装），本任务改为 inline 实现。迁移前备份：`data/review.sqlite.bak-1026`（确认无误后可删）。

## 2026-10-29 · 回溯复盘焦点单锚定（10-29-replay-order-anchor）

**需求**（UsherFall）：小屏看不到右栏单子；点单子要跳到开仓点（类交割单复盘）；切周期保持锚定该单。

**实现**：
- 面板分「操作/单子」Tab，头部+统计常显，`.paper-tab-body` 为唯一滚动区（panel 改 flex 列 + overflow:hidden）。
- `orderFocus { id, timeMs, token }` 临时状态（不进会话存盘）；`FreeReplayChart` 加 `focusRequest` prop，定位 effect 每 `rangeKey:token` 定位一次（token 递增支持再点同一行重新归位；rangeKey 变 → 切周期重锚）。
- 窗口复用 `entryVisibleRange`（±150 根，与交割单复盘同款）；grid 走 `replayCandleGrid(replay)`。
- 解除：步进/开平仓提交/点持仓行/切会话/离模式；解除不动视口，下次步进按舒适区规则回光标。
- 坑：切周期过渡 commit 里 loadedCandles 还是旧周期 —— 追页/定位前必须验 `loadedCandles[0].timeframe === timeframe`（与历史回填同一道闸），否则新周期 earlier 页会合进旧周期数组。追页历史用尽可能 `earlierExhaustedRef` 破死循环。

**验证**：vitest 615 全绿（新增 6 用例）；tsc 零报错（顺带修了 makeSeededSession overrides 类型的既有 886 行报错）。子代理 spawn 仍 ENOENT，inline 实现。CSS 滚动/布局 jsdom 验不了，留 dev server 手动确认。

## 2026-10-29 · 焦点单二修：一窗直跳 + 回光标（无任务，用户批准直改）

**现场**（UsherFall）：点单锚定 → 切周期 → 再点单"不行了"。用真实会话（BTCUSDT 2023-05-17，15m，光标 07-20，20 笔单最早开仓 05-23）定位：旧实现从光标区逐页 earlier 翻到开仓点要几十次串行请求，切周期后窗口重置回光标区，再点又从头追——读作"坏了"。mock 数据 3 根测不出来。

**修法**（对齐交割单复盘）：
- 点单取数改 `mode=initial&entryTime=开仓点ISO` 一次 ±150 根窗口，合并后直接锚定；每个 focusKey 只取一次，取过仍不覆盖/失败就贴已加载最早边。不追页、不循环。
- 回到光标落到实处：市价/限价开平仓提交、点持仓行 → 清焦点 + 视口跳回光标（`anchorViewportToCursor`，与初始锚定同函数）。步进仍走 10/28 舒适区。
- 坑：回光标令牌去重键若含 rangeKey，切周期会重新消费同一令牌、把焦点锚定拽回光标——令牌必须全局只消费一次（用例抓到了）。
- 顺带修既有 bug：earlier/later 翻页硬编码 `source=bitget`，旧会话（candle_source=null，应为 binance-only）翻页混进 Bitget 价，违反 10/21 会话自带 venue 契约。

**验证**：vitest 617 全绿（+2 用例：一窗取数断言 initial+binance-only+无 earlier；开平仓/持仓行回光标）；tsc 零报错。spec 焦点单小节同步改写。


## Session 32: 回溯复盘焦点单整窗替换：消除跨空洞价格跨越与标记挤压
<!-- trellis-session: v=2 fp=e158a48236be3e29 -->

**Date**: 2026-11-03
**Task**: 回溯复盘焦点单整窗替换：消除跨空洞价格跨越与标记挤压
**Branch**: `master`

### Summary

用户现场（2021 BTC 会话切 15m，K 线 9-7 直跳 9-30、开平仓点挤成一团）定位为 10/29 焦点取窗 merge 拼出 21.7 天洞 + containingCandleTimestamp 把洞内成交锚到缝左缘。按 10-30 任务设计落地整窗替换：FreeReplayChart 双数据集（游标/焦点）分离，焦点取窗一律 mode=initial 整窗替换；onCandlesLoaded 只喂游标数据集，标记锚定改走 onActiveCandlesLoaded 活动数据集（修掉焦点态老单子丢开平仓点的回归）；焦点态左右翻页从焦点窗口边缘续取，游标预取/历史回填焦点态跳过，洞自愈补切周期过渡闸；回光标锚定加 candlestickAtTime 时序守卫。新增 4 个回归用例（在旧实现上验证为红），全套 641 测试 + tsc 绿，spec 同步。任务 10-30-replay-focus-window-replace 归档。

### Git Commits

| Hash | Message |
|------|---------|
| `3a5e433` | fix(replay): 点单焦点窗口改整窗替换 —— 双数据集分离，消除跨空洞拼接的价格跨越与标记挤压 |
| `aa16d80` | docs(spec): 焦点单锚定契约补整窗替换/双数据集不变式与回归用例索引 |

### Status

[OK] **Completed**

## Session 33: 回溯复盘拖动乱飘根因修复 + 换单复位开仓点前视图
<!-- trellis-session: v=2 fp=b4a17c9d2e5f3081 -->

**Date**: 2026-11-04
**Task**: 11-04-replay-focus-drag-prepend-jump
**Branch**: `master`

### Summary

11/03 关掉 shift-on-new-bar 后用户仍报「点单后拖动乱飘」。headless Edge + 独立 LWC harness（复刻 chartDataWithWhitespace 数据形状，随任务归档在 research/）实证出真正根因：LWC 5.2.0 拖动启动时给 rightOffset 拍快照、每个拖动帧从快照重导出，而追加页的视口补偿不更新快照 —— 焦点右缘翻页/补洞窗在指针按住时落地（触发翻页的手势必然如此），下一次拖动帧把补偿整笔撤销，视口甩一整页（实测 +151.8 根）；前插与释放后追加实证安全（11/03 修复的有效面没白做）。修法 = 对齐 TradeChart 的既有语义：拖动进行中追加型安装只更新数据层（闸门/去重/预载不变），渲染推迟到 pointerup 后 setTimeout(0) flush（endScroll 已清快照，补偿保视口；连续拖多页松手一次渲染）。追加用户报障修复：剪刀「开仓点前」视图换焦点单即复位（反转 11/03「连续审单」决策），同单重复点击不清，focusRequest 补传 id。中途 harness 排查经验：LWC pane 拖动需 mousedown→move×2 才启动滚动。新增 5 用例（推迟/flush/非拖动对照/补洞/换单复位+同单保留），654 全绿。spec 补「追加型 setData 不得在拖动进行中发生」不变式与换单复位契约。

### Git Commits

| Hash | Message |
|------|---------|
| `f7460cd` | fix(replay): 焦点单拖动乱飘根因修复 —— 拖动中追加页推迟到松手渲染；换单复位开仓点前视图 |
| `7968df6` | chore(task): archive 11-04-replay-focus-drag-prepend-jump |

### Status

[OK] **Completed**

<!-- trellis-session: v=2 fp=pi_01a1a56a-43e0-7246-82ad-c7e622506a11 -->

**Date**: 2026-11-04
**Task**: 11-04-paper-trade-review-library
**Branch**: `master`

### Summary

回溯复盘模拟单复盘库：从一句「回放做的单子也该能批注收藏」收敛出完整方案并实现。关键决策：批注粒度=回合（position round，非部分平仓 fill）；批注复用 trade_reviews 表（`paper:{instrument}:{startTime}:{positionId}` 前缀 ID）——标签共名分计数、改名全局联动零成本、无 DDL；回合行情数据从会话 blob 实时派生不落库（单一事实源）；已完结回合才进库；库放回溯首页与历史会话并列（用户否掉顶部新导航，担心模块重合 → 「两个入口一份数据两个场景」化解）；删会话级联删批注（deleteReviewsByPrefix 尾冒号 + LIKE 转义防撞车）。PaperTrade 等类型下移 domain（含 normalizePaperTrade 共享解析默认值）。实现由 DS 完成，主会话独立检查抓出并修复：编辑器内星标 persist 吞错误导致回滚失效 + 星标点击静默提交草稿（违反「标签/笔记显式保存」契约），补 3 个组件测试。685 测试全绿 + tsc clean。

### Git Commits

| Hash | Message |
|------|---------|
| `0f4264d` | feat(replay): 模拟单复盘库 —— 回合批注(标签/笔记/收藏) + 跨会话聚合 + 删会话级联 |
| `ed6f5ea` | chore(task): archive 11-04-paper-trade-review-library |

### Status

[OK] **Completed**


## Session 34: 统一复盘行情源与 Candle Grid
<!-- trellis-session: v=2 fp=daabcae156dbdd68 -->

**Date**: 2026-11-05
**Task**: 统一复盘行情源与 Candle Grid
**Branch**: `feat/replay-market-context`

### Summary

完成架构子任务 1：新增 chartMarketContext 统一 venue/requestSource/grid，Free Replay 主图与其他币面板继承同一 Session 源，保留 binance/binance-only 策略与旧 Session 兼容；补 requestSource 数据身份键和动态切换回归，更新 frontend spec。独立验证 focused 115 tests、完整 76 files/694 tests、tsc 与 diff check 全通过，并已归档子任务。

### Git Commits

| Hash | Message |
|------|---------|
| `9e627a6f45f29a432cb6cc3f24522b77ba2b6233` | fix(replay): 统一行情源与 Candle Grid 上下文 |

### Status

[OK] **Completed**


## Session 35: Free Replay Dataset 收拢双数据集协议
<!-- trellis-session: v=2 fp=eab5e487fdf92131 -->

**Date**: 2026-11-05
**Task**: Free Replay Dataset 收拢双数据集协议
**Branch**: `feat/free-replay-dataset`

### Summary

新增框架无关 FreeReplayDataset，拥有 Cursor/Focus/Active/Rendered 与全部 Candlestick 加载；generation + focusKey 过期保护；迁移 FreeReplayChart 并保留视口/焦点/预取/延迟渲染行为。

### Main Changes

- 新增 src/ui/free-replay-dataset.ts（快照、订阅、syncRange/syncFocus/syncCursor、earlier/later/prefetch/gap、pointer defer、dispose）
- App FreeReplayChart 删除 publishActive/installIntoDataset/本地 loader 与平行 refs，改读 Dataset 快照（3074→2775 行）
- mergeCandles 移入 free-replay-chart 共用；CONTEXT.md 增加 Free Replay Dataset 术语；新增 frontend/free-replay-dataset.md spec

### Git Commits

| Hash | Message |
|------|---------|
| `665ad0d` | refactor(replay): 收拢 Cursor 与 Focus 双数据集协议 |
| `f50667b` | docs(task): 双数据集子任务规划与验收记录 |

### Testing

- [OK] tests/free-replay-dataset.test.ts 13 tests（deferred loader，无 React/jsdom）
- [OK] focused 8 files / 139 tests；npm test 77 files / 707 tests；tsc --noEmit 通过；git diff HEAD --check exit 0
- [OK] mutation 验证：去掉 focusKey / earlier generation 校验对应用例变红

### Status

[OK] **Completed**

### Next Steps

- 父任务 11-05-architecture-deepening 已 2/2 done（planning），确认是否归档
- 后续子任务：Session 生命周期、SQLite 原子删除、OtherCoinChart merge 去重等


## Session 36: 通俗化主升浪候选指标表达
<!-- trellis-session: v=2 fp=5c38499d23c5d159 -->

**Date**: 2026-11-23
**Task**: 通俗化主升浪候选指标表达
**Branch**: `master`

### Summary

优化选品主升浪候选的首屏说明、结果摘要、日线与画线指标命名，新增可展开指标口径并修正历史位置表述；同步前端/选品规范，完整 746 项测试、TypeScript 与生产构建通过。

### Git Commits

| Hash | Message |
|------|---------|
| `c5976a9` | refactor(scan): 通俗化主升浪候选指标表达 |
| `123e9d3` | docs(spec): 同步选品指标说明契约 |

### Status

[OK] **Completed**


## Session 37: 优化热度选币连续筛图流程
<!-- trellis-session: v=2 fp=2f8f3f7515aafe14 -->

**Date**: 2026-12-29
**Task**: 优化热度选币连续筛图流程
**Branch**: `master`

### Summary

新增热度候选连续看图、冻结队列、下一只、币名复制及资金面展示；补齐测试与规范。TypeScript 通过；全量测试1110通过，既有 bcoin-sync 旧路径断言失败1项。

### Git Commits

| Hash | Message |
|------|---------|
| `3f7d35e` | feat(scan): 优化热度选币连续筛图流程 |

### Status

[OK] **Completed**


## Session 38: 点击开平仓标记跳转到对应交易单
<!-- trellis-session: v=2 fp=ea7b18772f74b631 -->

**Date**: 2026-12-30
**Task**: 点击开平仓标记跳转到对应交易单
**Branch**: `master`

### Summary

交易复盘「显示全部开平仓」支持点击开/平/加仓标记选中对应交易单；沿用侧栏高亮滚动与图表开仓锚定，保持标记模式；目标被当前筛选隐藏时只显示 3 秒提示，不改筛选/列表/队列。4 个 DeepSeek 子代理并行完成实现、测试、独立检查与规范同步；真实浏览器验收通过。

### Main Changes

- App/TradeChart：chart.subscribeClick + findPointAt 最近点命中，5px 拖动阈值防误触；目标存在时 setSelectedId，否则仅显示 .trade-jump-notice（3 秒、重复点击重计时、不改筛选/不插列表/不重拉队列）。
- onSelectTradeRef 渲染期同步避免筛选刚变化时旧 data.trades 闭包误判；全量标记依赖改为 instrument + reviewSourceKeyOf(trade)，同来源同交易对切单不重拉。
- 新增 App 级标记跳转测试与 primitive 堆叠最近点测试；同步 frontend component-guidelines 的点击/提示契约；未改动 Free Replay。

### Git Commits

| Hash | Message |
|------|---------|
| `96137d1` | feat(review): 点击开平仓标记跳转到对应交易单 |

### Testing

- [OK] 新增及关联 7 个测试文件 57 passed（含新增 17 个）；npx tsc --noEmit、git diff --check 通过。
- [OK] 真实浏览器验证浪浪 ORDI 日线跳转、堆叠点、拖动/空白防误触、筛选隐藏提示、侧栏收起及个人 Bitget ZEC 跳转。
- [OK] 全量 npm test：1151 passed / 1 failed / 1 skipped；唯一失败为既有 tests/bcoin-sync.test.ts 的 Windows 仓库路径断言，与本次无关。

### Status

[OK] **Completed**

### Next Steps

- 任务 12-30-marker-jump-to-trade 已归档并提交；推送到 origin/master。
