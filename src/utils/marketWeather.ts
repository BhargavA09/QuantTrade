/**
 * Pure, deterministic Market Weather / Regime scorer.
 *
 * Translates EXISTING terminal inputs (Kalman drift / EMA trend, realized OHLCV volatility,
 * 20-day relative volume, and adaptive confidence / news sentiment / chart pattern bias)
 * into a transparent 0–100 conditions score and weather label.
 *
 * Strict data-honesty rule: missing or non-finite inputs are marked UNAVAILABLE and
 * excluded from the composite mean — never replaced with mock or placeholder values.
 */

export type WeatherRegimeId =
  | 'SUNNY'
  | 'PARTLY_CLOUDY'
  | 'OVERCAST'
  | 'STORM_WATCH'
  | 'UNAVAILABLE';

export type ConditionDialId = 'trend' | 'volatility' | 'activity' | 'sentiment';

export type DialStatus = 'FAVORABLE' | 'NEUTRAL' | 'CAUTION' | 'UNAVAILABLE';

export interface WeatherBarInput {
  close?: number | null;
  price?: number | null;
  volume?: number | null;
  ema20?: number | null;
  ema50?: number | null;
}

export interface MarketWeatherInput {
  ticker: string;
  currentPrice: number;
  changePercent?: number | null;
  quoteVolume?: number | null;
  bars?: WeatherBarInput[] | null;
  hasHistoricalCandles?: boolean;
  kalmanTrendDrift?: string | null;
  garchVolatilityRisk?: 'LOW' | 'MEDIUM' | 'ELEVATED' | string | null;
  signalConfidence?: number | null;
  signalIsBullish?: boolean | null;
  detectedPatternBias?: 'bullish' | 'bearish' | 'neutral' | string | null;
  detectedPatternName?: string | null;
  detectedPatternConfidence?: number | null;
  newsSentimentScores?: Array<number | null | undefined> | null;
  dataMode?: 'LIVE' | 'CACHED' | 'STALE' | 'UNAVAILABLE' | string | null;
  sourceLabel?: string | null;
}

export interface ConditionDial {
  id: ConditionDialId;
  label: string;
  status: DialStatus;
  statusLabel: string;
  score: number | null;
  displayValue: string;
  source: string;
  whyItMatters: string;
}

export interface WeatherRuleBand {
  id: WeatherRegimeId;
  label: string;
  range: string;
  meaning: string;
}

export interface MarketWeatherResult {
  ticker: string;
  regime: WeatherRegimeId;
  regimeLabel: string;
  score: number | null;
  headline: string;
  whatWouldChange: string;
  availableCount: number;
  totalDials: number;
  isPartial: boolean;
  scoringNote: string;
  dataMode: 'LIVE' | 'CACHED' | 'STALE' | 'UNAVAILABLE';
  dials: ConditionDial[];
  rules: WeatherRuleBand[];
}

export const WEATHER_RULE_BANDS: WeatherRuleBand[] = [
  {
    id: 'SUNNY',
    label: 'Sunny',
    range: '68–100',
    meaning: 'Supportive trend, calm volatility, and constructive conviction.'
  },
  {
    id: 'PARTLY_CLOUDY',
    label: 'Partly Cloudy',
    range: '52–67',
    meaning: 'Constructive overall, with one or more cooling or mixed signals.'
  },
  {
    id: 'OVERCAST',
    label: 'Overcast',
    range: '38–51',
    meaning: 'Mixed or muted signals — wait for clearer confirmation.'
  },
  {
    id: 'STORM_WATCH',
    label: 'Storm Watch',
    range: '0–37',
    meaning: 'Elevated volatility, bearish drift, or abnormal activity spikes.'
  }
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function isFinitePositive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Parses e.g. "+1.2% Drift" or "-0.8%" safely into a finite percentage number. */
export function parseDriftPercent(raw?: string | null): number | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/([+-]?\d+(?:\.\d+)?)\s*%/);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

function statusFromScore(score: number): { status: DialStatus; statusLabel: string } {
  if (score >= 62) return { status: 'FAVORABLE', statusLabel: 'Favorable' };
  if (score >= 40) return { status: 'NEUTRAL', statusLabel: 'Neutral' };
  return { status: 'CAUTION', statusLabel: 'Caution' };
}

function computeRealizedAnnualVolPct(bars: WeatherBarInput[]): { volPct: number; barCount: number } | null {
  const closes = bars
    .map((b) => (isFinitePositive(b?.close) ? b.close : isFinitePositive(b?.price) ? b.price : null))
    .filter((c): c is number => c !== null);

  if (closes.length < 6) return null;

  const logReturns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const r = Math.log(closes[i] / closes[i - 1]);
    if (Number.isFinite(r)) {
      logReturns.push(clamp(r, -0.25, 0.25));
    }
  }
  if (logReturns.length < 5) return null;

  const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance =
    logReturns.reduce((acc, r) => acc + Math.pow(r - mean, 2), 0) / Math.max(1, logReturns.length - 1);
  const annualVolPct = Math.sqrt(Math.max(0, variance) * 252) * 100;
  if (!Number.isFinite(annualVolPct)) return null;

  return { volPct: Number(annualVolPct.toFixed(1)), barCount: closes.length };
}

function computeRelativeVolume(bars: WeatherBarInput[]): { rvol: number; baselineCount: number } | null {
  const vols = bars
    .map((b) => (isFinitePositive(b?.volume) ? b.volume : null))
    .filter((v): v is number => v !== null);

  if (vols.length < 6) return null;
  const latest = vols[vols.length - 1];
  const prior = vols.slice(Math.max(0, vols.length - 21), vols.length - 1);
  if (prior.length < 5) return null;

  const avg = prior.reduce((a, b) => a + b, 0) / prior.length;
  if (!isFinitePositive(avg)) return null;
  return { rvol: Number((latest / avg).toFixed(2)), baselineCount: prior.length };
}

function normalizeDataMode(raw?: string | null, hasPrice?: boolean): 'LIVE' | 'CACHED' | 'STALE' | 'UNAVAILABLE' {
  if (!hasPrice) return 'UNAVAILABLE';
  const upper = String(raw || '').toUpperCase();
  if (upper === 'LIVE') return 'LIVE';
  if (upper === 'CACHED') return 'CACHED';
  if (upper === 'STALE') return 'STALE';
  return 'UNAVAILABLE';
}

function buildTrendDial(input: MarketWeatherInput, bars: WeatherBarInput[]): ConditionDial {
  const driftPct = parseDriftPercent(input.kalmanTrendDrift);
  const lastBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const emaSpreadPct =
    input.hasHistoricalCandles &&
    lastBar &&
    isFinitePositive(lastBar.ema20) &&
    isFinitePositive(lastBar.ema50)
      ? ((lastBar.ema20 - lastBar.ema50) / lastBar.ema50) * 100
      : null;

  if (driftPct === null && emaSpreadPct === null) {
    return {
      id: 'trend',
      label: 'Trend',
      status: 'UNAVAILABLE',
      statusLabel: 'Unavailable',
      score: null,
      displayValue: 'Unavailable',
      source: 'No Kalman / EMA series',
      whyItMatters: 'Direction helps separate steady uptrends from choppy or falling markets.'
    };
  }

  let score: number;
  let displayValue: string;
  let source: string;

  if (driftPct !== null && emaSpreadPct !== null) {
    const kalmanScore = clamp(50 + driftPct * 14, 0, 100);
    const emaScore = clamp(50 + emaSpreadPct * 6, 0, 100);
    score = Math.round(kalmanScore * 0.5 + emaScore * 0.5);
    displayValue = `${driftPct >= 0 ? '+' : ''}${driftPct.toFixed(1)}% · EMA ${emaSpreadPct >= 0 ? '+' : ''}${emaSpreadPct.toFixed(1)}%`;
    source = 'Kalman Drift · EMA20/50';
  } else if (emaSpreadPct !== null) {
    score = Math.round(clamp(50 + emaSpreadPct * 6, 0, 100));
    displayValue = `EMA20/50 ${emaSpreadPct >= 0 ? '+' : ''}${emaSpreadPct.toFixed(1)}%`;
    source = 'Historical Bars (EMA20/50)';
  } else {
    score = Math.round(clamp(50 + (driftPct as number) * 14, 0, 100));
    displayValue = `${(driftPct as number) >= 0 ? '+' : ''}${(driftPct as number).toFixed(1)}% Drift`;
    source = 'Adaptive Kalman Drift';
  }

  const { status, statusLabel } = statusFromScore(score);
  return {
    id: 'trend',
    label: 'Trend',
    status,
    statusLabel,
    score,
    displayValue,
    source,
    whyItMatters:
      status === 'FAVORABLE'
        ? 'Positive drift means buyers are maintaining directional control.'
        : status === 'CAUTION'
          ? 'Downward drift signals headwinds where rallies often stall.'
          : 'Flat or mixed drift points to range-bound price action.'
  };
}

function buildVolatilityDial(input: MarketWeatherInput, bars: WeatherBarInput[]): ConditionDial {
  const realized = input.hasHistoricalCandles ? computeRealizedAnnualVolPct(bars) : null;

  if (realized !== null) {
    const { volPct, barCount } = realized;
    const score = Math.round(clamp(100 - ((volPct - 10) / 55) * 100, 0, 100));
    const status: DialStatus = volPct < 22 ? 'FAVORABLE' : volPct <= 38 ? 'NEUTRAL' : 'CAUTION';
    const statusLabel = status === 'FAVORABLE' ? 'Calm' : status === 'NEUTRAL' ? 'Moderate' : 'Stormy';

    return {
      id: 'volatility',
      label: 'Volatility',
      status,
      statusLabel,
      score,
      displayValue: `${volPct.toFixed(1)}% Ann.`,
      source: `Realized Vol (${barCount} bars)`,
      whyItMatters:
        status === 'FAVORABLE'
          ? 'Calmer swings make stop-losses and price ranges more predictable.'
          : status === 'CAUTION'
            ? 'Wide daily swings raise drawdown risk and require smaller sizing.'
            : 'Moderate swings reward disciplined risk limits over tight stops.'
    };
  }

  const tier = typeof input.garchVolatilityRisk === 'string' ? input.garchVolatilityRisk.trim().toUpperCase() : '';
  if (tier === 'LOW' || tier === 'MEDIUM' || tier === 'ELEVATED') {
    const map: Record<string, { score: number; status: DialStatus; label: string; display: string }> = {
      LOW: { score: 78, status: 'FAVORABLE', label: 'Calm', display: 'LOW Risk' },
      MEDIUM: { score: 52, status: 'NEUTRAL', label: 'Moderate', display: 'MEDIUM Risk' },
      ELEVATED: { score: 20, status: 'CAUTION', label: 'Stormy', display: 'ELEVATED Risk' }
    };
    const m = map[tier];
    return {
      id: 'volatility',
      label: 'Volatility',
      status: m.status,
      statusLabel: m.label,
      score: m.score,
      displayValue: m.display,
      source: 'Adaptive GARCH Tier',
      whyItMatters: 'Volatility measures how sharply price swings around its trend.'
    };
  }

  return {
    id: 'volatility',
    label: 'Volatility',
    status: 'UNAVAILABLE',
    statusLabel: 'Unavailable',
    score: null,
    displayValue: 'Unavailable',
    source: 'Needs ≥6 daily bars',
    whyItMatters: 'Volatility measures swing risk once enough real daily bars load.'
  };
}

function buildActivityDial(input: MarketWeatherInput, bars: WeatherBarInput[]): ConditionDial {
  const relVol = input.hasHistoricalCandles ? computeRelativeVolume(bars) : null;

  if (relVol === null) {
    const hasSingleVol = isFinitePositive(input.quoteVolume);
    return {
      id: 'activity',
      label: 'Volume / Activity',
      status: 'UNAVAILABLE',
      statusLabel: 'Unavailable',
      score: null,
      displayValue: 'Unavailable',
      source: 'Needs ≥6 vol bars',
      whyItMatters: hasSingleVol
        ? `Session volume is ${Math.round(input.quoteVolume as number).toLocaleString()}, awaiting multi-day baseline to gauge activity.`
        : 'Comparing volume to its recent average shows if moves have real conviction.'
    };
  }

  const { rvol, baselineCount } = relVol;
  let score: number;
  let status: DialStatus;
  let statusLabel: string;
  let whyItMatters: string;

  if (rvol > 2.6) {
    score = 38;
    status = 'CAUTION';
    statusLabel = 'Spike';
    whyItMatters = 'Unusually heavy volume can signal news shocks or exhaustion swings.';
  } else if (rvol >= 1.25) {
    score = Math.round(clamp(72 + (Math.min(rvol, 2.0) - 1.25) * 20, 72, 88));
    status = 'FAVORABLE';
    statusLabel = 'Active';
    whyItMatters = 'Above-average participation gives price moves stronger follow-through.';
  } else if (rvol >= 0.8) {
    score = Math.round(52 + ((rvol - 0.8) / 0.45) * 20);
    status = 'NEUTRAL';
    statusLabel = 'Steady';
    whyItMatters = 'Turnover is near average, suggesting orderly but unhurried flow.';
  } else {
    score = Math.round(clamp(25 + (rvol / 0.8) * 27, 20, 51));
    status = 'CAUTION';
    statusLabel = 'Thin';
    whyItMatters = 'Light volume makes breakouts easier to fade or whip back.';
  }

  return {
    id: 'activity',
    label: 'Volume / Activity',
    status,
    statusLabel,
    score,
    displayValue: `${rvol.toFixed(2)}x Avg`,
    source: `RVOL (${baselineCount}D avg)`,
    whyItMatters
  };
}

function formatPatternLabel(name?: string | null, bias?: string): string {
  const cleaned = typeof name === 'string' ? name.trim() : '';
  if (cleaned) {
    return /pattern/i.test(cleaned) ? cleaned : `${cleaned} pattern`;
  }
  const fallback = bias ? bias.charAt(0).toUpperCase() + bias.slice(1) : 'Chart';
  return `${fallback} pattern`;
}

function buildSentimentDial(input: MarketWeatherInput): ConditionDial {
  const parts: Array<{
    score: number;
    polarity: 'bullish' | 'bearish' | 'neutral';
    kind: 'signal' | 'news' | 'pattern';
    label: string;
    source: string;
  }> = [];

  if (isFiniteNum(input.signalConfidence) && input.signalConfidence > 0) {
    const conf = clamp(input.signalConfidence, 0, 100);
    const isBearish = input.signalIsBullish === false;
    // Symmetric around 50: bearish confidence strictly lowers the dial (8..50),
    // bullish confidence strictly raises it (50..92).
    const directional = isBearish
      ? clamp(50 - (conf / 100) * 42, 8, 50)
      : clamp(50 + (conf / 100) * 42, 50, 92);
    parts.push({
      score: directional,
      polarity: isBearish ? 'bearish' : 'bullish',
      kind: 'signal',
      label: `${Math.round(conf)}% ${isBearish ? 'bearish' : 'bullish'} signal`,
      source: 'Adaptive Signal'
    });
  }

  const newsScores = Array.isArray(input.newsSentimentScores)
    ? input.newsSentimentScores.filter((s): s is number => isFiniteNum(s))
    : [];
  if (newsScores.length > 0) {
    const avg = clamp(newsScores.reduce((a, b) => a + b, 0) / newsScores.length, -1, 1);
    parts.push({
      score: clamp(50 + avg * 50, 0, 100),
      polarity: avg >= 0.15 ? 'bullish' : avg <= -0.15 ? 'bearish' : 'neutral',
      kind: 'news',
      label: `News ${avg >= 0 ? '+' : ''}${avg.toFixed(2)}`,
      source: `${newsScores.length} News`
    });
  }

  const patBias = typeof input.detectedPatternBias === 'string' ? input.detectedPatternBias.toLowerCase() : '';
  if (patBias === 'bullish' || patBias === 'bearish' || patBias === 'neutral') {
    const patConf = isFiniteNum(input.detectedPatternConfidence) ? clamp(input.detectedPatternConfidence, 30, 100) / 100 : 0.7;
    const patScore = patBias === 'bullish' ? 50 + 35 * patConf : patBias === 'bearish' ? 50 - 35 * patConf : 50;
    parts.push({
      score: patScore,
      polarity: patBias,
      kind: 'pattern',
      label: formatPatternLabel(input.detectedPatternName, patBias),
      source: 'Pattern'
    });
  }

  if (parts.length === 0) {
    return {
      id: 'sentiment',
      label: 'Sentiment / Confidence',
      status: 'UNAVAILABLE',
      statusLabel: 'Unavailable',
      score: null,
      displayValue: 'Unavailable',
      source: 'No signal / news yet',
      whyItMatters: 'Agreement across confidence, news, and patterns gauges conviction.'
    };
  }

  const score = Math.round(parts.reduce((acc, p) => acc + p.score, 0) / parts.length);
  const bullishParts = parts.filter((p) => p.polarity === 'bullish');
  const bearishParts = parts.filter((p) => p.polarity === 'bearish');
  const hasConflict = bullishParts.length > 0 && bearishParts.length > 0;

  let { status, statusLabel } = statusFromScore(score);
  if (hasConflict && status === 'FAVORABLE') {
    status = 'NEUTRAL';
    statusLabel = 'Mixed';
  } else if (hasConflict && status === 'NEUTRAL') {
    statusLabel = 'Mixed';
  }

  let whyItMatters: string;
  if (hasConflict) {
    const signalPart = parts.find((p) => p.kind === 'signal');
    const patternPart = parts.find((p) => p.kind === 'pattern');
    if (signalPart && patternPart && signalPart.polarity !== patternPart.polarity && patternPart.polarity !== 'neutral') {
      whyItMatters = `Mixed: ${signalPart.polarity} signal conflicts with ${patternPart.polarity} ${patternPart.label} — wait for confirmation.`;
    } else {
      const desc = (p: (typeof parts)[number]) =>
        p.kind === 'signal' ? `${p.polarity} signal` : p.kind === 'pattern' ? `${p.polarity} pattern` : `${p.polarity} news`;
      whyItMatters = `Mixed: ${bearishParts.map(desc).join(' & ')} conflict with ${bullishParts.map(desc).join(' & ')} — wait for confirmation.`;
    }
  } else if (status === 'FAVORABLE') {
    whyItMatters =
      parts.length >= 2
        ? 'Signals and context broadly agree on constructive conviction.'
        : 'Single available input leans constructive; confirm with additional data.';
  } else if (status === 'CAUTION') {
    whyItMatters = 'Bearish bias or weak sentiment urges extra caution.';
  } else {
    whyItMatters = 'Signals are muted or neutral — avoid over-relying on a single indicator.';
  }

  return {
    id: 'sentiment',
    label: 'Sentiment / Confidence',
    status,
    statusLabel,
    score,
    displayValue: parts.map((p) => p.label).join(' · '),
    source: parts.map((p) => p.source).join(' · '),
    whyItMatters
  };
}

function buildWhatWouldChange(regime: WeatherRegimeId, score: number | null, dials: ConditionDial[]): string {
  const scored = dials.filter((d): d is ConditionDial & { score: number } => d.score !== null);
  if (regime === 'UNAVAILABLE' || score === null || scored.length === 0) {
    return 'Load live exchange candles or run a quote refresh to populate condition dials.';
  }

  const sortedAsc = [...scored].sort((a, b) => a.score - b.score);
  const weakest = sortedAsc[0];
  const strongest = sortedAsc[sortedAsc.length - 1];

  const thresholdHintByDial: Record<ConditionDialId, { up: string; down: string }> = {
    trend: { up: 'positive Kalman/EMA alignment', down: 'negative drift below -1.0%' },
    volatility: { up: 'realized volatility cooling below 22%', down: 'volatility rising above 38%' },
    activity: { up: 'RVOL stabilizing in 1.25x–2.0x', down: 'RVOL dropping below 0.8x or spiking >2.6x' },
    sentiment: { up: 'bullish signal alignment or positive news', down: 'bearish shift in signal or news tone' }
  };

  if (regime === 'SUNNY') {
    return `A slip below 68 turns this Partly Cloudy — watch ${weakest.label} for ${thresholdHintByDial[weakest.id].down}.`;
  }
  if (regime === 'PARTLY_CLOUDY') {
    return `Score ${score} needs 68+ for Sunny (${thresholdHintByDial[weakest.id].up}); falling below 52 shifts Overcast.`;
  }
  if (regime === 'OVERCAST') {
    return `Reclaiming 52+ clears to Partly Cloudy (${thresholdHintByDial[weakest.id].up}); dipping below 38 triggers Storm Watch.`;
  }
  return `Exiting Storm Watch needs 38+ — ${weakest.label} improving (${thresholdHintByDial[weakest.id].up}) lifts conditions fastest, while ${strongest.label} must hold.`;
}

export function computeMarketWeather(input: MarketWeatherInput): MarketWeatherResult {
  const ticker = String(input.ticker || '').trim().toUpperCase() || '—';
  const hasPrice = isFinitePositive(input.currentPrice);
  const bars = hasPrice && Array.isArray(input.bars) ? input.bars : [];

  const trendDial = buildTrendDial(
    hasPrice ? input : { ...input, kalmanTrendDrift: null },
    bars
  );
  const volDial = buildVolatilityDial(
    hasPrice ? input : { ...input, garchVolatilityRisk: null },
    bars
  );
  const activityDial = buildActivityDial(
    hasPrice ? input : { ...input, quoteVolume: null },
    bars
  );
  const sentimentDial = buildSentimentDial(
    hasPrice
      ? input
      : { ...input, signalConfidence: null, newsSentimentScores: null, detectedPatternBias: null }
  );

  const dials = [trendDial, volDial, activityDial, sentimentDial];
  const scoredDials = dials.filter((d): d is ConditionDial & { score: number } => d.score !== null);
  const availableCount = scoredDials.length;
  const totalDials = dials.length;
  const isPartial = availableCount > 0 && availableCount < totalDials;

  const dataMode = normalizeDataMode(input.dataMode, hasPrice);

  if (availableCount === 0) {
    return {
      ticker,
      regime: 'UNAVAILABLE',
      regimeLabel: 'Unavailable',
      score: null,
      headline: `Market conditions are unavailable for ${ticker} — no placeholder values substituted.`,
      whatWouldChange: 'Waiting for live quote and exchange candle data to score all four dials.',
      availableCount: 0,
      totalDials,
      isPartial: false,
      scoringNote: '0 of 4 inputs available. Missing dials are never fabricated.',
      dataMode,
      dials,
      rules: WEATHER_RULE_BANDS
    };
  }

  const score = Math.round(scoredDials.reduce((acc, d) => acc + d.score, 0) / availableCount);

  let regime: WeatherRegimeId;
  let regimeLabel: string;
  let headline: string;

  if (score >= 68) {
    regime = 'SUNNY';
    regimeLabel = 'Sunny';
    headline = `${ticker} shows clear, constructive conditions across available signals.`;
  } else if (score >= 52) {
    regime = 'PARTLY_CLOUDY';
    regimeLabel = 'Partly Cloudy';
    headline = `${ticker} leans constructive with mixed pockets worth monitoring.`;
  } else if (score >= 38) {
    regime = 'OVERCAST';
    regimeLabel = 'Overcast';
    headline = `${ticker} sits in low-clarity, mixed conditions — patience pays.`;
  } else {
    regime = 'STORM_WATCH';
    regimeLabel = 'Storm Watch';
    headline = `${ticker} faces stormy conditions with elevated risk pressure.`;
  }

  const scoringNote = isPartial
    ? `Equal-weight average of ${availableCount}/${totalDials} available dials; missing inputs are excluded (not filled in).`
    : `Equal-weight average of all ${totalDials}/${totalDials} available dials.`;

  return {
    ticker,
    regime,
    regimeLabel,
    score,
    headline,
    whatWouldChange: buildWhatWouldChange(regime, score, dials),
    availableCount,
    totalDials,
    isPartial,
    scoringNote,
    dataMode,
    dials,
    rules: WEATHER_RULE_BANDS
  };
}
