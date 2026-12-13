/**
 * Issue #161: pushTo replaces `m.set(k, [...(m.get(k) ?? []), v])` in 13
 * places. Same groups in the same order, at a cost linear in the values.
 */
import { describe, expect, it } from 'vitest';
import { pushTo } from '../src/lib/collections/group';
import { canon } from './perf/golden';
import { growth } from './perf/ratio';

const spread = <K, V>(xs: ReadonlyArray<[K, V]>) => {
  const m = new Map<K, V[]>();
  for (const [k, v] of xs) m.set(k, [...(m.get(k) ?? []), v]);
  return m;
};
const pushed = <K, V>(xs: ReadonlyArray<[K, V]>) => {
  const m = new Map<K, V[]>();
  for (const [k, v] of xs) pushTo(m, k, v);
  return m;
};

describe('pushTo', () => {
  it('gives the groups the spread pattern gave: keys in first-seen order, values in order', () => {
    const xs: Array<[string, number]> = Array.from({ length: 3000 }, (_, i) => [`k${(i * 7919) % 13}`, i * 0.1]);
    expect(canon(pushed(xs))).toBe(canon(spread(xs)));
    expect(canon(pushed([]))).toBe(canon(spread([])));
  });

  it('keeps the same value objects (no copies)', () => {
    const o = { a: 1 };
    expect(pushed([['x', o]]).get('x')![0]).toBe(o);
  });

  it('grows linearly: 32,000 values under one key take less than 96 times 2,000 (6 times linear)', () => {
    const run = (n: number) => () => {
      const m = new Map<string, number[]>();
      for (let i = 0; i < n; i++) pushTo(m, 'one', i);
      return m;
    };
    // The old pattern measured about 560 times here.
    expect(growth(run(2_000), run(32_000))).toBeLessThan(96);
  });
});
