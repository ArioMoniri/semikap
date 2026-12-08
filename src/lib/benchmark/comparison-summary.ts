/**
 * What a saved comparison's Summary and Cases tabs show (UX spec §3.3, §8.2),
 * read from the paired comparison the page already computed: what the
 * verdict means and what to do next for each chip, the ranking with a chip
 * per model for 3 or more models, and the cases ordered by how much the
 * models disagree on the measure that decides the verdict. Nothing new is
 * tested. Pure; tests/comparison-summary.test.ts.
 */

import type { CompareMetricInfo } from '../eval/compare-records';
import type { Leaderboard } from '../stats/paired-t';
import type { ComparisonTab } from '../ui/evaluate-route';
import { metricInfo, rankChips, type RankChip, type VerdictChip } from './verdict';

/** One plain line under the verdict: what its chip means for the reader (at most 120 characters). */
export const CHIP_MEANING: Record<VerdictChip, string> = {
  clear: 'The gap is larger than chance on these cases would explain. Check that it holds in each subgroup.',
  none: 'These cases cannot tell the models apart. That does not show they are the same; more cases might.',
  equivalent: 'They differ by less than the margin set in Statistics, so on cases like these either model will do.',
  'too-few': 'There are too few paired cases for a verdict. Compare the models on more cases.',
  'not-comparable': 'A model has no score on too many cases to compare them. The Cases tab shows which.',
};

/** A next step (spec §8.2): a tab of this comparison, or another place in the app. */
export interface NextStep {
  label: string;
  target: { tab: ComparisonTab } | { href: string };
}

const SUBGROUPS: NextStep = { label: 'Check subgroups', target: { tab: 'subgroups' } };
const FREEZE: NextStep = { label: 'Freeze the comparison', target: { tab: 'report' } };
const MONITOR: NextStep = { label: 'Start monitoring the winner', target: { href: '#/monitor/agreement' } };
const CASES: NextStep = { label: 'Look at the cases where they disagree', target: { tab: 'cases' } };
const MORE_CASES: NextStep = { label: 'Compare on more cases', target: { href: '#/evaluate/new/cases' } };
const STATISTICS: NextStep = { label: 'See every test in Statistics', target: { tab: 'statistics' } };

/** At most 3 next steps for the verdict's chip; null is a comparison with no verdict. */
export function nextSteps(chip: VerdictChip | null): NextStep[] {
  switch (chip) {
    case 'clear':
      return [SUBGROUPS, FREEZE, MONITOR];
    case 'equivalent':
      return [SUBGROUPS, FREEZE, { ...MONITOR, label: 'Start monitoring the model you use' }];
    case 'none':
      return [CASES, SUBGROUPS, MORE_CASES];
    case 'too-few':
      return [MORE_CASES, CASES, STATISTICS];
    case 'not-comparable':
      return [CASES, STATISTICS, MORE_CASES];
    default:
      return [STATISTICS, CASES];
  }
}

/** One row of the ranking (3 or more models). */
export interface RankingRow {
  id: string;
  rank: number;
  /** Cases with a value. */
  n: number;
  /**
   * The value the rows are sorted by: the mean over the cases every model
   * shares (the leaderboard's order), or the model's own mean when no case is
   * shared by all.
   */
  mean: number;
  chip: RankChip | null;
}

export interface Ranking {
  rows: RankingRow[];
  /**
   * Cases every model shares, when the means are over those; null when each
   * model's mean is over its own cases (they all have the same cases, or none
   * is shared by all).
   */
  shared: number | null;
}

/**
 * The ranking for 3 or more models: rank, the mean the rows are sorted by
 * (over the cases all of them share, as the leaderboard orders them) and a
 * chip against the top model, from the same leaderboard and rules as the
 * Statistics tab (rankChips). Null for 2 models or when the comparisons are
 * each against a baseline (no chip can be read then).
 */
export function ranking(
  lb: Leaderboard | null,
  mode: 'all-pairs' | 'vs-baseline',
  meta: CompareMetricInfo,
  margin: number
): Ranking | null {
  if (!lb) return null;
  const chips = rankChips(lb, mode, { metric: metricInfo(meta.key, meta.label, meta.higherIsBetter), margin });
  if (!chips) return null;
  const common = lb.commonCases > 0 && lb.rows.every((r) => Number.isFinite(r.meanCommon));
  const allShared = lb.rows.every((r) => r.n === lb.commonCases);
  return {
    rows: lb.rows.map((r) => ({ id: r.id, rank: r.rank, n: r.n, mean: common ? r.meanCommon : r.mean, chip: chips.get(r.id) ?? null })),
    shared: common && !allShared ? lb.commonCases : null,
  };
}

/** One case, with each model's value on the deciding measure. */
export interface CaseRow {
  caseId: string;
  /** Per model, in the order asked for; undefined when the model has no value for the case. */
  values: (number | undefined)[];
  /** Largest minus smallest finite value; NaN with fewer than two. */
  gap: number;
}

/**
 * Every case any of the models has, ordered by how much the models disagree
 * (largest gap first; cases fewer than two models scored go last, in their
 * first-seen order).
 */
export function casesByDisagreement(maps: ReadonlyMap<string, ReadonlyMap<string, number>>, models: readonly string[]): CaseRow[] {
  const ids = new Set<string>();
  for (const m of models) for (const id of maps.get(m)?.keys() ?? []) ids.add(id);
  const rows = [...ids].map((caseId, order) => {
    const values = models.map((m) => maps.get(m)?.get(caseId));
    const finite = values.filter((v): v is number => v !== undefined && Number.isFinite(v));
    const gap = finite.length >= 2 ? Math.max(...finite) - Math.min(...finite) : NaN;
    return { caseId, values, gap, order };
  });
  rows.sort((x, y) => {
    const a = Number.isNaN(x.gap) ? -1 : x.gap;
    const b = Number.isNaN(y.gap) ? -1 : y.gap;
    return b - a || x.order - y.order;
  });
  return rows.map(({ caseId, values, gap }) => ({ caseId, values, gap }));
}

/** The cases where the models disagree most: at most `k`, each with a gap above 0. */
export function topDisagreements(rows: readonly CaseRow[], k = 3): CaseRow[] {
  return rows.filter((r) => r.gap > 0).slice(0, k);
}
