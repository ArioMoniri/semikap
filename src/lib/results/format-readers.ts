/**
 * Readers against the product on the results page (#288 E4), as plain data,
 * in the scored layout: the comparison at the primary cut-off first (the
 * plan's primary endpoint metric labelled primary), then the plan's
 * pre-specified comparison, each as the product minus the readers' mean
 * with the joint patient bootstrap interval, the readers' own values and
 * range beside it; then each reader against the reference, and inter-reader
 * agreement as context. No p-value and no verdict.
 *
 * Pure module.
 */
import { COMPARISON_WORDS } from '../plan/scoring';
import { count } from '../ui/format';
import type { MethodInterval } from './detection';
import type { BootstrapInterval, StudyResults } from './engine';
import { ciLevel, fixed, noSpread, showProportion, type Shown } from './format';
import type { ScoredMeasure } from './format-scored';
import type { ReaderComparison } from './scored-readers';

export interface PageReaders {
  heading: string;
  /** What the comparison is, and that it was pre-specified, with no test. */
  note: string;
  comparisons: { role: ReaderComparison['role']; title: string; measures: ScoredMeasure[] }[];
  /** Each reader against the reference. */
  readers: ScoredMeasure[];
  interReader: ScoredMeasure;
}

const isProportion = (m: ReaderComparison['measure']) => m === 'sensitivity' || m === 'specificity';
const pct = (v: number) => `${fixed(v * 100, 1)}%`;
const pts = (v: number) => `${fixed(v * 100, 1, true)} points`;
const c3 = (v: number) => fixed(v, 3);
const s3 = (v: number) => fixed(v, 3, true);

function bootText(b: BootstrapInterval, f: (v: number) => string, joint = true): string {
  const name = b.resampled === 'patient' ? 'patient bootstrap' : 'slide bootstrap';
  if (!b.estimable || b.low === null || b.high === null) return `${name.charAt(0).toUpperCase()}${name.slice(1)} not estimable: ${b.reason ?? 'too few resamples could be used.'}`;
  return `${ciLevel(b.alpha)} CI ${f(b.low)} to ${f(b.high)} (${name}${joint ? ', the product and every reader drawn together' : ''}, B = ${b.B}, seed ${b.seed}${noSpread(b)})`;
}

const MEASURE_WORDS: Record<ReaderComparison['measure'], string> = {
  sensitivity: 'Sensitivity',
  specificity: 'Specificity',
  ccc: COMPARISON_WORDS.ccc,
  'icc-a1': COMPARISON_WORDS['icc-a1'],
  'weighted-kappa': 'Weighted kappa',
};

function comparisonShown(x: ReaderComparison, product: string, cut: string): Shown {
  const prop = isProportion(x.measure);
  const v = prop ? pct : c3;
  const n = `${count(x.n, 'slide')} with a reference, ${product}’s score and every reader’s, from ${count(x.clusters, 'patient')}`;
  const unit = prop ? `difference in ${x.measure}${cut}, percentage points` : `difference in ${MEASURE_WORDS[x.measure]}`;
  if (x.difference === null || x.product === null || x.readersMean === null) return { value: 'Not estimable', interval: x.reason ?? 'Not estimable.', other: null, n, unit };
  return {
    value: `${prop ? pts(x.difference) : s3(x.difference)} (${product} ${v(x.product)} − readers’ mean ${v(x.readersMean)})`,
    interval: bootText(x.bootstrap, prop ? pts : s3),
    other: `Readers: ${x.readers.map((r) => `${r.name} ${r.value === null ? '—' : v(r.value)}`).join(', ')}; range ${v(x.readersMin!)} to ${v(x.readersMax!)}`,
    n,
    unit,
  };
}

function methodText(i: MethodInterval | null, alpha: number, why: string, name: string): string {
  if (!i || i.low === null || i.high === null) return why;
  return `${ciLevel(alpha)} CI ${c3(i.low)} to ${c3(i.high)} (${name})`;
}

/**
 * The page rows of readers-against-the-product comparisons, as the readers
 * section shows them; also used by the slide-QC views (#288 E7) for the
 * slides of each view.
 */
export function readerComparisonMeasures(cs: readonly ReaderComparison[], name: ReadonlyMap<string, string>, cutText: string, idPrefix: string): ScoredMeasure[] {
  return cs.map((x) => ({
    id: `${idPrefix}:${x.productId}:${x.measure}`,
    label: `${MEASURE_WORDS[x.measure]}${isProportion(x.measure) ? cutText : ''}: ${name.get(x.productId) ?? x.productId} − readers’ mean`,
    shown: comparisonShown(x, name.get(x.productId) ?? x.productId, isProportion(x.measure) ? cutText : ''),
  }));
}

/** The readers section of a version's scored results; null when the plan compares no readers. */
export function readersPage(r: StudyResults): PageReaders | null {
  const rd = r.scored?.readers;
  if (!rd) return null;
  const p0 = r.scored!.products[0];
  const cutText = p0 ? ` at the ${p0.cutoffs[0]!.text} cut-off` : '';
  const name = new Map(r.scored!.products.map((p) => [p.productId, p.name]));
  const titles: Record<ReaderComparison['role'], string> = {
    primary: `Primary: the plan’s primary endpoint${cutText}, product against the readers`,
    secondary: `Secondary: the other measure${cutText}`,
    'pre-specified': `Secondary: the plan’s pre-specified comparison, ${MEASURE_WORDS[rd.comparison]}`,
  };
  const comparisons = (['primary', 'secondary', 'pre-specified'] as const).flatMap((role) => {
    const xs = rd.comparisons.filter((x) => x.role === role);
    if (xs.length === 0) return [];
    return [
      {
        role,
        title: titles[role],
        measures: readerComparisonMeasures(xs, name, cutText, 'readers'),
      },
    ];
  });
  const readers: ScoredMeasure[] = rd.readers.flatMap((x) => {
    const out: ScoredMeasure[] = [{ id: `readers:${x.readerId}:sensitivity`, label: `${x.name}: ${x.atPrimaryCutoff.sensitivity.label.toLowerCase()}`, shown: showProportion(x.atPrimaryCutoff.sensitivity, r.alpha) }];
    out.push({ id: `readers:${x.readerId}:specificity`, label: `${x.name}: ${x.atPrimaryCutoff.specificity.label.toLowerCase()}`, shown: showProportion(x.atPrimaryCutoff.specificity, r.alpha) });
    const stat = x.continuous ? (rd.comparison === 'icc-a1' ? x.continuous.icc : x.continuous.ccc) : x.ordinal!.weighted;
    const nAgree = x.continuous ? `${count(x.continuous.n, 'slide')} with both scores` : `${count(x.ordinal!.n, 'slide')} with both grades`;
    out.push({
      id: `readers:${x.readerId}:${rd.comparison}`,
      label: `${x.name}: ${MEASURE_WORDS[rd.comparison]} with the reference`,
      shown:
        stat.estimate === null
          ? { value: 'Not estimable', interval: stat.reason ?? 'Not estimable.', other: null, n: nAgree, unit: 'coefficient' }
          : { value: c3(stat.estimate), interval: bootText(stat.bootstrap, c3, false), other: null, n: nAgree, unit: 'coefficient' },
    });
    return out;
  });
  const ir = rd.interReader;
  const irName = ir.method === 'icc-a1' ? 'F-based, McGraw & Wong 1996' : 'Gwet’s linearised variance';
  const interReader: ScoredMeasure = {
    id: 'readers:inter-reader',
    label: ir.method === 'icc-a1' ? 'Between the readers: ICC(A,1)' : 'Between the readers: Fleiss’ kappa',
    shown:
      ir.estimate === null
        ? { value: 'Not estimable', interval: ir.note, other: null, n: `${count(ir.slides, 'slide')} every reader scored`, unit: 'coefficient' }
        : { value: c3(ir.estimate), interval: methodText(ir.interval, r.alpha, 'No interval.', irName), other: ir.note, n: `${count(ir.slides, 'slide')} every reader scored`, unit: 'coefficient' },
  };
  return {
    heading: 'Readers against the product',
    note: `The comparison was pre-specified in the plan: each difference is the product minus the mean of the ${count(rd.readers.length, 'reader')}, on the slides every one of them and the product scored, with an interval from resampling patients for the product and the readers together. It is reported with its interval; no test is made and no verdict is given.`,
    comparisons,
    readers,
    interReader,
  };
}
