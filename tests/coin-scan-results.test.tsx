// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { scanTimeframes, type LevelWatchResponse, type ScanResponse, type ScanRow } from '../src/domain/coin-scan';
import type { LevelAlert } from '../src/domain/level-alert';
import { CoinScanResults, type CoinScanResultsProps } from '../src/ui/CoinScanPanel';
import { makeShrinkSnapshot, makeWatchSnapshot } from './scan-snapshot-fixtures';

function alert(distancePct: number, state: LevelAlert['state'] = 'alert'): LevelAlert {
  return {
    distancePct,
    scalePct: 4,
    ratio: Math.abs(distancePct) / 4,
    state,
    line: { kind: 'horizontal', price: 100 },
  };
}

function scanRow(instrument = 'AAAUSDT'): ScanRow {
  const levelAlerts = {} as ScanRow['levelAlerts'];
  for (const [index, timeframe] of scanTimeframes.entries()) {
    // Only the first timeframe has a drawn line — the others read as "no line".
    levelAlerts[timeframe] = index === 0 ? alert(1.2) : null;
  }
  return {
    instrument,
    lastPrice: 12.5,
    change24h: 1.25,
    quoteVolume24h: 2e9,
    levelAlerts,
    alertTimeframes: [scanTimeframes[0]],
    drawnLineCount: 1,
    drawnTimeframes: [scanTimeframes[0]],
    // Row inclusion IS the 1D coarse screen, so every row carries its measures and
    // this scan's pool-relative cuts.
    coarse: { pass: true, rangePct: 0.459, netPct: 0.0948, posRange: 0.5, rangePctThreshold: 0.41, netPctThreshold: 0.06 },
  };
}

function scanResponse(instruments: string[] = ['AAAUSDT']): ScanResponse {
  const scanned = instruments.map((instrument) => scanRow(instrument));
  return {
    scanned,
    qualifiedCount: scanned.length,
    params: { method: 'shrink', minQuoteVolume24h: 10_000_000 },
    scannedAt: '2026-09-11T00:00:00.000Z',
    skippedInstruments: ['BBBUSDT', 'CCCUSDT'],
    coarse: {
      windowDays: 23,
      pctRange: 0.7371,
      pctNet: 0.4849,
      poolSize: 465,
      rangePctThreshold: 0.41,
      netPctThreshold: 0.06,
      candidates: 465,
    },
  };
}

function watchResponse(instruments: string[] = ['AAAUSDT']): LevelWatchResponse {
  // Watch rows carry NO coarse verdict — the row criterion is "the user drew a
  // line", not "the daily box passed".
  const scanned = instruments.map((instrument) => ({ ...scanRow(instrument), coarse: undefined }));
  return {
    scanned,
    params: { method: 'watch', anchor: 1_700_000_000_000 },
    scannedAt: '2026-10-21T00:00:00.000Z',
    missingInstruments: ['ZZZUSDT'],
  };
}

function renderResults(overrides: Partial<CoinScanResultsProps> = {}) {
  const props: CoinScanResultsProps = {
    result: scanResponse(),
    leaderCoins: [],
    onToggleLeaderCoin: vi.fn(),
    demotedCoins: [],
    onToggleDemotedCoin: vi.fn(),
    ...overrides,
  };
  return render(<CoinScanResults {...props} />);
}

/** Instrument cells of the top-level rows, in rendered order (detail rows excluded). */
function renderedInstruments(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll('.coin-scan-table tbody > tr:not(.coin-scan-detail-row) > td:first-child'),
    // The first text node is the symbol; the 「已画」 badge (10/26) is a sibling span.
  ).map((cell) => cell.childNodes[0]?.textContent ?? '');
}

describe('CoinScanResults', () => {
  it('keeps the skipped-instrument hint inside the detail header', () => {
    const { container } = renderResults();

    const hint = container.querySelector('.coin-scan-skip-hint');
    expect(hint).not.toBeNull();
    expect(hint?.closest('.detail-header')).not.toBeNull();
    // Structural/name assertions only: several Chinese literals in this checkout
    // are mojibake, so avoid coupling to the exact sentence (quality-guidelines).
    expect(hint?.textContent).toContain('BBBUSDT');
    expect(hint?.textContent).toContain('CCCUSDT');
    expect(hint?.textContent).toContain(`${scanResponse().skippedInstruments?.length}`);
  });

  it('reports fetch-failed instruments as their own hint, next to the closed-market one', () => {
    const { container } = renderResults({
      result: { ...scanResponse(), failedInstruments: ['DDDUSDT', 'EEEUSDT'] },
    });

    // Two hints, in render order: closed markets first, then fetch failures —
    // the two channels must not be folded into one line, because they ask for
    // different user reactions (re-scan later vs. look at the instrument).
    const hints = Array.from(container.querySelectorAll('.coin-scan-skip-hint'));
    expect(hints).toHaveLength(2);
    expect(hints[0]?.textContent).toContain('BBBUSDT');
    expect(hints[1]?.closest('.detail-header')).not.toBeNull();
    expect(hints[1]?.textContent).toContain('DDDUSDT');
    expect(hints[1]?.textContent).toContain('EEEUSDT');
    expect(hints[1]?.textContent).toContain('2');
    // Folding the hint into the header still leaves two results-grid children.
    expect(container.childElementCount).toBe(2);
  });

  it('renders no fetch-failure hint on a clean scan', () => {
    const { container } = renderResults();

    expect(container.querySelectorAll('.coin-scan-skip-hint')).toHaveLength(1);
  });

  it('leaves only the header and the table as results-grid children when instruments were skipped', () => {
    const { container } = renderResults();

    // The old standalone <p> was a third grid item and got stretched by the
    // `minmax(360px, 1fr)` row; folding it into the header leaves two items.
    expect(container.childElementCount).toBe(2);
    expect(container.querySelector('.coin-scan-table-wrap')?.closest('.detail-header')).toBeNull();
  });

  it('renders the server order as-is when nothing is demoted', () => {
    const { container } = renderResults({ result: scanResponse(['AAAUSDT', 'BBBUSDT', 'CCCUSDT']) });

    expect(renderedInstruments(container)).toEqual(['AAAUSDT', 'BBBUSDT', 'CCCUSDT']);
    expect(container.querySelectorAll('.coin-scan-table tbody tr.demoted')).toHaveLength(0);
  });

  it('shows the 1D measures with plain labels and preserves this scan\'s cuts', () => {
    const { container } = renderResults();

    const headers = [...container.querySelectorAll('.coin-scan-table > thead th')].map((th) => th.textContent);
    expect(headers).toEqual(['币', '最新价', '24h 涨跌', '成交额', '日线表现', '离我画的线', '操作']);

    const cell = container.querySelector('.coin-scan-coarse');
    expect(cell?.textContent).toContain('23 日振幅 45.9%');
    expect(cell?.textContent).toContain('23 日变动 9.5%');
    expect(cell?.textContent).toContain('历史价格位置 50.0%');
    expect(cell?.textContent).not.toContain('区间45.9%');
    expect(cell?.textContent).not.toContain('净9.5%');
    // The thresholds are pool-relative and recomputed per scan, so they remain
    // available even though the visible labels no longer use algorithm jargon.
    expect(cell?.getAttribute('title')).toContain('41.0%');
    expect(cell?.getAttribute('title')).toContain('6.0%');
    expect(cell?.getAttribute('title')).toContain('3.0%');
  });

  it('uses the response window in both daily labels', () => {
    const base = scanResponse();
    const { container } = renderResults({
      result: { ...base, coarse: { ...base.coarse!, windowDays: 30 } },
    });

    const cell = container.querySelector('.coin-scan-coarse');
    expect(cell?.textContent).toContain('30 日振幅 45.9%');
    expect(cell?.textContent).toContain('30 日变动 9.5%');
    expect(cell?.textContent).not.toContain('23 日振幅');
  });

  it('opens an on-demand explanation with accurate metric and distance definitions', () => {
    const { container } = renderResults();

    const summary = [...container.querySelectorAll('summary')].find((element) => element.textContent === '指标怎么算？');
    expect(summary).toBeDefined();
    const details = summary!.closest('details')!;
    expect(details.hasAttribute('open')).toBe(false);

    fireEvent.click(summary!);

    expect(details.hasAttribute('open')).toBe(true);
    expect(details.textContent).toContain('23 日振幅');
    expect(details.textContent).toContain('包含影线');
    expect(details.textContent).toContain('23 日变动');
    expect(details.textContent).toContain('不分涨跌方向');
    expect(details.textContent).toContain('本次读取的日线序列');
    expect(details.textContent).toContain('不是全部历史');
    expect(details.textContent).toContain('随当前候选池重新计算');
    expect(details.textContent).toContain('41.0%');
    expect(details.textContent).toContain('6.0%');
    expect(details.textContent).toContain('很近 = 不超过 0.5 倍典型波动');
    expect(details.textContent).toContain('较近 = 大于 0.5 且不超过 1 倍');
    expect(details.textContent).toContain('还远 = 大于 1 倍');
    expect(details.textContent).toContain('距离为正表示现价在线上方，为负表示在线下方');
  });

  it('shows the distance to the user\'s own line with all three plain state labels', () => {
    const row = scanRow();
    row.levelAlerts['15m'] = alert(3, 'watch');
    row.levelAlerts['1H'] = alert(9, 'far');
    const { container } = renderResults({ result: { ...scanResponse(), scanned: [row] } });

    const cells = [...container.querySelectorAll('.coin-scan-level')];
    expect(cells[0]?.textContent).toContain('5m');
    expect(cells[0]?.textContent).toContain('+1.20%');
    expect(cells.map((cell) => cell.querySelector('.coin-scan-level-state')?.textContent)).toEqual(['很近', '较近', '还远']);
  });

  it('画过线的行在币列带「已画」徽标，hover 报线数与周期（10/26）', () => {
    const { container } = renderResults();

    const badge = container.querySelector('.coin-scan-drawn');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe('已画');
    expect(badge?.getAttribute('title')).toBe('已手画 1 条线（5m）');
  });

  it('没画线的行不带徽标 —— 「—」就是「没画过」', () => {
    const row: ScanRow = { ...scanRow('BBBUSDT'), drawnLineCount: 0, drawnTimeframes: [] };
    const result = { ...scanResponse(), scanned: [row] };
    const { container } = renderResults({ result });

    expect(container.querySelector('.coin-scan-drawn')).toBeNull();
  });

  it('offers a 画线 button that asks for that instrument', () => {
    const onDrawLevel = vi.fn();
    const { container } = renderResults({ onDrawLevel });

    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === '画线');
    expect(button).toBeDefined();
    fireEvent.click(button!);
    expect(onDrawLevel).toHaveBeenCalledWith('AAAUSDT');
  });

  it('hides the 画线 button when no drawer is wired up', () => {
    const { container } = renderResults();
    const buttons = [...container.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).not.toContain('画线');
  });

  it('reports the scan flow from the candidate pool to qualified and nearby rows', () => {
    const { container } = renderResults({ result: scanResponse(['AAAUSDT', 'BBBUSDT']) });

    const summary = container.querySelector('.detail-header p')?.textContent ?? '';
    expect(summary).toContain('扫描 465 个 → 符合横盘条件 2 个');
    expect(summary).toContain('靠近画线 2 个');
    expect(summary).not.toContain('粗筛 2 个');
    expect(summary).not.toContain('候选 465 个');
  });

  it('uses explicit distance labels and explains direction in the expanded row', () => {
    const { container } = renderResults();

    const detailButton = [...container.querySelectorAll('button')].find((button) => button.textContent === '详情');
    fireEvent.click(detailButton!);

    const headers = [...container.querySelectorAll('.coin-scan-detail-table th')].map((th) => th.textContent);
    expect(headers).toEqual(['K 线周期', '现价距画线', '近期典型波动', '相当于几倍波动', '状态']);
    expect(container.querySelector('.coin-scan-detail-note')?.textContent).toContain('正数 = 现价在线上方，负数 = 在线下方');
    expect(container.querySelector('.coin-scan-detail-table')?.textContent).toContain('很近');
  });

  it('sinks demoted rows to the bottom while keeping the order inside each group', () => {
    const { container } = renderResults({
      result: scanResponse(['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT']),
      demotedCoins: ['BBBUSDT', 'DDDUSDT'],
    });

    expect(renderedInstruments(container)).toEqual(['AAAUSDT', 'CCCUSDT', 'BBBUSDT', 'DDDUSDT']);
  });

  it('drops the qualified styling on demoted rows and keeps it on the rest', () => {
    const { container } = renderResults({
      result: scanResponse(['AAAUSDT', 'BBBUSDT']),
      demotedCoins: ['AAAUSDT'],
    });

    const rows = Array.from(container.querySelectorAll('.coin-scan-table tbody > tr:not(.coin-scan-detail-row)'));
    const demoted = rows.find((row) => row.textContent?.includes('AAAUSDT'));
    const active = rows.find((row) => row.textContent?.includes('BBBUSDT'));

    expect(demoted?.classList.contains('demoted')).toBe(true);
    expect(demoted?.classList.contains('qualified')).toBe(false);
    expect(active?.classList.contains('qualified')).toBe(true);
    expect(active?.classList.contains('demoted')).toBe(false);
  });

  it('shows the demoted state on the toggle and reports clicks for that instrument', () => {
    const onToggleDemotedCoin = vi.fn();
    const { container } = renderResults({ demotedCoins: ['AAAUSDT'], onToggleDemotedCoin });

    const demoteButtons = Array.from(container.querySelectorAll('.coin-scan-table button[aria-pressed]'));
    expect(demoteButtons).toHaveLength(1);
    expect(demoteButtons[0].getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(demoteButtons[0]);
    expect(onToggleDemotedCoin).toHaveBeenCalledWith('AAAUSDT');
  });

  it('keeps the demote toggle independent from the leader-coin toggle', () => {
    const onToggleDemotedCoin = vi.fn();
    const onToggleLeaderCoin = vi.fn();
    const { container } = renderResults({
      leaderCoins: ['AAAUSDT'],
      onToggleLeaderCoin,
      onToggleDemotedCoin,
    });

    const demoteButton = container.querySelector('.coin-scan-table button[aria-pressed]');
    expect(demoteButton?.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(demoteButton as Element);
    expect(onToggleDemotedCoin).toHaveBeenCalledWith('AAAUSDT');
    expect(onToggleLeaderCoin).not.toHaveBeenCalled();
  });
});

describe('CoinScanResults · 展示层只出 20 个（10/21）', () => {
  const many = Array.from({ length: 30 }, (_, i) => `C${String(i).padStart(2, '0')}USDT`);

  it('默认只渲染前 20 行，并说明还有多少个', () => {
    const { container } = renderResults({ result: scanResponse(many) });

    expect(renderedInstruments(container)).toHaveLength(20);
    expect(renderedInstruments(container)[0]).toBe('C00USDT');
    expect(container.textContent).toContain('显示 20 个');
  });

  it('「显示更多」展开到全部行', () => {
    const { container } = renderResults({ result: scanResponse(many) });

    const more = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('显示更多'));
    expect(more).toBeDefined();
    fireEvent.click(more as Element);

    expect(renderedInstruments(container)).toHaveLength(30);
  });

  it('降权沉底在截断之前：被降权的币不占前 20 的位置', () => {
    // 服务端按「距线最近」排序；用户降权的币沉到最末。截断取前 20，
    // 所以被降权的那个必须出现在第 20 名之后（而不是被截掉前排的名额）。
    const { container } = renderResults({ result: scanResponse(many), demotedCoins: ['C00USDT'] });

    const rendered = renderedInstruments(container);
    expect(rendered).toHaveLength(20);
    expect(rendered).not.toContain('C00USDT');
    expect(rendered[0]).toBe('C01USDT');
  });

  it('行数不足 20 时不显示「显示更多」', () => {
    const { container } = renderResults({ result: scanResponse(['AAAUSDT', 'BBBUSDT']) });

    expect(renderedInstruments(container)).toHaveLength(2);
    const buttons = Array.from(container.querySelectorAll('button')).map((button) => button.textContent ?? '');
    expect(buttons.some((text) => text.includes('显示更多'))).toBe(false);
  });
});

describe('CoinScanResults · 标线监控视图（10/21）', () => {
  it('renders the watch payload with a watch header and no screen columns', () => {
    const { container } = renderResults({ result: watchResponse(['AAAUSDT', 'BBBUSDT']) });

    expect(container.querySelector('.detail-header h1')?.textContent).toBe('标线监控');
    // No coarse screen → no structure measures, no coarse note, no candidates.
    expect(container.querySelector('.coin-scan-coarse')).toBeNull();
    expect(container.querySelector('.coin-scan-note')).toBeNull();
    const summary = container.querySelector('.detail-header p')?.textContent ?? '';
    expect(summary).toContain('监控 2 个画线币');
    expect(summary).toContain('靠近画线 2 个');
    expect(summary).not.toContain('候选');
    expect(summary).not.toContain('符合横盘条件');
    expect(container.querySelector('.coin-scan-metric-help')).toBeNull();
    // The distance column still renders — the watch view shares the measurement path.
    expect(container.querySelector('.coin-scan-level')).not.toBeNull();
  });

  it('reports unresolvable marked instruments as their own hint (not a fetch failure)', () => {
    const { container } = renderResults({ result: watchResponse() });

    const hints = Array.from(container.querySelectorAll('.coin-scan-skip-hint'));
    expect(hints).toHaveLength(1);
    expect(hints[0]?.textContent).toContain('ZZZUSDT');
  });
});

describe('CoinScanResults snapshot context', () => {
  it('shows the saved context from the snapshot inside the existing header', () => {
    const saved = makeShrinkSnapshot({ source: 'okx', scope: 'equity', anchorExplicit: true });
    const { container } = renderResults({ result: saved.data, snapshot: saved });

    const context = container.querySelector('.detail-header .coin-scan-snapshot-context');
    expect(context).not.toBeNull();
    const text = context?.textContent ?? '';
    expect(text).toContain('股票');
    expect(text).toContain('扫描于');
    expect(text).toContain('OKX');
    expect(text).toContain('锚点');
    expect(text).not.toContain('当前');
    // The context line lives inside the existing header, not as a third grid row.
    expect(container.children).toHaveLength(2);
    expect(container.children[0]?.className).toContain('detail-header');
    expect(container.children[1]?.className).toContain('coin-scan-table-wrap');
  });

  it('does not show a scope label for the cross-scope watch result', () => {
    const saved = makeWatchSnapshot({ source: 'bitget', scope: 'equity', anchorExplicit: false });
    const { container } = renderResults({ result: saved.data, snapshot: saved });

    const text = container.querySelector('.coin-scan-snapshot-context')?.textContent ?? '';
    expect(text).toContain('扫描于');
    expect(text).toContain('Bitget');
    expect(text).toContain('扫描时点');
    expect(text).not.toContain('股票');
    expect(text).not.toContain('加密');
  });

  it('omits the context line for standalone callers without a snapshot', () => {
    const { container } = renderResults();
    expect(container.querySelector('.coin-scan-snapshot-context')).toBeNull();
  });
});
