/**
 * Wording of the results by cell class (#288 E5) for the results page: per
 * product with cell classes, three sections in the order the plan gives
 * (`detection.cellClasses.primary` first, labelled primary; the others
 * labelled secondary):
 * - the index agreement: Bland–Altman in percentage points, Lin's CCC and
 *   ICC(A,1) of the per-slide index, product against reference;
 * - the class agreement of the matched cells, with their 3 × 3 table;
 * - the detection by class: sensitivity, PPV and false positives per area
 *   (or per slide) for positive, negative and excluded cells, under each
 *   failure rule.
 * Every number goes out as a {@link Shown}: its value and unit, the cluster
 * bootstrap first, the Wilson, analytic or Garwood interval beside it with
 * its method named, and its n.
 *
 * No verdict here: the page's only verdict is the plan's primary endpoint.
 * Pure module.
 */
import { cellClassWords } from '../plan/cell-classes';
import { count } from '../ui/format';
import type { CellClassResults, CellProportion } from './cell-classes';
import type { DetectionAnalysis, DetectionProduct } from './detection';
import type { BootstrapInterval, StudyResults } from './engine';
import { ciLevel, fixed, noSpread, type Shown } from './format';
import { showDetectionRate } from './format-detection';
import { continuousMeasures, type ScoredAnalysis, type ScoredSection } from './format-scored';

export interface PageCellClassProduct {
  id: string;
  heading: string;
  /** The plan's class rule in words. */
  plan: string[];
  failures: string;
  /** The plan's primary part first, labelled primary; the others secondary. */
  sections: ScoredSection[];
}

const CLASS_NAMES = ['Positive', 'Negative', 'Excluded'];

const pct = (v: number) => `${fixed(v * 100, 1)}%`;

function bootText(b: BootstrapInterval, f: (v: number) => string): string {
  const name = b.resampled === 'patient' ? 'patient bootstrap' : 'slide bootstrap';
  if (!b.estimable || b.low === null || b.high === null) return `${name.charAt(0).toUpperCase()}${name.slice(1)} not estimable: ${b.reason ?? 'too few resamples could be used.'}`;
  return `${ciLevel(b.alpha)} CI ${f(b.low)} to ${f(b.high)} (${name}, B = ${b.B}, seed ${b.seed}${noSpread(b)})`;
}

/** A proportion of cells or of pairs: the bootstrap first, Wilson beside it (which assumes independent cells). */
function showCells(m: CellProportion, alpha: number, slides: string): Shown {
  const n = `${m.numerator} of ${m.denominator} ${m.denominatorLabel}, ${slides}`;
  const unit = m.metric === 'class-agreement' ? 'matched cell pair' : 'cell';
  if (m.estimate === null) return { value: 'Not estimable', interval: m.reason ?? 'Not estimable.', other: null, n, unit };
  const w = m.wilson;
  const wilson = w.low === null || w.high === null ? 'No Wilson interval.' : `${ciLevel(alpha)} CI ${pct(w.low)} to ${pct(w.high)} (Wilson, assumes independent cells)`;
  return { value: pct(m.estimate), interval: bootText(m.bootstrap, pct), other: wilson, n, unit };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The engine's rule label without its heading. */
function ruleSentence(label: string): string {
  const i = label.indexOf(', ');
  return i < 0 ? '' : capital(label.slice(i + 2));
}

function titleOf(a: DetectionAnalysis): string {
  const what = a.failureRule === 'intention-to-diagnose' ? 'intention-to-diagnose' : 'slides with no output left out';
  return `${a.role === 'primary' ? 'Primary analysis' : 'Sensitivity analysis'}: ${what}`;
}

function indexSection(c: CellClassResults, pid: string, alpha: number, several: boolean, role: ScoredSection['role']): ScoredSection {
  const i = c.index;
  const a = i.agreement;
  const left = [
    i.noReferenceIndex > 0 ? `${count(i.noReferenceIndex, 'slide')} with no positive or negative reference cell` : '',
    i.noProductOutput > 0 ? `${count(i.noProductOutput, 'slide')} with no output from the product` : '',
    i.noProductIndex > 0 ? `${count(i.noProductIndex, 'slide')} with no positive or negative product cell` : '',
  ].filter(Boolean);
  return {
    role,
    id: 'cells-index',
    heading: `${role === 'primary' ? 'Primary' : 'Secondary'}: agreement of the index (positive cells of positive and negative cells, %)`,
    note: `The index of a slide is its positive cells over its positive and negative cells, in percent, from the reference’s cells and from the product’s; excluded cells are left out. Differences are product − reference, in percentage points. Limits of agreement are the bias ± ${fixed(a.z, 2)} SD.${left.length > 0 ? ` Left out here: ${left.join('; ')}.` : ''} The ICC is ${a.icc.formText}`,
    analyses: [
      {
        role: 'primary',
        failureRule: 'exclude',
        title: 'Slides with both indices',
        rule: '',
        measures: continuousMeasures(a, `${pid}:cells:index`, alpha, several, `${count(a.n, 'slide')} with both indices, from ${count(a.clusters, 'patient')}`, true),
      },
    ],
  };
}

function agreementSection(c: CellClassResults, pid: string, alpha: number, role: ScoredSection['role']): ScoredSection {
  const slides = `on ${count(c.slides, 'slide')} from ${count(c.clusters, 'patient')}`;
  const blind = c.classAgreement !== null;
  return {
    role,
    id: 'cells-class-agreement',
    heading: `${role === 'primary' ? 'Primary' : 'Secondary'}: class agreement of the matched cells`,
    note: blind
      ? 'Cells are matched by position only; of each matched pair, the reference cell’s class is read down and the product cell’s across.'
      : (c.classAgreementReason ?? ''),
    table: { levels: [...CLASS_NAMES], counts: c.confusion.counts.map((r) => [...r]), caption: `Matched cell pairs by class (${c.confusion.pairs}): reference down, product across` },
    analyses: blind
      ? [
          {
            role: 'primary',
            failureRule: 'exclude',
            title: 'Matched cell pairs',
            rule: '',
            measures: [{ id: `${pid}:cells:class-agreement`, label: c.classAgreement!.label, shown: showCells(c.classAgreement!, alpha, slides) }],
          },
        ]
      : [],
  };
}

function detectionSection(analyses: readonly DetectionAnalysis[], pid: string, alpha: number, role: ScoredSection['role']): ScoredSection {
  return {
    role,
    id: 'cells-detection',
    heading: `${role === 'primary' ? 'Primary' : 'Secondary'}: detection by cell class`,
    note: 'Sensitivity: reference cells of the class that are matched. PPV: product cells of the class that are matched, of its true and false positives (duplicates the plan ignores are neither). False positives: product cells of the class that match no reference cell.',
    analyses: analyses.map((a): ScoredAnalysis => {
      const c = a.classes!;
      const slides = `on ${count(c.slides, 'slide')} from ${count(c.clusters, 'patient')}`;
      const id = (k: number, m: string) => `${pid}:cells:${a.failureRule}:${['positive', 'negative', 'excluded'][k]}:${m}`;
      return {
        role: a.role,
        failureRule: a.failureRule,
        title: titleOf(a),
        rule: ruleSentence(a.label),
        measures: c.byClass.flatMap((b, k) => [
          { id: id(k, 'sensitivity'), label: b.sensitivity.label, shown: showCells(b.sensitivity, alpha, slides) },
          { id: id(k, 'ppv'), label: b.ppv.label, shown: showCells(b.ppv, alpha, slides) },
          { id: id(k, 'false-positives'), label: b.falsePositives.label, shown: showDetectionRate(b.falsePositives, alpha) },
        ]),
      };
    }),
  };
}

function productBlock(p: DetectionProduct, alpha: number, several: boolean): PageCellClassProduct | null {
  const first = p.analyses[0];
  const c = first?.classes;
  if (!first || !c) return null;
  const parts: Record<CellClassResults['primary'], (role: ScoredSection['role']) => ScoredSection> = {
    'index-agreement': (role) => indexSection(c, p.productId, alpha, several, role),
    'class-agreement': (role) => agreementSection(c, p.productId, alpha, role),
    'detection-by-class': (role) => detectionSection(p.analyses, p.productId, alpha, role),
  };
  const order: CellClassResults['primary'][] = ['index-agreement', 'class-agreement', 'detection-by-class'];
  return {
    id: `cells-${p.productId}`,
    heading: `${p.name}${p.version ? ` ${p.version}` : ''}: by cell class`,
    plan: cellClassWords({ property: c.property, values: c.values, matching: c.matching, index: c.index.rule, primary: c.primary }),
    failures: `No output on ${count(p.failedSlides, 'slide')} with a usable reference.`,
    sections: [c.primary, ...order.filter((k) => k !== c.primary)].map((k) => parts[k](k === c.primary ? 'primary' : 'secondary')),
  };
}

const PART_WORDS: Record<CellClassResults['primary'], string> = {
  'index-agreement': 'agreement of the index',
  'class-agreement': 'class agreement of the matched cells',
  'detection-by-class': 'detection by cell class',
};

/**
 * The measures of the plan's primary part by cell class, ids under `prefix`:
 * for the slide-QC views (#288 E7), which give it on every slide and without
 * the slides the QC reference flags.
 */
export function cellPrimaryMeasures(c: CellClassResults, prefix: string, alpha: number, several: boolean): { part: string; measures: { id: string; label: string; shown: Shown }[] } {
  const slides = `on ${count(c.slides, 'slide')} from ${count(c.clusters, 'patient')}`;
  const part = PART_WORDS[c.primary];
  if (c.primary === 'index-agreement') {
    const a = c.index.agreement;
    return { part, measures: continuousMeasures(a, `${prefix}:index`, alpha, several, `${count(a.n, 'slide')} with both indices, from ${count(a.clusters, 'patient')}`, true) };
  }
  if (c.primary === 'class-agreement') {
    return { part, measures: c.classAgreement ? [{ id: `${prefix}:class-agreement`, label: c.classAgreement.label, shown: showCells(c.classAgreement, alpha, slides) }] : [] };
  }
  return {
    part,
    measures: c.byClass.flatMap((b, k) => {
      const id = (m: string) => `${prefix}:${['positive', 'negative', 'excluded'][k]}:${m}`;
      return [
        { id: id('sensitivity'), label: b.sensitivity.label, shown: showCells(b.sensitivity, alpha, slides) },
        { id: id('ppv'), label: b.ppv.label, shown: showCells(b.ppv, alpha, slides) },
        { id: id('false-positives'), label: b.falsePositives.label, shown: showDetectionRate(b.falsePositives, alpha) },
      ];
    }),
  };
}

/** The "By cell class" blocks, one per product with findings; empty when the plan has no cell classes. */
export function cellClassPage(r: StudyResults): PageCellClassProduct[] {
  return (r.detection?.products ?? []).flatMap((p) => {
    const b = productBlock(p, r.alpha, r.units.severalUnitsPerCluster);
    return b ? [b] : [];
  });
}
