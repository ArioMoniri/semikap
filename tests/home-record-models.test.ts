/**
 * Issue #160: Home reads only what its checklist needs from the results
 * file, the names of the models in it, and stops at the second one instead of
 * parsing every record. Made-up records (tests/perf/golden.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordModelNames, serializeNdjson } from '../src/lib/benchmark/store';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import { segRecords } from './perf/golden';

const named = (records: BenchmarkRecord[], name: string) => records.map((r) => ({ ...r, model: { ...r.model, name } }));

afterEach(() => vi.restoreAllMocks());

describe('recordModelNames', () => {
  it('stops reading at the second model', () => {
    const text = serializeNdjson([...named(segRecords(3, 1), 'A'), ...named(segRecords(2, 2), 'B'), ...named(segRecords(5000, 3), 'C')]);
    const parse = vi.spyOn(JSON, 'parse');
    expect(recordModelNames(text, 2)).toEqual(['A', 'B']);
    expect(parse.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('reads every record when there is only one model', () => {
    const text = serializeNdjson(named(segRecords(40, 1), 'A'));
    expect(recordModelNames(text, 2)).toEqual(['A']);
  });

  it('skips blank, cut-short and foreign lines, as the full read does', () => {
    const [a, b] = [named(segRecords(1, 1), 'A')[0]!, named(segRecords(1, 2), 'B')[0]!];
    const text = ['', JSON.stringify({ schema: 'other', model: { name: 'X' } }), JSON.stringify(a), '{"schema":"tamias.benchm', JSON.stringify(b)].join('\n');
    expect(recordModelNames(text, 5)).toEqual(['A', 'B']);
  });

  it('reads nothing from an empty file', () => {
    expect(recordModelNames('', 2)).toEqual([]);
  });
});
