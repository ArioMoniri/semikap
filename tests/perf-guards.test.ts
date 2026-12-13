/**
 * Issue #161: timing guards against a baseline measured in the same test
 * (tests/perf/ratio.ts), not wall-clock limits. With 8, 16 or 32 times the
 * rows, the work must take less than 6 times the linear ratio (less than 48,
 * 96 or 192 times as long). On a loaded 4-core machine the linear code measured 10 to 55
 * times for 16 times the rows (garbage collection and cache misses grow with
 * the heap); the quadratic code it replaced measured 166 (Readers vs AI) and
 * 559 (Monitor's group-by), and grows with the square of the size ratio.
 */
import { describe, expect, it } from 'vitest';
import { monitorRecords, readsTable, segRecords, diffs } from './perf/golden';
import { growth } from './perf/ratio';
import { monitorOverview } from '../src/lib/monitor/alert-rules';
import { analysisBase, analysisSubgroups } from '../src/lib/benchmark/analysis';
import { newestPerCase } from '../src/lib/benchmark/result-sets';
import { readersVsAi } from '../src/lib/agreement/reader-band';
import { permutationTest } from '../src/lib/stats/paired-tests';

const T = { timeout: 180_000 };
/** The allowed growth for `times` the rows: 6 times linear. */
const limit = (times: number) => 6 * times;

describe('linear in the number of rows', () => {
  it('Monitor overview: 64,000 records against 8,000', T, () => {
    // A baseline large enough not to sit in the processor's cache, where 2,000 records measured
    // up to 130 times for 16 times the records under a loaded machine.
    const [small, big] = [monitorRecords(8_000, 1), monitorRecords(64_000, 2)];
    const run = (records: typeof small) => () => monitorOverview({ records, entries: [], driftAlarms: [], reference: 'read' });
    expect(growth(run(small), run(big))).toBeLessThan(limit(8));
  });

  it('Evaluate analysis: 32,000 rows against 2,000', T, () => {
    const [small, big] = [newestPerCase(segRecords(2_000, 3)).records, newestPerCase(segRecords(32_000, 4)).records];
    const run = (records: typeof small) => () => analysisSubgroups(records, 'manufacturer', analysisBase(records));
    expect(growth(run(small), run(big), 3)).toBeLessThan(limit(16));
  });

  it('Readers vs AI, BCa interval (bootstrap and jackknife): 32,000 cases against 1,000', T, () => {
    const [small, big] = [readsTable(1_000, 4, 5), readsTable(32_000, 4, 6)];
    const run = (input: typeof small) => () => readersVsAi(input, { samples: 50 });
    expect(growth(run(small), run(big), 3)).toBeLessThan(limit(32));
  });

  it('permutation test: 32,000 differences against 2,000', T, () => {
    const [small, big] = [diffs(2_000, 7), diffs(32_000, 8)];
    const run = (d: number[]) => () => permutationTest(d, 0.05, { mcSamples: 300 });
    expect(growth(run(small), run(big), 3)).toBeLessThan(limit(16));
  });
});
