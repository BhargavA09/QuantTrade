import { describe, expect, it } from 'vitest';
import { findNearestRelevantMatch, calculateSimilarity } from './intelligentSearch';

describe('intelligentSearch', () => {
  it('surfaces Boeing typo suggestions like boing as did-you-mean without auto-substituting', () => {
    const res = findNearestRelevantMatch('boing', 6);
    expect(res.resolvedTicker).toBe('');
    expect(res.nearestMatches.length).toBeGreaterThan(0);
    expect(res.nearestMatches.some((m) => m.item.ticker === 'BA')).toBe(true);
    for (const m of res.nearestMatches) {
      expect(m.similarityScore).toBeGreaterThanOrEqual(0);
      expect(m.similarityScore).toBeLessThanOrEqual(100);
    }
  });

  it('matches exact symbols at 100 similarity', () => {
    const res = findNearestRelevantMatch('NVDA', 5);
    expect(res.resolvedTicker).toBe('NVDA');
    expect(res.exactMatch?.ticker).toBe('NVDA');
    expect(calculateSimilarity('NVDA', 'NVDA')).toBe(100);
  });

  it('does not auto-substitute unknown ticker strings as a resolved match', () => {
    const res = findNearestRelevantMatch('XYZQ', 5);
    expect(res.resolvedTicker).toBe('');
    expect(res.exactMatch).toBeNull();
  });
});
