// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapitalFlowResult } from '../src/domain/capital-flow';
import { CapitalFlowBadge } from '../src/ui/CapitalFlowBadge';

const ENTRY = '2024-06-12T21:38:00.000+08:00';

function sample(overrides: Partial<CapitalFlowResult> = {}): CapitalFlowResult {
  return {
    anchor: Date.parse(ENTRY),
    asOf: '2024-06-12',
    asOfMs: Date.parse('2024-06-12T00:00:00Z'),
    tier: 'cooling',
    stats: {
      usdtSupplyUsd: 144.34e9,
      usdcSupplyUsd: 31.75e9,
      totalSupplyUsd: 176.09e9,
      dayNetUsd: 0.026e9,
      weekNetUsd: -0.442e9,
      monthNetUsd: 0.814e9,
      dayNetPct: 0.02,
      weekNetPct: -0.31,
      monthNetPct: 0.57,
    },
    history: [],
    fearGreed: { date: '2024-06-12', value: 72, classification: 'Greed', extreme: false, extremeKind: null },
    warnings: [],
    ...overrides,
  };
}

function okResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('CapitalFlowBadge', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the capital-flow reading inline and fetches at the entry anchor', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => okResponse(sample()));
    vi.stubGlobal('fetch', fetchMock);

    render(<CapitalFlowBadge entryTime={ENTRY} />);

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/capital-flow?anchor=${Date.parse(ENTRY)}`,
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(screen.getByText(/资金面：读取中/)).toBeInTheDocument();
    expect(await screen.findByText('降温')).toBeInTheDocument();

    const badge = screen.getByTitle(/USDT\+USDC/);
    expect(badge).toHaveTextContent('资金面：降温');
    expect(badge.getAttribute('title')).toContain('7日 −$442M');
    expect(badge.getAttribute('title')).toContain('30日 +$814M');
    expect(badge.getAttribute('title')).toContain('F&G 72 · 贪婪');
  });

  it('shows a dash with the error title when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: '稳定币数据获取失败：offline' }), { status: 502 })));

    render(<CapitalFlowBadge entryTime={ENTRY} />);

    expect(await screen.findByText(/资金面：—/)).toBeInTheDocument();
    expect(screen.getByTitle('稳定币数据获取失败：offline')).toBeInTheDocument();
  });

  it('treats an unrelated 200 payload as unavailable instead of rendering undefined', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({})));

    render(<CapitalFlowBadge entryTime={ENTRY} />);

    expect(await screen.findByText(/资金面：—/)).toBeInTheDocument();
    expect(screen.getByTitle('资金面返回格式异常')).toBeInTheDocument();
  });

  it('refetches for a new trade and never keeps the previous trade reading', async () => {
    const nextEntry = '2024-06-13T10:07:00.000+08:00';
    let resolveSecond: ((value: Response) => void) | undefined;
    const fetchMock = vi.fn((url: string) => {
      if (url.includes(String(Date.parse(ENTRY)))) return Promise.resolve(okResponse(sample()));
      return new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<CapitalFlowBadge entryTime={ENTRY} />);
    expect(await screen.findByText('降温')).toBeInTheDocument();

    rerender(<CapitalFlowBadge entryTime={nextEntry} />);
    expect(screen.queryByText('降温')).toBeNull();
    expect(screen.getByText(/资金面：读取中/)).toBeInTheDocument();

    resolveSecond?.(okResponse(sample({ anchor: Date.parse(nextEntry), tier: 'hot' })));
    expect(await screen.findByText('偏热')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/capital-flow?anchor=${Date.parse(nextEntry)}`,
      expect.objectContaining({ signal: expect.anything() }),
    );
  });
});
