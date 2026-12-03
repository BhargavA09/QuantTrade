import { blackScholesGreeks, normalCdf, normalPdf, OptionGreeks } from './quantBooksEngine';

export type OptionKind = 'call' | 'put';

export interface TVMCalibrationMetrics {
  spotPrice: number;
  realizedVol20d: number;
  realizedVol60d: number;
  ewmaVol: number;
  longRunVol: number;
  roc20Pct: number;
  roc60Pct: number;
  emaSpreadPct: number;
  rsi14: number;
  momentumScore: number; // [-1, +1]
  regimeLabel: 'Strong Bull Momentum' | 'Moderate Bull Trend' | 'Neutral / Mean-Reverting' | 'Moderate Bear Trend' | 'Strong Bear Momentum';
  suggestedSkewBeta: number;
  sampleCount: number;
}

export interface TVMOptionInputs {
  spot: number;
  strike: number;
  dte: number;                  // Days to expiration [1..365]
  riskFreeRate: number;         // e.g. 0.045
  baseVol: number;              // Implied / base volatility e.g. 0.32
  ewmaVol: number;              // Short-term realized EWMA vol e.g. 0.36
  longRunVol: number;           // Long-run equilibrium vol e.g. 0.28
  momentumScore: number;        // [-1.0 .. +1.0]
  momentumHalfLifeDays: number; // Persistence half-life in days (default 21)
  momentumWeight: number;       // [0.0 .. 1.5] 0 = Pure Risk-Neutral BSM
  volMeanReversionSpeed: number;// Kappa_v [0.5 .. 8.0]
  skewBeta: number;             // Slope of log-moneyness skew (typically -0.25 to +0.15)
  volConvexity: number;         // Smile curvature (typically 0.10 to 0.80)
  optionType: OptionKind;
}

export interface TVMOptionValuation {
  tvmPrice: number;
  bsmPrice: number;
  volOnlyPrice: number;
  intrinsicValue: number;
  tvmTimeValue: number;
  bsmTimeValue: number;
  volTermSkewContribution: number;
  momentumContribution: number;
  totalEdgeDollar: number;
  totalEdgePct: number;
  effectiveVol: number;
  termVol: number;
  adjustedDriftAnnual: number;
  momentumDecayFactor: number;
  skewnessGamma1: number;
  kurtosisExcessGamma2: number;
  probItmTVM: number;
  probItmBSM: number;
  greeks: {
    delta: number;
    gamma: number;
    theta: number; // Daily decay
    vega: number;  // Per +1% vol
    rho: number;   // Per +1% rate
    momo: number;  // Per +0.10 momentum shift
  };
  bsmGreeks: OptionGreeks;
}

export interface TVMDteCurvePoint {
  dte: number;
  tvmPrice: number;
  bsmPrice: number;
  volOnlyPrice: number;
  momentumEdge: number;
  effectiveVolPct: number;
  decayFactorPct: number;
  theta: number;
  momo: number;
}

export interface TVMSpotCurvePoint {
  spot: number;
  pctMove: number;
  activeTvmPrice: number;
  bsmPrice: number;
  bullMomentumPrice: number;
  bearMomentumPrice: number;
  expiryIntrinsic: number;
}

export interface TVMMatrixCell {
  rowKey: string;
  colKey: string;
  rowVal: number;
  colVal: number;
  tvmPrice: number;
  bsmPrice: number;
  edgeDollar: number;
  edgePct: number;
  effectiveVolPct: number;
  probItmPct: number;
}

export interface TVMStrikeChainRow {
  strike: number;
  moneynessPct: number;
  isATM: boolean;
  effectiveVolPct: number;
  bsmPrice: number;
  tvmPrice: number;
  edgeDollar: number;
  edgePct: number;
  probItmTVM: number;
  delta: number;
  theta: number;
  vega: number;
  momo: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function computeEma(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function computeRsi14(prices: number[]): number {
  if (prices.length < 3) return 50;
  const period = Math.min(14, prices.length - 1);
  let gains = 0;
  let losses = 0;
  const start = prices.length - period;
  for (let i = start; i < prices.length; i++) {
    const diff = prices[i] - prices[i - 1];
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return avgGain > 0 ? 85 : 50;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/**
 * Calibrates Time-Volatility-Momentum empirical metrics from real asset closing history.
 */
export function calibrateTVMFromHistory(
  prices: number[],
  fallbackSpot: number = 140
): TVMCalibrationMetrics {
  const clean = prices.filter((p) => Number.isFinite(p) && p > 0);
  const spotPrice = clean.length > 0 ? clean[clean.length - 1] : Math.max(1, fallbackSpot);

  if (clean.length < 10) {
    return {
      spotPrice,
      realizedVol20d: 0.30,
      realizedVol60d: 0.28,
      ewmaVol: 0.31,
      longRunVol: 0.28,
      roc20Pct: 0,
      roc60Pct: 0,
      emaSpreadPct: 0,
      rsi14: 50,
      momentumScore: 0,
      regimeLabel: 'Neutral / Mean-Reverting',
      suggestedSkewBeta: -0.14,
      sampleCount: clean.length,
    };
  }

  const logReturns: number[] = [];
  for (let i = 1; i < clean.length; i++) {
    logReturns.push(Math.log(clean[i] / clean[i - 1]));
  }

  const calcAnnualizedVol = (slice: number[]): number => {
    if (slice.length < 2) return 0.28;
    const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, slice.length - 1);
    return clamp(Math.sqrt(variance * 252), 0.06, 2.0);
  };

  const realizedVol20d = calcAnnualizedVol(logReturns.slice(-20));
  const realizedVol60d = calcAnnualizedVol(logReturns.slice(-60));
  const longRunVol = calcAnnualizedVol(logReturns);

  // RiskMetrics EWMA Volatility (lambda = 0.94)
  const lambda = 0.94;
  let ewmaVar = (longRunVol ** 2) / 252;
  for (let i = 0; i < logReturns.length; i++) {
    ewmaVar = lambda * ewmaVar + (1 - lambda) * (logReturns[i] ** 2);
  }
  const ewmaVol = clamp(Math.sqrt(ewmaVar * 252), 0.06, 2.0);

  // Multi-horizon ROC
  const idx20 = Math.max(0, clean.length - 1 - Math.min(20, clean.length - 1));
  const idx60 = Math.max(0, clean.length - 1 - Math.min(60, clean.length - 1));
  const roc20 = (spotPrice - clean[idx20]) / clean[idx20];
  const roc60 = (spotPrice - clean[idx60]) / clean[idx60];

  // EMA 12 / 26 trend spread
  const ema12 = computeEma(clean, 12);
  const ema26 = computeEma(clean, 26);
  const lastEma12 = ema12[ema12.length - 1];
  const lastEma26 = ema26[ema26.length - 1];
  const emaSpread = (lastEma12 - lastEma26) / spotPrice;

  const rsi14 = computeRsi14(clean);

  // Vol-normalized momentum z-scores
  const z20 = roc20 / (realizedVol20d * Math.sqrt(Math.min(20, clean.length - 1) / 252) || 0.05);
  const z60 = roc60 / (realizedVol60d * Math.sqrt(Math.min(60, clean.length - 1) / 252) || 0.08);
  const zEma = emaSpread / (realizedVol20d * 0.18 || 0.02);
  const rsiSignal = (rsi14 - 50) / 22;

  const rawMomentum = 0.35 * z20 + 0.25 * z60 + 0.25 * zEma + 0.15 * rsiSignal;
  const momentumScore = Number(clamp(Math.tanh(rawMomentum * 0.65), -1, 1).toFixed(3));

  let regimeLabel: TVMCalibrationMetrics['regimeLabel'] = 'Neutral / Mean-Reverting';
  if (momentumScore >= 0.45) regimeLabel = 'Strong Bull Momentum';
  else if (momentumScore >= 0.15) regimeLabel = 'Moderate Bull Trend';
  else if (momentumScore <= -0.45) regimeLabel = 'Strong Bear Momentum';
  else if (momentumScore <= -0.15) regimeLabel = 'Moderate Bear Trend';

  // Downside equity skew steepens when momentum is negative
  const suggestedSkewBeta = Number(clamp(-0.14 + 0.08 * momentumScore, -0.40, 0.15).toFixed(3));

  return {
    spotPrice,
    realizedVol20d: Number(realizedVol20d.toFixed(4)),
    realizedVol60d: Number(realizedVol60d.toFixed(4)),
    ewmaVol: Number(ewmaVol.toFixed(4)),
    longRunVol: Number(longRunVol.toFixed(4)),
    roc20Pct: Number((roc20 * 100).toFixed(2)),
    roc60Pct: Number((roc60 * 100).toFixed(2)),
    emaSpreadPct: Number((emaSpread * 100).toFixed(2)),
    rsi14: Number(rsi14.toFixed(1)),
    momentumScore,
    regimeLabel,
    suggestedSkewBeta,
    sampleCount: clean.length,
  };
}

/**
 * Core Time-Volatility-Momentum Option Price (single valuation pass, used directly & by finite-diff Greeks).
 */
function evaluateTVMCore(inputs: TVMOptionInputs): {
  price: number;
  effectiveVol: number;
  termVol: number;
  adjustedDriftAnnual: number;
  momentumDecayFactor: number;
  skewnessGamma1: number;
  kurtosisExcessGamma2: number;
  probItmTVM: number;
  intrinsicValue: number;
} {
  const S = Math.max(0.01, inputs.spot);
  const K = Math.max(0.01, inputs.strike);
  const T = clamp(inputs.dte / 365, 1 / 365, 5);
  const r = inputs.riskFreeRate;
  const kappaV = clamp(inputs.volMeanReversionSpeed, 0.2, 12);
  const M = clamp(inputs.momentumScore, -1.5, 1.5);
  const wM = clamp(inputs.momentumWeight, 0, 2);

  const intrinsicValue = inputs.optionType === 'call' ? Math.max(0, S - K) : Math.max(0, K - S);

  // 1. Volatility Term-Structure & EWMA Shock Decay
  const kappaT = Math.max(1e-4, kappaV * T);
  const volTermBlend = (1 - Math.exp(-kappaT)) / kappaT;
  const termVol = clamp(
    inputs.baseVol + (inputs.ewmaVol - inputs.longRunVol) * 0.45 * volTermBlend,
    0.04,
    2.5
  );

  // 2. Log-moneyness Skew + Momentum Wing Tilt + Smile Convexity
  const logMoneyness = Math.log(K / S);
  const effectiveSkewBeta = inputs.skewBeta - 0.06 * wM * M;
  const skewMultiplier = clamp(
    1 + effectiveSkewBeta * logMoneyness + inputs.volConvexity * logMoneyness * logMoneyness,
    0.55,
    1.85
  );
  const effectiveVol = clamp(termVol * skewMultiplier, 0.04, 2.5);

  // 3. Time-Decaying Momentum Drift Factor
  const tauM = clamp(inputs.momentumHalfLifeDays / 365, 1 / 365, 2);
  const ratioM = Math.max(1e-4, T / tauM);
  const momentumDecayFactor = (1 - Math.exp(-ratioM)) / ratioM;

  // Drift adjustment scales cleanly with vol, normalized momentum, weight, and horizon decay
  const driftSpread = wM * M * effectiveVol * 0.65 * momentumDecayFactor;
  const adjustedDriftAnnual = r + driftSpread;

  // Momentum-tilted forward spot equivalent (when wM=0 or M=0, forwardSpot === S)
  const forwardEquivalentSpot = S * Math.exp(driftSpread * T);

  const baseEval = blackScholesGreeks(
    forwardEquivalentSpot,
    K,
    T,
    r,
    effectiveVol,
    inputs.optionType
  );

  // 4. Higher-Moment Momentum Skewness & Tail Kurtosis Adjustment (Corrado-Su style)
  const sqrtDecay = Math.sqrt(momentumDecayFactor);
  const skewnessGamma1 = 0.38 * wM * M * sqrtDecay;
  const kurtosisExcessGamma2 = 0.45 * wM * Math.abs(M) * sqrtDecay;

  const sigmaSqrtT = effectiveVol * Math.sqrt(T);
  const d1 = baseEval.d1;
  const pdfD1 = normalPdf(d1);

  // Asymmetric wing effect centered around ATM forward so wing curvature responds cleanly
  const stdMoneyness = (Math.log(K / forwardEquivalentSpot)) / (sigmaSqrtT || 0.05);
  const skewImpact = skewnessGamma1 * 0.045 * stdMoneyness * forwardEquivalentSpot * sigmaSqrtT * pdfD1;
  const kurtImpact = kurtosisExcessGamma2 * 0.018 * Math.max(0, stdMoneyness * stdMoneyness - 0.5) * forwardEquivalentSpot * sigmaSqrtT * pdfD1;

  const signedSkew = inputs.optionType === 'call' ? skewImpact : -skewImpact;
  const higherMomentAdjustment = wM === 0 || M === 0 ? 0 : signedSkew + kurtImpact;

  // Enforce no-arbitrage lower bound (>= intrinsicValue) & smooth cap
  const rawPrice = baseEval.price + higherMomentAdjustment;
  const price = Math.max(intrinsicValue, rawPrice);

  const probItmTVM = inputs.optionType === 'call'
    ? clamp(normalCdf(baseEval.d2 + 0.08 * skewnessGamma1) * 100, 0.1, 99.9)
    : clamp(normalCdf(-baseEval.d2 - 0.08 * skewnessGamma1) * 100, 0.1, 99.9);

  return {
    price,
    effectiveVol,
    termVol,
    adjustedDriftAnnual,
    momentumDecayFactor,
    skewnessGamma1,
    kurtosisExcessGamma2,
    probItmTVM,
    intrinsicValue,
  };
}

/**
 * Full Time-Volatility-Momentum Option Valuation with exact finite-difference Greeks & BSM comparison.
 */
export function priceTVMOption(inputs: TVMOptionInputs): TVMOptionValuation {
  const S = Math.max(0.01, inputs.spot);
  const K = Math.max(0.01, inputs.strike);
  const T = clamp(inputs.dte / 365, 1 / 365, 5);
  const r = inputs.riskFreeRate;
  const sigma = clamp(inputs.baseVol, 0.04, 2.5);

  const core = evaluateTVMCore(inputs);
  const bsmGreeks = blackScholesGreeks(S, K, T, r, sigma, inputs.optionType);
  const volOnlyEval = evaluateTVMCore({ ...inputs, momentumWeight: 0 });

  // Central Finite-Difference Greeks under full TVM dynamics
  const dS = Math.max(0.02, S * 0.005);
  const pUp = evaluateTVMCore({ ...inputs, spot: S + dS }).price;
  const pDn = evaluateTVMCore({ ...inputs, spot: Math.max(0.01, S - dS) }).price;
  const delta = (pUp - pDn) / (2 * dS);
  const gamma = (pUp - 2 * core.price + pDn) / (dS * dS);

  // Daily Theta
  const hDays = inputs.dte > 2 ? 0.5 : 0.2;
  const pLessT = evaluateTVMCore({ ...inputs, dte: Math.max(0.25, inputs.dte - hDays) }).price;
  const theta = (pLessT - core.price) / hDays;

  // Vega (+1% baseVol)
  const dVol = 0.005;
  const pVolUp = evaluateTVMCore({ ...inputs, baseVol: sigma + dVol }).price;
  const pVolDn = evaluateTVMCore({ ...inputs, baseVol: Math.max(0.02, sigma - dVol) }).price;
  const vega = ((pVolUp - pVolDn) / (2 * dVol)) * 0.01;

  // Rho (+1% rate)
  const dR = 0.005;
  const pRUp = evaluateTVMCore({ ...inputs, riskFreeRate: r + dR }).price;
  const pRDn = evaluateTVMCore({ ...inputs, riskFreeRate: r - dR }).price;
  const rho = ((pRUp - pRDn) / (2 * dR)) * 0.01;

  // Momo (+0.10 Momentum Score)
  const dM = 0.05;
  const pMUp = evaluateTVMCore({ ...inputs, momentumScore: inputs.momentumScore + dM }).price;
  const pMDn = evaluateTVMCore({ ...inputs, momentumScore: inputs.momentumScore - dM }).price;
  const momo = ((pMUp - pMDn) / (2 * dM)) * 0.1;

  const probItmBSM = inputs.optionType === 'call'
    ? clamp(normalCdf(bsmGreeks.d2) * 100, 0.1, 99.9)
    : clamp(normalCdf(-bsmGreeks.d2) * 100, 0.1, 99.9);

  const volTermSkewContribution = volOnlyEval.price - bsmGreeks.price;
  const momentumContribution = core.price - volOnlyEval.price;
  const totalEdgeDollar = core.price - bsmGreeks.price;
  const totalEdgePct = bsmGreeks.price > 0.01 ? (totalEdgeDollar / bsmGreeks.price) * 100 : 0;

  return {
    tvmPrice: core.price,
    bsmPrice: bsmGreeks.price,
    volOnlyPrice: volOnlyEval.price,
    intrinsicValue: core.intrinsicValue,
    tvmTimeValue: Math.max(0, core.price - core.intrinsicValue),
    bsmTimeValue: bsmGreeks.timeValue,
    volTermSkewContribution,
    momentumContribution,
    totalEdgeDollar,
    totalEdgePct,
    effectiveVol: core.effectiveVol,
    termVol: core.termVol,
    adjustedDriftAnnual: core.adjustedDriftAnnual,
    momentumDecayFactor: core.momentumDecayFactor,
    skewnessGamma1: core.skewnessGamma1,
    kurtosisExcessGamma2: core.kurtosisExcessGamma2,
    probItmTVM: core.probItmTVM,
    probItmBSM,
    greeks: {
      delta,
      gamma,
      theta,
      vega,
      rho,
      momo,
    },
    bsmGreeks,
  };
}

/**
 * Generates DTE Curve (Time horizon sweep: 1D -> 180D)
 */
export function generateTVMDteCurve(
  inputs: TVMOptionInputs,
  dtePoints: number[] = [1, 3, 7, 14, 21, 30, 45, 60, 90, 120, 150, 180]
): TVMDteCurvePoint[] {
  return dtePoints.map((dte) => {
    const res = priceTVMOption({ ...inputs, dte });
    return {
      dte,
      tvmPrice: Number(res.tvmPrice.toFixed(3)),
      bsmPrice: Number(res.bsmPrice.toFixed(3)),
      volOnlyPrice: Number(res.volOnlyPrice.toFixed(3)),
      momentumEdge: Number(res.momentumContribution.toFixed(3)),
      effectiveVolPct: Number((res.effectiveVol * 100).toFixed(2)),
      decayFactorPct: Number((res.momentumDecayFactor * 100).toFixed(1)),
      theta: Number(res.greeks.theta.toFixed(3)),
      momo: Number(res.greeks.momo.toFixed(3)),
    };
  });
}

/**
 * Generates Spot Sensitivity Curve comparing Active Momentum, BSM Baseline, Bullish (+0.75) & Bearish (-0.75).
 */
export function generateTVMSpotCurve(
  inputs: TVMOptionInputs,
  steps: number = 41
): TVMSpotCurvePoint[] {
  const minSpot = Math.max(1, inputs.spot * 0.78);
  const maxSpot = inputs.spot * 1.22;
  const out: TVMSpotCurvePoint[] = [];

  for (let i = 0; i < steps; i++) {
    const s = minSpot + ((maxSpot - minSpot) * i) / (steps - 1);
    const active = evaluateTVMCore({ ...inputs, spot: s });
    const bsm = blackScholesGreeks(s, inputs.strike, inputs.dte / 365, inputs.riskFreeRate, inputs.baseVol, inputs.optionType);
    const bull = evaluateTVMCore({ ...inputs, spot: s, momentumScore: 0.75, momentumWeight: Math.max(0.85, inputs.momentumWeight) });
    const bear = evaluateTVMCore({ ...inputs, spot: s, momentumScore: -0.75, momentumWeight: Math.max(0.85, inputs.momentumWeight) });
    const intrinsic = inputs.optionType === 'call' ? Math.max(0, s - inputs.strike) : Math.max(0, inputs.strike - s);

    out.push({
      spot: Number(s.toFixed(2)),
      pctMove: Number((((s - inputs.spot) / inputs.spot) * 100).toFixed(1)),
      activeTvmPrice: Number(active.price.toFixed(2)),
      bsmPrice: Number(bsm.price.toFixed(2)),
      bullMomentumPrice: Number(bull.price.toFixed(2)),
      bearMomentumPrice: Number(bear.price.toFixed(2)),
      expiryIntrinsic: Number(intrinsic.toFixed(2)),
    });
  }
  return out;
}

/**
 * Generates 2D Heatmap Matrix for Time × Momentum, Vol × Momentum, or Strike × Time.
 */
export function generateTVMSurfaceMatrix(
  inputs: TVMOptionInputs,
  mode: 'time_momentum' | 'vol_momentum' | 'strike_time'
): {
  rows: { key: string; label: string; value: number }[];
  cols: { key: string; label: string; value: number }[];
  cells: TVMMatrixCell[];
} {
  if (mode === 'time_momentum') {
    const momentums = [0.9, 0.6, 0.3, 0, -0.3, -0.6, -0.9];
    const dtes = [7, 14, 21, 30, 45, 60, 90, 120];
    const rows = momentums.map((m) => ({
      key: `m-${m}`,
      label: `${m > 0 ? '+' : ''}${m.toFixed(1)}`,
      value: m,
    }));
    const cols = dtes.map((d) => ({
      key: `d-${d}`,
      label: `${d}D`,
      value: d,
    }));
    const cells: TVMMatrixCell[] = [];
    rows.forEach((rItem) => {
      cols.forEach((cItem) => {
        const res = priceTVMOption({
          ...inputs,
          dte: cItem.value,
          momentumScore: rItem.value,
        });
        cells.push({
          rowKey: rItem.key,
          colKey: cItem.key,
          rowVal: rItem.value,
          colVal: cItem.value,
          tvmPrice: Number(res.tvmPrice.toFixed(2)),
          bsmPrice: Number(res.bsmPrice.toFixed(2)),
          edgeDollar: Number(res.totalEdgeDollar.toFixed(2)),
          edgePct: Number(res.totalEdgePct.toFixed(1)),
          effectiveVolPct: Number((res.effectiveVol * 100).toFixed(1)),
          probItmPct: Number(res.probItmTVM.toFixed(1)),
        });
      });
    });
    return { rows, cols, cells };
  }

  if (mode === 'vol_momentum') {
    const vols = [0.60, 0.50, 0.40, 0.30, 0.22, 0.15];
    const momentums = [-0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9];
    const rows = vols.map((v) => ({
      key: `v-${v}`,
      label: `${Math.round(v * 100)}%`,
      value: v,
    }));
    const cols = momentums.map((m) => ({
      key: `m-${m}`,
      label: `${m > 0 ? '+' : ''}${m.toFixed(1)}`,
      value: m,
    }));
    const cells: TVMMatrixCell[] = [];
    rows.forEach((rItem) => {
      cols.forEach((cItem) => {
        const res = priceTVMOption({
          ...inputs,
          baseVol: rItem.value,
          momentumScore: cItem.value,
        });
        cells.push({
          rowKey: rItem.key,
          colKey: cItem.key,
          rowVal: rItem.value,
          colVal: cItem.value,
          tvmPrice: Number(res.tvmPrice.toFixed(2)),
          bsmPrice: Number(res.bsmPrice.toFixed(2)),
          edgeDollar: Number(res.totalEdgeDollar.toFixed(2)),
          edgePct: Number(res.totalEdgePct.toFixed(1)),
          effectiveVolPct: Number((res.effectiveVol * 100).toFixed(1)),
          probItmPct: Number(res.probItmTVM.toFixed(1)),
        });
      });
    });
    return { rows, cols, cells };
  }

  // strike_time
  const strikeMults = [0.85, 0.90, 0.95, 1.0, 1.05, 1.10, 1.15];
  const dtes = [7, 14, 21, 30, 45, 60, 90, 120];
  const roundStep = inputs.spot >= 200 ? 5 : inputs.spot >= 40 ? 1 : 0.25;
  const rows = strikeMults.map((mult) => {
    const k = Math.max(roundStep, Math.round((inputs.spot * mult) / roundStep) * roundStep);
    return {
      key: `k-${mult}`,
      label: `$${k.toFixed(roundStep < 1 ? 2 : 0)}`,
      value: k,
    };
  });
  const cols = dtes.map((d) => ({
    key: `d-${d}`,
    label: `${d}D`,
    value: d,
  }));
  const cells: TVMMatrixCell[] = [];
  rows.forEach((rItem) => {
    cols.forEach((cItem) => {
      const res = priceTVMOption({
        ...inputs,
        strike: rItem.value,
        dte: cItem.value,
      });
      cells.push({
        rowKey: rItem.key,
        colKey: cItem.key,
        rowVal: rItem.value,
        colVal: cItem.value,
        tvmPrice: Number(res.tvmPrice.toFixed(2)),
        bsmPrice: Number(res.bsmPrice.toFixed(2)),
        edgeDollar: Number(res.totalEdgeDollar.toFixed(2)),
        edgePct: Number(res.totalEdgePct.toFixed(1)),
        effectiveVolPct: Number((res.effectiveVol * 100).toFixed(1)),
        probItmPct: Number(res.probItmTVM.toFixed(1)),
      });
    });
  });
  return { rows, cols, cells };
}

/**
 * Generates Strike Chain Table around current Spot price.
 */
export function generateTVMStrikeChain(inputs: TVMOptionInputs): TVMStrikeChainRow[] {
  const mults = [0.84, 0.88, 0.92, 0.95, 0.975, 1.0, 1.025, 1.05, 1.08, 1.12, 1.16];
  const roundStep = inputs.spot >= 200 ? 5 : inputs.spot >= 40 ? 1 : 0.25;
  const seen = new Set<number>();
  const rows: TVMStrikeChainRow[] = [];

  mults.forEach((mult) => {
    const strike = Number(
      Math.max(roundStep, Math.round((inputs.spot * mult) / roundStep) * roundStep).toFixed(roundStep < 1 ? 2 : 0)
    );
    if (seen.has(strike)) return;
    seen.add(strike);

    const res = priceTVMOption({ ...inputs, strike });
    const moneynessPct = ((strike - inputs.spot) / inputs.spot) * 100;

    rows.push({
      strike,
      moneynessPct: Number(moneynessPct.toFixed(1)),
      isATM: Math.abs(moneynessPct) <= 1.25,
      effectiveVolPct: Number((res.effectiveVol * 100).toFixed(1)),
      bsmPrice: Number(res.bsmPrice.toFixed(2)),
      tvmPrice: Number(res.tvmPrice.toFixed(2)),
      edgeDollar: Number(res.totalEdgeDollar.toFixed(2)),
      edgePct: Number(res.totalEdgePct.toFixed(1)),
      probItmTVM: Number(res.probItmTVM.toFixed(1)),
      delta: Number(res.greeks.delta.toFixed(3)),
      theta: Number(res.greeks.theta.toFixed(3)),
      vega: Number(res.greeks.vega.toFixed(3)),
      momo: Number(res.greeks.momo.toFixed(3)),
    });
  });

  return rows.sort((a, b) => a.strike - b.strike);
}
