import { describe, it, expect } from 'vitest';
import { buildTradePerformanceBreakdown } from './tradePerformanceAnalytics';
import { ActiveTrade, ClosedTrade } from '../services/QuantTraderBrain';

const CLOSED_SAMPLE: ClosedTrade[] = [
  {
    id: 'T-1',
    ticker: 'NVDA',
    tradeType: 'LONG',
    entryPrice: 130,
    exitPrice: 140,
    quantity: 100,
    pnl: 1000,
    pnlPct: 7.69,
    outcome: 'WIN',
    entryTime: '09:30',
    exitTime: '15:30',
    entryIso: '2026-11-10T14:30:00Z',
    exitIso: '2026-11-12T20:30:00Z',
    setup: 'Breakout'
  },
  {
    id: 'T-2',
    ticker: 'TSLA',
    tradeType: 'LONG',
    entryPrice: 250,
    exitPrice: 242,
    quantity: 50,
    pnl: -400,
    pnlPct: -3.2,
    outcome: 'LOSS',
    entryTime: '10:00',
    exitTime: '14:00',
    entryIso: '2026-11-11T15:00:00Z',
    exitIso: '2026-11-12T19:00:00Z',
    setup: 'Reversion'
  },
  {
    id: 'T-3',
    ticker: 'NVDA',
    tradeType: 'LONG',
    entryPrice: 141,
    exitPrice: 147,
    quantity: 100,
    pnl: 600,
    pnlPct: 4.26,
    outcome: 'WIN',
    entryTime: '09:45',
    exitTime: '11:45',
    entryIso: '2026-11-14T14:45:00Z',
    exitIso: '2026-11-15T16:45:00Z',
    setup: 'Momentum'
  }
];

const ACTIVE_SAMPLE: ActiveTrade[] = [
  {
    id: 'A-1',
    ticker: 'NVDA',
    tradeType: 'LONG',
    entryPrice: 145,
    currentPrice: 149,
    quantity: 100,
    stopLoss: 140,
    takeProfit1: 155,
    takeProfit2: 162,
    unrealizedPnl: 400,
    unrealizedPnlPct: 2.76,
    entryTime: '10:15',
    entryIso: '2026-11-15T15:15:00Z',
    setup: 'Trend',
    kellyFraction: 0.08
  },
  {
    id: 'A-2',
    ticker: 'AAPL',
    tradeType: 'SHORT',
    entryPrice: 230,
    currentPrice: 232,
    quantity: 50,
    stopLoss: 236,
    takeProfit1: 220,
    takeProfit2: 215,
    unrealizedPnl: -100,
    unrealizedPnlPct: -0.87,
    entryTime: '11:00',
    entryIso: '2026-11-16T16:00:00Z',
    setup: 'Fade',
    kellyFraction: 0.05
  }
];

describe('buildTradePerformanceBreakdown', () => {
  it('computes realized vs unrealized PnL, win/loss ratio, and daily trade frequency accurately', () => {
    const res = buildTradePerformanceBreakdown({
      closedTrades: CLOSED_SAMPLE,
      activeTrades: ACTIVE_SAMPLE
    });

    expect(res.grossWinsPnl).toBe(1600);
    expect(res.grossLossesPnl).toBe(-400);
    expect(res.realizedPnl).toBe(1200);
    expect(res.unrealizedPnl).toBe(300);
    expect(res.combinedNetPnl).toBe(1500);

    expect(res.winLoss.winCount).toBe(2);
    expect(res.winLoss.lossCount).toBe(1);
    expect(res.winLoss.openCount).toBe(2);
    expect(res.winLoss.winRatePct).toBeCloseTo(66.7, 1);
    expect(res.winLoss.winLossCountRatio).toBe(2);
    expect(res.winLoss.profitFactor).toBe(4);
    expect(res.winLoss.avgWin).toBe(800);
    expect(res.winLoss.avgLoss).toBe(400);
    expect(res.winLoss.payoffRatio).toBe(2);

    expect(res.granularity).toBe('daily');
    expect(res.peakBucketTrades).toBe(2); // 2026-11-12 has 2 closed, 2026-11-15 has 1 closed + 1 open
    const nov12 = res.frequencyBuckets.find((b) => b.dateKey === '2026-11-12');
    expect(nov12?.wins).toBe(1);
    expect(nov12?.losses).toBe(1);
    expect(nov12?.netPnl).toBe(600);

    const nov15 = res.frequencyBuckets.find((b) => b.dateKey === '2026-11-15');
    expect(nov15?.wins).toBe(1);
    expect(nov15?.openEntries).toBe(1);
    expect(nov15?.cumulativeRealizedPnl).toBe(1200);
  });

  it('scopes breakdown cleanly to a single ticker and handles weekly rollup for wide spans', () => {
    const scoped = buildTradePerformanceBreakdown({
      closedTrades: CLOSED_SAMPLE,
      activeTrades: ACTIVE_SAMPLE,
      scopeTicker: 'nvda'
    });

    expect(scoped.scopeTicker).toBe('NVDA');
    expect(scoped.realizedPnl).toBe(1600);
    expect(scoped.unrealizedPnl).toBe(400);
    expect(scoped.winLoss.lossCount).toBe(0);
    expect(scoped.winLoss.profitFactor).toBeNull();

    const longSpanTrades: ClosedTrade[] = [
      { ...CLOSED_SAMPLE[0], id: 'W1', exitIso: '2026-08-03T15:00:00Z', entryIso: '2026-08-01T15:00:00Z' },
      { ...CLOSED_SAMPLE[1], id: 'W2', exitIso: '2026-11-18T15:00:00Z', entryIso: '2026-11-16T15:00:00Z' }
    ];
    const weekly = buildTradePerformanceBreakdown({
      closedTrades: longSpanTrades,
      activeTrades: []
    });
    expect(weekly.granularity).toBe('weekly');
    expect(weekly.frequencyBuckets.length).toBeGreaterThan(10);
  });
});
