import type { CapitalFlowTier } from '../domain/capital-flow';

export const CAPITAL_FLOW_TIER_LABEL: Record<CapitalFlowTier, string> = {
  hot: '偏热',
  cold: '偏冷',
  cooling: '降温',
  warming: '回暖',
  neutral: '中性',
};

const FEAR_GREED_LABELS: Record<string, string> = {
  'Extreme Fear': '极度恐惧',
  Fear: '恐惧',
  Neutral: '中性',
  Greed: '贪婪',
  'Extreme Greed': '极度贪婪',
};

export function localizeFearGreed(classification: string): string {
  return FEAR_GREED_LABELS[classification] ?? classification ?? '未知';
}

export function formatFlowUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(0)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function formatFlowPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${abs.toFixed(2)}%`;
}

/** Alternative.me's daily value is stamped at 00:00 UTC (08:00 Beijing). */
export function formatCapitalFlowAsOf(asOf: string): string {
  return `${asOf} 00:00 UTC（北京 08:00）`;
}
