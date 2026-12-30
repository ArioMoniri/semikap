/**
 * Generic patient-cluster bootstrap for ratio estimators (#258 slice S1).
 *
 * There are no textbook values for a seeded bootstrap, so this pins properties
 * (row-order independence, reduction to the ordinary bootstrap, cluster scaling,
 * strata kept fixed) and two fixtures against an independent Python port of the
 * same scheme (mulberry32, patients in sorted order, nearest-rank percentile):
 * scripts/stats_refs_s1.py.
 */

import { describe, expect, it } from 'vitest';
import {
  clusterBootstrap,
  clusterRatioBootstrap,
  clusterRowsBootstrap,
  MAX_DEGENERATE_FRACTION,
} from '../src/lib/stats/cluster-bootstrap';
import {
  bootstrapDiffCI,
  mcNemarMidP,
  MIN_RELIABLE_CLUSTERS,
  mulberry32,
} from '../src/lib/stats/paired-tests';

interface Row {
  pid: string;
  tp: number;
  pos: number;
}

// Exams with (true positive, reference positive), several per patient. Same table as the Python port.
const ROWS: Row[] = (
  [
    ['p01', 1, 1],
    ['p01', 0, 1],
    ['p02', 1, 1],
    ['p03', 0, 0],
    ['p03', 1, 1],
    ['p04', 1, 1],
    ['p04', 1, 1],
    ['p04', 0, 1],
    ['p05', 0, 0],
    ['p06', 1, 1],
    ['p07', 0, 1],
    ['p08', 1, 1],
    ['p08', 1, 1],
    ['p09', 0, 0],
    ['p10', 1, 1],
    ['p11', 0, 1],
    ['p11', 0, 1],
    ['p12', 1, 1],
  ] as const
).map(([pid, tp, pos]) => ({ pid, tp, pos }));

const sens = (
  rows: readonly Row[],
  extra: Partial<Parameters<typeof clusterRatioBootstrap<Row>>[3]> = {}
) =>
  clusterRatioBootstrap(
    rows,
    (r) => r.tp,
    (r) => r.pos,
    { clusterOf: (r) => r.pid, seed: 20240501, B: 2000, ...extra }
  );

function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe('clusterRatioBootstrap: pinned fixtures (independent Python port)', () => {
  it('sensitivity ΣTP/ΣP, seed 20240501, B = 2000', () => {
    const r = sens(ROWS);
    expect(r.estimate).toBe(10 / 15);
    expect(r.low).toBe(0.4166666666666667);
    expect(r.high).toBe(0.9166666666666666);
    expect(r).toMatchObject({
      validDraws: 2000,
      degenerateDraws: 0,
      clusters: 12,
      units: 18,
      prng: 'mulberry32',
      seed: 20240501,
      B: 2000,
    });
    expect(r.estimable).toBe(true);
  });
  it('stratified by site (p01–p06 site A, p07–p12 site B)', () => {
    const r = sens(ROWS, { stratumOf: (x) => (Number(x.pid.slice(1)) <= 6 ? 'A' : 'B') });
    expect(r.low).toBe(0.4444444444444444);
    expect(r.high).toBe(0.9090909090909091);
    expect(r.strata).toBe(2);
  });
});

describe('clusterRatioBootstrap: properties', () => {
  it('shuffled rows give the identical result', () => {
    const a = sens(ROWS);
    for (const seed of [1, 2, 3]) expect(sens(shuffled(ROWS, seed))).toEqual(a);
    const strat = { stratumOf: (x: Row) => (Number(x.pid.slice(1)) % 2 ? 'odd' : 'even') };
    expect(sens(shuffled(ROWS, 9), strat)).toEqual(sens(ROWS, strat));
  });
  it('the same patient id in another Unicode form is the same patient', () => {
    const nfd = ROWS.map((r) => (r.pid === 'p01' ? { ...r, pid: 'pé1'.normalize('NFD') } : r));
    const nfc = ROWS.map((r) => (r.pid === 'p01' ? { ...r, pid: 'pé1'.normalize('NFC') } : r));
    expect(sens(nfd)).toEqual(sens(nfc));
    expect(sens(nfd).clusters).toBe(12);
  });
  it('one unit per patient equals the ordinary bootstrap draw for draw', () => {
    const d = [0.2, -0.1, 0.05, 0.3, 0, -0.2, 0.15, 0.1, 0.05, -0.05, 0.25, 0.1];
    // Zero-padded ids, so the sorted patient order is the row order the ordinary bootstrap uses.
    const rows = d.map((v, i) => ({ id: `c${String(i).padStart(2, '0')}`, v }));
    const a = clusterBootstrap(
      rows,
      (r) => [r.v, 1],
      (s) => s[0]! / s[1]!,
      { clusterOf: (r) => r.id, seed: 3, B: 800, nullValue: 0 }
    );
    const b = bootstrapDiffCI(d, 0.05, { samples: 800, seed: 3 });
    expect(a.low).toBe(b.ciLow);
    expect(a.high).toBe(b.ciHigh);
    expect(a.pValue).toBe(b.pValue);
  });
  it('one unit per patient matches the ordinary bootstrap in distribution whatever the ids', () => {
    // 40 exams, 28 hits. Ids in an order unrelated to the rows.
    const hits = Array.from({ length: 40 }, (_, i) => (i % 10 < 7 ? 1 : 0));
    const rows = hits.map((h, i) => ({ id: `z${(i * 17) % 41}-${i}`, h }));
    const a = clusterRatioBootstrap(
      rows,
      (r) => r.h,
      () => 1,
      { clusterOf: (r) => r.id, seed: 11, B: 20000 }
    );
    const b = bootstrapDiffCI(hits, 0.05, { samples: 20000, seed: 99 });
    expect(a.estimate).toBe(0.7);
    expect(Math.abs(a.low - b.ciLow)).toBeLessThanOrEqual(0.025 + 1e-12);
    expect(Math.abs(a.high - b.ciHigh)).toBeLessThanOrEqual(0.025 + 1e-12);
  });
  it('repeating every patient’s exams k times leaves the estimate and the interval unchanged', () => {
    const tripled = ROWS.flatMap((r) => [r, r, r]);
    const a = sens(ROWS);
    const b = sens(tripled);
    expect(b.estimate).toBe(a.estimate);
    expect(b.low).toBe(a.low);
    expect(b.high).toBe(a.high);
  });
  it('is wider than the exam-level bootstrap when a patient’s exams agree', () => {
    const rows: Row[] = [];
    for (let p = 0; p < 12; p++)
      for (let e = 0; e < 4; e++) rows.push({ pid: `p${p}`, tp: p < 8 ? 1 : 0, pos: 1 });
    const patient = sens(rows);
    const exam = clusterRatioBootstrap(
      rows.map((r, i) => ({ ...r, pid: `e${i}` })),
      (r) => r.tp,
      (r) => r.pos,
      {
        clusterOf: (r) => r.pid,
        seed: 20240501,
      }
    );
    expect(patient.high - patient.low).toBeGreaterThan(exam.high - exam.low);
  });
  it('strata keep their patient counts in every draw', () => {
    // One exam per patient; the statistic is the number of site-A exams drawn. Fixed by stratification.
    const rows = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, site: i < 7 ? 'A' : 'B' }));
    const r = clusterBootstrap(
      rows,
      (x) => [x.site === 'A' ? 1 : 0],
      (s) => s[0]!,
      {
        clusterOf: (x) => x.id,
        stratumOf: (x) => x.site,
        seed: 5,
        B: 500,
      }
    );
    expect(r.low).toBe(7);
    expect(r.high).toBe(7);
  });
  it('the same seed gives the same result, another seed a different one', () => {
    expect(sens(ROWS)).toEqual(sens(ROWS));
    expect(
      sens(ROWS, { seed: 1 }).low === sens(ROWS).low &&
        sens(ROWS, { seed: 1 }).high === sens(ROWS).high
    ).toBe(false);
  });
});

describe('clusterRatioBootstrap: edge cases', () => {
  it('0/0 in the data is not estimable', () => {
    const r = sens(ROWS.map((x) => ({ ...x, tp: 0, pos: 0 })));
    expect(r.estimable).toBe(false);
    expect(Number.isNaN(r.estimate) && Number.isNaN(r.low) && Number.isNaN(r.high)).toBe(true);
    expect(r.reason).toMatch(/denominator is 0/);
  });
  it('all positive gives [1, 1] and says the interval has no width', () => {
    const r = sens(ROWS.map((x) => ({ ...x, tp: 1, pos: 1 })));
    expect([r.estimate, r.low, r.high]).toEqual([1, 1, 1]);
    expect(r.warnings.join(' ')).toMatch(/no width/);
  });
  it('a single patient is refused as not estimable', () => {
    const r = sens(ROWS.filter((x) => x.pid === 'p04'));
    expect(r.estimable).toBe(false);
    expect(r.reason).toMatch(/one patient/);
    expect(sens([]).reason).toMatch(/no patients/);
  });
  it(`fewer than ${MIN_RELIABLE_CLUSTERS} patients gives the few-patients warning`, () => {
    const r = sens(ROWS.filter((x) => ['p01', 'p02', 'p04'].includes(x.pid)));
    expect(r.estimable).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/Only 3 patients/);
    expect(sens(ROWS).warnings).toEqual([]);
  });
  it('degenerate draws (no positives drawn) are dropped, counted and flagged (Python port: 384 of 1000)', () => {
    const rows: Row[] = [
      { pid: 'q1', tp: 1, pos: 1 },
      ...Array.from({ length: 5 }, (_, i) => ({ pid: `n${i}`, tp: 0, pos: 0 })),
    ];
    const r = sens(rows, { seed: 7, B: 1000 });
    expect(r.degenerateDraws).toBe(384);
    expect(r.validDraws).toBe(616);
    expect(r.degenerateFraction).toBeGreaterThan(MAX_DEGENERATE_FRACTION);
    expect(r.warnings.join(' ')).toMatch(/384 of 1000 bootstrap draws had a zero denominator/);
  });
  it('every draw degenerate is not estimable', () => {
    const r = clusterBootstrap(
      ROWS,
      () => [1],
      () => NaN,
      { clusterOf: (x) => x.pid, seed: 1, B: 50 }
    );
    expect(r.estimable).toBe(false);
  });
  it('a p-value of 0 is reported as below 1/B', () => {
    const r = clusterRatioBootstrap(
      ROWS,
      (x) => x.tp,
      (x) => x.pos,
      { clusterOf: (x) => x.pid, seed: 1, B: 1000, nullValue: 0 }
    );
    expect(r.pBelow).toBe(true);
    expect(r.pValue).toBe(1 / 1000);
    const s = sens(ROWS, { nullValue: 0.6 });
    expect(s.pBelow).toBe(false);
    expect(s.pValue).toBeGreaterThan(0.001);
  });
  it('refuses a patient in two strata, a missing patient id and bad options', () => {
    expect(() => sens(ROWS, { stratumOf: (x) => (x.tp ? 'A' : 'B') })).toThrow(/two strata/);
    expect(() => sens([...ROWS, { pid: '', tp: 1, pos: 1 }])).toThrow(/patient id/);
    expect(() => sens(ROWS, { B: 0 })).toThrow();
    expect(() => sens(ROWS, { seed: 1.5 })).toThrow();
    expect(() =>
      clusterBootstrap(
        ROWS,
        (x) => [x.tp, Number.NaN],
        (s) => s[0]!,
        { clusterOf: (x) => x.pid, seed: 1 }
      )
    ).toThrow();
  });
  it('false alarms per mm² as a ratio of sums', () => {
    const slides = [
      { pid: 'a', fp: 3, area: 1.5 },
      { pid: 'a', fp: 1, area: 0.5 },
      { pid: 'b', fp: 0, area: 2 },
      { pid: 'c', fp: 6, area: 1 },
    ];
    const r = clusterRatioBootstrap(
      slides,
      (s) => s.fp,
      (s) => s.area,
      { clusterOf: (s) => s.pid, seed: 2 }
    );
    expect(r.estimate).toBe(10 / 5);
    expect(r.low).toBeLessThanOrEqual(r.estimate);
    expect(r.high).toBeGreaterThanOrEqual(r.estimate);
  });
});

describe('clusterRowsBootstrap (#258 S2: AUC and ΔAUC; pinned against the Python port in tests/results-engine.test.ts)', () => {
  const rowsBoot = (rows: readonly Row[], seed = 5, B = 500) =>
    clusterRowsBootstrap(
      rows,
      (d) => {
        let tp = 0;
        let pos = 0;
        for (const r of d) {
          tp += r.tp;
          pos += r.pos;
        }
        return pos === 0 ? NaN : tp / pos;
      },
      { clusterOf: (r) => r.pid, unitKey: (r) => `${r.pid}:${r.tp}:${r.pos}`, seed, B }
    );
  it('on a ratio of sums it gives the same interval as clusterRatioBootstrap', () => {
    const a = rowsBoot(ROWS);
    const b = clusterRatioBootstrap(
      ROWS,
      (r) => r.tp,
      (r) => r.pos,
      { clusterOf: (r) => r.pid, seed: 5, B: 500 }
    );
    expect([a.estimate, a.low, a.high, a.validDraws]).toEqual([
      b.estimate,
      b.low,
      b.high,
      b.validDraws,
    ]);
  });
  it('shuffled rows give the identical result', () => {
    const a = rowsBoot(ROWS);
    for (const seed of [1, 2, 3]) expect(rowsBoot(shuffled(ROWS, seed))).toEqual(a);
  });
  it('one patient is not estimable, and draws without a value are counted', () => {
    expect(rowsBoot(ROWS.filter((r) => r.pid === 'p01')).estimable).toBe(false);
    const rows = [
      { pid: 'q1', tp: 1, pos: 1 },
      ...Array.from({ length: 5 }, (_, i) => ({ pid: `n${i}`, tp: 0, pos: 0 })),
    ];
    const r = rowsBoot(rows, 7, 1000);
    expect(r.degenerateDraws).toBeGreaterThan(0);
    expect(r.validDraws + r.degenerateDraws).toBe(1000);
    expect(r.warnings.join(' ')).toMatch(/had no value/);
  });
});

describe('mcNemarMidP (#258 S2), against SciPy 2·binom.cdf(k, n, .5) − binom.pmf(k, n, .5)', () => {
  it.each([
    [0, 0, 1],
    [0, 1, 0.4999999999999999],
    [1, 2, 0.6249999999999999],
    [7, 7, 1],
    [8, 3, 0.14599609375],
    [10, 25, 0.011330984183587134],
    [600, 500, 0.002564772797753159],
    [2000, 1900, 0.10934818170620646],
  ])('b = %i, c = %i', (b, c, p) => {
    expect(mcNemarMidP(b, c)).toBeCloseTo(p, 14);
    expect(mcNemarMidP(c, b)).toBe(mcNemarMidP(b, c));
  });
  it('b = 30, c = 0 is exactly 0.5^30, and bad counts are refused', () => {
    expect(mcNemarMidP(30, 0)).toBe(0.5 ** 30);
    expect(mcNemarMidP(3000, 0)).toBe(0); // 2^-3000 underflows to 0 without NaN
    expect(() => mcNemarMidP(-1, 2)).toThrow();
    expect(() => mcNemarMidP(1.5, 2)).toThrow();
  });
});
