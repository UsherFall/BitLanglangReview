# Server Specs

Guidance for `src/server`, the local Vite middleware and persistence layer.

## Read These Files

| Guide | Use When |
| --- | --- |
| [API Plugin](./api-plugin.md) | Adding or changing `/api/*` routes |
| [Persistence And Imports](./persistence-and-imports.md) | Changing SQLite stores or Source Workbook import |
| [Visual Analysis](./visual-analysis.md) | Changing the isolated visual Agent, fixed 5-item run worker pool, progress metrics, or performance replay |
| [Market Data](./market-data.md) | Changing OKX instruments, candlestick fetching, or cache behavior |
| [Instrument Scan](./coin-scan.md) | Adding or changing the 选品 scan endpoint, heat snapshot, or box-braces API |
| [Market Heat](./market-heat.md) | Adding or changing the 市场热度 endpoint, service, or tier rules |
| [Capital Flow](./capital-flow.md) | Adding or changing the 交易复盘 资金面 title-row badge, provider feeds, or 7D/30D tier rules |

## Scope

The server layer runs inside the Vite dev server through `tradingReviewApiPlugin` in `src/server/app-plugin.ts`. It is a local review tool backend, not a deployed multi-user service.

It owns:

- Loading the read-only Source Workbook.
- Persisting Review Store, Candlestick Cache, and Chart Drawings in local SQLite.
- Fetching OKX public market data.
- Returning JSON payloads consumed by React.

It should reuse domain contracts from `src/domain` and keep UI rendering concerns out of `src/server`.

Two server modules are pure derivations rather than services — keep them that way so they stay testable without SQLite or HTTP: `src/server/paper-rounds.ts` (`buildPaperRoundLibrary(sessions, reviews, filters)`, the 模拟单库 derivation) and the domain `paper-round.ts` helpers it composes.
