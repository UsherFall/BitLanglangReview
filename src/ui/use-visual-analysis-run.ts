import { useEffect, useRef, useState } from 'react';
import type { VisualAnalysisSnapshot } from '../domain/visual-analysis';
import {
  VisualAnalysisApiError,
  cancelVisualAnalysisRun,
  fetchVisualAnalysisRun,
  isVisualAnalysisRunActive,
  VISUAL_ANALYSIS_POLL_INTERVAL_MS,
} from './visual-analysis-api';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Poll one real server run. Sequential requests, terminal stop, and generation guards keep old runs inert. */
export function useVisualAnalysisRun(
  runId: string | null,
  onActiveChange?: (active: boolean) => void,
  onMissingRun?: () => void,
) {
  const [snapshot, setSnapshot] = useState<VisualAnalysisSnapshot | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const generationRef = useRef(0);
  const latestRequestRef = useRef(0);
  const cancelInFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollControllerRef = useRef<AbortController | null>(null);
  const onActiveChangeRef = useRef(onActiveChange);
  const onMissingRunRef = useRef(onMissingRun);

  useEffect(() => {
    onActiveChangeRef.current = onActiveChange;
  }, [onActiveChange]);

  useEffect(() => {
    onMissingRunRef.current = onMissingRun;
  }, [onMissingRun]);

  useEffect(() => {
    cancelInFlightRef.current = false;
    setSnapshot(null);
    setPollError(null);
    setCancelError(null);
    setCancelling(false);
  }, [runId]);

  useEffect(() => {
    const generation = ++generationRef.current;
    let disposed = false;

    if (!runId) {
      return () => {
        disposed = true;
      };
    }

    const poll = async () => {
      if (disposed || cancelInFlightRef.current) return;
      const request = ++latestRequestRef.current;
      const controller = new AbortController();
      pollControllerRef.current = controller;
      let shouldContinue = true;
      try {
        const next = await fetchVisualAnalysisRun(runId, controller.signal);
        if (disposed || generation !== generationRef.current || request !== latestRequestRef.current) return;
        setSnapshot(next);
        setPollError(null);
        onActiveChangeRef.current?.(isVisualAnalysisRunActive(next.run.status));
        shouldContinue = isVisualAnalysisRunActive(next.run.status);
      } catch (error) {
        if (disposed || generation !== generationRef.current || request !== latestRequestRef.current) return;
        if (error instanceof VisualAnalysisApiError && error.status === 404) {
          // A stored pointer can outlive its run (database reset, deleted run).
          // Stop polling and let the owner clear the pointer instead of showing
          // a permanent error and looping against a missing run forever.
          shouldContinue = false;
          onActiveChangeRef.current?.(false);
          onMissingRunRef.current?.();
          setPollError(errorMessage(error, '读取 AI 行情分析失败'));
          return;
        }
        setPollError(errorMessage(error, '读取 AI 行情分析失败'));
      } finally {
        if (pollControllerRef.current === controller) pollControllerRef.current = null;
      }

      if (disposed || generation !== generationRef.current || request !== latestRequestRef.current) return;
      if (shouldContinue) {
        const timer = setTimeout(() => {
          if (timerRef.current === timer) timerRef.current = null;
          void poll();
        }, VISUAL_ANALYSIS_POLL_INTERVAL_MS);
        timerRef.current = timer;
      }
    };

    void poll();
    return () => {
      disposed = true;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      pollControllerRef.current?.abort();
      pollControllerRef.current = null;
    };
  }, [runId, reloadToken]);

  async function cancel(): Promise<void> {
    if (!runId || cancelInFlightRef.current) return;
    const generation = generationRef.current;
    ++latestRequestRef.current;
    cancelInFlightRef.current = true;
    setCancelling(true);
    setCancelError(null);
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pollControllerRef.current?.abort();
    pollControllerRef.current = null;

    let restartPolling = false;
    try {
      const next = await cancelVisualAnalysisRun(runId);
      if (generation !== generationRef.current) return;
      setSnapshot(next);
      setPollError(null);
      onActiveChangeRef.current?.(isVisualAnalysisRunActive(next.run.status));
      restartPolling = isVisualAnalysisRunActive(next.run.status);
    } catch (error) {
      if (generation !== generationRef.current) return;
      setCancelError(errorMessage(error, '取消 AI 行情分析失败'));
      restartPolling = true;
    } finally {
      if (generation === generationRef.current) {
        cancelInFlightRef.current = false;
        setCancelling(false);
        if (restartPolling) setReloadToken((token) => token + 1);
      }
    }
  }

  return {
    snapshot: snapshot?.run.id === runId ? snapshot : null,
    pollError,
    cancelError,
    cancelling,
    cancel,
  };
}
