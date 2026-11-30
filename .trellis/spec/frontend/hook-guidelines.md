# Hook Guidelines

## Effect Boundaries

Effects in this app usually bind one external concern: fetching an API payload, creating a chart, syncing the selected trade row, or registering keyboard/chart events. Keep those concerns separate so dependencies stay reviewable.

Examples:

- `src/ui/App.tsx` fetches `/api/trades` whenever queue filters change.
- `src/ui/ReviewEditor.tsx` resets draft tags and note when `trade.id` changes.
- `src/ui/FreeReplayPanel.tsx` fetches instruments once and creates the `flatpickr` instance once.
- Chart effects in `src/ui/App.tsx` subscribe to lightweight-charts events and clean up subscriptions on unmount.

## Disposable Owners And StrictMode

When an effect cleanup calls `dispose()` / `destroy()` on a stateful owner, that SAME effect setup must create a fresh owner. React StrictMode replays `setup → cleanup → setup` in development; an owner retained in render-scoped `useState` / `useRef` remains disposed on the second setup.

```ts
// Wrong: the second StrictMode setup reuses a disposed owner.
const [owner] = useState(() => new Dataset());
useEffect(() => () => owner.dispose(), [owner]);

// Correct: creation and disposal share one effect lifecycle.
const ownerRef = useRef<Dataset | null>(null);
useEffect(() => {
  const owner = new Dataset();
  ownerRef.current = owner;
  const unsubscribe = owner.subscribe(handleSnapshot);
  return () => {
    unsubscribe();
    owner.dispose();
    if (ownerRef.current === owner) ownerRef.current = null;
  };
}, []);
```

Command effects and event handlers must read `ownerRef.current` when they execute instead of capturing the old owner. Use latest-value callback refs when changing a callback prop must not recreate the owner. Declare the owning/subscription effect before effects that issue commands to it.

Do not “fix” this by removing StrictMode, skipping real cleanup, delaying disposal with a timer, or making a disposed owner reusable. Add a characterization test through the production `<StrictMode>` wrapper and assert the externally visible result (for a chart, real OHLC points in `series.setData`), not merely that no exception was thrown.

## Refs Versus State

Use refs for mutable integration state that should not re-render the tree on every pointer move or chart event: chart APIs, series APIs, loaded candle arrays, pending render flags, active drag state, pointer location, and debounce timers.

Use React state for values shown in the UI or used by JSX: selected trade, filters, timeframe, review mode, status text, drawing tool, selected drawing, draft point, loaded/rendered Free Replay candles, and review editor draft fields.

## Data Fetching

The frontend uses direct `fetch`; there is no React Query or SWR layer. Convert query objects to `URLSearchParams` at the boundary, as `App.tsx` does for `/api/trades`, `/api/candles`, and `/api/drawings`.

When an effect can race with user navigation, guard stale work with a stable key or ref. `TradeChart` uses `activeKeyRef` to avoid applying stale candlesticks after `trade.id` or timeframe changes.

## Event Handlers

Keyboard shortcuts belong to Free Replay mode only and should ignore focused form controls. Follow the `ArrowRight` and `ArrowLeft` handler in `App.tsx`.

### Stateful Shortcut Commands

When a subscribed handler calls a command that closes over React state, the subscription effect must depend on EVERY captured state value needed by that command, or read the latest command through a ref. Do not replace a state object with one unchanged field (for example `paperTrading` → `paperTrading.active`) merely to reduce resubscription: setting a stop or closing a position keeps `active=true`, so ArrowRight would commit the old Paper snapshot and can drop the stop or resurrect a closed position.

```tsx
// Wrong: stop / close updates do not rebind this listener.
}, [freeReplay, paperTrading.active]);

// Correct: reveal reads the render with the latest Paper state.
}, [freeReplay, paperTrading]);
```

Regression coverage must drive the real subscription, not only the latest button prop: change Paper while `active` stays constant, then send ArrowRight and assert the resulting fill/position. `tests/app-free-replay.test.tsx` covers both a newly set stop and a manual full close.

Pointer and chart event handlers should preserve navigation stability. Before applying delayed candle renders, capture the current visible range and navigation anchor, then restore the range after `series.setData`.

## Common Mistakes

Do not place chart API objects in state. Do not let effect dependencies recreate charts during normal prop changes. Do not fetch more candles while `suppressAutoLoadRef` is active during programmatic range changes.