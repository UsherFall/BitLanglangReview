import { createHash, randomUUID } from 'node:crypto';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import {
  VISUAL_CHART_OUTPUT_HEIGHT,
  VISUAL_CHART_WIDTH,
  visualChartMetadata,
  type VisualChartMetadata,
  type VisualChartRenderInput,
} from '../domain/visual-analysis';
import { send } from './route-support';

export type RenderedVisualChart = {
  png: Buffer;
  sha256: string;
  width: number;
  height: number;
  rendererVersion: string;
  metadata: VisualChartMetadata;
};

export type VisualChartRendererOptions = {
  projectRoot?: string;
  timeoutMs?: number;
  /** Test/probe seam; production uses the real headless Chromium launch. */
  launchBrowser?: () => Promise<Browser>;
};

/** Lazy, isolated Playwright + dedicated-Vite renderer for immutable tickets. */
export class VisualChartRenderer {
  private readonly projectRoot: string;
  private readonly timeoutMs: number;
  private readonly launchBrowser: () => Promise<Browser>;
  private readonly tickets = new Map<string, VisualChartRenderInput>();
  private browser: Browser | null = null;
  private viteServer: ViteDevServer | null = null;
  private baseUrl: string | null = null;
  private starting: Promise<{ browser: Browser; baseUrl: string }> | null = null;
  /** Invalidates an in-flight start when a run/server shuts down. Later runs may start afresh. */
  private generation = 0;

  constructor(options: VisualChartRendererOptions = {}) {
    this.projectRoot = options.projectRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.launchBrowser = options.launchBrowser ?? (() => chromium.launch({ headless: true }));
  }

  async render(input: VisualChartRenderInput): Promise<RenderedVisualChart> {
    // Validate before starting expensive resources. This also repeats the no-future
    // and positive-OHLC gates at the final boundary before a PNG can be emitted.
    const metadata = visualChartMetadata(input);
    const generation = this.generation;
    const { browser, baseUrl } = await this.ensureStarted(generation);
    if (generation !== this.generation) throw new Error('Visual chart renderer was disposed while starting');
    const ticket = randomUUID();
    this.tickets.set(ticket, {
      ...input,
      candles: input.candles.map((candle) => ({ ...candle })),
    });
    let page: Page | null = null;
    try {
      page = await browser.newPage({
        viewport: { width: VISUAL_CHART_WIDTH, height: VISUAL_CHART_OUTPUT_HEIGHT },
        deviceScaleFactor: 1,
      });
      await page.goto(`${baseUrl}/visual-analysis-chart.html?ticket=${encodeURIComponent(ticket)}`, {
        waitUntil: 'domcontentloaded',
        timeout: this.timeoutMs,
      });
      await page.waitForFunction(() => ['ready', 'error'].includes(document.body.dataset.renderStatus ?? ''), undefined, {
        timeout: this.timeoutMs,
      });
      const status = await page.evaluate(() => ({
        state: document.body.dataset.renderStatus,
        error: document.body.dataset.renderError,
        png: window.__visualAnalysisChartPng,
        metadata: window.__visualAnalysisChartMetadata,
      }));
      if (status.state !== 'ready') throw new Error(status.error || 'Dedicated chart page did not render');
      if (!status.png || !status.metadata) throw new Error('Dedicated chart page returned no PNG or metadata');
      if (JSON.stringify(status.metadata) !== JSON.stringify(metadata)) {
        throw new Error('Dedicated chart page metadata does not match its render ticket');
      }
      const prefix = 'data:image/png;base64,';
      if (!status.png.startsWith(prefix)) throw new Error('Dedicated chart page returned a non-PNG data URL');
      const png = Buffer.from(status.png.slice(prefix.length), 'base64');
      const dimensions = visualPngDimensions(png);
      if (dimensions.width !== VISUAL_CHART_WIDTH || dimensions.height !== VISUAL_CHART_OUTPUT_HEIGHT) {
        throw new Error(`Unexpected PNG dimensions ${dimensions.width}x${dimensions.height}`);
      }
      return {
        png,
        sha256: createHash('sha256').update(png).digest('hex'),
        width: dimensions.width,
        height: dimensions.height,
        rendererVersion: metadata.rendererVersion,
        metadata,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown rendering error';
      throw new Error(`Visual chart rendering failed: ${message}`, { cause: error });
    } finally {
      this.tickets.delete(ticket);
      if (page) await page.close().catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    this.generation += 1;
    const starting = this.starting;
    const browser = this.browser;
    const viteServer = this.viteServer;
    this.browser = null;
    this.viteServer = null;
    this.baseUrl = null;
    this.starting = null;
    this.tickets.clear();
    try {
      if (browser) await browser.close();
    } finally {
      try {
        if (viteServer) await viteServer.close();
      } finally {
        // A start that began before disposal owns its local resources until it
        // settles. Its generation check closes them instead of publishing a
        // late browser/server after this disposal has completed.
        if (starting) await starting.catch(() => undefined);
      }
    }
  }

  private async ensureStarted(generation: number): Promise<{ browser: Browser; baseUrl: string }> {
    if (this.browser && this.baseUrl) return { browser: this.browser, baseUrl: this.baseUrl };
    if (!this.starting) this.starting = this.start(generation);
    const starting = this.starting;
    try {
      const started = await starting;
      if (generation !== this.generation) throw new Error('Visual chart renderer was disposed while starting');
      return started;
    } catch (error) {
      if (this.starting === starting) this.starting = null;
      throw error;
    }
  }

  private async start(generation: number): Promise<{ browser: Browser; baseUrl: string }> {
    let server: ViteDevServer | null = null;
    let browser: Browser | null = null;
    try {
      // Vite treats port 0 as an absent option and falls back to 5173. Reserve an
      // OS-selected free port first, then let strictPort reject any race.
      const port = await availableVisualRendererPort();
      server = await createServer({
        configFile: false,
        root: this.projectRoot,
        logLevel: 'error',
        clearScreen: false,
        optimizeDeps: { include: ['lightweight-charts'] },
        plugins: [{
          name: 'visual-analysis-render-ticket',
          configureServer: (routeServer) => {
            // Register through Vite's configureServer hook so the ticket API runs
            // BEFORE its SPA HTML fallback, not after it.
            routeServer.middlewares.use('/__visual-analysis/render-ticket', (req, res) => {
              if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
              const url = new URL(req.url ?? '', 'http://local');
              const id = url.searchParams.get('id') ?? '';
              const renderTicket = this.tickets.get(id);
              if (!renderTicket) return send(res, 404, { error: 'Render ticket is missing or already consumed' });
              // Consume before answering: refreshes/replays cannot read the snapshot again.
              this.tickets.delete(id);
              send(res, 200, renderTicket);
            });
          },
        }],
        server: {
          host: '127.0.0.1',
          // Independent free port; never the user's review server or 5173.
          port,
          strictPort: true,
          watch: { ignored: ['**/data/**', '**/.trellis/**', '**/.scratch/**'] },
        },
      });
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === 'string') throw new Error('Dedicated Vite httpServer has no TCP address');
      const baseUrl = `http://127.0.0.1:${(address as AddressInfo).port}`;
      browser = await this.launchBrowser();
      // Do not publish partial resources. dispose() awaits this start, and a
      // stale generation takes the catch path below to close both resources.
      if (generation !== this.generation) throw new Error('Visual chart renderer was disposed while starting');
      this.viteServer = server;
      this.browser = browser;
      this.baseUrl = baseUrl;
      return { browser, baseUrl };
    } catch (error) {
      if (browser) await browser.close().catch(() => undefined);
      if (server) await server.close().catch(() => undefined);
      throw error;
    }
  }
}

async function availableVisualRendererPort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => resolve());
  });
  const address = probe.address();
  if (!address || typeof address === 'string') {
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    throw new Error('Could not allocate an isolated visual-renderer port');
  }
  const port = address.port;
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  if (port === 5173) throw new Error('Refusing to use the existing review Vite port');
  return port;
}

/** Verify the actual PNG signature and IHDR dimensions, not just a base64 string. */
export function visualPngDimensions(png: Buffer): { width: number; height: number } {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (png.length < 33 || !png.subarray(0, 8).equals(signature) || png.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('Invalid PNG payload');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width <= 0 || height <= 0) throw new Error('PNG has empty dimensions');
  return { width, height };
}
