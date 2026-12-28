import {
  buildCapitalFlow,
  type CapitalFlowResult,
  type FearGreedEntry,
  type StablecoinSupplyRow,
} from '../domain/capital-flow';

/** Free, keyless sources used by the trade-review 资金面 panel. */
export const CAPITAL_FLOW_URLS = {
  usdt: 'https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=1',
  usdc: 'https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=2',
  fearGreed: 'https://api.alternative.me/fng/?limit=0&format=json',
} as const;

export type CapitalFlowFetchJson = (url: string) => Promise<unknown>;

const CACHE_TTL_MS = 30 * 60 * 1000;
const STABLECOIN_TIMEOUT_MS = 15_000;
/** F&G is a secondary reading; never let it hold the stablecoin result for long. */
const FEAR_GREED_TIMEOUT_MS = 6_000;
const FEAR_GREED_RETRY_MS = 5 * 60 * 1000;
const FEAR_GREED_WARNING = 'F&G 暂时取不到，不影响资金面主指标';

type StablecoinCache = {
  expiresAt: number;
  usdt: StablecoinSupplyRow[];
  usdc: StablecoinSupplyRow[];
};

type FearGreedCache = {
  expiresAt: number;
  entries: FearGreedEntry[];
};

async function defaultFetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('请求超时');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The service owns the two keyless HTTP feeds and their in-memory cache. The
 * stablecoin history is global while F&G is daily; a 30-minute cache keeps a
 * trade-by-trade review session from refetching on every selection. No user
 * data and no SQLite persistence are involved: the reading is always derived
 * from the provider series at the trade's entry anchor.
 */
export class CapitalFlowService {
  private stablecoinCache: StablecoinCache | null = null;
  private fearGreedCache: FearGreedCache | null = null;
  private stablecoinInFlight: Promise<StablecoinCache> | null = null;
  private fearGreedInFlight: Promise<FearGreedEntry[]> | null = null;
  private fearGreedRetryAfter = 0;

  constructor(
    private readonly fetchJson: CapitalFlowFetchJson = (url) =>
      defaultFetchJson(url, url === CAPITAL_FLOW_URLS.fearGreed ? FEAR_GREED_TIMEOUT_MS : STABLECOIN_TIMEOUT_MS),
    private readonly now: () => number = () => Date.now(),
  ) {}

  async getFlow(anchor: number): Promise<CapitalFlowResult> {
    const stablecoins = await this.loadStablecoins();
    let fearGreed: FearGreedEntry[] = [];
    const warnings: string[] = [];

    if (this.now() < this.fearGreedRetryAfter) {
      warnings.push(FEAR_GREED_WARNING);
    } else {
      try {
        fearGreed = await this.loadFearGreed();
      } catch {
        this.fearGreedRetryAfter = this.now() + FEAR_GREED_RETRY_MS;
        warnings.push(FEAR_GREED_WARNING);
      }
    }

    return buildCapitalFlow({
      anchor,
      usdt: stablecoins.usdt,
      usdc: stablecoins.usdc,
      fearGreed,
      warnings,
    });
  }

  private async loadStablecoins(): Promise<StablecoinCache> {
    if (this.stablecoinCache && this.stablecoinCache.expiresAt > this.now()) return this.stablecoinCache;
    if (this.stablecoinInFlight) return this.stablecoinInFlight;

    this.stablecoinInFlight = (async () => {
      try {
        const [usdtPayload, usdcPayload] = await Promise.all([
          this.fetchJson(CAPITAL_FLOW_URLS.usdt),
          this.fetchJson(CAPITAL_FLOW_URLS.usdc),
        ]);
        const usdt = parseStablecoinChart(usdtPayload, 'USDT');
        const usdc = parseStablecoinChart(usdcPayload, 'USDC');
        const cache: StablecoinCache = { expiresAt: this.now() + CACHE_TTL_MS, usdt, usdc };
        this.stablecoinCache = cache;
        return cache;
      } catch (error) {
        throw new Error(`稳定币数据获取失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
    })().finally(() => {
      this.stablecoinInFlight = null;
    });
    return this.stablecoinInFlight;
  }

  private async loadFearGreed(): Promise<FearGreedEntry[]> {
    if (this.fearGreedCache && this.fearGreedCache.expiresAt > this.now()) return this.fearGreedCache.entries;
    if (this.fearGreedInFlight) return this.fearGreedInFlight;

    this.fearGreedInFlight = (async () => {
      const payload = await this.fetchJson(CAPITAL_FLOW_URLS.fearGreed);
      const entries = parseFearGreed(payload);
      this.fearGreedCache = { expiresAt: this.now() + CACHE_TTL_MS, entries };
      return entries;
    })().finally(() => {
      this.fearGreedInFlight = null;
    });
    return this.fearGreedInFlight;
  }
}

function toUtcDate(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value * 1000);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    if (/^\d+$/.test(trimmed)) {
      const date = new Date(Number(trimmed) * 1000);
      return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
    }
  }
  return null;
}

/**
 * DefiLlama chart row: `{ date, totalCirculating: { peggedUSD } }` for one
 * stablecoin. Use supply at par rather than `totalCirculatingUSD`: the latter
 * marks the supply to the day's price and makes tiny moves look like flows.
 */
function parseStablecoinChart(payload: unknown, label: string): StablecoinSupplyRow[] {
  if (!Array.isArray(payload)) throw new Error(`${label} 返回格式异常`);
  const rows: StablecoinSupplyRow[] = [];
  for (const raw of payload) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { date?: unknown; totalCirculating?: unknown };
    const date = toUtcDate(item.date);
    const circulating = item.totalCirculating;
    if (!date || !circulating || typeof circulating !== 'object') continue;
    const totalUsd = Number((circulating as { peggedUSD?: unknown }).peggedUSD);
    if (!Number.isFinite(totalUsd) || totalUsd <= 0) continue;
    rows.push({ date, totalUsd });
  }
  if (rows.length === 0) throw new Error(`${label} 没有可用数据`);
  return rows;
}

/** Alternative.me FNG row: `{ value, value_classification, timestamp }` (seconds). */
function parseFearGreed(payload: unknown): FearGreedEntry[] {
  if (!payload || typeof payload !== 'object') throw new Error('F&G 返回格式异常');
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) throw new Error('F&G 返回格式异常');
  const entries: FearGreedEntry[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { value?: unknown; value_classification?: unknown; timestamp?: unknown };
    const value = Number(item.value);
    const date = toUtcDate(item.timestamp);
    if (!date || !Number.isFinite(value)) continue;
    entries.push({
      date,
      value,
      classification: typeof item.value_classification === 'string' ? item.value_classification : '',
    });
  }
  if (entries.length === 0) throw new Error('F&G 没有可用数据');
  return entries;
}
