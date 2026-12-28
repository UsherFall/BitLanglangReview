import type {
  CreateVisualAnalysisRunInput,
  VisualAnalysisRunStatus,
  VisualAnalysisSnapshot,
} from '../domain/visual-analysis';

export const VISUAL_ANALYSIS_POLL_INTERVAL_MS = 1_000;

export type CreateVisualAnalysisRunResponse = VisualAnalysisSnapshot & { runId: string };
export type CancelVisualAnalysisRunResponse = VisualAnalysisSnapshot & { ok: true };

type ErrorPayload = { error?: string };

/** An HTTP-level failure; callers can distinguish a missing run (404) from a retryable error. */
export class VisualAnalysisApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'VisualAnalysisApiError';
  }
}

async function responseJson<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null) as (T & ErrorPayload) | null;
  if (!response.ok) throw new VisualAnalysisApiError(body?.error || `${fallback}（HTTP ${response.status}）`, response.status);
  if (!body) throw new VisualAnalysisApiError(`${fallback}：服务端返回为空`, response.status);
  return body;
}

export function isVisualAnalysisRunActive(status: VisualAnalysisRunStatus): boolean {
  return status === 'queued' || status === 'running';
}

export async function createVisualAnalysisRun(
  input: CreateVisualAnalysisRunInput,
  signal?: AbortSignal,
): Promise<CreateVisualAnalysisRunResponse> {
  const response = await fetch('/api/visual-analysis/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  return responseJson<CreateVisualAnalysisRunResponse>(response, '创建 AI 行情分析失败');
}

export async function fetchVisualAnalysisRun(runId: string, signal?: AbortSignal): Promise<VisualAnalysisSnapshot> {
  const response = await fetch(`/api/visual-analysis/run?id=${encodeURIComponent(runId)}`, { signal });
  return responseJson<VisualAnalysisSnapshot>(response, '读取 AI 行情分析失败');
}

export async function cancelVisualAnalysisRun(runId: string): Promise<CancelVisualAnalysisRunResponse> {
  const response = await fetch('/api/visual-analysis/cancel', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runId }),
  });
  return responseJson<CancelVisualAnalysisRunResponse>(response, '取消 AI 行情分析失败');
}

export function visualAnalysisImageUrl(viewId: string): string {
  return `/api/visual-analysis/image?id=${encodeURIComponent(viewId)}`;
}
