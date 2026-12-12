import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import type { HeatScanPayload } from '../src/domain/market-heat';
import type { VisualAnalysisSnapshot } from '../src/domain/visual-analysis';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidenceRoot = path.join(
  projectRoot,
  '.trellis/tasks/12-12-selection-visual-market-analysis/research/out/stage-6',
);
const sourcePngPath = path.join(
  projectRoot,
  '.trellis/tasks/12-12-selection-visual-market-analysis/research/out/up.png',
);
const anchor = 1781525100000;

const heat: HeatScanPayload = {
  source: 'binance',
  anchor,
  tier: 'hot',
  stats: { poolSize: 6, coveredCount: 6, medianChangePct: 2, upCount: 5, downCount: 1, volatileCount: 1 },
  topGainers: [],
  topLosers: [],
  reviewCoin: null,
  skipped: { closedCount: 0, noDataCount: 0, unmappedReviewInstrument: false },
  warnings: [],
  activityPoolSize: 6,
  activityCandidates: [
    { instrument: 'BTCUSDT', changePct: 3, windowQuoteVolume: 1e9, isReviewCoin: false, activityScore: 100, quoteVolumeRatio20d: 4, rangeRatio20d: 3, recent4hVolumeIntensity: 2 },
    ...Array.from({ length: 5 }, (_, index) => ({
      instrument: `SMOKE${index}USDT`,
      changePct: index + 1,
      windowQuoteVolume: 1e8,
      isReviewCoin: false,
      activityScore: 50 - index,
      quoteVolumeRatio20d: 2,
      rangeRatio20d: 1,
      recent4hVolumeIntensity: 1,
    })),
  ],
};

const snapshot: VisualAnalysisSnapshot = {
  run: { id: 'ui-smoke-run', source: 'binance', anchor, heatLimit: 5, status: 'partial', error: '纳指基础资产不可用' },
  items: [
    {
      id: 'ui-smoke-btc',
      runId: 'ui-smoke-run',
      position: 0,
      asset: 'bitcoin',
      source: 'binance',
      instrument: 'BTCUSDT',
      origins: ['heat', 'baseline'],
      status: 'completed',
      viewsUsed: ['fixture-up'],
      analysis: {
        summary: 'UI smoke：只观察了 15m；其他周期保持 unknown，不代表真实市场结论。',
        timeframeResults: [
          { timeframe: '1D', regime: 'unknown', evidence: '未观察 1D，信息不足。', viewIds: [] },
          { timeframe: '4H', regime: 'unknown', evidence: '未观察 4H，信息不足。', viewIds: [] },
          { timeframe: '1H', regime: 'unknown', evidence: '未观察 1H，信息不足。', viewIds: [] },
          { timeframe: '15m', regime: 'up', evidence: 'fixture-up 原图呈上升结构；此结论仅用于 UI 链路验证。', viewIds: ['fixture-up'] },
        ],
      },
    },
    {
      id: 'ui-smoke-nasdaq',
      runId: 'ui-smoke-run',
      position: 1,
      asset: 'nasdaq',
      source: 'binance',
      instrument: null,
      origins: ['baseline'],
      status: 'unavailable',
      viewsUsed: [],
      unavailableReason: 'binance 没有 nasdaq 的明确基础资产映射',
    },
  ],
  views: [{
    id: 'fixture-up',
    runId: 'ui-smoke-run',
    itemId: 'ui-smoke-btc',
    source: 'binance',
    instrument: 'BTCUSDT',
    timeframe: '15m',
    requestedBars: 77,
    actualBars: 77,
    analysisAnchor: anchor,
    firstTimestamp: 1781455500000,
    lastTimestamp: 1781523900000,
    sha256: 'cfc204c7b7401231f3c0789fea977592cd58fb773470a89953ea26e169ff5cff',
    bytes: 58650,
    width: 1200,
    height: 768,
    rendererVersion: 'bare-candles-v1',
    imageUrl: '/api/visual-analysis/image?id=fixture-up',
  }],
  progress: { total: 2, completed: 1, failed: 0, unavailable: 1, cancelled: 0, pending: 0, running: 0, finished: 2, views: 1 },
};

async function availablePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve);
  });
  const address = probe.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  assert.notEqual(port, 5173);
  return port;
}

async function main() {
  await fs.mkdir(evidenceRoot, { recursive: true });
  const png = await fs.readFile(sourcePngPath);
  const port = await availablePort();
  const server = await createServer({
    configFile: false,
    root: projectRoot,
    plugins: [react()],
    logLevel: 'error',
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      watch: { ignored: ['**/data/**', '**/.trellis/**', '**/.scratch/**'] },
    },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const pageErrors: string[] = [];
  const requests: string[] = [];
  let createRequest: Record<string, unknown> | undefined;

  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert(address && typeof address !== 'string');
    assert.equal(address.port, port);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      requests.push(`${request.method()} ${url.pathname}${url.search}`);
      if (url.pathname === '/api/trades') {
        return route.fulfill({ json: { trades: [], instruments: [], tags: [], tagCounts: {} } });
      }
      if (url.pathname === '/api/free-replay/sessions') return route.fulfill({ json: [] });
      if (url.pathname === '/api/scan/config') return route.fulfill({ json: { source: 'binance' } });
      if (url.pathname === '/api/scan') return route.fulfill({ json: heat });
      if (url.pathname === '/api/visual-analysis/runs' && request.method() === 'POST') {
        createRequest = request.postDataJSON() as Record<string, unknown>;
        return route.fulfill({ status: 202, json: { runId: snapshot.run.id, ...snapshot } });
      }
      if (url.pathname === '/api/visual-analysis/run') return route.fulfill({ json: snapshot });
      if (url.pathname === '/api/visual-analysis/image' && url.searchParams.get('id') === 'fixture-up') {
        return route.fulfill({ status: 200, contentType: 'image/png', body: png });
      }
      return route.fulfill({ status: 404, json: { error: `No UI smoke route for ${request.method()} ${url.pathname}` } });
    });

    await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '选品', exact: true }).click();
    await page.getByLabel('方法').selectOption('heat');
    await page.getByRole('button', { name: '扫描', exact: true }).click();
    await page.getByText('选品结果 · 活跃度').waitFor();
    assert.equal(await page.getByLabel('AI 热度品种数').inputValue(), '5');
    await page.getByRole('button', { name: 'AI 行情分析', exact: true }).click();
    await page.getByLabel('AI 行情分析面板').waitFor();
    await page.getByText('总进度 2/2').waitFor();
    assert(createRequest);
    assert.equal(createRequest.source, 'binance');
    assert.equal(createRequest.anchor, anchor);
    assert.equal(createRequest.heatLimit, 5);
    assert.deepEqual(
      (createRequest.heatRows as Array<{ instrument: string }>).map((row) => row.instrument),
      ['BTCUSDT', 'SMOKE0USDT', 'SMOKE1USDT', 'SMOKE2USDT', 'SMOKE3USDT'],
    );
    await page.locator('.visual-analysis-item.completed > summary').click();
    await page.getByText('UI smoke：只观察了 15m；其他周期保持 unknown，不代表真实市场结论。').waitFor();
    assert.equal(await page.locator('.visual-analysis-regime.unknown').count(), 3);
    assert.equal(await page.locator('.visual-analysis-regime.up').count(), 1);
    assert.equal(await page.getByLabel('失败或不可用项').count(), 1);
    assert.equal(await page.locator('.heat-activity-table tbody tr').count(), 6);
    assert.equal(await page.locator('.visual-analysis-panel').evaluate((element) => getComputedStyle(element).position), 'static');
    assert.equal(await page.locator('.heat-scan-results .visual-analysis-panel').count(), 1);
    await page.screenshot({ path: path.join(evidenceRoot, 'ui-results.png'), fullPage: true });

    await page.getByRole('button', { name: '查看 BTCUSDT 15m 77 根视图' }).click();
    await page.getByRole('dialog').waitFor();
    const image = page.getByRole('img');
    await page.waitForFunction(() => {
      const element = document.querySelector('.visual-analysis-image-canvas img');
      return element instanceof HTMLImageElement && element.complete && element.naturalWidth === 1200 && element.naturalHeight === 768;
    });
    assert.equal(await image.getAttribute('src'), '/api/visual-analysis/image?id=fixture-up');
    const dialogText = await page.getByRole('dialog').textContent();
    assert(dialogText?.includes('77/77 根'));
    assert(dialogText?.includes('2026-06-15'));
    assert(!dialogText?.includes(sourcePngPath));
    assert(!dialogText?.includes('imagePath'));
    await page.screenshot({ path: path.join(evidenceRoot, 'ui-image.png'), fullPage: true });
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 0);

    await page.getByRole('button', { name: '查看 BTCUSDT 15m 77 根视图' }).click();
    await page.getByRole('button', { name: '关闭图片' }).click();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.setViewportSize({ width: 700, height: 900 });
    assert.equal(await page.locator('.heat-scan-results .visual-analysis-panel').count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.locator('.visual-analysis-disclosure').evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(100);
    const responsiveLayout = await page.evaluate(() => {
      const panel = document.querySelector('.visual-analysis-panel');
      const disclosure = document.querySelector('.visual-analysis-disclosure');
      const scroll = document.querySelector('.heat-scan-results .market-heat-body');
      if (!panel || !disclosure || !scroll) throw new Error('Responsive visual-analysis layout is missing');
      const panelRect = panel.getBoundingClientRect();
      const disclosureRect = disclosure.getBoundingClientRect();
      const scrollRect = scroll.getBoundingClientRect();
      return {
        panelHeight: panelRect.height,
        disclosureHeight: disclosureRect.height,
        disclosureVisible: disclosureRect.top >= scrollRect.top && disclosureRect.bottom <= scrollRect.bottom,
        scrollTop: scroll.scrollTop,
        scrollHeight: scroll.scrollHeight,
        clientHeight: scroll.clientHeight,
      };
    });
    assert.equal(responsiveLayout.disclosureVisible, true);
    assert((responsiveLayout.panelHeight as number) >= (responsiveLayout.disclosureHeight as number));
    await page.screenshot({ path: path.join(evidenceRoot, 'ui-responsive.png'), fullPage: true });
    assert.deepEqual(pageErrors, []);

    const manifest = {
      schemaVersion: 1,
      status: 'completed',
      runtime: 'real Playwright Chromium + actual App DOM + Vite; API and PNG served by Playwright network routes',
      paidModelCalled: false,
      exchangeCalled: false,
      backendCompositionRootLoaded: false,
      server: { host: '127.0.0.1', port, strictPort: true, closedAfterRun: true },
      defaultHeatLimit: 5,
      createRequest,
      result: {
        summaryVisible: true,
        timeframeRegimes: ['unknown', 'unknown', 'unknown', 'up'],
        unavailableBaselineVisible: true,
        heatRowsRemainVisible: 6,
        panelEmbeddedInsideHeatResults: true,
      },
      image: {
        id: 'fixture-up',
        src: '/api/visual-analysis/image?id=fixture-up',
        naturalWidth: 1200,
        naturalHeight: 768,
        sourceEvidence: 'research/out/up.png',
        escapeClose: true,
        explicitClose: true,
        absolutePathExposed: false,
      },
      responsive: { viewport: '700x900', documentHorizontalOverflow: false, ...responsiveLayout },
      screenshots: ['ui-results.png', 'ui-image.png', 'ui-responsive.png'],
      requests,
      pageErrors,
    };
    await fs.writeFile(path.join(evidenceRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ status: 'completed', port, evidence: 'research/out/stage-6/', screenshots: 3, paidModelCalled: false }));
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

await main();
