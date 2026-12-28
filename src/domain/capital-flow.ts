/**
 * 资金面 (Capital Flow): daily net issuance of USDT + USDC and the daily
 * Fear & Greed reading. This is a deliberate complement to Market Heat: the
 * heat panel measures price breadth, while this module measures whether
 * stablecoin buying power is expanding or shrinking.
 *
 * Pure domain: no fetch, React, filesystem, or database imports. The stablecoin
 * series is already aligned by UTC calendar day; every calculation is as-of the
 * last complete daily row at or before the review anchor (the entry time).
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Bars shown in the compact history; also the longest lookback we request. */
export const CAPITAL_FLOW_HISTORY_DAYS = 30;
/**
 * Treat tiny moves as flat instead of manufacturing a hot/cold reading from
 * rounding noise. Percentages are relative to the supply at the start of the
 * window, so the thresholds stay meaningful as the stablecoin market grows.
 */
export const CAPITAL_FLOW_WEEK_FLAT_PCT = 0.05;
export const CAPITAL_FLOW_MONTH_FLAT_PCT = 0.1;
export const FEAR_GREED_EXTREME_LOW = 25;
export const FEAR_GREED_EXTREME_HIGH = 75;

/**
 * five directional readings, not absolute liquidity levels:
 * - hot:      7D and 30D both expanding
 * - cold:     7D and 30D both contracting
 * - cooling:  the 30D trend still expands but 7D has turned negative
 * - warming:  the 30D trend still contracts but 7D has turned positive
 * - neutral:  both windows are flat (or history is too short to read them)
 */
export type CapitalFlowTier = 'hot' | 'cold' | 'cooling' | 'warming' | 'neutral';

export type StablecoinSupplyRow = {
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string;
  /** Circulating supply in USD at par, taken from `totalCirculating.peggedUSD`. */
  totalUsd: number;
};

export type FearGreedEntry = {
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string;
  value: number;
  classification: string;
};

export type CapitalFlowHistoryPoint = {
  date: string;
  /** total supply at this row minus the previous row, in USD. */
  netUsd: number;
};

export type FearGreedReading = {
  date: string;
  value: number;
  /** Raw provider classification, e.g. `Greed` / `Extreme Fear`. */
  classification: string;
  extreme: boolean;
  extremeKind: 'fear' | 'greed' | null;
};

export type CapitalFlowStats = {
  usdtSupplyUsd: number;
  usdcSupplyUsd: number;
  totalSupplyUsd: number;
  dayNetUsd: number;
  weekNetUsd: number | null;
  monthNetUsd: number | null;
  dayNetPct: number | null;
  weekNetPct: number | null;
  monthNetPct: number | null;
};

export type CapitalFlowResult = {
  anchor: number;
  /** The last UTC day whose 00:00 UTC supply is at or before the anchor. */
  asOf: string;
  asOfMs: number;
  tier: CapitalFlowTier;
  stats: CapitalFlowStats;
  /** Up to 30 daily net-issuance bars ending at `asOf`, oldest first. */
  history: CapitalFlowHistoryPoint[];
  fearGreed: FearGreedReading | null;
  warnings: string[];
};

export type BuildCapitalFlowInput = {
  anchor: number;
  usdt: readonly StablecoinSupplyRow[];
  usdc: readonly StablecoinSupplyRow[];
  fearGreed?: readonly FearGreedEntry[];
  warnings?: readonly string[];
};

/** Classify the 7D / 30D net-issuance percentages into the five readings. */
export function classifyCapitalFlow(weekNetPct: number | null, monthNetPct: number | null): CapitalFlowTier {
  if (weekNetPct === null || monthNetPct === null) return 'neutral';
  if (!Number.isFinite(weekNetPct) || !Number.isFinite(monthNetPct)) return 'neutral';

  const weekFlat = Math.abs(weekNetPct) < CAPITAL_FLOW_WEEK_FLAT_PCT;
  const monthFlat = Math.abs(monthNetPct) < CAPITAL_FLOW_MONTH_FLAT_PCT;
  if (weekFlat && monthFlat) return 'neutral';

  // A flat shorter window defers to the longer trend; a flat month defers to
  // the week. This avoids calling a small positive/negative print a reversal.
  const week = weekFlat ? 0 : weekNetPct;
  const month = monthFlat ? 0 : monthNetPct;
  if (week >= 0 && month >= 0) return 'hot';
  if (week <= 0 && month <= 0) return 'cold';
  if (week < 0 && month > 0) return 'cooling';
  return 'warming';
}

/** 0 = not extreme; fear/greed marks values at or beyond the 25/75 thresholds. */
export function classifyFearGreed(value: number): 'fear' | 'greed' | null {
  if (!Number.isFinite(value)) return null;
  if (value <= FEAR_GREED_EXTREME_LOW) return 'fear';
  if (value >= FEAR_GREED_EXTREME_HIGH) return 'greed';
  return null;
}

function percentage(netUsd: number, baseUsd: number): number | null {
  return baseUsd > 0 && Number.isFinite(netUsd) ? (netUsd / baseUsd) * 100 : null;
}

/**
 * Join USDT and USDC by UTC day, align to the review anchor, then derive the
 * 1D / 7D / 30D net issuance, the 30-bar history, the directional tier, and the
 * latest F&G reading at or before the data day.
 */
export function buildCapitalFlow(input: BuildCapitalFlowInput): CapitalFlowResult {
  if (!Number.isFinite(input.anchor)) throw new Error('资金面锚点无效');

  const byDate = new Map<string, { usdt: number; usdc: number }>();
  for (const row of input.usdt) {
    if (!row.date || !Number.isFinite(row.totalUsd) || row.totalUsd <= 0) continue;
    const current = byDate.get(row.date) ?? { usdt: 0, usdc: 0 };
    current.usdt = row.totalUsd;
    byDate.set(row.date, current);
  }
  for (const row of input.usdc) {
    if (!row.date || !Number.isFinite(row.totalUsd) || row.totalUsd <= 0) continue;
    const current = byDate.get(row.date) ?? { usdt: 0, usdc: 0 };
    current.usdc = row.totalUsd;
    byDate.set(row.date, current);
  }

  const rows = [...byDate.entries()]
    .filter(([, value]) => value.usdt > 0 && value.usdc > 0)
    .map(([date, value]) => ({ date, ms: Date.parse(`${date}T00:00:00Z`), total: value.usdt + value.usdc }))
    .filter((row) => Number.isFinite(row.ms))
    .sort((a, b) => a.ms - b.ms);

  let index = -1;
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i]!.ms <= input.anchor) index = i;
    else break;
  }
  if (index < 1) throw new Error('稳定币历史数据不足，无法计算资金面');

  const current = rows[index]!;
  const previous = rows[index - 1]!;
  const dayNetUsd = current.total - previous.total;
  const weekNetUsd = index >= 7 ? current.total - rows[index - 7]!.total : null;
  const monthNetUsd = index >= 30 ? current.total - rows[index - 30]!.total : null;

  const dayNetPct = percentage(dayNetUsd, previous.total);
  const weekNetPct = weekNetUsd === null ? null : percentage(weekNetUsd, rows[index - 7]!.total);
  const monthNetPct = monthNetUsd === null ? null : percentage(monthNetUsd, rows[index - 30]!.total);

  const history: CapitalFlowHistoryPoint[] = [];
  const historyStart = Math.max(1, index - (CAPITAL_FLOW_HISTORY_DAYS - 1));
  for (let i = historyStart; i <= index; i += 1) {
    history.push({ date: rows[i]!.date, netUsd: rows[i]!.total - rows[i - 1]!.total });
  }

  let fearGreedEntry: FearGreedEntry | null = null;
  const entries = [...(input.fearGreed ?? [])]
    .filter((entry) => entry.date && Number.isFinite(entry.value))
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const entry of entries) {
    if (entry.date <= current.date) fearGreedEntry = entry;
    else break;
  }
  const extremeKind = fearGreedEntry ? classifyFearGreed(fearGreedEntry.value) : null;
  const fearGreed: FearGreedReading | null = fearGreedEntry
    ? {
        date: fearGreedEntry.date,
        value: fearGreedEntry.value,
        classification: fearGreedEntry.classification,
        extreme: extremeKind !== null,
        extremeKind,
      }
    : null;

  return {
    anchor: input.anchor,
    asOf: current.date,
    asOfMs: current.ms,
    tier: classifyCapitalFlow(weekNetPct, monthNetPct),
    stats: {
      usdtSupplyUsd: byDate.get(current.date)!.usdt,
      usdcSupplyUsd: byDate.get(current.date)!.usdc,
      totalSupplyUsd: current.total,
      dayNetUsd,
      weekNetUsd,
      monthNetUsd,
      dayNetPct,
      weekNetPct,
      monthNetPct,
    },
    history,
    fearGreed,
    warnings: [...new Set((input.warnings ?? []).map((warning) => warning.trim()).filter(Boolean))],
  };
}
