import type { Request, Response } from "express";

type CallPythonFn = (method: string, targetPath: string, payload?: unknown, timeoutMs?: number) => Promise<{ status: number; data: any }>;

interface BarPoint {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  price: number;
  volume: number;
  vwap?: number;
  ema20?: number;
  ema50?: number;
  bbUpper?: number;
  bbLower?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function roundPrice(v: number, spot: number): number {
  const decimals = spot < 1 ? 4 : spot < 5 ? 3 : 2;
  return Number(v.toFixed(decimals));
}

function computeBarTechnicals(bars: BarPoint[]): BarPoint[] {
  if (bars.length === 0) return bars;
  let ema20 = bars[0].close;
  let ema50 = bars[0].close;
  const k20 = 2 / 21;
  const k50 = 2 / 51;

  return bars.map((b, idx) => {
    const p = b.close;
    ema20 = p * k20 + ema20 * (1 - k20);
    ema50 = p * k50 + ema50 * (1 - k50);

    const winStart = Math.max(0, idx - 19);
    const slice = bars.slice(winStart, idx + 1);
    const mean = slice.reduce((acc, x) => acc + x.close, 0) / slice.length;
    const variance =
      slice.reduce((acc, x) => acc + Math.pow(x.close - mean, 2), 0) / Math.max(1, slice.length);
    const std = Math.sqrt(variance);

    return {
      ...b,
      ema20: Number(ema20.toFixed(4)),
      ema50: Number(ema50.toFixed(4)),
      bbUpper: Number((mean + 2 * std).toFixed(4)),
      bbLower: Number(Math.max(0.0001, mean - 2 * std).toFixed(4)),
    };
  });
}

function computeRealizedQuantMetrics(bars: BarPoint[], spot: number) {
  const closes = bars.map((b) => b.close).filter((c) => Number.isFinite(c) && c > 0);
  if (closes.length < 5) {
    return {
      realizedVolAnnual: 0.28,
      ewmaVolAnnual: 0.28,
      annualDrift: 0.06,
      rsi14: 50,
      atrPct: 1.8,
      ema20: spot,
      ema50: spot,
      trendBias: 0,
      barCount: closes.length,
    };
  }

  const logReturns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const r = Math.log(closes[i] / closes[i - 1]);
    if (Number.isFinite(r)) {
      logReturns.push(clamp(r, -0.22, 0.22)); // Winsorize single-day extreme outliers
    }
  }

  const meanDaily = logReturns.reduce((a, b) => a + b, 0) / Math.max(1, logReturns.length);
  const variance =
    logReturns.reduce((acc, r) => acc + Math.pow(r - meanDaily, 2), 0) /
    Math.max(1, logReturns.length - 1);
  const realizedVolAnnual = clamp(Math.sqrt(variance * 252), 0.08, 1.45);

  // RiskMetrics EWMA (lambda = 0.94) gives higher sensitivity to recent volatility clusters
  const lambda = 0.94;
  let ewmaVar = variance;
  for (const r of logReturns) {
    ewmaVar = lambda * ewmaVar + (1 - lambda) * r * r;
  }
  const ewmaVolAnnual = clamp(Math.sqrt(ewmaVar * 252), 0.08, 1.55);

  // RSI-14
  const rsiSlice = logReturns.slice(-14);
  let gains = 0;
  let losses = 0;
  for (const r of rsiSlice) {
    if (r >= 0) gains += r;
    else losses += Math.abs(r);
  }
  const avgGain = gains / Math.max(1, rsiSlice.length);
  const avgLoss = losses / Math.max(1, rsiSlice.length);
  const rs = avgLoss === 0 ? 10 : avgGain / avgLoss;
  const rsi14 = Number((100 - 100 / (1 + rs)).toFixed(1));

  // ATR-14 %
  const recentBars = bars.slice(-15);
  let trSum = 0;
  let trCount = 0;
  for (let i = 1; i < recentBars.length; i++) {
    const cur = recentBars[i];
    const prevC = recentBars[i - 1].close;
    const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prevC), Math.abs(cur.low - prevC));
    if (Number.isFinite(tr) && tr >= 0) {
      trSum += tr;
      trCount++;
    }
  }
  const atrPct = trCount > 0 ? clamp(((trSum / trCount) / Math.max(0.01, spot)) * 100, 0.25, 18.0) : 1.8;

  // Technical EMA20 / EMA50 from computed bars
  const enriched = computeBarTechnicals(bars);
  const latest = enriched[enriched.length - 1];
  const ema20 = latest.ema20 || spot;
  const ema50 = latest.ema50 || spot;
  const trendBias = clamp((ema20 - ema50) / Math.max(0.01, ema50), -0.25, 0.25);

  // James-Stein shrunk realized drift so extreme short runs don't project unrealistic targets
  const rawAnnualDrift = meanDaily * 252;
  const shrunkDrift = rawAnnualDrift * 0.35 + trendBias * 0.5;

  return {
    realizedVolAnnual,
    ewmaVolAnnual,
    annualDrift: clamp(shrunkDrift, -0.35, 0.42),
    rsi14,
    atrPct: Number(atrPct.toFixed(2)),
    ema20: roundPrice(ema20, spot),
    ema50: roundPrice(ema50, spot),
    trendBias,
    barCount: closes.length,
  };
}

function createMulberry32(seed: number) {
  let t = seed >>> 0;
  return function () {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleStandardNormal(rand: () => number): number {
  const u1 = Math.max(1e-7, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function addTradingDaysLabel(startDate: Date, tradingDaysAhead: number): string {
  const d = new Date(startDate);
  let added = 0;
  while (added < tradingDaysAhead) {
    d.setDate(d.getDate() + 1);
    const day = d.getDay();
    if (day !== 0 && day !== 6) added++;
  }
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function simulateTerminalPrices(params: {
  spot: number;
  annualDrift: number;
  annualVol: number;
  daysAhead: number;
  numSimulations: number;
  seed: number;
  recordSlices?: boolean;
}) {
  const { spot, annualDrift, annualVol, daysAhead, numSimulations, seed, recordSlices = false } = params;
  const dt = 1 / 252;
  const dailyDrift = (annualDrift - 0.5 * annualVol * annualVol) * dt;
  const dailySigma = annualVol * Math.sqrt(dt);
  const rand = createMulberry32(seed);

  const daySlices: number[][] = recordSlices ? Array.from({ length: daysAhead }, () => []) : [];
  const samplePaths: number[][] = [];
  const terminals: number[] = [];

  // Antithetic variates variance reduction: pair +z and -z shocks on each path pair
  const pairCount = Math.ceil(numSimulations / 2);
  for (let p = 0; p < pairCount; p++) {
    let pricePos = spot;
    let priceNeg = spot;
    let volPos = 1.0;
    let volNeg = 1.0;
    const pathPos: number[] = [];
    const pathNeg: number[] = [];
    const wantNeg = terminals.length + 1 < numSimulations || p * 2 + 1 < numSimulations;

    for (let d = 0; d < daysAhead; d++) {
      const z = sampleStandardNormal(rand);
      const shockPos = Math.abs(z) > 2.2 ? z * 1.12 : z;
      const shockNeg = -shockPos;
      volPos = clamp(0.85 * volPos + 0.15 * (0.7 + 0.3 * Math.abs(z)), 0.72, 1.48);
      volNeg = clamp(0.85 * volNeg + 0.15 * (0.7 + 0.3 * Math.abs(z)), 0.72, 1.48);
      pricePos = pricePos * Math.exp(dailyDrift + dailySigma * volPos * shockPos);
      priceNeg = priceNeg * Math.exp(dailyDrift + dailySigma * volNeg * shockNeg);
      const rPos = roundPrice(pricePos, spot);
      const rNeg = roundPrice(priceNeg, spot);
      if (recordSlices) {
        daySlices[d].push(rPos);
        if (wantNeg) daySlices[d].push(rNeg);
      }
      if (recordSlices && p < 6) {
        pathPos.push(rPos);
        if (wantNeg) pathNeg.push(rNeg);
      }
    }

    terminals.push(roundPrice(pricePos, spot));
    if (terminals.length < numSimulations) {
      terminals.push(roundPrice(priceNeg, spot));
    }
    if (recordSlices && p < 6) {
      samplePaths.push(pathPos);
      if (samplePaths.length < 12 && pathNeg.length > 0) samplePaths.push(pathNeg);
    }
  }

  return { terminals, daySlices, samplePaths };
}

function runCalibratedMonteCarlo(params: {
  ticker: string;
  spot: number;
  annualDrift: number;
  annualVol: number;
  daysAhead?: number;
  numSimulations?: number;
  barCount?: number;
}) {
  const { ticker, spot, annualDrift, annualVol, daysAhead = 30, numSimulations = 1000, barCount = 0 } = params;
  if (!Number.isFinite(spot) || spot <= 0) {
    throw new Error(`Invalid Monte Carlo spot price for ${ticker}: ${spot}`);
  }
  const safeDrift = Number.isFinite(annualDrift) ? clamp(annualDrift, -0.8, 0.8) : 0;
  const safeVol = Number.isFinite(annualVol) && annualVol > 0 ? clamp(annualVol, 0.05, 2.5) : 0.25;
  const nPaths = Math.max(100, Math.min(10000, Math.round(numSimulations)));
  const nDays = Math.max(1, Math.min(365, Math.round(daysAhead)));

  // Deterministic seed anchored to ticker + calendar day (UTC) so trajectories remain stable across quick reloads
  const dayKey = new Date().toISOString().slice(0, 10);
  let seed = 2166136261;
  for (const ch of `${ticker}:${dayKey}`) {
    seed ^= ch.charCodeAt(0);
    seed = Math.imul(seed, 16777619);
  }
  const now = new Date();
  const { terminals, daySlices, samplePaths } = simulateTerminalPrices({
    spot,
    annualDrift: safeDrift,
    annualVol: safeVol,
    daysAhead: nDays,
    numSimulations: nPaths,
    seed,
    recordSlices: true,
  });

  const percentileFan = [
    {
      day: 0,
      date: "Today",
      spot: roundPrice(spot, spot),
      p5: roundPrice(spot, spot),
      p25: roundPrice(spot, spot),
      p50: roundPrice(spot, spot),
      p75: roundPrice(spot, spot),
      p95: roundPrice(spot, spot),
    },
    ...daySlices.map((vals, idx) => {
      const sorted = [...vals].sort((a, b) => a - b);
      return {
        day: idx + 1,
        date: addTradingDaysLabel(now, idx + 1),
        spot: roundPrice(spot, spot),
        p5: roundPrice(quantile(sorted, 0.05), spot),
        p25: roundPrice(quantile(sorted, 0.25), spot),
        p50: roundPrice(quantile(sorted, 0.50), spot),
        p75: roundPrice(quantile(sorted, 0.75), spot),
        p95: roundPrice(quantile(sorted, 0.95), spot),
      };
    }),
  ];

  const finalSorted = [...terminals].sort((a, b) => a - b);
  const meanPrice = finalSorted.reduce((a, b) => a + b, 0) / finalSorted.length;
  const variance = finalSorted.reduce((acc, p) => acc + (p - meanPrice) ** 2, 0) / Math.max(1, finalSorted.length - 1);
  const mcStdErrorMean = Math.sqrt(Math.max(0, variance)) / Math.sqrt(finalSorted.length);
  const mcStdErrorMedian = 1.253314 * mcStdErrorMean;
  const relSePct = (mcStdErrorMean / Math.max(0.0001, meanPrice)) * 100;

  const medianTarget = roundPrice(quantile(finalSorted, 0.50), spot);
  const targetHigh = roundPrice(quantile(finalSorted, 0.95), spot);
  const targetLow = roundPrice(quantile(finalSorted, 0.05), spot);
  const profitCount = finalSorted.filter((p) => p > spot).length;
  const lossCount = finalSorted.filter((p) => p < spot).length;
  const probProfitPct = Number(((profitCount / finalSorted.length) * 100).toFixed(1));
  const probLossPct = Number(((lossCount / finalSorted.length) * 100).toFixed(1));

  const probGain10Pct = Number(
    ((finalSorted.filter((p) => p >= spot * 1.1).length / finalSorted.length) * 100).toFixed(1)
  );
  const probLoss10Pct = Number(
    ((finalSorted.filter((p) => p <= spot * 0.9).length / finalSorted.length) * 100).toFixed(1)
  );
  const p25Final = roundPrice(quantile(finalSorted, 0.25), spot);
  const p75Final = roundPrice(quantile(finalSorted, 0.75), spot);

  const returnPcts = finalSorted.map((p) => ((p - spot) / Math.max(0.0001, spot)) * 100);
  const tailCut = Math.max(1, Math.floor(returnPcts.length * 0.05));
  const var95Pct = Number(quantile(returnPcts, 0.05).toFixed(2));
  const cvar95Pct = Number(
    (returnPcts.slice(0, tailCut).reduce((a, b) => a + b, 0) / tailCut).toFixed(2)
  );
  const expectedShortfall95Pct = Number(Math.max(0, -cvar95Pct).toFixed(2));

  // Sensitivity analysis across volatility and drift perturbations
  const sensPaths = Math.min(400, nPaths);
  const sensSpecs = [
    { scenario: "Vol -25%", drift: safeDrift, vol: Math.max(0.05, safeVol * 0.75) },
    { scenario: "Base", drift: safeDrift, vol: safeVol },
    { scenario: "Vol +25%", drift: safeDrift, vol: Math.min(2.5, safeVol * 1.25) },
    { scenario: "Drift -5%", drift: clamp(safeDrift - 0.05, -0.8, 0.8), vol: safeVol },
    { scenario: "Drift +5%", drift: clamp(safeDrift + 0.05, -0.8, 0.8), vol: safeVol },
  ];
  const sensitivity = sensSpecs.map((spec) => {
    const res = simulateTerminalPrices({
      spot,
      annualDrift: spec.drift,
      annualVol: spec.vol,
      daysAhead: nDays,
      numSimulations: sensPaths,
      seed,
      recordSlices: false,
    });
    const sSorted = [...res.terminals].sort((a, b) => a - b);
    return {
      scenario: spec.scenario,
      annualDriftPct: Number((spec.drift * 100).toFixed(2)),
      annualVolPct: Number((spec.vol * 100).toFixed(2)),
      p5: roundPrice(quantile(sSorted, 0.05), spot),
      p50: roundPrice(quantile(sSorted, 0.50), spot),
      p95: roundPrice(quantile(sSorted, 0.95), spot),
      probLossPct: Number(((sSorted.filter((p) => p < spot).length / sSorted.length) * 100).toFixed(1)),
    };
  });

  return {
    dataMode: "SIMULATION",
    varianceReduction: "Antithetic Variates + Mild Fat-Tail Shock",
    insufficientHistory: barCount > 0 && barCount < 20,
    historyBarsUsed: barCount,
    mcSeed: seed >>> 0,
    paths: nPaths,
    daysAhead: nDays,
    horizonDays: nDays,
    expectedPriceMedian: medianTarget,
    expectedReturnPct: Number((((medianTarget - spot) / Math.max(0.0001, spot)) * 100).toFixed(2)),
    probProfitPct,
    probLossPct,
    probAboveSpot: probProfitPct,
    probGain10Pct,
    probLoss10Pct,
    varConfidencePct: 95,
    varMethod: "SIMULATED_TERMINAL_QUANTILE_ANTITHETIC",
    var95Pct,
    cvar95Pct,
    expectedShortfall95Pct,
    convergence: {
      meanPrice: roundPrice(meanPrice, spot),
      mcStdErrorMean: Number(mcStdErrorMean.toFixed(4)),
      mcStdErrorMedian: Number(mcStdErrorMedian.toFixed(4)),
      relativeStdErrorPct: Number(relSePct.toFixed(4)),
      converged: relSePct < 2.0,
    },
    sensitivity,
    targetHigh95: targetHigh,
    targetLow95: targetLow,
    percentiles: {
      p5: targetLow,
      p25: p25Final,
      p50: medianTarget,
      p75: p75Final,
      p95: targetHigh,
    },
    timeline: Array.from({ length: nDays }, (_, i) => i + 1),
    percentileFan,
    samplePaths,
  };
}

/**
 * Free-Feed Live Data Package (/api/stock/live-data/:ticker)
 * No brokerage connection is used.
 */
export async function handleMarketLiveData(
  req: Request,
  res: Response,
  callPythonJson: CallPythonFn
) {
  const ticker = String(req.params.ticker || "NVDA").trim().toUpperCase().slice(0, 16);

  const pyRes = await callPythonJson("GET", `/api/stock/live-data/${encodeURIComponent(ticker)}`).catch(() => ({
    status: 502,
    data: null,
  }));

  const pyData = pyRes.status < 400 ? pyRes.data : null;

  if (!pyData) {
    return res.status(502).json({
      success: false,
      ticker,
      dataMode: "UNAVAILABLE",
      error: "Free market data feeds temporarily unavailable.",
    });
  }

  const pyQuote = pyData?.quote || {};
  const liveSpot = Number(pyQuote.currentPrice || 0);

  let baseBars: BarPoint[] = [];
  if (Array.isArray(pyData?.bars) && pyData.bars.length > 0) {
    baseBars = pyData.bars.map((b: any) => ({
      date: String(b.date).split("T")[0],
      open: Number(b.open ?? b.close ?? b.price),
      high: Number(b.high ?? b.close ?? b.price),
      low: Number(b.low ?? b.close ?? b.price),
      close: Number(b.close ?? b.price),
      price: Number(b.price ?? b.close),
      volume: Number(b.volume || 0),
    }));
  }

  if (baseBars.length > 0 && liveSpot > 0) {
    const last = baseBars[baseBars.length - 1];
    baseBars[baseBars.length - 1] = {
      ...last,
      price: liveSpot,
      close: liveSpot,
      high: Math.max(last.high, liveSpot),
      low: Math.min(last.low > 0 ? last.low : liveSpot, liveSpot),
    };
  }

  const enrichedBars = computeBarTechnicals(baseBars);
  const liveDataAvailable = liveSpot > 0 && pyQuote.isLive !== false && pyQuote.dataMode !== "UNAVAILABLE";
  const rawMode = String(pyQuote.dataMode || "").toUpperCase();
  const dataMode = liveDataAvailable
    ? (["LIVE", "CACHED", "STALE", "DELAYED"].includes(rawMode)
        ? rawMode
        : (pyQuote.isCached ? "CACHED" : (pyQuote.isStale ? "STALE" : "LIVE")))
    : "UNAVAILABLE";

  return res.json({
    ticker,
    dataMode,
    quote: {
      ticker,
      currentPrice: liveSpot,
      change: Number(pyQuote.change || 0),
      changePercent: Number(pyQuote.changePercent || 0),
      companyName: pyQuote.companyName || `${ticker}`,
      volume: Number(pyQuote.volume || 0),
      high: Number(pyQuote.high || liveSpot),
      low: Number(pyQuote.low || liveSpot),
      previousClose: Number(pyQuote.previousClose || liveSpot),
      bid: 0,
      ask: 0,
      spreadBps: 0,
      vwap: liveSpot,
      source: pyQuote.source || "Free Multi-Source Consensus",
      timestamp: pyQuote.quoteTimestampUtc || pyQuote.timestamp || new Date().toISOString(),
      quoteTimestampUtc: pyQuote.quoteTimestampUtc || pyQuote.timestamp || null,
      exchangeTimezone: pyQuote.exchangeTimezone || "UTC",
      marketState: pyQuote.marketState || "UNKNOWN",
      dataAgeSec: typeof pyQuote.dataAgeSec === "number" ? pyQuote.dataAgeSec : null,
      isCached: Boolean(pyQuote.isCached),
      cacheAgeSec: Number(pyQuote.cacheAgeSec || 0),
      isStale: Boolean(pyQuote.isStale),
      staleReason: pyQuote.staleReason || null,
      adjustedLabel: pyQuote.adjustedLabel || "UNADJUSTED_SPOT",
      currency: pyQuote.currency || (ticker.endsWith(".L") ? "GBp" : "USD"),
      exchange: pyQuote.exchange || "",
      isLive: liveDataAvailable,
      dataMode,
    },
    bars: enrichedBars,
    historyAvailable: enrichedBars.length > 0,
    isLiveMarketData: liveDataAvailable && enrichedBars.length > 0,
    exchangeTimestamp: pyQuote.quoteTimestampUtc || pyData?.exchangeTimestamp || new Date().toISOString(),
  });
}

/**
 * Free-Feed Continuous Correction (/api/stock/continuous-correction/:ticker)
 */
export async function handleMarketCorrection(
  req: Request,
  res: Response,
  callPythonJson: CallPythonFn
) {
  const ticker = String(req.params.ticker || "NVDA").trim().toUpperCase().slice(0, 16);

  const pyRes = await callPythonJson("GET", `/api/stock/continuous-correction/${encodeURIComponent(ticker)}`).catch(() => ({
    status: 502,
    data: null,
  }));

  const pyReport = pyRes.status < 400 ? pyRes.data : null;

  if (!pyReport) {
    return res.status(502).json({ success: false, ticker, error: "Calibration feeds unavailable." });
  }

  return res.json(pyReport);
}

/**
 * Unified Global Fuzzy Logic + Monte Carlo Forward Projection (/api/stock/projection/:ticker)
 * Delegates to the Python backend forecasting engine so /api/stock/projection and /api/forecast
 * share one calibrated source of truth. No brokerage connection; outputs are SIMULATION only.
 */
export async function handleMarketProjection(
  req: Request,
  res: Response,
  callPythonJson: CallPythonFn
) {
  const rawTicker = String(req.params.ticker || req.query.ticker || "NVDA")
    .trim()
    .toUpperCase()
    .slice(0, 40);

  // Reject malformed / XSS-like inputs immediately without attempting lookup or substitution
  if (!rawTicker || rawTicker.length > 40 || !/^[A-Za-z0-9.\-=^ ]+$/.test(rawTicker)) {
    return res.status(400).json({
      success: false,
      ticker: "",
      dataMode: "UNAVAILABLE",
      isLive: false,
      error: "Invalid ticker format.",
    });
  }

  const rawDays = Number(req.query.days ?? req.query.daysAhead ?? 30);
  const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(365, Math.round(rawDays))) : 30;
  const rawSims = Number(req.query.simulations ?? req.query.paths ?? 1000);
  const simulations = Number.isFinite(rawSims) ? Math.max(100, Math.min(5000, Math.round(rawSims))) : 1000;
  const rawRange = String(req.query.range || "6mo").trim().toLowerCase();
  const allowedRanges = new Set(["1mo", "3mo", "6mo", "1y", "2y", "5y"]);
  const range = allowedRanges.has(rawRange) ? rawRange : "6mo";

  const qs = new URLSearchParams({
    days: String(days),
    simulations: String(simulations),
    range,
    context: "true",
  });

  if (req.query.seed !== undefined && req.query.seed !== "") {
    const parsedSeed = Number(req.query.seed);
    if (Number.isFinite(parsedSeed) && parsedSeed >= 0) {
      qs.set("seed", String(Math.floor(parsedSeed)));
    }
  }

  const pyRes = await callPythonJson(
    "GET",
    `/api/forecast/${encodeURIComponent(rawTicker)}?${qs.toString()}`,
    undefined,
    35000
  ).catch(() => ({
    status: 503,
    data: {
      success: false,
      ticker: rawTicker,
      dataMode: "UNAVAILABLE",
      isLive: false,
      error: `Forecasting engine temporarily unavailable for ${rawTicker}. No mock or previous-ticker price was substituted.`,
    },
  }));

  return res.status(pyRes.status || 503).json(pyRes.data);
}
