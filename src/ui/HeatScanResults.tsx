import { useRef, useState, type ReactNode } from 'react';
import type { HeatRow, MarketHeatResult } from '../domain/market-heat';
import { shortInstrument } from '../domain/instrument-symbol';
import { isMarketDataSource } from '../domain/scan-scope';
import {
  DEFAULT_VISUAL_ANALYSIS_HEAT_LIMIT,
  selectVisualAnalysisHeatRows,
  VISUAL_ANALYSIS_HEAT_LIMITS,
  type CreateVisualAnalysisRunInput,
  type VisualAnalysisHeatLimit,
} from '../domain/visual-analysis';
import { CopyInstrumentButton } from './CopyInstrumentButton';
import { CapitalFlowBadge } from './CapitalFlowBadge';
import { formatSigned, formatVolume, MarketHeatView } from './market-heat-view';

const COLLAPSED_ROW_COUNT = 20;

type ActivitySort = 'activity' | 'volume' | 'range' | 'absoluteChange';
type ActivityFilter = 'all' | 'accelerating' | 'cooling' | 'insufficient';

function sortValue(row: HeatRow, mode: ActivitySort): number {
  if (mode === 'absoluteChange') return Math.abs(row.changePct);
  if (mode === 'volume') return row.quoteVolumeRatio20d ?? Number.NEGATIVE_INFINITY;
  if (mode === 'range') return row.rangeRatio20d ?? Number.NEGATIVE_INFINITY;
  return row.activityScore ?? Number.NEGATIVE_INFINITY;
}

function sortActivityRows(rows: readonly HeatRow[], mode: ActivitySort): HeatRow[] {
  return [...rows].sort((a, b) => sortValue(b, mode) - sortValue(a, mode));
}

function filterActivityRow(row: HeatRow, filter: ActivityFilter): boolean {
  if (filter === 'insufficient') return row.activityScore == null;
  if (filter === 'accelerating') return (row.recent4hVolumeIntensity ?? Number.NEGATIVE_INFINITY) > 1;
  if (filter === 'cooling') return (row.recent4hVolumeIntensity ?? Number.POSITIVE_INFINITY) < 1;
  return true;
}

function ratio(value: number | null | undefined): string {
  return value == null ? '—' : `${value.toFixed(2)}x`;
}

function recency(row: HeatRow) {
  const value = row.recent4hVolumeIntensity;
  if (value == null) return { label: '—', className: 'unknown' };
  if (value > 1) return { label: `${ratio(value)} · 加速`, className: 'accelerating' };
  if (value < 1) return { label: `${ratio(value)} · 降温`, className: 'cooling' };
  return { label: `${ratio(value)} · 持平`, className: 'flat' };
}

/** 选品「热度」：市场温度摘要 + 活跃度工作清单。活跃度只安排看图顺序。 */
export function HeatScanResults({
  result,
  label,
  capitalFlowAnchor,
  onOpenChart,
  onOpenReview,
  onStartReview,
  onStartVisualAnalysis,
  visualAnalysisStarting = false,
  visualAnalysisActive = false,
  visualAnalysisStartError,
  visualAnalysisPanel,
}: {
  result: MarketHeatResult;
  label: string;
  /** ISO timestamp from the displayed heat snapshot; no live form/Date.now(). */
  capitalFlowAnchor?: string;
  onOpenChart?: (instrument: string) => void;
  onOpenReview?: (instrument: string, queue: readonly string[]) => void;
  onStartReview?: (queue: readonly string[]) => void;
  onStartVisualAnalysis?: (input: CreateVisualAnalysisRunInput) => Promise<void>;
  visualAnalysisStarting?: boolean;
  visualAnalysisActive?: boolean;
  visualAnalysisStartError?: string | null;
  visualAnalysisPanel?: ReactNode;
}) {
  const hasActivity = result.activityCandidates !== undefined;
  const [sortMode, setSortMode] = useState<ActivitySort>('activity');
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [showAllRows, setShowAllRows] = useState(false);
  const [heatLimit, setHeatLimit] = useState<VisualAnalysisHeatLimit>(DEFAULT_VISUAL_ANALYSIS_HEAT_LIMIT);
  const [localVisualAnalysisError, setLocalVisualAnalysisError] = useState<string | null>(null);
  const startPendingRef = useRef(false);
  const candidates = result.activityCandidates ?? [];
  const filteredRows = sortActivityRows(candidates.filter((row) => filterActivityRow(row, filter)), sortMode);
  const visibleRows = showAllRows ? filteredRows : filteredRows.slice(0, COLLAPSED_ROW_COUNT);
  const hiddenRows = filteredRows.length - visibleRows.length;
  const scoredCount = candidates.filter((row) => row.activityScore != null).length;
  const reviewQueue = filteredRows.map((row) => row.instrument);
  const canOpenChart = Boolean(onOpenReview || onOpenChart);

  function changeFilter(next: ActivityFilter) {
    setFilter(next);
    setShowAllRows(false);
  }

  function openReviewFor(instrument: string) {
    if (onOpenReview) onOpenReview(instrument, reviewQueue);
    else onOpenChart?.(instrument);
  }

  async function startVisualAnalysis() {
    if (!onStartVisualAnalysis || startPendingRef.current || visualAnalysisStarting || visualAnalysisActive) return;
    if (!('source' in result) || !isMarketDataSource(result.source)
      || !('anchor' in result) || typeof result.anchor !== 'number' || !Number.isFinite(result.anchor) || result.anchor <= 0) {
      setLocalVisualAnalysisError('热度结果缺少服务端 source/anchor，请重新扫描后再试');
      return;
    }
    startPendingRef.current = true;
    setLocalVisualAnalysisError(null);
    try {
      await onStartVisualAnalysis({
        source: result.source,
        anchor: result.anchor,
        heatLimit,
        heatRows: selectVisualAnalysisHeatRows(filteredRows, heatLimit),
      });
    } catch (error) {
      setLocalVisualAnalysisError(error instanceof Error ? error.message : '创建 AI 行情分析失败');
    } finally {
      startPendingRef.current = false;
    }
  }

  return (
    <>
      <header className="detail-header">
        <div>
          <h1>选品结果 · 活跃度</h1>
          <p>{label} · 资金面与市场温度看背景，活跃榜决定先看哪张图</p>
        </div>
      </header>
      <section className="market-heat-panel heat-scan-results">
        <div className="market-heat-body">
          <div className="heat-context-grid" aria-label="市场背景">
            {capitalFlowAnchor && (
              <section className="heat-context-flow" aria-label="资金面">
                <CapitalFlowBadge entryTime={capitalFlowAnchor} />
                <p>USDT+USDC 稳定币净增发 · 7日 / 30日购买力方向</p>
              </section>
            )}
            <section className="heat-context-temperature" aria-label="市场温度">
              <div className="heat-context-title">市场温度</div>
              <MarketHeatView result={result} layout="columns" showBoards={!hasActivity} />
            </section>
          </div>
          {onStartVisualAnalysis && (
            <section className="visual-analysis-entry" aria-label="创建 AI 行情分析">
              <label>
                热度前
                <select
                  aria-label="AI 热度品种数"
                  value={heatLimit}
                  onChange={(event) => setHeatLimit(Number(event.target.value) as VisualAnalysisHeatLimit)}
                >
                  {VISUAL_ANALYSIS_HEAT_LIMITS.map((limit) => <option key={limit} value={limit}>{limit}</option>)}
                </select>
                个
              </label>
              <button
                type="button"
                className="visual-analysis-start"
                disabled={visualAnalysisStarting || visualAnalysisActive}
                title={visualAnalysisActive ? '已有 AI 行情分析运行中' : '按当前筛选与排序创建一次分析'}
                onClick={() => void startVisualAnalysis()}
              >
                {visualAnalysisStarting ? '创建中…' : 'AI 行情分析'}
              </button>
              <span>{visualAnalysisActive ? '已有任务运行中；可展开下方当前任务查看。' : '使用当前筛选 + 排序结果；“显示更多”不影响选取，基础资产另计。'}</span>
            </section>
          )}
          {(localVisualAnalysisError || visualAnalysisStartError) && (
            <p className="visual-analysis-error" role="alert">创建失败：{localVisualAnalysisError ?? visualAnalysisStartError}</p>
          )}
          {visualAnalysisPanel && <div className="visual-analysis-panel-slot">{visualAnalysisPanel}</div>}
          {hasActivity && (
            <section className="heat-activity-section" aria-label="活跃度候选">
              <div className="heat-activity-heading">
                <div>
                  <h2>活跃度候选</h2>
                  <p>
                    活跃池 {result.activityPoolSize ?? candidates.length} · 可计算 {scoredCount} · 当前显示 {visibleRows.length}/{filteredRows.length}
                  </p>
                </div>
                <div className="heat-activity-heading-actions">
                  {onStartReview && reviewQueue.length > 0 && (
                    <button
                      type="button"
                      className="coin-scan-copy heat-review-start"
                      onClick={() => onStartReview(reviewQueue)}
                    >
                      开始筛图
                    </button>
                  )}
                  <label className="heat-activity-sort">
                    排序
                    <select aria-label="活跃榜排序" value={sortMode} onChange={(event) => setSortMode(event.target.value as ActivitySort)}>
                      <option value="activity">综合活跃</option>
                      <option value="volume">成交额倍数</option>
                      <option value="range">波幅倍数</option>
                      <option value="absoluteChange">24h绝对涨跌</option>
                    </select>
                  </label>
                </div>
              </div>
              <div className="heat-activity-filters" aria-label="活跃榜筛选">
                {([
                  ['all', '全部'],
                  ['accelerating', '近4h加速'],
                  ['cooling', '近4h降温'],
                  ['insufficient', '历史不足'],
                ] as const).map(([value, text]) => (
                  <button
                    key={value}
                    type="button"
                    className={filter === value ? 'selected' : ''}
                    aria-pressed={filter === value}
                    onClick={() => changeFilter(value)}
                  >
                    {text}
                  </button>
                ))}
              </div>
              <div className="coin-scan-table-wrap heat-activity-table-wrap">
                <table className="coin-scan-table heat-activity-table">
                  <thead>
                    <tr>
                      <th>币</th>
                      <th>活跃度</th>
                      <th>成交额倍数</th>
                      <th>波幅倍数</th>
                      <th>近4h强度</th>
                      <th>24h涨跌</th>
                      <th>24h成交额</th>
                      {canOpenChart && <th>操作</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row) => {
                      const recent = recency(row);
                      return (
                        <tr key={row.instrument}>
                          <td><strong>{shortInstrument(row.instrument)}</strong></td>
                          <td className="heat-activity-score">{row.activityScore == null ? '—' : row.activityScore.toFixed(2)}</td>
                          <td>{ratio(row.quoteVolumeRatio20d)}</td>
                          <td>{ratio(row.rangeRatio20d)}</td>
                          <td className={`heat-recency ${recent.className}`}>{recent.label}</td>
                          <td className={row.changePct >= 0 ? 'profit' : 'loss'}>{formatSigned(row.changePct)}</td>
                          <td>≈{formatVolume(row.windowQuoteVolume)}</td>
                          {canOpenChart && (
                            <td>
                              <div className="heat-row-actions">
                                <CopyInstrumentButton instrument={row.instrument} />
                                <button type="button" className="coin-scan-copy" onClick={() => openReviewFor(row.instrument)}>看图</button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filteredRows.length === 0 && <p className="market-heat-board-empty">当前筛选下没有候选</p>}
              </div>
              {hiddenRows > 0 && (
                <button type="button" className="coin-scan-more" onClick={() => setShowAllRows(true)}>显示更多（还有 {hiddenRows} 个）</button>
              )}
              {showAllRows && filteredRows.length > COLLAPSED_ROW_COUNT && (
                <button type="button" className="coin-scan-more" onClick={() => setShowAllRows(false)}>收起，只看前 {COLLAPSED_ROW_COUNT} 个</button>
              )}
              <details className="coin-scan-note heat-activity-help">
                <summary>指标怎么算？</summary>
                <div className="coin-scan-metric-help-body">
                  <p><strong>成交额倍数</strong>：滚动24h成交额 ÷ 过去20个完整日线成交额中位数。</p>
                  <p><strong>波幅倍数</strong>：滚动24h最高至最低跨度 ÷ 过去20个完整日线跨度中位数。</p>
                  <p><strong>活跃度</strong>：√（成交额倍数 × 波幅倍数），只安排看图顺序，不预测方向。</p>
                  <p><strong>近4h强度</strong>：最近4h每小时成交额 ÷ 前20h每小时成交额；大于 1 为加速，小于 1 为降温，不是买卖否决条件。</p>
                  <p>「—」表示历史不足或基线无效，相关候选始终排在可计算项之后。</p>
                </div>
              </details>
            </section>
          )}
        </div>
      </section>
    </>
  );
}
