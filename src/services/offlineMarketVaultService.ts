/**
 * Mobile Offline Market Vault Service
 * 
 * Guarantees accurate market pricing and historical candle data on mobile phones
 * even under minimal internet, intermittent cellular coverage, or complete offline conditions.
 * 
 * Features:
 * 1. Persistent LocalStorage Vault for live quotes, candles, and continuous correction reports.
 * 2. Strictly caches verified live exchange responses (no hardcoded fallback prices).
 * 3. Network health monitor: tracks online/offline status, latency, and minimal-bandwidth modes.
 * 4. Stale-While-Revalidate caching pattern for offline resilience.
 */

import { LiveAssetDataResponse, ContinuousCorrectionReport } from "./api/analysisService";

export interface VaultQuote {
  ticker: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  volume: number;
  timestamp: string;
  currency?: string;
  isOfflineCached: boolean;
  cachedAtMs: number;
}

export interface NetworkHealthState {
  isOnline: boolean;
  isMinimalInternet: boolean;
  effectiveType: string;
  lastSuccessfulSyncMs: number;
  syncStatus: 'SYNCED' | 'USING_OFFLINE_VAULT' | 'RECONNECTING';
}

type VaultListener = (state: NetworkHealthState) => void;

class OfflineMarketVaultService {
  private networkHealth: NetworkHealthState;
  private listeners: VaultListener[] = [];
  private STORAGE_PREFIX = 'quant_market_vault_v5_';

  constructor() {
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    let effectiveType = '4g';
    if (typeof navigator !== 'undefined' && (navigator as any).connection) {
      effectiveType = (navigator as any).connection.effectiveType || '4g';
    }

    const isMinimalInternet = !isOnline || effectiveType === '2g' || effectiveType === 'slow-2g';

    this.networkHealth = {
      isOnline,
      isMinimalInternet,
      effectiveType,
      lastSuccessfulSyncMs: Date.now(),
      syncStatus: isOnline ? 'SYNCED' : 'USING_OFFLINE_VAULT'
    };

    this.bindNetworkListeners();
    this.purgeStaleLegacyVaults();
  }

  /**
   * Automatically clears legacy v2, v3 & v4 cached entries with outdated baseline prices
   */
  private purgeStaleLegacyVaults() {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('quant_market_vault_v2_') || k.startsWith('quant_market_vault_v3_') || k.startsWith('quant_market_vault_v4_'))) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
    } catch {}
  }

  private bindNetworkListeners() {
    if (typeof window === 'undefined') return;

    window.addEventListener('online', () => {
      this.updateNetworkHealth({
        isOnline: true,
        syncStatus: 'SYNCED',
        lastSuccessfulSyncMs: Date.now()
      });
    });

    window.addEventListener('offline', () => {
      this.updateNetworkHealth({
        isOnline: false,
        isMinimalInternet: true,
        syncStatus: 'USING_OFFLINE_VAULT'
      });
    });

    // Check Network Information API if available (Chrome / Android)
    if ((navigator as any).connection) {
      (navigator as any).connection.addEventListener('change', () => {
        const eff = (navigator as any).connection.effectiveType || '4g';
        const isMin = !this.networkHealth.isOnline || eff === '2g' || eff === 'slow-2g';
        this.updateNetworkHealth({
          effectiveType: eff,
          isMinimalInternet: isMin
        });
      });
    }
  }

  private updateNetworkHealth(partial: Partial<NetworkHealthState>) {
    this.networkHealth = { ...this.networkHealth, ...partial };
    this.listeners.forEach(fn => fn(this.networkHealth));
  }

  public subscribe(fn: VaultListener): () => void {
    this.listeners.push(fn);
    fn(this.networkHealth);
    return () => {
      this.listeners = this.listeners.filter(l => l !== fn);
    };
  }

  public getNetworkHealth(): NetworkHealthState {
    return this.networkHealth;
  }

  /**
   * Saves a newly verified live asset response (with real quotes & candle bars) to local storage
   */
  public saveLiveAssetData(ticker: string, data: LiveAssetDataResponse) {
    if (!ticker || !data || !data.isLiveMarketData || !data.quote || !Number.isFinite(data.quote.currentPrice) || data.quote.currentPrice <= 0) return;
    const cleanSym = ticker.toUpperCase();
    try {
      const quote: VaultQuote = {
        ticker: cleanSym,
        name: data.quote.companyName || `${cleanSym} Asset`,
        price: data.quote.currentPrice,
        change: data.quote.change,
        changePercent: data.quote.changePercent,
        high: data.quote.high,
        low: data.quote.low,
        volume: data.quote.volume,
        timestamp: data.quote.timestamp || new Date().toISOString(),
        currency: (data.quote as any).currency,
        isOfflineCached: false,
        cachedAtMs: Date.now()
      };

      localStorage.setItem(`${this.STORAGE_PREFIX}quote_${cleanSym}`, JSON.stringify(quote));

      if (data.bars && data.bars.length > 0) {
        localStorage.setItem(`${this.STORAGE_PREFIX}bars_${cleanSym}`, JSON.stringify(data.bars));
      }

      this.updateNetworkHealth({
        isOnline: true,
        syncStatus: 'SYNCED',
        lastSuccessfulSyncMs: Date.now()
      });
    } catch (e) {
      console.warn("Error saving asset data to vault:", e);
    }
  }

  /**
   * Retrieves verified cached quote from vault for instant offline / low-bandwidth mobile display
   */
  public getQuote(ticker: string): VaultQuote | null {
    if (!ticker) return null;
    const cleanSym = ticker.toUpperCase();
    try {
      const stored = localStorage.getItem(`${this.STORAGE_PREFIX}quote_${cleanSym}`);
      if (!stored) return null;
      const parsed = JSON.parse(stored);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof parsed.ticker !== 'string' ||
        !Number.isFinite(parsed.price) ||
        parsed.price <= 0 ||
        !Number.isFinite(parsed.cachedAtMs)
      ) {
        localStorage.removeItem(`${this.STORAGE_PREFIX}quote_${cleanSym}`);
        return null;
      }
      return {
        ...(parsed as VaultQuote),
        isOfflineCached: !this.networkHealth.isOnline || (Date.now() - parsed.cachedAtMs > 60000)
      };
    } catch (e) {
      console.warn("Error reading quote from vault:", e);
    }

    return null;
  }

  /**
   * Retrieves verified historical candles from vault if offline or network is minimal
   */
  public getBars(ticker: string): any[] | null {
    if (!ticker) return null;
    const cleanSym = ticker.toUpperCase();
    try {
      const stored = localStorage.getItem(`${this.STORAGE_PREFIX}bars_${cleanSym}`);
      if (!stored) return null;
      const parsed = JSON.parse(stored);
      if (!Array.isArray(parsed)) {
        localStorage.removeItem(`${this.STORAGE_PREFIX}bars_${cleanSym}`);
        return null;
      }
      const validBars = parsed.filter(
        (b) => b && typeof b === 'object' && Number.isFinite(b.close ?? b.price) && (b.close ?? b.price) > 0
      );
      return validBars.length > 0 ? validBars : null;
    } catch (e) {
      console.warn("Error reading bars from vault:", e);
    }
    return null;
  }

  /**
   * Saves continuous correction report to vault
   */
  public saveCorrectionReport(ticker: string, report: ContinuousCorrectionReport) {
    if (!ticker || !report) return;
    const cleanSym = ticker.toUpperCase();
    try {
      localStorage.setItem(`${this.STORAGE_PREFIX}correction_${cleanSym}`, JSON.stringify(report));
    } catch (e) {
      console.warn("Error saving correction report to vault:", e);
    }
  }

  /**
   * Retrieves cached continuous correction report
   */
  public getCorrectionReport(ticker: string): ContinuousCorrectionReport | null {
    if (!ticker) return null;
    const cleanSym = ticker.toUpperCase();
    try {
      const stored = localStorage.getItem(`${this.STORAGE_PREFIX}correction_${cleanSym}`);
      if (stored) {
        return JSON.parse(stored);
      }
    } catch (e) {
      console.warn("Error reading correction report from vault:", e);
    }
    return null;
  }

  /**
   * Retrieves a full LiveAssetDataResponse fallback from offline vault for offline or 2g/3g connections
   */
  public getLiveAssetDataFallback(ticker: string): LiveAssetDataResponse | null {
    const quote = this.getQuote(ticker);
    if (!quote) return null;
    const bars = this.getBars(ticker) || [];
    return {
      ticker: quote.ticker,
      quote: {
        ticker: quote.ticker,
        currentPrice: quote.price,
        change: quote.change,
        changePercent: quote.changePercent,
        companyName: quote.name,
        volume: quote.volume,
        high: quote.high,
        low: quote.low,
        source: 'Cached Live Snapshot',
        timestamp: quote.timestamp
      },
      bars,
      isLiveMarketData: false,
      exchangeTimestamp: quote.timestamp
    };
  }
}

export const offlineMarketVaultService = new OfflineMarketVaultService();
