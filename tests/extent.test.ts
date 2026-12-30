import { describe, expect, it } from 'vitest';
import { maxOf, minOf } from '../src/lib/stats/extent';
import { paddedDomain } from '../src/lib/plots/kit';

/** #184: Math.min(...xs) / Math.max(...xs) overflow the stack on a long array. */
describe('minOf / maxOf', () => {
  it('give the same answer as the spread call on short lists', () => {
    const cases: number[][] = [[], [3], [2, -1, 5], [0, -0], [-0, 0], [1, NaN, 2], [Infinity, -Infinity], [7, 7, 7]];
    for (const xs of cases) {
      expect(Object.is(minOf(xs), Math.min(...xs)), `min of [${xs}]`).toBe(true);
      expect(Object.is(maxOf(xs), Math.max(...xs)), `max of [${xs}]`).toBe(true);
    }
  });

  it('take any iterable (a Map of counts, a typed array)', () => {
    expect(minOf(new Map([['a', 4], ['b', 2]]).values())).toBe(2);
    expect(maxOf(new Float32Array([1, 9, 3]))).toBe(9);
  });

  it('work on 500,000 values, where the spread call throws', () => {
    const xs = Array.from({ length: 500_000 }, (_, i) => ((i * 7919) % 500_000) - 250_000);
    expect(() => Math.max(...xs)).toThrow(RangeError);
    expect(minOf(xs)).toBe(-250_000);
    expect(maxOf(xs)).toBe(249_999);
  });

  it('let a chart axis cover 200,000 values', () => {
    const xs = Array.from({ length: 200_000 }, (_, i) => i / 1000);
    expect(paddedDomain(xs, 'linear')).toEqual([0, 199.999 + 199.999 * 0.05]);
  });
});
