/**
 * Models against inter-reader variability: is a model's agreement with the
 * reference inside the range of agreement between readers?
 *
 * Reader variability is the pairwise Dice between readers' masks, one value
 * per pair of readers per case (the mean over the labels either reader
 * drew). The band is the range of those values and their mean. A model's
 * value is its mean Dice with the reference over the cases the readers read
 * (all its cases when none overlap). Pure.
 */
import type { BenchmarkRecord } from '../benchmark/types';

/** One case's reader-to-reader Dice, one value per pair of readers. */
export interface ReaderCaseAgreement {
  caseId: string;
  readers: string[];
  pairDice: Array<{ a: string; b: string; value: number }>;
}

export interface ReaderBand {
  cases: number;
  readers: string[];
  pairs: number;
  mean: number;
  min: number;
  max: number;
  caseIds: string[];
}

export type BandVerdict = 'below' | 'within' | 'above';

export interface ModelAgainstReaders {
  modelName: string;
  modelVersion: string;
  /** Cases the model's mean is over. */
  cases: number;
  meanDice: number;
  /** True when the mean is over the cases the readers read. */
  sameCases: boolean;
  verdict: BandVerdict;
  sentence: string;
}

/** The band over every case's reader pairs; null with no pairs. */
export function readerBand(cases: readonly ReaderCaseAgreement[]): ReaderBand | null {
  const values = cases.flatMap((c) => c.pairDice.map((p) => p.value)).filter(Number.isFinite);
  if (values.length === 0) return null;
  return {
    cases: cases.length,
    readers: [...new Set(cases.flatMap((c) => c.readers))].sort(),
    pairs: values.length,
    mean: values.reduce((s, v) => s + v, 0) / values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    caseIds: cases.map((c) => c.caseId),
  };
}

const f3 = (x: number) => x.toFixed(3);

/** Where a Dice value falls against the band, in one plain sentence. */
export function bandVerdict(name: string, dice: number, band: ReaderBand): { verdict: BandVerdict; sentence: string } {
  const range = `${f3(band.min)} to ${f3(band.max)}, mean ${f3(band.mean)}`;
  if (dice < band.min) {
    return {
      verdict: 'below',
      sentence: `${name} agrees with the reference less than readers agree with each other: mean Dice ${f3(dice)}, below the readers' range (${range}).`,
    };
  }
  if (dice > band.max) {
    return {
      verdict: 'above',
      sentence: `${name} agrees with the reference more closely than any two readers agree with each other: mean Dice ${f3(dice)}, above the readers' range (${range}).`,
    };
  }
  return {
    verdict: 'within',
    sentence: `${name} is within reader variability: mean Dice ${f3(dice)}, inside the readers' range (${range}).`,
  };
}

/** Each model's mean Dice with the reference, set against the band. */
export function modelsAgainstReaders(records: readonly BenchmarkRecord[], band: ReaderBand): ModelAgainstReaders[] {
  const seg = records.filter((r) => r.task === 'segmentation' && r.segmentation && r.segmentation.length > 0);
  const groups = new Map<string, BenchmarkRecord[]>();
  for (const r of seg) {
    const key = `${r.model.name}\u0000${r.model.version}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const caseSet = new Set(band.caseIds);
  const out: ModelAgainstReaders[] = [];
  for (const recs of groups.values()) {
    const same = recs.filter((r) => caseSet.has(r.case.caseId));
    const use = same.length > 0 ? same : recs;
    const perCase = use.map((r) => r.segmentation!.reduce((s, m) => s + m.dice, 0) / r.segmentation!.length);
    const meanDice = perCase.reduce((s, v) => s + v, 0) / perCase.length;
    const name = `${recs[0]!.model.name} ${recs[0]!.model.version}`.trim();
    out.push({
      modelName: recs[0]!.model.name,
      modelVersion: recs[0]!.model.version,
      cases: use.length,
      meanDice,
      sameCases: same.length > 0,
      ...bandVerdict(name, meanDice, band),
    });
  }
  return out.sort((a, b) => b.meanDice - a.meanDice);
}

/** The caveat every comparison with the band carries. */
export const READER_BAND_NOTE =
  'The model is compared with the reference and the readers with each other. A consensus reference averages out single readers\u2019 errors, so agreeing with it is easier than agreeing with one other reader; read a model above the range with that in mind.';
