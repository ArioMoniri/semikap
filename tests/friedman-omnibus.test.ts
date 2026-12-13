import { describe, expect, it } from 'vitest';
import { friedmanExactP, friedmanOmnibus, friedmanTest, imanDavenport } from '../src/lib/stats/multi-model';

// The omnibus gate of Evaluate › Many models: exact permutation p while (k!)^N is small, the
// Iman-Davenport F otherwise, and a rejection only below 0.05. Small made-up matrices whose
// ranks can be checked by hand.

/** A deterministic matrix of N cases × k models: model j scores `shift·j` plus a case-varying wobble. */
function matrix(n: number, k: number, shift: number, seed = 1): number[][] {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: n }, () => Array.from({ length: k }, (_, j) => shift * j + rnd()));
}

describe('friedmanOmnibus', () => {
  it('uses the exact permutation p for a small study', () => {
    const m = [
      [0.9, 0.8, 0.7],
      [0.8, 0.9, 0.7],
      [0.9, 0.7, 0.8],
      [0.7, 0.9, 0.8],
    ];
    const om = friedmanOmnibus(m, true);
    expect(om.method).toBe('exact');
    expect(om.exactP).not.toBeNull();
    expect(om.p).toBe(friedmanExactP(m));
    expect(om.p).toBeGreaterThan(0.05);
    expect(om.rejects).toBe(false);
  });

  it('uses the Iman-Davenport F, not the χ² approximation, once enumeration is too large', () => {
    const m = matrix(12, 4, 0.12);
    const om = friedmanOmnibus(m, true);
    expect(om.method).toBe('iman-davenport');
    expect(om.exactP).toBeNull();
    const fr = friedmanTest(m, true);
    expect(om.p).toBe(imanDavenport(fr).pValue);
    expect(om.p).not.toBeCloseTo(fr.pValue, 6);
  });

  it('rejects below 0.05 only', () => {
    const seen = { below: 0, between: 0 };
    for (let seed = 1; seed <= 60; seed++)
      for (const shift of [0, 0.05, 0.1, 0.2, 0.4]) {
        const om = friedmanOmnibus(matrix(10, 4, shift, seed), true);
        expect(om.rejects, `seed ${seed} shift ${shift} p ${om.p}`).toBe(om.p < 0.05);
        if (om.p < 0.05) seen.below++;
        else if (om.p < 0.5) seen.between++;
      }
    // Both sides of the boundary, and p-values well under 0.5 that must not reject.
    expect(seen.below).toBeGreaterThan(0);
    expect(seen.between).toBeGreaterThan(0);
  });

  it('every case ranking the models the same way: exact p = (k!)^(1−N) at any N', () => {
    const m = Array.from({ length: 20 }, (_, i) => [0.9 + i * 0.001, 0.8, 0.7, 0.6]);
    const om = friedmanOmnibus(m, true);
    expect(om.method).toBe('exact');
    expect(om.p).toBeCloseTo(24 ** -19, 30);
    expect(om.rejects).toBe(true);
    expect(om.friedman.meanRanks).toEqual([1, 2, 3, 4]);
  });

  it('all models tied on every case: no difference', () => {
    const om = friedmanOmnibus(Array.from({ length: 6 }, () => [0.5, 0.5, 0.5]), true);
    expect(om.rejects).toBe(false);
  });
});
