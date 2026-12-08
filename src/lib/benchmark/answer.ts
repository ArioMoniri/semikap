/**
 * The Level 0 answer of a paired comparison (UX spec §5): which two models the
 * sentence is about, the verdict over the headline measures, and one row per
 * measure. It reuses the leaderboard the comparison already computed for the
 * selected metric and runs the same paired leaderboard (same models, mode,
 * correction and α, no margin) for up to three other per-case measures of the
 * same task. Nothing new is tested; IoU is left out unless it is the selected
 * metric (spec §5 rule 7).
 */

import type { BenchmarkRecord } from './types';
import type { CompareMetric, CompareMetricInfo } from '../eval/compare-records';
import { casePairing, metricMapsByModel, recordModelKey } from '../eval/compare-records';
import { count } from '../ui/format';
import { pairedLeaderboard, type Adjustment, type Leaderboard } from '../stats/paired-t';
import {
  displayNames,
  evidenceFromPair,
  familySize,
  findPair,
  headlinePair,
  metricInfo,
  metricVerdict,
  verdict,
  CHIP_LABEL,
  ciRange,
  decimalsFor,
  signed,
  type Verdict,
} from './verdict';

/** Headline measures shown at most (spec §5: 1 to 4 numbers). */
const MAX_HEADLINE_MEASURES = 4;

export interface AnswerInput {
  records: readonly BenchmarkRecord[];
  /** The selected metric's leaderboard. */
  lb: Leaderboard;
  metric: CompareMetric;
  metricOptions: readonly CompareMetricInfo[];
  /** Models in the comparison (after exclusions). */
  models: readonly string[];
  mode: 'all-pairs' | 'vs-baseline';
  baseline: string;
  adjust: Adjustment;
  alpha: number;
  margin: number;
  clusterOf?: (caseId: string) => string | undefined;
}

export interface Answer {
  verdict: Verdict;
  /**
   * Model ids; every difference in the answer is a − b. When the primary
   * measure names a better model, it is `a`, so the table reads like the sentence.
   */
  pair: { a: string; b: string };
  names: { a: string; b: string };
  /** Models in the comparison. */
  models: number;
  /** Who the pair is, in words ("Top two of 3 models"), for 3 or more models. */
  context?: string;
  /** The ranking uses fewer cases than this pair shares (models scored on different cases). */
  rankedOnFewerCases?: { ranking: number; pair: number };
}

/** The selected metric, then other per-case measures of the same task (no IoU), up to 4. */
export function headlineMetrics(options: readonly CompareMetricInfo[], primary: CompareMetric): CompareMetricInfo[] {
  const first = options.find((m) => m.key === primary);
  if (!first) return [];
  const others = options.filter((m) => m.key !== primary && m.perCase && m.key !== 'iou' && m.task === first.task);
  return [first, ...others].slice(0, MAX_HEADLINE_MEASURES);
}

/** The paired leaderboard of another measure, with the same models and options and no margin. */
function otherLeaderboard(input: AnswerInput, m: CompareMetricInfo): Leaderboard | null {
  const maps = metricMapsByModel(input.records, m.key);
  if (!input.models.every((id) => maps.has(id))) return null;
  try {
    return pairedLeaderboard(
      input.models.map((id) => ({ id, values: maps.get(id)! })),
      {
        mode: input.mode,
        baseline: input.baseline,
        higherIsBetter: m.higherIsBetter,
        alpha: input.alpha,
        adjust: input.adjust,
        clusterOf: input.clusterOf,
        bootstrap: { seed: 20240501 },
      },
    );
  } catch {
    return null;
  }
}

/**
 * Which models' missing values are known empty predictions: scored in the app
 * with nothing predicted, or (imported, no voxel counts) a Dice of 0. Any other
 * missing value is only missing: an imported blank or "NaN" is not a failure.
 */
function emptyPredictions(records: readonly BenchmarkRecord[]): (modelId: string, caseId: string) => boolean {
  const empty = new Set<string>();
  const keyOf = casePairing(records);
  for (const r of records) {
    const seg = r.segmentation;
    if (!seg?.length) continue;
    const counted = seg.every((l) => Number.isFinite(l.predVoxels));
    const isEmpty = counted ? seg.every((l) => l.predVoxels === 0) : seg.every((l) => l.dice === 0);
    if (isEmpty) empty.add(`${recordModelKey(r)}\u0000${keyOf(r, r.case.caseId)}`);
  }
  return (modelId, caseId) => empty.has(`${modelId}\u0000${caseId}`);
}

/** The answer for the comparison, or null when there is no pair to talk about. */
export function comparisonAnswer(input: AnswerInput): Answer | null {
  const measures = headlineMetrics(input.metricOptions, input.metric);
  const primary = measures[0];
  // The pair the ranking judges first (rankChips' rules), so the two agree.
  const first = headlinePair(
    input.lb,
    input.mode,
    input.baseline,
    primary ? { metric: metricInfo(primary.key, primary.label, primary.higherIsBetter), margin: input.margin } : undefined,
  );
  if (!first) return null;
  const nameOf = displayNames(input.models);
  const emptyPrediction = emptyPredictions(input.records);
  const boards = measures.map((m, i) => (i === 0 ? input.lb : otherLeaderboard(input, m)));
  const evidenceFor = (pair: { a: string; b: string }) =>
    measures.flatMap((m, i) => {
      const lb = boards[i];
      const c = lb && findPair(lb, pair.a, pair.b);
      if (!lb || !c) return [];
      return [
        evidenceFromPair(c, {
          metric: metricInfo(m.key, m.label, m.higherIsBetter),
          alpha: lb.alpha,
          adjust: lb.adjust,
          family: familySize(lb),
          // A margin is in the selected metric's unit, so it applies to that metric only.
          margin: i === 0 ? input.margin : 0,
          orient: pair,
          nameOf,
          emptyPrediction,
        }),
      ];
    });
  let pair = first;
  let evidence = evidenceFor(pair);
  if (evidence.length === 0) return null;
  // The better model on the primary measure goes first, so the table's a − b reads like the sentence.
  const swapped = metricVerdict(evidence[0]!).betterId === pair.b;
  if (swapped) {
    pair = { a: pair.b, b: pair.a };
    evidence = evidenceFor(pair);
  }
  const n = evidence[0]!.n;
  const k = input.models.length;
  const baselineBest = input.mode === 'vs-baseline' && input.lb.rows[0]?.id === input.baseline;
  const context =
    k <= 2
      ? undefined
      : input.mode === 'vs-baseline'
        ? baselineBest
          ? `The best other model of ${k} against the baseline, which ranks first.`
          : `The best non-baseline model of ${k} against the baseline.`
        : `Top two of ${k} models; the ranking is below.`;
  const ranked = k > 2 && input.lb.commonCases > 0 && input.lb.commonCases < n;
  const v = verdict(evidence);
  if (swapped && input.mode === 'all-pairs') {
    // The ranking orders on the cases every model shares; this pair is tested on the cases it shares.
    v.notes.push(`The ranking orders on the cases every model shares; on the cases these two share, ${nameOf(pair.a)} is ahead.`);
  }
  if (ranked) {
    const every = input.lb.unordered.length ? 'every model it orders' : 'every model';
    v.notes.push(`The ranking uses the ${count(input.lb.commonCases, 'case')} ${every} has; this pair shares ${n}.`);
  }
  return {
    verdict: v,
    pair,
    names: { a: nameOf(pair.a), b: nameOf(pair.b) },
    models: k,
    ...(context ? { context } : {}),
    ...(ranked ? { rankedOnFewerCases: { ranking: input.lb.commonCases, pair: n } } : {}),
  };
}

/**
 * "patient mean" when the primary measure is tested on patient means (each patient
 * weighted equally, so it can differ from the runs table's case mean), else "mean".
 */
export function meanWord(answer: Answer): string {
  return answer.verdict.perMetric[0]!.evidence.unit === 'patient' ? 'patient mean' : 'mean';
}

/** The answer as plain rows for the exported report. */
export interface AnswerReport {
  chip: string;
  sentence: string;
  /** "How we decided" or "Why no verdict". */
  decidedLabel: string;
  decided: string;
  /** Cases left out, before the notes. */
  caveats: string[];
  notes: string[];
  head: string[];
  rows: string[][];
}

/** The answer, as text, for the HTML report. */
export function answerReport(answer: Answer): AnswerReport {
  const v = answer.verdict;
  return {
    chip: CHIP_LABEL[v.chip],
    sentence: v.sentence,
    decidedLabel: v.detailLabel,
    decided: v.detail,
    caveats: v.caveats,
    notes: v.notes,
    head: [
      'Measure',
      `${answer.names.a} (${meanWord(answer)})`,
      `${answer.names.b} (${meanWord(answer)})`,
      `Difference (${answer.names.a} − ${answer.names.b})`,
      'Verdict',
    ],
    rows: v.perMetric.map((m) => {
      const e = m.evidence;
      const ok = e.units >= 2 && [e.meanDiff, e.ciLow, e.ciHigh].every(Number.isFinite);
      const d = ok ? decimalsFor(e.metric.decimals, e.ciLow, e.ciHigh, e.ciLow > 0 || e.ciHigh < 0) : e.metric.decimals;
      const unit = e.metric.unit ? ` ${e.metric.unit}` : '';
      const name = e.metric.technical ? `${e.metric.plain} (${e.metric.technical})` : e.metric.plain;
      return [
        name,
        Number.isFinite(e.meanA) ? e.meanA.toFixed(d) : '—',
        Number.isFinite(e.meanB) ? e.meanB.toFixed(d) : '—',
        ok
          ? `${signed(e.meanDiff, d)}${unit} (${ciRange(e.ciLevel, e.simultaneous, e.family, signed(e.ciLow, d), signed(e.ciHigh, d))})`
          : '—',
        `${CHIP_LABEL[m.chip]}${m.role === 'primary' ? ' (decides)' : ' (context)'}`,
      ];
    }),
  };
}
