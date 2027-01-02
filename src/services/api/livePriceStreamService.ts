/**
 * Real-Time Live Multi-API Price Stream Service
 * 
 * Ingests live streaming ticks via Server-Sent Events (SSE) and fast-polling fallbacks
 * across all global markets (US, Canada TSX, Europe, Asia-Pacific, Penny Stocks, Crypto, Commodities).
 * 
 * Features:
 * 1. EventSource / SSE connection with automatic recovery and jitter dampening.
 * 2. Multi-cluster latency measurement and tick direction indicator ('UP' | 'DOWN' | 'UNCHANGED').
 * 3. Offline Market Vault syncing so quotes persist immediately on mobile devices.
 */

import { offlineMarketVaultService } from '../offlineMarketVaultService';
import { intradayStrategyEngine } from '../intradayStrategyEngine';
import { quantTraderBrain } from '../QuantTraderBrain';

import { rateLimitBus } from './rateLimitBus';

export interface LivePriceTick {
  ticker: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
  volume: number;
  high: number;
  low: number;
  bid?: number;
  ask?: number;
  spreadBps?: number;
  vwap?: number;
  source?: string;
  currency: string;
  exchange: string;
  latencyMs: number;
  timestamp: string;
  direction?: 'UP' | 'DOWN' | 'UNCHANGED';
}

export type TickListener = (tick: LivePriceTick) => void;
export type StreamStatusListener = (status: {
  connected: boolean;
  activeTickersCount: number;
  avgLatencyMs: number;
  lastTickTime: string;
  sourceCount: number;
}) => void;

class LivePriceStreamService {
  private eventSource: EventSource | null = null;
  private ws: WebSocket | null = null;
  private tickListeners: Set<TickListener> = new Set();
  private statusListeners: Set<StreamStatusListener> = new Set();
  private subscribedTickers: Set<string> = new Set(['NVDA']);
  private primaryTicker: string = 'NVDA';
  private lastPrices: Map<string, number> = new Map();
  private latestTicks: Map<string, LivePriceTick> = new Map();
  private isConnected: boolean = false;
  private streamingEnabled: boolean = false;
  private pollInterval: any = null;
  private reconnectTimer: any = null;
  private wsReconnectTimer: any = null;
  private backoffMs: number = 15000;
  private lastTickMs: number = 0;
  private latencyHistory: number[] = [];
  private activeSources: Set<string> = new Set();

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this.pauseStreaming();
        } else if (this.streamingEnabled && !rateLimitBus.getState().isRateLimited) {
          this.startStreaming();
        }
      });
    }
    // Cold-load protection: NEVER open WebSocket, SSE, or polling timers automatically on import.
    // Streaming is strictly opt-in via enableStreaming().
  }

  public isStreamingEnabled(): boolean {
    return this.streamingEnabled;
  }

  public enableStreaming(): void {
    this.streamingEnabled = true;
    this.backoffMs = 15000;
    this.startStreaming();
  }

  public disableStreaming(): void {
    this.streamingEnabled = false;
    this.pauseStreaming();
  }

  private pauseStreaming() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    this.isConnected = false;
    this.notifyStatus();
  }

  public getLatestTick(ticker: string): LivePriceTick | undefined {
    return this.latestTicks.get(ticker.trim().toUpperCase());
  }

  public subscribeTick(listener: TickListener): () => void {
    this.tickListeners.add(listener);
    return () => {
      this.tickListeners.delete(listener);
    };
  }

  public subscribeStatus(listener: StreamStatusListener): () => void {
    this.statusListeners.add(listener);
    this.notifyStatus();
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private promoteTickersToFront(tickersToPromote: string[]): boolean {
    const cleanList = tickersToPromote
      .map(t => t.trim().toUpperCase())
      .filter(Boolean);
    if (cleanList.length === 0) return false;

    const currentFront = Array.from(this.subscribedTickers).slice(0, 28);
    const hasNew = cleanList.some(t => !currentFront.includes(t));

    const nextSet = new Set<string>([...cleanList, ...Array.from(this.subscribedTickers)]);
    this.subscribedTickers = new Set(Array.from(nextSet).slice(0, 60));
    return hasNew;
  }

  public addTickers(tickers: string[]) {
    const cleanList = tickers.map(t => t.trim().toUpperCase()).filter(Boolean);
    const hasNew = this.promoteTickersToFront(cleanList);

    if (!this.streamingEnabled) return;

    cleanList.forEach(clean => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'SUBSCRIBE', ticker: clean }));
      }
    });

    if (hasNew && !rateLimitBus.getState().isRateLimited) {
      this.fetchImmediateTick(cleanList.slice(0, 15).join(','));
    }
  }

  public setPrimaryTicker(ticker: string) {
    const clean = ticker.trim().toUpperCase();
    if (!clean) return;
    this.primaryTicker = clean;
    this.promoteTickersToFront([clean]);

    if (!this.streamingEnabled) return;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'SUBSCRIBE', ticker: clean }));
    }
    if (!rateLimitBus.getState().isRateLimited) {
      this.fetchImmediateTick(clean);
    }
  }

  private async fetchImmediateTick(tickerCsv: string) {
    if (!this.streamingEnabled) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      const res = await fetch(`/api/market/live-stream-ticks?tickers=${encodeURIComponent(tickerCsv)}`);
      if (res.status === 429) {
        this.disableStreaming();
        rateLimitBus.reportRateLimit({
          status: 429,
          message: 'Live price stream paused due to rate limit (HTTP 429). Click Retry when ready.',
          endpoint: '/api/market/live-stream-ticks',
        });
        return;
      }
      if (res.ok) {
        const json = await res.json();
        if (json.ticks && json.ticks.length > 0) {
          json.ticks.forEach((tick: LivePriceTick) => this.dispatchTick(tick));
        }
      }
    } catch {
      // ignore
    }
  }

  private initWebSocket() {
    if (typeof window === 'undefined') return;
    if (!this.streamingEnabled || rateLimitBus.getState().isRateLimited) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      if (this.ws) {
        this.ws.close();
      }
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        this.isConnected = true;
        this.backoffMs = 15000;
        this.notifyStatus();
        Array.from(this.subscribedTickers).slice(0, 20).forEach(t => {
          this.ws?.send(JSON.stringify({ type: 'SUBSCRIBE', ticker: t }));
        });
      };

      this.ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'PRICE_UPDATE' && data.ticker && Number.isFinite(data.price) && data.price > 0) {
            this.dispatchTick({
              ticker: data.ticker,
              name: data.name || data.ticker,
              price: data.price,
              change: Number.isFinite(data.change) ? data.change : 0,
              changePercent: Number.isFinite(data.changePercent) ? data.changePercent : 0,
              volume: Number.isFinite(data.volume) ? data.volume : 0,
              high: Number.isFinite(data.high) && data.high > 0 ? data.high : data.price,
              low: Number.isFinite(data.low) && data.low > 0 ? data.low : data.price,
              currency: data.currency || (data.ticker.endsWith('.TO') ? 'CAD' : (data.ticker.endsWith('.L') ? 'GBp' : 'USD')),
              exchange: data.exchange || (data.ticker.endsWith('.TO') ? 'TSX' : (data.ticker.endsWith('.L') ? 'LSE' : 'US')),
              source: data.source || 'Live WS Feed',
              latencyMs: Number.isFinite(data.latencyMs) ? data.latencyMs : 0,
              timestamp: data.timestamp || new Date().toISOString()
            });
          }
        } catch {}
      };

      this.ws.onerror = () => {
        // Will rely on SSE or user retry
      };

      this.ws.onclose = () => {
        if (!this.streamingEnabled || rateLimitBus.getState().isRateLimited) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (this.wsReconnectTimer) clearTimeout(this.wsReconnectTimer);
        const delay = Math.min(60000, this.backoffMs + Math.random() * 1500);
        this.wsReconnectTimer = setTimeout(() => this.initWebSocket(), delay);
      };
    } catch {}
  }

  private startStreaming() {
    if (typeof window === 'undefined') return;
    if (!this.streamingEnabled || rateLimitBus.getState().isRateLimited) return;

    this.initWebSocket();

    const tickerParam = Array.from(this.subscribedTickers).slice(0, 20).join(',');
    const streamUrl = `/api/market/stream?tickers=${encodeURIComponent(tickerParam)}`;

    try {
      if (this.eventSource) {
        this.eventSource.close();
      }

      this.eventSource = new EventSource(streamUrl);

      this.eventSource.onopen = () => {
        this.isConnected = true;
        this.notifyStatus();
      };

      this.eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'PRICE_TICK') {
            this.dispatchTick(data as LivePriceTick);
          } else if (data.type === 'STREAM_CONNECTED') {
            this.isConnected = true;
            this.notifyStatus();
          }
        } catch {
          // ignore parsing error
        }
      };

      this.eventSource.onerror = () => {
        this.eventSource?.close();
        this.eventSource = null;
        if (!this.streamingEnabled || rateLimitBus.getState().isRateLimited) return;
        this.startPollingFallback();
      };
    } catch {
      if (this.streamingEnabled && !rateLimitBus.getState().isRateLimited) {
        this.startPollingFallback();
      }
    }
  }

  private startPollingFallback() {
    if (this.pollInterval) clearInterval(this.pollInterval);
    if (!this.streamingEnabled || rateLimitBus.getState().isRateLimited) return;
    if (typeof document !== 'undefined' && document.hidden) return;

    const intervalMs = Math.max(15000, this.backoffMs);
    this.pollInterval = setInterval(async () => {
      if (!this.streamingEnabled || rateLimitBus.getState().isRateLimited) {
        this.pauseStreaming();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const tickerParam = Array.from(this.subscribedTickers).slice(0, 15).join(',');
        const res = await fetch(`/api/market/live-stream-ticks?tickers=${encodeURIComponent(tickerParam)}`);
        if (res.status === 429) {
          this.disableStreaming();
          rateLimitBus.reportRateLimit({
            status: 429,
            message: 'Live price polling stopped due to rate limit (HTTP 429). Click Retry when ready.',
            endpoint: '/api/market/live-stream-ticks',
          });
          this.notifyStatus();
          return;
        }
        if (res.ok) {
          const json = await res.json();
          this.isConnected = true;
          this.backoffMs = 15000;
          if (json.ticks && Array.isArray(json.ticks)) {
            json.ticks.forEach((t: LivePriceTick) => this.dispatchTick(t));
          }
        } else {
          this.isConnected = false;
        }
      } catch {
        this.isConnected = false;
      }
      this.notifyStatus();
    }, intervalMs);
  }

  private restartStream() {
    this.pauseStreaming();
    if (this.streamingEnabled && !rateLimitBus.getState().isRateLimited) {
      this.startStreaming();
    }
  }

  private dispatchTick(tick: LivePriceTick) {
    const sym = tick.ticker.toUpperCase();
    const prevPrice = this.lastPrices.get(sym);
    let direction: 'UP' | 'DOWN' | 'UNCHANGED' = 'UNCHANGED';

    if (prevPrice !== undefined) {
      if (tick.price > prevPrice) direction = 'UP';
      else if (tick.price < prevPrice) direction = 'DOWN';
    }
    this.lastPrices.set(sym, tick.price);

    const fullTick: LivePriceTick = {
      ...tick,
      direction
    };
    this.latestTicks.set(sym, fullTick);

    const tickSource = tick.source || 'Free Market Feed';
    const isCachedTick = /cache|vault|stale|unavailable/i.test(tickSource) || Boolean((tick as any).isCached || (tick as any).isStale);
    if (!isCachedTick && tick.source) {
      this.activeSources.add(tick.source);
    }

    // Update offline vault only with verified non-cached ticks
    if (!isCachedTick && Number.isFinite(tick.price) && tick.price > 0) {
      offlineMarketVaultService.saveLiveAssetData(sym, {
        ticker: sym,
        quote: {
          ticker: sym,
          currentPrice: tick.price,
          change: tick.change,
          changePercent: tick.changePercent,
          companyName: tick.name,
          volume: tick.volume,
          high: tick.high,
          low: tick.low,
          source: tickSource,
          timestamp: tick.timestamp
        } as any,
        bars: [],
        isLiveMarketData: true,
        exchangeTimestamp: tick.timestamp
      });
    }

    // Real-time synchronization to Intraday Strategy Engine & Quant Trader Brain
    try {
      intradayStrategyEngine.updateLiveTick(fullTick);
      quantTraderBrain.updateLiveTick(fullTick);
    } catch {}

    this.lastTickMs = Date.now();
    if (tick.latencyMs && tick.latencyMs > 0) {
      this.latencyHistory = [tick.latencyMs, ...this.latencyHistory.slice(0, 7)];
    }

    this.tickListeners.forEach(listener => {
      try {
        listener(fullTick);
      } catch (err) {
        console.warn('Error in tick listener:', err);
      }
    });

    this.notifyStatus();
  }

  private notifyStatus() {
    const avgLatency = this.latencyHistory.length > 0
      ? Math.round(this.latencyHistory.reduce((a, b) => a + b, 0) / this.latencyHistory.length)
      : 0;

    const status = {
      connected: this.isConnected,
      activeTickersCount: this.subscribedTickers.size,
      avgLatencyMs: avgLatency,
      lastTickTime: this.lastTickMs > 0
        ? new Date(this.lastTickMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : 'Waiting',
      sourceCount: this.activeSources.size
    };

    this.statusListeners.forEach(fn => {
      try {
        fn(status);
      } catch {
        // ignore
      }
    });
  }
}

export const livePriceStreamService = new LivePriceStreamService();
