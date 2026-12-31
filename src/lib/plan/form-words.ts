/**
 * The plan form's words for a plan problem (UI test round 2, finding 4).
 *
 * The plan's validator states a problem by the schema's path and in stored
 * units ("prevalences[0].value must be below 1"), which is right for a plan
 * file or an import, but not for someone typing in the form, where the
 * prevalence is in percent and the box is called "Prevalence 1 in percent".
 * {@link formWords} rewords the problems of the fields the form shows, by
 * the form's label and the unit typed there, and gives null for any other
 * problem, which the lock checklist then passes through as the validator
 * states it. The validator's own messages are unchanged.
 */
import type { AnalysisPlan, EndpointMetric } from './plan';

/** The scale a target is typed in: percent for sensitivity and specificity, as stored otherwise. */
export function targetScale(metric: EndpointMetric, unit = 'exam'): { label: string; factor: number } {
  if (metric === 'sensitivity' || metric === 'specificity') return { label: 'Target in percent (optional)', factor: 100 };
  if (metric === 'false-alarms-per-100') return { label: `Target, false alarms per 100 ${unit}s at most (optional)`, factor: 1 };
  if (metric === 'auc') return { label: 'Target AUC (optional)', factor: 1 };
  return { label: 'Target (optional)', factor: 1 };
}

/** The unit the plan counts: a slide, or the case or patient its slides are combined into; an exam in radiology. */
export function countedUnitWord(plan: Pick<AnalysisPlan, 'unitLevel' | 'aggregation'>): 'exam' | 'slide' | 'case' | 'patient' {
  return plan.aggregation ? plan.aggregation.to : plan.unitLevel;
}

/**
 * The primary endpoints the plan form offers (UI re-check N2), in the plan's
 * counted unit: a scored plan only sensitivity and specificity, read at its
 * primary cut-off, as `validatePlan` allows; a yes/no plan also the false
 * alarms per 100 and the AUC. The plan's own metric is always offered, so
 * the select shows what the plan holds.
 */
export function endpointChoices(plan: Pick<AnalysisPlan, 'unitLevel' | 'aggregation' | 'endpoints'> & { scoring?: unknown }): { value: EndpointMetric; label: string }[] {
  const u = countedUnitWord(plan);
  const scored = 'scoring' in plan && !!plan.scoring;
  const at = scored ? `${u} level, at the primary cut-off` : `${u} level`;
  const out: { value: EndpointMetric; label: string }[] = [
    { value: 'sensitivity', label: `Sensitivity (${at})` },
    { value: 'specificity', label: `Specificity (${at})` },
    ...(scored
      ? []
      : [
          { value: 'false-alarms-per-100' as const, label: `False alarms per 100 ${u}s` },
          { value: 'auc' as const, label: 'Area under the ROC curve' },
        ]),
  ];
  const own = plan.endpoints.primary.metric;
  return out.some((c) => c.value === own) ? out : [...out, { value: own, label: own }];
}

/** The field a problem is about, as the form names it, and what to enter there. */
interface FormRule {
  /** Matches the problem; the match groups go to `words`. */
  test: RegExp;
  /** One field: problems with the same key give one line. */
  key: (m: RegExpExecArray) => string;
  words: (m: RegExpExecArray, plan: AnalysisPlan) => string;
}

const nth = (i: string) => Number(i) + 1;

const RULES: FormRule[] = [
  {
    test: /^alpha /,
    key: () => 'alpha',
    words: () => 'Alpha (two-sided): enter a number above 0 and at most 0.5.',
  },
  {
    test: /^(?:endpoints: the target of "primary" must be between|endpoints\.primary\.target )/,
    key: () => 'target',
    words: (_m, plan) => {
      const metric = plan.endpoints.primary.metric;
      const label = targetScale(metric, countedUnitWord(plan)).label.replace(/ \(optional\)$/, '');
      const range = metric === 'sensitivity' || metric === 'specificity' ? 'from 0 to 100 %' : metric === 'false-alarms-per-100' ? 'from 0 to 100' : 'from 0 to 1';
      return `${label}: enter a value ${range}, or leave it empty for no verdict.`;
    },
  },
  { test: /^bootstrap\.resamples /, key: () => 'resamples', words: () => 'Bootstrap resamples: enter a whole number from 1 to 1000000.' },
  { test: /^bootstrap\.seed /, key: () => 'seed', words: () => 'Bootstrap seed: enter a whole number from 0 to 4294967295.' },
  { test: /^delongMinPerClass /, key: () => 'delong', words: () => 'DeLong minimum per class: enter a whole number from 2 to 100000.' },
  {
    test: /^prevalences\[(\d+)\]\.label must not be empty$/,
    key: (m) => `prev-label-${m[1]}`,
    words: (m) => `Prevalence ${nth(m[1]!)}: label: give the prevalence a short label.`,
  },
  {
    test: /^prevalences\[(\d+)\]\.label: keep the label short, (\d+) characters at most$/,
    key: (m) => `prev-label-${m[1]}`,
    words: (m) => `Prevalence ${nth(m[1]!)}: label: ${m[2]} characters at most.`,
  },
  {
    test: /^prevalences\[(\d+)\]\.value /,
    key: (m) => `prev-value-${m[1]}`,
    words: (m) => `Prevalence ${nth(m[1]!)} in percent: enter a value above 0 and below 100 %.`,
  },
  {
    test: /^prevalences\[(\d+)\]\.source must not be empty$/,
    key: (m) => `prev-source-${m[1]}`,
    words: (m) => `Prevalence ${nth(m[1]!)}: source: name where the prevalence comes from.`,
  },
  {
    test: /^prevalences\[(\d+)\]\.source: (\d+) characters at most$/,
    key: (m) => `prev-source-${m[1]}`,
    words: (m) => `Prevalence ${nth(m[1]!)}: source: ${m[2]} characters at most.`,
  },
  {
    test: /^prevalences: the label (".*") is used twice$/,
    key: (m) => `prev-twice-${m[1]}`,
    words: (m) => `Prevalences: the label ${m[1]} is used twice; give each prevalence its own label.`,
  },
  {
    test: /^prevalences: PPV and NPV at a declared prevalence need a product with a threshold/,
    key: () => 'prev-threshold',
    words: () => 'Declared prevalences: PPV and NPV need a product with a threshold. Set one, or remove the prevalences.',
  },
  // The scored endpoint, cell detection and slide-QC sections (#258: the plan kinds form).
  { test: /^scoring\.antibody\.clone /, key: () => 'clone', words: () => 'Antibody clone: name the primary antibody, for example MIB-1.' },
  { test: /^scoring\.platform /, key: () => 'platform', words: () => 'Staining platform and protocol: name them as the laboratory does.' },
  { test: /^scoring\.tissue /, key: () => 'tissue', words: () => 'Tissue and specimen: say what was scored.' },
  {
    test: /^scoring\.scale\.cutoffs\[(\d+)\]\.value /,
    key: (m) => `cutoff-${m[1]}`,
    words: (m) => `Cut-off ${nth(m[1]!)}: enter a number.`,
  },
  { test: /^scoring\.scale\.cutoffs needs at least 1 item$/, key: () => 'cutoffs', words: () => 'Cut-offs: choose at least one.' },
  { test: /^scoring\.scale\.levels /, key: () => 'levels', words: () => 'Levels, lowest first: give at least two, separated by commas.' },
  { test: /^scoring\.scale\.differences\.logOffset /, key: () => 'log-offset', words: () => 'Added before the log: enter a number above 0.' },
  { test: /^scoring\.region\.outside\.maxItems /, key: () => 'outside', words: () => 'Scored items allowed outside the region: enter a whole number, 0 or more.' },
  { test: /^scoring\.region\.annotationSha256 /, key: () => 'region', words: () => 'Annotation file SHA-256: paste the 64 hexadecimal characters sha256sum gives.' },
  {
    test: /^scoring\.readers\.readers\[(\d+)\]\.name /,
    key: (m) => `reader-${m[1]}`,
    words: (m) => `Reader ${nth(m[1]!)}: label: give the reader a label, such as Reader ${nth(m[1]!)}.`,
  },
  { test: /^matching\.threshold /, key: () => 'match-um', words: () => 'Match within, in µm: enter a number, 0 or more.' },
  { test: /^matching\.mpp\.(x|y) /, key: (m) => `mpp-${m[1]}`, words: (m) => `Slide µm per pixel, ${m[1]}: enter a number above 0.` },
  { test: /^matching\.mpp is required for a tolerance in µm$/, key: () => 'mpp', words: () => 'Slide µm per pixel: enter it for x and y.' },
  { test: /^detection\.areaMm2 /, key: () => 'area', words: () => 'False positives per this many mm²: enter a number above 0.' },
  { test: /^detection\.cellClasses\.property /, key: () => 'cell-prop', words: () => 'Class property in the point files: name the key, for example classification.name.' },
  { test: /^slideQc\.products\[(\d+)\]\.(name|version) /, key: (m) => `qc-${m[1]}-${m[2]}`, words: (m) => `QC product ${nth(m[1]!)}: ${m[2]}: fill it in.` },
  { test: /^slideQc\.flagClasses needs at least 1 item$/, key: () => 'qc-classes', words: () => 'Flag classes: list at least one, for example blur.' },
  { test: /^slideQc\.tileSizePx /, key: () => 'qc-tile', words: () => 'Tile edge in level-0 pixels: enter a whole number from 16 to 8192.' },
  { test: /^slideQc\.reference\.description /, key: () => 'qc-ref', words: () => 'Who made the QC reference: say who, for example two pathologists, consensus.' },
  { test: /^subgroup\.margin /, key: () => 'margin', words: () => 'Margin in percentage points: enter a value from 0 to below 100.' },
  { test: /^subgroup\.minN /, key: () => 'minN', words: () => 'Fewest per group: enter a whole number, 1 or more.' },
];

/**
 * The problems in the form's words: each field the form shows once, by its
 * label and unit, and every other problem as the validator states it, in the
 * validator's order.
 */
export function formWords(plan: AnalysisPlan, problems: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of problems) {
    let line = p;
    let key = `raw:${p}`;
    for (const r of RULES) {
      const m = r.test.exec(p);
      if (m) {
        line = r.words(m, plan);
        key = r.key(m);
        break;
      }
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}
