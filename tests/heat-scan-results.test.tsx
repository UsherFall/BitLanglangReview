// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeatRow, MarketHeatResult } from '../src/domain/market-heat';
import { HeatScanResults } from '../src/ui/HeatScanResults';

let originalClipboardDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

function heatResult(): MarketHeatResult {
  return {
    tier: 'hot',
    stats: {
      poolSize: 80,
      coveredCount: 70,
      medianChangePct: 2.1,
      upCount: 60,
      downCount: 10,
      volatileCount: 25,
    },
    topGainers: [{ instrument: 'BTCUSDT', changePct: 3.2, windowQuoteVolume: 1e9, isReviewCoin: false }],
    topLosers: [],
    reviewCoin: null,
    skipped: { closedCount: 2, noDataCount: 3, unmappedReviewInstrument: false },
    warnings: [],
  };
}

function activityRow(index: number, overrides: Partial<HeatRow> = {}): HeatRow {
  return {
    instrument: `COIN${index}USDT`,
    changePct: index % 2 === 0 ? index : -index,
    windowQuoteVolume: index * 1e8,
    isReviewCoin: false,
    quoteVolumeRatio20d: index / 10,
    rangeRatio20d: index / 5,
    activityScore: index,
    recent4hVolumeIntensity: 2,
    ...overrides,
  };
}

function activityResult(rows: HeatRow[]): MarketHeatResult {
  return {
    ...heatResult(),
    activityPoolSize: 120,
    activityCandidates: rows,
  };
}

function defaultQueue(count: number): string[] {
  return Array.from({ length: count }, (_, position) => `COIN${count - 1 - position}USDT`);
}

describe('HeatScanResults', () => {
  it('renders the tier, stats, boards, and skip hints for the coin-scan heat method', () => {
    render(<HeatScanResults result={heatResult()} label="当前 2026-09-08 10:00" />);
    expect(screen.getByText('选品结果 · 活跃度')).toBeInTheDocument();
    expect(screen.getByText('热市')).toBeInTheDocument();
    expect(screen.getByText('+2.10%')).toBeInTheDocument();
    expect(screen.getByText('BTCUSDT')).toBeInTheDocument();
    expect(screen.getByText('涨幅榜')).toBeInTheDocument();
    expect(screen.getByText(/已跳过 2 个休市标的/)).toBeInTheDocument();
    expect(screen.queryByText(/复盘币/)).not.toBeInTheDocument();
  });

  it('shows 资金面 and 市场温度 as independent readings at the displayed snapshot anchor', async () => {
    const anchor = '2026-12-28T04:00:00.000Z';
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      anchor: Date.parse(anchor),
      asOf: '2026-12-28',
      asOfMs: Date.parse('2026-12-28T00:00:00Z'),
      tier: 'hot',
      stats: {
        usdtSupplyUsd: 150e9,
        usdcSupplyUsd: 40e9,
        totalSupplyUsd: 190e9,
        dayNetUsd: 100e6,
        weekNetUsd: 500e6,
        monthNetUsd: 2e9,
        dayNetPct: 0.05,
        weekNetPct: 0.26,
        monthNetPct: 1.06,
      },
      history: [],
      fearGreed: null,
      warnings: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    render(<HeatScanResults result={activityResult([])} label="快照" capitalFlowAnchor={anchor} />);

    expect(screen.getByLabelText('市场温度')).toHaveTextContent('热市');
    expect(await screen.findByTitle(/USDT\+USDC/)).toHaveTextContent('资金面：偏热');
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/capital-flow?anchor=${Date.parse(anchor)}`,
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('lays the two boards out as a side-by-side column grid for the embedded coin-scan card', () => {
    const { container } = render(<HeatScanResults result={heatResult()} label="当前 2026-09-08 10:00" />);

    const boards = container.querySelector('.market-heat-boards');
    expect(boards).not.toBeNull();
    expect(boards?.classList.contains('columns')).toBe(true);
    expect(boards?.querySelectorAll('.market-heat-board')).toHaveLength(2);
  });

  it('shows the first 20 activity candidates without legacy boards and expands to all', () => {
    const rows = Array.from({ length: 25 }, (_, index) => activityRow(index));
    const { container } = render(<HeatScanResults result={activityResult(rows)} label="当前" />);

    expect(screen.getByText('活跃度候选')).toBeInTheDocument();
    expect(screen.getByText('COIN24USDT')).toBeInTheDocument();
    expect(screen.queryByText('COIN0USDT')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.market-heat-board')).toHaveLength(0);
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(20);

    fireEvent.click(screen.getByRole('button', { name: /显示更多/ }));
    expect(screen.getByText('COIN0USDT')).toBeInTheDocument();
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(25);
  });

  it('sorts by volume, keeps null activity last, and filters recency or insufficient history', () => {
    const rows = [
      activityRow(1, { instrument: 'AAUSDT', activityScore: 0.5, quoteVolumeRatio20d: 3, recent4hVolumeIntensity: 2 }),
      activityRow(2, { instrument: 'BBUSDT', activityScore: 2, quoteVolumeRatio20d: 1, recent4hVolumeIntensity: 0.5 }),
      activityRow(3, { instrument: 'CCUSDT', activityScore: null, quoteVolumeRatio20d: null, rangeRatio20d: null, recent4hVolumeIntensity: null }),
    ];
    const { container } = render(<HeatScanResults result={activityResult(rows)} label="当前" />);
    const firstRow = () => container.querySelector('.heat-activity-table tbody tr')?.textContent;

    expect(firstRow()).toContain('BBUSDT');
    fireEvent.change(screen.getByLabelText('活跃榜排序'), { target: { value: 'volume' } });
    expect(firstRow()).toContain('AAUSDT');

    fireEvent.click(screen.getByRole('button', { name: '近4h加速' }));
    expect(firstRow()).toContain('AAUSDT');
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '近4h降温' }));
    expect(firstRow()).toContain('BBUSDT');
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '历史不足' }));
    expect(firstRow()).toContain('CCUSDT');
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(1);
  });

  it('keeps the legacy onOpenChart callback for standalone callers', () => {
    const onOpenChart = vi.fn();
    render(<HeatScanResults result={activityResult([activityRow(7)])} label="当前" onOpenChart={onOpenChart} />);

    fireEvent.click(screen.getByRole('button', { name: '看图' }));
    expect(onOpenChart).toHaveBeenCalledWith('COIN7USDT');
    expect(onOpenChart.mock.calls[0]).toHaveLength(1);
  });

  it('copies the lower-case short coin name and reports success', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    stubClipboard(writeText);
    render(<HeatScanResults result={activityResult([activityRow(7)])} label="当前" onOpenChart={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '复制 COIN7USDT 币种名' }));

    expect(writeText).toHaveBeenCalledWith('coin7usdt');
    expect(await screen.findByText('已复制')).toBeInTheDocument();
  });

  it('reports a copy failure without throwing', async () => {
    const writeText = vi.fn(async (_text: string) => {
      throw new Error('clipboard denied');
    });
    stubClipboard(writeText);
    render(<HeatScanResults result={activityResult([activityRow(7)])} label="当前" onOpenChart={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '复制 COIN7USDT 币种名' }));

    expect(writeText).toHaveBeenCalledWith('coin7usdt');
    expect(await screen.findByText('复制失败')).toBeInTheDocument();
  });

  it('has no verdict column or controls and starts the chart queue including hidden rows', () => {
    const rows = Array.from({ length: 25 }, (_, index) => activityRow(index));
    const onStartReview = vi.fn();
    const { container } = render(
      <HeatScanResults
        result={activityResult(rows)}
        label="当前"
        onOpenReview={vi.fn()}
        onStartReview={onStartReview}
      />,
    );

    const headers = Array.from(container.querySelectorAll('.heat-activity-table thead th'), (th) => th.textContent);
    expect(headers).toEqual(['币', '活跃度', '成交额倍数', '波幅倍数', '近4h强度', '24h涨跌', '24h成交额', '操作']);
    expect(screen.queryByText('结论')).not.toBeInTheDocument();
    expect(screen.queryByText('认可')).not.toBeInTheDocument();
    expect(screen.queryByText('淘汰')).not.toBeInTheDocument();
    expect(screen.queryByText('待定')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '继续筛图' })).not.toBeInTheDocument();
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(20);

    fireEvent.click(screen.getByRole('button', { name: '开始筛图' }));
    expect(onStartReview).toHaveBeenCalledWith(defaultQueue(25));
    expect(onStartReview.mock.calls[0]?.[0]).toHaveLength(25);
  });

  it('starts from the current sort even when the differing row is hidden by the 20-row limit', () => {
    const rows = Array.from({ length: 25 }, (_, index) => activityRow(index, {
      quoteVolumeRatio20d: index % 2 === 0 ? index / 10 : 100 + index / 10,
    }));
    const onStartReview = vi.fn();
    render(
      <HeatScanResults result={activityResult(rows)} label="当前" onStartReview={onStartReview} />,
    );

    fireEvent.change(screen.getByLabelText('活跃榜排序'), { target: { value: 'volume' } });

    expect(screen.getByText('COIN23USDT')).toBeInTheDocument();
    expect(screen.queryByText('COIN8USDT')).not.toBeInTheDocument();
    const expectedQueue = [
      ...Array.from({ length: 12 }, (_, offset) => `COIN${23 - offset * 2}USDT`),
      ...Array.from({ length: 13 }, (_, offset) => `COIN${24 - offset * 2}USDT`),
    ];
    expect(expectedQueue[20]).toBe('COIN8USDT');

    fireEvent.click(screen.getByRole('button', { name: '开始筛图' }));
    expect(onStartReview).toHaveBeenCalledWith(expectedQueue);
  });

  it('opens the review with the full hidden-inclusive queue for the clicked row', () => {
    const onOpenReview = vi.fn();
    const rows = Array.from({ length: 25 }, (_, index) => activityRow(index));
    render(
      <HeatScanResults
        result={activityResult(rows)}
        label="当前"
        onOpenReview={onOpenReview}
        onStartReview={vi.fn()}
      />,
    );

    const viewButtons = screen.getAllByRole('button', { name: '看图' });
    expect(viewButtons).toHaveLength(20);
    fireEvent.click(viewButtons[0]!);

    expect(onOpenReview).toHaveBeenCalledTimes(1);
    expect(onOpenReview).toHaveBeenCalledWith('COIN24USDT', defaultQueue(25));
    expect(onOpenReview.mock.calls[0]?.[1]).toHaveLength(25);
  });

  it('passes only the rows matching the current filter to the start callback', () => {
    const rows = Array.from({ length: 25 }, (_, index) => activityRow(index, {
      recent4hVolumeIntensity: index === 0 ? 0.5 : 2,
    }));
    const onStartReview = vi.fn();
    render(
      <HeatScanResults result={activityResult(rows)} label="当前" onStartReview={onStartReview} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '近4h加速' }));
    fireEvent.click(screen.getByRole('button', { name: '开始筛图' }));
    expect(onStartReview).toHaveBeenCalledWith(
      Array.from({ length: 24 }, (_, offset) => `COIN${24 - offset}USDT`),
    );
  });
});
