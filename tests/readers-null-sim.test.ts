/**
 * Readers vs AI under the null (issue #98 review): an AI exactly as good as
 * the readers, and exchangeable with them, must come out level with them.
 * Seeded, so every run of the suite draws the same tables. With the readers'
 * majority as the reference, the mean difference is about 0 and the 95%
 * interval leaves out 0 in about 5% of tables (at most 10% here).
 */
import { describe, expect, it } from 'vitest';
import { readersVsAi } from '../src/lib/agreement/reader-band';
import { mulberry32 } from '../src/lib/stats/paired-tests';

const RUNS = 300;
const CASES = 100;
const ACCURACY = 0.8;

function simulate(readers: number, seed: number, aiAccuracy = ACCURACY) {
  const rng = mulberry32(seed);
  const flip = (t: string) => (t === 'pos' ? 'neg' : 'pos');
  const read = (truth: string, p = ACCURACY) => (rng() < p ? truth : flip(truth));
  let sum = 0;
  let excludesZero = 0;
  let above = 0;
  for (let run = 0; run < RUNS; run++) {
    const truth = Array.from({ length: CASES }, () => (rng() < 0.5 ? 'pos' : 'neg'));
    const values = truth.map((t) => Array.from({ length: readers }, () => read(t)));
    const ai = truth.map((t) => read(t, aiAccuracy));
    const r = readersVsAi({ readers: values[0]!.map((_, j) => `Reader ${j + 1}`), values, ai }, { samples: 500 });
    sum += r.difference!.mean;
    if (r.difference!.low > 0 || r.difference!.high < 0) excludesZero++;
    if (r.difference!.low > 0) above++;
  }
  return { mean: sum / RUNS, excludesZero: excludesZero / RUNS, above: above / RUNS };
}

describe('an AI as good as the readers, against the readers’ majority', () => {
  for (const readers of [3, 4, 5]) {
    it(`${readers} readers: the difference is about 0 and the interval leaves out 0 in about 5% of tables`, () => {
      const s = simulate(readers, 1000 + readers);
      console.info(`null simulation, ${readers} readers, ${RUNS} tables of ${CASES} cases: mean ${s.mean.toFixed(4)}, CI excludes 0 in ${(s.excludesZero * 100).toFixed(1)}%`);
      expect(Math.abs(s.mean)).toBeLessThan(0.01);
      expect(s.excludesZero).toBeLessThanOrEqual(0.1);
    });
  }

  it('3 readers: a worse AI (0.75 against 0.8) is not called better', () => {
    const s = simulate(3, 2003, 0.75);
    console.info(`worse AI, 3 readers: mean ${s.mean.toFixed(4)}, CI above 0 in ${(s.above * 100).toFixed(1)}%`);
    expect(s.mean).toBeLessThan(0);
    expect(s.above).toBeLessThanOrEqual(0.025);
  });
});
