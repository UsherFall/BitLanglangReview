// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeatScanSnapshot } from '../src/ui/heat-review';
import { HeatReviewDrawer } from '../src/ui/HeatReviewDrawer';
import { makeHeatSnapshot } from './scan-snapshot-fixtures';

const chartMock = vi.hoisted(() => ({
  renders: [] as Array<Record<string, unknown>>,
}));

// Replace the real range chart (and lightweight-charts) with a prop recorder.
vi.mock('../src/ui/OtherCoinChart', async () => {
  const React = await import('react');
  return {
    OtherCoinChart: (props: Record<string, unknown>) => {
      chartMock.renders.push(props);
      return React.createElement(
        'div',
        { 'data-testid': 'other-coin-chart' },
        String(props.initialInstrument),
      );
    },
  };
});

const QUEUE = ['BTC-USDT-SWAP', 'ETH-USDT-SWAP', 'SOL-USDT-SWAP'] as const;

let originalClipboardDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  chartMock.renders.length = 0;
  originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
});

afterEach(() => {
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

function latestChartProps(): Record<string, unknown> {
  const props = chartMock.renders.at(-1);
  if (!props) throw new Error('OtherCoinChart was not rendered');
  return props;
}

type DrawerOverrides = {
  snapshot?: HeatScanSnapshot;
  instrument?: string;
  queue?: readonly string[];
  onClose?: () => void;
  onNext?: () => void;
};

function renderDrawer(overrides: DrawerOverrides = {}) {
  const snapshot = overrides.snapshot ?? makeHeatSnapshot({ source: 'okx' });
  const instrument = overrides.instrument ?? 'ETH-USDT-SWAP';
  const queue = overrides.queue ?? QUEUE;
  const onClose = overrides.onClose ?? vi.fn();
  const onNext = overrides.onNext ?? vi.fn();
  const view = render(
    <HeatReviewDrawer
      snapshot={snapshot}
      instrument={instrument}
      queue={queue}
      onClose={onClose}
      onNext={onNext}
    />,
  );
  return { ...view, snapshot, instrument, queue, onClose, onNext };
}

describe('HeatReviewDrawer', () => {
  it('renders only queue position, coin/copy, timeframe, next and close controls', () => {
    renderDrawer({ snapshot: makeHeatSnapshot({ source: 'okx' }) });

    const drawer = screen.getByLabelText('热度筛图');
    expect(within(drawer).getByText('筛图 2/3')).toBeInTheDocument();
    expect(within(drawer).getByText('ETH')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: '复制 ETH 币种名' })).toBeInTheDocument();
    expect(within(drawer).queryByText('结论')).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: '认可' })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: '淘汰' })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: '待定' })).not.toBeInTheDocument();

    const props = latestChartProps();
    expect(props.initialInstrument).toBe('ETH-USDT-SWAP');
    expect(props.candleSource).toBe('okx');
    expect(props.timeframe).toBe('1D');
    expect(props.drawable).toBe(true);
    expect(props.board).toBe('scan');
    expect(typeof props.entryTime).toBe('string');
    expect(props.onClose).toBeTypeOf('function');
    expect(screen.getByTestId('other-coin-chart')).toHaveTextContent('ETH-USDT-SWAP');
  });

  it('passes an explicit non-default snapshot source through to the chart', () => {
    renderDrawer({ snapshot: makeHeatSnapshot({ source: 'binance' }) });
    expect(latestChartProps().candleSource).toBe('binance');
  });

  it('copies the short coin name and reports success', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    stubClipboard(writeText);
    renderDrawer();

    fireEvent.click(screen.getByRole('button', { name: '复制 ETH 币种名' }));

    expect(writeText).toHaveBeenCalledWith('eth');
    expect(await screen.findByText('已复制')).toBeInTheDocument();
  });

  it('resets the copy feedback when the drawer moves to another coin', async () => {
    stubClipboard(vi.fn(async (_text: string) => {}));
    const view = renderDrawer();

    fireEvent.click(screen.getByRole('button', { name: '复制 ETH 币种名' }));
    expect(await screen.findByText('已复制')).toBeInTheDocument();

    view.rerender(
      <HeatReviewDrawer
        snapshot={view.snapshot}
        instrument="BTC-USDT-SWAP"
        queue={QUEUE}
        onClose={view.onClose}
        onNext={view.onNext}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '复制 BTC 币种名' })).toHaveTextContent(/^复制$/);
    });
    expect(screen.queryByText('已复制')).not.toBeInTheDocument();
  });

  it('ignores an older overlapping copy failure after a newer copy succeeds', async () => {
    const pending: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
    stubClipboard(vi.fn(() => new Promise<void>((resolve, reject) => { pending.push({ resolve, reject }); })));
    renderDrawer();
    const button = screen.getByRole('button', { name: '复制 ETH 币种名' });

    fireEvent.click(button);
    fireEvent.click(button);
    expect(pending).toHaveLength(2);

    await act(async () => {
      pending[1]!.resolve();
    });
    expect(button).toHaveTextContent('已复制');

    await act(async () => {
      pending[0]!.reject(new Error('late clipboard failure'));
    });
    expect(button).toHaveTextContent('已复制');
    expect(screen.queryByText('复制失败')).not.toBeInTheDocument();
  });

  it('calls onNext while not last and disables 下一只 at the queue end', () => {
    const view = renderDrawer({ instrument: 'BTC-USDT-SWAP' });
    const next = screen.getByRole('button', { name: '下一只' });
    expect(next).toBeEnabled();

    fireEvent.click(next);
    expect(view.onNext).toHaveBeenCalledTimes(1);

    view.rerender(
      <HeatReviewDrawer
        snapshot={view.snapshot}
        instrument="SOL-USDT-SWAP"
        queue={QUEUE}
        onClose={view.onClose}
        onNext={view.onNext}
      />,
    );

    const end = screen.getByRole('button', { name: '已到末尾' });
    expect(end).toBeDisabled();
    expect(screen.queryByRole('button', { name: '下一只' })).not.toBeInTheDocument();

    fireEvent.click(end);
    expect(view.onNext).toHaveBeenCalledTimes(1);
  });

  it('switches the chart timeframe from the timeframe buttons', () => {
    renderDrawer();
    expect(latestChartProps().timeframe).toBe('1D');

    const timeframes = screen.getByLabelText('筛图周期');
    fireEvent.click(within(timeframes).getByRole('button', { name: '4H' }));
    expect(latestChartProps().timeframe).toBe('4H');

    fireEvent.click(within(timeframes).getByRole('button', { name: '1m' }));
    expect(latestChartProps().timeframe).toBe('1m');

    expect(latestChartProps().initialInstrument).toBe('ETH-USDT-SWAP');
    expect(latestChartProps().candleSource).toBe('okx');
  });

  it('closes through the drawer close button', () => {
    const view = renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(view.onClose).toHaveBeenCalledTimes(1);
  });
});
