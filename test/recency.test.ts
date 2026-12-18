import { describe, it, expect } from 'vitest';
import { recencyFactor, recencyWeight, rankWithRecency, DEFAULT_RECENCY_WEIGHT } from '../src/recency.js';

const NOW = new Date('2026-12-18T00:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

/** One RRF list: an old hit at rank 1 and a new hit at rank 1 + gap. */
function firstAfterRecency(oldAge: number, newAge: number, gap: number, weight: number): 'old' | 'new' {
  const ranked = rankWithRecency(
    [
      { row: 'old', score: 1 / (60 + 1), timestamp: daysAgo(oldAge) },
      { row: 'new', score: 1 / (60 + 1 + gap), timestamp: daysAgo(newAge) },
    ],
    NOW,
    weight,
  );
  return ranked[0] as 'old' | 'new';
}

describe('recency rank gap', () => {
  it('a week-old hit overtakes a year-old hit at most two ranks above it', () => {
    for (const gap of [1, 2]) expect(firstAfterRecency(365, 7, gap, DEFAULT_RECENCY_WEIGHT)).toBe('new');
    for (const gap of [3, 4, 5]) expect(firstAfterRecency(365, 7, gap, DEFAULT_RECENCY_WEIGHT)).toBe('old');
  });

  it('a 30-day-old hit one rank up stays first', () => {
    expect(firstAfterRecency(30, 7, 1, DEFAULT_RECENCY_WEIGHT)).toBe('old');
  });

  it('weight 0 keeps plain RRF order', () => {
    for (const gap of [1, 2, 3]) expect(firstAfterRecency(365, 7, gap, 0)).toBe('old');
  });

  it('the factor is 1 for a fresh hit and never below 1 - weight', () => {
    expect(recencyFactor(0, 0.05)).toBe(1);
    expect(recencyFactor(-3, 0.05)).toBe(1);
    expect(recencyFactor(100_000, 0.05)).toBeGreaterThanOrEqual(0.95);
  });
});

describe('recency weight env', () => {
  it('defaults to 0.05 when unset, non-numeric or out of range', () => {
    expect(DEFAULT_RECENCY_WEIGHT).toBe(0.05);
    for (const value of [undefined, 'abc', '-1', '0.9', '']) {
      expect(recencyWeight({ EPISODIC_MEMORY_RECENCY_WEIGHT: value })).toBe(0.05);
    }
  });

  it('accepts 0 and values up to 0.5', () => {
    expect(recencyWeight({ EPISODIC_MEMORY_RECENCY_WEIGHT: '0' })).toBe(0);
    expect(recencyWeight({ EPISODIC_MEMORY_RECENCY_WEIGHT: '0.5' })).toBe(0.5);
  });
});
