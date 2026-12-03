import { ActiveTrade, ClosedTrade } from '../services/QuantTraderBrain';

export interface PnLCategoryDatum {
  id: 'realized_win' | 'realized_loss' | 'realized_net' | 'unrealized' | 'combined';
  label: string;
  shortLabel: string;
  value: number;
  count: number;
  color: string;
}

export interface WinLossMetrics {
  winCount: number;
  lossCount: number;
  openCount: number;
  closedTotal: number;
  winRatePct: number;
  lossRatePct: number;
  winLossCountRatio: number | null;
  profitFactor: number | null;
  avgWin: number;
  avgLoss: number;
  payoffRatio: number | null;
  expectancy: number;
}

export interface TradeFrequencyBucket {
  dateKey: string;
  dateLabel: string;
  wins: number;
  losses: number;
  openEntries: number;
  totalCount: number;
  netPnl: number;
  cumulativeRealizedPnl: number;
}

export interface TradePerformanceBreakdown {
  scopeTicker: string | null;
  realizedPnl: number;
  grossWinsPnl: number;
  grossLossesPnl: number;
  unrealizedPnl: number;
  combinedNetPnl: number;
  pnlCategories: PnLCategoryDatum[];
  winLoss: WinLossMetrics;
  frequencyBuckets: TradeFrequencyBucket[];
  granularity: 'daily' | 'weekly';
  activeDaysCount: number;
  peakBucketTrades: number;
  avgTradesPerActiveBucket: number;
}

function toIsoDay(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().split('T')[0];
}

function formatShortDay(isoDay: string): string {
  const parts = isoDay.split('-');
  if (parts.length !== 3) return isoDay;
  const d = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  if (Number.isNaN(d.getTime())) return isoDay;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function addDaysUtc(isoDay: string, delta: number): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().split('T')[0];
}

function weekStartIso(isoDay: string): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0 Sun .. 6 Sat
  const diffToMon = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);
  return dt.toISOString().split('T')[0];
}

export function buildTradePerformanceBreakdown(params: {
  closedTrades: ClosedTrade[];
  activeTrades: ActiveTrade[];
  scopeTicker?: string | null;
  referenceTodayIso?: string;
}): TradePerformanceBreakdown {
  const cleanScope = params.scopeTicker ? params.scopeTicker.trim().toUpperCase() : null;

  const closed = (params.closedTrades || []).filter((t) =>
    cleanScope ? t.ticker.trim().toUpperCase() === cleanScope : true
  );
  const active = (params.activeTrades || []).filter((t) =>
    cleanScope ? t.ticker.trim().toUpperCase() === cleanScope : true
  );

  // 1. Realized vs Unrealized PnL
  let grossWinsPnl = 0;
  let grossLossesPnl = 0;
  let winCount = 0;
  let lossCount = 0;

  closed.forEach((t) => {
    const pnl = Number(t.pnl) || 0;
    const isWin = t.outcome === 'WIN' || (t.outcome !== 'LOSS' && pnl >= 0);
    if (isWin) {
      winCount += 1;
      grossWinsPnl += Math.max(0, pnl);
    } else {
      lossCount += 1;
      grossLossesPnl += Math.min(0, pnl);
    }
  });

  const realizedPnl = closed.reduce((acc, t) => acc + (Number(t.pnl) || 0), 0);
  const unrealizedPnl = active.reduce((acc, t) => acc + (Number(t.unrealizedPnl) || 0), 0);
  const combinedNetPnl = realizedPnl + unrealizedPnl;
  const closedTotal = closed.length;
  const openCount = active.length;

  const winRatePct = closedTotal > 0 ? (winCount / closedTotal) * 100 : 0;
  const lossRatePct = closedTotal > 0 ? (lossCount / closedTotal) * 100 : 0;
  const winLossCountRatio = lossCount > 0 ? winCount / lossCount : winCount > 0 ? null : 0;
  const profitFactor =
    Math.abs(grossLossesPnl) > 0
      ? grossWinsPnl / Math.abs(grossLossesPnl)
      : grossWinsPnl > 0
        ? null
        : 0;
  const avgWin = winCount > 0 ? grossWinsPnl / winCount : 0;
  const avgLoss = lossCount > 0 ? Math.abs(grossLossesPnl) / lossCount : 0;
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? null : 0;
  const expectancy =
    closedTotal > 0
      ? (winCount / closedTotal) * avgWin - (lossCount / closedTotal) * avgLoss
      : 0;

  const pnlCategories: PnLCategoryDatum[] = [
    {
      id: 'realized_win',
      label: 'Realized Gains',
      shortLabel: 'Wins',
      value: Number(grossWinsPnl.toFixed(2)),
      count: winCount,
      color: '#10b981',
    },
    {
      id: 'realized_loss',
      label: 'Realized Losses',
      shortLabel: 'Losses',
      value: Number(grossLossesPnl.toFixed(2)),
      count: lossCount,
      color: '#f43f5e',
    },
    {
      id: 'realized_net',
      label: 'Net Realized PnL',
      shortLabel: 'Realized',
      value: Number(realizedPnl.toFixed(2)),
      count: closedTotal,
      color: realizedPnl >= 0 ? '#34d399' : '#fb7185',
    },
    {
      id: 'unrealized',
      label: 'Unrealized Open PnL',
      shortLabel: 'Unrealized',
      value: Number(unrealizedPnl.toFixed(2)),
      count: openCount,
      color: unrealizedPnl >= 0 ? '#38bdf8' : '#f59e0b',
    },
    {
      id: 'combined',
      label: 'Combined Net PnL',
      shortLabel: 'Total Net',
      value: Number(combinedNetPnl.toFixed(2)),
      count: closedTotal + openCount,
      color: combinedNetPnl >= 0 ? '#818cf8' : '#f43f5e',
    },
  ];

  // 2. Trade Frequency Over Time
  const fallbackDay =
    toIsoDay(params.referenceTodayIso) || new Date().toISOString().split('T')[0];

  interface RawDayAgg {
    wins: number;
    losses: number;
    openEntries: number;
    netPnl: number;
  }

  const dayMap = new Map<string, RawDayAgg>();
  const ensureDay = (day: string): RawDayAgg => {
    let row = dayMap.get(day);
    if (!row) {
      row = { wins: 0, losses: 0, openEntries: 0, netPnl: 0 };
      dayMap.set(day, row);
    }
    return row;
  };

  closed.forEach((t) => {
    const day = toIsoDay(t.exitIso) || toIsoDay(t.entryIso) || fallbackDay;
    const agg = ensureDay(day);
    const pnl = Number(t.pnl) || 0;
    const isWin = t.outcome === 'WIN' || (t.outcome !== 'LOSS' && pnl >= 0);
    if (isWin) agg.wins += 1;
    else agg.losses += 1;
    agg.netPnl += pnl;
  });

  active.forEach((t) => {
    const day = toIsoDay(t.entryIso) || fallbackDay;
    const agg = ensureDay(day);
    agg.openEntries += 1;
  });

  const sortedDays = Array.from(dayMap.keys()).sort();
  let frequencyBuckets: TradeFrequencyBucket[] = [];
  let granularity: 'daily' | 'weekly' = 'daily';

  if (sortedDays.length > 0) {
    const minDay = sortedDays[0];
    const maxDay = sortedDays[sortedDays.length - 1];
    const spanDays = Math.max(
      1,
      Math.round(
        (Date.parse(`${maxDay}T00:00:00Z`) - Date.parse(`${minDay}T00:00:00Z`)) / 86400000
      ) + 1
    );

    if (spanDays <= 45) {
      granularity = 'daily';
      // Pad with 1 day before if single day so D3 chart looks balanced
      const startDay = spanDays < 5 ? addDaysUtc(minDay, -(5 - spanDays)) : minDay;
      let cursor = startDay;
      let cumPnl = 0;
      let guard = 0;
      while (cursor <= maxDay && guard < 90) {
        const agg = dayMap.get(cursor) || { wins: 0, losses: 0, openEntries: 0, netPnl: 0 };
        cumPnl += agg.netPnl;
        frequencyBuckets.push({
          dateKey: cursor,
          dateLabel: formatShortDay(cursor),
          wins: agg.wins,
          losses: agg.losses,
          openEntries: agg.openEntries,
          totalCount: agg.wins + agg.losses + agg.openEntries,
          netPnl: Number(agg.netPnl.toFixed(2)),
          cumulativeRealizedPnl: Number(cumPnl.toFixed(2)),
        });
        cursor = addDaysUtc(cursor, 1);
        guard += 1;
      }
    } else {
      granularity = 'weekly';
      const weekMap = new Map<string, RawDayAgg>();
      sortedDays.forEach((day) => {
        const wk = weekStartIso(day);
        const agg = dayMap.get(day)!;
        const prev = weekMap.get(wk) || { wins: 0, losses: 0, openEntries: 0, netPnl: 0 };
        weekMap.set(wk, {
          wins: prev.wins + agg.wins,
          losses: prev.losses + agg.losses,
          openEntries: prev.openEntries + agg.openEntries,
          netPnl: prev.netPnl + agg.netPnl,
        });
      });

      const minWk = weekStartIso(minDay);
      const maxWk = weekStartIso(maxDay);
      let cursor = minWk;
      let cumPnl = 0;
      let guard = 0;
      while (cursor <= maxWk && guard < 104) {
        const agg = weekMap.get(cursor) || { wins: 0, losses: 0, openEntries: 0, netPnl: 0 };
        cumPnl += agg.netPnl;
        frequencyBuckets.push({
          dateKey: cursor,
          dateLabel: formatShortDay(cursor),
          wins: agg.wins,
          losses: agg.losses,
          openEntries: agg.openEntries,
          totalCount: agg.wins + agg.losses + agg.openEntries,
          netPnl: Number(agg.netPnl.toFixed(2)),
          cumulativeRealizedPnl: Number(cumPnl.toFixed(2)),
        });
        cursor = addDaysUtc(cursor, 7);
        guard += 1;
      }
    }
  }

  const activeBuckets = frequencyBuckets.filter((b) => b.totalCount > 0);
  const activeDaysCount = dayMap.size;
  const peakBucketTrades = frequencyBuckets.reduce((m, b) => Math.max(m, b.totalCount), 0);
  const avgTradesPerActiveBucket =
    activeBuckets.length > 0
      ? (closedTotal + openCount) / activeBuckets.length
      : 0;

  return {
    scopeTicker: cleanScope,
    realizedPnl: Number(realizedPnl.toFixed(2)),
    grossWinsPnl: Number(grossWinsPnl.toFixed(2)),
    grossLossesPnl: Number(grossLossesPnl.toFixed(2)),
    unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
    combinedNetPnl: Number(combinedNetPnl.toFixed(2)),
    pnlCategories,
    winLoss: {
      winCount,
      lossCount,
      openCount,
      closedTotal,
      winRatePct: Number(winRatePct.toFixed(1)),
      lossRatePct: Number(lossRatePct.toFixed(1)),
      winLossCountRatio: winLossCountRatio !== null ? Number(winLossCountRatio.toFixed(2)) : null,
      profitFactor: profitFactor !== null ? Number(profitFactor.toFixed(2)) : null,
      avgWin: Number(avgWin.toFixed(2)),
      avgLoss: Number(avgLoss.toFixed(2)),
      payoffRatio: payoffRatio !== null ? Number(payoffRatio.toFixed(2)) : null,
      expectancy: Number(expectancy.toFixed(2)),
    },
    frequencyBuckets,
    granularity,
    activeDaysCount,
    peakBucketTrades,
    avgTradesPerActiveBucket: Number(avgTradesPerActiveBucket.toFixed(2)),
  };
}
