/**
 * Browser-only pointer to the current Visual Analysis Run. The run itself
 * (items, views, PNGs, evidence) is already durable in SQLite; the page only
 * needs to remember which run to re-open after a reload.
 */
export const VISUAL_ANALYSIS_RUN_ID_KEY = 'visual-analysis-run-id';

/** Reads the last viewed run id, tolerating absent, corrupt or unavailable storage. */
export function loadStoredVisualAnalysisRunId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(VISUAL_ANALYSIS_RUN_ID_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'string' && parsed.trim() !== '' ? parsed : null;
  } catch {
    return null;
  }
}

/** Stores the run id; passing null clears it. Storage failures never break analysis. */
export function storeVisualAnalysisRunId(runId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (runId === null) {
      window.localStorage.removeItem(VISUAL_ANALYSIS_RUN_ID_KEY);
    } else {
      window.localStorage.setItem(VISUAL_ANALYSIS_RUN_ID_KEY, JSON.stringify(runId));
    }
  } catch {
    // Storage can be unavailable (private mode / quota); viewing the run still works in this tab.
  }
}
