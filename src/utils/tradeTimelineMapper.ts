import { ActiveTrade, ClosedTrade } from '../services/QuantTraderBrain';

export interface HistoricalPriceBar {
  date: string; // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface TradeExecutionPoint {
  tradeId: string;
  ticker: string;
  kind: 'ENTRY' | 'EXIT' | 'ACTIVE_ENTRY';
  tradeType: 'LONG' | 'SHORT';
  price: number;
  quantity: number;
  outcome?: 'WIN' | 'LOSS' | 'ACTIVE';
  pnl?: number;
  pnlPct?: number;
  timeLabel: string;
  setup: string;
}

export interface MappedTradeSpan {
  tradeId: string;
  ticker: string;
  tradeType: 'LONG' | 'SHORT';
  status: 'WIN' | 'LOSS' | 'ACTIVE';
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  stopLoss?: number;
  takeProfit1?: number;
  pnl: number;
  pnlPct: number;
  quantity: number;
  setup: string;
}

export interface TradeTimelineChartPoint {
  date: string;
  dateLabel: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  longEntryPrice: number | null;
  shortEntryPrice: number | null;
  winExitPrice: number | null;
  lossExitPrice: number | null;
  activeEntryPrice: number | null;
  executions: TradeExecutionPoint[];
}

export interface TradeTimelineResult {
  points: TradeTimelineChartPoint[];
  spans: MappedTradeSpan[];
  yDomain: [number, number];
}

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const d = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function toIsoDay(raw?: string): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().split('T')[0];
}

function findBarIndexByIsoDay(bars: HistoricalPriceBar[], isoDay: string | null): number | null {
  if (!isoDay || bars.length === 0) return null;
  const exact = bars.findIndex((b) => b.date === isoDay);
  if (exact >= 0) return exact;

  // Closest prior trading day (handles weekends/holidays)
  let bestIdx = -1;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i].date <= isoDay) {
      bestIdx = i;
    } else {
      break;
    }
  }
  if (bestIdx >= 0) return bestIdx;
  return 0;
}

function findClosestPriceBarIndex(
  bars: HistoricalPriceBar[],
  targetPrice: number,
  minIdx: number,
  maxIdx: number
): number {
  const start = Math.max(0, minIdx);
  const end = Math.min(bars.length - 1, maxIdx);
  let bestIdx = end;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = start; i <= end; i++) {
    const diff = Math.abs(bars[i].close - targetPrice);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function buildTradeTimelineData(params: {
  ticker: string;
  bars: HistoricalPriceBar[];
  closedTrades: ClosedTrade[];
  activeTrades: ActiveTrade[];
}): TradeTimelineResult {
  const cleanTicker = params.ticker.trim().toUpperCase();
  const sortedBars = [...params.bars]
    .filter((b) => b && b.date && Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (sortedBars.length === 0) {
    return {
      points: [],
      spans: [],
      yDomain: [0, 100]
    };
  }

  const points: TradeTimelineChartPoint[] = sortedBars.map((b) => ({
    date: b.date,
    dateLabel: formatShortDate(b.date),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume ?? 0,
    longEntryPrice: null,
    shortEntryPrice: null,
    winExitPrice: null,
    lossExitPrice: null,
    activeEntryPrice: null,
    executions: []
  }));

  const spans: MappedTradeSpan[] = [];

  const tickerClosed = params.closedTrades.filter(
    (t) => t.ticker.trim().toUpperCase() === cleanTicker
  );
  const tickerActive = params.activeTrades.filter(
    (t) => t.ticker.trim().toUpperCase() === cleanTicker
  );

  let minY = Math.min(...sortedBars.map((b) => b.low || b.close));
  let maxY = Math.max(...sortedBars.map((b) => b.high || b.close));

  // Map Closed Trades onto bars
  tickerClosed.forEach((trade, idx) => {
    const exitDay = toIsoDay(trade.exitIso);
    const entryDay = toIsoDay(trade.entryIso);

    let exitIdx = findBarIndexByIsoDay(sortedBars, exitDay);
    if (exitIdx === null) {
      const lookbackStart = Math.max(0, sortedBars.length - 12);
      exitIdx =
        sortedBars.length > 3
          ? Math.max(1, sortedBars.length - 1 - (idx % Math.min(5, sortedBars.length - 1)))
          : sortedBars.length - 1;
      if (lookbackStart < exitIdx) {
        const candidate = findClosestPriceBarIndex(sortedBars, trade.exitPrice, lookbackStart, sortedBars.length - 1);
        if (candidate > 0) exitIdx = candidate;
      }
    }

    let entryIdx = findBarIndexByIsoDay(sortedBars, entryDay);
    if (entryIdx === null) {
      const searchStart = Math.max(0, exitIdx - 10);
      const searchEnd = Math.max(0, exitIdx - 1);
      entryIdx = findClosestPriceBarIndex(sortedBars, trade.entryPrice, searchStart, searchEnd);
    }

    if (entryIdx > exitIdx) {
      entryIdx = exitIdx;
    }

    const entryBar = points[entryIdx];
    const exitBar = points[exitIdx];

    if (trade.tradeType === 'LONG') {
      entryBar.longEntryPrice = trade.entryPrice;
    } else {
      entryBar.shortEntryPrice = trade.entryPrice;
    }

    if (trade.outcome === 'WIN') {
      exitBar.winExitPrice = trade.exitPrice;
    } else {
      exitBar.lossExitPrice = trade.exitPrice;
    }

    entryBar.executions.push({
      tradeId: trade.id,
      ticker: cleanTicker,
      kind: 'ENTRY',
      tradeType: trade.tradeType,
      price: trade.entryPrice,
      quantity: trade.quantity,
      outcome: trade.outcome,
      pnl: trade.pnl,
      pnlPct: trade.pnlPct,
      timeLabel: trade.entryTime,
      setup: trade.setup
    });

    exitBar.executions.push({
      tradeId: trade.id,
      ticker: cleanTicker,
      kind: 'EXIT',
      tradeType: trade.tradeType,
      price: trade.exitPrice,
      quantity: trade.quantity,
      outcome: trade.outcome,
      pnl: trade.pnl,
      pnlPct: trade.pnlPct,
      timeLabel: trade.exitTime,
      setup: trade.setup
    });

    spans.push({
      tradeId: trade.id,
      ticker: cleanTicker,
      tradeType: trade.tradeType,
      status: trade.outcome,
      entryDate: entryBar.date,
      exitDate: exitBar.date,
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
      pnl: trade.pnl,
      pnlPct: trade.pnlPct,
      quantity: trade.quantity,
      setup: trade.setup
    });

    minY = Math.min(minY, trade.entryPrice, trade.exitPrice);
    maxY = Math.max(maxY, trade.entryPrice, trade.exitPrice);
  });

  // Map Active Open Positions onto bars
  tickerActive.forEach((trade) => {
    const entryDay = toIsoDay(trade.entryIso);
    let entryIdx = findBarIndexByIsoDay(sortedBars, entryDay);
    if (entryIdx === null) {
      entryIdx = Math.max(0, sortedBars.length - 2);
    }
    const latestIdx = sortedBars.length - 1;
    if (entryIdx > latestIdx) entryIdx = latestIdx;

    const entryBar = points[entryIdx];
    const latestBar = points[latestIdx];

    entryBar.activeEntryPrice = trade.entryPrice;
    entryBar.executions.push({
      tradeId: trade.id,
      ticker: cleanTicker,
      kind: 'ACTIVE_ENTRY',
      tradeType: trade.tradeType,
      price: trade.entryPrice,
      quantity: trade.quantity,
      outcome: 'ACTIVE',
      pnl: trade.unrealizedPnl,
      pnlPct: trade.unrealizedPnlPct,
      timeLabel: trade.entryTime,
      setup: trade.setup
    });

    spans.push({
      tradeId: trade.id,
      ticker: cleanTicker,
      tradeType: trade.tradeType,
      status: 'ACTIVE',
      entryDate: entryBar.date,
      exitDate: latestBar.date,
      entryPrice: trade.entryPrice,
      exitPrice: trade.currentPrice,
      stopLoss: trade.stopLoss,
      takeProfit1: trade.takeProfit1,
      pnl: trade.unrealizedPnl,
      pnlPct: trade.unrealizedPnlPct,
      quantity: trade.quantity,
      setup: trade.setup
    });

    minY = Math.min(minY, trade.entryPrice, trade.currentPrice);
    maxY = Math.max(maxY, trade.entryPrice, trade.currentPrice);
  });

  const spread = Math.max(0.5, maxY - minY);
  const pad = spread * 0.08;
  const yDomain: [number, number] = [
    Number(Math.max(0.01, minY - pad).toFixed(2)),
    Number((maxY + pad).toFixed(2))
  ];

  return {
    points,
    spans,
    yDomain
  };
}
