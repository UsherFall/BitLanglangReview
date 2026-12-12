import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_COARSE_PARAMS, scanTimeframes, type LevelWatchResponse, type ScanResponse, type ScanRow, type CoarseSummary } from '../domain/coin-scan';
import type { LevelAlert, LevelAlertState } from '../domain/level-alert';
import type { ReviewTimeframe } from '../domain/trade';
import type { HeatScanPayload, MarketHeatResult } from '../domain/market-heat';
import {
  COARSE_POS_RANGE_FLOOR,
  DEFAULT_MARKET_DATA_SOURCE,
  MARKET_DATA_SOURCES,
  SCAN_SCOPES,
  defaultScanParams,
  isMarketDataSource,
  type MarketDataSource,
  type ScanScope,
} from '../domain/scan-scope';
import type { BoxBraceScanResponse } from '../server/coin-scan-service';
import { shortInstrument } from '../domain/instrument-symbol';
import { orderScanRows } from './coin-scan-rows';

/** 选品扫描结果: 按方法区分载荷。`shrink` 的 scope 由 `data.params.scope` 回显；`watch` 跨品种，无 scope。 */
export type ScanResult =
  | { method: 'shrink'; data: ScanResponse }
  | { method: 'watch'; data: LevelWatchResponse }
  | { method: 'box'; data: BoxBraceScanResponse }
  | { method: 'heat'; data: HeatScanPayload; anchorLabel: string };

export type CoinScanPanelProps = {
  /** 当前子模块 (加密 / 股票); 由 App 持有, 与结果面板共享。 */
  scope: ScanScope;
  /** 切换子模块; App 负责清空上一次结果。 */
  onScopeChange: (scope: ScanScope) => void;
  /**
   * Reports the venue the scan is running against (10/21).
   *
   * The level drawer draws on a chart, and that chart must come from the SAME
   * venue as the scan: the line's price and the scan's candles then share one
   * price basis, and the cross-venue rescale (`levelScaleFactor`) stays a
   * fallback instead of the daily path.
   */
  onSourceChange?: (source: MarketDataSource) => void;
  onScanned: (result: ScanResult) => void;
};

const SCOPE_LABELS: Record<ScanScope, string> = { crypto: '加密', equity: '股票' };

/**
 * How many rows the 选品 list shows before the user asks for more (10/21).
 *
 * The coarse screen is intentionally wide (≈44% of the pool at the calibration
 * point), so a live scan produced ~150 rows. The user asked for 20 — but the
 * cut belongs to the DISPLAY, not to the screen: the percentile thresholds are
 * the recall, and every attempt to tighten them dropped coins the user had
 * already approved as "structurally good" (measured — see
 * `10-20-anomaly-level-tracker/research/screen-redo.md`).
 */
const COLLAPSED_ROW_COUNT = 20;

const SOURCE_LABELS: Record<MarketDataSource, string> = { binance: '币安', okx: 'OKX', bitget: 'Bitget' };

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function localDateTimeLabel(epochMs: number): string {
  const date = new Date(epochMs);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function anchorScanLabel(anchorEpoch: number | null): string {
  return anchorEpoch === null ? `当前 ${localDateTimeLabel(Date.now())}` : `锚点 ${localDateTimeLabel(anchorEpoch)}`;
}

/**
 * 扫描数量 is a CAP now (上限保护), not the pool definition: the scan covers the
 * whole 加密 universe of the scope, and the box only limits it. An absent cap
 * renders as an EMPTY input, which is what "留空 = 全池" means on the wire.
 */
function topNInput(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

export function CoinScanPanel({ scope, onScopeChange, onScanned, onSourceChange }: CoinScanPanelProps) {
  const [method, setMethod] = useState<'shrink' | 'watch' | 'heat' | 'box'>('shrink');
  // 行情源: 初值 = 共享默认源, 挂载后由服务端启动源校正(见下)。
  const [source, setSource] = useState<MarketDataSource>(DEFAULT_MARKET_DATA_SOURCE);
  // 参数默认值按「源 × 品种」推导(成交额下限分级: 各源体量不同)。扫描数量留空 =
  // 全池 —— topN 只是上限保护, 不再是硬门槛(见 `scan-scope.ts`)。
  const [topN, setTopN] = useState(topNInput(defaultScanParams(DEFAULT_MARKET_DATA_SOURCE, scope).topN));
  const [minQuoteVolume24h, setMinQuoteVolume24h] = useState(String(defaultScanParams(DEFAULT_MARKET_DATA_SOURCE, scope).minQuoteVolume24h));
  // Optional scan anchor (local datetime); empty = scan "now".
  const [anchorInput, setAnchorInput] = useState('');
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanWarnings, setScanWarnings] = useState<string[]>([]);

  // 配置返回时要用「当时」的品种重算默认值: 挂载 effect 的闭包只会捕获首帧的
  // scope, 用户在配置返回前切了品种就会用过期 scope 覆盖两个输入框。
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);

  // 服务端的启动源才是选择器的正确初值(.env / MARKET_DATA_SOURCE)。取值失败 —
  // 离线、接口缺失、或测试环境没有 fetch(那是同步抛出,不是 rejected promise,
  // 所以先包一层 Promise.resolve) — 一律保留默认源, 选源只是可用性增强。
  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => fetch('/api/scan/config'))
      .then((response) => response.json() as Promise<{ source?: unknown }>)
      .then((body) => {
        if (cancelled || !isMarketDataSource(body?.source) || body.source === DEFAULT_MARKET_DATA_SOURCE) return;
        applyDefaults(body.source, scopeRef.current);
        setSource(body.source);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // 只在挂载时校正一次; 之后由用户点击决定。
  }, []);

  /** 换源/换品种都要重算默认值, 因为下限是「源 × 品种」的二维表。 */
  function applyDefaults(nextSource: MarketDataSource, nextScope: ScanScope) {
    const defaults = defaultScanParams(nextSource, nextScope);
    setTopN(topNInput(defaults.topN));
    setMinQuoteVolume24h(String(defaults.minQuoteVolume24h));
  }

  /** Switching sub-module resets the scope-specific params and drops 热度 (crypto-only). */
  function changeScope(next: ScanScope) {
    if (next === scope) return;
    onScopeChange(next);
    applyDefaults(source, next);
    if (next === 'equity' && method === 'heat') setMethod('shrink');
    setError(null);
  }

  /** 换行情源: 扫描请求带 source, 默认参数随之重新推导。 */
  function changeSource(next: MarketDataSource) {
    if (next === source) return;
    // 10/21: the caller keeps the venue so the level drawer can follow it.
    onSourceChange?.(next);
    setSource(next);
    applyDefaults(next, scope);
    setError(null);
  }

  async function scan() {
    if (method === 'shrink') {
      const inputs = [minQuoteVolume24h];
      if (inputs.some((value) => value.trim() === '' || !Number.isFinite(Number(value)))) {
        setError('参数无效,请检查');
        return;
      }
      // 扫描数量留空 = 全池(合法); 填了就必须是 >= 1 的有限数。
      if (topN.trim() !== '' && !(Number.isFinite(Number(topN)) && Number(topN) >= 1)) {
        setError('参数无效,请检查');
        return;
      }
    }
    const anchorEpoch = anchorInput.trim() === '' ? null : Date.parse(anchorInput);
    if (anchorInput.trim() !== '' && !Number.isFinite(anchorEpoch)) {
      setError('时间点无效,请检查');
      return;
    }
    setScanning(true);
    setError(null);
    setScanWarnings([]);
    try {
      const query = new URLSearchParams({ method, scope, source });
      if (method === 'shrink') {
        // 留空 = 不发 topN = 全池。
        if (topN.trim() !== '') query.set('topN', topN);
        query.set('minQuoteVolume24h', minQuoteVolume24h);
      }
      if (anchorEpoch !== null) query.set('anchor', String(anchorEpoch));
      const response = await fetch(`/api/scan?${query.toString()}`);
      const payload = (await response.json()) as (ScanResponse | LevelWatchResponse | MarketHeatResult) & { error?: string };
      if (!response.ok) throw new Error(payload.error || '扫描失败');
      if (method === 'heat') {
        const heat = payload as HeatScanPayload;
        setScanWarnings(heat.warnings ?? []);
        onScanned({ method: 'heat', data: heat, anchorLabel: anchorScanLabel(anchorEpoch) });
      } else if (method === 'watch') {
        const watch = payload as LevelWatchResponse;
        setScanWarnings(watch.warnings ?? []);
        onScanned({ method: 'watch', data: watch });
      } else {
        const scan = payload as ScanResponse;
        setScanWarnings(scan.warnings ?? []);
        onScanned({ method: 'shrink', data: scan });
      }
    } catch (scanError) {
      setError(scanError instanceof Error ? scanError.message : '扫描失败');
    } finally {
      setScanning(false);
    }
  }

  return (
    <div className="coin-scan-panel">
      <div className="coin-scan-scope-row">
        <span>品种</span>
        <span className="coin-scan-scope">
          {SCAN_SCOPES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={candidate === scope ? 'selected' : ''}
              onClick={() => changeScope(candidate)}
            >
              {SCOPE_LABELS[candidate]}
            </button>
          ))}
        </span>
      </div>
      <div className="coin-scan-scope-row">
        <span>行情源</span>
        <span className="coin-scan-scope">
          {MARKET_DATA_SOURCES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={candidate === source ? 'selected' : ''}
              onClick={() => changeSource(candidate)}
            >
              {SOURCE_LABELS[candidate]}
            </button>
          ))}
        </span>
      </div>
      <label>
        方法
        <select value={method} onChange={(event) => setMethod(event.target.value as 'shrink' | 'watch' | 'heat')}>
          {/* 10/21: 「距你标的线」→「主升浪候选」。这个方法找的是 1D 粗筛存活的盘整币
              （盘得够久 + 收住了 + 不在趋势中）——「有机会开主升浪」的候选；名字说的是
              它扫什么，「距线」只是行内读数（线的精度来自你，不来自算法）。 */}
          <option value="shrink">主升浪候选</option>
          {/* 10/21 标线监控：你画过线的币的持续跟进 —— 不经过粗筛，行集合就是画线名单。 */}
          <option value="watch">标线监控</option>
          {scope === 'crypto' && <option value="heat">热度</option>}
        </select>
      </label>
      <div className="coin-scan-params">
        {method === 'shrink' && (
          <>
            <label>
              扫描数量
              <input
                type="number"
                min="1"
                value={topN}
                placeholder="全池"
                title="上限保护: 留空 = 全池(扫描整个品种池后再粗筛)"
                onChange={(event) => setTopN(event.target.value)}
              />
            </label>
            <label>
              最低成交额
              <input type="number" min="0" value={minQuoteVolume24h} onChange={(event) => setMinQuoteVolume24h(event.target.value)} />
            </label>
          </>
        )}
        <label>
          扫描时间点
          <input type="datetime-local" value={anchorInput} onChange={(event) => setAnchorInput(event.target.value)} />
        </label>
      </div>
      <div className="panel-status hint coin-scan-help">
        <p>
          {scope === 'equity'
            ? '范围 = 美股 + 韩股：休市时段整体剔除，只使用真实交易时段的 K 线（盘前 04:00 – 盘后 20:00 ET）。'
            : '范围 = 加密 + 指数 + 商品，7×24 参与，不受交易时段影响。'}
        </p>
        {method === 'shrink' ? (
          <>
            <p>
              找最近 {DEFAULT_COARSE_PARAMS.windowDays} 根日线振幅较小、首尾变化不大，且不贴近近期低位的品种。
            </p>
            <p>结果只是横盘候选，不代表已经启动，也不自动判断买点。你画线后，列表会显示现价离这些线还有多远；没画线显示「—」。</p>
            <p>扫描数量留空 = 全部，填写则只限制最多扫描数；最低成交额按 24h 成交额过滤。时间点留空 = 现在，填入则只使用该时刻前已完成的 K 线。</p>
          </>
        ) : (
          <p>
            {method === 'watch'
              ? '标线监控：只列你画过线的币（所有周期、跨品种），不经过横盘筛选 —— 画了线但已不满足盘整条件的币照样在。'
                + '每行报现价、24h 涨跌和各周期离我画的线三档（很近/较近/还远），按离线最近排序；当前行情源解析不到的画线币会单独提示。'
                + '时间点留空 = 现在，填入则回放该时刻的状态。'
              : '市场温度看整体（成交额 Top80），活跃榜帮你先看图（Top120）：按相对自身的成交额与波幅排序；近4h只提示加速/降温，不判断买卖点。'}
          </p>
        )}
      </div>
      <button className="save-button" disabled={scanning} onClick={() => void scan()}>
        {scanning ? '扫描中…' : '扫描'}
      </button>
      {scanWarnings.length > 0 && scanWarnings.map((warning) => (
        <p key={warning} className="panel-status warn">{warning}</p>
      ))}
      {error && <p className="panel-status bad">{error}</p>}
    </div>
  );
}

export type CoinScanResultsProps = {
  /** The shrink scan's response OR the watch view's — both render through this table. */
  result: ScanResponse | LevelWatchResponse | null;
  leaderCoins: string[];
  onToggleLeaderCoin: (instrument: string) => void;
  /** Instruments the user manually demoted (日线结构不适合做多); rendered last and dimmed. */
  demotedCoins: string[];
  onToggleDemotedCoin: (instrument: string) => void;
  /**
   * Open the chart for this instrument so the user can DRAW a level on it.
   * The 选品 list has no chart of its own, so the request has to leave this
   * module — the caller decides where it lands.
   */
  onDrawLevel?: (instrument: string) => void;
};

/**
 * Whether a results payload is the 标线监控 (watch) view's. The watch view has no
 * scope and no coarse screen — its rows are the user's drawn lines — so the
 * results table branches on this instead of reading screen fields.
 */
function isLevelWatchResult(result: ScanResponse | LevelWatchResponse): result is LevelWatchResponse {
  return result.params.method === 'watch';
}

export function CoinScanResults({ result, leaderCoins, onToggleLeaderCoin, demotedCoins, onToggleDemotedCoin, onDrawLevel }: CoinScanResultsProps) {
  const [copiedInstrument, setCopiedInstrument] = useState<string | null>(null);
  const [expandedInstrument, setExpandedInstrument] = useState<string | null>(null);
  /**
   * 10/21: the coarse screen is deliberately WIDE (it keeps ~44% of the pool by
   * design — see `coin-scan.md`), so a live scan listed ~150 rows. The user asked
   * for 20. The cut is a DISPLAY cut, not a screen change: the server still
   * returns every survivor and the percentile thresholds are untouched, because
   * tightening them was measured to drop the coins the user had already
   * approved (see `10-20-anomaly-level-tracker/research/screen-redo.md`).
   *
   * The rows are already ordered by the server ("closest to the line you drew
   * comes first"), so the first 20 are the 20 worth looking at — and
   * 「显示更多」 opens the rest.
   */
  const [showAllRows, setShowAllRows] = useState(false);

  function copyInstrument(instrument: string) {
    const copyText = shortInstrument(instrument).toLowerCase();
    navigator.clipboard.writeText(copyText).then(() => {
      setCopiedInstrument(instrument);
      window.setTimeout(() => {
        setCopiedInstrument((current) => (current === instrument ? null : current));
      }, 1500);
    }).catch(() => {
      setCopiedInstrument(null);
    });
  }

  if (!result) {
    return <div className="empty-state">在左侧选择参数并点击「扫描」</div>;
  }
  // The watch view reuses this table with a different row criterion: there is no
  // scope (it crosses 品种) and no coarse screen (rows are the drawn lines, not
  // the 盘整 survivors), so the header/stat line and the structure column adapt.
  let coarse: CoarseSummary | undefined;
  let scopeLabel: string | null;
  let missingInstruments: string[] | undefined;
  let skippedInstruments: string[] | undefined;
  let metadataUnavailable: boolean | undefined;
  if (isLevelWatchResult(result)) {
    scopeLabel = null;
    missingInstruments = result.missingInstruments;
  } else {
    scopeLabel = SCOPE_LABELS[result.params.scope ?? 'crypto'];
    coarse = result.coarse;
    skippedInstruments = result.skippedInstruments;
    metadataUnavailable = result.metadataUnavailable;
  }
  // The service sorts scanned rows (10/20: the coin whose price is CLOSEST to a
  // line the user drew comes first) and the UI keeps that order, except that
  // manually demoted rows sink to the bottom (a stable partition, not a re-rank).
  const rows = orderScanRows(result.scanned, demotedCoins);
  // 行入选: shrink = 通过 1D 粗筛;watch = 画了线。「很近」是行内子集(价格已到线附近)。
  const alertRows = rows.filter((row) => row.alertTimeframes.length > 0).length;
  // The DISPLAY cut (10/21). Demoted rows already sank to the bottom, so they
  // never hold one of the 20 slots — a coin the user explicitly pushed down must
  // not take a place in the short list.
  const visibleRows = showAllRows ? rows : rows.slice(0, COLLAPSED_ROW_COUNT);
  const hiddenRows = rows.length - visibleRows.length;
  return (
    <>
      <header className="detail-header">
        <div>
          <h1>{scopeLabel ? `选品结果 · ${scopeLabel}` : '标线监控'}</h1>
          <p>
            {scopeLabel
              ? `${coarse ? `扫描 ${coarse.candidates} 个 → ` : ''}符合横盘条件 ${result.scanned.length} 个 · 靠近画线 ${alertRows} 个`
              : `监控 ${result.scanned.length} 个画线币 · 靠近画线 ${alertRows} 个`}
            {hiddenRows > 0 ? ` · 显示 ${visibleRows.length} 个` : ''}
            {hiddenRows > 0 && (
              <button type="button" className="coin-scan-more" onClick={() => setShowAllRows(true)}>
                显示更多（还有 {hiddenRows} 个）
              </button>
            )}
            {showAllRows && rows.length > COLLAPSED_ROW_COUNT && (
              <button type="button" className="coin-scan-more" onClick={() => setShowAllRows(false)}>
                收起，只看前 {COLLAPSED_ROW_COUNT} 个
              </button>
            )}
          </p>
          {coarse && (
            <details className="coin-scan-note coin-scan-metric-help">
              <summary>指标怎么算？</summary>
              <div className="coin-scan-metric-help-body">
                <p><strong>{coarse.windowDays} 日振幅：</strong>最近 {coarse.windowDays} 根已完成日线中，最高价到最低价的跨度（包含影线）占最新收盘价的比例；越小表示近期波动越窄。</p>
                <p><strong>{coarse.windowDays} 日变动：</strong>同一窗口最后一根相对第一根收盘价的绝对变化，占第一根收盘价的比例，不分涨跌方向；越小表示越接近横盘。</p>
                <p><strong>历史价格位置：</strong>最新已完成日线收盘价在本次读取的日线序列最高价与最低价之间的位置，0% 靠低位、100% 靠高位；这里不是全部历史。</p>
                <p>
                  <strong>本次通过门槛：</strong>{coarse.windowDays} 日振幅 ≤ {formatPercent(coarse.rangePctThreshold)}，{coarse.windowDays} 日变动 ≤ {formatPercent(coarse.netPctThreshold)}，历史价格位置 ≥ {formatPercent(COARSE_POS_RANGE_FLOOR)}。前两项随当前候选池重新计算。
                </p>
                <p><strong>近期典型波动：</strong>对应周期单根 K 线振幅的中位数，用各币自己的波动衡量画线距离。</p>
                <p><strong>距离状态：</strong>很近 = 不超过 0.5 倍典型波动；较近 = 大于 0.5 且不超过 1 倍；还远 = 大于 1 倍。距离为正表示现价在线上方，为负表示在线下方。</p>
              </div>
            </details>
          )}
          {result.levelScaleNotes && result.levelScaleNotes.length > 0 && (
            <p className="coin-scan-note" title={result.levelScaleNotes.join('\n')}>
              {result.levelScaleNotes.length} 条标的线未能换算到本行情源的价位（未缩放测量）
            </p>
          )}
          {skippedInstruments && skippedInstruments.length > 0 && (
            <p className="coin-scan-skip-hint" title={skippedInstruments.join(', ')}>
              已跳过 {skippedInstruments.length} 个休市标的:{formatSkippedNames(skippedInstruments)}
            </p>
          )}
          {result.failedInstruments && result.failedInstruments.length > 0 && (
            <p className="coin-scan-skip-hint" title={result.failedInstruments.join(', ')}>
              已跳过 {result.failedInstruments.length} 个取数失败标的:{formatSkippedNames(result.failedInstruments)}
            </p>
          )}
          {missingInstruments && missingInstruments.length > 0 && (
            <p className="coin-scan-skip-hint" title={missingInstruments.join(', ')}>
              已跳过 {missingInstruments.length} 个本行情源没有的画线标的:{formatSkippedNames(missingInstruments)}
            </p>
          )}
          {metadataUnavailable && (
            <p className="coin-scan-skip-hint" title="币安 exchangeInfo 元数据不可用，本次未按交易时段过滤">
              休市过滤未生效:合约类别元数据拉取失败，本次结果可能包含休市标的
            </p>
          )}
        </div>
      </header>
      <div className="coin-scan-table-wrap">
        <table className="coin-scan-table">
          <thead>
            <tr>
              <th>币</th>
              <th>最新价</th>
              <th>24h 涨跌</th>
              <th>成交额</th>
              <th>日线表现</th>
              <th>离我画的线</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => {
              const isDemoted = demotedCoins.includes(row.instrument);
              return (
                <Fragment key={row.instrument}>
                  <tr className={isDemoted ? 'demoted' : 'qualified'}>
                    <td>
                      {shortInstrument(row.instrument)}
                      {/* 「已画」徽标（10/26）:距线列的数字一定来自你手画的线,
                          徽标让它一眼可辨 —— 包括画过但休市测不出(距线「—」)的行。 */}
                      {row.drawnLineCount > 0 && (
                        <span
                          className="coin-scan-drawn"
                          title={`已手画 ${row.drawnLineCount} 条线（${row.drawnTimeframes.join('、')}）`}
                        >
                          已画
                        </span>
                      )}
                    </td>
                    <td>{formatPrice(row.lastPrice)}</td>
                    <td className={row.change24h >= 0 ? 'profit' : 'loss'}>{row.change24h >= 0 ? '+' : ''}{row.change24h.toFixed(2)}%</td>
                    <td>{formatVolume(row.quoteVolume24h)}</td>
                    <td>{formatCoarse(row, coarse?.windowDays)}</td>
                    <td>{formatLevelAlerts(row)}</td>
                    <td>
                      <button
                        type="button"
                        className="coin-scan-copy"
                        title="展开各周期画线距离明细"
                        onClick={() => setExpandedInstrument((current) => (current === row.instrument ? null : row.instrument))}
                      >
                        {expandedInstrument === row.instrument ? '收起' : '详情'}
                      </button>
                      {onDrawLevel && (
                        <button
                          type="button"
                          className="coin-scan-copy"
                          title="打开这个币的图表，标一条压力位/趋势线"
                          onClick={() => onDrawLevel(row.instrument)}
                        >
                          画线
                        </button>
                      )}
                      <button
                        type="button"
                        className="coin-scan-copy"
                        title={leaderCoins.includes(row.instrument) ? `取消 ${shortInstrument(row.instrument)} 的龙头币标记` : `将 ${shortInstrument(row.instrument)} 记为龙头币`}
                        onClick={() => onToggleLeaderCoin(row.instrument)}
                      >
                        {leaderCoins.includes(row.instrument) ? '已记' : '记龙头'}
                      </button>
                      <button
                        type="button"
                        className="coin-scan-copy"
                        aria-pressed={isDemoted}
                        title={isDemoted ? `取消 ${shortInstrument(row.instrument)} 的降权` : `将 ${shortInstrument(row.instrument)} 降权(沉底并灰化)`}
                        onClick={() => onToggleDemotedCoin(row.instrument)}
                      >
                        {isDemoted ? '已降权' : '降权'}
                      </button>
                      <button
                        type="button"
                        className="coin-scan-copy"
                        title={`复制 ${shortInstrument(row.instrument).toLowerCase()}`}
                        onClick={() => copyInstrument(row.instrument)}
                      >
                        {copiedInstrument === row.instrument ? '已复制' : '复制'}
                      </button>
                    </td>
                  </tr>
                  {expandedInstrument === row.instrument && (
                    <tr className={isDemoted ? 'coin-scan-detail-row demoted' : 'coin-scan-detail-row'}>
                      <td colSpan={8}>
                        <p className="coin-scan-detail-note">正数 = 现价在线上方，负数 = 在线下方；距离按近期典型波动折算。</p>
                        <table className="coin-scan-detail-table">
                          <thead>
                            <tr>
                              <th>K 线周期</th>
                              <th>现价距画线</th>
                              <th>近期典型波动</th>
                              <th>相当于几倍波动</th>
                              <th>状态</th>
                            </tr>
                          </thead>
                          <tbody>
                            {scanTimeframes.map((timeframe) => {
                              const alert = row.levelAlerts[timeframe];
                              return (
                                <tr key={timeframe} className={alert?.state === 'alert' ? 'qualified' : ''}>
                                  <td>{timeframe}</td>
                                  <td>
                                    {alert
                                      ? `${alert.distancePct >= 0 ? '+' : ''}${alert.distancePct.toFixed(2)}%`
                                      : '—'}
                                  </td>
                                  <td>{alert ? `${alert.scalePct.toFixed(2)}%` : '—'}</td>
                                  <td>{alert ? `${alert.ratio.toFixed(2)}×` : '—'}</td>
                                  <td>{alert ? levelStateLabel(alert.state) : '—'}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

// OKX symbols carry a `-USDT-SWAP` suffix (BTC-USDT-SWAP) that we strip for
// display; Binance perpetuals (XAUUSDT, BTCUSDT) have no suffix and pass through
// as-is. The helper now lives in `domain/instrument-symbol.ts` (10/21) so the
// display name and the canonical matching name cannot drift apart.

/** First 8 skipped instruments, then "等 N 个" when truncated (full list in `title`). */
const SKIPPED_NAME_LIMIT = 8;
function formatSkippedNames(skipped: readonly string[]): string {
  const names = skipped.slice(0, SKIPPED_NAME_LIMIT).map(shortInstrument).join('、');
  const extra = skipped.length - SKIPPED_NAME_LIMIT;
  return extra > 0 ? `${names} 等 ${extra} 个` : names;
}

// 距线 column: how far the price is from the line the USER drew, per timeframe.
// The ratio (distance ÷ that coin's own volatility scale) is what the alert
// state is built on, so it is the number shown first.
function formatLevelAlerts(row: ScanRow): ReactNode {
  const parts = scanTimeframes
    .map((timeframe) => ({ timeframe, alert: row.levelAlerts[timeframe] }))
    .filter((entry): entry is { timeframe: ReviewTimeframe; alert: LevelAlert } => entry.alert !== null);
  if (!parts.length) return '—';
  return (
    <>
      {parts.map(({ timeframe, alert }) => (
        <div key={timeframe} className={`coin-scan-level ${alert.state}`}>
          <span className="coin-scan-level-tf">{timeframe}</span>
          <span className="coin-scan-level-dist">
            {alert.distancePct >= 0 ? '+' : ''}
            {alert.distancePct.toFixed(2)}%
          </span>
          <span className="coin-scan-level-state">{levelStateLabel(alert.state)}</span>
        </div>
      ))}
    </>
  );
}

function levelStateLabel(state: LevelAlertState): string {
  if (state === 'alert') return '很近';
  if (state === 'watch') return '较近';
  return '还远';
}

// 日线表现 column: keep the original coarse-screen values, but label them by
// what the user can read (recent amplitude / direction-free change / position).
// The title preserves this scan's actual cuts without changing their semantics.
function formatCoarse(row: ScanRow, windowDays: number | undefined): ReactNode {
  const coarse = row.coarse;
  if (!coarse) return '—';
  const window = windowDays ?? DEFAULT_COARSE_PARAMS.windowDays;
  const title =
    `本次参考门槛: ${window} 日振幅 ≤ ${formatPercent(coarse.rangePctThreshold)}，${window} 日变动 ≤ ${formatPercent(coarse.netPctThreshold)}（随当前候选池重算）` +
    `，历史价格位置 ≥ ${formatPercent(COARSE_POS_RANGE_FLOOR)}`;
  return (
    <span className="coin-scan-coarse" title={title}>
      <span>{`${window} 日振幅 ${formatPercent(coarse.rangePct)}`}</span>
      <span>{`${window} 日变动 ${formatPercent(coarse.netPct)}`}</span>
      <span>{`历史价格位置 ${formatPercent(coarse.posRange)}`}</span>
    </span>
  );
}

/** A 0..1 relative measure as a percent (0.459 → "45.9%"); unknown cuts read as "—". */
function formatPercent(value: number): string {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—';
}

function formatPrice(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1000) return value.toFixed(0);
  if (value >= 1) return value.toFixed(2);
  return value.toFixed(4);
}

function formatVolume(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return value.toFixed(0);
}
