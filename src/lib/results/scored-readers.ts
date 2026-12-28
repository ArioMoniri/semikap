/**
 * Readers against the product on a scored endpoint (#288 E4), on the
 * locked-plan path. The plan declares the readers and the comparison
 * (`scoring.readers`); each reader's scores come in through the slide import
 * like a product's, on the plan's scale.
 *
 * What is computed (by `results/scored.ts`, with the engines of E2 and E3, no
 * second copy):
 * - each reader against the reference, as the product: agreement at the
 *   primary cut-off, and on a continuous scale Bland–Altman, Lin's CCC and
 *   ICC(A,1), on an ordinal one the confusion table and kappa;
 * - the comparison (this module), on the slides with a reference, the
 *   product and every reader: the product's value minus the mean of the
 *   readers' values, for sensitivity and specificity at the primary cut-off
 *   (the plan's primary endpoint metric is the primary comparison, the other
 *   secondary) and for the plan's pre-specified statistic (CCC, ICC(A,1) or
 *   weighted kappa). Its interval is a patient-cluster bootstrap (or a
 *   single-slide one, as the plan resamples) that draws the patients once
 *   for the product and every reader together, so their correlation is kept;
 * - inter-reader agreement as context, on the slides every reader scored:
 *   ICC(A,1) across the readers on a continuous scale, Fleiss' kappa
 *   (unweighted, Gwet's form, which is Fleiss's with every rating present)
 *   on an ordinal one.
 *
 * No p-value and no verdict: the differences are reported with their
 * intervals, and the comparison is named as the plan's pre-specified one.
 *
 * Pure: no DOM, no storage, no network.
 */
import { fleissKappa } from '../agreement/categorical';
import { intraclassCorrelation } from '../agreement/icc';
import type { ReaderComparisonPlan } from '../plan/scoring';
import { clusterRowsBootstrap } from '../stats/cluster-bootstrap';
import { maxOf, minOf } from '../stats/extent';
import { bootInterval } from './boot-interval';
import type { MethodInterval } from './detection';
import type { BootstrapInterval } from './engine';

/** The key of a reader's scores among a row's scores (never a product id). */
export const readerKey = (id: string) => `reader\u0000${id}`;

export interface ReaderValue {
  readerId: string;
  name: string;
  value: number | null;
}

export interface ReaderComparison {
  /** What is compared. */
  measure: 'sensitivity' | 'specificity' | ReaderComparisonPlan['comparison'];
  /** `primary`: the plan's primary endpoint metric at the primary cut-off. `pre-specified`: the plan's comparison statistic. */
  role: 'primary' | 'secondary' | 'pre-specified';
  productId: string;
  /** The product's value on these slides. */
  product: number | null;
  readers: ReaderValue[];
  readersMean: number | null;
  readersMin: number | null;
  readersMax: number | null;
  /** product − readers' mean. */
  difference: number | null;
  /** The joint cluster bootstrap of the difference. */
  bootstrap: BootstrapInterval;
  /** Slides in the comparison (a reference, the product and every reader), and their patients. */
  n: number;
  clusters: number;
  reason: string | null;
}

export interface InterReaderAgreement {
  method: 'icc-a1' | 'fleiss-kappa';
  /** Slides every reader scored (with or without a reference). */
  slides: number;
  estimate: number | null;
  interval: MethodInterval | null;
  note: string;
}

interface RowLike {
  id: string;
  cluster: string;
  ref: number;
  scores: Record<string, number | null>;
}

interface Ctx {
  alpha: number;
  B: number;
  seed: number;
  resampled: 'patient' | 'unit';
  clusterOf: (r: { id: string; cluster: string }) => string;
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);
const meanOf = (xs: readonly number[]) => (xs.length === 0 ? NaN : xs.reduce((s, x) => s + x, 0) / xs.length);

/**
 * The product − readers' mean comparisons for one product. `stat(rows, key)`
 * is the plan's statistic of a source on rows (NaN when undefined), and
 * `upper(score)` the primary cut-off's upper side.
 */
export function readerComparisons<R extends RowLike>(
  c: Ctx,
  rows: readonly R[],
  productId: string,
  readers: readonly { id: string; name: string }[],
  wanted: { comparison: ReaderComparisonPlan['comparison']; primaryMetric: 'sensitivity' | 'specificity' },
  upper: (score: number) => boolean,
  stat: (rows: readonly R[], key: string) => number,
): ReaderComparison[] {
  const keys = readers.map((r) => readerKey(r.id));
  const common = rows.filter((r) => r.scores[productId] != null && keys.every((k) => r.scores[k] != null));
  const sens = (rs: readonly R[], k: string) => {
    let x = 0;
    let n = 0;
    for (const r of rs) if (upper(r.ref)) {
      n++;
      if (upper(r.scores[k]!)) x++;
    }
    return n === 0 ? NaN : x / n;
  };
  const spec = (rs: readonly R[], k: string) => {
    let x = 0;
    let n = 0;
    for (const r of rs) if (!upper(r.ref)) {
      n++;
      if (!upper(r.scores[k]!)) x++;
    }
    return n === 0 ? NaN : x / n;
  };
  const one = (measure: ReaderComparison['measure'], role: ReaderComparison['role'], f: (rs: readonly R[], k: string) => number): ReaderComparison => {
    const diff = (rs: readonly R[]) => f(rs, productId) - meanOf(keys.map((k) => f(rs, k)));
    const boot = clusterRowsBootstrap(common, diff, { clusterOf: c.clusterOf, unitKey: (r) => r.id, B: c.B, seed: c.seed, alpha: c.alpha });
    const vals = keys.map((k) => f(common, k));
    const ok = vals.every(Number.isFinite);
    const p = f(common, productId);
    return {
      measure,
      role,
      productId,
      product: finite(p),
      readers: readers.map((r, i) => ({ readerId: r.id, name: r.name, value: finite(vals[i]!) })),
      readersMean: ok ? meanOf(vals) : null,
      readersMin: ok ? minOf(vals) : null,
      readersMax: ok ? maxOf(vals) : null,
      difference: ok && Number.isFinite(p) ? p - meanOf(vals) : null,
      bootstrap: bootInterval(boot, c.resampled),
      n: common.length,
      clusters: new Set(common.map((r) => r.cluster)).size,
      reason:
        common.length === 0
          ? 'Not estimable: no slide has a reference, the product’s score and every reader’s.'
          : ok && Number.isFinite(p)
            ? null
            : 'Not estimable on these slides (a denominator is empty, or the scores do not vary).',
    };
  };
  const primary = wanted.primaryMetric;
  const cut = [
    one('sensitivity', primary === 'sensitivity' ? 'primary' : 'secondary', sens),
    one('specificity', primary === 'specificity' ? 'primary' : 'secondary', spec),
  ].sort((a, b) => (a.role === 'primary' ? -1 : b.role === 'primary' ? 1 : 0));
  return [...cut, one(wanted.comparison, 'pre-specified', stat)];
}

/**
 * Inter-reader agreement on the slides every reader scored: ICC(A,1) across
 * the readers (continuous), or Fleiss' kappa over the levels (ordinal).
 */
export function interReader(
  scores: readonly Record<string, number | null>[],
  readers: readonly { id: string }[],
  scale: { kind: 'continuous' } | { kind: 'ordinal'; levels: readonly string[] },
  alpha: number,
): InterReaderAgreement {
  const all = scores.filter((s) => readers.every((r) => s[r.id] != null)).map((s) => readers.map((r) => s[r.id]!));
  if (scale.kind === 'continuous') {
    const note = 'ICC(A,1) across the readers: two-way random effects, absolute agreement, single measure (McGraw & Wong 1996), on the slides every reader scored.';
    if (all.length < 2) return { method: 'icc-a1', slides: all.length, estimate: null, interval: null, note: `${note} Not estimable: it needs at least 2 such slides.` };
    const e = intraclassCorrelation(all, 1 - alpha).icc21;
    return {
      method: 'icc-a1',
      slides: all.length,
      estimate: finite(e.icc),
      interval: Number.isFinite(e.low) && Number.isFinite(e.high) ? { method: 'f-mcgraw-wong', low: e.low, high: e.high, note: null } : null,
      note,
    };
  }
  const note =
    'Fleiss’ kappa across the readers, unweighted (every disagreement counts the same), on the slides every reader scored; with every rating present it is Fleiss (1971), with Gwet’s interval.';
  if (all.length < 2) return { method: 'fleiss-kappa', slides: all.length, estimate: null, interval: null, note: `${note} Not estimable: it needs at least 2 such slides.` };
  const f = fleissKappa(
    all.map((row) => row.map((v) => scale.levels[v]!)),
    { categories: [...scale.levels], confidence: 1 - alpha },
  );
  return {
    method: 'fleiss-kappa',
    slides: all.length,
    estimate: finite(f.coefficient),
    interval: Number.isFinite(f.low) && Number.isFinite(f.high) ? { method: 'gwet-linearised', low: f.low, high: f.high, note: 'Gwet’s linearised variance, Student t on n − 1 degrees of freedom.' } : null,
    note,
  };
}
