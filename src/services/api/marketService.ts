/**
 * Market Data Operations: Ticker Search, Penny Stock Screening,
 * and Global Overview Heatmap Datasets.
 */

import { defaultApiClient } from "./client";
import { resolveTickerSymbol } from "./symbols";
import { 
  MarketOverviewResponse, 
  DataValidityAuditResult, 
  MicroCalibrationSnapshot,
  InstitutionalMedallionPipelineReport,
  GlobalNewsScanResponse,
  GlobalNewsEvent
} from "./types";

/**
 * Searches and resolves a ticker symbol across alias dictionaries, backend search, and AI fallback.
 */
export const searchTicker = async (
  query: string, 
  filters?: { exchange?: string; marketCap?: string; sector?: string }
): Promise<string | null> => {
  try {
    // 1. Instant resolution via client-side symbol map
    const resolved = resolveTickerSymbol(query);
    if (resolved !== query.toUpperCase().trim()) {
      return resolved;
    }

    // 2. Fast query to backend search (prioritize primary equity/ETF over futures/options)
    const searchResponse = await defaultApiClient.fetchWithRetry<any>(
      `/api/stock/search?q=${encodeURIComponent(query)}`
    );
    const items: any[] = searchResponse?.quotes?.length > 0
      ? searchResponse.quotes
      : (searchResponse?.results?.length > 0 ? searchResponse.results : []);
    if (items.length > 0) {
      const preferred = items.find((it) =>
        ['EQUITY', 'ETF', 'INDEX', 'CRYPTOCURRENCY'].includes(String(it?.quoteType || 'EQUITY').toUpperCase())
      );
      const chosen = preferred || items[0];
      return chosen.symbol || chosen.ticker || null;
    }

    // 3. Fallback AI resolution
    const cooldown = localStorage.getItem('quant_gemini_backoff');
    if (cooldown && Date.now() < parseInt(cooldown)) {
      return null;
    }

    try {
      const res = await fetch(`${defaultApiClient.getBaseUrl()}/api/ai/resolve-ticker`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.ticker && data.ticker.length < 10) {
          return data.ticker;
        }
      }
    } catch (apiError: any) {
      console.warn("AI Ticker resolution skipped:", apiError.message || apiError);
    }

    return null;
  } catch (error) {
    console.error("Search failed:", error);
    return null;
  }
};

/**
 * Fetches high-momentum low-priced equities for active day-trading simulations.
 */
export const fetchPennyStocks = async (): Promise<any[]> => {
  try {
    const res = await defaultApiClient.fetchWithRetry<any>('/api/stock/pennystocks');
    if (Array.isArray(res)) return res;
    if (res && Array.isArray(res.pennystocks)) return res.pennystocks;
    return [];
  } catch (error) {
    console.warn("Penny stocks fetch fallback used:", error);
    return [];
  }
};

/**
 * Fetches real-time multi-regional market asset overviews and indices.
 */
export const fetchMarketOverview = async (): Promise<MarketOverviewResponse> => {
  const cached = defaultApiClient.getMemoryCache<MarketOverviewResponse>('market_overview', 30000);
  if (cached) return cached;

  return defaultApiClient.deduplicate('market_overview', async () => {
    try {
      const data = await defaultApiClient.fetchWithRetry<any>('/api/market/overview');
      if (data && typeof data === 'object') {
        const result: MarketOverviewResponse = {
          us: Array.isArray(data.us) ? data.us : [],
          canada: Array.isArray(data.canada) ? data.canada : [],
          europe: Array.isArray(data.europe) ? data.europe : [],
          asia: Array.isArray(data.asia) ? data.asia : [],
          crypto: Array.isArray(data.crypto) ? data.crypto : [],
          commodities: Array.isArray(data.commodities) ? data.commodities : [],
          bonds: Array.isArray(data.bonds) ? data.bonds : [],
          indices: Array.isArray(data.indices) ? data.indices : []
        };
        defaultApiClient.setMemoryCache('market_overview', result);
        return result;
      }
    } catch (error) {
      console.warn("Market overview fetch unavailable:", error);
    }

    return {
      us: [],
      canada: [],
      europe: [],
      asia: [],
      crypto: [],
      commodities: [],
      bonds: [],
      indices: []
    };
  });
};

/**
 * Fetch Deep Data Validity & Provenance Audit for a ticker
 */
export const fetchDataValidityAudit = async (ticker: string): Promise<DataValidityAuditResult> => {
  const sym = encodeURIComponent(ticker.trim().toUpperCase());
  return defaultApiClient.fetchWithRetry<DataValidityAuditResult>(`/api/market/validate-source/${sym}`);
};

/**
 * Fetch Microsecond Calibration Telemetry Snapshot
 */
export const fetchMicroCalibrationSnapshot = async (ticker: string): Promise<MicroCalibrationSnapshot> => {
  const sym = encodeURIComponent(ticker.trim().toUpperCase());
  return defaultApiClient.fetchWithRetry<MicroCalibrationSnapshot>(`/api/market/micro-calibration-snapshot/${sym}`);
};

/**
 * Fetch Batch Data Validity Audit across major tickers
 */
export const fetchBatchDataValidity = async (tickers?: string[]): Promise<{ audits: DataValidityAuditResult[]; auditedAt: string }> => {
  const query = tickers && tickers.length > 0 ? `?tickers=${encodeURIComponent(tickers.join(','))}` : '';
  return defaultApiClient.fetchWithRetry<{ audits: DataValidityAuditResult[]; auditedAt: string }>(`/api/market/batch-validity${query}`);
};

/**
 * Fetch Institutional Data Engineering Medallion Pipeline & Lineage
 */
export const fetchInstitutionalDataPipeline = async (ticker: string): Promise<InstitutionalMedallionPipelineReport> => {
  const sym = encodeURIComponent(ticker.trim().toUpperCase());
  return defaultApiClient.fetchWithRetry<InstitutionalMedallionPipelineReport>(`/api/market/pipeline/${sym}`);
};

/**
 * Fetch Institutional Data Governance Assessment
 */
export const fetchInstitutionalGovernance = async (ticker?: string): Promise<any> => {
  const query = ticker ? `?ticker=${encodeURIComponent(ticker.trim().toUpperCase())}` : '';
  return defaultApiClient.fetchWithRetry<any>(`/api/market/governance${query}`);
};

/**
 * Fetch Worldwide News Scan & Market Projection Shock Engine
 */
export const fetchGlobalNewsScan = async (): Promise<GlobalNewsScanResponse> => {
  return defaultApiClient.fetchWithRetry<GlobalNewsScanResponse>('/api/market/global-news-scan');
};

/**
 * Trigger Real-time AI Analysis on custom breaking global news headline
 */
export const analyzeCustomNewsShock = async (params: {
  headline: string;
  summary?: string;
  region?: string;
  category?: string;
}): Promise<{ success: boolean; event: GlobalNewsEvent }> => {
  return defaultApiClient.post<{ success: boolean; event: GlobalNewsEvent }>(
    '/api/market/global-news-scan/analyze',
    params
  );
};

/**
 * Trigger Instant AI Model Deep Scan across global epicenters
 */
export const triggerInstantModelNewsScan = async (params?: {
  topic?: string;
  region?: string;
}): Promise<{ success: boolean; event: GlobalNewsEvent; message: string }> => {
  return defaultApiClient.post<{ success: boolean; event: GlobalNewsEvent; message: string }>(
    '/api/market/global-news-scan/instant-scan',
    params || {}
  );
};

/**
 * Connect to continuous Server-Sent Events stream for real-time global news scanning
 */
export const subscribeGlobalNewsStream = (
  onNewEvent: (event: GlobalNewsEvent) => void,
  onInit?: (data: GlobalNewsScanResponse) => void
): (() => void) => {
  try {
    const eventSource = new EventSource('/api/market/global-news-scan/stream');

    eventSource.onmessage = (e) => {
      try {
        const payload = JSON.parse(e.data);
        if (payload.type === 'INIT' && onInit) {
          onInit(payload.data);
        } else if (payload.type === 'NEW_EVENT' && onNewEvent) {
          onNewEvent(payload.data);
        }
      } catch (err) {
        console.warn("Error parsing news SSE payload:", err);
      }
    };

    eventSource.onerror = () => {
      // Browser handles auto-reconnect
    };

    return () => {
      eventSource.close();
    };
  } catch {
    return () => {};
  }
};

export interface StockInsiderTransaction {
  id: string;
  insiderName: string;
  title: string;
  transactionDate: string;
  type: string;
  isBuy: boolean;
  shares: number;
  price: number;
  totalValue: number;
  sharesOwnedFollowing: number;
  secFilingDate?: string;
  secLink?: string;
}

export interface InstitutionalWhaleFlow {
  fund: string;
  shares: string;
  pctHeld: string;
  action: string;
}

export interface StockInsiderIntelligence {
  ticker: string;
  currentPrice: number;
  insiderConviction: string;
  netScore: number;
  netBuyingPercent: number;
  netCashFlow: number;
  totalBoughtCash: number;
  totalSoldCash: number;
  clusterBuyingDetected: boolean;
  darkPoolSentiment: string;
  transactions: StockInsiderTransaction[];
  institutionalWhales: InstitutionalWhaleFlow[];
  hasOfficialFilings?: boolean;
  disclaimer?: string;
  isOfficialSecData?: boolean;
  source?: string;
}

export interface StockScenarioDetails {
  name: string;
  probabilityPct: number;
  targetPrice: number;
  expectedReturnPct: number;
  thesis: string;
  driver: string;
}

export interface StockFutureCatalyst {
  event: string;
  timeframe: string;
  impactRating: 'HIGH' | 'MEDIUM' | 'LOW';
  expectedVolExpansion: string;
}

export interface ProjectionPercentilePoint {
  day: number;
  date: string;
  spot: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

export interface FuzzyRuleTrigger {
  id: string;
  name: string;
  strength: number;
  driftTarget: number;
  volMultTarget: number;
  jumpMultTarget: number;
}

export interface FuzzyLogicSummary {
  regime: string;
  driftAdjustment: number;
  driftAdjustmentPct: number;
  volatilityMultiplier: number;
  jumpIntensityMultiplier: number;
  confidenceScore: number;
  confidenceLabel?: string;
  memberships?: Record<string, number>;
  activeRules: FuzzyRuleTrigger[];
  ruleCountEvaluated?: number;
  ruleCountActive?: number;
}

export interface ProjectionCalibrationMeta {
  dataSource?: string;
  barsSource?: string;
  historicalBarCount: number;
  realizedVolAnnualPct: number;
  ewmaVolAnnualPct: number;
  calibratedVolAnnualPct?: number;
  effectiveVolAnnualPct?: number;
  baseAnnualDriftPct?: number;
  effectiveAnnualDriftPct?: number;
  annualDriftPct: number;
  rsi14: number;
  atrPct: number;
  ema20: number;
  ema50: number;
  trendSlope20dPct?: number;
  relVolume20d?: number;
  skewness?: number;
  excessKurtosis?: number;
  jumpIntensity?: number;
  effectiveJumpIntensity?: number;
  dominantCycles?: number[];
  catalystBias?: number;
  bid?: number;
  ask?: number;
  spreadBps?: number;
  vwap: number;
  reliabilityScore: number;
  simulationsCount: number;
  mcSeed?: number;
}

export interface StockProjectionIntelligence {
  success: boolean;
  engine?: string;
  dataMode?: string;
  ticker: string;
  companyName: string;
  currency?: string;
  exchange?: string;
  currentPrice: number;
  previousClose?: number;
  change?: number;
  changePercent?: number;
  quoteMeta?: {
    source?: string;
    dataMode?: string;
    timestampUtc?: string;
    exchangeTimezone?: string;
    marketState?: string;
    isStale?: boolean;
    isCached?: boolean;
    currency?: string;
    exchange?: string;
  };
  newsCount: number;
  newsEvents: Array<{
    id: string;
    title: string;
    source: string;
    link?: string;
    pubDate?: string;
    sentiment_score: number;
    trade_bias?: string;
  }>;
  insiderIntelligence: StockInsiderIntelligence;
  fuzzyLogic?: FuzzyLogicSummary;
  monteCarloProjection: {
    daysAhead: number;
    paths?: number;
    expectedPriceMedian: number;
    expectedReturnPct: number;
    probProfitPct: number;
    var95Pct: number;
    cvar95Pct: number;
    targetHigh95: number;
    targetLow95: number;
    timeline: number[];
    percentileFan?: ProjectionPercentilePoint[];
    samplePaths: number[][];
    convergence?: {
      meanPrice: number;
      mcStdErrorMean: number;
      mcStdErrorMedian: number;
      relativeStdErrorPct: number;
      converged: boolean;
    };
    baselineComparison?: {
      baselineMedian: number;
      fuzzyMedian: number;
      deltaUsd: number;
      deltaPct: number;
      baselineAnnualDriftPct: number;
      effectiveAnnualDriftPct: number;
      baselineAnnualVolPct: number;
      effectiveAnnualVolPct: number;
    };
    sensitivity?: Array<{
      scenario: string;
      annualDriftPct: number;
      annualVolPct: number;
      p5: number;
      p50: number;
      p95: number;
      probLossPct: number;
    }>;
  };
  scenarioOverview: {
    baseCase: StockScenarioDetails;
    bullCase: StockScenarioDetails;
    bearCase: StockScenarioDetails;
  };
  catalysts: StockFutureCatalyst[];
  calibration?: ProjectionCalibrationMeta;
  disclaimer?: string;
  executionTimestamp: string;
}

export interface ForecastQueryOptions {
  days?: number;
  simulations?: number;
  range?: '1mo' | '3mo' | '6mo' | '1y' | '2y' | '5y';
  seed?: number;
}

/**
 * Fetch free-feed multi-scenario projection for any global stock,
 * powered by the Python Fuzzy Logic + Merton Jump-Diffusion Monte Carlo engine.
 */
export const fetchStockProjectionIntelligence = async (
  ticker: string,
  options?: ForecastQueryOptions
): Promise<StockProjectionIntelligence> => {
  const clean = ticker.trim().toUpperCase();
  const qs = new URLSearchParams();
  if (options?.days) qs.set('days', String(options.days));
  if (options?.simulations) qs.set('simulations', String(options.simulations));
  if (options?.range) qs.set('range', options.range);
  if (options?.seed !== undefined) qs.set('seed', String(options.seed));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return defaultApiClient.fetchWithRetry<StockProjectionIntelligence>(
    `/api/stock/projection/${encodeURIComponent(clean)}${suffix}`,
    { timeoutMs: 28000, maxRetries: 1, skipCache: true }
  );
};

/**
 * Direct client for the unified global Fuzzy Logic + Monte Carlo backend forecast endpoint.
 */
export const fetchBackendForecast = async (
  ticker: string,
  options?: ForecastQueryOptions
): Promise<StockProjectionIntelligence> => {
  const clean = ticker.trim().toUpperCase();
  const qs = new URLSearchParams();
  if (options?.days) qs.set('days', String(options.days));
  if (options?.simulations) qs.set('simulations', String(options.simulations));
  if (options?.range) qs.set('range', options.range);
  if (options?.seed !== undefined) qs.set('seed', String(options.seed));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return defaultApiClient.fetchWithRetry<StockProjectionIntelligence>(
    `/api/forecast/${encodeURIComponent(clean)}${suffix}`,
    { timeoutMs: 28000, maxRetries: 1, skipCache: true }
  );
};

/**
 * Fetch dedicated SEC Form 4 insider trading intelligence for any stock.
 */
export const fetchStockInsiderIntelligence = async (
  ticker: string
): Promise<StockInsiderIntelligence> => {
  const clean = ticker.trim().toUpperCase();
  try {
    const res = await fetch(`/api/stock/insider/${encodeURIComponent(clean)}`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    console.warn(`Failed fetching insider filings for ${clean}:`, err);
    return {
      ticker: clean,
      currentPrice: 0,
      insiderConviction: 'UNAVAILABLE',
      netScore: 0,
      netBuyingPercent: 0,
      netCashFlow: 0,
      totalBoughtCash: 0,
      totalSoldCash: 0,
      clusterBuyingDetected: false,
      darkPoolSentiment: 'UNAVAILABLE',
      transactions: [],
      institutionalWhales: [],
      hasOfficialFilings: false,
      disclaimer: `Official insider transaction disclosures are currently unavailable for ${clean}.`
    };
  }
};

