import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  PriceScaleMode,
  createChart,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Candlestick } from '../domain/candlestick';
import {
  VISUAL_CHART_HEADER_HEIGHT,
  VISUAL_CHART_HEIGHT,
  VISUAL_CHART_OUTPUT_HEIGHT,
  VISUAL_CHART_WIDTH,
  visualChartMetadata,
  type VisualChartMetadata,
  type VisualChartRenderInput,
} from '../domain/visual-analysis';
import { formatChartPrice } from '../ui/chart-price';
import { formatChartTime } from '../ui/chart-time';

declare global {
  interface Window {
    __visualAnalysisChartPng?: string;
    __visualAnalysisChartMetadata?: VisualChartMetadata;
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function formatAxisTime(time: Time, timeframe: VisualChartRenderInput['timeframe']): string {
  const full = formatChartTime(time, timeframe);
  // Intraday ticks stay HH:mm except at a day boundary (MM-DD). The identity
  // bar carries full ISO first/last/anchor timestamps, so repeated dates on
  // every tick add no information and only make long windows unreadable.
  if (timeframe === '1D') return full;
  const separator = full.lastIndexOf(' ');
  return separator >= 0 ? full.slice(separator + 1) : full;
}

function toChartData(candles: readonly Candlestick[]) {
  return candles.map((candle) => ({
    // Domain timestamps are milliseconds; Lightweight Charts expects seconds.
    time: Math.floor(candle.timestamp / 1000) as UTCTimestamp,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }));
}

async function renderTicket(): Promise<void> {
  const ticket = new URLSearchParams(window.location.search).get('ticket');
  if (!ticket) throw new Error('A one-time render ticket is required');

  // This is the render page's ONLY network request. It receives an immutable,
  // already-filtered snapshot and cannot select a source or fetch more history.
  const response = await fetch(`/__visual-analysis/render-ticket?id=${encodeURIComponent(ticket)}`);
  const payload = await response.json() as VisualChartRenderInput & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? 'Render ticket was not available');
  const metadata = visualChartMetadata(payload);
  await document.fonts.ready;

  const host = document.getElementById('chart-host');
  if (!host) throw new Error('Chart host is missing');
  const chart = createChart(host, {
    width: VISUAL_CHART_WIDTH,
    height: VISUAL_CHART_HEIGHT,
    layout: {
      background: { type: ColorType.Solid, color: '#101318' },
      textColor: '#C9D1D9',
      fontFamily: 'Arial, sans-serif',
      fontSize: 12,
      attributionLogo: false,
    },
    grid: {
      vertLines: { color: '#222832' },
      horzLines: { color: '#222832' },
    },
    rightPriceScale: {
      mode: PriceScaleMode.Logarithmic,
      autoScale: true,
      borderVisible: true,
      borderColor: '#2D333B',
    },
    leftPriceScale: { visible: false },
    timeScale: {
      borderVisible: true,
      borderColor: '#2D333B',
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 0,
      // The export is non-interactive; allow the explicit one-bar blank
      // padding below instead of clamping the logical range to the data edges.
      fixLeftEdge: false,
      fixRightEdge: false,
      tickMarkFormatter: (time: Time) => {
        // A centre-aligned label on logical index 0 would be clipped at x=0.
        if (typeof time === 'number' && time * 1000 === payload.candles[0].timestamp) return '';
        return formatAxisTime(time, payload.timeframe);
      },
    },
    localization: {
      locale: 'en-US',
      priceFormatter: formatChartPrice,
      timeFormatter: (time: Time) => formatChartTime(time, payload.timeframe),
    },
    crosshair: { mode: CrosshairMode.Hidden },
    handleScroll: false,
    handleScale: false,
  });
  const series = chart.addSeries(CandlestickSeries, {
    upColor: '#16A34A',
    downColor: '#DC2626',
    borderVisible: false,
    wickUpColor: '#16A34A',
    wickDownColor: '#DC2626',
    priceLineVisible: false,
    lastValueVisible: false,
  });
  series.setData(toChartData(payload.candles));
  // One logical bar of blank padding keeps even dense fixtures' first/last
  // bodies fully inside the Canvas. These are empty logical positions, not
  // data points, and do not extend the actual Candlestick window.
  chart.timeScale().setVisibleLogicalRange({ from: -1, to: payload.candles.length });

  // Let series auto-scale, fonts and both Canvas layers settle before export.
  await nextFrame();
  await nextFrame();
  const chartCanvas = chart.takeScreenshot(false, false);
  if (chartCanvas.width !== VISUAL_CHART_WIDTH || chartCanvas.height !== VISUAL_CHART_HEIGHT) {
    throw new Error(`Unexpected chart Canvas size ${chartCanvas.width}x${chartCanvas.height}`);
  }

  const output = document.createElement('canvas');
  output.width = VISUAL_CHART_WIDTH;
  output.height = VISUAL_CHART_OUTPUT_HEIGHT;
  const context = output.getContext('2d');
  if (!context) throw new Error('Export Canvas is unavailable');
  context.fillStyle = '#101318';
  context.fillRect(0, 0, output.width, output.height);
  context.drawImage(chartCanvas, 0, VISUAL_CHART_HEADER_HEIGHT);

  context.fillStyle = '#F0F3F6';
  context.font = 'bold 16px Arial, sans-serif';
  context.fillText(
    `${payload.source.toUpperCase()}  |  ${payload.instrument}  |  ${payload.timeframe}  |  BARS ${metadata.requestedBars}/${metadata.actualBars}`,
    20,
    25,
    VISUAL_CHART_WIDTH - 40,
  );
  context.fillStyle = '#C9D1D9';
  context.font = '13px Consolas, monospace';
  context.fillText(
    `LAST CLOSED ${new Date(metadata.lastTimestamp).toISOString()}  |  ANALYSIS ANCHOR ${new Date(metadata.analysisAnchor).toISOString()}`,
    20,
    50,
    VISUAL_CHART_WIDTH - 40,
  );
  context.fillStyle = metadata.warning ? '#D29922' : '#8B949E';
  context.fillText(
    `${metadata.rendererVersion}  |  FIRST ${new Date(metadata.firstTimestamp).toISOString()}${metadata.warning ? `  |  ${metadata.warning}` : ''}`,
    20,
    73,
    VISUAL_CHART_WIDTH - 40,
  );

  window.__visualAnalysisChartMetadata = metadata;
  window.__visualAnalysisChartPng = output.toDataURL('image/png');
  document.body.dataset.renderStatus = 'ready';
}

void renderTicket().catch((error: unknown) => {
  document.body.dataset.renderStatus = 'error';
  document.body.dataset.renderError = error instanceof Error ? error.message : 'Visual chart rendering failed';
});
