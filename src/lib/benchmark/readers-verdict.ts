/**
 * Readers vs AI, the verdict (UX spec §12 "Reader studies", issue #98): where
 * the AI's agreement with the reference falls on the range of the readers'
 * agreement with it, as a chip and one sentence. Below 3 readers or 10
 * shared cases the range says too little, and the chip says so. Pure;
 * tests/readers-verdict.test.ts.
 */

import type { ReadersVsAi } from '../agreement/reader-band';

export type ReadersChip = 'within' | 'below' | 'above' | 'too-few';

export const READERS_CHIP_LABELS: Record<ReadersChip, string> = {
  within: 'Within the readers’ range',
  below: 'Below',
  above: 'Above',
  'too-few': 'Too few cases or readers',
};

/** Fewest readers and shared cases for a verdict. */
export const MIN_READERS = 3;
export const MIN_READER_CASES = 10;

/** Shown with every result: what this is not. */
export const READERS_MRMC_LINE = 'These readers only. This is not a multi-reader multi-case (MRMC) analysis.';

export interface ReadersVerdict {
  chip: ReadersChip;
  label: string;
  sentence: string;
  /** Which reference each was scored against, in one line. */
  reference: string;
  /** The readers' range (lowest and highest agreement), when there are readers with a score. */
  range: { min: number; max: number } | null;
}

export function readersVerdict(r: ReadersVsAi): ReadersVerdict {
  const scored = r.readers.filter((x) => Number.isFinite(x.agreement));
  const values = scored.map((x) => x.agreement);
  const range = values.length ? { min: Math.min(...values), max: Math.max(...values) } : null;
  const reference =
    r.reference === 'column'
      ? 'Readers and the AI are scored against the reference column.'
      : 'Each reader is scored against the other readers’ majority; the AI against all readers’ majority.';
  const n = r.readers.length;
  const base = { reference, range };
  if (n < MIN_READERS || r.sharedCases < MIN_READER_CASES || !range || !Number.isFinite(r.ai.agreement)) {
    return {
      ...base,
      chip: 'too-few',
      label: READERS_CHIP_LABELS['too-few'],
      sentence: `Too few to place the AI: it needs ${MIN_READERS} readers and ${MIN_READER_CASES} shared cases; this has ${n} and ${r.sharedCases}.`,
    };
  }
  const chip: ReadersChip = r.ai.agreement < range.min ? 'below' : r.ai.agreement > range.max ? 'above' : 'within';
  const sentence =
    chip === 'within'
      ? `The AI agrees with the reference within the range of the ${n} readers.`
      : chip === 'below'
        ? `The AI agrees with the reference less than any of the ${n} readers.`
        : `The AI agrees with the reference more than any of the ${n} readers.`;
  return { ...base, chip, label: READERS_CHIP_LABELS[chip], sentence };
}
