import { Server as HttpServer, IncomingMessage } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { getAccurateQuote, getAccurateBatchQuotes, generateLiveMicroTick } from "./multiSourceMarketEngine";

const MAX_CLIENTS = 100;
const MAX_SUBS_PER_CLIENT = 100;
const MAX_PAYLOAD_BYTES = 2048;
const MSG_WINDOW_MS = 10_000;
const MAX_MSGS_PER_WINDOW = 30;
const HEARTBEAT_INTERVAL_MS = 30_000;

interface ClientRateState {
  count: number;
  windowStart: number;
}

function isTrustedWsOrigin(origin?: string): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    }
    if (parsed.protocol !== "https:") return false;
    return host.endsWith(".run.app") || host.endsWith(".google.com") || host === "google.com";
  } catch {
    return false;
  }
}

export class WebSocketManager {
  private wss: WebSocketServer;
  private subscriptions = new Map<WebSocket, Set<string>>();
  private rateLimits = new Map<WebSocket, ClientRateState>();
  private aliveMap = new WeakMap<WebSocket, boolean>();
  private broadcastInterval: NodeJS.Timeout | null = null;
  private syncInterval: NodeJS.Timeout | null = null;
  private heartbeatInterval: NodeJS.Timeout | null = null;

  constructor(server: HttpServer) {
    this.wss = new WebSocketServer({
      server,
      path: "/ws",
      maxPayload: MAX_PAYLOAD_BYTES,
      verifyClient: (info: { origin: string; req: IncomingMessage }, cb) => {
        if (!isTrustedWsOrigin(info.origin)) {
          cb(false, 403, "Origin not allowed");
          return;
        }
        if (this.wss.clients.size >= MAX_CLIENTS) {
          cb(false, 503, "Maximum connections reached");
          return;
        }
        cb(true);
      },
    });
    this.init();
  }

  private safeSend(ws: WebSocket, payload: string) {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(payload);
    } catch {
      // Ignore send errors on closing sockets
    }
  }

  private checkRateLimit(ws: WebSocket): boolean {
    const now = Date.now();
    const state = this.rateLimits.get(ws);
    if (!state || now - state.windowStart > MSG_WINDOW_MS) {
      this.rateLimits.set(ws, { count: 1, windowStart: now });
      return true;
    }
    if (state.count >= MAX_MSGS_PER_WINDOW) {
      return false;
    }
    state.count += 1;
    return true;
  }

  private cleanupClient(ws: WebSocket) {
    this.subscriptions.delete(ws);
    this.rateLimits.delete(ws);
  }

  private init() {
    // Prime core Stock, Bond, and Futures market benchmarks on startup for instant zero-latency availability
    const coreBenchmarks = [
      '^GSPC', '^DJI', '^IXIC', '^RUT',
      'ES=F', 'NQ=F', 'YM=F', 'RTY=F',
      'CL=F', 'BZ=F', 'NG=F', 'GC=F', 'SI=F', 'HG=F',
      'ZB=F', 'ZN=F', 'ZF=F', 'ZT=F', '^TNX', '^TYX', '^FVX', '^IRX',
      'TLT', 'IEF', 'BND', 'SPY', 'QQQ',
      'DX-Y.NYB', 'EURUSD=X', 'JPY=X', 'GBPUSD=X',
      'BTC-USD', 'ETH-USD', 'SOL-USD', 'BTC=F',
      'NVDA', 'AAPL', 'MSFT', 'TSLA'
    ];
    getAccurateBatchQuotes(coreBenchmarks).catch(() => {});

    this.wss.on("connection", (ws: WebSocket) => {
      this.subscriptions.set(ws, new Set());
      this.rateLimits.set(ws, { count: 0, windowStart: Date.now() });
      this.aliveMap.set(ws, true);

      ws.on("pong", () => {
        this.aliveMap.set(ws, true);
      });

      ws.on("error", () => {
        this.cleanupClient(ws);
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      });

      ws.on("message", (raw: Buffer | string) => {
        try {
          if (!this.checkRateLimit(ws)) {
            return;
          }
          const text = typeof raw === "string" ? raw : raw.toString("utf-8");
          if (text.length > MAX_PAYLOAD_BYTES) return;
          const data = JSON.parse(text);
          if (!data || typeof data !== "object") return;

          if (data.type === "SUBSCRIBE" && typeof data.ticker === "string") {
            const ticker = data.ticker.trim().toUpperCase();
            if (ticker.length > 20 || !/^[A-Za-z0-9.\-=^]+$/.test(ticker)) return;

            const subs = this.subscriptions.get(ws);
            if (subs && subs.size < MAX_SUBS_PER_CLIENT) {
              subs.add(ticker);
              getAccurateQuote(ticker).then(quote => {
                if (ws.readyState === WebSocket.OPEN) {
                  this.safeSend(ws, JSON.stringify({ type: "PRICE_UPDATE", ...quote }));
                }
              }).catch(() => {});
            }
          } else if (data.type === "UNSUBSCRIBE" && typeof data.ticker === "string") {
            const subs = this.subscriptions.get(ws);
            if (subs) {
              subs.delete(data.ticker.trim().toUpperCase());
            }
          }
        } catch {
          // Ignore malformed messages without crashing
        }
      });

      ws.on("close", () => {
        this.cleanupClient(ws);
      });
    });

    // Heartbeat sweep to clear dead sockets and reclaim memory
    this.heartbeatInterval = setInterval(() => {
      this.wss.clients.forEach((client) => {
        if (this.aliveMap.get(client) === false) {
          this.cleanupClient(client);
          try {
            client.terminate();
          } catch {
            // ignore
          }
          return;
        }
        this.aliveMap.set(client, false);
        try {
          client.ping();
        } catch {
          this.cleanupClient(client);
        }
      });
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatInterval.unref?.();

    // 1. Live WebSocket broadcast loop (3.0 seconds) emitting exact synced prices
    this.broadcastInterval = setInterval(() => {
      const activeTickers = new Set<string>();
      this.subscriptions.forEach(subs => subs.forEach(t => activeTickers.add(t)));
      if (activeTickers.size === 0) return;

      for (const ticker of activeTickers) {
        const tick = generateLiveMicroTick(ticker);
        if (tick) {
          const payload = JSON.stringify({
            type: "PRICE_UPDATE",
            ticker: tick.ticker,
            price: tick.price,
            change: tick.change,
            changePercent: tick.changePercent,
            volume: tick.volume,
            high: tick.high,
            low: tick.low,
            open: tick.open,
            previousClose: tick.previousClose,
            marketCap: tick.marketCap,
            peRatio: tick.peRatio,
            dividendYield: tick.dividendYield,
            source: tick.source,
            verified: tick.verified,
            preventionApplied: tick.preventionApplied,
            timestamp: tick.timestamp || new Date().toISOString()
          });

          this.wss.clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
              const subs = this.subscriptions.get(client as WebSocket);
              if (subs?.has(ticker)) {
                this.safeSend(client as WebSocket, payload);
              }
            }
          });
        }
      }
    }, 3000);

    // 2. Real multi-source live sync (every 5 seconds)
    this.syncInterval = setInterval(async () => {
      try {
        const activeTickers = new Set<string>();
        this.subscriptions.forEach(subs => subs.forEach(t => activeTickers.add(t)));
        ['^GSPC', '^DJI', '^IXIC', '^RUT', '^TNX', '^TYX', '^FVX', '^IRX', 'TLT', 'IEF', 'BND', 'SPY', 'QQQ', 'BTC-USD', 'ETH-USD'].forEach(t => activeTickers.add(t));
        if (activeTickers.size > 0) {
          await getAccurateBatchQuotes(Array.from(activeTickers));
        }
      } catch {
        // Keep sync loop alive across transient upstream failures
      }
    }, 5000);
  }

  public close() {
    if (this.broadcastInterval) clearInterval(this.broadcastInterval);
    if (this.syncInterval) clearInterval(this.syncInterval);
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
    this.wss.close();
  }
}
