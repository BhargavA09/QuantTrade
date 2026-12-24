/**
 * Shared client-side cache and deduplication for universal intelligent equity search.
 */

export interface IntelligentQuoteResult {
  symbol: string;
  ticker: string;
  name: string;
  shortname?: string;
  longname?: string;
  quoteType?: string;
  exchange?: string;
  currency?: string;
  price?: number;
  currentPrice?: number;
  previousClose?: number;
  change?: number;
  changePercent?: number;
  volume?: number;
  source?: string;
  matchType?: 'EXACT' | 'PREFIX' | 'TYPO_FIX' | 'THEME' | 'LIVE_GLOBAL' | 'SUBSTRING' | 'FUZZY' | 'DIRECT_LOOKUP' | string;
  matchReason?: string;
  matchScore?: number;
}

export interface IntelligentSearchApiResponse {
  query: string;
  cleanedQuery?: string;
  correctedQuery?: string | null;
  detectedThemes?: string[];
  results: IntelligentQuoteResult[];
  quotes: IntelligentQuoteResult[];
  totalFound: number;
}

const CACHE_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 100;
const searchCache = new Map<string, { ts: number; data: IntelligentSearchApiResponse }>();
const inFlight = new Map<string, Promise<IntelligentSearchApiResponse>>();

export async function fetchIntelligentSearch(
  rawQuery: string,
  options?: { limit?: number; live?: boolean; signal?: AbortSignal }
): Promise<IntelligentSearchApiResponse> {
  const q = rawQuery.trim();
  const limit = options?.limit ?? 16;
  const live = options?.live ?? true;
  if (!q) {
    return { query: '', results: [], quotes: [], totalFound: 0 };
  }

  const key = `${q.toUpperCase()}|${limit}|${live ? 1 : 0}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    return hit.data;
  }

  const pending = inFlight.get(key);
  if (pending && !options?.signal) {
    return pending;
  }

  const request = (async (): Promise<IntelligentSearchApiResponse> => {
    try {
      const params = new URLSearchParams({
        q,
        limit: String(limit),
        live: live ? 'true' : 'false',
      });
      const res = await fetch(`/api/stock/search?${params.toString()}`, {
        signal: options?.signal,
      });
      if (!res.ok) {
        return { query: q, results: [], quotes: [], totalFound: 0 };
      }
      const data = await res.json();
      const rawItems: IntelligentQuoteResult[] = Array.isArray(data?.results)
        ? data.results
        : Array.isArray(data?.quotes)
          ? data.quotes
          : [];
      const payload: IntelligentSearchApiResponse = {
        query: data?.query || q,
        cleanedQuery: data?.cleanedQuery,
        correctedQuery: data?.correctedQuery || null,
        detectedThemes: Array.isArray(data?.detectedThemes) ? data.detectedThemes : [],
        results: rawItems,
        quotes: rawItems,
        totalFound: typeof data?.totalFound === 'number' ? data.totalFound : rawItems.length,
      };
      searchCache.set(key, { ts: Date.now(), data: payload });
      if (searchCache.size > MAX_CACHE_ENTRIES) {
        const oldestKey = searchCache.keys().next().value;
        if (oldestKey) searchCache.delete(oldestKey);
      }
      return payload;
    } finally {
      inFlight.delete(key);
    }
  })();

  if (!options?.signal) {
    inFlight.set(key, request);
  }
  return request;
}
