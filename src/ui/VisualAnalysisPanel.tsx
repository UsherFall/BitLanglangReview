import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  VISUAL_ANALYSIS_TIMEFRAMES,
  type VisualAnalysisItemStatus,
  type VisualAnalysisRunStatus,
  type VisualAnalysisSnapshot,
  type VisualBaselineAssetId,
  type VisualMarketRegime,
} from '../domain/visual-analysis';
import { isVisualAnalysisRunActive, visualAnalysisImageUrl } from './visual-analysis-api';
import { useVisualAnalysisRun } from './use-visual-analysis-run';

type VisualAnalysisView = VisualAnalysisSnapshot['views'][number];
type VisualAnalysisItem = VisualAnalysisSnapshot['items'][number];

const RUN_STATUS_LABELS: Record<VisualAnalysisRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
  cancelled: '已取消',
};

const ITEM_STATUS_LABELS: Record<VisualAnalysisItemStatus, string> = {
  pending: '等待中',
  running: '分析中',
  completed: '已完成',
  failed: '失败',
  unavailable: '不可用',
  cancelled: '已取消',
};

const REGIME_LABELS: Record<VisualMarketRegime, string> = {
  up: '上涨',
  down: '下跌',
  range: '震荡',
  unknown: '未知 / 信息不足',
};

const ASSET_LABELS: Record<VisualBaselineAssetId, string> = {
  bitcoin: 'BTC 基础资产',
  gold: '黄金基础资产',
  nasdaq: '纳指基础资产',
};

function itemName(item: VisualAnalysisItem): string {
  return item.instrument ?? (item.asset ? ASSET_LABELS[item.asset] : '未命名品种');
}

function originLabel(item: VisualAnalysisItem): string {
  const labels = [];
  if (item.origins.includes('heat')) labels.push('热度');
  if (item.origins.includes('baseline')) labels.push('基础');
  return labels.join(' + ');
}

function timeLabel(epochMs: number): string {
  return new Date(epochMs).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
}

/** Current-run UI only: no history browser and no browser-side task state machine. */
export function VisualAnalysisPanel({ runId, onActiveChange, onMissingRun }: {
  runId: string | null;
  onActiveChange?: (active: boolean) => void;
  /** Called once when the server reports this run id no longer exists (404). */
  onMissingRun?: () => void;
}) {
  const { snapshot, pollError, cancelError, cancelling, cancel } = useVisualAnalysisRun(runId, onActiveChange, onMissingRun);
  const [expanded, setExpanded] = useState(true);
  const [selectedView, setSelectedView] = useState<VisualAnalysisView | null>(null);
  const closeSelectedView = useCallback(() => setSelectedView(null), []);

  useEffect(() => {
    setExpanded(true);
    setSelectedView(null);
  }, [runId]);

  if (!runId) return null;
  const active = snapshot ? isVisualAnalysisRunActive(snapshot.run.status) : false;
  const problemItems = snapshot?.items.filter((item) => item.status === 'failed' || item.status === 'unavailable') ?? [];
  const viewsById = new Map(snapshot?.views.map((view) => [view.id, view]) ?? []);

  return (
    <section className="visual-analysis-panel" aria-label="AI 行情分析面板">
      <button
        type="button"
        className="visual-analysis-disclosure"
        aria-expanded={expanded}
        aria-controls="visual-analysis-current-run"
        onClick={() => setExpanded((current) => !current)}
      >
        <span>
          <strong>AI 行情分析</strong>
          <small>{snapshot ? `${RUN_STATUS_LABELS[snapshot.run.status]} · ${snapshot.run.source} · ${timeLabel(snapshot.run.anchor)}` : '正在读取当前任务…'}</small>
        </span>
        {expanded ? <ChevronUp size={17} aria-hidden="true" /> : <ChevronDown size={17} aria-hidden="true" />}
      </button>

      {expanded && (
        <div className="visual-analysis-body" id="visual-analysis-current-run">
          {pollError && <p className="visual-analysis-error" role="alert">轮询失败：{pollError}</p>}
          {cancelError && <p className="visual-analysis-error" role="alert">取消失败：{cancelError}</p>}
          {!snapshot ? (
            <p className="visual-analysis-muted" role="status">正在读取任务状态…</p>
          ) : (
            <>
              <div className="visual-analysis-overview">
                <div>
                  <span>总进度 {snapshot.progress.finished}/{snapshot.progress.total}</span>
                  <progress
                    aria-label="AI 行情分析总进度"
                    max={Math.max(snapshot.progress.total, 1)}
                    value={snapshot.progress.finished}
                  />
                </div>
                <span>完成 {snapshot.progress.completed} · 失败 {snapshot.progress.failed} · 不可用 {snapshot.progress.unavailable} · 取消 {snapshot.progress.cancelled}</span>
                <span>实看视图 {snapshot.progress.views}</span>
              </div>
              {active && (
                <div className="visual-analysis-run-row">
                  <div className="visual-analysis-active-summary">
                    <span>并行分析中 <strong>{snapshot.progress.activeItems.length} / 上限 {snapshot.progress.itemConcurrencyLimit}</strong></span>
                    {snapshot.progress.activeItems.length > 0 ? (
                      <ul className="visual-analysis-active-list" aria-label="正在分析的品种">
                        {snapshot.progress.activeItems.map((activeItem) => {
                          const item = snapshot.items.find((candidate) => candidate.id === activeItem.itemId);
                          return <li key={activeItem.itemId}>{activeItem.instrument ?? (item ? itemName(item) : activeItem.itemId)}</li>;
                        })}
                      </ul>
                    ) : <span className="visual-analysis-muted">暂无运行中的品种，等待调度…</span>}
                  </div>
                  <button type="button" className="visual-analysis-cancel" disabled={cancelling} onClick={() => void cancel()}>
                    {cancelling ? '取消中…' : '取消任务'}
                  </button>
                </div>
              )}
              {active && (
                <p className="visual-analysis-muted" role="status">
                  多视图分析可能需要数分钟；单个品种最长 5 分钟。“分析中”表示仍在运行，并非失败。
                </p>
              )}
              {snapshot.run.error && <p className="visual-analysis-error" role="alert">{snapshot.run.error}</p>}
              {problemItems.length > 0 && (
                <section className="visual-analysis-problems" aria-label="失败或不可用项">
                  <h3>失败 / 不可用项</h3>
                  <ul>
                    {problemItems.map((item) => (
                      <li key={item.id}>
                        <strong>{itemName(item)}</strong> · {ITEM_STATUS_LABELS[item.status]}：{item.error ?? item.unavailableReason ?? '服务端未提供原因'}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <div className="visual-analysis-items" aria-label="品种分析结果">
                {snapshot.items.map((item) => (
                  <VisualAnalysisItemCard
                    key={item.id}
                    item={item}
                    views={item.viewsUsed.flatMap((viewId) => {
                      const view = viewsById.get(viewId);
                      return view ? [view] : [];
                    })}
                    onOpenView={setSelectedView}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {selectedView && <VisualAnalysisImageDialog view={selectedView} onClose={closeSelectedView} />}
    </section>
  );
}

function VisualAnalysisItemCard({ item, views, onOpenView }: {
  item: VisualAnalysisItem;
  views: VisualAnalysisView[];
  onOpenView: (view: VisualAnalysisView) => void;
}) {
  return (
    <details className={`visual-analysis-item ${item.status}`}>
      <summary>
        <span className="visual-analysis-item-name">{itemName(item)}</span>
        <span className="visual-analysis-origins">{originLabel(item)}</span>
        <span className={`visual-analysis-status ${item.status}`}>{ITEM_STATUS_LABELS[item.status]}</span>
      </summary>
      <div className="visual-analysis-item-body">
        {(item.error || item.unavailableReason) && (
          <p className="visual-analysis-error">{item.error ?? item.unavailableReason}</p>
        )}
        {item.analysis ? (
          <>
            <section className="visual-analysis-summary">
              <h4>综合摘要</h4>
              <p>{item.analysis.summary}</p>
            </section>
            <div className="visual-analysis-timeframes">
              {VISUAL_ANALYSIS_TIMEFRAMES.map((timeframe) => {
                const result = item.analysis?.timeframeResults.find((entry) => entry.timeframe === timeframe);
                return (
                  <section key={timeframe} className="visual-analysis-timeframe">
                    <h4>{timeframe}<span className={`visual-analysis-regime ${result?.regime ?? 'missing'}`}>{result ? REGIME_LABELS[result.regime] : '未返回'}</span></h4>
                    <p>{result?.evidence ?? '服务端未提供该周期的结构化结果，不能据此判断方向。'}</p>
                  </section>
                );
              })}
            </div>
          </>
        ) : (
          <p className="visual-analysis-muted">尚无结构化结论；当前状态为{ITEM_STATUS_LABELS[item.status]}。</p>
        )}
        <section className="visual-analysis-views" aria-label={`${itemName(item)} 实看视图`}>
          <h4>实际查看过的视图（{views.length}）</h4>
          {views.length === 0 ? <p className="visual-analysis-muted">没有可复查的实看图片。</p> : (
            <div className="visual-analysis-view-buttons">
              {views.map((view) => (
                <button
                  key={view.id}
                  type="button"
                  aria-label={`查看 ${itemName(item)} ${view.timeframe} ${view.actualBars} 根视图`}
                  onClick={() => onOpenView(view)}
                >
                  视图 · {view.timeframe} · {view.actualBars}/{view.requestedBars} 根
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </details>
  );
}

function VisualAnalysisImageDialog({ view, onClose }: { view: VisualAnalysisView; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])');
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocus?.focus();
    };
  }, [onClose]);

  return (
    <div className="visual-analysis-image-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div
        ref={dialogRef}
        className="visual-analysis-image-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="visual-analysis-image-title"
      >
        <header>
          <div>
            <h3 id="visual-analysis-image-title">{view.instrument} · {view.timeframe} · 实看原图</h3>
            <p>{view.source} · 最后完整 K 线 {timeLabel(view.lastTimestamp)}</p>
          </div>
          <button ref={closeRef} type="button" className="visual-analysis-image-close" aria-label="关闭图片" onClick={onClose}>
            <X size={17} aria-hidden="true" />关闭
          </button>
        </header>
        <dl className="visual-analysis-image-metadata">
          <div><dt>窗口</dt><dd>{view.actualBars}/{view.requestedBars} 根</dd></div>
          <div><dt>分析锚点</dt><dd>{timeLabel(view.analysisAnchor)}</dd></div>
          <div><dt>首根时间</dt><dd>{timeLabel(view.firstTimestamp)}</dd></div>
          <div><dt>末根时间</dt><dd>{timeLabel(view.lastTimestamp)}</dd></div>
          <div><dt>图片尺寸</dt><dd>{view.width} × {view.height}</dd></div>
          <div><dt>历史提示</dt><dd>{view.warning === 'insufficient_history' ? '历史不足，按实际根数显示' : '—'}</dd></div>
        </dl>
        <div className="visual-analysis-image-canvas">
          {imageFailed ? <p className="visual-analysis-error" role="alert">原图加载失败，请关闭弹层后重试。</p> : (
            <img
              src={visualAnalysisImageUrl(view.id)}
              alt={`${view.source} ${view.instrument} ${view.timeframe} ${view.actualBars} 根裸 K 原图`}
              onError={() => setImageFailed(true)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
