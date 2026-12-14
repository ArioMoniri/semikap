import { describe, expect, it } from 'vitest';

import {
  READER_BAND_NOTE,
  bandVerdict,
  isCaseKey,
  majorityRead,
  modelsAgainstReaders,
  readersVsAi,
  pairedDifference,
  readerBand,
  READERS_BOOTSTRAP_SAMPLES,
  READERS_BOOTSTRAP_SEED,
  type ReaderCaseAgreement,
} from '../src/lib/agreement/reader-band';
import { mulberry32 } from '../src/lib/stats/paired-tests';
import { generateHtmlReport } from '../src/lib/benchmark/report';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

function seg(dice: number): SegMetrics {
  return { label: 1, dice, iou: dice / (2 - dice), precision: dice, recall: dice, f1: dice, tp: 0, fp: 0, fn: 0, refVoxels: 0, predVoxels: 0, hd95Mm: 0, assdMm: 0 } as SegMetrics;
}

const K = (n: number) => `case-${n.toString(16).padStart(16, '0')}`;

function record(model: string, caseKey: string | undefined, dice: number[]): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${model}-${caseKey}`,
    profileId: 'p',
    datasetName: 'd',
    task: 'segmentation',
    model: { name: model, version: '1.0', sha256: 'x' },
    case: { caseId: 'MRN123456.nii.gz', imageName: 'MRN123456.nii.gz', ...(caseKey ? { caseKey } : {}) },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    segmentation: dice.map(seg),
    createdAt: '2026-12-01T00:00:00.000Z',
    appVersion: '0.15.0',
  };
}

const threeReaders = (caseId: string, ab: number, ac: number, bc: number): ReaderCaseAgreement => ({
  caseId,
  readers: ['A', 'B', 'C'],
  pairDice: [
    { a: 'A', b: 'B', value: ab },
    { a: 'A', b: 'C', value: ac },
    { a: 'B', b: 'C', value: bc },
  ],
});

describe('readerBand', () => {
  it('is the range of each reader pair’s mean over the cases', () => {
    const band = readerBand([threeReaders(K(1), 0.95, 0.93, 0.94), threeReaders(K(2), 0.55, 0.6, 0.58)])!;
    expect(band.pairs).toBe(3);
    expect(band.pairMeans.map((p) => p.mean)).toEqual([0.75, 0.765, 0.76].map((x) => expect.closeTo(x, 12)));
    expect(band.min).toBeCloseTo(0.75, 12);
    expect(band.max).toBeCloseTo(0.765, 12);
    expect(band.mean).toBeCloseTo((0.75 + 0.765 + 0.76) / 3, 12);
    expect(band.readers).toEqual(['A', 'B', 'C']);
  });

  it('pairs readers whichever way round they were listed, and can be limited to some cases', () => {
    const c1 = threeReaders(K(1), 0.8, 0.8, 0.8);
    const c2: ReaderCaseAgreement = { caseId: K(2), readers: ['A', 'B'], pairDice: [{ a: 'B', b: 'A', value: 0.6 }] };
    const all = readerBand([c1, c2])!;
    expect(all.pairMeans.find((p) => p.a === 'A' && p.b === 'B')).toMatchObject({ mean: 0.7, cases: 2 });
    expect(readerBand([c1, c2], new Set([K(2)]))!.pairMeans).toEqual([{ a: 'A', b: 'B', mean: 0.6, cases: 1 }]);
  });

  it('keeps reader pairs apart whose names run together the same way ("ab"–"c" and "a"–"bc")', () => {
    const c = {
      caseId: K(1),
      readers: ['a', 'ab', 'bc', 'c'],
      pairDice: [
        { a: 'ab', b: 'c', value: 0.9 },
        { a: 'a', b: 'bc', value: 0.5 },
      ],
    };
    expect(readerBand([c])!.pairMeans).toEqual([
      { a: 'ab', b: 'c', mean: 0.9, cases: 1 },
      { a: 'a', b: 'bc', mean: 0.5, cases: 1 },
    ]);
  });

  it('is null without any finite pair', () => {
    expect(readerBand([])).toBeNull();
    expect(readerBand([{ caseId: K(1), readers: ['A', 'B'], pairDice: [{ a: 'A', b: 'B', value: NaN }] }])).toBeNull();
  });
});

describe('models against readers, like with like', () => {
  it('does not call a model within reader variability because single cases span a wide range', () => {
    // Case A: readers agree closely (0.93-0.95); case B: poorly (0.55-0.60).
    // Per-case values span 0.55-0.95, which would put a 0.58 model "within".
    // Over the same two cases each pair averages 0.750-0.765: the model is below.
    const readers = [threeReaders(K(1), 0.95, 0.93, 0.94), threeReaders(K(2), 0.55, 0.6, 0.58)];
    const [m] = modelsAgainstReaders([record('Net', K(1), [0.6]), record('Net', K(2), [0.56])], readers);
    expect(m!.verdict).toBe('below');
    expect(m!.meanDice).toBeCloseTo(0.58, 12);
    expect(m!.cases).toBe(2);
    expect(m!.sentence).not.toMatch(/within/);
    // Paired difference: (0.60 - 0.94) and (0.56 - 0.5766...).
    expect(m!.difference!.mean).toBeCloseTo((0.6 - 0.94 + (0.56 - (0.55 + 0.6 + 0.58) / 3)) / 2, 12);
    expect(m!.difference!.n).toBe(2);
    expect(m!.difference!.high).toBeGreaterThan(m!.difference!.mean);
  });

  it('uses only the cases the model shares with the readers, and matches on the case key', () => {
    const readers = [threeReaders(K(1), 0.8, 0.82, 0.84), threeReaders(K(2), 0.5, 0.5, 0.5)];
    const [m] = modelsAgainstReaders([record('Net', K(1), [0.81]), record('Net', K(9), [0.1])], readers);
    expect(m!.cases).toBe(1);
    expect(m!.band!.min).toBeCloseTo(0.8, 12);
    expect(m!.band!.max).toBeCloseTo(0.84, 12);
    expect(m!.verdict).toBe('within');
    expect(m!.difference!.low).toBeNaN();
    expect(m!.sentence).toContain('on the same case');
    expect(m!.sentence).toContain('one case: no interval');
  });

  it('says when a model shares no case with the readers, and never matches on a file name', () => {
    const readers = [threeReaders(K(1), 0.8, 0.8, 0.8)];
    const out = modelsAgainstReaders([record('Other', K(5), [0.9]), record('Nameless', undefined, [0.9])], readers);
    expect(out.map((m) => m.verdict)).toEqual(['no-overlap', 'no-overlap']);
    expect(out[0]!.sentence).toMatch(/not scored on the cases the readers read/);
  });

  it('places above and within by the mean over shared cases', () => {
    const readers = [threeReaders(K(1), 0.7, 0.72, 0.74)];
    expect(modelsAgainstReaders([record('Hi', K(1), [0.9])], readers)[0]!.verdict).toBe('above');
    expect(modelsAgainstReaders([record('Mid', K(1), [0.72])], readers)[0]!.verdict).toBe('within');
  });

  it('keeps models apart whose name and version run together the same way ("ab" c and "a" bc)', () => {
    const readers = [threeReaders(K(1), 0.8, 0.8, 0.8)];
    const one = { ...record('ab', K(1), [0.9]), model: { name: 'ab', version: 'c', sha256: 'x' } };
    const two = { ...record('a', K(1), [0.5]), model: { name: 'a', version: 'bc', sha256: 'y' } };
    const out = modelsAgainstReaders([one, two], readers);
    expect(out.map((m) => [m.modelName, m.modelVersion, m.cases, m.meanDice])).toEqual([
      ['ab', 'c', 1, 0.9],
      ['a', 'bc', 1, 0.5],
    ]);
  });

  it('skips classification and empty records', () => {
    const cls = { ...record('Cls', K(1), [0.9]), task: 'classification' as const };
    expect(modelsAgainstReaders([cls, record('Empty', K(1), [])], [threeReaders(K(1), 0.8, 0.8, 0.8)])).toEqual([]);
  });
});

describe('pairedDifference and bandVerdict', () => {
  it('gives a t interval on n - 1 df', () => {
    // mean 0.1, sd 0.1, n 4: half-width t(0.975, 3) * 0.05 = 3.182446305284263 * 0.05.
    const d = pairedDifference([0, 0.1, 0.1, 0.2]);
    expect(d.mean).toBeCloseTo(0.1, 12);
    expect(d.high - d.mean).toBeCloseTo(3.182446305284263 * (Math.sqrt(0.02 / 3) / 2), 9);
  });
  it('writes the numbers into the sentence', () => {
    const band = readerBand([threeReaders(K(1), 0.75, 0.825, 0.9)])!;
    const { sentence } = bandVerdict('LiverNet 2.0', 0.82, band, { mean: -0.005, low: -0.02, high: 0.01, n: 3 });
    expect(sentence).toBe(
      "LiverNet 2.0 is within reader variability on the same case: mean Dice 0.820, inside the range of reader-pair means (0.750 to 0.900, mean 0.825). Per case, the model's Dice minus the readers' mean agreement is −0.005 (95% CI −0.020 to +0.010)."
    );
  });
  it('recognises case keys', () => {
    expect(isCaseKey(K(1))).toBe(true);
    expect(isCaseKey('MRN123456.nii.gz')).toBe(false);
    expect(isCaseKey('case-XYZ')).toBe(false);
  });
});

describe('report: models against reader variability', () => {
  it('adds the section with the band, a row per model, the sentence and the caveat', () => {
    const readers = [threeReaders(K(1), 0.8, 0.85, 0.9), threeReaders(K(2), 0.75, 0.75, 0.75)];
    const band = readerBand(readers)!;
    const models = modelsAgainstReaders([record('Net<1>', K(1), [0.7]), record('Net<1>', K(2), [0.7])], readers);
    const html = generateHtmlReport({ profileName: 'P', generatedAt: '2026-12-01T00:00:00.000Z', records: [], summary: [], readerVariability: { band, models } });
    expect(html).toContain('<h2>Models against reader variability</h2>');
    expect(html).toContain('3 readers (A, B, C) on 2 cases; 3 reader pairs');
    expect(html).toContain('Below reader range');
    expect(html).toContain('Net&lt;1&gt;');
    expect(html).not.toContain('Net<1>');
    expect(html).toContain('agrees with the reference less than the readers agree with each other on the same 2 cases');
    expect(html).toContain(READER_BAND_NOTE.slice(0, 40));
  });
  it('leaves the section out without reader data', () => {
    const html = generateHtmlReport({ profileName: 'P', generatedAt: '2026-12-01T00:00:00.000Z', records: [], summary: [] });
    expect(html).not.toContain('reader variability');
  });
});

describe('readers against a reference, on case-level reads', () => {
  const names = ['Reader 1', 'Reader 2', 'Reader 3'];
  // Five cases, three readers, the AI (worked by hand below).
  //        R1   R2   R3   AI   column
  // c1     a    a    a    a    a
  // c2     a    a    b    b    b
  // c3     a    b    b    b    a
  // c4     b    b    b    a    b
  // c5     a    b    a    a    a
  const values = [
    ['a', 'a', 'a'],
    ['a', 'a', 'b'],
    ['a', 'b', 'b'],
    ['b', 'b', 'b'],
    ['a', 'b', 'a'],
  ];
  const ai = ['a', 'b', 'b', 'a', 'a'];
  const column = ['a', 'b', 'a', 'b', 'a'];

  it('the majority of the reads, or none on a tie', () => {
    expect(majorityRead(['a', 'a', 'b'])).toBe('a');
    expect(majorityRead(['a', 'b'])).toBeNull();
    expect(majorityRead([null, 'yes', 'yes'])).toBe('yes');
    expect(majorityRead([null, null])).toBeNull();
  });

  it('readers’ majority: each reader and the AI against the other readers’ majority, on the same cases (by hand)', () => {
    const r = readersVsAi({ readers: names, values, ai });
    expect(r.reference).toBe('consensus');
    // Reader 1 against R2+R3: c1 a, c2 tie, c3 b, c4 b, c5 tie -> cases c1 c3 c4.
    //   R1 right 1,0,1 = 2/3; the AI right 1,1,0 = 2/3; delta 0.
    // Reader 2 against R1+R3: c1 a, c2 tie, c3 tie, c4 b, c5 a -> c1 c4 c5.
    //   R2 right 1,1,0 = 2/3; the AI 1,0,1 = 2/3; delta 0.
    // Reader 3 against R1+R2: c1 a, c2 a, c3 tie, c4 b, c5 tie -> c1 c2 c4.
    //   R3 right 1,0,1 = 2/3; the AI 1,0,0 = 1/3; delta -1/3.
    expect(r.readers.map((x) => [x.reader, x.cases])).toEqual([['Reader 1', 3], ['Reader 2', 3], ['Reader 3', 3]]);
    expect(r.readers.map((x) => x.agreement)).toEqual([2 / 3, 2 / 3, 2 / 3]);
    expect(r.readers.map((x) => x.ai)).toEqual([2 / 3, 2 / 3, 1 / 3]);
    // The AI's point: its mean over the three references; the difference: the mean of the deltas.
    expect(r.ai.agreement).toBeCloseTo(5 / 9, 12);
    expect(r.difference!.mean).toBeCloseTo(-1 / 9, 12);
    expect(r.difference!.method).toBe('bootstrap');
    expect(r.difference!.n).toBe(5);
  });

  it('the bootstrap interval resamples cases and recomputes every delta (seeded, so the same each time)', () => {
    // The percentile interval, against a slow version; the BCa interval is pinned on a larger table below.
    const r = readersVsAi({ readers: names, values, ai }, { interval: 'percentile' });
    // The same interval worked out the slow way: resample the table's rows and score it again.
    const rng = mulberry32(READERS_BOOTSTRAP_SEED);
    const stats: number[] = [];
    for (let b = 0; b < READERS_BOOTSTRAP_SAMPLES; b++) {
      const rows = values.map(() => (rng() * values.length) | 0);
      const deltas: number[] = [];
      for (let j = 0; j < 3; j++) {
        let n = 0;
        let sum = 0;
        for (const i of rows) {
          const ref = majorityRead(values[i]!.filter((_, k) => k !== j));
          if (ref === null) continue;
          n++;
          sum += (ai[i] === ref ? 1 : 0) - (values[i]![j] === ref ? 1 : 0);
        }
        if (n > 0) deltas.push(sum / n);
      }
      if (deltas.length) stats.push(deltas.reduce((a, x) => a + x, 0) / deltas.length);
    }
    stats.sort((x, y) => x - y);
    const q = (p: number) => stats[Math.round(p * (stats.length - 1))]!;
    expect(r.difference!.low).toBeCloseTo(q(0.025), 12);
    expect(r.difference!.high).toBeCloseTo(q(0.975), 12);
    expect(readersVsAi({ readers: names, values, ai }, { interval: 'percentile' }).difference).toEqual(r.difference);
  });

  it('pins the interval on a larger table: 60 cases, 4 readers (issue #116; another seed moves it)', () => {
    const rng = mulberry32(60);
    const flip = (t: string) => (t === 'pos' ? 'neg' : 'pos');
    const read = (t: string, p: number) => (rng() < p ? t : flip(t));
    const truth = Array.from({ length: 60 }, () => (rng() < 0.5 ? 'pos' : 'neg'));
    const big = truth.map((t) => [0.85, 0.8, 0.75, 0.8].map((p) => read(t, p)));
    const bigAi = truth.map((t) => read(t, 0.85));
    const four = ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'];
    const d = readersVsAi({ readers: four, values: big, ai: bigAi }).difference!;
    // Exact bounds of the BCa interval with the fixed seed (percentile would give -0.0333 to 0.1458).
    expect(d).toEqual({ mean: 0.0625, low: -0.04166666666666667, high: 0.1375, n: 60, method: 'bootstrap' });
    const other = readersVsAi({ readers: four, values: big, ai: bigAi }, { seed: 1 }).difference!;
    expect([other.low, other.high]).not.toEqual([d.low, d.high]);
  });

  it('the review’s case: readers a, a, b and the AI a gives no free win to the AI on ties', () => {
    // Readers 1 and 2 face a tie (left out for them and the AI); Reader 3 faces a and is wrong.
    const r = readersVsAi({ readers: names, values: [['a', 'a', 'b']], ai: ['a'] });
    expect(r.readers.map((x) => x.cases)).toEqual([0, 0, 1]);
    // The AI is scored against the same reference as Reader 3, so its point is 1 on that case only.
    expect(r.readers[2]).toMatchObject({ agreement: 0, ai: 1 });
  });

  it('four readers split two and two: the AI meets the same majority as each reader, not the tied full majority', () => {
    // ref without Reader 1 or 2 is b; without Reader 3 or 4 it is a. All four readers' majority is a tie.
    const r = readersVsAi({ readers: ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'], values: [['a', 'a', 'b', 'b']], ai: ['a'] });
    expect(r.readers.map((x) => [x.agreement, x.ai, x.cases])).toEqual([
      [0, 0, 1],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 1],
    ]);
    expect(r.difference!.mean).toBe(0.5);
    expect(r.ai.agreement).toBe(0.5);
  });

  it('reference column: everyone against the column, on the same cases; per case, the AI minus the readers right (t interval, by hand)', () => {
    const r = readersVsAi({ readers: names, values, ai, reference: column });
    expect(r.reference).toBe('column');
    expect(r.readers.map((x) => x.agreement)).toEqual([4 / 5, 2 / 5, 4 / 5]);
    expect(r.readers.map((x) => x.ai)).toEqual([3 / 5, 3 / 5, 3 / 5]);
    expect(r.ai).toEqual({ agreement: 3 / 5, cases: 5 });
    // Per case: 0, 2/3, -1/3, -1, 1/3; mean -1/15, sd 0.641179, t(0.975, 4) = 2.776445.
    expect(r.difference!.method).toBe('t');
    expect(r.difference!.mean).toBeCloseTo(-1 / 15, 12);
    expect(r.difference!.low).toBeCloseTo(-0.862795, 5);
    expect(r.difference!.high).toBeCloseTo(0.729461, 5);
    expect(r.difference!.n).toBe(5);
  });

  it('a reader with no read on a case is not counted as wrong there', () => {
    // Reader 2 did not read c5 (where it was wrong against the column).
    const gap = values.map((row, i) => (i === 4 ? [row[0]!, null, row[2]!] : row));
    const c = readersVsAi({ readers: names, values: gap, ai, reference: column });
    expect(c.readers[1]).toEqual({ reader: 'Reader 2', agreement: 2 / 4, ai: 2 / 4, cases: 4 });
    // c5's per-case difference is over Readers 1 and 3 only: 1 - 1 = 0 (was 1 - 2/3).
    // Per case: 0, 2/3, -1/3, -1, 0.
    expect(c.difference!.mean).toBeCloseTo(-2 / 3 / 5, 12);
    // With the readers' majority: Reader 2 is not scored on c5, and its read is not in the others' reference there.
    const m = readersVsAi({ readers: names, values: gap, ai });
    expect(m.readers[1]!.cases).toBe(2);
    // Reader 1 against Reader 3 alone on c5 (a): right; Reader 3 against Reader 1 alone (a): right.
    expect(m.readers[0]!.cases).toBe(4);
    expect(m.readers[2]!.cases).toBe(4);
    expect(m.readers[0]!.agreement).toBe(3 / 4);
  });

  it('gives reader-pair agreement', () => {
    const r = readersVsAi({ readers: names, values, ai });
    expect(r.pairs?.pairs).toBe(3);
    // R1–R2 agree on c1 c2 c4 (3/5), R1–R3 on c1 c4 c5 (3/5), R2–R3 on c1 c3 c4 (3/5).
    expect(r.pairs?.min).toBe(3 / 5);
    expect(r.pairs?.max).toBe(3 / 5);
  });
});
