import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { tradingReviewApiPlugin } from './src/server/app-plugin';

export default defineConfig(({ mode }) => {
  // `.env` is the local config file (gitignored). `MARKET_DATA_SOURCE` there
  // switches the coin scan off its Bitget default (binance / okx / bitget);
  // a value already set in the shell environment wins over the file.
  const env = loadEnv(mode, process.cwd(), '');
  // Only copy a value the file actually defines. `process.env.X ??= undefined`
  // would store the literal string "undefined" (Node stringifies assigned env
  // values), which the server reads as a source name and silently falls back to
  // Binance — defeating the Bitget default when `.env` has no MARKET_DATA_SOURCE
  // or is absent.
  if (process.env.MARKET_DATA_SOURCE === undefined && env.MARKET_DATA_SOURCE !== undefined) {
    process.env.MARKET_DATA_SOURCE = env.MARKET_DATA_SOURCE;
  }
  // Outbound market-data proxy. undici does not read the OS/system proxy, so
  // without an explicit env var (or a working TUN) the server goes direct and
  // exchanges reset the connection ("Bitget request failed: fetch failed").
  // Copy it from `.env` like MARKET_DATA_SOURCE; a shell value still wins.
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'] as const) {
    if (process.env[key] === undefined && env[key] !== undefined) process.env[key] = env[key];
  }
  return {
    plugins: [tradingReviewApiPlugin(), react()],
    build: {
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL('./index.html', import.meta.url)),
          'visual-analysis-chart': fileURLToPath(new URL('./visual-analysis-chart.html', import.meta.url)),
        },
      },
    },
    server: {
      port: 5173,
      watch: {
        ignored: [
          '**/data/**',
          '**/*.sqlite',
          '**/*.sqlite-wal',
          '**/*.sqlite-shm',
          '**/*.log',
          '**/.trellis/**',
          '**/.scratch/**',
        ],
      },
    },
  };
});
