import { Router, Request, Response } from 'express';

export const marketRouter = Router();

/**
 * Metadata-only security master catalog (no hardcoded prices, market caps, P/E, or betas).
 */
export const EXPANDED_STOCK_CATALOG: Record<string, { name: string; sector: string; industry: string }> = {
  AAPL: { name: 'Apple Inc.', sector: 'Technology', industry: 'Consumer Electronics' },
  MSFT: { name: 'Microsoft Corporation', sector: 'Technology', industry: 'Software - Infrastructure' },
  NVDA: { name: 'NVIDIA Corporation', sector: 'Technology', industry: 'Semiconductors' },
  GOOGL: { name: 'Alphabet Inc.', sector: 'Communication Services', industry: 'Internet Content & Information' },
  AMZN: { name: 'Amazon.com, Inc.', sector: 'Consumer Cyclical', industry: 'Internet Retail' },
  META: { name: 'Meta Platforms, Inc.', sector: 'Communication Services', industry: 'Internet Content & Information' },
  TSLA: { name: 'Tesla, Inc.', sector: 'Consumer Cyclical', industry: 'Auto Manufacturers' },
  AVGO: { name: 'Broadcom Inc.', sector: 'Technology', industry: 'Semiconductors' },
  AMD: { name: 'Advanced Micro Devices, Inc.', sector: 'Technology', industry: 'Semiconductors' },
  NFLX: { name: 'Netflix, Inc.', sector: 'Communication Services', industry: 'Entertainment' },
  JPM: { name: 'JPMorgan Chase & Co.', sector: 'Financial Services', industry: 'Banks - Diversified' },
  BAC: { name: 'Bank of America Corporation', sector: 'Financial Services', industry: 'Banks - Diversified' },
  GS: { name: 'The Goldman Sachs Group, Inc.', sector: 'Financial Services', industry: 'Capital Markets' },
  V: { name: 'Visa Inc.', sector: 'Financial Services', industry: 'Credit Services' },
  MA: { name: 'Mastercard Incorporated', sector: 'Financial Services', industry: 'Credit Services' },
  BRK: { name: 'Berkshire Hathaway Inc.', sector: 'Financial Services', industry: 'Insurance - Diversified' },
  'BRK-B': { name: 'Berkshire Hathaway Inc. (Class B)', sector: 'Financial Services', industry: 'Insurance - Diversified' },
  UNH: { name: 'UnitedHealth Group Incorporated', sector: 'Healthcare', industry: 'Healthcare Plans' },
  JNJ: { name: 'Johnson & Johnson', sector: 'Healthcare', industry: 'Drug Manufacturers - General' },
  LLY: { name: 'Eli Lilly and Company', sector: 'Healthcare', industry: 'Drug Manufacturers - General' },
  XOM: { name: 'Exxon Mobil Corporation', sector: 'Energy', industry: 'Oil & Gas Integrated' },
  CVX: { name: 'Chevron Corporation', sector: 'Energy', industry: 'Oil & Gas Integrated' },
  COST: { name: 'Costco Wholesale Corporation', sector: 'Consumer Defensive', industry: 'Discount Stores' },
  WMT: { name: 'Walmart Inc.', sector: 'Consumer Defensive', industry: 'Discount Stores' },
  SPY: { name: 'SPDR S&P 500 ETF Trust', sector: 'ETF', industry: 'Large Blend' },
  QQQ: { name: 'Invesco QQQ Trust', sector: 'ETF', industry: 'Large Growth' },
  IWM: { name: 'iShares Russell 2000 ETF', sector: 'ETF', industry: 'Small Blend' },
  DIA: { name: 'SPDR Dow Jones Industrial Average ETF', sector: 'ETF', industry: 'Large Value' },
  GLD: { name: 'SPDR Gold Shares', sector: 'ETF', industry: 'Commodities' },
  GDX: { name: 'VanEck Gold Miners ETF', sector: 'ETF', industry: 'Equity Precious Metals' },
  SLV: { name: 'iShares Silver Trust', sector: 'ETF', industry: 'Commodities' },
  TLT: { name: 'iShares 20+ Year Treasury Bond ETF', sector: 'ETF', industry: 'Long Government' },
  USO: { name: 'United States Oil Fund', sector: 'ETF', industry: 'Commodities' },
  'RY.TO': { name: 'Royal Bank of Canada', sector: 'Financial Services', industry: 'Banks - Diversified' },
  'TD.TO': { name: 'The Toronto-Dominion Bank', sector: 'Financial Services', industry: 'Banks - Diversified' },
  'BNS.TO': { name: 'The Bank of Nova Scotia', sector: 'Financial Services', industry: 'Banks - Diversified' },
  'BMO.TO': { name: 'Bank of Montreal', sector: 'Financial Services', industry: 'Banks - Diversified' },
  'SHOP.TO': { name: 'Shopify Inc.', sector: 'Technology', industry: 'Software - Application' },
  'ENB.TO': { name: 'Enbridge Inc.', sector: 'Energy', industry: 'Oil & Gas Midstream' },
  'CNQ.TO': { name: 'Canadian Natural Resources Limited', sector: 'Energy', industry: 'Oil & Gas E&P' },
  'BTC-USD': { name: 'Bitcoin', sector: 'Cryptocurrency', industry: 'Digital Asset' },
  'ETH-USD': { name: 'Ethereum', sector: 'Cryptocurrency', industry: 'Digital Asset' },
  'SOL-USD': { name: 'Solana', sector: 'Cryptocurrency', industry: 'Digital Asset' },
  'XRP-USD': { name: 'XRP', sector: 'Cryptocurrency', industry: 'Digital Asset' },
  'ADA-USD': { name: 'Cardano', sector: 'Cryptocurrency', industry: 'Digital Asset' },
  'DOGE-USD': { name: 'Dogecoin', sector: 'Cryptocurrency', industry: 'Digital Asset' },
  PLTR: { name: 'Palantir Technologies Inc.', sector: 'Technology', industry: 'Software - Infrastructure' },
  SOFI: { name: 'SoFi Technologies, Inc.', sector: 'Financial Services', industry: 'Credit Services' },
  NIO: { name: 'NIO Inc.', sector: 'Consumer Cyclical', industry: 'Auto Manufacturers' },
  SNAP: { name: 'Snap Inc.', sector: 'Communication Services', industry: 'Internet Content & Information' },
  RIVN: { name: 'Rivian Automotive, Inc.', sector: 'Consumer Cyclical', industry: 'Auto Manufacturers' },
  PLUG: { name: 'Plug Power Inc.', sector: 'Industrials', industry: 'Electrical Equipment & Parts' },
  LCID: { name: 'Lucid Group, Inc.', sector: 'Consumer Cyclical', industry: 'Auto Manufacturers' },
  BBD: { name: 'Banco Bradesco S.A.', sector: 'Financial Services', industry: 'Banks - Regional' },
  SIRI: { name: 'Sirius XM Holdings Inc.', sector: 'Communication Services', industry: 'Entertainment' },
  GRAB: { name: 'Grab Holdings Limited', sector: 'Technology', industry: 'Software - Application' },
  NOK: { name: 'Nokia Oyj', sector: 'Technology', industry: 'Communication Equipment' },
  ERIC: { name: 'Telefonaktiebolaget LM Ericsson', sector: 'Technology', industry: 'Communication Equipment' },
};

const ALLOWED_HOSTS = new Set<string>([
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'api.coinbase.com',
  'www.sec.gov',
  'data.sec.gov',
  'feeds.finance.yahoo.com',
  'news.google.com',
]);

const ALLOWED_RANGES = new Set<string>(['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y', '5y', 'max']);
const ALLOWED_INTERVALS = new Set<string>(['1m', '5m', '15m', '30m', '60m', '1d', '1wk', '1mo']);
const TICKER_REGEX = /^[A-Z0-9.\-^=]{1,16}$/i;
const MAX_BATCH_TICKERS = 12;
const MAX_SEARCH_QUERY = 32;

const USER_AGENT_BROWSER =
  'Mozilla/5.0 (compatible; QuantMarketFeed/2.0; +https://finance.yahoo.com)';
const SEC_USER_AGENT =
  process.env.SEC_EDGAR_USER_AGENT || 'QuantResearchTerminal contact@quant-terminal.local';

export interface CleansedBar {
  date: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  adjClose: number;
  volume: number;
}

export interface DataQualityReport {
  rawBars: number;
  cleanBars: number;
  droppedBars: number;
  hasAdjClose: boolean;
}

export interface YahooChartResult {
  ticker: string;
  currency: string;
  exchangeName: string;
  companyName: string;
  marketState: string;
  currentPrice: number;
  previousClose: number;
  change: number;
  changePercent: number;
  dayHigh: number;
  dayLow: number;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  volume: number;
  exchangeTimestamp: string;
  bars: CleansedBar[];
  dataQuality: DataQualityReport;
  source: string;
  latencyMs: number;
}

interface SourceSample {
  source: string;
  price: number;
  latency_ms: number;
  change: number;
  changePercent: number;
  volume: number;
  high: number;
  low: number;
  timestamp: string;
  companyName?: string;
}

// ---------------------------------------------------------------------------
// Validation & Safe Networking Helpers
// ---------------------------------------------------------------------------

function sanitizeTicker(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (!TICKER_REGEX.test(cleaned)) return null;
  return cleaned;
}

function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

async function safeFetch(
  urlStr: string,
  options: { timeoutMs?: number; headers?: Record<string, string> } = {}
): Promise<{ response: globalThis.Response; latencyMs: number }> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`Disallowed upstream host or protocol: ${parsed.hostname}`);
  }
  const timeoutMs = options.timeoutMs ?? 6000;
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(parsed.toString(), {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT_BROWSER,
        Accept: 'application/json, text/xml, application/xml, text/plain;q=0.9',
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const latencyMs = Math.max(1, Date.now() - start);
    return { response, latencyMs };
  } finally {
    clearTimeout(timer);
  }
}

function finitePositive(val: unknown): number | null {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 127 ? String.fromCharCode(n) : ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

// Deterministic Mulberry32 PRNG (no Math.random())
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------------
// Ch. 7.5 & 8.5 OHLCV Cleansing Pipeline
// ---------------------------------------------------------------------------

function cleanseYahooBars(
  timestamps: unknown[],
  quote: {
    open?: unknown[];
    high?: unknown[];
    low?: unknown[];
    close?: unknown[];
    volume?: unknown[];
  },
  adjCloseArr: unknown[] | null
): { bars: CleansedBar[]; dataQuality: DataQualityReport } {
  const hasAdjClose = Array.isArray(adjCloseArr) && adjCloseArr.length > 0;
  const rawBars = Array.isArray(timestamps) ? timestamps.length : 0;
  const prelim: CleansedBar[] = [];

  for (let i = 0; i < rawBars; i++) {
    const tsSec = Number(timestamps[i]);
    if (!Number.isFinite(tsSec) || tsSec <= 0) continue;

    const rawClose = finitePositive(quote.close?.[i]);
    const rawAdj = hasAdjClose ? finitePositive(adjCloseArr?.[i]) : null;
    const adjClose = rawAdj ?? rawClose;
    if (adjClose === null) continue;

    const close = rawClose ?? adjClose;
    const open = finitePositive(quote.open?.[i]) ?? close;
    const rawHigh = finitePositive(quote.high?.[i]) ?? Math.max(open, close);
    const rawLow = finitePositive(quote.low?.[i]) ?? Math.min(open, close);

    // Clamp OHLC integrity: low <= min(open, close) <= max(open, close) <= high
    const high = Math.max(rawHigh, open, close);
    const low = Math.min(rawLow, open, close);
    const rawVol = Number(quote.volume?.[i]);
    const volume = Number.isFinite(rawVol) && rawVol >= 0 ? Math.round(rawVol) : 0;

    const tsMs = tsSec * 1000;
    const date = new Date(tsMs).toISOString().slice(0, 10);

    prelim.push({
      date,
      timestamp: tsMs,
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      adjClose: Number(adjClose.toFixed(4)),
      volume,
    });
  }

  // Drop uncorroborated single-bar spikes (>80% deviation from neighbor median)
  const cleanBars: CleansedBar[] = [];
  for (let i = 0; i < prelim.length; i++) {
    const cur = prelim[i];
    if (i > 0 && i < prelim.length - 1) {
      const neighbors = [prelim[i - 1].adjClose, prelim[i + 1].adjClose];
      const refMed = median(neighbors);
      if (refMed > 0) {
        const diffCur = Math.abs(cur.adjClose - refMed) / refMed;
        const diffNeighbors = Math.abs(prelim[i - 1].adjClose - prelim[i + 1].adjClose) / refMed;
        // Neighboring bars agree with each other while current bar spikes >80%
        if (diffCur > 0.8 && diffNeighbors < 0.25) {
          continue;
        }
      }
    }
    cleanBars.push(cur);
  }

  return {
    bars: cleanBars,
    dataQuality: {
      rawBars,
      cleanBars: cleanBars.length,
      droppedBars: rawBars - cleanBars.length,
      hasAdjClose,
    },
  };
}

// ---------------------------------------------------------------------------
// Upstream Fetchers (Verified Live Feeds)
// ---------------------------------------------------------------------------

const yahooCache = new Map<string, { expiresAt: number; data: YahooChartResult }>();

async function fetchYahooChart(
  ticker: string,
  range = '3mo',
  interval = '1d',
  preferredHost: 'query1.finance.yahoo.com' | 'query2.finance.yahoo.com' = 'query1.finance.yahoo.com',
  skipCache = false
): Promise<YahooChartResult> {
  const safeRange = ALLOWED_RANGES.has(range) ? range : '3mo';
  const safeInterval = ALLOWED_INTERVALS.has(interval) ? interval : '1d';
  const cacheKey = `${preferredHost}:${ticker}:${safeRange}:${safeInterval}`;

  if (!skipCache) {
    const cached = yahooCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
  }

  const hosts: Array<'query1.finance.yahoo.com' | 'query2.finance.yahoo.com'> =
    preferredHost === 'query1.finance.yahoo.com'
      ? ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']
      : ['query2.finance.yahoo.com', 'query1.finance.yahoo.com'];

  let lastErr: unknown = new Error(`Yahoo chart unavailable for ${ticker}`);
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?range=${encodeURIComponent(safeRange)}&interval=${encodeURIComponent(safeInterval)}&includeAdjustedClose=true`;
      const { response, latencyMs } = await safeFetch(url, { timeoutMs: 6500 });
      if (!response.ok) {
        lastErr = new Error(`${host} HTTP ${response.status} for ${ticker}`);
        continue;
      }
      const json: any = await response.json();
      const result = json?.chart?.result?.[0];
      if (!result || !result.meta) {
        lastErr = new Error(`${host} empty chart payload for ${ticker}`);
        continue;
      }

      const meta = result.meta;
      const timestamps: unknown[] = Array.isArray(result.timestamp) ? result.timestamp : [];
      const quoteObj = result.indicators?.quote?.[0] || {};
      const adjObj = result.indicators?.adjclose?.[0]?.adjclose || null;
      const { bars, dataQuality } = cleanseYahooBars(timestamps, quoteObj, adjObj);

      const metaPrice = finitePositive(meta.regularMarketPrice);
      const lastBarPrice = bars.length > 0 ? bars[bars.length - 1].close : null;
      const currentPrice = metaPrice ?? lastBarPrice;
      if (currentPrice === null) {
        lastErr = new Error(`${host} returned no valid positive price for ${ticker}`);
        continue;
      }

      const prevBar = bars.length >= 2 ? bars[bars.length - 2].close : null;
      const previousClose =
        finitePositive(meta.chartPreviousClose) ??
        finitePositive(meta.previousClose) ??
        prevBar ??
        currentPrice;

      const change = Number((currentPrice - previousClose).toFixed(4));
      const changePercent = previousClose > 0 ? Number(((change / previousClose) * 100).toFixed(4)) : 0;

      const lastBar = bars.length > 0 ? bars[bars.length - 1] : null;
      const dayHigh = finitePositive(meta.regularMarketDayHigh) ?? lastBar?.high ?? currentPrice;
      const dayLow = finitePositive(meta.regularMarketDayLow) ?? lastBar?.low ?? currentPrice;
      const rawVol = Number(meta.regularMarketVolume);
      const volume = Number.isFinite(rawVol) && rawVol >= 0 ? Math.round(rawVol) : lastBar?.volume ?? 0;

      const marketTimeSec = Number(meta.regularMarketTime);
      const exchangeTimestamp =
        Number.isFinite(marketTimeSec) && marketTimeSec > 0
          ? new Date(marketTimeSec * 1000).toISOString()
          : new Date().toISOString();

      const catalogMeta = EXPANDED_STOCK_CATALOG[ticker];
      const data: YahooChartResult = {
        ticker,
        currency: typeof meta.currency === 'string' ? meta.currency : 'USD',
        exchangeName: typeof meta.exchangeName === 'string' ? meta.exchangeName : 'EXCHANGE',
        companyName:
          (typeof meta.longName === 'string' && meta.longName) ||
          (typeof meta.shortName === 'string' && meta.shortName) ||
          catalogMeta?.name ||
          ticker,
        marketState: typeof meta.marketState === 'string' ? meta.marketState : 'UNKNOWN',
        currentPrice: Number(currentPrice.toFixed(4)),
        previousClose: Number(previousClose.toFixed(4)),
        change,
        changePercent,
        dayHigh: Number(dayHigh.toFixed(4)),
        dayLow: Number(dayLow.toFixed(4)),
        fiftyTwoWeekHigh: finitePositive(meta.fiftyTwoWeekHigh),
        fiftyTwoWeekLow: finitePositive(meta.fiftyTwoWeekLow),
        volume,
        exchangeTimestamp,
        bars,
        dataQuality,
        source: host === 'query1.finance.yahoo.com' ? 'Yahoo Finance v8 (q1)' : 'Yahoo Finance v8 (q2)',
        latencyMs,
      };

      yahooCache.set(cacheKey, { expiresAt: Date.now() + 20_000, data });
      return data;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function fetchYahooSingleHost(
  ticker: string,
  host: 'query1.finance.yahoo.com' | 'query2.finance.yahoo.com'
): Promise<SourceSample> {
  const url = `https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?range=5d&interval=1d&includeAdjustedClose=true`;
  const { response, latencyMs } = await safeFetch(url, { timeoutMs: 5500 });
  if (!response.ok) throw new Error(`${host} HTTP ${response.status}`);
  const json: any = await response.json();
  const result = json?.chart?.result?.[0];
  const meta = result?.meta;
  if (!meta) throw new Error(`${host} empty meta`);

  const price = finitePositive(meta.regularMarketPrice);
  if (price === null) throw new Error(`${host} invalid price`);
  const prevClose =
    finitePositive(meta.chartPreviousClose) ?? finitePositive(meta.previousClose) ?? price;
  const change = Number((price - prevClose).toFixed(4));
  const changePercent = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(4)) : 0;
  const marketTimeSec = Number(meta.regularMarketTime);
  const rawVol = Number(meta.regularMarketVolume);

  return {
    source: host === 'query1.finance.yahoo.com' ? 'Yahoo Finance v8 (Primary)' : 'Yahoo Finance v8 (Secondary)',
    price,
    latency_ms: latencyMs,
    change,
    changePercent,
    volume: Number.isFinite(rawVol) && rawVol >= 0 ? Math.round(rawVol) : 0,
    high: finitePositive(meta.regularMarketDayHigh) ?? price,
    low: finitePositive(meta.regularMarketDayLow) ?? price,
    timestamp:
      Number.isFinite(marketTimeSec) && marketTimeSec > 0
        ? new Date(marketTimeSec * 1000).toISOString()
        : new Date().toISOString(),
    companyName:
      (typeof meta.longName === 'string' && meta.longName) ||
      (typeof meta.shortName === 'string' && meta.shortName) ||
      EXPANDED_STOCK_CATALOG[ticker]?.name ||
      ticker,
  };
}

async function fetchCoinbaseSpot(ticker: string): Promise<SourceSample | null> {
  if (!/^[A-Z0-9]{2,10}-USD$/.test(ticker)) return null;
  const url = `https://api.coinbase.com/v2/prices/${encodeURIComponent(ticker)}/spot`;
  const { response, latencyMs } = await safeFetch(url, { timeoutMs: 4500 });
  if (!response.ok) return null;
  const json: any = await response.json();
  const price = finitePositive(json?.data?.amount);
  if (price === null) return null;
  return {
    source: 'Coinbase Spot API',
    price,
    latency_ms: latencyMs,
    change: 0,
    changePercent: 0,
    volume: 0,
    high: price,
    low: price,
    timestamp: new Date().toISOString(),
    companyName: EXPANDED_STOCK_CATALOG[ticker]?.name || ticker,
  };
}

// ---------------------------------------------------------------------------
// SEC EDGAR Helper Cache (US Equities Only)
// ---------------------------------------------------------------------------

let secTickerMapCache: { expiresAt: number; map: Map<string, { cik: string; title: string }> } | null = null;

async function lookupSecCik(ticker: string): Promise<{ cik: string; title: string } | null> {
  if (ticker.includes('.') || ticker.startsWith('^') || ticker.includes('=')) return null;
  if (secTickerMapCache && secTickerMapCache.expiresAt > Date.now()) {
    return secTickerMapCache.map.get(ticker) ?? null;
  }
  try {
    const { response } = await safeFetch('https://www.sec.gov/files/company_tickers.json', {
      timeoutMs: 6500,
      headers: { 'User-Agent': SEC_USER_AGENT },
    });
    if (!response.ok) return null;
    const json: Record<string, { cik_str: number; ticker: string; title: string }> = await response.json();
    const map = new Map<string, { cik: string; title: string }>();
    for (const entry of Object.values(json)) {
      if (entry && typeof entry.ticker === 'string' && Number.isFinite(entry.cik_str)) {
        const padded = String(entry.cik_str).padStart(10, '0');
        map.set(entry.ticker.toUpperCase(), { cik: padded, title: String(entry.title || '') });
      }
    }
    secTickerMapCache = { expiresAt: Date.now() + 6 * 3600_000, map };
    return map.get(ticker) ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Live RSS News & Deterministic Lexicon Sentiment
// ---------------------------------------------------------------------------

interface NewsItem {
  id: string;
  title: string;
  source: string;
  url: string;
  publishedAt: string;
  summary: string;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  sentimentScore: number;
  tickers: string[];
}

const POSITIVE_TERMS = [
  'beat', 'beats', 'surge', 'surges', 'rally', 'rallies', 'gain', 'gains', 'upgrade',
  'upgraded', 'growth', 'record', 'profit', 'bullish', 'outperform', 'soar', 'soars',
  'strong', 'boost', 'boosts', 'dividend', 'buyback', 'expansion', 'breakthrough', 'up',
];

const NEGATIVE_TERMS = [
  'miss', 'misses', 'plunge', 'plunges', 'drop', 'drops', 'fall', 'falls', 'downgrade',
  'downgraded', 'loss', 'losses', 'bearish', 'underperform', 'cut', 'cuts', 'lawsuit',
  'probe', 'recall', 'decline', 'declines', 'weak', 'slump', 'warning', 'down', 'debt',
];

function scoreHeadlineSentiment(text: string): { score: number; label: 'BULLISH' | 'BEARISH' | 'NEUTRAL' } {
  const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  let pos = 0;
  let neg = 0;
  for (const t of tokens) {
    if (POSITIVE_TERMS.includes(t)) pos++;
    if (NEGATIVE_TERMS.includes(t)) neg++;
  }
  const total = pos + neg;
  if (total === 0) return { score: 0, label: 'NEUTRAL' };
  const raw = (pos - neg) / total;
  const rounded = Number(raw.toFixed(3));
  if (rounded > 0.15) return { score: rounded, label: 'BULLISH' };
  if (rounded < -0.15) return { score: rounded, label: 'BEARISH' };
  return { score: rounded, label: 'NEUTRAL' };
}

function parseRssItems(xml: string, fallbackSource: string, requestedTicker?: string): NewsItem[] {
  const items: NewsItem[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];

  for (let i = 0; i < Math.min(itemMatches.length, 25); i++) {
    const block = itemMatches[i];
    const titleMatch = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const linkMatch = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const pubDateMatch = block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i);
    const descMatch = block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
    const srcMatch = block.match(/<source\b[^>]*>([\s\S]*?)<\/source>/i);

    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
    const rawLink = linkMatch ? decodeXmlEntities(linkMatch[1]) : '';
    const url = sanitizeHttpUrl(rawLink);
    if (!title || !url) continue;

    const summary = descMatch ? decodeXmlEntities(descMatch[1]).slice(0, 280) : '';
    const source = srcMatch ? decodeXmlEntities(srcMatch[1]) : fallbackSource;
    const parsedDate = pubDateMatch ? new Date(decodeXmlEntities(pubDateMatch[1])) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString()
      : parsedDate.toISOString();

    const { score, label } = scoreHeadlineSentiment(`${title} ${summary}`);
    items.push({
      id: `${hashSeed(url)}-${i}`,
      title,
      source: source || fallbackSource,
      url,
      publishedAt,
      summary,
      sentiment: label,
      sentimentScore: score,
      tickers: requestedTicker ? [requestedTicker] : [],
    });
  }
  return items;
}

async function fetchLiveNews(ticker?: string): Promise<NewsItem[]> {
  const urls: Array<{ url: string; label: string }> = ticker
    ? [
        {
          url: `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(ticker)}&region=US&lang=en-US`,
          label: 'Yahoo Finance RSS',
        },
        {
          url: `https://news.google.com/rss/search?q=${encodeURIComponent(`${ticker} stock`)}&hl=en-US&gl=US&ceid=US:en`,
          label: 'Google News RSS',
        },
      ]
    : [
        {
          url: 'https://news.google.com/rss/search?q=stock+market+earnings+fed&hl=en-US&gl=US&ceid=US:en',
          label: 'Google News RSS',
        },
        {
          url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=SPY,AAPL,NVDA&region=US&lang=en-US',
          label: 'Yahoo Finance RSS',
        },
      ];

  const collected: NewsItem[] = [];
  const seenUrls = new Set<string>();

  for (const feed of urls) {
    try {
      const { response } = await safeFetch(feed.url, { timeoutMs: 5500 });
      if (!response.ok) continue;
      const xml = await response.text();
      const parsed = parseRssItems(xml, feed.label, ticker);
      for (const item of parsed) {
        if (!seenUrls.has(item.url)) {
          seenUrls.add(item.url);
          collected.push(item);
        }
      }
      if (collected.length >= 15) break;
    } catch {
      // Try next verified RSS feed
    }
  }

  return collected.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, 20);
}

// ---------------------------------------------------------------------------
// Statistical Helpers
// ---------------------------------------------------------------------------

function computeSma(values: number[], period: number): number | null {
  if (values.length < period || period <= 0) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  return sum / period;
}

function computeRsi(values: number[], period = 14): number | null {
  if (values.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.max(0, Math.min(sortedAsc.length - 1, Math.floor((sortedAsc.length - 1) * p)));
  return sortedAsc[idx];
}

// ---------------------------------------------------------------------------
// 1. GET /stock/live-data/:ticker
// ---------------------------------------------------------------------------
marketRouter.get('/stock/live-data/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }
  const rawRange = typeof req.query.range === 'string' ? req.query.range : '3mo';
  const rawInterval = typeof req.query.interval === 'string' ? req.query.interval : '1d';

  try {
    const data = await fetchYahooChart(ticker, rawRange, rawInterval);
    return res.json({
      ticker: data.ticker,
      quote: {
        ticker: data.ticker,
        currentPrice: data.currentPrice,
        change: data.change,
        changePercent: data.changePercent,
        companyName: data.companyName,
        volume: data.volume,
        high: data.dayHigh,
        low: data.dayLow,
        source: data.source,
        timestamp: data.exchangeTimestamp,
        currency: data.currency,
        previousClose: data.previousClose,
        marketState: data.marketState,
      },
      bars: data.bars,
      dataQuality: data.dataQuality,
      isLiveMarketData: true,
      exchangeTimestamp: data.exchangeTimestamp,
    });
  } catch (err: any) {
    return res.status(503).json({
      error: `Live market data unavailable for ${ticker}.`,
      details: err?.message || 'Upstream unavailable',
      isLiveMarketData: false,
    });
  }
});

// ---------------------------------------------------------------------------
// 2. GET /stock/continuous-correction/:ticker
// ---------------------------------------------------------------------------
marketRouter.get('/stock/continuous-correction/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }
  const startedAt = Date.now();

  const tasks: Array<Promise<SourceSample | null>> = [
    fetchYahooSingleHost(ticker, 'query1.finance.yahoo.com').catch(() => null),
    fetchYahooSingleHost(ticker, 'query2.finance.yahoo.com').catch(() => null),
  ];
  if (/^[A-Z0-9]{2,10}-USD$/.test(ticker)) {
    tasks.push(fetchCoinbaseSpot(ticker).catch(() => null));
  }

  const results = await Promise.all(tasks);
  const valid = results.filter((s): s is SourceSample => s !== null && Number.isFinite(s.price) && s.price > 0);

  if (valid.length === 0) {
    return res.status(503).json({
      success: false,
      ticker,
      error: `No live pricing source responded for ${ticker}.`,
    });
  }

  const prices = valid.map((v) => v.price);
  const medPrice = median(prices);

  let outliersDetected = 0;
  const inliers = valid.filter((v) => {
    const dev = medPrice > 0 ? Math.abs(v.price - medPrice) / medPrice : 0;
    if (dev > 0.02) {
      outliersDetected++;
      return false;
    }
    return true;
  });
  const pool = inliers.length > 0 ? inliers : valid;

  // Inverse-latency weighted consensus
  let weightSum = 0;
  let weightedSum = 0;
  for (const s of pool) {
    const w = 1 / Math.max(10, s.latency_ms);
    weightSum += w;
    weightedSum += s.price * w;
  }
  const rawConsensusPrice = weightSum > 0 ? weightedSum / weightSum : medPrice;

  const primary = pool[0];
  const primaryPrice = primary.price;
  const minP = Math.min(...pool.map((s) => s.price));
  const maxP = Math.max(...pool.map((s) => s.price));
  const spreadAcrossApis = Number((maxP - minP).toFixed(4));

  const variance =
    pool.length > 1
      ? pool.reduce((acc, s) => acc + Math.pow(s.price - rawConsensusPrice, 2), 0) / (pool.length - 1)
      : 0;
  const stdDev = Math.sqrt(variance);
  const measurementNoise = Math.max(variance, Math.pow(rawConsensusPrice * 0.0005, 2));
  const processNoise = Math.pow(rawConsensusPrice * 0.0008, 2);
  const kalmanGain = Number((processNoise / (processNoise + measurementNoise)).toFixed(4));
  const correctedPrice = Number((primaryPrice + kalmanGain * (rawConsensusPrice - primaryPrice)).toFixed(4));

  const correctionDelta = Number((correctedPrice - primaryPrice).toFixed(4));
  const correctionDeltaPercent =
    primaryPrice > 0 ? Number(((correctionDelta / primaryPrice) * 100).toFixed(4)) : 0;
  const spreadRatio = rawConsensusPrice > 0 ? spreadAcrossApis / rawConsensusPrice : 0;
  const reconciliationScore = Number(
    Math.max(0, Math.min(100, 100 - spreadRatio * 5000 - outliersDetected * 12)).toFixed(1)
  );
  const noiseReductionDb =
    pool.length > 1 && stdDev > 0
      ? Number((20 * Math.log10(Math.max(1, pool.length) / Math.max(0.1, 1 - kalmanGain))).toFixed(2))
      : 0;

  const change = primary.change;
  const changePercent = primary.changePercent;

  return res.json({
    success: true,
    ticker,
    currentPrice: correctedPrice,
    correctedPrice,
    rawConsensusPrice: Number(rawConsensusPrice.toFixed(4)),
    primaryPrice: Number(primaryPrice.toFixed(4)),
    change,
    changePercent,
    correctionDelta,
    correctionDeltaPercent,
    kalmanGain,
    confidenceInterval95: Number((1.96 * stdDev).toFixed(4)),
    noiseReductionDb,
    spreadAcrossApis,
    reconciliationScore,
    sourcesCount: valid.length,
    outliersDetected,
    activeSources: valid.map((s) => ({
      source: s.source,
      price: Number(s.price.toFixed(4)),
      latency_ms: s.latency_ms,
      timestamp: s.timestamp,
      status: medPrice > 0 && Math.abs(s.price - medPrice) / medPrice > 0.02 ? 'OUTLIER' : 'VERIFIED',
    })),
    streamHealth: valid.length >= 2 ? 'OPTIMAL' : 'SINGLE_SOURCE',
    companyName: primary.companyName || EXPANDED_STOCK_CATALOG[ticker]?.name || ticker,
    volume: primary.volume,
    high: primary.high,
    low: primary.low,
    isContinuouslyCorrected: true,
    correctionEngine: 'Inverse-Latency Kalman Consensus',
    executionTimeMs: Math.max(1, Date.now() - startedAt),
    timestamp: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// 3. GET /market/global-live-quotes
// ---------------------------------------------------------------------------
const DEFAULT_GLOBAL_TICKERS = [
  'AAPL', 'MSFT', 'NVDA', 'SPY', 'QQQ', 'RY.TO', 'SHOP.TO', 'BTC-USD', 'ETH-USD', 'GLD',
];

marketRouter.get('/market/global-live-quotes', async (req: Request, res: Response) => {
  const rawList = typeof req.query.tickers === 'string' ? req.query.tickers : '';
  const requested = rawList
    ? rawList
        .split(',')
        .map((t) => sanitizeTicker(t))
        .filter((t): t is string => t !== null)
        .slice(0, MAX_BATCH_TICKERS)
    : DEFAULT_GLOBAL_TICKERS;

  if (requested.length === 0) {
    return res.status(400).json({ success: false, error: 'No valid tickers supplied.', quotes: [] });
  }

  const settled = await Promise.allSettled(requested.map((t) => fetchYahooChart(t, '5d', '1d')));
  const quotes = settled
    .filter((r): r is PromiseFulfilledResult<YahooChartResult> => r.status === 'fulfilled')
    .map((r) => ({
      ticker: r.value.ticker,
      companyName: r.value.companyName,
      price: r.value.currentPrice,
      currentPrice: r.value.currentPrice,
      change: r.value.change,
      changePercent: r.value.changePercent,
      volume: r.value.volume,
      high: r.value.dayHigh,
      low: r.value.dayLow,
      currency: r.value.currency,
      exchange: r.value.exchangeName,
      source: r.value.source,
      timestamp: r.value.exchangeTimestamp,
    }));

  return res.json({ success: true, count: quotes.length, quotes });
});

// ---------------------------------------------------------------------------
// 4. GET /market/stream (Server-Sent Events)
// ---------------------------------------------------------------------------
marketRouter.get('/market/stream', async (req: Request, res: Response) => {
  const raw = typeof req.query.tickers === 'string' ? req.query.tickers : 'SPY,AAPL,NVDA,BTC-USD';
  const tickers = raw
    .split(',')
    .map((t) => sanitizeTicker(t))
    .filter((t): t is string => t !== null)
    .slice(0, MAX_BATCH_TICKERS);

  if (tickers.length === 0) {
    return res.status(400).json({ error: 'No valid tickers provided for stream.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let closed = false;
  const writeEvent = (event: string, payload: unknown) => {
    if (closed) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  writeEvent('STREAM_CONNECTED', {
    tickers,
    timestamp: new Date().toISOString(),
  });

  const emitTicks = async () => {
    if (closed) return;
    const settled = await Promise.allSettled(
      tickers.map((t) => fetchYahooChart(t, '1d', '1m', 'query1.finance.yahoo.com', true))
    );
    for (const item of settled) {
      if (item.status === 'fulfilled' && !closed) {
        const d = item.value;
        writeEvent('PRICE_TICK', {
          ticker: d.ticker,
          price: d.currentPrice,
          currentPrice: d.currentPrice,
          change: d.change,
          changePercent: d.changePercent,
          volume: d.volume,
          high: d.dayHigh,
          low: d.dayLow,
          source: d.source,
          timestamp: d.exchangeTimestamp,
        });
      }
    }
  };

  void emitTicks();
  const intervalId = setInterval(() => {
    void emitTicks();
  }, 15_000);

  req.on('close', () => {
    closed = true;
    clearInterval(intervalId);
    res.end();
  });
});

// ---------------------------------------------------------------------------
// 5. GET /market/live-stream-ticks
// ---------------------------------------------------------------------------
marketRouter.get('/market/live-stream-ticks', async (req: Request, res: Response) => {
  const raw = typeof req.query.tickers === 'string' ? req.query.tickers : 'SPY,QQQ,AAPL,NVDA,BTC-USD';
  const tickers = raw
    .split(',')
    .map((t) => sanitizeTicker(t))
    .filter((t): t is string => t !== null)
    .slice(0, MAX_BATCH_TICKERS);

  if (tickers.length === 0) {
    return res.status(400).json({ success: false, count: 0, ticks: [], error: 'No valid tickers supplied.' });
  }

  const settled = await Promise.allSettled(tickers.map((t) => fetchYahooChart(t, '5d', '1d')));
  const ticks = settled
    .filter((r): r is PromiseFulfilledResult<YahooChartResult> => r.status === 'fulfilled')
    .map((r) => ({
      ticker: r.value.ticker,
      price: r.value.currentPrice,
      currentPrice: r.value.currentPrice,
      change: r.value.change,
      changePercent: r.value.changePercent,
      volume: r.value.volume,
      source: r.value.source,
      timestamp: r.value.exchangeTimestamp,
    }));

  return res.json({ success: true, count: ticks.length, ticks });
});

// ---------------------------------------------------------------------------
// 6. GET /news
// ---------------------------------------------------------------------------
marketRouter.get('/news', async (req: Request, res: Response) => {
  const rawTicker = typeof req.query.ticker === 'string' ? req.query.ticker : '';
  const ticker = rawTicker ? sanitizeTicker(rawTicker) : null;
  if (rawTicker && !ticker) {
    return res.status(400).json({ success: false, error: 'Invalid ticker parameter.', events: [] });
  }
  const events = await fetchLiveNews(ticker ?? undefined);
  return res.json({ success: true, count: events.length, events });
});

// ---------------------------------------------------------------------------
// 7. GET /stock/projection/:ticker (Deterministic Seeded Box-Muller MC)
// ---------------------------------------------------------------------------
marketRouter.get('/stock/projection/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }
  const horizonDaysRaw = Number(req.query.days ?? 30);
  const horizonDays = Number.isFinite(horizonDaysRaw)
    ? Math.max(5, Math.min(252, Math.round(horizonDaysRaw)))
    : 30;

  try {
    const data = await fetchYahooChart(ticker, '1y', '1d');
    const closes = data.bars.map((b) => b.adjClose).filter((p) => Number.isFinite(p) && p > 0);
    if (closes.length < 30) {
      return res.status(422).json({
        success: false,
        ticker,
        error: `Insufficient cleansed historical bars (${closes.length}) to compute projection.`,
      });
    }

    const logReturns: number[] = [];
    for (let i = 1; i < closes.length; i++) {
      logReturns.push(Math.log(closes[i] / closes[i - 1]));
    }
    const meanDaily = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
    const varDaily =
      logReturns.reduce((acc, r) => acc + Math.pow(r - meanDaily, 2), 0) /
      Math.max(1, logReturns.length - 1);
    const stdDaily = Math.sqrt(varDaily);
    const drift = meanDaily - 0.5 * varDaily;

    const spot = data.currentPrice;
    const sims = 400;
    const rng = createSeededRng(hashSeed(`${ticker}:${data.bars[data.bars.length - 1].date}:${horizonDays}`));
    const gauss = (): number => {
      const u1 = Math.max(1e-12, rng());
      const u2 = rng();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    };

    const matrix: number[][] = Array.from({ length: horizonDays }, () => []);
    for (let s = 0; s < sims; s++) {
      let cur = spot;
      for (let d = 0; d < horizonDays; d++) {
        cur = cur * Math.exp(drift + stdDaily * gauss());
        matrix[d].push(cur);
      }
    }

    const path = matrix.map((col, idx) => {
      const sorted = [...col].sort((a, b) => a - b);
      return {
        day: idx + 1,
        p10: Number(percentile(sorted, 0.1).toFixed(2)),
        p25: Number(percentile(sorted, 0.25).toFixed(2)),
        p50: Number(percentile(sorted, 0.5).toFixed(2)),
        p75: Number(percentile(sorted, 0.75).toFixed(2)),
        p90: Number(percentile(sorted, 0.9).toFixed(2)),
      };
    });

    const finalStep = path[path.length - 1];
    return res.json({
      success: true,
      ticker,
      spotPrice: spot,
      horizonDays,
      simulations: sims,
      method: 'Deterministic Seeded Geometric Brownian Motion (Empirical Log-Returns)',
      annualizedReturnPct: Number((meanDaily * 252 * 100).toFixed(2)),
      annualizedVolatilityPct: Number((stdDaily * Math.sqrt(252) * 100).toFixed(2)),
      dataQuality: data.dataQuality,
      targets: {
        bearishP10: finalStep.p10,
        medianP50: finalStep.p50,
        bullishP90: finalStep.p90,
      },
      path,
    });
  } catch (err: any) {
    return res.status(503).json({
      success: false,
      ticker,
      error: `Projection unavailable for ${ticker}: live historical feed unreachable.`,
      details: err?.message,
    });
  }
});

// ---------------------------------------------------------------------------
// 8. GET /stock/insider/:ticker (Real SEC EDGAR Form 4 Filings Metadata)
// ---------------------------------------------------------------------------
marketRouter.get('/stock/insider/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }

  let currentPrice = 0;
  try {
    const q = await fetchYahooChart(ticker, '5d', '1d');
    currentPrice = q.currentPrice;
  } catch {
    currentPrice = 0;
  }

  const secInfo = await lookupSecCik(ticker);
  if (!secInfo) {
    return res.json({
      ticker,
      currentPrice,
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
      disclaimer: `SEC EDGAR Form 4 filings are not available for ${ticker} (non-US or unmapped symbol).`,
    });
  }

  try {
    const subUrl = `https://data.sec.gov/submissions/CIK${secInfo.cik}.json`;
    const { response } = await safeFetch(subUrl, {
      timeoutMs: 6500,
      headers: { 'User-Agent': SEC_USER_AGENT },
    });
    if (!response.ok) throw new Error(`SEC HTTP ${response.status}`);
    const sub: any = await response.json();
    const recent = sub?.filings?.recent;
    const forms: string[] = Array.isArray(recent?.form) ? recent.form : [];
    const filingDates: string[] = Array.isArray(recent?.filingDate) ? recent.filingDate : [];
    const accessionNumbers: string[] = Array.isArray(recent?.accessionNumber) ? recent.accessionNumber : [];
    const primaryDocs: string[] = Array.isArray(recent?.primaryDocument) ? recent.primaryDocument : [];
    const cikNumeric = String(Number(secInfo.cik));

    const transactions: Array<Record<string, unknown>> = [];
    for (let i = 0; i < forms.length && transactions.length < 15; i++) {
      if (forms[i] !== '4' && forms[i] !== '4/A') continue;
      const accNoDash = String(accessionNumbers[i] || '').replace(/-/g, '');
      const rawDoc = String(primaryDocs[i] || '').replace(/^xslF345X\d+\//, '');
      const filingUrl = sanitizeHttpUrl(
        `https://www.sec.gov/Archives/edgar/data/${cikNumeric}/${accNoDash}/${rawDoc}`
      );
      if (!filingUrl) continue;
      transactions.push({
        id: accNoDash || `${ticker}-f4-${i}`,
        filingType: forms[i],
        filingDate: filingDates[i] || '',
        insiderName: 'Disclosed in SEC Form 4',
        role: 'Reporting Person',
        transactionType: 'SEC_FILING',
        shares: null,
        price: null,
        value: null,
        secUrl: filingUrl,
      });
    }

    return res.json({
      ticker,
      companyName: secInfo.title || EXPANDED_STOCK_CATALOG[ticker]?.name || ticker,
      cik: secInfo.cik,
      currentPrice,
      insiderConviction: transactions.length > 0 ? 'FILINGS_AVAILABLE' : 'UNAVAILABLE',
      netScore: 0,
      netBuyingPercent: 0,
      netCashFlow: 0,
      totalBoughtCash: 0,
      totalSoldCash: 0,
      clusterBuyingDetected: false,
      darkPoolSentiment: 'UNAVAILABLE',
      transactions,
      institutionalWhales: [],
      hasOfficialFilings: transactions.length > 0,
      disclaimer:
        transactions.length > 0
          ? 'Showing official SEC EDGAR Form 4 filing metadata. Directional dollar totals are not inferred without XML transaction parsing.'
          : `No recent SEC EDGAR Form 4 filings found for ${ticker}.`,
    });
  } catch (err: any) {
    return res.json({
      ticker,
      currentPrice,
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
      disclaimer: `Official SEC EDGAR insider filings could not be retrieved for ${ticker} right now.`,
      details: err?.message,
    });
  }
});

// ---------------------------------------------------------------------------
// 9. GET /stock/recommendation/:ticker (Derived Strictly from Cleansed Bars)
// ---------------------------------------------------------------------------
marketRouter.get('/stock/recommendation/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }

  try {
    const data = await fetchYahooChart(ticker, '1y', '1d');
    const closes = data.bars.map((b) => b.adjClose);
    if (closes.length < 30) {
      return res.status(422).json({
        success: false,
        ticker,
        error: 'Insufficient historical data for quantitative signal summary.',
      });
    }

    const latest = closes[closes.length - 1];
    const sma20 = computeSma(closes, 20);
    const sma50 = computeSma(closes, 50);
    const sma200 = computeSma(closes, 200);
    const rsi14 = computeRsi(closes, 14);

    const returns: number[] = [];
    for (let i = 1; i < closes.length; i++) returns.push(Math.log(closes[i] / closes[i - 1]));
    const meanDaily = returns.reduce((a, b) => a + b, 0) / returns.length;
    const stdDaily = Math.sqrt(
      returns.reduce((acc, r) => acc + Math.pow(r - meanDaily, 2), 0) / Math.max(1, returns.length - 1)
    );
    const annualizedVolPct = stdDaily * Math.sqrt(252) * 100;
    const annualizedReturnPct = meanDaily * 252 * 100;
    const sharpe = stdDaily > 0 ? (meanDaily / stdDaily) * Math.sqrt(252) : 0;

    let score = 0;
    const reasons: string[] = [];
    if (sma20 !== null) {
      if (latest > sma20) { score += 1; reasons.push(`Price above 20D SMA (${sma20.toFixed(2)})`); }
      else { score -= 1; reasons.push(`Price below 20D SMA (${sma20.toFixed(2)})`); }
    }
    if (sma50 !== null) {
      if (latest > sma50) { score += 1; reasons.push(`Price above 50D SMA (${sma50.toFixed(2)})`); }
      else { score -= 1; reasons.push(`Price below 50D SMA (${sma50.toFixed(2)})`); }
    }
    if (sma200 !== null) {
      if (latest > sma200) { score += 1; reasons.push(`Price above 200D SMA (${sma200.toFixed(2)})`); }
      else { score -= 1; reasons.push(`Price below 200D SMA (${sma200.toFixed(2)})`); }
    }
    if (rsi14 !== null) {
      if (rsi14 < 30) { score += 1; reasons.push(`RSI(14) oversold at ${rsi14.toFixed(1)}`); }
      else if (rsi14 > 70) { score -= 1; reasons.push(`RSI(14) overbought at ${rsi14.toFixed(1)}`); }
      else { reasons.push(`RSI(14) neutral at ${rsi14.toFixed(1)}`); }
    }

    const action = score >= 2 ? 'BULLISH_BIAS' : score <= -2 ? 'BEARISH_BIAS' : 'NEUTRAL';
    return res.json({
      success: true,
      ticker,
      currentPrice: data.currentPrice,
      action,
      score,
      metrics: {
        sma20: sma20 !== null ? Number(sma20.toFixed(2)) : null,
        sma50: sma50 !== null ? Number(sma50.toFixed(2)) : null,
        sma200: sma200 !== null ? Number(sma200.toFixed(2)) : null,
        rsi14: rsi14 !== null ? Number(rsi14.toFixed(2)) : null,
        annualizedReturnPct: Number(annualizedReturnPct.toFixed(2)),
        annualizedVolatilityPct: Number(annualizedVolPct.toFixed(2)),
        sharpeRatio: Number(sharpe.toFixed(2)),
      },
      reasons,
      dataQuality: data.dataQuality,
      timestamp: data.exchangeTimestamp,
    });
  } catch (err: any) {
    return res.status(503).json({
      success: false,
      ticker,
      error: `Recommendation unavailable for ${ticker}: live feed unreachable.`,
      details: err?.message,
    });
  }
});

// ---------------------------------------------------------------------------
// 10. GET /stock/pennystocks (Live Filtered Quotes Only)
// ---------------------------------------------------------------------------
const SMALL_PRICE_UNIVERSE = ['PLUG', 'LCID', 'NIO', 'SNAP', 'BBD', 'GRAB', 'NOK', 'ERIC', 'SOFI', 'RIVN'];

marketRouter.get('/stock/pennystocks', async (_req: Request, res: Response) => {
  const settled = await Promise.allSettled(SMALL_PRICE_UNIVERSE.map((t) => fetchYahooChart(t, '5d', '1d')));
  const stocks = settled
    .filter((r): r is PromiseFulfilledResult<YahooChartResult> => r.status === 'fulfilled')
    .map((r) => r.value)
    .filter((d) => d.currentPrice > 0 && d.currentPrice < 15)
    .map((d) => ({
      ticker: d.ticker,
      companyName: d.companyName,
      price: d.currentPrice,
      currentPrice: d.currentPrice,
      change: d.change,
      changePercent: d.changePercent,
      volume: d.volume,
      high: d.dayHigh,
      low: d.dayLow,
      source: d.source,
      timestamp: d.exchangeTimestamp,
    }));

  return res.json({ success: true, count: stocks.length, stocks });
});

// ---------------------------------------------------------------------------
// 11. GET /stock/search
// ---------------------------------------------------------------------------
marketRouter.get('/stock/search', async (req: Request, res: Response) => {
  const rawQuery = typeof req.query.q === 'string' ? req.query.q : '';
  const query = rawQuery.trim().slice(0, MAX_SEARCH_QUERY);
  if (!query) {
    const defaults = Object.entries(EXPANDED_STOCK_CATALOG)
      .slice(0, 15)
      .map(([ticker, meta]) => ({ ticker, name: meta.name, sector: meta.sector, industry: meta.industry }));
    return res.json({ results: defaults });
  }

  const qLower = query.toLowerCase();
  const seen = new Set<string>();
  const results: Array<{ ticker: string; name: string; sector?: string; industry?: string; exchange?: string }> = [];

  for (const [ticker, meta] of Object.entries(EXPANDED_STOCK_CATALOG)) {
    if (ticker.toLowerCase().includes(qLower) || meta.name.toLowerCase().includes(qLower)) {
      seen.add(ticker);
      results.push({ ticker, name: meta.name, sector: meta.sector, industry: meta.industry });
    }
    if (results.length >= 12) break;
  }

  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=10&newsCount=0`;
    const { response } = await safeFetch(url, { timeoutMs: 4500 });
    if (response.ok) {
      const json: any = await response.json();
      const quotes: any[] = Array.isArray(json?.quotes) ? json.quotes : [];
      for (const q of quotes) {
        const sym = sanitizeTicker(q?.symbol);
        if (!sym || seen.has(sym)) continue;
        seen.add(sym);
        results.push({
          ticker: sym,
          name: String(q?.longname || q?.shortname || sym),
          sector: typeof q?.sector === 'string' ? q.sector : undefined,
          industry: typeof q?.industry === 'string' ? q.industry : undefined,
          exchange: typeof q?.exchDisp === 'string' ? q.exchDisp : undefined,
        });
        if (results.length >= 15) break;
      }
    }
  } catch {
    // Return catalog matches gracefully if live search times out
  }

  return res.json({ results });
});

// ---------------------------------------------------------------------------
// 12. GET /stock/history/:ticker
// ---------------------------------------------------------------------------
marketRouter.get('/stock/history/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }
  const rawRange = typeof req.query.range === 'string' ? req.query.range : '1y';
  const rawInterval = typeof req.query.interval === 'string' ? req.query.interval : '1d';
  const range = ALLOWED_RANGES.has(rawRange) ? rawRange : '1y';
  const interval = ALLOWED_INTERVALS.has(rawInterval) ? rawInterval : '1d';

  try {
    const data = await fetchYahooChart(ticker, range, interval);
    return res.json({
      ticker: data.ticker,
      range,
      interval,
      currency: data.currency,
      source: data.source,
      dataQuality: data.dataQuality,
      history: data.bars,
      bars: data.bars,
    });
  } catch (err: any) {
    return res.status(503).json({
      ticker,
      error: `Historical OHLCV unavailable for ${ticker}.`,
      details: err?.message,
      history: [],
      bars: [],
    });
  }
});

// ---------------------------------------------------------------------------
// 13. GET /stock/quote/:ticker
// ---------------------------------------------------------------------------
marketRouter.get('/stock/quote/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }

  try {
    const data = await fetchYahooChart(ticker, '5d', '1d');
    return res.json({
      ticker: data.ticker,
      companyName: data.companyName,
      currentPrice: data.currentPrice,
      price: data.currentPrice,
      previousClose: data.previousClose,
      change: data.change,
      changePercent: data.changePercent,
      high: data.dayHigh,
      low: data.dayLow,
      volume: data.volume,
      currency: data.currency,
      exchange: data.exchangeName,
      marketState: data.marketState,
      source: data.source,
      timestamp: data.exchangeTimestamp,
    });
  } catch (err: any) {
    return res.status(503).json({
      ticker,
      error: `Live quote unavailable for ${ticker}.`,
      details: err?.message,
    });
  }
});

// ---------------------------------------------------------------------------
// 14. GET /stock/fundamentals/:ticker (Official SEC XBRL + Live Market Meta)
// ---------------------------------------------------------------------------
function extractLatestFact(facts: any, namespace: string, concept: string): number | null {
  const units = facts?.[namespace]?.[concept]?.units;
  if (!units || typeof units !== 'object') return null;
  const list = units.USD || units['USD/shares'] || units.shares;
  if (!Array.isArray(list) || list.length === 0) return null;
  const sorted = [...list]
    .filter((entry) => entry && typeof entry.val === 'number' && Number.isFinite(entry.val))
    .sort((a, b) => String(b.end || '').localeCompare(String(a.end || '')));
  return sorted.length > 0 ? sorted[0].val : null;
}

marketRouter.get('/stock/fundamentals/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }

  const catalogMeta = EXPANDED_STOCK_CATALOG[ticker];
  let liveQuote: YahooChartResult | null = null;
  try {
    liveQuote = await fetchYahooChart(ticker, '1y', '1d');
  } catch {
    liveQuote = null;
  }

  const secInfo = await lookupSecCik(ticker);
  let revenue: number | null = null;
  let netIncome: number | null = null;
  let dilutedEps: number | null = null;
  let totalAssets: number | null = null;
  let totalLiabilities: number | null = null;
  let secSource: string | null = null;

  if (secInfo) {
    try {
      const url = `https://data.sec.gov/api/xbrl/companyfacts/CIK${secInfo.cik}.json`;
      const { response } = await safeFetch(url, {
        timeoutMs: 7000,
        headers: { 'User-Agent': SEC_USER_AGENT },
      });
      if (response.ok) {
        const json: any = await response.json();
        const f = json?.facts;
        revenue =
          extractLatestFact(f, 'us-gaap', 'RevenueFromContractWithCustomerExcludingAssessedTax') ??
          extractLatestFact(f, 'us-gaap', 'Revenues');
        netIncome = extractLatestFact(f, 'us-gaap', 'NetIncomeLoss');
        dilutedEps = extractLatestFact(f, 'us-gaap', 'EarningsPerShareDiluted');
        totalAssets = extractLatestFact(f, 'us-gaap', 'Assets');
        totalLiabilities = extractLatestFact(f, 'us-gaap', 'Liabilities');
        secSource = 'SEC EDGAR XBRL Company Facts';
      }
    } catch {
      // Leave unverified SEC fields null
    }
  }

  return res.json({
    ticker,
    companyName: liveQuote?.companyName || secInfo?.title || catalogMeta?.name || ticker,
    sector: catalogMeta?.sector || null,
    industry: catalogMeta?.industry || null,
    currentPrice: liveQuote?.currentPrice ?? null,
    currency: liveQuote?.currency ?? null,
    fiftyTwoWeekHigh: liveQuote?.fiftyTwoWeekHigh ?? null,
    fiftyTwoWeekLow: liveQuote?.fiftyTwoWeekLow ?? null,
    volume: liveQuote?.volume ?? null,
    revenue,
    netIncome,
    eps: dilutedEps,
    totalAssets,
    totalLiabilities,
    marketCap: null,
    peRatio: null,
    dividendYield: null,
    beta: null,
    sources: [liveQuote?.source, secSource].filter(Boolean),
    hasVerifiedFundamentals: Boolean(secSource),
    timestamp: liveQuote?.exchangeTimestamp || new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// 15. GET /stock/sentiment/:ticker (Real RSS Headlines + Lexicon Scoring)
// ---------------------------------------------------------------------------
marketRouter.get('/stock/sentiment/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }

  const articles = await fetchLiveNews(ticker);
  if (articles.length === 0) {
    return res.json({
      ticker,
      overallScore: 0,
      label: 'UNAVAILABLE',
      articleCount: 0,
      bullishCount: 0,
      bearishCount: 0,
      neutralCount: 0,
      articles: [],
      source: 'Unavailable',
      timestamp: new Date().toISOString(),
    });
  }

  const bullishCount = articles.filter((a) => a.sentiment === 'BULLISH').length;
  const bearishCount = articles.filter((a) => a.sentiment === 'BEARISH').length;
  const neutralCount = articles.filter((a) => a.sentiment === 'NEUTRAL').length;
  const avgScore =
    articles.reduce((acc, a) => acc + a.sentimentScore, 0) / articles.length;
  const overallScore = Number(avgScore.toFixed(3));
  const label = overallScore > 0.12 ? 'BULLISH' : overallScore < -0.12 ? 'BEARISH' : 'NEUTRAL';

  return res.json({
    ticker,
    overallScore,
    label,
    articleCount: articles.length,
    bullishCount,
    bearishCount,
    neutralCount,
    articles,
    source: 'Live RSS Headline Lexicon Analysis',
    timestamp: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// 16. GET /sentiment/heatmap/:ticker (Bucketed Strictly from Real Headlines)
// ---------------------------------------------------------------------------
marketRouter.get('/sentiment/heatmap/:ticker', async (req: Request, res: Response) => {
  const ticker = sanitizeTicker(req.params.ticker);
  if (!ticker) {
    return res.status(400).json({ error: 'Invalid ticker symbol.' });
  }

  const articles = await fetchLiveNews(ticker);
  const byDate = new Map<string, { sum: number; count: number; bullish: number; bearish: number }>();

  for (const a of articles) {
    const day = a.publishedAt.slice(0, 10);
    const cur = byDate.get(day) || { sum: 0, count: 0, bullish: 0, bearish: 0 };
    cur.sum += a.sentimentScore;
    cur.count += 1;
    if (a.sentiment === 'BULLISH') cur.bullish += 1;
    if (a.sentiment === 'BEARISH') cur.bearish += 1;
    byDate.set(day, cur);
  }

  const buckets = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, info]) => ({
      date,
      score: Number((info.sum / info.count).toFixed(3)),
      articles: info.count,
      bullish: info.bullish,
      bearish: info.bearish,
    }));

  return res.json({
    ticker,
    articleCount: articles.length,
    hasData: buckets.length > 0,
    buckets,
    source: buckets.length > 0 ? 'Live RSS Headline Lexicon Analysis' : 'Unavailable',
    timestamp: new Date().toISOString(),
  });
});
