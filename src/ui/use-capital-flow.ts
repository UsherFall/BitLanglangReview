import { useEffect, useState } from 'react';
import type { CapitalFlowResult } from '../domain/capital-flow';

export type CapitalFlowViewState = {
  /** The epoch ms this state belongs to; null when no trade is eligible. */
  anchor: number | null;
  data: CapitalFlowResult | null;
  loading: boolean;
  error: string | null;
};

function responseError(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const message = (body as { error?: unknown }).error;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

function isCapitalFlowResult(value: unknown): value is CapitalFlowResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<CapitalFlowResult>;
  return (
    typeof result.asOf === 'string'
    && typeof result.tier === 'string'
    && ['hot', 'cold', 'cooling', 'warming', 'neutral'].includes(result.tier)
    && Boolean(result.stats && typeof result.stats === 'object')
    && Array.isArray(result.history)
    && Array.isArray(result.warnings)
  );
}

/**
 * Fetch the capital-flow reading for one entry anchor. The title-row badge
 * auto-loads for the selected trade; when the trade changes, the previous
 * request is aborted so a slow response cannot overwrite the new reading.
 */
export function useCapitalFlow(entryTime: string | null): CapitalFlowViewState & { retry: () => void } {
  const anchor = entryTime ? Date.parse(entryTime) : NaN;
  const validAnchor = Number.isFinite(anchor) ? anchor : null;
  const [reloadToken, setReloadToken] = useState(0);
  const [raw, setRaw] = useState<CapitalFlowViewState>({ anchor: null, data: null, loading: false, error: null });

  useEffect(() => {
    if (validAnchor === null) {
      setRaw({ anchor: null, data: null, loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    let active = true;
    setRaw((current) => ({
      anchor: validAnchor,
      data: current.anchor === validAnchor ? current.data : null,
      loading: true,
      error: null,
    }));

    fetch(`/api/capital-flow?anchor=${validAnchor}`, { signal: controller.signal })
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(responseError(body, '资金面读取失败'));
        if (!isCapitalFlowResult(body)) throw new Error('资金面返回格式异常');
        if (!active) return;
        setRaw({ anchor: validAnchor, data: body, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (!active || (error instanceof Error && error.name === 'AbortError')) return;
        setRaw({
          anchor: validAnchor,
          data: null,
          loading: false,
          error: error instanceof Error && error.message ? error.message : '资金面读取失败',
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [validAnchor, reloadToken]);

  // While the new anchor is in flight, never expose the previous trade's
  // reading. This avoids a stale tier flashing after queue navigation.
  const isCurrent = raw.anchor === validAnchor;
  return {
    anchor: validAnchor,
    data: isCurrent ? raw.data : null,
    loading: validAnchor !== null && (isCurrent ? raw.loading : true),
    error: isCurrent ? raw.error : null,
    retry: () => setReloadToken((token) => token + 1),
  };
}
