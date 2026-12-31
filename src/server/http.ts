import { ProxyAgent, fetch as fetchWithDispatcher } from 'undici';

export type FetchJson = (url: string) => Promise<unknown>;

/** RequestInit shape undici's fetch accepts (avoids DOM/undici type drift). */
type FetchInit = NonNullable<Parameters<typeof fetchWithDispatcher>[1]>;

/**
 * Minimal response surface `fetchJsonWithRetry` relies on. Decoupled from
 * undici's `Response` type so test mocks (DOM `Response`) satisfy it.
 */
export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/** A raw fetch implementation, injectable into `fetchJsonWithRetry` for tests. */
export type FetchImpl = (url: string, init?: FetchInit) => Promise<FetchResponse>;

/**
 * Outbound proxy for market-data hosts (Binance fapi / OKX www). By default
 * requests go direct, so a system-level transparent proxy (for example Clash
 * TUN mode) can handle routing without this process knowing the proxy port.
 * If an explicit proxy is needed, set `HTTPS_PROXY` / `https_proxy` /
 * `HTTP_PROXY` / `http_proxy`; set one of them to an empty string to force a
 * direct connection.
 *
 * Resolved lazily (not at module load) so a proxy that Vite copies out of
 * `.env` while loading the config still takes effect for server requests.
 */
export function resolveProxyUrl(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const fromEnv =
    env.HTTPS_PROXY ??
    env.https_proxy ??
    env.HTTP_PROXY ??
    env.http_proxy;
  return fromEnv === '' ? undefined : fromEnv;
}

/** Cached lazily-built ProxyAgent; rebuilt only when the configured URL changes. */
let cachedProxy: { url: string; dispatcher: ProxyAgent } | undefined;

function currentProxy(): { url: string; dispatcher: ProxyAgent } | undefined {
  const url = resolveProxyUrl();
  if (!url) {
    cachedProxy = undefined;
    return undefined;
  }
  if (cachedProxy?.url !== url) cachedProxy = { url, dispatcher: new ProxyAgent(url) };
  return cachedProxy;
}

/** Per-attempt timeout (unchanged contract from the previous single-attempt fetch). */
const REQUEST_TIMEOUT_MS = 12_000;

/** Retry tuning per retryable HTTP status (Binance futures rate limits). */
type StatusRetry = { maxAttempts: number; baseDelayMs: number; maxDelayMs: number };
const RETRY_BY_STATUS: Record<number, StatusRetry> = {
  // Weight-limit hit: the weight window is per-minute, so without a Retry-After
  // the backoff starts at 10s (long enough to straddle the minute boundary in
  // the common case) and grows to 30s. The global gate (when attached) stops
  // the WHOLE pipeline during this window, so we never "continue sending after
  // a 429" — which is exactly what Binance escalates to an IP ban (418).
  429: { maxAttempts: 3, baseDelayMs: 10_000, maxDelayMs: 30_000 },
  // IP auto-ban: wait the FULL ban (Retry-After, else 2min). Per Binance,
  // "IP bans ... scale in duration for repeat offenders, from 2 minutes to 3
  // days", and requesting DURING a ban prolongs it. With a gate attached the
  // ban stops all outbound requests and the triggering request fails fast
  // instead of hanging; without a gate (OKX path) the old wait-then-retry-once
  // behavior is kept.
  418: { maxAttempts: 2, baseDelayMs: 120_000, maxDelayMs: 120_000 },
};

/**
 * IP-level rate-limit gate. Binance's 429/418 are signals about the whole IP,
 * not about a single request — a scan's concurrent workers and any other live
 * Binance caller must ALL stop when one of them trips a limit, or the ban
 * self-extends (429 → 418 → up to 3 days). The gate is shared module state so
 * every Binance caller checks it before each request.
 */
export type RateLimitKind = '429' | '418';
export type RateGate = {
  /** Epoch-ms until outbound requests are paused, or 0 when open. */
  blockedUntil(): number;
  /** Which limit tripped the gate; null when open/expired. */
  reason(): RateLimitKind | null;
  /** Records a global backoff/ban plus a user-facing warning (consecutive dups dropped). */
  block(until: number, reason: RateLimitKind, message: string): void;
  /** Returns and clears all accumulated warnings. */
  takeWarnings(): string[];
};

export function createRateGate(): RateGate {
  let until = 0;
  let currentReason: RateLimitKind | null = null;
  const warnings: string[] = [];
  return {
    blockedUntil: () => until,
    reason: () => (until > Date.now() ? currentReason : null),
    block(nextUntil, nextReason, message) {
      // A heavier ban (418) extends the gate; a milder backoff never shortens it.
      if (nextUntil > until) {
        until = nextUntil;
        currentReason = nextReason;
      }
      if (warnings[warnings.length - 1] !== message) warnings.push(message);
    },
    takeWarnings: () => warnings.splice(0),
  };
}

/** Shared Binance IP-level gate, so all Binance requesters stop together. */
export const binanceRateGate = createRateGate();

/**
 * Throttles request *starts* to at least `minIntervalMs` apart. Callers await
 * `pace()` right before issuing a request; a global `nextAllowedAt` enforces the
 * gap across ALL concurrent workers (and callers), so a burst of N requests lands
 * spread over N × minIntervalMs instead of all at once. `jitterMs` adds a random
 * extra delay to keep workers from aligning into sub-interval wavefronts.
 */
export function createRequestPacer(minIntervalMs: number, jitterMs: number): { pace: () => Promise<void> } {
  let nextAllowedAt = 0;
  return {
    async pace(): Promise<void> {
      const now = Date.now();
      const wait = Math.max(0, nextAllowedAt - now) + Math.random() * jitterMs;
      nextAllowedAt = Math.max(nextAllowedAt, now) + minIntervalMs;
      if (wait > 0) await sleep(wait);
    },
  };
}

/**
 * Shared Binance request-WEIGHT budget. Binance's limits are per IP and measured
 * in `REQUEST_WEIGHT` (2400/min), NOT in requests per second; an IP ban (418)
 * follows repeatedly violating that limit and/or not backing off after 429s.
 * Pacing request starts is how we stay under it: the previous 50ms spacing
 * (~20 req/s) was 1200 klines/min x weight 2 = 2400 weight/min — exactly the
 * ceiling — which is what tripped 429s and escalated to 418s. This pacer keeps
 * the pipeline at ~9 req/s (~1090 weight/min, ~45% of the ceiling) so the limit
 * is rarely reached in the first place; the gate above stops everything AFTER a
 * limit trips. It lives on `defaultBinanceFetchJson` — the single choke point
 * every Binance outbound request passes through (klines, tickers, exchangeInfo) —
 * so every Binance consumer (coin scan, market heat, future modules) shares one
 * budget, cache hits never pace, and OKX/Bitget requests are unaffected.
 */
const BINANCE_MIN_INTERVAL_MS = 110;
const BINANCE_PACE_JITTER_MS = 15;
export const binanceRatePacer = createRequestPacer(BINANCE_MIN_INTERVAL_MS, BINANCE_PACE_JITTER_MS);

/**
 * Request-start pacer for Bitget market data. Bitget's public endpoints carry a
 * nominal ~20 req/s per-IP bucket (response header `X-MBX-USED-REMAIN-LIMIT`),
 * and measured behaviour (2026-10-12, see the coin-scan-bitget-source task's
 * research notes) is burst-tolerant but soft-throttled under sustained
 * concurrency: 150 requests at 30-way parallelism passed untouched, while 10
 * sustained workers saw per-request latency inflate to ~2s with no 429 at all.
 * 50ms + 10ms jitter pins a cold scan (150 coins × 5 timeframes = 750 requests)
 * to the nominal ceiling; the pacing floor of ~37.5s is the same order as the
 * Binance path's ~82s cold scan.
 */
const BITGET_MIN_INTERVAL_MS = 50;
const BITGET_PACE_JITTER_MS = 10;
export const bitgetMarketRatePacer = createRequestPacer(BITGET_MIN_INTERVAL_MS, BITGET_PACE_JITTER_MS);

/**
 * IP-level gate for Bitget market-data 429s, mirroring `binanceRateGate`:
 * a 429 pauses every Bitget caller and surfaces a user-visible warning, so the
 * scan's warnings channel reports a Bitget limit instead of stalling silently.
 */
export const bitgetMarketRateGate = createRateGate();

/**
 * `X-MBX-USED-WEIGHT-1M` — the used weight **for the IP** in the current minute
 * ("The limits on the API are based on the IPs, not the API keys"). Only Binance
 * sends it, so observing it needs no per-source switch: OKX/Bitget responses
 * simply miss the header and observation becomes a no-op.
 */
const BINANCE_WEIGHT_HEADER = 'x-mbx-used-weight-1m';

/** Binance USD-M `REQUEST_WEIGHT` ceiling, per minute and per IP. */
const BINANCE_WEIGHT_LIMIT_PER_MIN = 2400;

/**
 * klines weight for the LIMITs this project uses (100 for the coin scan, 150 for
 * the charts) — both land in `[100,500)` → weight 2.
 */
const BINANCE_KLINES_WEIGHT = 2;

/** High-water log step; `0` silences the high-water line (limit events still print). */
const DEFAULT_WEIGHT_LOG_STEP = 200;

/**
 * This process's own weight ceiling per minute, DERIVED from the shared pacer
 * rather than hard-coded: `Math.round(60000 / BINANCE_MIN_INTERVAL_MS)` request
 * starts × the klines weight. Jitter only widens the real interval, so this is
 * an upper bound (hence the `≤` in the log line). Printing it next to the
 * observed per-IP weight is what separates "our own traffic" from "someone else
 * shares this exit IP".
 */
const SELF_WEIGHT_CEILING_PER_MIN = Math.round(60_000 / BINANCE_MIN_INTERVAL_MS) * BINANCE_KLINES_WEIGHT;

/** Where weight log lines go; defaults to `console.warn`. */
export type WeightLogSink = (message: string) => void;

/** Weight observability for the Binance path: high-water mark + rate-limit events. */
export type WeightMonitor = {
  /** Records one response's per-IP used weight; a no-op when the header is absent. */
  observe(usedWeight: number | null): void;
  /** Records one rate-limit event (429/418), whether or not a log step was crossed. */
  recordLimit(status: number, usedWeight: number | null, retryAfterSeconds: number | null): void;
};

/** `BINANCE_WEIGHT_LOG_STEP` (default 200); a non-finite or negative value falls back. */
function weightLogStep(): number {
  const raw = Number(process.env.BINANCE_WEIGHT_LOG_STEP);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_WEIGHT_LOG_STEP;
}

/** Parses `X-MBX-USED-WEIGHT-1M`; absent or unparsable → `null` (not a failure). */
function parseUsedWeight(headers: FetchResponse['headers']): number | null {
  const raw = headers.get(BINANCE_WEIGHT_HEADER);
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Parses `Retry-After` (seconds); absent or unparsable → `null`. */
function parseRetryAfterSeconds(headers: FetchResponse['headers']): number | null {
  const raw = headers.get('retry-after');
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * Weight monitor. The high-water mark is monotonic for the lifetime of the
 * process (it resets on restart — persistence is deliberately out of scope) and
 * only prints when it crosses a `step` boundary, so a 300-request scan produces
 * a readable ladder instead of 300 lines. Rate-limit events always print: the
 * weight and `Retry-After` carried by the response that tripped the limit are
 * the numbers that tell a shared exit IP apart from our own traffic.
 */
export function createWeightMonitor(
  sink: WeightLogSink = (message: string) => console.warn(message),
  step: number = weightLogStep(),
): WeightMonitor {
  let maxObserved = 0;
  let maxLogged = 0;
  return {
    observe(usedWeight) {
      if (usedWeight === null) return;
      if (usedWeight > maxObserved) maxObserved = usedWeight;
      if (step <= 0) return;
      if (Math.floor(usedWeight / step) <= Math.floor(maxLogged / step)) return;
      maxLogged = usedWeight;
      sink(`[binance] used-weight-1m high-water=${maxObserved} (本进程权重上限 ≈≤${SELF_WEIGHT_CEILING_PER_MIN}/min; 限额 ${BINANCE_WEIGHT_LIMIT_PER_MIN}/min)`);
    },
    recordLimit(status, usedWeight, retryAfterSeconds) {
      const retryAfter = retryAfterSeconds === null ? 'unknown' : `${retryAfterSeconds}s`;
      sink(`[binance] HTTP ${status} used-weight-1m=${usedWeight ?? 'unknown'} retry-after=${retryAfter}`);
    },
  };
}

/** Shared Binance weight monitor; every Binance outbound request reports here. */
export const binanceWeightMonitor: WeightMonitor = createWeightMonitor();

/**
 * Silent monitor for the non-Binance path (OKX). `observe` already switches on the
 * Binance-only weight header, but `recordLimit` switches on the HTTP status — and
 * OKX answers its own rate limits with 429 — so without this the OKX path would
 * print a `[binance]` line for a limit Binance never raised.
 */
const silentWeightMonitor: WeightMonitor = createWeightMonitor(() => {});

/**
 * JSON GET with exponential-backoff retry for Binance rate-limit responses.
 * HTTP 429 / 418 are retried (429 honoring `Retry-After`, both with jitter);
 * any other non-OK status throws immediately, keeping the previous single-attempt
 * contract. Network/timeout errors are NOT retried — they are not rate-limit
 * signals, and retrying them would only multiply proxy failures.
 *
 * When a `gate` is attached (the Binance path), 429/418 additionally block the
 * WHOLE pipeline for the backoff/ban duration and surface a user-facing warning:
 * - 429 → record warning + global backoff, then the current request retries;
 * - 418 → record warning + global ban, then fail fast (never fire during a ban).
 * Without a gate (OKX path) the previous per-request behavior is preserved.
 *
 * `monitor` (optional and injectable like `gate`) receives the per-IP weight of
 * every response plus one line per rate-limit event; it defaults to the shared
 * `binanceWeightMonitor` and is a no-op for responses without the header.
 */
/**
 * `sourceLabel` names the exchange in the user-facing gate warnings (default
 * `币安`); the Bitget market path reuses the same gate mechanics under its own
 * label so a Bitget 429 never reads as a Binance limit.
 */
export async function fetchJsonWithRetry(
  url: string,
  fetchImpl: FetchImpl,
  gate?: RateGate,
  monitor: WeightMonitor = binanceWeightMonitor,
  sourceLabel = '币安',
): Promise<unknown> {
  for (let attempt = 1; ; attempt += 1) {
    await waitOutGate(gate);
    const response = await fetchImplWithTimeout(url, fetchImpl);
    // Observe EVERY response, OK or not: a 418 response itself carries the
    // per-IP weight, and this header is the only window onto traffic we did not
    // send. No header (OKX/Bitget) → observe(null) → no-op.
    const usedWeight = parseUsedWeight(response.headers);
    monitor.observe(usedWeight);
    if (response.ok) return response.json();
    const retry = RETRY_BY_STATUS[response.status];
    if (!retry) throw new Error(`HTTP ${response.status}`);
    const delayMs = retryDelayMs(response, attempt, retry);
    // Record the limit event next to the gate block, so the weight reported is
    // the one from the very response that tripped the limit.
    monitor.recordLimit(response.status, usedWeight, parseRetryAfterSeconds(response.headers));
    if (response.status === 418) {
      gate?.block(Date.now() + delayMs, '418', `${sourceLabel} IP 被自动封禁(HTTP 418)，${Math.ceil(delayMs / 1000)} 秒内不再发请求，请稍后重试`);
      if (gate) throw new Error('HTTP 418 (Binance IP auto-banned)');
    }
    if (attempt >= retry.maxAttempts) {
      gate?.block(Date.now() + delayMs, response.status === 418 ? '418' : '429', `${sourceLabel}${response.status === 418 ? ' IP 被自动封禁(HTTP 418)' : '限频(HTTP 429)'}，已自动退避 ${Math.ceil(delayMs / 1000)} 秒`);
      throw new Error(`HTTP ${response.status}`);
    }
    gate?.block(Date.now() + delayMs, '429', `${sourceLabel}限频(HTTP 429)，已自动退避 ${Math.ceil(delayMs / 1000)} 秒`);
    await sleep(delayMs);
  }
}

/**
 * Holds a request until the shared gate opens. A 429 backoff is waited out
 * (scan pauses, then resumes); an active 418 ban fails fast — the IP is banned,
 * so firing would only prolong the ban, and waiting the full 2min inside a scan
 * request would hang the UI with no clear signal.
 */
async function waitOutGate(gate: RateGate | undefined): Promise<void> {
  if (!gate) return;
  const until = gate.blockedUntil();
  if (until <= Date.now()) return;
  if (gate.reason() === '418') {
    throw new Error(`HTTP 418 (Binance IP auto-banned; retry after ~${Math.ceil((until - Date.now()) / 1000)}s)`);
  }
  await sleep(until - Date.now());
}

async function fetchImplWithTimeout(url: string, fetchImpl: FetchImpl): Promise<FetchResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { signal: controller.signal });
  } catch (error) {
    // undici aborts with a bare `AbortError("This operation was aborted")`,
    // which reads as an opaque OS error once wrapped by the labeled fetchers.
    // Translate at the choke point so every source reports a self-describing
    // timeout ("<Source> request failed: request timed out after 12s").
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`request timed out after ${REQUEST_TIMEOUT_MS / 1000}s`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function retryDelayMs(response: FetchResponse, attempt: number, retry: StatusRetry): number {
  // 429 and 418 both carry `Retry-After` (seconds); honor it — especially for
  // 418, where resuming before the ban lifts prolongs the ban.
  const retryAfter = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1_000;
  const base = Math.min(retry.baseDelayMs * 2 ** (attempt - 1), retry.maxDelayMs);
  return base + Math.random() * (base / 2);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Shared JSON GET helper with a timeout and rate-limit retry, routed through the
 * configured proxy (or direct when none is set). Throws on non-OK responses so
 * route handlers can convert failures to HTTP 502 without crashing.
 */
export async function defaultFetchJson(url: string): Promise<unknown> {
  // Not Binance: OKX never sends the weight header, and its own 429s must not be
  // logged as Binance limits (see `silentWeightMonitor`).
  return labeledFetch(url, 'OKX request failed', undefined, silentWeightMonitor);
}

/**
 * Same timeout/error contract as `defaultFetchJson` but for Binance endpoints,
 * so a failed fapi call surfaces as a readable 502 instead of crashing.
 */
export async function defaultBinanceFetchJson(url: string): Promise<unknown> {
  // Share one request-start budget across all Binance callers (see the pacer
  // note above). Every outbound fapi request is throttled here.
  await binanceRatePacer.pace();
  return labeledFetch(url, 'Binance request failed', binanceRateGate);
}

/**
 * Public (unauthenticated) Bitget market-data GET — tickers and candles. Bitget
 * answers business errors with an HTTP 200 body (`code` != `'00000'`), which
 * the SOURCE inspects; this fetcher only guarantees the shared timeout/error
 * contract, the market-data pacer, and the 429 gate. The silent weight monitor
 * is injected for the same reason as the OKX path: Bitget's own 429s must not
 * print `[binance]` lines. A timeout surfaces as
 * "Bitget request failed: request timed out after 12s" via `fetchImplWithTimeout`.
 */
export async function defaultBitgetMarketFetchJson(url: string): Promise<unknown> {
  // Share one request-start budget across all Bitget market callers (the coin
  // scan is the only one today); see the pacer note above.
  await bitgetMarketRatePacer.pace();
  return labeledFetch(url, 'Bitget request failed', bitgetMarketRateGate, silentWeightMonitor, 'Bitget');
}

/**
 * JSON GET with custom headers (signed Bitget private-API requests), routed
 * through the shared proxy with the same 12s timeout. Unlike the other default
 * fetchers, a non-OK status keeps the response body so Bitget auth/IP errors
 * surface their `msg` instead of a bare HTTP code.
 */
export async function defaultBitgetFetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchViaProxy(url, { headers, signal: controller.signal });
    if (response.ok) return response.json();
    const detail = await readErrorDetail(response);
    throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Bitget request timed out after 12s');
    }
    if (error instanceof Error && error.message.startsWith('HTTP ')) throw error;
    throw new Error(`Bitget request failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timeout);
  }
}

async function readErrorDetail(response: FetchResponse): Promise<string> {
  try {
    const body = (await response.json()) as { msg?: unknown } | null;
    if (body && typeof body === 'object' && body.msg != null) return String(body.msg);
  } catch {
    // Non-JSON error body; fall back to the bare status code.
  }
  return '';
}

async function labeledFetch(
  url: string,
  label: string,
  gate?: RateGate,
  monitor: WeightMonitor = binanceWeightMonitor,
  warningLabel = '币安',
): Promise<unknown> {
  try {
    return await fetchJsonWithRetry(url, fetchViaProxy, gate, monitor, warningLabel);
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function fetchViaProxy(url: string, init?: FetchInit): Promise<FetchResponse> {
  const proxy = currentProxy();
  try {
    return await fetchWithDispatcher(url, { ...(init ?? {}), ...(proxy ? { dispatcher: proxy.dispatcher } : {}) });
  } catch (error) {
    // A network-level failure hides the real cause behind undici's generic
    // "fetch failed"; surface the cause (e.g. read ECONNRESET) and, when one is
    // configured, the proxy URL so a blocked host can be told apart from a
    // dead/misconfigured proxy. Abort (timeout) is not a "fetch failed"
    // TypeError and passes through untouched.
    if (error instanceof TypeError && error.message.startsWith('fetch failed')) {
      const cause = error.cause instanceof Error ? error.cause.message : '';
      const via = proxy ? ` via proxy ${proxy.url}` : '';
      throw new Error(`fetch failed${via}${cause ? `: ${cause}` : ''}`);
    }
    throw error;
  }
}
