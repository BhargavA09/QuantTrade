import { describe, it, expect, beforeEach } from 'vitest';
import { generateFallbackOptions } from '../api/analysisService';
import { quantTraderBrain } from '../QuantTraderBrain';

describe('Data Authenticity & Quantitative Integrity', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  it('marks fallback Black-Scholes options explicitly as theoretical estimates with zero fake OI/volume', () => {
    const chain = generateFallbackOptions('NVDA', '2026-12-18', 140);
    expect(chain.isModelEstimate).toBe(true);
    expect(chain.isAuthenticData).toBe(false);
    expect(chain.options.length).toBeGreaterThan(0);

    const { calls, puts } = chain.options[0];
    expect(calls.length).toBeGreaterThan(0);
    expect(puts.length).toBeGreaterThan(0);

    for (const c of calls) {
      expect(c.isModelEstimate).toBe(true);
      expect(c.openInterest).toBe(0);
      expect(c.volume).toBe(0);
      expect(c.bid).toBe(0);
      expect(c.ask).toBe(0);
      expect(c.lastPrice).toBeGreaterThanOrEqual(0);
    }

    for (const p of puts) {
      expect(p.isModelEstimate).toBe(true);
      expect(p.openInterest).toBe(0);
      expect(p.volume).toBe(0);
      expect(p.bid).toBe(0);
      expect(p.ask).toBe(0);
    }
  });

  it('updates active trade unrealized PnL deterministically via syncLivePriceTick', () => {
    const opened = quantTraderBrain.executeOrder('NVDA', 'LONG', 100, 'Momentum Verification');
    expect(opened.ticker).toBe('NVDA');
    expect(opened.quantity).toBeGreaterThan(0);

    quantTraderBrain.syncLivePriceTick({ ticker: 'NVDA', price: 112 });
    const state = quantTraderBrain.getState();
    const match = state.activeTrades.find((t) => t.id === opened.id);
    expect(match).toBeDefined();
    expect(match?.currentPrice).toBe(112);
    expect(match?.unrealizedPnl).toBe(Number((12 * opened.quantity).toFixed(2)));
    expect(match?.unrealizedPnlPct).toBe(12);

    // Calling again with identical price is idempotent and deterministic
    quantTraderBrain.syncLivePriceTick({ ticker: 'NVDA', price: 112 });
    const stateAfter = quantTraderBrain.getState();
    const matchAfter = stateAfter.activeTrades.find((t) => t.id === opened.id);
    expect(matchAfter?.unrealizedPnl).toBe(Number((12 * opened.quantity).toFixed(2)));
  });
});
