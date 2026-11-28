import { describe, it, expect } from 'vitest';
import { buildTradeTimelineData, HistoricalPriceBar } from './tradeTimelineMapper';
import { ActiveTrade, ClosedTrade } from '../services/QuantTraderBrain';

const SAMPLE_BARS: HistoricalPriceBar[] = [
  { date: '2026-11-10', open: 128, high: 132, low: 127, close: 130, volume: 100000 },
  { date: '2026-11-11', open: 130, high: 135, low: 129, close: 133.5, volume: 110000 },
  { date: '2026-11-12', open: 133, high: 137, low: 132, close: 136, volume: 120000 },
  { date: '2026-11-13', open: 136, high: 140, low: 135, close: 138.8, volume: 130000 },
  { date: '2026-11-14', open: 138, high: 142, low: 137, close: 141, volume: 125000 }
];

describe('buildTradeTimelineData', () => {
  it('plots closed winning and losing trades at exact ISO dates and price levels', () => {
    const closed: ClosedTrade[] = [
      {
        id: 'CL-01',
        ticker: 'NVDA',
        tradeType: 'LONG',
        entryPrice: 133.5,
        exitPrice: 138.8,
        quantity: 100,
        pnl: 530,
        pnlPct: 3.97,
        outcome: 'WIN',
        entryTime: '09:35',
        exitTime: '15:40',
        entryIso: '2026-11-11T14:35:00Z',
        exitIso: '2026-11-13T20:40:00Z',
        setup: 'FVG Retest'
      },
      {
        id: 'CL-02',
        ticker: 'TSLA',
        tradeType: 'LONG',
        entryPrice: 230,
        exitPrice: 225,
        quantity: 50,
        pnl: -250,
        pnlPct: -2.17,
        outcome: 'LOSS',
        entryTime: '10:00',
        exitTime: '11:00',
        entryIso: '2026-11-12T15:00:00Z',
        exitIso: '2026-11-13T16:00:00Z',
        setup: 'Breakout'
      }
    ];

    const res = buildTradeTimelineData({
      ticker: 'NVDA',
      bars: SAMPLE_BARS,
      closedTrades: closed,
      activeTrades: []
    });

    expect(res.points).toHaveLength(5);
    expect(res.spans).toHaveLength(1);
    expect(res.spans[0].entryDate).toBe('2026-11-11');
    expect(res.spans[0].exitDate).toBe('2026-11-13');

    const entryPoint = res.points.find((p) => p.date === '2026-11-11');
    const exitPoint = res.points.find((p) => p.date === '2026-11-13');
    expect(entryPoint?.longEntryPrice).toBe(133.5);
    expect(exitPoint?.winExitPrice).toBe(138.8);
    expect(entryPoint?.executions).toHaveLength(1);
    expect(exitPoint?.executions).toHaveLength(1);
  });

  it('aligns legacy trades without ISO timestamps and expands Y-domain so markers never clip', () => {
    const legacyTrade: ClosedTrade = {
      id: 'LEG-01',
      ticker: 'NVDA',
      tradeType: 'SHORT',
      entryPrice: 155,
      exitPrice: 118,
      quantity: 50,
      pnl: 1850,
      pnlPct: 23.87,
      outcome: 'WIN',
      entryTime: '10:15',
      exitTime: '14:45',
      setup: 'Mean Reversion'
    };

    const active: ActiveTrade = {
      id: 'ACT-01',
      ticker: 'NVDA',
      tradeType: 'LONG',
      entryPrice: 136,
      currentPrice: 141,
      quantity: 100,
      stopLoss: 132,
      takeProfit1: 148,
      takeProfit2: 155,
      unrealizedPnl: 500,
      unrealizedPnlPct: 3.68,
      entryTime: '09:45',
      entryIso: '2026-11-12T14:45:00Z',
      setup: 'Breakout'
    } as ActiveTrade;

    const res = buildTradeTimelineData({
      ticker: 'NVDA',
      bars: SAMPLE_BARS,
      closedTrades: [legacyTrade],
      activeTrades: [active]
    });

    expect(res.spans).toHaveLength(2);
    expect(res.yDomain[0]).toBeLessThan(118);
    expect(res.yDomain[1]).toBeGreaterThan(155);
    const activePoint = res.points.find((p) => p.date === '2026-11-12');
    expect(activePoint?.activeEntryPrice).toBe(136);
  });
});
