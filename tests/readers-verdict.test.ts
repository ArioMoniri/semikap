/**
 * Readers vs AI (UX spec §12 "Reader studies", issue #98): the chip and the
 * one sentence for where the AI falls on the readers' range, and "Too few
 * cases or readers" below 3 readers or 10 shared cases.
 */
import { describe, expect, it } from 'vitest';
import { READERS_CHIP_LABELS, READERS_MRMC_LINE, readersVerdict } from '../src/lib/benchmark/readers-verdict';
import type { ReadersVsAi } from '../src/lib/agreement/reader-band';

const result = (ai: number, readers: number[], shared = 20): ReadersVsAi => ({
  reference: 'consensus',
  readers: readers.map((agreement, i) => ({ reader: `Reader ${i + 1}`, agreement, cases: shared })),
  ai: { agreement: ai, cases: shared },
  pairs: null,
  difference: null,
  sharedCases: shared,
});

describe('readers verdict', () => {
  it('within, below and above the readers’ range, each with its chip and one sentence', () => {
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.85, 0.9]))).toMatchObject({
      chip: 'within',
      label: 'Within the readers’ range',
      sentence: 'The AI agrees with the reference within the range of the 4 readers.',
    });
    expect(readersVerdict(result(0.6, [0.7, 0.75, 0.85]))).toMatchObject({
      chip: 'below',
      label: 'Below',
      sentence: 'The AI agrees with the reference less than any of the 3 readers.',
    });
    expect(readersVerdict(result(0.95, [0.7, 0.75, 0.85]))).toMatchObject({
      chip: 'above',
      label: 'Above',
      sentence: 'The AI agrees with the reference more than any of the 3 readers.',
    });
    // The range's ends are within it.
    expect(readersVerdict(result(0.7, [0.7, 0.75, 0.85])).chip).toBe('within');
  });

  it('too few readers or too few shared cases', () => {
    expect(readersVerdict(result(0.8, [0.7, 0.9])).chip).toBe('too-few');
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.9], 9)).chip).toBe('too-few');
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.9], 10)).chip).toBe('within');
    expect(readersVerdict(result(0.8, [0.7, 0.9])).label).toBe('Too few cases or readers');
  });

  it('every sentence and line is at most 120 characters', () => {
    const all = [
      readersVerdict(result(0.8, [0.7, 0.9, 0.85, 0.75, 0.6, 0.65, 0.7, 0.8, 0.9, 0.72, 0.73, 0.74])),
      readersVerdict(result(0.1, [0.7, 0.9, 0.85])),
      readersVerdict(result(0.99, [0.7, 0.9, 0.85])),
      readersVerdict(result(0.8, [0.7])),
    ];
    for (const v of all) {
      expect(v.sentence.length).toBeLessThanOrEqual(120);
      expect(v.reference.length).toBeLessThanOrEqual(120);
    }
    expect(READERS_MRMC_LINE).toBe('These readers only. This is not a multi-reader multi-case (MRMC) analysis.');
    expect(Object.values(READERS_CHIP_LABELS)).toEqual(['Within the readers’ range', 'Below', 'Above', 'Too few cases or readers']);
  });

  it('says which reference each was scored against', () => {
    expect(readersVerdict(result(0.8, [0.7, 0.9, 0.85])).reference).toBe(
      'Each reader is scored against the other readers’ majority; the AI against all readers’ majority.'
    );
    expect(readersVerdict({ ...result(0.8, [0.7, 0.9, 0.85]), reference: 'column' }).reference).toBe(
      'Readers and the AI are scored against the reference column.'
    );
  });
});
