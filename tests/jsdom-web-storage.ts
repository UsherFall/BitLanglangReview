/**
 * Repairs the Node ≥25 × jsdom localStorage collision for `@vitest-environment
 * jsdom` tests.
 *
 * Node 25+ installs an experimental Web Storage global on `globalThis` that
 * EXISTS but returns `undefined` (and prints "localStorage is not available
 * because --localstorage-file was not provided"). Vitest's jsdom environment
 * copies the jsdom window's keys onto the test global but will not overwrite a
 * key `globalThis` already owns, so the App's persisted-state effects
 * (`window.localStorage.setItem`, src/ui/App.tsx) read `undefined` and every
 * app-*.test.tsx fails with "Cannot read properties of undefined (reading
 * 'setItem')" — only on Node ≥25, only in this environment.
 *
 * This setup file runs after the jsdom environment is created (`global.jsdom`
 * is set by then) and, when the collision is present, re-exposes the jsdom
 * window's real Storage implementation. On Node versions without the
 * experimental global, vitest already populated jsdom's storage and this is a
 * no-op. Node-environment tests never see `global.jsdom` and are untouched.
 */
const jsdomWindow = (globalThis as { jsdom?: { window?: Window & typeof globalThis } }).jsdom?.window;

if (jsdomWindow && typeof (globalThis as { localStorage?: unknown }).localStorage === 'undefined') {
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    const storage = (jsdomWindow as unknown as Record<string, unknown>)[key];
    if (typeof storage === 'object' && storage !== null) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: storage,
      });
    }
  }
}
