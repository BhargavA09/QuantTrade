import { describe, expect, it } from 'vitest';
import { findNearestRelevantMatch, calculateSimilarity } from './intelligentSearch';

describe('intelligentSearch', () => {
  it('resolves Boeing typos like boing to BA with bounded 0-100 score', () => {
    const res = findNearestRelevantMatch('boing', 6);
    expect(res.resolvedTicker).toBe('BA');
    expect(res.nearestMatches.length).toBeGreaterThan(0);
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

  it('passes through unknown ticker strings cleanly', () => {
    const res = findNearestRelevantMatch('XYZQ', 5);
    expect(res.resolvedTicker).toBe('XYZQ');
  });
});
