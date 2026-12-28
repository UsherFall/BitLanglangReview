import { useCapitalFlow } from './use-capital-flow';
import {
  CAPITAL_FLOW_TIER_LABEL,
  formatCapitalFlowAsOf,
  formatFlowPct,
  formatFlowUsd,
  localizeFearGreed,
} from './capital-flow-view';
import './capital-flow.css';

export type CapitalFlowBadgeProps = {
  /** Trade entry time; the flow reading is anchored to this moment. */
  entryTime: string;
};

/**
 * Always-visible compact reading in the trade title row. It replaces the old
 * trade-review 「热度」 button: the tier is plain text beside the instrument,
 * with the supporting figures available on hover. No panel/button is added to
 * the timeframe controls, so the existing header geometry stays untouched.
 */
export function CapitalFlowBadge({ entryTime }: CapitalFlowBadgeProps) {
  const flow = useCapitalFlow(entryTime);

  if (!flow.data) {
    const unavailable = flow.error !== null;
    return (
      <span
        className={`capital-flow-badge ${unavailable ? 'unavailable' : 'loading'}`}
        title={flow.error ?? '正在读取资金面'}
      >
        当前热度：{unavailable ? '—' : '读取中…'}
      </span>
    );
  }

  const { stats, fearGreed, asOf, tier } = flow.data;
  const detail = [
    '资金面：USDT+USDC 稳定币净增发',
    `7日 ${formatFlowUsd(stats.weekNetUsd)}（${formatFlowPct(stats.weekNetPct)}）`,
    `30日 ${formatFlowUsd(stats.monthNetUsd)}（${formatFlowPct(stats.monthNetPct)}）`,
    `截至 ${formatCapitalFlowAsOf(asOf)}`,
    fearGreed ? `F&G ${fearGreed.value} · ${localizeFearGreed(fearGreed.classification)}` : null,
    ...(flow.data.warnings.length ? flow.data.warnings : []),
  ].filter((part): part is string => Boolean(part)).join(' · ');

  return (
    <span className={`capital-flow-badge ${tier}`} title={detail}>
      当前热度：<b>{CAPITAL_FLOW_TIER_LABEL[tier]}</b>
    </span>
  );
}
