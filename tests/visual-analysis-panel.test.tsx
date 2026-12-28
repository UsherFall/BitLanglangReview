// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VisualAnalysisPanel } from '../src/ui/VisualAnalysisPanel';
import type { VisualAnalysisSnapshot } from '../src/domain/visual-analysis';
import { uiRunningSnapshot, uiVisualSnapshot } from './visual-analysis-ui-fixtures';

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('VisualAnalysisPanel', () => {
  it('polls active runs about every second and stops at a terminal snapshot', async () => {
    const running = uiRunningSnapshot();
    const terminal = uiVisualSnapshot('partial');
    const onActiveChange = vi.fn();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(running))
      .mockResolvedValueOnce(jsonResponse(terminal));
    vi.stubGlobal('fetch', fetchMock);

    render(<VisualAnalysisPanel runId="run-ui-1" onActiveChange={onActiveChange} />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('BTCUSDT', { selector: '.visual-analysis-active-list li' }).textContent).toBe('BTCUSDT');
    expect(screen.getByText('1 / 上限 5', { selector: '.visual-analysis-active-summary strong' })).toBeTruthy();
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(/单个品种最长 5 分钟/).textContent).toContain('“分析中”表示仍在运行，并非失败');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByText('总进度 3/3').textContent).toContain('3/3');
    expect(screen.queryByText(/单个品种最长 5 分钟/)).toBeNull();
    expect(screen.queryByLabelText('正在分析的品种')).toBeNull();
    expect(screen.queryByText(/并行分析中/)).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const disclosure = screen.getByRole('button', { name: /AI 行情分析/ });
    fireEvent.click(disclosure);
    expect(screen.queryByLabelText('AI 行情分析总进度')).toBeNull();
    fireEvent.click(disclosure);
    expect(screen.getByLabelText('AI 行情分析总进度')).toBeTruthy();
  });

  it('renders every simultaneously running instrument with its fixed worker limit', async () => {
    const running = uiRunningSnapshot();
    running.items = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT'].map((instrument, index) => ({
      id: `active-${index}`,
      runId: running.run.id,
      position: index,
      asset: null,
      source: 'binance',
      instrument,
      origins: ['heat'],
      status: index === 3 ? 'pending' : 'running',
      viewsUsed: [],
    }));
    running.progress = {
      ...running.progress,
      total: 4,
      running: 3,
      pending: 1,
      currentItemId: 'active-0',
      currentInstrument: 'AAAUSDT',
      activeItems: running.items.slice(0, 3).map((item) => ({ itemId: item.id, instrument: item.instrument })),
      itemConcurrencyLimit: 5,
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(running)));
    const { container } = render(<VisualAnalysisPanel runId="run-ui-1" />);
    await flush();

    expect(screen.getByText('3 / 上限 5', { selector: '.visual-analysis-active-summary strong' })).toBeTruthy();
    const activeList = screen.getByLabelText('正在分析的品种');
    expect(activeList.textContent).toBe('AAAUSDTBBBUSDTCCCUSDT');
    expect(activeList.textContent).not.toContain('DDDUSDT');
    expect(container.querySelector('.visual-analysis-active-list')?.children).toHaveLength(3);
  });

  it('surfaces polling failures and recovers on the next poll', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('网络暂时断开'))
      .mockResolvedValueOnce(jsonResponse(uiVisualSnapshot('partial')));
    vi.stubGlobal('fetch', fetchMock);

    render(<VisualAnalysisPanel runId="run-ui-1" />);
    await flush();
    expect(screen.getByRole('alert').textContent).toContain('轮询失败：网络暂时断开');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/轮询失败/)).toBeNull();
    expect(screen.getByText('总进度 3/3')).toBeTruthy();
  });

  it('treats a missing run (404) as terminal, unlocks the entry and stops polling', async () => {
    const onActiveChange = vi.fn();
    const onMissingRun = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: 'Visual-analysis run not found' }, false, 404));
    vi.stubGlobal('fetch', fetchMock);

    render(<VisualAnalysisPanel runId="run-missing" onActiveChange={onActiveChange} onMissingRun={onMissingRun} />);
    await flush();
    expect(onMissingRun).toHaveBeenCalledTimes(1);
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('alert').textContent).toContain('Visual-analysis run not found');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renders partial failures, unavailable baselines, four regimes, and accessible image close interactions', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(uiVisualSnapshot('partial'))));
    const { container } = render(<VisualAnalysisPanel runId="run-ui-1" />);
    await flush();

    expect(screen.getByLabelText('失败或不可用项').textContent).toContain('模型调用失败，未生成结论');
    expect(screen.getByLabelText('失败或不可用项').textContent).toContain('没有 nasdaq 的明确基础资产映射');
    const cardSummary = container.querySelector('.visual-analysis-item.completed > summary');
    expect(cardSummary).not.toBeNull();
    fireEvent.click(cardSummary!);
    expect(screen.getByText('综合摘要：不同周期存在冲突，不压缩为单一方向。')).toBeTruthy();
    expect(screen.getByText('上涨')).toBeTruthy();
    expect(screen.getByText('下跌')).toBeTruthy();
    expect(screen.getByText('震荡')).toBeTruthy();
    expect(screen.getByText('未知 / 信息不足')).toBeTruthy();
    expect(screen.getByText('未观察 15m，信息不足。')).toBeTruthy();
    expect(container.textContent).not.toMatch(/confidence|置信度/i);

    const viewButton = screen.getByRole('button', { name: '查看 BTCUSDT 1D 173 根视图' });
    viewButton.focus();
    fireEvent.click(viewButton);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('173/173 根');
    expect(dialog.textContent).toContain('2026-06-15');
    const image = screen.getByRole('img') as HTMLImageElement;
    expect(image.getAttribute('src')).toBe('/api/visual-analysis/image?id=view-1d');
    expect(dialog.textContent).not.toContain('imagePath');
    expect(dialog.textContent).not.toContain('E:\\');
    const closeButton = screen.getByRole('button', { name: '关闭图片' });
    expect(document.activeElement).toBe(closeButton);
    fireEvent.click(closeButton);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(viewButton);

    fireEvent.click(viewButton);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(viewButton);
    const backdrop = container.querySelector('.visual-analysis-image-backdrop');
    expect(backdrop).not.toBeNull();
    fireEvent.mouseDown(backdrop!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('cancels through the real API and does not resume polling after the terminal response', async () => {
    const running = uiRunningSnapshot();
    const cancelled = uiVisualSnapshot('cancelled');
    const onActiveChange = vi.fn();
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/visual-analysis/cancel') return Promise.resolve(jsonResponse({ ok: true, ...cancelled }));
      return Promise.resolve(jsonResponse(running));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<VisualAnalysisPanel runId="run-ui-1" onActiveChange={onActiveChange} />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: '取消任务' }));
    await flush();

    const cancelCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/visual-analysis/cancel');
    expect(cancelCall?.[1]?.method).toBe('POST');
    expect(cancelCall?.[1]?.body).toBe(JSON.stringify({ runId: 'run-ui-1' }));
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    const getCount = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/visual-analysis/run?')).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/visual-analysis/run?'))).toHaveLength(getCount);
  });

  it('shows cancellation failures and restarts polling', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/visual-analysis/cancel') {
        return Promise.resolve(jsonResponse({ error: '服务端拒绝取消' }, false, 500));
      }
      return Promise.resolve(jsonResponse(uiRunningSnapshot()));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<VisualAnalysisPanel runId="run-ui-1" />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: '取消任务' }));
    await flush();
    expect(screen.getByRole('alert').textContent).toContain('取消失败：服务端拒绝取消');
    expect(screen.getByRole('button', { name: '取消任务' })).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/visual-analysis/run?')).length).toBeGreaterThanOrEqual(2);
  });

  it('ignores a late response from an older run after runId changes', async () => {
    const oldResponse = deferred<Response>();
    const newResponse = deferred<Response>();
    const onActiveChange = vi.fn();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('id=run-old')) return oldResponse.promise;
      if (url.includes('id=run-new')) return newResponse.promise;
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<VisualAnalysisPanel runId="run-old" onActiveChange={onActiveChange} />);
    await flush();
    rerender(<VisualAnalysisPanel runId="run-new" onActiveChange={onActiveChange} />);
    await flush();
    const next = { ...uiVisualSnapshot('partial'), run: { ...uiVisualSnapshot('partial').run, id: 'run-new' } };
    await act(async () => {
      newResponse.resolve(jsonResponse(next));
      await newResponse.promise;
    });
    await flush();
    expect(screen.getByText('总进度 3/3')).toBeTruthy();

    await act(async () => {
      oldResponse.resolve(jsonResponse(uiRunningSnapshot('run-old')));
      await oldResponse.promise;
    });
    await flush();
    expect(screen.queryByText('OLDUSDT')).toBeNull();
    expect(screen.getByText('总进度 3/3')).toBeTruthy();
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    expect(onActiveChange).not.toHaveBeenCalledWith(true);
  });

  it('aborts in-flight polling and leaves no timer or late callback after unmount', async () => {
    const pending = deferred<Response>();
    const onActiveChange = vi.fn();
    const fetchMock = vi.fn((_input?: RequestInfo | URL, _init?: RequestInit) => pending.promise);
    vi.stubGlobal('fetch', fetchMock);

    const view = render(<VisualAnalysisPanel runId="run-ui-1" onActiveChange={onActiveChange} />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const signal = fetchMock.mock.calls[0][1]?.signal as AbortSignal | undefined;
    view.unmount();
    expect(signal?.aborted).toBe(true);

    await act(async () => {
      pending.resolve(jsonResponse(uiRunningSnapshot()));
      await pending.promise;
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onActiveChange).not.toHaveBeenCalled();
  });
});
