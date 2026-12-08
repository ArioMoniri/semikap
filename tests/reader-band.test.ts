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
  type ReaderCaseAgreement,
} from '../src/lib/agreement/reader-band';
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
  // 12 cases, 4 readers, an AI. Reader 4 disagrees with the others on cases 0–3.
  const N = 12;
  const truth = Array.from({ length: N }, (_, i) => (i % 2 === 0 ? 'present' : 'absent'));
  const flip = (v: string) => (v === 'present' ? 'absent' : 'present');
  const values = truth.map((t, i) => ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'].map((_, j) => (j === 3 && i < 4 ? flip(t) : t)));

  it('the majority of the reads, or none on a tie', () => {
    expect(majorityRead(['a', 'a', 'b'])).toBe('a');
    expect(majorityRead(['a', 'b'])).toBeNull();
    expect(majorityRead([null, 'Yes', ' yes '])).toBe('yes');
    expect(majorityRead([null, null])).toBeNull();
  });

  it('with a consensus reference, each reader is scored against the others (leave-one-out); the AI against all readers', () => {
    const ai = truth.map((t, i) => (i < 2 ? flip(t) : t));
    const r = readersVsAi({ readers: ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'], values, ai });
    expect(r.reference).toBe('consensus');
    // Reader 4 against Readers 1–3: wrong on 4 of 12.
    expect(r.readers.find((x) => x.reader === 'Reader 4')).toEqual({ reader: 'Reader 4', agreement: 8 / 12, cases: 12 });
    // Reader 1 against Readers 2–4: on cases 0–3 that is a tie (2 against 1 is not a tie: 2 of 3 agree), so it counts.
    expect(r.readers.find((x) => x.reader === 'Reader 1')!.agreement).toBe(1);
    // The AI against the full consensus (all four readers).
    expect(r.ai).toEqual({ agreement: 10 / 12, cases: 12 });
    expect(r.sharedCases).toBe(12);
  });

  it('leave-one-out changes a reader’s score; the AI uses the full consensus either way', () => {
    // Reader 2 flips cases 0–5, Reader 3 cases 0–2. With itself in the consensus Reader 1 looks right on every case it can be judged on.
    const four = truth.map((t, i) => [t, i < 6 ? flip(t) : t, i < 3 ? flip(t) : t, t]);
    const names = ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'];
    const loo = readersVsAi({ readers: names, values: four, ai: truth });
    const full = readersVsAi({ readers: names, values: four, ai: truth }, { leaveOneOut: false });
    expect(loo.readers[0]).toEqual({ reader: 'Reader 1', agreement: 9 / 12, cases: 12 });
    expect(full.readers[0]).toEqual({ reader: 'Reader 1', agreement: 1, cases: 9 });
    // The AI: the full consensus (a tie on cases 0–2 leaves them out), the same either way.
    expect(loo.ai).toEqual({ agreement: 1, cases: 9 });
    expect(full.ai).toEqual(loo.ai);
  });

  it('with a reference column, everyone is scored against it', () => {
    const ai = truth.slice();
    const reference = truth.map((t, i) => (i === 0 ? flip(t) : t));
    const r = readersVsAi({ readers: ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'], values, ai, reference });
    expect(r.reference).toBe('column');
    expect(r.ai.agreement).toBe(11 / 12);
    expect(r.readers[0]!.agreement).toBe(11 / 12);
  });

  it('gives reader-pair agreement and the paired difference, AI minus the readers, with an interval', () => {
    const r = readersVsAi({ readers: ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'], values, ai: truth.slice() });
    expect(r.pairs?.pairs).toBe(6);
    expect(r.pairs?.max).toBe(1);
    expect(r.pairs?.min).toBe(8 / 12);
    expect(r.difference?.n).toBe(12);
    expect(r.difference!.mean).toBeGreaterThan(0);
    expect(r.difference!.low).toBeLessThan(r.difference!.high);
  });
});
