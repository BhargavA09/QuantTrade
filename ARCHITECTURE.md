# Architecture Map

Concise map of the full-stack QuantLab application across frontend, Node gateway, and pure-Python quantitative engines.

## High-Level Runtime Flow

```
Browser (React SPA / Vite)
   │  REST (/api/*) & WebSocket (/ws)
   ▼
Express Gateway (backend/server.ts :3000)
   ├── Security headers, origin-validated CORS, route-scoped rate limits, 2 MB body cap
   ├── AI Analyst orchestration & Alpaca brokerage proxy routes
   └── Proxies /api/* (with exponential-backoff daemon supervision)
          ▼
Python 3 Stdlib Engine (backend/server.py :5050)
   └── Imports domain modules from /python (pure Python stdlib, zero external pip deps)
```

## Directory Layout

### `/backend` — Gateway & API Server
- `server.ts` — Express entry point, Vite dev middleware, WebSocket manager, Python daemon lifecycle with exponential backoff, graceful shutdown, and process crash guards.
- `server.py` — Multi-threaded Python HTTP server implementing market data, projections, options, backtesting, intraday scanner, outcome tracking, Bot Trader, and sandboxed script runner endpoints.
- `config/appConfig.ts` — Port, body size limits (`2mb`), trusted-origin CORS validator, and route-scoped rate limiters (`generalLimiter`, `pythonRunLimiter`, `botMutationLimiter`, `aiLimiter`, `vaultLimiter`).
- `middleware/validation.ts` — Ticker validation and JSON payload guard.
- `middleware/errorHandler.ts` — Centralized Express error handler (`headersSent` guard and masked 500 messages in production).
- `services/` — Brokerage proxy, AI analyst orchestration, broker-first projection feeds, market complement routes, and WebSocket hub.

### `/python` — Pure-Python Quantitative Engines
- `common_utils.py` — Shared stdlib helpers (`safe_float`, `safe_int`, `clamp`, `price_decimals`, UTC timestamps, HTTPS-only bounded JSON HTTP helpers).
- `market_wide_scanner.py` — Market-wide intraday setup discovery (`ALL`, `LONG`, `SHORT`, `HIDDEN_GEMS`) with dynamic discovery and ranking.
- `intraday_microstructure.py` — 5-minute VWAP, Opening Range Breakout, RSI, ATR, ET session clock, SPY/QQQ regime detection, and catalyst risk filter.
- `scan_outcome_tracker.py` — Persistent outcome logger and Bayesian calibration summary.
- `bot_trader_engine.py` — Automated paper/live strategy engine with position sizing, TP1 trim, breakeven/trailing ATR stops, sector caps, regime scaling, session guard, and EOD flatten.
- `projection_engine.py`, `options_pricing.py`, `backtest_engine.py` — Monte Carlo projections, Black-Scholes Greeks, and historical strategy backtester.
- `ledger_store.py`, `quant_brain_diagnostics.py`, `continuous_learning_engine.py`, `data_calibration_engine.py` — Trade ledger persistence, brain diagnostics, calibration, and adaptive scoring.
- `server.py` — Compatibility forwarding shim to `backend/server.py`.

### `/src` — React + TypeScript Frontend
- `services/api/` — Modular API layer re-exported through `index.ts` (including `marketWideScannerService.ts`), with `src/services/api.ts` kept as a backward-compatible facade.
- `components/ErrorBoundary.tsx` — Root React error boundary preventing full-app blank screens.
- `components/terminal/IntradaySuggestiveTradeView.tsx` — Orchestrator for intraday discovery, composed from:
  - `intraday/intradayUtils.ts` — Mode metadata, formatting helpers, and trade-plan copy builder.
  - `intraday/IntradayScanHeader.tsx` — Scan banner, telemetry strip, live SPY/QQQ regime bar, and empirical calibration panel.
  - `intraday/IntradayPickCard.tsx` — Individual trade card with entry/TP1/TP2/stop plan and expandable diagnostics.
- `components/terminal/BotTraderView.tsx` — Bot Trader configuration, live positions, orders, validation, and risk controls.
- `components/PythonCodeHub.tsx` — In-app Python module browser and allowlisted runner UI.

## Reliability & Security Safeguards
- **Origin & Header Protection**: Strict CORS allowlist, `helmet` CSP/HSTS, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` on API JSON, and `x-powered-by` disabled.
- **Traffic & Resource Caps**: Route-scoped rate limiting, `2 MB` request payload caps on both Node and Python servers, `5 MB` upstream HTTPS response cap, `10 MB` gateway upstream cap, and clamped simulation parameters (`days`, `simulations`, `volatility`, `capital`).
- **Sandboxed Execution**: `/api/python/run` enforces an explicit script allowlist, strict `os.sep` path-boundary checks, max argument count/length caps, sanitized environment, and 15-second timeout.
- **Crash Resilience**: Python daemon respawn uses exponential backoff with a clean shutdown flag, Node listens for unhandled rejections/uncaught exceptions, and `errorHandler` hides internal 500 details in production.
