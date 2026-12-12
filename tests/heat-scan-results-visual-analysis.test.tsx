// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HeatScanResults } from '../src/ui/HeatScanResults';
import { UI_ANALYSIS_ANCHOR, uiHeatPayload, uiHeatRow } from './visual-analysis-ui-fixtures';

function startButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'AI 行情分析' }) as HTMLButtonElement;
}

describe('HeatScanResults visual-analysis entry', () => {
  it('defaults to the current activity-sorted first five and sends the server source and anchor', async () => {
    const onStart = vi.fn().mockResolvedValue(undefined);
    const rows = Array.from({ length: 8 }, (_, index) => uiHeatRow(index));
    render(<HeatScanResults result={uiHeatPayload(rows)} label="锚点" onStartVisualAnalysis={onStart} />);

    expect((screen.getByLabelText('AI 热度品种数') as HTMLSelectElement).value).toBe('5');
    fireEvent.click(startButton());

    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    const input = onStart.mock.calls[0][0];
    expect(input.source).toBe('binance');
    expect(input.anchor).toBe(UI_ANALYSIS_ANCHOR);
    expect(input.heatLimit).toBe(5);
    expect(input.heatRows.map((row: { instrument: string }) => row.instrument)).toEqual([
      'COIN7USDT', 'COIN6USDT', 'COIN5USDT', 'COIN4USDT', 'COIN3USDT',
    ]);
  });

  it('switches to 10/20 using current filter + sort, with showAllRows irrelevant to selection', async () => {
    const onStart = vi.fn().mockResolvedValue(undefined);
    const rows = Array.from({ length: 30 }, (_, index) => uiHeatRow(index));
    const { container } = render(<HeatScanResults result={uiHeatPayload(rows)} label="锚点" onStartVisualAnalysis={onStart} />);

    fireEvent.change(screen.getByLabelText('AI 热度品种数'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('活跃榜排序'), { target: { value: 'volume' } });
    fireEvent.click(screen.getByRole('button', { name: '近4h降温' }));
    fireEvent.click(startButton());
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    expect(onStart.mock.calls[0][0].heatRows.map((row: { instrument: string }) => row.instrument)).toEqual(
      Array.from({ length: 10 }, (_, index) => `COIN${index * 3}USDT`),
    );

    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    fireEvent.change(screen.getByLabelText('AI 热度品种数'), { target: { value: '20' } });
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: /显示更多/ }));
    expect(container.querySelectorAll('.heat-activity-table tbody tr')).toHaveLength(30);
    fireEvent.click(startButton());

    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
    expect(onStart.mock.calls[1][0].heatLimit).toBe(20);
    expect(onStart.mock.calls[1][0].heatRows.map((row: { instrument: string }) => row.instrument)).toEqual(
      Array.from({ length: 20 }, (_, index) => `COIN${index}USDT`),
    );
  });

  it('guards rapid duplicate clicks and disables entry while a run is active', async () => {
    let finish: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const onStart = vi.fn(() => pending);
    const { rerender } = render(
      <HeatScanResults result={uiHeatPayload([uiHeatRow(1)])} label="锚点" onStartVisualAnalysis={onStart} />,
    );

    fireEvent.click(startButton());
    fireEvent.click(startButton());
    expect(onStart).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish?.();
      await pending;
    });

    rerender(
      <HeatScanResults
        result={uiHeatPayload([uiHeatRow(1)])}
        label="锚点"
        onStartVisualAnalysis={onStart}
        visualAnalysisActive
      />,
    );
    expect(startButton().disabled).toBe(true);
    fireEvent.click(startButton());
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('shows creation failures without inventing a run', async () => {
    const onStart = vi.fn().mockRejectedValue(new Error('视觉模型不可用'));
    render(<HeatScanResults result={uiHeatPayload([uiHeatRow(1)])} label="锚点" onStartVisualAnalysis={onStart} />);

    fireEvent.click(startButton());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('视觉模型不可用'));
    expect(screen.queryByLabelText('AI 行情分析面板')).toBeNull();
  });
});
