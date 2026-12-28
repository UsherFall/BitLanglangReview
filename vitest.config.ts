import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // jsdom ≥26 exposes localStorage only on a non-opaque origin; the App's
    // sidebar/persisted-state effects write it on mount, so an about:blank
    // window fails every app-*.test.tsx with "Cannot read properties of
    // undefined (reading 'setItem')". Give jsdom an http origin.
    environmentOptions: {
      jsdom: { url: 'http://localhost/' },
    },
    // Node ≥25 installs an experimental-but-empty localStorage global that
    // blocks vitest from copying jsdom's real one onto the test global; the
    // setup file repairs that collision (see its header comment).
    setupFiles: ['./tests/jsdom-web-storage.ts'],
    // The React app tests mount App under jsdom and are CPU-bound. With the whole
    // suite running in parallel on 8 cores, wall-clock alone can exceed Vitest's
    // 5s default (no assertion is involved) — app-tag-management sits right on
    // that line. 20s keeps the suite reliable without weakening any assertion.
    testTimeout: 20_000,
  },
});
