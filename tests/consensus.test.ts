import { describe, expect, it } from 'vitest';
import { stapleV1 } from './fixtures/staple-v1';
import { buildConsensus, type ConsensusInput } from '../src/lib/consensus/fusion';
import { consensusRecord, maskSha256, shortFingerprint, verifyConsensus } from '../src/lib/consensus/record';

/** Deterministic PRNG (mulberry32), so the synthetic readers are the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const m = (...v: number[]) => new Uint8Array(v);

describe('voting rules', () => {
  // Three readers, six voxels.
  const readers: ConsensusInput[] = [
    { reader: 'A', mask: m(1, 1, 1, 0, 2, 2) },
    { reader: 'B', mask: m(1, 1, 0, 0, 2, 1) },
    { reader: 'C', mask: m(1, 0, 0, 3, 1, 0) },
  ];

  it('majority keeps what more than half the readers gave', () => {
    expect([...buildConsensus(readers, 'majority').mask]).toEqual([1, 1, 0, 0, 2, 0]);
  });

  it('intersection keeps what every reader gave', () => {
    expect([...buildConsensus(readers, 'intersection').mask]).toEqual([1, 0, 0, 0, 0, 0]);
  });

  it('union keeps anything marked, with the most common label (ties to the lower value)', () => {
    expect([...buildConsensus(readers, 'union').mask]).toEqual([1, 1, 1, 3, 2, 1]);
  });

  it('names labels the rule dropped and how many readers drew them', () => {
    const r = buildConsensus(readers, 'intersection');
    expect(r.labels).toEqual([1, 2, 3]);
    expect(r.dropped).toEqual([
      { label: 2, readersWhoDrew: 2 },
      { label: 3, readersWhoDrew: 1 },
    ]);
  });

  it('can be limited to some labels', () => {
    expect([...buildConsensus(readers, 'union', { labels: [2] }).mask]).toEqual([0, 0, 0, 0, 2, 2]);
  });

  it('refuses one reader or masks on different grids', () => {
    expect(() => buildConsensus([readers[0]!], 'majority')).toThrow(/two readers/);
    expect(() => buildConsensus([readers[0]!, { reader: 'X', mask: m(1) }], 'majority')).toThrow(/same grid/);
  });
});

describe('STAPLE', () => {
  /**
   * Synthetic case with a known truth: 40 000 voxels, 20% of them
   * foreground. Each reader marks a true voxel with probability equal to its
   * sensitivity and a background voxel with probability 1 − specificity,
   * independently. STAPLE never sees the truth.
   */
  const N = 40_000;
  const design = [
    { reader: 'R1', sensitivity: 0.95, specificity: 0.99 },
    { reader: 'R2', sensitivity: 0.9, specificity: 0.995 },
    { reader: 'R3', sensitivity: 0.85, specificity: 0.98 },
    { reader: 'R4', sensitivity: 0.8, specificity: 0.999 },
    { reader: 'R5', sensitivity: 0.7, specificity: 0.97 },
  ];
  const rand = rng(20040701);
  const truth = new Uint8Array(N);
  for (let i = 0; i < N; i++) truth[i] = rand() < 0.2 ? 1 : 0;
  const inputs: ConsensusInput[] = design.map((d) => {
    const mask = new Uint8Array(N);
    for (let i = 0; i < N; i++) mask[i] = (truth[i] ? rand() < d.sensitivity : rand() < 1 - d.specificity) ? 1 : 0;
    return { reader: d.reader, mask };
  });
  /** Each reader's actual sensitivity and specificity against the truth. */
  const empirical = inputs.map((r) => {
    let tp = 0;
    let fn = 0;
    let tn = 0;
    let fp = 0;
    for (let i = 0; i < N; i++) {
      if (truth[i] && r.mask[i]) tp++;
      else if (truth[i]) fn++;
      else if (r.mask[i]) fp++;
      else tn++;
    }
    return { sensitivity: tp / (tp + fn), specificity: tn / (tn + fp) };
  });

  const result = buildConsensus(inputs, 'staple');

  it('recovers each reader’s sensitivity and specificity', () => {
    const est = result.staple![0]!;
    expect(est.label).toBe(1);
    expect(est.converged).toBe(true);
    est.readers.forEach((r, j) => {
      expect(r.reader).toBe(design[j]!.reader);
      // Within 0.003 of what the reader actually did (the estimates come out
      // within 0.001 on this case), and close to the design.
      expect(Math.abs(r.sensitivity - empirical[j]!.sensitivity)).toBeLessThan(0.003);
      expect(Math.abs(r.specificity - empirical[j]!.specificity)).toBeLessThan(0.003);
      expect(Math.abs(r.sensitivity - design[j]!.sensitivity)).toBeLessThan(0.015);
      expect(Math.abs(r.specificity - design[j]!.specificity)).toBeLessThan(0.01);
    });
    // The ranking of the readers comes out right.
    const bySens = [...est.readers].sort((a, b) => b.sensitivity - a.sensitivity).map((r) => r.reader);
    expect(bySens).toEqual(['R1', 'R2', 'R3', 'R4', 'R5']);
  });

  it('estimates a truth closer to the real one than majority vote', () => {
    const agree = (mask: Uint8Array) => mask.reduce((s, v, i) => s + (v === truth[i] ? 1 : 0), 0) / N;
    const staple = agree(result.mask);
    expect(staple).toBeGreaterThan(0.99);
    expect(staple).toBeGreaterThanOrEqual(agree(buildConsensus(inputs, 'majority').mask));
    expect(result.probability).toBeUndefined();
    const w = buildConsensus(inputs, 'staple', { keepProbability: true }).probability!.get(1)!;
    expect(Math.min(...w)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...w)).toBeLessThanOrEqual(1);
  });

  it('agrees with majority vote when readers are equally good and agree', () => {
    const same = [m(0, 1, 1, 0), m(0, 1, 1, 0), m(0, 1, 0, 0)].map((mask, i) => ({ reader: `R${i}`, mask }));
    expect([...buildConsensus(same, 'staple').mask]).toEqual([...buildConsensus(same, 'majority').mask]);
  });

  it('runs each label against the rest', () => {
    const two = [m(1, 1, 2, 2, 0), m(1, 1, 2, 0, 0), m(1, 0, 2, 2, 0)].map((mask, i) => ({ reader: `R${i}`, mask }));
    const r = buildConsensus(two, 'staple');
    expect(r.staple!.map((s) => s.label)).toEqual([1, 2]);
    expect([...r.mask]).toEqual([1, 1, 2, 2, 0]);
  });
});

describe('consensus fingerprint', () => {
  const grid = { dims: [3, 1, 1] as const, spacing: [1, 1, 1] as const };
  const a = { reader: 'A', mask: m(1, 1, 0) };
  const b = { reader: 'B', mask: m(1, 0, 0) };
  const c = { reader: 'C', mask: m(1, 1, 1) };

  it('is the same for the same inputs and method in any order, and differs otherwise', async () => {
    const r1 = await consensusRecord([a, b, c], buildConsensus([a, b, c], 'majority'), grid, { builtAt: 't1' });
    const r2 = await consensusRecord([c, a, b], buildConsensus([c, a, b], 'majority'), grid, { builtAt: 't2' });
    expect(r1.fingerprint).toBe(r2.fingerprint);
    expect(r1.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(shortFingerprint(r1.fingerprint)).toHaveLength(12);
    expect(r1.outputSha256).toBe(await maskSha256(m(1, 1, 0)));
    expect(r1.readers).toEqual([
      { reader: 'A', sha256: await maskSha256(a.mask) },
      { reader: 'B', sha256: await maskSha256(b.mask) },
      { reader: 'C', sha256: await maskSha256(c.mask) },
    ]);
    const union = await consensusRecord([a, b, c], buildConsensus([a, b, c], 'union'), grid);
    expect(union.fingerprint).not.toBe(r1.fingerprint);
    const staple = await consensusRecord([a, b, c], buildConsensus([a, b, c], 'staple'), grid);
    const staple2 = await consensusRecord([a, b, c], buildConsensus([a, b, c], 'staple', { staple: { threshold: 0.7 } }), grid, {
      staple: { threshold: 0.7 },
    });
    expect(staple.params).toEqual({ initial: 0.99, tolerance: 1e-7, maxIterations: 500, threshold: 0.5 });
    expect(staple2.fingerprint).not.toBe(staple.fingerprint);
    const otherGrid = await consensusRecord([a, b, c], buildConsensus([a, b, c], 'majority'), { dims: [3, 1, 1], spacing: [1, 1, 2] });
    expect(otherGrid.fingerprint).not.toBe(r1.fingerprint);
  });

  it('says which readers changed since the build', async () => {
    const rec = await consensusRecord([a, b, c], buildConsensus([a, b, c], 'majority'), grid);
    expect(await verifyConsensus(rec, [c, b, a])).toEqual({ ok: true, changed: [], missing: [], added: [] });
    const edited = { reader: 'B', mask: m(1, 1, 0) };
    expect(await verifyConsensus(rec, [a, edited, c])).toEqual({ ok: false, changed: ['B'], missing: [], added: [] });
    expect(await verifyConsensus(rec, [a, b, { reader: 'D', mask: c.mask }])).toEqual({ ok: false, changed: [], missing: ['C'], added: ['D'] });
  });
});

describe('STAPLE memory-lean version', () => {
  // Seeded multi-label volume: three labels, four readers who sometimes swap labels.
  function lcg(seed: number) {
    let x = seed >>> 0;
    return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  }
  const rand = lcg(52);
  const n = 6000;
  const truth = Uint8Array.from({ length: n }, () => {
    const u = rand();
    return u < 0.6 ? 0 : u < 0.75 ? 1 : u < 0.9 ? 2 : 3;
  });
  const readers = [0.05, 0.1, 0.15, 0.3].map((err, j) => ({
    reader: `R${j + 1}`,
    mask: Uint8Array.from(truth, (t) => (rand() < err ? Math.floor(rand() * 4) : t)),
  }));

  it('gives the same mask, estimates and probabilities as the first version', () => {
    for (const threshold of [0.5, 0.3, 0.9]) {
      const now = buildConsensus(readers, 'staple', { staple: { threshold }, keepProbability: true });
      const v1 = stapleV1(readers, [1, 2, 3], { threshold });
      expect(now.labels).toEqual([1, 2, 3]);
      expect(now.mask).toEqual(Uint8Array.from(v1.mask));
      expect(now.staple).toEqual(v1.staple);
      for (const l of [1, 2, 3]) expect(now.probability!.get(l)).toEqual(v1.probability.get(l));
      // Without the probabilities, the same mask.
      expect(buildConsensus(readers, 'staple', { staple: { threshold } }).mask).toEqual(now.mask);
    }
  });

  it('matches the first version when voxels no reader drew can win (threshold 0)', () => {
    const now = buildConsensus(readers, 'staple', { staple: { threshold: 0 } });
    expect(now.mask).toEqual(Uint8Array.from(stapleV1(readers, [1, 2, 3], { threshold: 0 }).mask));
  });

  it('refuses label values outside 1 to 255 instead of clamping them', () => {
    const big = [{ reader: 'A', mask: [0, 300, 1] }, { reader: 'B', mask: [0, 1, 1] }];
    expect(() => buildConsensus(big, 'majority')).toThrow(/"A" has label value 300\. Labels must be whole numbers from 1 to 255/);
    expect(() => buildConsensus([{ reader: 'A', mask: [0, 1.5] }, { reader: 'B', mask: [0, 1] }], 'staple')).toThrow(/label value 1\.5/);
    expect(() => buildConsensus(readers, 'union', { labels: [1, 256] })).toThrow(/label list has label value 256/);
  });
});
