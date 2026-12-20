/**
 * Readers vs AI, the verdict (UX spec §12 "Reader studies", issue #98): where
 * the AI's agreement with the reference falls on the range of the readers'
 * agreement with it, as a chip and one sentence. Above or Below only when the
 * AI is outside the range and the 95% interval of the difference (the AI
 * minus the readers) leaves out 0; outside the range without that, the chip
 * says it is not clearly different. Below 3 readers, or when any reader has
 * fewer than 10 cases with a reference, the range says too little, and the
 * sentence names the reader. Pure; tests/readers-verdict.test.ts.
 */

import type { ReadersVsAi } from '../agreement/reader-band';
import { count } from '../ui/format';
import { maxOf, minOf } from '../stats/extent';

export type ReadersChip = 'within' | 'unclear' | 'below' | 'above' | 'too-few';

export const READERS_CHIP_LABELS: Record<ReadersChip, string> = {
  within: 'Within the readers’ range',
  unclear: 'Not clearly different from the readers',
  below: 'Below the readers’ range',
  above: 'Above the readers’ range',
  'too-few': 'Too few cases or readers',
};

/** The chip's colour: green only for a clear difference in the AI's favour. */
export const READERS_CHIP_STATUS: Record<ReadersChip, 'success' | 'warning' | 'neutral'> = {
  within: 'neutral',
  unclear: 'neutral',
  above: 'success',
  below: 'warning',
  'too-few': 'neutral',
};

/**
 * The parts of the line beside the chip, each shown after a "·": who and how
 * many cases the AI is judged on, then whether the reads are the made-up example.
 */
export function readersMeta(readers: number, cases: number, example: boolean): string[] {
  return [`${count(readers, 'reader')}, ${count(cases, 'case')} the AI is judged on`, ...(example ? ['Example: made-up reads'] : [])];
}

/** Fewest readers, and fewest cases with a reference for each reader, for a verdict. */
const MIN_READERS = 3;
const MIN_READER_CASES = 10;

/** Shown with every result: what this is not. */
export const READERS_MRMC_LINE = 'These readers only. This is not a multi-reader multi-case (MRMC) analysis.';

export interface ReadersVerdict {
  chip: ReadersChip;
  label: string;
  sentence: string;
  /** Which reference each was scored against, in one line. */
  reference: string;
  /** The words of `reference` that the leave-one-out Term goes on, when the readers' majority is the reference. */
  referenceTerm?: string;
  /** What the AI's dot on the range is, in one line. */
  point: string;
  /** The readers' range (lowest and highest agreement), when there are readers with a score. */
  range: { min: number; max: number } | null;
}

function tooFew(r: ReadersVsAi): string | null {
  const n = r.readers.length;
  if (n < MIN_READERS) return `Too few to place the AI: it needs ${MIN_READERS} readers; this has ${n}.`;
  const short = r.readers.filter((x) => x.cases < MIN_READER_CASES);
  if (short.length === 1) return `${short[0]!.reader} has ${count(short[0]!.cases, 'case')} with a reference; each reader needs ${MIN_READER_CASES}.`;
  if (short.length === 2) return `${short[0]!.reader} and ${short[1]!.reader} have fewer than ${MIN_READER_CASES} cases with a reference.`;
  if (short.length > 2) return `${short[0]!.reader} and ${short.length - 1} other readers have fewer than ${MIN_READER_CASES} cases with a reference.`;
  return null;
}

export function readersVerdict(r: ReadersVsAi): ReadersVerdict {
  const values = r.readers.map((x) => x.agreement).filter(Number.isFinite);
  const range = values.length ? { min: minOf(values), max: maxOf(values) } : null;
  const column = r.reference === 'column';
  const base = {
    range,
    reference: column
      ? 'Readers and the AI are scored against the reference column, on the same cases.'
      : 'Each reader is scored against the other readers’ majority, and the AI against that same majority on the same cases.',
    ...(column ? {} : { referenceTerm: 'the other readers’ majority' }),
    point: column
      ? 'The AI’s dot is its mean agreement on each reader’s cases.'
      : 'The AI’s dot is its mean agreement over those majorities, one per reader.',
  };
  const n = r.readers.length;
  const few = tooFew(r);
  if (few || !range || !Number.isFinite(r.ai.agreement)) {
    return { ...base, chip: 'too-few', label: READERS_CHIP_LABELS['too-few'], sentence: few ?? 'Too few cases with a reference to place the AI.' };
  }
  const d = r.difference;
  const clearlyAbove = !!d && d.low > 0;
  const clearlyBelow = !!d && d.high < 0;
  const chip: ReadersChip =
    r.ai.agreement >= range.min && r.ai.agreement <= range.max
      ? 'within'
      : r.ai.agreement > range.max && clearlyAbove
        ? 'above'
        : r.ai.agreement < range.min && clearlyBelow
          ? 'below'
          : 'unclear';
  const sentence = {
    within: `The AI agrees with the reference within the range of the ${n} readers.`,
    unclear: `The AI is outside the ${n} readers’ range, but its difference from them is not clear on these cases.`,
    below: `The AI agrees with the reference less than any of the ${n} readers, and the difference is clear on these cases.`,
    above: `The AI agrees with the reference more than any of the ${n} readers, and the difference is clear on these cases.`,
  }[chip];
  return { ...base, chip, label: READERS_CHIP_LABELS[chip], sentence };
}
