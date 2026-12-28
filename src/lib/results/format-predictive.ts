/**
 * Wording of PPV and NPV for the results page (#288 E10): the study's own
 * PPV and NPV first, then, labelled secondary, the values at each
 * prevalence declared in the plan, with the plain statement that those
 * prevalences come from the plan and are not estimated from the study. Every
 * number goes out as a {@link Shown}: its value, its primary interval with
 * the method named, the other interval and its n.
 *
 * Pure module.
 */
import { count, ofCount } from '../ui/format';
import type { BootstrapInterval, ResultUnit } from './engine';
import { ciLevel, fixed, noSpread, showProportion, type Shown } from './format';
import type { DeclaredPredictiveValue, DeclaredPrevalenceResult, LogitInterval, PredictiveValues } from './predictive';

export interface PredictiveMeasure {
  id: string;
  label: string;
  shown: Shown;
}

/** PPV and NPV of one analysis, as the page shows them. */
export interface PagePredictive {
  /** The analysis's measure-id prefix, for example `A:intention-to-diagnose`. */
  id: string;
  heading: string;
  /** The study's prevalence, and that its own PPV and NPV hold at it only. */
  studyNote: string;
  study: PredictiveMeasure[];
  /** "Secondary: PPV and NPV at prevalences declared in the plan". */
  declaredHeading: string;
  /** That the prevalences were declared in the plan, not estimated from the study, and how the values and intervals are made. */
  declaredNote: string;
  /** One line per declared prevalence: its label, value and source, from the plan. */
  sources: string[];
  declared: PredictiveMeasure[];
}

const plural = (u: ResultUnit) => `${u}s`;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Percent with one decimal, or more when one would round a value that is not
 * 0 or 1 to 0.0% or 100.0% (an NPV of 99.97% at a low prevalence), up to 4.
 */
function percentDigits(values: readonly (number | null)[]): number {
  for (let d = 1; d < 4; d++) {
    const ok = values.every((v) => {
      if (v === null || v <= 0 || v >= 1) return true;
      const t = Number((v * 100).toFixed(d));
      return t !== 0 && t !== 100;
    });
    if (ok) return d;
  }
  return 4;
}

const pct = (v: number, d: number) => `${fixed(v * 100, d)}%`;

/** A declared prevalence in words, as precise as it was declared: "0.5%", "8%", "0.25%". */
export function prevalenceText(p: number): string {
  const v = Number((p * 100).toPrecision(6));
  return `${v}%`;
}

function bootName(b: BootstrapInterval, unit: ResultUnit): string {
  return `${b.resampled === 'patient' ? 'patient' : unit} bootstrap`;
}

function bootText(b: BootstrapInterval, unit: ResultUnit, alpha: number, d: number): string {
  if (!b.estimable || b.low === null || b.high === null) return `${capital(bootName(b, unit))} not estimable: ${b.reason ?? 'too few resamples could be used.'}`;
  return `${ciLevel(alpha)} CI ${pct(b.low, d)} to ${pct(b.high, d)} (${bootName(b, unit)} of sensitivity and specificity, transformed${noSpread(b)})`;
}

function logitText(l: LogitInterval, unit: ResultUnit, alpha: number, d: number): string {
  if (l.low === null || l.high === null) return 'Logit interval not estimable: needs reference-positive and reference-negative units.';
  const name = l.method === 'adjusted-logit' ? 'adjusted logit, Mercaldo, Lau & Zhou 2007, as a count in the table is 0' : 'logit, Mercaldo, Lau & Zhou 2007';
  return `${ciLevel(alpha)} CI ${pct(l.low, d)} to ${pct(l.high, d)} (${name}${l.note ? `; assumes independent ${plural(unit)}` : ''})`;
}

function declaredShown(v: DeclaredPredictiveValue, pv: PredictiveValues, alpha: number): Shown {
  const se = pv.sensitivity;
  const sp = pv.specificity;
  const n = `Sensitivity ${ofCount(se.numerator, se.denominator, se.denominatorLabel)}; specificity ${ofCount(sp.numerator, sp.denominator, sp.denominatorLabel)}`;
  if (v.estimate === null) return { value: 'Not estimable', interval: v.reason ?? 'Not estimable.', other: null, n, unit: pv.unit };
  const d = percentDigits([v.estimate, v.bootstrap.low, v.bootstrap.high, v.logit.low, v.logit.high]);
  return {
    value: pct(v.estimate, d),
    interval: bootText(v.bootstrap, pv.unit, alpha, d),
    other: logitText(v.logit, pv.unit, alpha, d),
    n,
    unit: pv.unit,
  };
}

/** The page block of one analysis's PPV and NPV; `id` is the analysis's measure-id prefix, for example `A:intention-to-diagnose`. */
export function predictivePage(pv: PredictiveValues, id: string, alpha: number, at = ''): PagePredictive {
  const sp = pv.studyPrevalence;
  const studyNote =
    sp.estimate === null
      ? 'No units in this analysis, so no prevalence in this study.'
      : `In this study ${sp.numerator} of ${count(sp.denominator, pv.unit)} ${sp.numerator === 1 ? 'is' : 'are'} ${pv.positiveIs}, a prevalence of ${pct(sp.estimate, percentDigits([sp.estimate]))}. The study’s own PPV and NPV hold at that prevalence only.`;
  const declared = pv.declared.flatMap((d: DeclaredPrevalenceResult) => {
    const p = prevalenceText(d.prevalence);
    return [
      { id: `${id}:ppv:declared-${d.index}`, label: `PPV at ${p} (${d.label})`, shown: declaredShown(d.ppv, pv, alpha) },
      { id: `${id}:npv:declared-${d.index}`, label: `NPV at ${p} (${d.label})`, shown: declaredShown(d.npv, pv, alpha) },
    ];
  });
  return {
    id,
    heading: `Predictive values${at}`,
    studyNote,
    study: [
      { id: `${id}:ppv`, label: pv.ppv.label, shown: showProportion(pv.ppv, alpha) },
      { id: `${id}:npv`, label: pv.npv.label, shown: showProportion(pv.npv, alpha) },
    ],
    declaredHeading: 'Secondary: PPV and NPV at prevalences declared in the plan',
    declaredNote:
      'These prevalences were declared in the plan before the lock; they are not estimated from this study. ' +
      'Each value comes from this study’s sensitivity (Se) and specificity (Sp) at the prevalence p: ' +
      'PPV = Se·p / (Se·p + (1 − Sp)(1 − p)), NPV = Sp(1 − p) / (Sp(1 − p) + (1 − Se)·p). ' +
      'The first interval is the bootstrap, each resample’s sensitivity and specificity put through the same formula; ' +
      'the second is the logit interval of Mercaldo, Lau & Zhou (2007).',
    sources: pv.declared.map((d) => `${d.label}, ${prevalenceText(d.prevalence)}: ${d.source.trim()}`),
    declared,
  };
}
