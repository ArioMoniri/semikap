/**
 * A saved comparison's Summary and Cases (UX spec §3.3, §8.2): the verdict
 * and what it means for each chip, the next steps, the ranking for 3 or more
 * models and the cases ordered by how much the models disagree.
 */
import { describe, expect, it } from 'vitest';
import {
  CHIP_MEANING,
  casesByDisagreement,
  nextSteps,
  ranking,
  topDisagreements,
} from '../src/lib/benchmark/comparison-summary';
import { pairedLeaderboardOf } from '../src/lib/benchmark/comparison-verdict';
import { comparisonAnswer } from '../src/lib/benchmark/answer';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { compareMetricsFor, metricMapsByModel, patientOfCase } from '../src/lib/eval/compare-records';
import type { SegResultRow } from '../src/lib/stats/results-import';
import type { VerdictChip } from '../src/lib/benchmark/verdict';

/** A repeatable spread around 0, from −1 to 1. */
const wobble = (i: number) => Math.sin(i * 12.9898) % 1;

/** A model's dice per case; undefined leaves the case unscored for that model. */
function records(models: Record<string, (i: number) => number | undefined>, cases: number) {
  const rows: SegResultRow[] = [];
  for (let i = 0; i < cases; i++)
    for (const [model, dice] of Object.entries(models)) {
      const v = dice(i);
      if (v !== undefined) rows.push({ caseId: `case${String(i).padStart(3, '0')}`, model, dice: v });
    }
  return segRowsToRecords(rows, { profileId: 'p1', appVersion: 'test', datasetName: 'test.csv', importId: 't' });
}

function answerAt(recs: ReturnType<typeof records>, margin = 0) {
  const maps = metricMapsByModel(recs, 'dice');
  const models = [...maps.keys()].sort();
  const clusterOf = patientOfCase(recs);
  const settings = { models, mode: 'all-pairs' as const, baseline: models[0]!, adjust: 'holm' as const, alpha: 0.05, margin };
  const lb = pairedLeaderboardOf(maps, clusterOf, { ...settings, higherIsBetter: true });
  const answer = comparisonAnswer({ records: recs, lb, metric: 'dice', metricOptions: compareMetricsFor(recs), clusterOf, ...settings });
  return { lb, answer, maps, models };
}

describe('the verdict on the Summary', () => {
  const states: [VerdictChip, ReturnType<typeof answerAt>][] = [
    ['clear', answerAt(records({ A: (i) => 0.85 + 0.02 * wobble(i), B: (i) => 0.75 + 0.02 * wobble(i + 50) }, 24))],
    ['none', answerAt(records({ A: (i) => 0.8 + 0.1 * wobble(i), B: (i) => 0.8 + 0.1 * wobble(i + 50) }, 24))],
    ['equivalent', answerAt(records({ A: (i) => 0.8 + 0.002 * wobble(i), B: (i) => 0.8 + 0.002 * wobble(i + 50) }, 24), 0.05)],
    ['too-few', answerAt(records({ A: (i) => 0.85 + 0.02 * wobble(i), B: (i) => 0.75 + 0.02 * wobble(i + 50) }, 5))],
  ];

  it.each(states)('has a chip, a sentence, what it means and next steps when it is %s', (chip, { answer }) => {
    expect(answer?.verdict.chip).toBe(chip);
    expect(answer?.verdict.sentence.length).toBeGreaterThan(0);
    expect(CHIP_MEANING[chip].length).toBeGreaterThan(0);
    const steps = nextSteps(chip);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.length).toBeLessThanOrEqual(3);
  });

  it('says what each chip means in one plain line', () => {
    for (const [chip, text] of Object.entries(CHIP_MEANING)) {
      expect(text.length, chip).toBeLessThanOrEqual(120);
      expect(text, chip).not.toMatch(/!/);
      expect(text, chip).toMatch(/^[A-Z]/);
      expect(text, chip).toMatch(/\.$/);
    }
  });

  it('offers at most 3 next steps, the §8.2 chain after a clear verdict, and somewhere to go without one', () => {
    expect(nextSteps('clear').map((s) => s.label)).toEqual([
      'Check subgroups',
      'Freeze the comparison',
      'Start monitoring the winner',
    ]);
    expect(nextSteps('too-few')[0]).toEqual({ label: 'Compare on more cases', target: { href: '#/evaluate/new/cases' } });
    for (const chip of ['clear', 'none', 'equivalent', 'too-few', 'not-comparable', null] as const) {
      const labels = nextSteps(chip).map((s) => s.label);
      expect(labels.length, String(chip)).toBeLessThanOrEqual(3);
      expect(new Set(labels).size).toBe(labels.length);
    }
    // Without a verdict there is no winner to monitor or comparison worth freezing.
    expect(nextSteps(null).map((s) => s.target)).toEqual([{ tab: 'statistics' }, { tab: 'cases' }]);
  });
});

describe('the ranking for 3 or more models', () => {
  const recs = records(
    {
      A: (i) => 0.9 + 0.01 * wobble(i),
      B: (i) => 0.8 + 0.01 * wobble(i + 50),
      C: (i) => 0.9 + 0.01 * wobble(i + 100),
    },
    24
  );
  const { lb } = answerAt(recs);
  const meta = compareMetricsFor(recs).find((m) => m.key === 'dice')!;

  it('has a rank, the sorted measure and a chip per model, with the same rules as Statistics', () => {
    const { rows, shared } = ranking(lb, 'all-pairs', meta, 0)!;
    // Every model has every case, so there is no shared-case note.
    expect(shared).toBeNull();
    expect(rows.map((r) => r.id)).toHaveLength(3);
    expect(rows[0]!.rank).toBe(1);
    expect(rows.at(-1)).toMatchObject({ id: 'B@imported', chip: 'worse', n: 24 });
    // A and C are not clearly apart: both share rank 1.
    expect(rows.slice(0, 2).map((r) => [r.rank, r.chip])).toEqual([
      [1, 'best-tied'],
      [1, 'best-tied'],
    ]);
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.mean).toBeLessThanOrEqual(rows[i - 1]!.mean);
  });

  it('sorts by what it shows: the mean on the shared cases when a model was scored only on the hard ones', () => {
    // Gamma is scored only on the hard half (cases 12 to 23). On its own cases
    // its mean is the lowest, but on the cases all three share it is the best.
    const hard = (i: number) => i >= 12;
    const sets = records(
      {
        Alpha: (i) => (hard(i) ? 0.6 : 0.95) + 0.01 * wobble(i),
        Beta: (i) => (hard(i) ? 0.55 : 0.9) + 0.01 * wobble(i + 50),
        Gamma: (i) => (hard(i) ? 0.65 + 0.01 * wobble(i + 100) : undefined),
      },
      24
    );
    const r = ranking(answerAt(sets).lb, 'all-pairs', meta, 0)!;
    expect(r.shared).toBe(12);
    expect(r.rows.map((x) => x.id)).toEqual(['Gamma@imported', 'Alpha@imported', 'Beta@imported']);
    expect(r.rows.map((x) => x.n)).toEqual([12, 24, 24]);
    // The shown mean is the shared-case mean, so the column reads in order.
    for (let i = 1; i < r.rows.length; i++) expect(r.rows[i]!.mean).toBeLessThanOrEqual(r.rows[i - 1]!.mean);
    expect(r.rows[1]!.mean).toBeCloseTo(0.6, 1);
  });

  it('is not shown for 2 models, nor when each model is compared with a baseline', () => {
    const two = answerAt(records({ A: (i) => 0.9 + 0.01 * wobble(i), B: (i) => 0.8 + 0.01 * wobble(i) }, 24));
    expect(ranking(two.lb, 'all-pairs', meta, 0)).toBeNull();
    expect(ranking(lb, 'vs-baseline', meta, 0)).toBeNull();
    expect(ranking(null, 'all-pairs', meta, 0)).toBeNull();
  });
});

describe('cases by disagreement', () => {
  const maps = new Map([
    ['A', new Map([['c1', 0.9], ['c2', 0.5], ['c3', 0.7], ['c4', 0.8], ['c5', 0.6]])],
    ['B', new Map([['c1', 0.88], ['c2', 0.9], ['c3', 0.7], ['c4', NaN], ['c6', 0.4]])],
  ]);

  it('orders the cases by the gap between the models, largest first; cases one model lacks go last', () => {
    const rows = casesByDisagreement(maps, ['A', 'B']);
    expect(rows.map((r) => r.caseId)).toEqual(['c2', 'c1', 'c3', 'c4', 'c5', 'c6']);
    expect(rows[0]).toEqual({ caseId: 'c2', values: [0.5, 0.9], gap: expect.closeTo(0.4, 10) });
    expect(rows[3]!.values).toEqual([0.8, NaN]);
    expect(rows[3]!.gap).toBeNaN();
    expect(rows[5]!.values).toEqual([undefined, 0.4]);
  });

  it('keeps the 3 largest gaps above 0 for the Summary', () => {
    const rows = casesByDisagreement(maps, ['A', 'B']);
    expect(topDisagreements(rows).map((r) => r.caseId)).toEqual(['c2', 'c1']);
    expect(topDisagreements(rows, 1).map((r) => r.caseId)).toEqual(['c2']);
  });

  it('uses the spread for 3 models', () => {
    const three = new Map([...maps, ['C', new Map([['c3', 0.1]])]]);
    const rows = casesByDisagreement(three, ['A', 'B', 'C']);
    expect(rows[0]).toMatchObject({ caseId: 'c3', values: [0.7, 0.7, 0.1] });
    expect(rows[0]!.gap).toBeCloseTo(0.6);
  });
});
