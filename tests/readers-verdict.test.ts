/**
 * Readers vs AI (UX spec §12 "Reader studies", issue #98): the chip and the
 * one sentence for where the AI falls on the readers' range. Above or Below
 * only when the AI is outside the range and the interval of the difference
 * leaves out 0; "Too few cases or readers" below 3 readers or when any
 * reader has fewer than 10 cases with a reference, naming the reader.
 */
import { term } from '../src/lib/ui/glossary';
import { describe, expect, it } from 'vitest';
import { READERS_CHIP_LABELS, READERS_CHIP_STATUS, READERS_MRMC_LINE, readersMeta, readersVerdict } from '../src/lib/benchmark/readers-verdict';
import type { ReadersVsAi } from '../src/lib/agreement/reader-band';

const result = (ai: number, readers: number[], ci: [number, number] = [-0.1, 0.1], cases: number | number[] = 20): ReadersVsAi => ({
  reference: 'consensus',
  readers: readers.map((agreement, i) => ({ reader: `Reader ${i + 1}`, agreement, ai, cases: Array.isArray(cases) ? cases[i]! : cases })),
  ai: { agreement: ai, cases: 20 },
  pairs: null,
  difference: { mean: (ci[0] + ci[1]) / 2, low: ci[0], high: ci[1], n: 20, method: 'bootstrap' },
  sharedCases: 20,
});

describe('readers verdict', () => {
  it('within the readers’ range', () => {
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.85, 0.9]))).toMatchObject({
      chip: 'within',
      label: 'Within the readers’ range',
      sentence: 'The AI agrees with the reference within the range of the 4 readers.',
    });
    // The range's ends are within it.
    expect(readersVerdict(result(0.7, [0.7, 0.75, 0.85])).chip).toBe('within');
  });

  it('above or below only when outside the range and the interval leaves out 0', () => {
    expect(readersVerdict(result(0.6, [0.7, 0.75, 0.85], [-0.2, -0.05]))).toMatchObject({
      chip: 'below',
      label: 'Below the readers’ range',
      sentence: 'The AI agrees with the reference less than any of the 3 readers, and the difference is clear on these cases.',
    });
    expect(readersVerdict(result(0.95, [0.7, 0.75, 0.85], [0.05, 0.2]))).toMatchObject({
      chip: 'above',
      label: 'Above the readers’ range',
      sentence: 'The AI agrees with the reference more than any of the 3 readers, and the difference is clear on these cases.',
    });
    // Outside the range, but the interval includes 0 (or points the other way): not clearly different.
    for (const v of [
      readersVerdict(result(0.95, [0.7, 0.75, 0.85], [-0.02, 0.3])),
      readersVerdict(result(0.6, [0.7, 0.75, 0.85], [-0.3, 0.01])),
      readersVerdict(result(0.95, [0.7, 0.75, 0.85], [-0.3, -0.1])),
      readersVerdict({ ...result(0.95, [0.7, 0.75, 0.85]), difference: null }),
    ]) {
      expect(v).toMatchObject({
        chip: 'unclear',
        label: 'Not clearly different from the readers',
        sentence: 'The AI is outside the 3 readers’ range, but its difference from them is not clear on these cases.',
      });
    }
  });

  it('never green for a claim that is not clear', () => {
    expect(READERS_CHIP_STATUS).toEqual({ within: 'neutral', unclear: 'neutral', above: 'success', below: 'warning', 'too-few': 'neutral' });
  });

  it('too few readers, or a reader with too few cases, named', () => {
    expect(readersVerdict(result(0.8, [0.7, 0.9]))).toMatchObject({
      chip: 'too-few',
      label: 'Too few cases or readers',
      sentence: 'Too few to place the AI: it needs 3 readers; this has 2.',
    });
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.9], undefined, [20, 4, 20])).sentence).toBe(
      'Reader 2 has 4 cases with a reference; each reader needs 10.'
    );
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.9], undefined, [9, 20, 3])).sentence).toBe(
      'Reader 1 and Reader 3 have fewer than 10 cases with a reference.'
    );
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.9, 0.8], undefined, [9, 2, 3, 20])).sentence).toBe(
      'Reader 1 and 2 other readers have fewer than 10 cases with a reference.'
    );
    // A reader with no case is not dropped from the range quietly: it is too few.
    expect(readersVerdict(result(0.8, [0.7, NaN, 0.9], undefined, [20, 0, 20])).chip).toBe('too-few');
    expect(readersVerdict(result(0.8, [0.7, 0.75, 0.9], undefined, 10)).chip).toBe('within');
  });

  it('every sentence and line is at most 120 characters', () => {
    const all = [
      readersVerdict(result(0.8, [0.7, 0.9, 0.85, 0.75, 0.6, 0.65, 0.7, 0.8, 0.9, 0.72, 0.73, 0.74])),
      readersVerdict(result(0.1, [0.7, 0.9, 0.85], [-0.5, -0.4])),
      readersVerdict(result(0.99, [0.7, 0.9, 0.85, 0.75, 0.6, 0.65, 0.7, 0.8, 0.9, 0.72, 0.73, 0.74], [0.1, 0.2])),
      readersVerdict(result(0.99, [0.7, 0.9, 0.85, 0.75, 0.6, 0.65, 0.7, 0.8, 0.9, 0.72, 0.73, 0.74])),
      readersVerdict(result(0.8, [0.7])),
      readersVerdict(result(0.8, [0.7, 0.75, 0.9, 0.8, 0.7, 0.8, 0.7, 0.8, 0.7, 0.8, 0.7, 0.8], undefined, [9, 2, 3, 20, 1, 1, 1, 1, 1, 1, 1, 1])),
      readersVerdict({ ...result(0.8, [0.7, 0.9, 0.85]), reference: 'column' }),
    ];
    for (const v of all) {
      expect(v.sentence.length).toBeLessThanOrEqual(120);
      expect(v.reference.length).toBeLessThanOrEqual(120);
      expect(v.point.length).toBeLessThanOrEqual(120);
    }
    expect(READERS_MRMC_LINE).toBe('These readers only. This is not a multi-reader multi-case (MRMC) analysis.');
    expect(Object.values(READERS_CHIP_LABELS)).toEqual([
      'Within the readers’ range',
      'Not clearly different from the readers',
      'Below the readers’ range',
      'Above the readers’ range',
      'Too few cases or readers',
    ]);
  });

  it('says which reference each was scored against, and what the AI’s dot is', () => {
    expect(readersVerdict(result(0.8, [0.7, 0.9, 0.85]))).toMatchObject({
      reference: 'Each reader is scored against the other readers’ majority, and the AI against that same majority on the same cases.',
      point: 'The AI’s dot is its mean agreement over those majorities, one per reader.',
    });
    expect(readersVerdict({ ...result(0.8, [0.7, 0.9, 0.85]), reference: 'column' })).toMatchObject({
      reference: 'Readers and the AI are scored against the reference column, on the same cases.',
      point: 'The AI’s dot is its mean agreement on each reader’s cases.',
    });
  });
});

/** The line beside the chip (#119): its parts, each after a separator. */
describe('readersMeta', () => {
  it('the readers and cases, then the example note', () => {
    expect(readersMeta(4, 40, true)).toEqual(['4 readers, 40 cases the AI is judged on', 'Example: made-up reads']);
    expect(readersMeta(1, 1, false)).toEqual(['1 reader, 1 case the AI is judged on']);
  });
});

describe('the reference line keeps its Term short (#119)', () => {
  it('puts the leave-one-out Term on "the other readers’ majority", inside the sentence', () => {
    const v = readersVerdict(result(0.8, [0.7, 0.9, 0.85]));
    expect(v.referenceTerm).toBe('the other readers’ majority');
    expect(v.reference).toContain(v.referenceTerm!);
  });
  it('the Term explains the reference without repeating the sentence it sits in', () => {
    const v = readersVerdict(result(0.8, [0.7, 0.9, 0.85]));
    const def = term('leave-one-out').definition;
    // A screen reader reads the definition as the button's description, right after the sentence.
    expect(def).not.toContain(v.referenceTerm!);
    expect(v.reference).not.toContain(def.split(/[,;.]/)[0]!);
  });
  it('has no Term with a reference column', () => {
    expect(readersVerdict({ ...result(0.8, [0.7, 0.9, 0.85]), reference: 'column' }).referenceTerm).toBeUndefined();
  });
});
