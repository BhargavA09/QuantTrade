export interface BrokerStatus {
  connected: boolean;
  provider: 'alpaca';
  paper: boolean;
  source: 'env' | 'session' | null;
  label?: string;
  keyPreview?: string;
  accountNumber?: string;
  status?: string;
  equity?: number;
  cash?: number;
  buyingPower?: number;
  portfolioValue?: number;
  lastEquity?: number;
  currency?: string;
  envConfigured?: boolean;
  message?: string;
  error?: string;
}

export interface BrokerAccount {
  id: string;
  accountNumber: string;
  status: string;
  paper: boolean;
  label: string;
  currency: string;
  equity: number;
  lastEquity: number;
  dayPnl: number;
  dayPnlPct: number;
  cash: number;
  buyingPower: number;
  regtBuyingPower: number;
  daytradingBuyingPower: number;
  portfolioValue: number;
  initialMargin: number;
  maintenanceMargin: number;
  longMarketValue: number;
  shortMarketValue: number;
  daytradeCount: number;
  patternDayTrader: boolean;
  tradingBlocked: boolean;
  accountBlocked: boolean;
  shortingEnabled: boolean;
  multiplier: string;
  createdAt?: string;
}

export interface BrokerClock {
  isOpen: boolean;
  timestamp: string;
  nextOpen: string;
  nextClose: string;
}

export interface BrokerPosition {
  assetId: string;
  symbol: string;
  exchange: string;
  assetClass: string;
  side: string;
  qty: number;
  avgEntryPrice: number;
  currentPrice: number;
  lastdayPrice: number;
  marketValue: number;
  costBasis: number;
  unrealizedPl: number;
  unrealizedPlpc: number;
  unrealizedIntradayPl: number;
  unrealizedIntradayPlpc: number;
  changeToday: number;
}

export interface BrokerOrder {
  id: string;
  clientOrderId?: string;
  symbol: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit' | 'stop' | 'stop_limit';
  timeInForce: string;
  qty: number | null;
  notional: number | null;
  filledQty: number;
  filledAvgPrice: number | null;
  limitPrice: number | null;
  stopPrice: number | null;
  status: string;
  submittedAt: string;
  filledAt: string | null;
  canceledAt: string | null;
}

export interface BrokerQuote {
  success: boolean;
  source: string;
  symbol: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
  volume: number;
  high: number;
  low: number;
  open: number;
  timestamp: string;
}

export interface CreateOrderInput {
  symbol: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit' | 'stop' | 'stop_limit';
  timeInForce: 'day' | 'gtc' | 'ioc' | 'fok';
  qty: number;
  limitPrice?: number;
  stopPrice?: number;
}

const SESSION_STORAGE_KEY = 'qt_broker_session_id';

class BrokerClientService {
  private listeners = new Set<(status: BrokerStatus) => void>();
  private status: BrokerStatus = {
    connected: false,
    provider: 'alpaca',
    paper: true,
    source: null,
  };

  private getSessionId(): string | null {
    try {
      return typeof window !== 'undefined' ? sessionStorage.getItem(SESSION_STORAGE_KEY) : null;
    } catch {
      return null;
    }
  }

  private setSessionId(id: string | null) {
    try {
      if (typeof window === 'undefined') return;
      if (id) sessionStorage.setItem(SESSION_STORAGE_KEY, id);
      else sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { Accept: 'application/json', ...(extra || {}) };
    const sid = this.getSessionId();
    if (sid) h['X-Broker-Session'] = sid;
    return h;
  }

  private emit() {
    this.listeners.forEach((fn) => fn(this.status));
  }

  public getStatusSnapshot(): BrokerStatus {
    return this.status;
  }

  public subscribe(fn: (status: BrokerStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  public async refreshStatus(): Promise<BrokerStatus> {
    try {
      const res = await fetch('/api/broker/status', { headers: this.headers() });
      const data = await res.json();
      this.status = data;
      this.emit();
      return data;
    } catch {
      this.status = {
        connected: false,
        provider: 'alpaca',
        paper: true,
        source: null,
        error: 'Unable to reach brokerage proxy service.',
      };
      this.emit();
      return this.status;
    }
  }

  public async connect(params: { keyId: string; secretKey: string; paper: boolean; label?: string }) {
    const res = await fetch('/api/broker/connect', {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Brokerage connection failed.');
    }
    if (data.sessionId) {
      this.setSessionId(data.sessionId);
    }
    await this.refreshStatus();
    return data;
  }

  public async disconnect() {
    try {
      await fetch('/api/broker/disconnect', {
        method: 'POST',
        headers: this.headers(),
      });
    } finally {
      this.setSessionId(null);
      await this.refreshStatus();
    }
  }

  public async fetchAccount(): Promise<{ account: BrokerAccount; clock: BrokerClock | null }> {
    const res = await fetch('/api/broker/account', { headers: this.headers() });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Unable to load account.');
    return { account: data.account, clock: data.clock || null };
  }

  public async fetchPositions(): Promise<BrokerPosition[]> {
    const res = await fetch('/api/broker/positions', { headers: this.headers() });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Unable to load positions.');
    return data.positions || [];
  }

  public async fetchOrders(status: 'open' | 'closed' | 'all' = 'all'): Promise<BrokerOrder[]> {
    const res = await fetch(`/api/broker/orders?status=${status}&limit=100`, { headers: this.headers() });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Unable to load orders.');
    return data.orders || [];
  }

  public async createOrder(input: CreateOrderInput): Promise<BrokerOrder> {
    const res = await fetch('/api/broker/orders', {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Order rejected.');
    await this.refreshStatus();
    return data.order;
  }

  public async cancelOrder(orderId: string): Promise<void> {
    const res = await fetch(`/api/broker/orders/${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
      headers: this.headers(),
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Failed to cancel order.');
  }

  public async closePosition(symbol: string): Promise<void> {
    const res = await fetch(`/api/broker/positions/${encodeURIComponent(symbol)}`, {
      method: 'DELETE',
      headers: this.headers(),
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Failed to close position.');
    await this.refreshStatus();
  }

  public async fetchQuote(symbol: string): Promise<BrokerQuote> {
    const res = await fetch(`/api/broker/quote/${encodeURIComponent(symbol.toUpperCase())}`, {
      headers: this.headers(),
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || 'Unable to fetch brokerage quote.');
    return data;
  }
}

export const brokerService = new BrokerClientService();
