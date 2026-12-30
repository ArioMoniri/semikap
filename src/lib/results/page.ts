/**
 * The results page of one locked version, as plain data (#258 slice S3): the
 * scope line, the verdict, every product's measures and every vendor pair's
 * tests, each number already worded by `format.ts`. The page renders this
 * model and nothing else, so a test can pin what the page shows for a
 * fixture (the e2e test reads the same model back from the screen).
 *
 * Pure module: no DOM, no storage.
 */
import type { AnalysisPlan } from '../plan/plan';
import { count, formatLocalMinute } from '../ui/format';
import type { AnalysisRole, FailureRule, ProductAnalysis, ResultUnit, StudyResults } from './engine';
import { detectionMeasures } from './format-detection';
import { readersPage, type PageReaders } from './format-readers';
import { regionPage, type PageRegionCheck } from './format-region';
import { cellClassPage, type PageCellClassProduct } from './format-cell-classes';
import { scoredPage, type PageScoredProduct } from './format-scored';
import { slideQcPage, type PageSlideQc } from './format-slide-qc';
import { predictivePage, type PagePredictive } from './format-predictive';
import { sideAt } from './scored';
import { showAuc, showDeltaAuc, showMcNemar, showProportion, toleranceText, verdictFor, type PageTable, type Shown, type Verdict } from './format';
import {
  caseMixCaution,
  caseMixHeading,
  caseMixNotes,
  caseMixPlanText,
  showCaseMixCrude,
  showCaseMixDifference,
  showCaseMixMantelHaenszel,
  showCaseMixStandardised,
  showCaseMixStratum,
} from './format-casemix';
import { groupName, showSubgroupDifference, showSubgroupGroup, subgroupRuleText, subgroupVerdict, type SubgroupVerdict } from './format-subgroup';

export interface PageMeasure {
  /** Stable id: `<product id>:<failure rule>:<metric>`, or `<a>-<b>:<failure rule>:<test>` for a pair. */
  id: string;
  label: string;
  shown: Shown;
}

export interface PageAnalysis {
  role: AnalysisRole;
  failureRule: FailureRule;
  /** "Primary analysis: intention-to-diagnose", "Sensitivity analysis: exams with no output left out". */
  title: string;
  /** What the rule does, in a sentence; empty when the title says it all. */
  rule: string;
  measures: PageMeasure[];
  /** The product's 2 × 2 table, reference down, product across (UI test 2, finding 16); absent without a threshold. */
  table?: PageTable;
  /** PPV and NPV in the study and at the plan's declared prevalences (#288 E10); absent when the plan declares none. */
  predictive?: PagePredictive;
}

export interface PageProduct {
  id: string;
  heading: string;
  threshold: string;
  failures: string;
  analyses: PageAnalysis[];
}

export interface PagePair {
  id: string;
  heading: string;
  analyses: (PageAnalysis & { units: string })[];
}

/** The plan's pre-specified subgroup comparison (#258 S4): its rule, its verdict and its numbers. */
export interface PageSubgroup {
  heading: string;
  /** The plan's rule, verbatim, one line per step. */
  rule: string[];
  verdict: SubgroupVerdict;
  analyses: PageAnalysis[];
}

/** The plan's site case-mix standardisation (#258 S5): the plan in words, the caution, the stratum rows first. */
export interface PageCaseMix {
  heading: string;
  /** The plan's standardisation in words, verbatim. */
  plan: string[];
  /** The fixed line that standardisation does not fix a product failing in one stratum. */
  caution: string;
  /** Per analysis: the stratum rows, then crude and standardised per site, then the comparison; and what was left out or not estimable, named. */
  analyses: (PageAnalysis & { notes: string[] })[];
}

export interface PageVersion {
  version: number;
  primary: boolean;
  label: string;
  banner: string | null;
  scope: string;
  endpoint: string;
  verdict: Verdict;
  intervalNote: string;
  products: PageProduct[];
  pairs: PagePair[];
  /** Finding-level detection metrics on slides (#258 H1), per product with findings; empty without a detection plan. */
  detection: PageProduct[];
  /**
   * A scored endpoint on a continuous scale (#288 E2), per product: agreement
   * at the primary cut-off (primary), then the other cut-offs and the
   * continuous scale (secondary). Empty for a yes/no plan.
   */
  scored: PageScoredProduct[];
  /** Did scoring stay inside the locked region? (#288 E6) Shown above the scored results; null for a yes/no plan. */
  regionCheck: PageRegionCheck | null;
  /** Readers against the product (#288 E4), after the scored results; null when the plan compares no readers. */
  readers: PageReaders | null;
  /**
   * The slide-QC block (#288 E7): the QC product's flags against the QC
   * reference, and the primary endpoint with and without the slides the
   * reference flags. Null when the plan evaluates no slide-QC product.
   */
  slideQc: PageSlideQc | null;
  /**
   * By cell class (#288 E5), per product with cell points: the plan's primary
   * part first, then the others, labelled secondary. The key is absent when
   * the plan has no cell classes.
   */
  cellClasses?: PageCellClassProduct[];
  /** The plan's matching rule in words; null when the plan matches no findings. */
  tolerance: string | null;
  /** The plan's pre-specified subgroup; null when the plan declares none (no other subgroup gets a verdict). */
  subgroup: PageSubgroup | null;
  /** The plan's site case-mix standardisation; null when the plan declares none. */
  caseMix: PageCaseMix | null;
  /** Endpoints in the plan that this version of TAMIAS does not compute, with why. */
  notComputed: string[];
  hashes: { label: string; value: string }[];
}

const plural = (u: ResultUnit) => `${u}s`;

function metricWords(metric: string, u: ResultUnit): string {
  const words: Record<string, string> = {
    sensitivity: 'sensitivity',
    specificity: 'specificity',
    'false-alarm-rate': `false alarms per negative ${u}`,
    'false-alarms-per-100': `false alarms per 100 ${plural(u)}`,
    auc: 'AUC',
    'finding-sensitivity': 'finding-level sensitivity',
    'false-findings-per-unit': `false findings per ${u}`,
  };
  return words[metric] ?? metric;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A product's 2 × 2 table: reference down, the product's call across (UI test 2, finding 16). */
function twoByTwo(t: NonNullable<ProductAnalysis['table']>, u: ResultUnit): PageTable {
  return {
    caption: `${capital(plural(u))} by reference and product call: reference down, product across`,
    rows: ['Positive', 'Negative'],
    cols: ['Positive', 'Negative'],
    counts: [
      [t.tp, t.fn],
      [t.fp, t.tn],
    ],
  };
}

const RULE_WORDS = { max: 'highest slide score', mean: 'mean slide score', 'any-positive': 'any positive slide' } as const;

/** The engine's rule label without the heading the title already says ("Primary analysis, intention-to-diagnose: "). */
function ruleSentence(label: string): string {
  const i = label.indexOf(': ');
  return i < 0 ? '' : capital(label.slice(i + 2));
}

function analysisTitle(role: AnalysisRole, rule: FailureRule, unit: ResultUnit): string {
  const what = rule === 'intention-to-diagnose' ? 'intention-to-diagnose' : `${plural(unit)} with no output left out`;
  return `${role === 'primary' ? 'Primary analysis' : 'Sensitivity analysis'}: ${what}`;
}

/** The scope line every result carries (medical review §2): population, units, patients, sites, plan version and lock. */
function scopeLine(r: StudyResults, plan: AnalysisPlan, v: { version: number; of: number; lockedAt: string }): string {
  const u = r.unitLevel;
  const n = r.units;
  const combined = r.aggregation
    ? `${count(r.aggregation.slides, 'slide')} combined into ${count(n.total, u)} by the ${RULE_WORDS[r.aggregation.rule]}; `
    : `${count(n.total, u)}; `;
  const left = n.noReference > 0 ? `; ${n.noReference} left out with no usable reference` : '';
  const primaryCut = r.scored?.products[0]?.cutoffs[0];
  const split = primaryCut
    ? `${n.positive} ${sideAt(primaryCut.upper)} and ${n.negative} ${sideAt(primaryCut.lower)} by the reference`
    : `${n.positive} reference-positive, ${n.negative} reference-negative`;
  return (
    `${plan.population.description.trim()}, at ${plan.population.sites.join(', ')}. ` +
    `${combined}${n.withReference} with a usable reference, from ${count(n.clusters, 'patient')} ` +
    `(${split})${left}. ` +
    `Plan version ${v.version} of ${v.of}, locked ${formatLocalMinute(v.lockedAt)}, lock hash ${r.lockSha256.slice(0, 16)}.`
  );
}

function productMeasures(a: ProductAnalysis, productId: string, alpha: number): PageMeasure[] {
  const out: PageMeasure[] = [];
  const id = (m: string) => `${productId}:${a.failureRule}:${m}`;
  for (const m of [a.sensitivity, a.specificity, a.falseAlarmRate, a.falseAlarmsPer100]) {
    if (m) out.push({ id: id(m.metric), label: m.label, shown: showProportion(m, alpha) });
  }
  if (a.auc) out.push({ id: id('auc'), label: 'AUC', shown: showAuc(a.auc, alpha) });
  return out;
}

/** The page model of one version's results. `status` is the version's line in `resultsView` (gate.ts). */
export function pageVersion(
  r: StudyResults,
  plan: AnalysisPlan,
  status: { version: number; primary: boolean; label: string; banner: string | null; verdictAllowed: boolean; lockedAt: string },
  of: number,
): PageVersion {
  const u = r.unitLevel;
  const names = new Map(plan.products.map((p) => [p.id, p.name]));
  const name = (id: string) => names.get(id) ?? id;
  // With slide QC (#288 E7) the verdict is read from the view the plan names primary.
  const qcPrimary = r.slideQc?.mainEndpoint.views.find((v) => v.primary) ?? null;
  const primaryEndpoint = qcPrimary ? qcPrimary.endpoint : r.endpoints.find((e) => e.primary)!;
  const primaryMeasure: Parameters<typeof verdictFor>[0] = primaryEndpoint
    ? primaryEndpoint.analyses.find((a) => a.role === 'primary')!.measure
    : { kind: 'not-computed', metric: plan.endpoints.primary.metric, reason: qcPrimary?.reason ?? 'Not computed.' };
  const verdict = verdictFor(primaryMeasure, plan.endpoints.primary, { allowed: status.verdictAllowed, alpha: r.alpha });

  const products: PageProduct[] = r.products.map((p) => ({
    id: p.productId,
    heading: `${p.name}${p.version ? ` ${p.version}` : ''}`,
    threshold: p.threshold
      ? `Positive when the score is ${p.threshold.positiveWhen === 'score>threshold' ? 'above' : 'at or above'} ${p.threshold.value}.`
      : 'The plan gives this product no threshold, so no sensitivity or specificity.',
    failures: `No output on ${count(p.failures.positive, `reference-positive ${u}`)} and ${count(p.failures.negative, `reference-negative ${u}`)}.`,
    analyses: p.analyses.map((a) => ({
      role: a.role,
      failureRule: a.failureRule,
      title: analysisTitle(a.role, a.failureRule, u),
      rule: ruleSentence(a.label),
      ...(a.table ? { table: twoByTwo(a.table, u) } : {}),
      measures: productMeasures(a, p.productId, r.alpha),
      ...(a.predictive ? { predictive: predictivePage(a.predictive, `${p.productId}:${a.failureRule}`, r.alpha) } : {}),
    })),
  }));

  const pairs: PagePair[] = r.vendorPairs.map((pair) => {
    const ab = { a: name(pair.a), b: name(pair.b) };
    return {
      id: `${pair.a}-${pair.b}`,
      heading: `${ab.a} and ${ab.b}, paired on the same ${plural(u)}`,
      analyses: pair.analyses.map((a) => {
        const id = (t: string) => `${pair.a}-${pair.b}:${a.failureRule}:${t}`;
        const measures: PageMeasure[] = [];
        if (a.mcnemar?.positives) measures.push({ id: id('mcnemar-positives'), label: 'Sensitivity, paired', shown: showMcNemar(a.mcnemar.positives, r.alpha, u, ab) });
        if (a.mcnemar?.negatives) measures.push({ id: id('mcnemar-negatives'), label: 'Specificity, paired', shown: showMcNemar(a.mcnemar.negatives, r.alpha, u, ab) });
        if (a.auc) measures.push({ id: id('delta-auc'), label: `AUC difference (${ab.a} − ${ab.b})`, shown: showDeltaAuc(a.auc, r.alpha, u) });
        return {
          role: a.role,
          failureRule: a.failureRule,
          title: analysisTitle(a.role, a.failureRule, u),
          rule: ruleSentence(a.label),
          units: `${count(a.units, u)} in the comparison.`,
          measures,
        };
      }),
    };
  });

  const detection: PageProduct[] = (r.detection?.products ?? []).map((p) => ({
    id: `detection-${p.productId}`,
    heading: `${p.name}${p.version ? ` ${p.version}` : ''}: detection metrics`,
    threshold: p.operatingPoint
      ? `Findings kept when the score is ${p.operatingPoint.positiveWhen === 'score>threshold' ? 'above' : 'at or above'} ${p.operatingPoint.threshold}; the FROC uses every finding.`
      : 'The plan gives this product no threshold, so every finding is kept.',
    failures: p.reason ?? `No output on ${count(p.failedSlides, 'slide')} with a usable reference.`,
    analyses: p.analyses.map((a) => ({
      role: a.role,
      failureRule: a.failureRule,
      title: analysisTitle(a.role, a.failureRule, 'slide'),
      rule: ruleSentence(a.label),
      measures: detectionMeasures(a, p.productId, r.alpha),
    })),
  }));

  let subgroup: PageSubgroup | null = null;
  const sg = r.subgroup;
  if (sg) {
    const a = groupName(sg.field, sg.groupA);
    const b = groupName(sg.field, sg.groupB);
    const measure = sg.metric === 'sensitivity' ? 'Sensitivity' : 'Specificity';
    subgroup = {
      heading: `Pre-specified subgroup: ${sg.metric} of ${name(sg.productId)}, ${b} compared with ${a}`,
      rule: subgroupRuleText(
        { field: sg.field, groupA: sg.groupA, groupB: sg.groupB, metric: sg.metric, productId: sg.productId, margin: sg.margin, verdictRule: sg.verdictRule, interval: sg.interval, minN: sg.minN },
        { product: name(sg.productId), alpha: r.alpha, unit: u, resampled: r.bootstrap.cluster },
      ),
      verdict: subgroupVerdict(sg, { allowed: status.verdictAllowed, alpha: r.alpha }),
      analyses: sg.analyses.map((x) => {
        const id = (m: string) => `subgroup:${x.failureRule}:${m}`;
        return {
          role: x.role,
          failureRule: x.failureRule,
          title: analysisTitle(x.role, x.failureRule, u),
          rule: [
            ruleSentence(x.label),
            x.otherUnits > 0 ? `${count(x.otherUnits, u)} in neither group left out.` : '',
            x.difference.newcombe.note ? `Newcombe ${x.difference.newcombe.note.charAt(0).toLowerCase()}${x.difference.newcombe.note.slice(1)}` : '',
          ]
            .filter(Boolean)
            .join(' '),
          measures: [
            { id: id('group-b'), label: `${measure}, ${b}`, shown: showSubgroupGroup(sg, x.groupB, r.alpha) },
            { id: id('group-a'), label: `${measure}, ${a}`, shown: showSubgroupGroup(sg, x.groupA, r.alpha) },
            { id: id('difference'), label: `Difference, ${b} \u2212 ${a}`, shown: showSubgroupDifference(sg, x, r.alpha) },
          ],
        };
      }),
    };
  }

  const cut = r.scored?.products[0]?.cutoffs[0];
  const atCut = cut ? ` at the ${cut.text} cut-off` : '';

  let caseMix: PageCaseMix | null = null;
  const cm = r.caseMix;
  if (cm && plan.caseMix) {
    const measure = cm.metric === 'sensitivity' ? 'Sensitivity' : 'Specificity';
    const site = (v: string) => `${cm.siteField} = ${v}`;
    caseMix = {
      heading: caseMixHeading(cm, name(cm.productId)),
      plan: caseMixPlanText(plan.caseMix, { product: name(cm.productId), alpha: r.alpha, unit: u, resampled: r.bootstrap.cluster }),
      caution: caseMixCaution(cm),
      analyses: cm.analyses.map((x) => {
        const id = (m: string) => `casemix:${x.failureRule}:${m}`;
        const measures: PageMeasure[] = [];
        for (const s of x.sites)
          x.strata.forEach((st, k) =>
            measures.push({ id: id(`${s.site}:stratum:${st.values.map(encodeURIComponent).join('|')}`), label: `${measure}, ${site(s.site)}, ${st.label}`, shown: showCaseMixStratum(cm, x, s, k, r.alpha) }),
          );
        for (const s of x.sites) {
          measures.push({ id: id(`${s.site}:crude`), label: `Crude ${measure.toLowerCase()}, ${site(s.site)}`, shown: showCaseMixCrude(cm, s, r.alpha) });
          if (s.standardised)
            measures.push({ id: id(`${s.site}:standardised`), label: `Standardised ${measure.toLowerCase()}, ${site(s.site)}`, shown: showCaseMixStandardised(cm, x, s, r.alpha) });
        }
        if (x.difference) {
          const d = x.difference;
          measures.push({ id: id('difference'), label: `Difference of standardised ${measure.toLowerCase()}, ${site(d.a)} \u2212 ${site(d.b)}`, shown: showCaseMixDifference(cm, x, r.alpha) });
          if (x.mantelHaenszel)
            measures.push({ id: id('mantel-haenszel'), label: `Cross-check: Mantel-Haenszel risk difference, ${site(d.a)} \u2212 ${site(d.b)}`, shown: showCaseMixMantelHaenszel(cm, x, r.alpha) });
        }
        return { role: x.role, failureRule: x.failureRule, title: analysisTitle(x.role, x.failureRule, u), rule: ruleSentence(x.label), measures, notes: caseMixNotes(cm, x) };
      }),
    };
  }

  const cellClasses = cellClassPage(r);

  const notComputed = r.endpoints.flatMap((e) => {
    const m = e.analyses[0]!.measure;
    return m.kind === 'not-computed' ? [`${capital(metricWords(e.metric, u))} of ${name(e.productId)}: ${m.reason}`] : [];
  });

  return {
    version: status.version,
    primary: status.primary,
    label: status.label,
    banner: status.banner,
    scope: scopeLine(r, plan, { version: status.version, of, lockedAt: status.lockedAt }),
    endpoint: `Primary endpoint: ${metricWords(plan.endpoints.primary.metric, u)}${atCut} of ${name(plan.endpoints.primary.productId)}, ${analysisTitle('primary', plan.failureHandling.primary, u).replace(/^Primary analysis: /, '')}${qcPrimary?.view === 'without-flagged' ? ', on the slides the QC reference does not flag' : ''}.`,
    verdict,
    intervalNote: r.intervalNote,
    products,
    pairs,
    detection,
    scored: scoredPage(r),
    regionCheck: r.scored ? regionPage(r.scored.regionCheck) : null,
    readers: readersPage(r),
    slideQc: r.slideQc
      ? slideQcPage(r.slideQc, r.alpha, {
          names: new Map((r.scored?.products ?? []).map((p) => [p.productId, p.name])),
          cutText: r.scored?.products[0] ? ` at the ${r.scored.products[0].cutoffs[0]!.text} cut-off` : '',
        })
      : null,
    ...(cellClasses.length > 0 ? { cellClasses } : {}),
    subgroup,
    caseMix,
    tolerance: plan.matching ? toleranceText(plan.matching) : null,
    notComputed,
    hashes: [
      { label: 'Lock hash', value: r.lockSha256 },
      { label: 'Plan hash', value: r.planSha256 },
      { label: 'Data fingerprint', value: r.dataSha256 },
    ],
  };
}
