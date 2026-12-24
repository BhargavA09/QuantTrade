import crypto from "crypto";
import type { Request, Response } from "express";

export interface BrokerCredentials {
  keyId: string;
  secretKey: string;
  paper: boolean;
  label?: string;
  connectedAt: string;
  source: "env" | "session";
}

interface SessionEntry {
  creds: BrokerCredentials;
  lastUsedAt: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours in-memory TTL
const MAX_SESSIONS = 200;
const MAX_ALPACA_RESPONSE_BYTES = 5 * 1024 * 1024;
const SESSION_TOKEN_RE = /^[a-f0-9]{32,128}$/;
const ALLOWED_ALPACA_HOSTS = new Set([
  "paper-api.alpaca.markets",
  "api.alpaca.markets",
  "data.alpaca.markets",
]);
const sessions = new Map<string, SessionEntry>();

function isAllowedAlpacaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && ALLOWED_ALPACA_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

// Periodic cleanup of expired in-memory sessions
setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of sessions.entries()) {
    if (now - entry.lastUsedAt > SESSION_TTL_MS) {
      sessions.delete(id);
    }
  }
}, 15 * 60 * 1000).unref();

function getEnvCredentials(): BrokerCredentials | null {
  const keyId = (process.env.APCA_API_KEY_ID || process.env.ALPACA_API_KEY || "").trim();
  const secretKey = (process.env.APCA_API_SECRET_KEY || process.env.ALPACA_SECRET_KEY || "").trim();
  if (!keyId || !secretKey) return null;
  const paperFlag = (process.env.APCA_PAPER ?? "true").toLowerCase();
  const paper = paperFlag !== "false" && paperFlag !== "0";
  return {
    keyId,
    secretKey,
    paper,
    label: paper ? "Alpaca Paper (.env)" : "Alpaca Live (.env)",
    connectedAt: new Date().toISOString(),
    source: "env",
  };
}

function getTradingBaseUrl(paper: boolean): string {
  return paper ? "https://paper-api.alpaca.markets" : "https://api.alpaca.markets";
}

function getDataBaseUrl(): string {
  return "https://data.alpaca.markets";
}

function extractSessionId(req: Request): string | null {
  const hdr = req.headers["x-broker-session"];
  if (typeof hdr === "string") {
    const tok = hdr.trim().toLowerCase();
    if (SESSION_TOKEN_RE.test(tok)) return tok;
  }
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    const tok = auth.slice(7).trim().toLowerCase();
    if (SESSION_TOKEN_RE.test(tok)) return tok;
  }
  return null;
}

export function resolveBrokerCredentials(req: Request): { creds: BrokerCredentials | null; sessionId: string | null } {
  const sessionId = extractSessionId(req);
  if (sessionId) {
    const entry = sessions.get(sessionId);
    if (entry) {
      entry.lastUsedAt = Date.now();
      return { creds: entry.creds, sessionId };
    }
  }
  const envCreds = getEnvCredentials();
  if (envCreds) return { creds: envCreds, sessionId: null };
  return { creds: null, sessionId: null };
}

function maskKeyId(keyId: string): string {
  if (!keyId) return "";
  if (keyId.length <= 6) return "••••••";
  return `${keyId.slice(0, 4)}••••${keyId.slice(-4)}`;
}

async function alpacaFetch<T = any>(
  url: string,
  creds: BrokerCredentials,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  if (!isAllowedAlpacaUrl(url)) {
    return { ok: false, status: 400, data: null, error: "Invalid brokerage endpoint." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "APCA-API-KEY-ID": creds.keyId,
        "APCA-API-SECRET-KEY": creds.secretKey,
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    });
    const contentLen = Number(res.headers.get("content-length") || 0);
    if (contentLen > MAX_ALPACA_RESPONSE_BYTES) {
      return { ok: false, status: 502, data: null, error: "Brokerage response exceeded size limit." };
    }
    const text = await res.text();
    if (text.length > MAX_ALPACA_RESPONSE_BYTES) {
      return { ok: false, status: 502, data: null, error: "Brokerage response exceeded size limit." };
    }
    let parsed: any = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: "Unexpected non-JSON brokerage response." };
      }
    }
    if (!res.ok) {
      const msg =
        parsed?.message ||
        parsed?.error ||
        `Broker API returned HTTP ${res.status}`;
      return { ok: false, status: res.status, data: null, error: msg };
    }
    return { ok: true, status: res.status, data: parsed as T };
  } catch (err: any) {
    const isAbort = err?.name === "AbortError";
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      data: null,
      error: isAbort ? "Brokerage API request timed out." : "Unable to reach brokerage API.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleBrokerStatus(req: Request, res: Response) {
  const { creds } = resolveBrokerCredentials(req);
  if (!creds) {
    return res.json({
      connected: false,
      provider: "alpaca",
      paper: true,
      source: null,
      envConfigured: Boolean(getEnvCredentials()),
      message: "Connect an Alpaca Paper or Live brokerage account to stream real account equity, positions, and live orders.",
    });
  }

  const acct = await alpacaFetch(`${getTradingBaseUrl(creds.paper)}/v2/account`, creds);
  if (!acct.ok || !acct.data) {
    return res.json({
      connected: false,
      provider: "alpaca",
      paper: creds.paper,
      source: creds.source,
      keyPreview: maskKeyId(creds.keyId),
      error: acct.error || "Unable to verify brokerage credentials.",
    });
  }

  return res.json({
    connected: true,
    provider: "alpaca",
    paper: creds.paper,
    source: creds.source,
    label: creds.label || (creds.paper ? "Alpaca Paper" : "Alpaca Live"),
    keyPreview: maskKeyId(creds.keyId),
    connectedAt: creds.connectedAt,
    accountNumber: acct.data.account_number,
    status: acct.data.status,
    equity: Number(acct.data.equity || 0),
    cash: Number(acct.data.cash || 0),
    buyingPower: Number(acct.data.buying_power || 0),
    portfolioValue: Number(acct.data.portfolio_value || acct.data.equity || 0),
    lastEquity: Number(acct.data.last_equity || acct.data.equity || 0),
    currency: acct.data.currency || "USD",
  });
}

export async function handleBrokerConnect(req: Request, res: Response) {
  const keyId = String(req.body?.keyId || "").trim();
  const secretKey = String(req.body?.secretKey || "").trim();
  const paper = req.body?.paper !== false;
  const label = String(req.body?.label || "").trim().slice(0, 48);

  if (!keyId || !secretKey) {
    return res.status(400).json({
      success: false,
      error: "Both API Key ID and Secret Key are required.",
    });
  }

  if (keyId.length < 10 || keyId.length > 128 || secretKey.length < 16 || secretKey.length > 256 || /\s/.test(keyId) || /\s/.test(secretKey)) {
    return res.status(400).json({
      success: false,
      error: "Credentials appear invalid. Verify your Alpaca Key ID and Secret Key.",
    });
  }

  const candidate: BrokerCredentials = {
    keyId,
    secretKey,
    paper,
    label: label || (paper ? "Alpaca Paper Account" : "Alpaca Live Account"),
    connectedAt: new Date().toISOString(),
    source: "session",
  };

  const check = await alpacaFetch(`${getTradingBaseUrl(paper)}/v2/account`, candidate);
  if (!check.ok || !check.data) {
    return res.status(check.status === 401 || check.status === 403 ? 401 : 502).json({
      success: false,
      error: check.error || "Brokerage rejected these credentials.",
    });
  }

  if (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey) sessions.delete(oldestKey);
  }
  const sessionId = crypto.randomBytes(24).toString("hex");
  sessions.set(sessionId, { creds: candidate, lastUsedAt: Date.now() });

  return res.json({
    success: true,
    sessionId,
    provider: "alpaca",
    paper,
    label: candidate.label,
    keyPreview: maskKeyId(keyId),
    account: normalizeAccount(check.data, paper, candidate.label),
  });
}

export function handleBrokerDisconnect(req: Request, res: Response) {
  const sessionId = extractSessionId(req);
  if (sessionId) {
    sessions.delete(sessionId);
  }
  return res.json({ success: true, disconnected: true });
}

function normalizeAccount(raw: any, paper: boolean, label?: string) {
  const equity = Number(raw.equity || 0);
  const lastEquity = Number(raw.last_equity || equity);
  const dayPnl = equity - lastEquity;
  const dayPnlPct = lastEquity > 0 ? (dayPnl / lastEquity) * 100 : 0;
  return {
    id: raw.id,
    accountNumber: raw.account_number,
    status: raw.status,
    paper,
    label: label || (paper ? "Alpaca Paper" : "Alpaca Live"),
    currency: raw.currency || "USD",
    equity,
    lastEquity,
    dayPnl: Number(dayPnl.toFixed(2)),
    dayPnlPct: Number(dayPnlPct.toFixed(2)),
    cash: Number(raw.cash || 0),
    buyingPower: Number(raw.buying_power || 0),
    regtBuyingPower: Number(raw.regt_buying_power || raw.buying_power || 0),
    daytradingBuyingPower: Number(raw.daytrading_buying_power || 0),
    portfolioValue: Number(raw.portfolio_value || equity),
    initialMargin: Number(raw.initial_margin || 0),
    maintenanceMargin: Number(raw.maintenance_margin || 0),
    longMarketValue: Number(raw.long_market_value || 0),
    shortMarketValue: Number(raw.short_market_value || 0),
    daytradeCount: Number(raw.daytrade_count || 0),
    patternDayTrader: Boolean(raw.pattern_day_trader),
    tradingBlocked: Boolean(raw.trading_blocked),
    accountBlocked: Boolean(raw.account_blocked),
    shortingEnabled: Boolean(raw.shorting_enabled),
    multiplier: String(raw.multiplier || "1"),
    createdAt: raw.created_at,
  };
}

function requireCreds(req: Request, res: Response): BrokerCredentials | null {
  const { creds } = resolveBrokerCredentials(req);
  if (!creds) {
    res.status(401).json({
      success: false,
      connected: false,
      error: "No brokerage account connected. Connect Alpaca Paper or Live keys first.",
    });
    return null;
  }
  return creds;
}

export async function handleBrokerAccount(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const [acctRes, clockRes] = await Promise.all([
    alpacaFetch(`${getTradingBaseUrl(creds.paper)}/v2/account`, creds),
    alpacaFetch(`${getTradingBaseUrl(creds.paper)}/v2/clock`, creds),
  ]);

  if (!acctRes.ok || !acctRes.data) {
    return res.status(acctRes.status || 502).json({
      success: false,
      error: acctRes.error || "Failed to fetch brokerage account.",
    });
  }

  return res.json({
    success: true,
    account: normalizeAccount(acctRes.data, creds.paper, creds.label),
    clock: clockRes.ok && clockRes.data ? {
      isOpen: Boolean(clockRes.data.is_open),
      timestamp: clockRes.data.timestamp,
      nextOpen: clockRes.data.next_open,
      nextClose: clockRes.data.next_close,
    } : null,
  });
}

export async function handleBrokerPositions(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const r = await alpacaFetch<any[]>(`${getTradingBaseUrl(creds.paper)}/v2/positions`, creds);
  if (!r.ok || !Array.isArray(r.data)) {
    return res.status(r.status || 502).json({
      success: false,
      error: r.error || "Failed to fetch brokerage positions.",
    });
  }

  const positions = r.data.map((p) => ({
    assetId: p.asset_id,
    symbol: p.symbol,
    exchange: p.exchange,
    assetClass: p.asset_class,
    side: p.side,
    qty: Number(p.qty || 0),
    avgEntryPrice: Number(p.avg_entry_price || 0),
    currentPrice: Number(p.current_price || 0),
    lastdayPrice: Number(p.lastday_price || 0),
    marketValue: Number(p.market_value || 0),
    costBasis: Number(p.cost_basis || 0),
    unrealizedPl: Number(p.unrealized_pl || 0),
    unrealizedPlpc: Number(p.unrealized_plpc || 0) * 100,
    unrealizedIntradayPl: Number(p.unrealized_intraday_pl || 0),
    unrealizedIntradayPlpc: Number(p.unrealized_intraday_plpc || 0) * 100,
    changeToday: Number(p.change_today || 0) * 100,
  }));

  return res.json({ success: true, positions });
}

export async function handleBrokerOrdersList(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const rawStatus = String(req.query.status || "all").toLowerCase();
  const status = ["open", "closed", "all"].includes(rawStatus) ? rawStatus : "all";
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

  const r = await alpacaFetch<any[]>(
    `${getTradingBaseUrl(creds.paper)}/v2/orders?status=${status}&limit=${limit}&direction=desc`,
    creds
  );
  if (!r.ok || !Array.isArray(r.data)) {
    return res.status(r.status || 502).json({
      success: false,
      error: r.error || "Failed to fetch brokerage orders.",
    });
  }

  const orders = r.data.map((o) => ({
    id: o.id,
    clientOrderId: o.client_order_id,
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    timeInForce: o.time_in_force,
    qty: o.qty ? Number(o.qty) : null,
    notional: o.notional ? Number(o.notional) : null,
    filledQty: Number(o.filled_qty || 0),
    filledAvgPrice: o.filled_avg_price ? Number(o.filled_avg_price) : null,
    limitPrice: o.limit_price ? Number(o.limit_price) : null,
    stopPrice: o.stop_price ? Number(o.stop_price) : null,
    status: o.status,
    submittedAt: o.submitted_at,
    filledAt: o.filled_at,
    canceledAt: o.canceled_at,
  }));

  return res.json({ success: true, orders });
}

export async function handleBrokerOrderCreate(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const symbol = String(req.body?.symbol || "").trim().toUpperCase();
  const side = String(req.body?.side || "").toLowerCase();
  const type = String(req.body?.type || "market").toLowerCase();
  const timeInForce = String(req.body?.timeInForce || "day").toLowerCase();
  const qty = req.body?.qty !== undefined && req.body?.qty !== "" ? Number(req.body.qty) : undefined;
  const limitPrice = req.body?.limitPrice !== undefined && req.body?.limitPrice !== "" ? Number(req.body.limitPrice) : undefined;
  const stopPrice = req.body?.stopPrice !== undefined && req.body?.stopPrice !== "" ? Number(req.body.stopPrice) : undefined;

  if (!/^[A-Z0-9./-]{1,12}$/.test(symbol)) {
    return res.status(400).json({ success: false, error: "Enter a valid ticker symbol." });
  }
  if (side !== "buy" && side !== "sell") {
    return res.status(400).json({ success: false, error: "Order side must be buy or sell." });
  }
  if (!["market", "limit", "stop", "stop_limit"].includes(type)) {
    return res.status(400).json({ success: false, error: "Unsupported order type." });
  }
  if (!["day", "gtc", "ioc", "fok"].includes(timeInForce)) {
    return res.status(400).json({ success: false, error: "Unsupported time in force." });
  }
  if (!qty || !Number.isFinite(qty) || qty <= 0 || qty > 1_000_000) {
    return res.status(400).json({ success: false, error: "Quantity must be between 0 and 1,000,000." });
  }
  if ((type === "limit" || type === "stop_limit") && (!limitPrice || !Number.isFinite(limitPrice) || limitPrice <= 0 || limitPrice > 1_000_000)) {
    return res.status(400).json({ success: false, error: "A valid limit price is required for limit orders." });
  }
  if ((type === "stop" || type === "stop_limit") && (!stopPrice || !Number.isFinite(stopPrice) || stopPrice <= 0 || stopPrice > 1_000_000)) {
    return res.status(400).json({ success: false, error: "A valid stop price is required for stop orders." });
  }

  const payload: Record<string, any> = {
    symbol,
    side,
    type,
    time_in_force: timeInForce,
    qty: String(qty),
  };
  if (limitPrice !== undefined) payload.limit_price = String(limitPrice);
  if (stopPrice !== undefined) payload.stop_price = String(stopPrice);

  const r = await alpacaFetch(`${getTradingBaseUrl(creds.paper)}/v2/orders`, creds, {
    method: "POST",
    body: JSON.stringify(payload),
  });

  if (!r.ok || !r.data) {
    return res.status(r.status || 400).json({
      success: false,
      error: r.error || "Order rejected by brokerage.",
    });
  }

  return res.status(201).json({
    success: true,
    order: {
      id: r.data.id,
      symbol: r.data.symbol,
      side: r.data.side,
      type: r.data.type,
      qty: Number(r.data.qty || qty),
      status: r.data.status,
      timeInForce: r.data.time_in_force,
      submittedAt: r.data.submitted_at,
    },
  });
}

export async function handleBrokerOrderCancel(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const orderId = String(req.params.orderId || "").trim();
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(orderId)) {
    return res.status(400).json({ success: false, error: "Invalid order ID." });
  }

  const r = await alpacaFetch(`${getTradingBaseUrl(creds.paper)}/v2/orders/${encodeURIComponent(orderId)}`, creds, {
    method: "DELETE",
  });
  if (!r.ok) {
    return res.status(r.status || 502).json({
      success: false,
      error: r.error || "Could not cancel order.",
    });
  }
  return res.json({ success: true, canceledOrderId: orderId });
}

export function isAlpacaEquitiesSymbol(symbol: string): boolean {
  const s = symbol.trim().toUpperCase();
  if (!s) return false;
  if (s.includes("=") || s.includes("^") || s.includes("-USD")) return false;
  if (/\.(TO|V|L|AS|PA|DE|T|HK|AX|NS|SW|MI|MC)$/i.test(s)) return false;
  return /^[A-Z][A-Z0-9.]{0,9}$/.test(s);
}

export interface BrokerSnapshotNormalized {
  symbol: string;
  source: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
  spreadBps: number;
  vwap: number;
  volume: number;
  high: number;
  low: number;
  open: number;
  timestamp: string;
}

export async function fetchBrokerSnapshotData(
  req: Request,
  symbol: string
): Promise<BrokerSnapshotNormalized | null> {
  const { creds } = resolveBrokerCredentials(req);
  const sym = symbol.trim().toUpperCase();
  if (!creds || !isAlpacaEquitiesSymbol(sym)) return null;

  const r = await alpacaFetch(
    `${getDataBaseUrl()}/v2/stocks/${encodeURIComponent(sym)}/snapshot?feed=iex`,
    creds
  );
  if (!r.ok || !r.data) return null;

  const snap = r.data;
  const bid = Number(snap?.latestQuote?.bp || 0);
  const ask = Number(snap?.latestQuote?.ap || 0);
  const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : 0;
  const tradePrice = Number(snap?.latestTrade?.p || 0);
  const price = tradePrice > 0 ? tradePrice : (mid > 0 ? mid : Number(snap?.dailyBar?.c || snap?.prevDailyBar?.c || 0));
  if (!(price > 0)) return null;

  const prevClose = Number(snap?.prevDailyBar?.c || price);
  const change = price - prevClose;
  const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0;
  const spreadBps = bid > 0 && ask >= bid && mid > 0 ? ((ask - bid) / mid) * 10000 : 0;

  return {
    symbol: sym,
    source: "Alpaca IEX Live",
    price,
    previousClose: prevClose,
    change: Number(change.toFixed(4)),
    changePercent: Number(changePercent.toFixed(2)),
    bid,
    ask,
    bidSize: Number(snap?.latestQuote?.bs || 0),
    askSize: Number(snap?.latestQuote?.as || 0),
    spreadBps: Number(spreadBps.toFixed(2)),
    vwap: Number(snap?.dailyBar?.vw || snap?.minuteBar?.vw || price),
    volume: Number(snap?.dailyBar?.v || 0),
    high: Number(snap?.dailyBar?.h || price),
    low: Number(snap?.dailyBar?.l || price),
    open: Number(snap?.dailyBar?.o || price),
    timestamp: snap?.latestTrade?.t || snap?.latestQuote?.t || new Date().toISOString(),
  };
}

export async function fetchBrokerBarsData(
  req: Request,
  symbol: string,
  timeframe: string = "1Day",
  limit: number = 120
): Promise<Array<{ date: string; time: string; open: number; high: number; low: number; close: number; price: number; volume: number; vwap: number }> | null> {
  const { creds } = resolveBrokerCredentials(req);
  const sym = symbol.trim().toUpperCase();
  if (!creds || !isAlpacaEquitiesSymbol(sym)) return null;

  const allowedTf = ["1Min", "5Min", "15Min", "1Hour", "1Day", "1Week"];
  const safeTf = allowedTf.includes(timeframe) ? timeframe : "1Day";
  const safeLimit = Math.min(250, Math.max(10, limit));
  const lookbackDays = safeTf === "1Day" ? Math.ceil(safeLimit * 1.65) : safeTf === "1Week" ? safeLimit * 8 : 14;
  const start = new Date(Date.now() - lookbackDays * 86400 * 1000).toISOString();

  const r = await alpacaFetch(
    `${getDataBaseUrl()}/v2/stocks/${encodeURIComponent(sym)}/bars?timeframe=${safeTf}&limit=${safeLimit}&start=${encodeURIComponent(start)}&feed=iex`,
    creds
  );
  if (!r.ok || !r.data || !Array.isArray(r.data.bars) || r.data.bars.length === 0) return null;

  return r.data.bars.map((b: any) => {
    const close = Number(b.c);
    return {
      date: String(b.t).split("T")[0],
      time: String(b.t),
      open: Number(b.o),
      high: Number(b.h),
      low: Number(b.l),
      close,
      price: close,
      volume: Number(b.v || 0),
      vwap: Number(b.vw || close),
    };
  });
}

export async function fetchBrokerPositionForSymbol(req: Request, symbol: string) {
  const { creds } = resolveBrokerCredentials(req);
  const sym = symbol.trim().toUpperCase();
  if (!creds || !isAlpacaEquitiesSymbol(sym)) return null;

  const r = await alpacaFetch<any>(
    `${getTradingBaseUrl(creds.paper)}/v2/positions/${encodeURIComponent(sym)}`,
    creds
  );
  if (!r.ok || !r.data) return null;

  const p = r.data;
  return {
    symbol: p.symbol || sym,
    side: p.side || "long",
    qty: Number(p.qty || 0),
    avgEntryPrice: Number(p.avg_entry_price || 0),
    currentPrice: Number(p.current_price || 0),
    marketValue: Number(p.market_value || 0),
    costBasis: Number(p.cost_basis || 0),
    unrealizedPl: Number(p.unrealized_pl || 0),
    unrealizedPlpc: Number(p.unrealized_plpc || 0) * 100,
    paper: creds.paper,
  };
}

export async function handleBrokerQuote(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const symbol = String(req.params.symbol || "").trim().toUpperCase();
  if (!/^[A-Z0-9./-]{1,12}$/.test(symbol)) {
    return res.status(400).json({ success: false, error: "Invalid ticker symbol." });
  }

  const snap = await fetchBrokerSnapshotData(req, symbol);
  if (!snap) {
    return res.status(502).json({
      success: false,
      error: "Unable to fetch brokerage snapshot quote for this symbol.",
    });
  }

  return res.json({
    success: true,
    ...snap,
  });
}

export async function handleBrokerBars(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const symbol = String(req.params.symbol || "").trim().toUpperCase();
  const timeframe = String(req.query.timeframe || "1Day");
  const limit = Math.min(250, Math.max(10, Number(req.query.limit) || 60));

  if (!/^[A-Z0-9./-]{1,12}$/.test(symbol)) {
    return res.status(400).json({ success: false, error: "Invalid ticker symbol." });
  }
  const allowedTf = ["1Min", "5Min", "15Min", "1Hour", "1Day", "1Week"];
  const safeTf = allowedTf.includes(timeframe) ? timeframe : "1Day";

  const bars = await fetchBrokerBarsData(req, symbol, safeTf, limit);
  if (!bars) {
    return res.status(502).json({
      success: false,
      error: "Unable to fetch brokerage bars.",
    });
  }

  return res.json({ success: true, symbol, timeframe: safeTf, source: "Alpaca IEX Live", bars });
}

export async function handleBrokerClosePosition(req: Request, res: Response) {
  const creds = requireCreds(req, res);
  if (!creds) return;

  const symbol = String(req.params.symbol || "").trim().toUpperCase();
  if (!/^[A-Z0-9./-]{1,12}$/.test(symbol)) {
    return res.status(400).json({ success: false, error: "Invalid ticker symbol." });
  }

  const r = await alpacaFetch(
    `${getTradingBaseUrl(creds.paper)}/v2/positions/${encodeURIComponent(symbol)}`,
    creds,
    { method: "DELETE" }
  );
  if (!r.ok) {
    return res.status(r.status || 502).json({
      success: false,
      error: r.error || "Unable to close position.",
    });
  }

  return res.json({ success: true, symbol, order: r.data });
}
