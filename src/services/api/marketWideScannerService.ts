import { defaultApiClient } from './client';

export type IntradayScanMode =
  | 'ALL'
  | 'HIDDEN_GEMS'
  | 'MOMENTUM'
  | 'MEAN_REVERSION'
  | 'BREAKOUT'
  | 'SHORT'
  | 'PENNY';

export interface MarketRegimeIndex {
  ok: boolean;
  price: number | null;
  changePercent: number | null;
  vwap: number | null;
  vwapDistPct: number | null;
  orbStatus: string | null;
  microTrend: string | null;
}

export interface MarketRegimeSnapshot {
  regime: 'RISK_ON' | 'NEUTRAL' | 'RISK_OFF' | string;
  regimeScore: number;
  longSizeMult: number;
  shortSizeMult: number;
  summary: string;
  session: {
    phase: string;
    timeET: string;
    isRegularHours: boolean;
    isOpenChop: boolean;
    isEodWindow: boolean;
    allowNewEntries: boolean;
  };
  spy: MarketRegimeIndex;
  qqq: MarketRegimeIndex;
  updatedAt?: string;
}

export interface IntradayMicroSnapshot {
  available: boolean;
  sessionVwap: number;
  vwapDistPct: number;
  orbStatus: string;
  orb15High: number | null;
  orb15Low: number | null;
  microTrend: string;
  slope30mPct: number;
  intradayRvol: number;
  rsi5m: number | null;
  atr5mPct: number | null;
  lastBarTimeET: string;
}

export interface CatalystRiskSnapshot {
  sentiment: 'TOXIC' | 'NEGATIVE' | 'NEUTRAL' | 'POSITIVE' | 'BULLISH' | string;
  tag: string;
  isToxic: boolean;
  riskPenalty: number;
  bullishBoost: number;
  headline: string;
}

export interface OutcomeBucketStats {
  samples: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  tp1HitRatePct: number | null;
  avgReturnPct: number | null;
  avgWinPct?: number | null;
  avgLossPct?: number | null;
  profitFactor?: number | null;
  avgPredictedEvPct: number | null;
  expectancyGapPct?: number | null;
  brierScore: number | null;
}

export interface ScanOutcomeRecord {
  id: string;
  date: string;
  ticker: string;
  direction: string;
  setupType: string;
  entryPrice: number;
  tp1Price: number;
  tp2Price: number;
  stopPrice: number;
  predictedWinProbPct: number;
  predictedEvPct: number;
  status: string;
  tp1Hit: boolean;
  realizedReturnPct: number | null;
  outcomePrice: number | null;
  evaluatedAt: string | null;
}

export interface ScanOutcomeSummary {
  success?: boolean;
  totalLogged: number;
  openCount: number;
  resolvedCount: number;
  updatedCount?: number;
  overall: OutcomeBucketStats;
  bestSetup?: (OutcomeBucketStats & { setupType: string }) | null;
  bySetup: Record<string, OutcomeBucketStats>;
  byRegime?: Record<string, OutcomeBucketStats>;
  byCapTier?: Record<string, OutcomeBucketStats>;
  recentOutcomes: ScanOutcomeRecord[];
}

export interface MarketWideBrainDiagnostics {
  verified: boolean;
  barCount: number;
  hurst: number | null;
  hurstRegime: string;
  zScore20: number | null;
  forecasterHitRatePct: number | null;
  forecasterProbUpPct: number | null;
  forecasterDirection: string;
  sharpe: number;
  halfKellyPct: number;
  calibrated?: boolean;
  empiricalSamples?: number;
  empiricalWinRatePct?: number | null;
  brainWeightsUsed: Record<string, number>;
}

export interface MarketWideIntradayPick {
  ticker: string;
  name: string;
  exchange: string;
  sector: string;
  industry: string;
  capTier: 'MEGA_CAP' | 'LARGE_CAP' | 'MID_CAP' | 'SMALL_CAP' | 'MICRO_CAP' | 'PENNY_RUNNER' | string;
  isPopular: boolean;
  isHiddenGem: boolean;
  setupType: string;
  direction: 'LONG' | 'SHORT' | string;
  recommendation: 'STRONG_BUY' | 'BUY_ON_PULLBACK' | 'STRONG_SHORT' | 'SHORT_ON_POP' | 'AVOID_CATALYST' | 'WATCH_SETUP' | string;
  recommendationScore: number;
  rankScore: number;
  actionTag: string;
  currentPrice: number;
  changePercent: number;
  gapPercent: number;
  open: number;
  high: number;
  low: number;
  vwap: number;
  volume: number;
  relativeVolume: number;
  dollarVolume: number;
  marketCap: number;
  rsi: number;
  atrPct: number;
  closeLocationPct: number;
  suggestedBuyEntry: number;
  suggestedBuyZone: { min: number; max: number; optimal: number };
  scalpTrimCap: number;
  scalpTrimGainPct: number;
  outPriceCap: number;
  outPriceCapGainPct: number;
  hardStopLoss: number;
  stopRiskPct: number;
  riskRewardRatio: string;
  riskRewardNumeric: number;
  winProbEstPct: number;
  expectedValuePct: number;
  roundtripCostPct: number;
  recommendedAllocPct: number;
  suggestiveTimeWindow: string;
  capOutTimeLimit: string;
  optimalHoldingMinutes: string;
  intradayMicro?: IntradayMicroSnapshot;
  catalyst?: CatalystRiskSnapshot;
  brainDiagnostics: MarketWideBrainDiagnostics;
  thesis: string;
  riskFlags: string[];
  source: string;
  sleeves: string[];
  scannedAt: string;
}

export interface MarketWideScanResponse {
  success: boolean;
  mode: IntradayScanMode | string;
  excludePopular: boolean;
  scannedAt: string;
  scanTimeMs: number;
  cached?: boolean;
  universeCoverage: string;
  sourcesUsed: string[];
  totalMatchesAcrossMarket: number;
  sleevePoolCounts: Record<string, number>;
  candidatesDiscovered: number;
  candidatesFiltered: number;
  candidatesDeepVerified: number;
  hiddenGemsFound: number;
  positiveEvCount: number;
  shortSetupsFound?: number;
  toxicFlaggedCount?: number;
  marketRegime?: MarketRegimeSnapshot;
  outcomeStats?: ScanOutcomeSummary;
  brainWeights: Record<string, number>;
  picks: MarketWideIntradayPick[];
  error?: string;
}

export async function fetchMarketWideIntradayPicks(params?: {
  mode?: IntradayScanMode;
  limit?: number;
  excludePopular?: boolean;
  minDollarVol?: number;
  minPrice?: number;
  maxPrice?: number;
  deepVerify?: boolean;
  refresh?: boolean;
}): Promise<MarketWideScanResponse> {
  const sp = new URLSearchParams();
  if (params?.mode) sp.set('mode', params.mode);
  if (params?.limit != null) sp.set('limit', String(params.limit));
  if (params?.excludePopular != null) sp.set('excludePopular', String(params.excludePopular));
  if (params?.minDollarVol != null) sp.set('minDollarVol', String(params.minDollarVol));
  if (params?.minPrice != null) sp.set('minPrice', String(params.minPrice));
  if (params?.maxPrice != null) sp.set('maxPrice', String(params.maxPrice));
  if (params?.deepVerify != null) sp.set('deepVerify', String(params.deepVerify));
  if (params?.refresh) sp.set('refresh', 'true');

  return defaultApiClient.fetchWithRetry<MarketWideScanResponse>(
    `/api/intraday/scan?${sp.toString()}`,
    { maxRetries: 1, timeoutMs: 25000, skipCache: Boolean(params?.refresh) }
  );
}

export async function evaluateScanOutcomes(): Promise<ScanOutcomeSummary> {
  return defaultApiClient.fetchWithRetry<ScanOutcomeSummary>(
    '/api/intraday/outcomes/evaluate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxSymbols: 20 }),
      maxRetries: 1,
      timeoutMs: 22000,
      skipCache: true,
    }
  );
}
