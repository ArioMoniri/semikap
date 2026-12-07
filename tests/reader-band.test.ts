import { describe, expect, it } from 'vitest';

import {
  READER_BAND_NOTE,
  bandVerdict,
  modelsAgainstReaders,
  readerBand,
  type ReaderCaseAgreement,
} from '../src/lib/agreement/reader-band';
import { generateHtmlReport } from '../src/lib/benchmark/report';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

function seg(dice: number): SegMetrics {
  return {
    label: 1,
    dice,
    iou: dice / (2 - dice),
    precision: dice,
    recall: dice,
    f1: dice,
    tp: 0,
    fp: 0,
    fn: 0,
    refVoxels: 0,
    predVoxels: 0,
    hd95Mm: 0,
    assdMm: 0,
  } as SegMetrics;
}

function record(model: string, caseId: string, dice: number[]): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${model}-${caseId}`,
    profileId: 'p',
    datasetName: 'd',
    task: 'segmentation',
    model: { name: model, version: '1.0', sha256: 'x' },
    case: { caseId, imageName: `${caseId}.nii` },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    segmentation: dice.map(seg),
    createdAt: '2026-12-01T00:00:00.000Z',
    appVersion: '0.15.0',
  };
}

const cases: ReaderCaseAgreement[] = [
  {
    caseId: 'c1',
    readers: ['A', 'B', 'C'],
    pairDice: [
      { a: 'A', b: 'B', value: 0.8 },
      { a: 'A', b: 'C', value: 0.85 },
      { a: 'B', b: 'C', value: 0.9 },
    ],
  },
  { caseId: 'c2', readers: ['A', 'B'], pairDice: [{ a: 'A', b: 'B', value: 0.75 }] },
];

describe('readerBand', () => {
  it('spans every reader pair on every case', () => {
    const band = readerBand(cases)!;
    expect(band.cases).toBe(2);
    expect(band.pairs).toBe(4);
    expect(band.readers).toEqual(['A', 'B', 'C']);
    expect(band.min).toBe(0.75);
    expect(band.max).toBe(0.9);
    expect(band.mean).toBeCloseTo((0.8 + 0.85 + 0.9 + 0.75) / 4, 12);
    expect(band.caseIds).toEqual(['c1', 'c2']);
  });

  it('is null without any finite pair', () => {
    expect(readerBand([])).toBeNull();
    expect(readerBand([{ caseId: 'x', readers: ['A', 'B'], pairDice: [{ a: 'A', b: 'B', value: NaN }] }])).toBeNull();
  });
});

describe('bandVerdict', () => {
  const band = readerBand(cases)!;
  it('places a value below, within (edges included) or above the range', () => {
    expect(bandVerdict('M', 0.7, band).verdict).toBe('below');
    expect(bandVerdict('M', 0.75, band).verdict).toBe('within');
    expect(bandVerdict('M', 0.9, band).verdict).toBe('within');
    expect(bandVerdict('M', 0.95, band).verdict).toBe('above');
  });
  it('says so in one plain sentence with the numbers', () => {
    const { sentence } = bandVerdict('LiverNet 2.0', 0.82, band);
    expect(sentence).toBe(
      "LiverNet 2.0 is within reader variability: mean Dice 0.820, inside the readers' range (0.750 to 0.900, mean 0.825).",
    );
  });
});

describe('modelsAgainstReaders', () => {
  const band = readerBand(cases)!;
  it('uses the readers’ cases when the model ran on them', () => {
    const recs = [record('Good', 'c1', [0.9, 0.8]), record('Good', 'c2', [0.8]), record('Good', 'c3', [0.1])];
    const [m] = modelsAgainstReaders(recs, band);
    expect(m!.cases).toBe(2);
    expect(m!.sameCases).toBe(true);
    expect(m!.meanDice).toBeCloseTo((0.85 + 0.8) / 2, 12);
    expect(m!.verdict).toBe('within');
  });
  it('falls back to all cases when none overlap, and sorts best first', () => {
    const recs = [record('Weak', 'z1', [0.5]), record('Strong', 'z2', [0.95])];
    const out = modelsAgainstReaders(recs, band);
    expect(out.map((m) => m.modelName)).toEqual(['Strong', 'Weak']);
    expect(out.every((m) => !m.sameCases)).toBe(true);
    expect(out.map((m) => m.verdict)).toEqual(['above', 'below']);
  });
  it('skips classification and empty records', () => {
    const cls = { ...record('Cls', 'c1', [0.9]), task: 'classification' as const };
    expect(modelsAgainstReaders([cls, record('Empty', 'c1', [])], band)).toEqual([]);
  });
});

describe('report: models against reader variability', () => {
  it('adds the section with the band, a row per model, the sentence and the caveat', () => {
    const band = readerBand(cases)!;
    const models = modelsAgainstReaders([record('Net<1>', 'c1', [0.7])], band);
    const html = generateHtmlReport({
      profileName: 'P',
      generatedAt: '2026-12-01T00:00:00.000Z',
      records: [],
      summary: [],
      readerVariability: { band, models },
    });
    expect(html).toContain('<h2>Models against reader variability</h2>');
    expect(html).toContain('3 readers (A, B, C) on 2 cases; 4 reader pairs');
    expect(html).toContain('Below reader range');
    expect(html).toContain('Net&lt;1&gt;');
    expect(html).not.toContain('Net<1>');
    expect(html).toContain('agrees with the reference less than readers agree with each other');
    expect(html).toContain(READER_BAND_NOTE.slice(0, 40));
  });
  it('leaves the section out without reader data', () => {
    const html = generateHtmlReport({
      profileName: 'P',
      generatedAt: '2026-12-01T00:00:00.000Z',
      records: [],
      summary: [],
    });
    expect(html).not.toContain('reader variability');
  });
});
