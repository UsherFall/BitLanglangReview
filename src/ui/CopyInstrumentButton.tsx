import { useEffect, useRef, useState } from 'react';
import { instrumentCopyText, shortInstrument } from '../domain/instrument-symbol';

type CopyState = 'idle' | 'copied' | 'failed';

/**
 * Copies the selection-list coin name (the same short/lower-case convention as
 * the main-rally table) and reports success or failure next to the name.
 */
export function CopyInstrumentButton({ instrument, className = 'coin-scan-copy' }: {
  instrument: string;
  className?: string;
}) {
  const [state, setState] = useState<CopyState>('idle');
  const resetTimerRef = useRef<number | null>(null);
  const instrumentRef = useRef(instrument);
  instrumentRef.current = instrument;
  const copyAttemptRef = useRef(0);

  useEffect(() => {
    setState('idle');
    return () => {
      copyAttemptRef.current += 1;
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, [instrument]);

  async function handleCopy() {
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    const target = instrument;
    const attempt = copyAttemptRef.current + 1;
    copyAttemptRef.current = attempt;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(instrumentCopyText(target));
      if (instrumentRef.current !== target || copyAttemptRef.current !== attempt) return;
      setState('copied');
    } catch {
      if (instrumentRef.current !== target || copyAttemptRef.current !== attempt) return;
      setState('failed');
    }
    resetTimerRef.current = window.setTimeout(() => {
      setState('idle');
      resetTimerRef.current = null;
    }, 1500);
  }

  const display = shortInstrument(instrument);
  const copyText = instrumentCopyText(instrument);
  const label = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制';
  return (
    <button
      type="button"
      className={className}
      aria-label={`复制 ${display} 币种名`}
      title={state === 'failed' ? '复制失败，请手动选择币种名' : `复制 ${copyText}`}
      onClick={(event) => {
        event.stopPropagation();
        void handleCopy();
      }}
    >
      {label}
    </button>
  );
}
