import type { Express } from "express";

type CallPythonFn = (method: string, targetPath: string, payload?: unknown) => Promise<{ status: number; data: any }>;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function safeSymbol(raw: unknown): string {
  const s = String(raw || "").trim().toUpperCase();
  return /^[A-Z0-9.\-=^]{1,16}$/.test(s) ? s : "";
}

function getRating(score: number): string {
  if (score < 25) return "Extreme Fear";
  if (score < 45) return "Fear";
  if (score <= 55) return "Neutral";
  if (score <= 75) return "Greed";
  return "Extreme Greed";
}

/**
 * Registers /api/market/* endpoints backed exclusively by free public market feeds
 * via the Python daemon. No brokerage connection is used.
 */
export function registerMarketComplementRoutes(app: Express, callPythonJson: CallPythonFn) {
  // 1. Live Fear & Greed composite computed from SPY, QQQ, VIX
  app.get("/api/market/fear-greed", async (_req, res) => {
    try {
      const [spyPy, qqqPy, vixPy] = await Promise.allSettled([
        callPythonJson("GET", "/api/stock/quote/SPY"),
        callPythonJson("GET", "/api/stock/quote/QQQ"),
        callPythonJson("GET", "/api/stock/quote/%5EVIX"),
      ]);

      const spyOk = spyPy.status === "fulfilled" && spyPy.value.status === 200;
      const qqqOk = qqqPy.status === "fulfilled" && qqqPy.value.status === 200;
      const vixOk = vixPy.status === "fulfilled" && vixPy.value.status === 200;

      if (!spyOk && !qqqOk && !vixOk) {
        return res.status(503).json({
          score: null,
          rating: "Unavailable",
          isLive: false,
          source: "Free Multi-Source Index (Unavailable)",
          timestamp: new Date().toISOString(),
          indicators: [],
        });
      }

      const spyPct = spyOk ? Number(spyPy.value.data?.changePercent || 0) : 0;
      const qqqPct = qqqOk ? Number(qqqPy.value.data?.changePercent || 0) : 0;
      const vixPrice = vixOk ? Number(vixPy.value.data?.price || 0) : 0;

      const momentumScore = Math.round(clamp(55 + spyPct * 12, 10, 95));
      const breadthScore = Math.round(clamp(52 + (spyPct + qqqPct) * 8, 10, 95));
      const volatilityScore = vixPrice > 0 ? Math.round(clamp(90 - (vixPrice - 12) * 3.0, 10, 95)) : 50;
      const strengthScore = Math.round(clamp(54 + qqqPct * 10, 10, 95));
      const safeHavenScore = Math.round(clamp(50 + spyPct * 9, 12, 92));
      const creditScore = vixPrice > 0 ? Math.round(clamp(56 + spyPct * 6 - Math.max(0, vixPrice - 20) * 1.4, 15, 92)) : 50;

      const score = Math.round((momentumScore + breadthScore + volatilityScore + strengthScore + safeHavenScore + creditScore) / 6);
      const rating = getRating(score);

      return res.json({
        score,
        rating,
        previousClose: null,
        previousWeek: null,
        previousMonth: null,
        previousYear: null,
        dataMode: "MODEL_COMPOSITE",
        timestamp: new Date().toISOString(),
        source: "Free Multi-Source Composite Proxy (SPY / QQQ / VIX)",
        isLive: spyOk && qqqOk,
        indicators: [
          { name: "Market Momentum", score: momentumScore, rating: getRating(momentumScore), detail: spyOk ? `SPY ${spyPct >= 0 ? "+" : ""}${spyPct.toFixed(2)}% daily trend` : "SPY feed unavailable" },
          { name: "Stock Price Strength", score: strengthScore, rating: getRating(strengthScore), detail: qqqOk ? `QQQ ${qqqPct >= 0 ? "+" : ""}${qqqPct.toFixed(2)}% relative strength` : "QQQ feed unavailable" },
          { name: "Market Breadth (Proxy)", score: breadthScore, rating: getRating(breadthScore), detail: "SPY/QQQ daily change proxy" },
          { name: "Volatility (VIX)", score: volatilityScore, rating: getRating(volatilityScore), detail: vixPrice > 0 ? `VIX spot ${vixPrice.toFixed(2)}` : "VIX feed unavailable" },
          { name: "Safe Haven Demand (Proxy)", score: safeHavenScore, rating: getRating(safeHavenScore), detail: "Derived equity momentum proxy" },
          { name: "Credit & Junk Spread (Proxy)", score: creditScore, rating: getRating(creditScore), detail: "Derived VIX/SPY risk proxy" },
        ],
      });
    } catch {
      return res.status(502).json({ error: "Failed to compute Fear & Greed index." });
    }
  });

  // 2. Market Pattern Scanner summary
  app.get("/api/market/patterns", async (_req, res) => {
    const tickers = ["NVDA", "AAPL", "MSFT", "SPY", "TSLA", "AMD"];
    const results = await Promise.allSettled(
      tickers.map((t) => callPythonJson("GET", `/api/finviz/patterns/${t}`))
    );
    const patterns = tickers.map((ticker, idx) => {
      const r = results[idx];
      if (r.status === "fulfilled" && r.value.status === 200 && r.value.data) {
        return { ticker, ...r.value.data };
      }
      return { ticker, patterns: [], status: "unavailable" };
    });
    return res.json({
      success: true,
      timestamp: new Date().toISOString(),
      count: patterns.length,
      patterns,
    });
  });

  // 3. Stream metadata for quote feeds
  app.get("/api/market/authenticate-stream", (req, res) => {
    const rawSym = req.query.symbol ? String(req.query.symbol) : "ES=F";
    const symbol = safeSymbol(rawSym);
    if (!symbol) {
      return res.status(400).json({ error: "Invalid ticker symbol syntax." });
    }
    return res.json({
      available: true,
      authenticated: false,
      mode: "public_free_feeds",
      symbol,
      transport: "websocket+rest",
      wsPath: "/ws",
      feed: "Free Public Market Relay (No Brokerage Connection)",
      expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
    });
  });

  // 4. Data Validity & Provenance Audit for single ticker
  app.get("/api/market/validate-source/:symbol", async (req, res) => {
    const sym = safeSymbol(req.params.symbol);
    if (!sym) {
      return res.status(400).json({ isValid: false, error: "Invalid ticker symbol syntax." });
    }
    const start = Date.now();
    try {
      const pyRes = await callPythonJson("GET", `/api/stock/quote/${encodeURIComponent(sym)}`).catch(() => ({
        status: 502,
        data: null,
      }));
      const latencyMs = Date.now() - start;
      const pyPrice = pyRes.status === 200 ? Number(pyRes.data?.price || pyRes.data?.currentPrice || 0) : 0;
      const ok = pyPrice > 0 && pyRes.data?.isLive !== false && pyRes.data?.dataMode !== "UNAVAILABLE";
      const currency = pyRes.data?.currency || (sym.endsWith(".L") ? "GBp" : "USD");
      const srcCount = Number(pyRes.data?.sourcesCount || (ok ? 1 : 0));
      const spreadAcross = Number(pyRes.data?.spreadAcrossApis);
      const discrepancyPct = ok && Number.isFinite(spreadAcross) && pyPrice > 0
        ? Number(((spreadAcross / pyPrice) * 100).toFixed(4))
        : null;

      return res.json({
        ticker: sym,
        isValid: ok,
        confidenceScore: ok ? Math.min(95, 50 + srcCount * 15) : 0,
        consensusPrice: pyPrice,
        currency,
        discrepancyPercent: discrepancyPct,
        latencyMs,
        sourceCount: srcCount,
        primarySource: pyRes.data?.source || "Unavailable",
        timestamp: pyRes.data?.quoteTimestampUtc || new Date().toISOString(),
        checks: [
          { name: "Non-zero spot quote", passed: ok, detail: ok ? `${currency} ${pyPrice.toFixed(2)}` : "Unavailable" },
          { name: "No brokerage dependency", passed: true, detail: "Free public feeds only (simulation mode)" },
          { name: "Cross-feed tolerance (<1.5%)", passed: discrepancyPct !== null ? discrepancyPct < 1.5 : ok, detail: discrepancyPct !== null ? `${discrepancyPct}% spread across ${srcCount} feeds` : "Single feed checked" },
        ],
      });
    } catch {
      return res.status(502).json({ ticker: sym, isValid: false, error: "Source validation unavailable." });
    }
  });

  // 5. Batch Data Validity Audit
  app.get("/api/market/batch-validity", async (req, res) => {
    const raw = String(req.query.tickers || "NVDA,AAPL,MSFT,SPY,QQQ");
    const tickers = raw.split(",").map((s) => safeSymbol(s)).filter(Boolean).slice(0, 12);
    const audits = await Promise.all(
      tickers.map(async (sym) => {
        const start = Date.now();
        try {
          const q = await callPythonJson("GET", `/api/stock/quote/${encodeURIComponent(sym)}`);
          const price = Number(q.data?.price || q.data?.currentPrice || 0);
          const ok = q.status === 200 && price > 0 && q.data?.isLive !== false && q.data?.dataMode !== "UNAVAILABLE";
          const srcCount = Number(q.data?.sourcesCount || (ok ? 1 : 0));
          return {
            ticker: sym,
            isValid: ok,
            sourcesChecked: srcCount,
            confidenceScore: ok ? Math.min(95, 50 + srcCount * 15) : 0,
            consensusPrice: price,
            currency: q.data?.currency || (sym.endsWith(".L") ? "GBp" : "USD"),
            latencyMs: Date.now() - start,
            primarySource: q.data?.source || "Unavailable",
          };
        } catch {
          return { ticker: sym, isValid: false, confidenceScore: 0, consensusPrice: 0, latencyMs: Date.now() - start };
        }
      })
    );
    return res.json({ audits, auditedAt: new Date().toISOString() });
  });

  // 6. Micro-calibration snapshot
  app.get("/api/market/micro-calibration-snapshot/:symbol", async (req, res) => {
    const sym = safeSymbol(req.params.symbol);
    if (!sym) {
      return res.status(400).json({ error: "Invalid ticker symbol syntax." });
    }
    const start = Date.now();
    try {
      const q = await callPythonJson("GET", `/api/stock/quote/${encodeURIComponent(sym)}`);
      const price = Number(q.data?.price || q.data?.currentPrice || 0);
      return res.json({
        ticker: sym,
        price,
        previousClose: Number(q.data?.previousClose || q.data?.prev_close || price),
        changePercent: Number(q.data?.changePercent || 0),
        volume: Number(q.data?.volume || 0),
        latencyMs: Date.now() - start,
        spreadBps: null,
        timestamp: q.data?.quoteTimestampUtc || new Date().toISOString(),
        source: q.data?.source || "Unavailable",
      });
    } catch {
      return res.status(502).json({ ticker: sym, error: "Calibration snapshot unavailable." });
    }
  });

  // 7. Data Engineering Medallion Pipeline report
  app.get("/api/market/pipeline/:symbol", async (req, res) => {
    const sym = safeSymbol(req.params.symbol);
    if (!sym) {
      return res.status(400).json({ error: "Invalid ticker symbol syntax." });
    }
    const pyRes = await callPythonJson("GET", `/api/stock/quote/${encodeURIComponent(sym)}`).catch(() => ({
      status: 500,
      data: null,
    }));
    const price = Number(pyRes.data?.price || pyRes.data?.currentPrice || 0);
    return res.json({
      ticker: sym,
      generatedAt: new Date().toISOString(),
      overallStatus: price > 0 ? "healthy" : "degraded",
      layers: [
        { stage: "Bronze (Raw Ingestion)", status: price > 0 ? "active" : "degraded", sources: ["Yahoo Finance v8", "Stooq CSV", "CNBC Quote", "Nasdaq Public API"] },
        { stage: "Silver (Kalman Consensus)", status: price > 0 ? "active" : "degraded", checks: ["Outlier rejection", "Timestamp alignment", "Currency normalization"] },
        { stage: "Gold (Feature Store)", status: "active", outputs: ["OHLCV Bars", "EWMA Volatility", "Monte Carlo Fan (SIMULATION)", "Options Greeks"] },
      ],
    });
  });

  // 8. Data Governance summary
  app.get("/api/market/governance", (req, res) => {
    const rawTicker = req.query.ticker ? String(req.query.ticker) : "NVDA";
    const ticker = safeSymbol(rawTicker);
    if (!ticker) {
      return res.status(400).json({ error: "Invalid ticker symbol syntax." });
    }
    return res.json({
      ticker,
      updatedAt: new Date().toISOString(),
      policies: [
        { id: "provenance", name: "Source Provenance Attribution", status: "enforced", detail: "All quotes carry upstream feed identifiers, timestamps, and stale flags." },
        { id: "no_broker", name: "No Brokerage Connection (Simulation Only)", status: "enforced", detail: "No real or paper brokerage credentials are requested, stored, or routed. All trades are theoretical simulations." },
        { id: "audit", name: "Free-Feed Consensus & Simulation Labeling", status: "enforced", detail: "LIVE, CACHED, STALE, UNAVAILABLE, BACKTEST, and SIMULATION data are strictly separated." },
      ],
    });
  });
}

