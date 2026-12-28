/**
 * Wording of a scored endpoint's results for the results page (#288 E2, on
 * S3's page model). Agreement at the plan's primary cut-off comes first and
 * is labelled primary; the other cut-offs and the continuous scale
 * (Bland–Altman, Lin's CCC, ICC(A,1)), or an ordinal scale's confusion table
 * and kappa (#288 E3), follow, each labelled secondary. Every
 * number goes out as a {@link Shown}: its value and unit, its interval with
 * the method named, the other interval beside it, and its n.
 *
 * No verdict here: the page's only verdict is the plan's primary endpoint,
 * read at the primary cut-off by `format.ts`.
 *
 * Pure module.
 */
import { count } from '../ui/format';
import type { MethodInterval } from './detection';
import type { BootstrapInterval, StudyResults } from './engine';
import { ciLevel, fixed, noSpread, showProportion, type PageTable, type Shown } from './format';
import { predictivePage, type PagePredictive } from './format-predictive';
import { type ContinuousAgreementResult, type ContinuousStatistic, type CutoffResult, type KappaStatistic, type OrdinalAgreementResult, type ScoredProduct } from './scored';

export interface ScoredMeasure {
  id: string;
  label: string;
  shown: Shown;
}

export interface ScoredAnalysis {
  role: 'primary' | 'sensitivity-analysis';
  failureRule: 'intention-to-diagnose' | 'exclude';
  title: string;
  rule: string;
  measures: ScoredMeasure[];
  /** A cut-off's 2 × 2 table, reference down, product across; absent elsewhere. */
  table?: PageTable;
  /** PPV and NPV at this cut-off, in the study and at the plan's declared prevalences (#288 E10); absent when the plan declares none. */
  predictive?: PagePredictive;
}

export interface ScoredSection {
  /** `primary`: the plan's primary cut-off. Everything else is `secondary`. */
  role: 'primary' | 'secondary';
  id: string;
  heading: string;
  /** What the section's numbers are about, in a sentence or two; empty when the heading says it all. */
  note: string;
  /** An ordinal scale's confusion table (#288 E3): rows the reference's grade, columns the product's; absent elsewhere. */
  table?: { levels: string[]; counts: number[][]; caption: string };
  analyses: ScoredAnalysis[];
}

export interface PageScoredProduct {
  id: string;
  heading: string;
  failures: string;
  /** The primary cut-off first, then the other cut-offs, then the continuous scale. */
  sections: ScoredSection[];
}

const METHOD: Record<MethodInterval['method'], string> = {
  'student-t': 'Student t',
  'bland-altman-1999': 'Bland & Altman 1999',
  'fisher-z-lin': 'Fisher z, Lin’s SE',
  'garwood-exact-poisson': 'Garwood exact Poisson',
  'f-mcgraw-wong': 'F-based, McGraw & Wong 1996',
  'asymptotic-kappa': 'asymptotic, Fleiss, Cohen & Everitt 1969',
  'gwet-linearised': 'Gwet’s linearised variance',
  wilson: 'Wilson',
};

function bootText(b: BootstrapInterval, f: (v: number) => string): string {
  const name = b.resampled === 'patient' ? 'patient bootstrap' : 'slide bootstrap';
  if (!b.estimable || b.low === null || b.high === null) return `${name.charAt(0).toUpperCase()}${name.slice(1)} not estimable: ${b.reason ?? 'too few resamples could be used.'}`;
  return `${ciLevel(b.alpha)} CI ${f(b.low)} to ${f(b.high)} (${name}, B = ${b.B}, seed ${b.seed}${noSpread(b)})`;
}

function methodText(i: MethodInterval | null, alpha: number, f: (v: number) => string, why: string, extra = ''): string {
  if (!i || i.low === null || i.high === null) return why;
  return `${ciLevel(alpha)} CI ${f(i.low)} to ${f(i.high)} (${METHOD[i.method]}${extra})`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The engine's rule label without its heading ("Primary analysis, intention-to-diagnose: "). */
function ruleSentence(label: string): string {
  const i = label.indexOf(': ');
  return i < 0 ? '' : capital(label.slice(i + 2));
}

function titleOf(role: ScoredAnalysis['role'], rule: ScoredAnalysis['failureRule']): string {
  const what = rule === 'intention-to-diagnose' ? 'intention-to-diagnose' : 'slides with no product score left out';
  return `${role === 'primary' ? 'Primary analysis' : 'Sensitivity analysis'}: ${what}`;
}

function cutoffSection(c: CutoffResult, productId: string, alpha: number): ScoredSection {
  return {
    role: c.primary ? 'primary' : 'secondary',
    id: `cutoff-${c.index}`,
    heading: `${c.primary ? 'Primary' : 'Secondary'}: agreement at the ${c.text} cut-off (${c.upper} against ${c.lower})`,
    note: '',
    analyses: c.analyses.map((a) => {
      const id = (m: string) => `${productId}:cutoff-${c.index}:${a.failureRule}:${m}`;
      const t = a.table;
      return {
        role: a.role,
        failureRule: a.failureRule,
        title: titleOf(a.role, a.failureRule),
        rule: ruleSentence(a.label),
        table: {
          caption: `Slides by side of the ${c.text} cut-off: reference down, product across`,
          rows: [c.upper, c.lower],
          cols: [c.upper, c.lower],
          counts: [
            [t.upperUpper, t.upperLower],
            [t.lowerUpper, t.lowerLower],
          ],
        },
        measures: [
          { id: id('sensitivity'), label: a.sensitivity.label, shown: showProportion(a.sensitivity, alpha) },
          { id: id('specificity'), label: a.specificity.label, shown: showProportion(a.specificity, alpha) },
          { id: id('overall-agreement'), label: a.overallAgreement.label, shown: showProportion(a.overallAgreement, alpha) },
        ],
        ...(a.predictive ? { predictive: predictivePage(a.predictive, `${productId}:cutoff-${c.index}:${a.failureRule}`, alpha, ` at the ${c.text} cut-off`) } : {}),
      };
    }),
  };
}

function continuousSection(c: ContinuousAgreementResult, productId: string, alpha: number, several: boolean): ScoredSection {
  const log = c.differences.kind === 'log';
  const left = c.leftOut > 0 ? ` ${capital(count(c.leftOut, 'slide'))} with a reference score and no product score ${c.leftOut === 1 ? 'is' : 'are'} left out here.` : '';
  const how = log ? `Differences are log(score + ${c.differences.logOffset}), product − reference; the ratio is exp of the difference.` : `Differences are product − reference, in ${c.differenceUnit}.`;
  return {
    role: 'secondary',
    id: 'continuous',
    heading: 'Secondary: agreement on the continuous scale',
    note: `${how} Limits of agreement are the bias ± ${fixed(c.z, 2)} SD.${left} The ICC is ${c.icc.formText}`,
    analyses: [
      {
        role: 'primary',
        failureRule: 'exclude',
        title: 'Slides with both scores',
        rule: '',
        measures: continuousMeasures(c, `${productId}:continuous`, alpha, several, `${count(c.n, 'slide')} with both scores, from ${count(c.clusters, 'patient')}`),
      },
    ],
  };
}

/**
 * The Bland–Altman, CCC and ICC rows of a continuous agreement, ids
 * `<prefix>:bias` and so on, each with its n. Shared by a scored endpoint
 * (#288 E2) and the cell-class index (#288 E5). The cluster bootstrap is the
 * interval shown first, as at the cut-offs, and the analytic one (Student t,
 * Bland & Altman 1999, Fisher z, F-based) beside it: one order on the whole
 * page (UI test 2, finding 3).
 */
export function continuousMeasures(c: ContinuousAgreementResult, prefix: string, alpha: number, several: boolean, n: string): ScoredMeasure[] {
  const log = c.differences.kind === 'log';
  const d = (v: number) => fixed(v, log ? 3 : 2);
  const c3 = (v: number) => fixed(v, 3);
  const indep = several ? ', assumes independent slides' : '';
  const order = (analytic: string, boot: string) => ({ interval: boot, other: analytic });
  const diffShown = (s: ContinuousStatistic, why: string): Shown =>
    s.estimate === null
      ? { value: 'Not estimable', interval: s.reason ?? c.reason ?? why, other: null, n, unit: c.differenceUnit }
      : {
          value: `${d(s.estimate)} ${c.differenceUnit}${c.ratio ? ` (ratio ${fixed(Math.exp(s.estimate), 3)})` : ''}`,
          ...order(methodText(s.interval, alpha, d, s.reason ?? why, indep), bootText(s.bootstrap, d)),
          n,
          unit: c.differenceUnit,
        };
  const coef = (s: ContinuousStatistic, unit: string, why: string): Shown =>
    s.estimate === null
      ? { value: 'Not estimable', interval: s.reason ?? c.reason ?? why, other: null, n, unit }
      : {
          value: c3(s.estimate),
          ...order(methodText(s.interval, alpha, c3, s.reason ?? why, indep), bootText(s.bootstrap, c3)),
          n,
          unit,
        };
  const id = (m: string) => `${prefix}:${m}`;
  return [
    { id: id('bias'), label: 'Bias (product − reference)', shown: diffShown(c.bias, 'Not estimable.') },
    { id: id('loa-low'), label: 'Lower limit of agreement', shown: diffShown(c.loaLow, 'Not estimable.') },
    { id: id('loa-high'), label: 'Upper limit of agreement', shown: diffShown(c.loaHigh, 'Not estimable.') },
    { id: id('ccc'), label: 'Lin’s concordance (CCC)', shown: coef(c.ccc, 'concordance coefficient, −1 to 1', 'No Fisher-z interval.') },
    { id: id('icc'), label: 'ICC(A,1)', shown: coef(c.icc, 'intraclass correlation, absolute agreement', 'No F-based interval.') },
  ];
}

function ordinalSection(o: OrdinalAgreementResult, productId: string, alpha: number, several: boolean): ScoredSection {
  const n = `${count(o.n, 'slide')} with both grades, from ${count(o.clusters, 'patient')}`;
  const c3 = (v: number) => fixed(v, 3);
  const indep = several ? ', assumes independent slides' : '';
  const kappaShown = (k: KappaStatistic): Shown =>
    k.estimate === null
      ? { value: 'Not estimable', interval: k.reason ?? 'Not estimable.', other: null, n, unit: 'kappa, −1 to 1' }
      : {
          value: c3(k.estimate),
          interval: bootText(k.bootstrap, c3),
          other: methodText(k.interval, alpha, c3, k.reason ?? 'No asymptotic interval.', `${indep}${k.interval?.note?.includes('set to ±1') ? ', bounded at ±1' : ''}`),
          n,
          unit: 'kappa, −1 to 1',
        };
  const id = (m: string) => `${productId}:ordinal:${m}`;
  const w = o.weighted.weights === 'linear' ? 'linear' : 'quadratic';
  const weightWords =
    w === 'linear' ? 'linear weights (a disagreement of d levels out of k counts d / (k − 1))' : 'quadratic weights (a disagreement of d levels out of k counts (d / (k − 1))²)';
  const left = o.leftOut > 0 ? ` ${capital(count(o.leftOut, 'slide'))} with a reference grade and no product grade ${o.leftOut === 1 ? 'is' : 'are'} left out here.` : '';
  return {
    role: 'secondary',
    id: 'ordinal',
    heading: `Secondary: agreement over all levels (${o.levels.join(', ')})`,
    note: `Weighted kappa uses the plan’s ${weightWords}; unweighted kappa counts every disagreement the same.${left}`,
    table: { levels: [...o.levels], counts: o.table.map((r) => [...r]), caption: 'Slides by grade: reference down, product across' },
    analyses: [
      {
        role: 'primary',
        failureRule: 'exclude',
        title: 'Slides with both grades',
        rule: '',
        measures: [
          { id: id('exact-agreement'), label: o.exactAgreement.label, shown: showProportion(o.exactAgreement, alpha) },
          { id: id('weighted-kappa'), label: `Weighted kappa (${w})`, shown: kappaShown(o.weighted) },
          { id: id('kappa'), label: 'Kappa (unweighted)', shown: kappaShown(o.unweighted) },
        ],
      },
    ],
  };
}

/** The page blocks of a scored endpoint, one per product; empty for a yes/no plan. */
export function scoredPage(r: StudyResults): PageScoredProduct[] {
  const s = r.scored;
  if (!s) return [];
  return s.products.map((p: ScoredProduct) => ({
    id: `scored-${p.productId}`,
    heading: `${p.name}${p.version ? ` ${p.version}` : ''}: agreement with the reference scores`,
    failures: `No product score on ${count(p.failures, 'slide')} with a reference score.`,
    sections: [
      ...p.cutoffs.map((c) => cutoffSection(c, p.productId, r.alpha)),
      p.continuous
        ? continuousSection(p.continuous, p.productId, r.alpha, r.units.severalUnitsPerCluster)
        : ordinalSection(p.ordinal!, p.productId, r.alpha, r.units.severalUnitsPerCluster),
    ],
  }));
}
