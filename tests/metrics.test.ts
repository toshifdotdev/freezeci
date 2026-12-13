import { expect, it } from 'vitest';
import { distribution } from '../scripts/metrics.ts';

it('retains negative deltas and uses nearest-rank p95 with explicit misses', () => {
  const values = Array.from({ length: 20 }, (_, i) => i - 10);
  expect(distribution(values, 8, true)).toEqual({
    n: 20,
    median: -0.5,
    p95: 8,
    worst: 9,
    misses: 2,
  });
  expect(distribution([300000], 300000)).toEqual({
    n: 1,
    median: 300000,
    p95: 300000,
    worst: 300000,
    misses: 0,
  });
  expect(distribution([], 0)).toBeNull();
  expect(() => distribution([NaN], 0)).toThrow();
});
