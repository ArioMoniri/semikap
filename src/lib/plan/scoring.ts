/**
 * Scored endpoints of a locked plan (#288 E1): a reference and product
 * outputs on a continuous scale (Ki-67 %, H-score, TPS) or an ordinal one
 * (HER2 0/1+/2+/3+, Grade Group 1–5), with the declared cut-offs and the
 * locked scoring region, and the immunostain facts a result depends on:
 * the antibody clone, the platform, the tissue, global or hot-spot scoring,
 * and the guideline with its year.
 *
 * A plan holds this as its optional `scoring` field. A yes/no (binary)
 * endpoint has no `scoring` key at all, so every binary plan hashes exactly
 * as it did before scored endpoints existed.
 *
 * Pure module: no DOM, no storage, no network.
 */

/** What is scored. */
export type ScoreMarker = 'ki67' | 'er' | 'pr' | 'her2' | 'pd-l1' | 'gleason' | 'lymph-node' | 'other';

/** The quantity of a continuous scale; each has a fixed range. */
export type ContinuousMeasure = 'percent-positive-cells' | 'h-score' | 'tps' | 'cps';

/**
 * A cut-off on a continuous scale. `equalGoes` says on which side a value
 * equal to the cut-off is: `upper` for "30 % or more", `lower` for "5 % or
 * less".
 */
export interface ContinuousCutoff {
  value: number;
  equalGoes: 'upper' | 'lower';
}

/**
 * How the Bland–Altman analysis (#288 E2) compares a product's score with
 * the reference's. `absolute`: product − reference, in the scale's unit.
 * `log`: log(product + logOffset) − log(reference + logOffset), read back as
 * a ratio, for scores that span orders of magnitude. Every scale here can
 * read 0, so the log needs an offset above 0; `absolute` has none (null).
 */
export interface ScoreDifferences {
  kind: 'absolute' | 'log';
  logOffset: number | null;
}

export interface ContinuousScale {
  kind: 'continuous';
  measure: ContinuousMeasure;
  /** The scale's range, as the measure defines it (0 to 100, or 0 to 300 for the H-score). */
  min: number;
  max: number;
  /** In ascending order, each once. */
  cutoffs: ContinuousCutoff[];
  /** How the secondary Bland–Altman analysis takes differences. */
  differences: ScoreDifferences;
}

export interface OrdinalScale {
  kind: 'ordinal';
  /** The levels from lowest to highest, as the files write them (case is ignored when reading). */
  levels: string[];
  /**
   * Each cut-off is a level other than the lowest: it splits the levels
   * below it from it and the levels above (`1+` is "0 against 1+ or more").
   * In ascending order, each once.
   */
  cutoffs: string[];
  /**
   * The disagreement weights of the secondary weighted kappa (#288 E3):
   * `linear`, d / (k − 1), or `quadratic`, (d / (k − 1))², for a disagreement
   * of d levels on a scale of k. Unweighted kappa is always shown beside it.
   */
  weights: 'linear' | 'quadratic';
}

export type ScoreScale = ContinuousScale | OrdinalScale;

/** The closed list of guidelines a plan can name. */
export type GuidelineId = 'asco-cap-her2' | 'asco-cap-er-pr' | 'ikwg-ki67' | 'isup-gleason' | 'gups-gleason' | 'ajcc-8-lymph-node';

/**
 * The region the reference and the products scored in, locked with the plan.
 * `whole-slide`: the whole section. `annotated-region`: one region of an
 * annotation file named by its SHA-256 and the region's label.
 */
export interface ScoringRegion {
  source: 'whole-slide' | 'annotated-region';
  label: string | null;
  annotationSha256: string | null;
  /**
   * How scoring outside an annotated region is judged (#288 E6): a slide
   * breaks the plan when more than `maxItems` of a reader's or a product's
   * scored items lie outside its region. `report` shows it as a deviation and
   * computes the results as planned; `exclude-slide` leaves that slide out of
   * that product's results, and says so. Left out (never null), it is
   * {@link DEFAULT_OUTSIDE}, so a plan written before it hashes as before.
   */
  outside?: RegionOutsideRule;
}

export interface RegionOutsideRule {
  maxItems: number;
  handling: 'report' | 'exclude-slide';
}

/** The rule of a plan that states none: no item outside, reported as a deviation. */
export const DEFAULT_OUTSIDE: RegionOutsideRule = { maxItems: 0, handling: 'report' };

export interface ScoringPlan {
  marker: ScoreMarker;
  /** The primary antibody of an immunostain; null for an H&E grade or a lymph-node category. */
  antibody: { clone: string } | null;
  /** The staining platform and protocol, as the laboratory names it. */
  platform: string;
  /** The tissue and specimen scored, for example "breast, invasive carcinoma, core biopsy". */
  tissue: string;
  /** `global`: the whole region is scored. `hotspot`: the area of highest expression. */
  method: 'global' | 'hotspot';
  /** The guideline the scale and cut-offs follow, or null for none. */
  guideline: { id: GuidelineId; year: number } | null;
  scale: ScoreScale;
  /** Index of the primary cut-off in `scale.cutoffs`. */
  primaryCutoff: number;
  region: ScoringRegion;
  /**
   * Readers who scored the same slides, compared with the product (#288 E4).
   * Left out (never null) when the plan compares no readers, so such a plan
   * hashes as before.
   */
  readers?: ReaderComparisonPlan;
}

/**
 * The readers of a scored study and the pre-specified comparison (#288 E4).
 * Each reader is named by a plan id and a label ("Reader 1"), never a
 * person's name. The comparison is the product's statistic minus the mean of
 * the readers' on the same slides: Lin's CCC or ICC(A,1) on a continuous
 * scale, weighted kappa (the scale's weights) on an ordinal one.
 */
export interface ReaderComparisonPlan {
  readers: { id: string; name: string }[];
  comparison: 'ccc' | 'icc-a1' | 'weighted-kappa';
}

/** The comparison's statistic in words. */
export const COMPARISON_WORDS: Readonly<Record<ReaderComparisonPlan['comparison'], string>> = {
  ccc: 'Lin’s CCC',
  'icc-a1': 'ICC(A,1)',
  'weighted-kappa': 'weighted kappa',
};

// ---------------------------------------------------------------------------
// The closed lists
// ---------------------------------------------------------------------------

const MARKER_WORDS: Record<ScoreMarker, string> = {
  ki67: 'Ki-67',
  er: 'ER',
  pr: 'PR',
  her2: 'HER2',
  'pd-l1': 'PD-L1',
  gleason: 'Gleason grade (Grade Group)',
  'lymph-node': 'Lymph-node metastasis',
  other: 'Other',
};

/** Markers scored on an immunostain: they need the antibody clone. */
const IMMUNOSTAINS: ReadonlySet<ScoreMarker> = new Set(['ki67', 'er', 'pr', 'her2', 'pd-l1']);
/** Markers that are never an immunostain. */
const NOT_IMMUNOSTAINS: Partial<Record<ScoreMarker, string>> = { gleason: 'Gleason grading' };
/** Markers with ordinal categories only. */
const ORDINAL_ONLY: ReadonlySet<ScoreMarker> = new Set(['gleason', 'lymph-node']);

interface MeasureSpec {
  words: string;
  min: number;
  max: number;
  /** `%` for a percentage; empty for a score with no unit. */
  unit: '%' | '';
  /** Markers it applies to; every marker when absent. */
  markers?: readonly ScoreMarker[];
}

const MEASURES: Readonly<Record<ContinuousMeasure, MeasureSpec>> = {
  'percent-positive-cells': { words: 'the percent of positive tumour cells', min: 0, max: 100, unit: '%' },
  'h-score': { words: 'the H-score', min: 0, max: 300, unit: '' },
  tps: { words: 'the tumour proportion score (TPS)', min: 0, max: 100, unit: '%', markers: ['pd-l1'] },
  cps: { words: 'the combined positive score (CPS)', min: 0, max: 100, unit: '', markers: ['pd-l1'] },
};

/** A guideline's rule for the scale: the level sets it allows, or the continuous measure and its cut-offs. */
interface GuidelineScale {
  ordinal?: readonly (readonly string[])[];
  continuous?: { measure: ContinuousMeasure; cutoffs: readonly ContinuousCutoff[]; words: string };
  /** What the scale is, in words, for the refusal. */
  words: string;
}

interface GuidelineSpec {
  name: string;
  markers: readonly ScoreMarker[];
  years: readonly number[];
  /** The scale rule per year. */
  scale(year: number): GuidelineScale;
  /** How the plan form names it. */
  words(year: number): string;
}

const HER2_LEVELS = ['0', '1+', '2+', '3+'] as const;
const HER2_ULTRALOW = ['0', 'ultralow', '1+', '2+', '3+'] as const;
const GRADE_GROUPS = ['1', '2', '3', '4', '5'] as const;
const NODE_CATEGORIES = ['negative', 'ITC', 'micrometastasis', 'macrometastasis'] as const;
const ER_CATEGORIES = ['negative', 'low positive', 'positive'] as const;

/**
 * The closed list of guidelines. HER2: ASCO/CAP 2018 and the 2023 update
 * (HER2-low and ultralow); ER/PR: ASCO/CAP 2020 (ER low positive); Ki-67:
 * IKWG 2021; Gleason: ISUP 2014 or 2019, GUPS 2019; lymph nodes: AJCC 8th
 * edition categories (2017).
 */
const GUIDELINES: Readonly<Record<GuidelineId, GuidelineSpec>> = {
  'asco-cap-her2': {
    name: 'ASCO/CAP HER2',
    markers: ['her2'],
    years: [2018, 2023],
    scale: (y) =>
      y === 2023
        ? { ordinal: [HER2_LEVELS, HER2_ULTRALOW], words: 'HER2 as 0, 1+, 2+, 3+, or 0, ultralow, 1+, 2+, 3+' }
        : { ordinal: [HER2_LEVELS], words: 'HER2 as 0, 1+, 2+, 3+' },
    words: (y) => (y === 2023 ? 'ASCO/CAP 2023 update (HER2-low and ultralow)' : 'ASCO/CAP 2018'),
  },
  'asco-cap-er-pr': {
    name: 'ASCO/CAP ER/PR',
    markers: ['er', 'pr'],
    years: [2020],
    scale: () => ({
      ordinal: [ER_CATEGORIES],
      continuous: {
        measure: 'percent-positive-cells',
        cutoffs: [
          { value: 1, equalGoes: 'upper' },
          { value: 10, equalGoes: 'lower' },
        ],
        words: '1% (1% or more) and 10% (10% or less is ER low positive)',
      },
      words: 'the percent of positive tumour cells, 0 to 100, or as negative, low positive, positive',
    }),
    words: () => 'ASCO/CAP 2020 (with ER low positive)',
  },
  'ikwg-ki67': {
    name: 'IKWG Ki-67',
    markers: ['ki67'],
    years: [2021],
    scale: () => ({
      continuous: {
        measure: 'percent-positive-cells',
        cutoffs: [
          { value: 5, equalGoes: 'lower' },
          { value: 30, equalGoes: 'upper' },
        ],
        words: '5% (5% or less) and 30% (30% or more)',
      },
      words: 'Ki-67 as the percent of positive tumour cells, 0 to 100',
    }),
    words: () => 'IKWG 2021',
  },
  'isup-gleason': {
    name: 'ISUP Gleason grading',
    markers: ['gleason'],
    years: [2014, 2019],
    scale: () => ({ ordinal: [GRADE_GROUPS], words: 'Grade Groups 1, 2, 3, 4, 5' }),
    words: (y) => `ISUP ${y}`,
  },
  'gups-gleason': {
    name: 'GUPS Gleason grading',
    markers: ['gleason'],
    years: [2019],
    scale: () => ({ ordinal: [GRADE_GROUPS], words: 'Grade Groups 1, 2, 3, 4, 5' }),
    words: (y) => `GUPS ${y}`,
  },
  'ajcc-8-lymph-node': {
    name: 'AJCC 8th edition',
    markers: ['lymph-node'],
    years: [2017],
    scale: () => ({ ordinal: [NODE_CATEGORIES], words: 'lymph-node metastasis as negative, ITC, micrometastasis, macrometastasis' }),
    words: () => 'AJCC 8th edition categories (2017)',
  },
};

export const GUIDELINE_IDS = Object.keys(GUIDELINES) as GuidelineId[];

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** A level as files are matched against it: NFC, no spaces, lower case. */
const levelKey = (s: string) => s.normalize('NFC').replace(/\s+/g, '').toLowerCase();

const SHA256 = /^[0-9a-f]{64}$/;

const listWords = (xs: readonly (string | number)[]) =>
  xs.length === 1 ? `the year ${xs[0]}` : `the years ${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

const sameLevels = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => levelKey(x) === levelKey(b[i]!));

/**
 * Problems with a plan's `scoring` beyond its field types (the schema in
 * `plan.ts` checks those first), as plan-field messages; empty when there
 * are none. Messages name plan fields and plan values, never data.
 */
export function validateScoring(s: ScoringPlan): string[] {
  const out: string[] = [];
  const marker = MARKER_WORDS[s.marker];
  const sc = s.scale;

  // The antibody.
  if (IMMUNOSTAINS.has(s.marker) && s.antibody === null) out.push('scoring.antibody: an immunostain needs its antibody clone');
  const notIhc = NOT_IMMUNOSTAINS[s.marker];
  if (notIhc && s.antibody !== null) out.push(`scoring.antibody: ${notIhc} is not an immunostain; set it to null`);

  // The scale on its own.
  if (sc.kind === 'continuous') {
    const m = MEASURES[sc.measure];
    if (ORDINAL_ONLY.has(s.marker)) out.push('scoring.scale: Gleason grades and lymph-node categories are ordinal');
    if (m.markers && !m.markers.includes(s.marker)) out.push('scoring.scale: TPS and CPS are PD-L1 scores');
    if (sc.min !== m.min || sc.max !== m.max) out.push(`scoring.scale: ${m.words} runs from ${m.min} to ${m.max}`);
    sc.cutoffs.forEach((c, i) => {
      if (c.value < sc.min || c.value > sc.max) out.push(`scoring.scale.cutoffs[${i}]: ${c.value} is outside the scale, ${sc.min} to ${sc.max}`);
      else if ((c.value === sc.min && c.equalGoes === 'upper') || (c.value === sc.max && c.equalGoes === 'lower')) {
        out.push(`scoring.scale.cutoffs[${i}]: every value is on one side of it; it splits nothing`);
      }
    });
    if (sc.cutoffs.some((c, i) => i > 0 && !(c.value > sc.cutoffs[i - 1]!.value))) out.push('scoring.scale.cutoffs must be in ascending order, each once');
    const d = sc.differences;
    if (d.kind === 'log' && !(d.logOffset !== null && d.logOffset > 0)) out.push('scoring.scale.differences: a log scale needs a logOffset above 0, because a score can be 0');
    if (d.kind === 'absolute' && d.logOffset !== null) out.push('scoring.scale.differences: absolute differences have no logOffset; set it to null');
  } else {
    const keys = sc.levels.map(levelKey);
    if (keys.some((k) => k === '')) out.push('scoring.scale.levels: a level must not be empty');
    if (keys.some((k, i) => keys.indexOf(k) !== i)) out.push('scoring.scale.levels lists a level twice');
    const ranks = sc.cutoffs.map((c) => keys.indexOf(levelKey(c)));
    sc.cutoffs.forEach((c, i) => {
      if (ranks[i] === -1) out.push(`scoring.scale.cutoffs: ${JSON.stringify(c)} is not one of the levels`);
      else if (ranks[i] === 0) out.push(`scoring.scale.cutoffs: the lowest level ${JSON.stringify(c)} splits nothing; a cut-off names the level the upper side starts at`);
    });
    if (ranks.some((r, i) => i > 0 && !(r > ranks[i - 1]!))) out.push('scoring.scale.cutoffs must be in ascending order, each once');
  }
  if (sc.cutoffs.length > 0 && (s.primaryCutoff >= sc.cutoffs.length || s.primaryCutoff < 0)) {
    out.push(`scoring.primaryCutoff must name one of the cut-offs (0 to ${sc.cutoffs.length - 1})`);
  }

  // The region.
  const r = s.region;
  if (r.source === 'annotated-region') {
    if (r.label === null || r.label.trim() === '' || r.annotationSha256 === null || !SHA256.test(r.annotationSha256)) {
      out.push('scoring.region: an annotated region needs its label and the annotation file’s SHA-256');
    }
  } else {
    if (r.label !== null || r.annotationSha256 !== null) out.push('scoring.region: the whole slide has no label or annotation file; set them to null');
    if (r.outside) out.push('scoring.region.outside: the whole slide has no region to score outside of; leave it out');
  }

  // The readers (#288 E4).
  const rd = s.readers;
  if (rd) {
    const ids = rd.readers.map((r) => r.id.trim().normalize('NFC'));
    const names = rd.readers.map((r) => r.name.trim().normalize('NFC'));
    if (ids.some((x, i) => ids.indexOf(x) !== i)) out.push('scoring.readers: a reader id is used twice');
    if (names.some((x, i) => names.indexOf(x) !== i)) out.push('scoring.readers: a reader name is used twice');
    if (sc.kind === 'continuous' && rd.comparison === 'weighted-kappa') out.push('scoring.readers.comparison: weighted kappa is for an ordinal scale; use ccc or icc-a1');
    if (sc.kind === 'ordinal' && rd.comparison !== 'weighted-kappa') out.push('scoring.readers.comparison: an ordinal scale is compared by weighted kappa');
  }

  // The guideline.
  const g = s.guideline;
  if (g) {
    const spec = GUIDELINES[g.id];
    if (!spec.markers.includes(s.marker)) out.push(`scoring.guideline: ${spec.name} is for ${spec.markers.map((x) => MARKER_WORDS[x]).join(' and ')}, not ${marker}`);
    else if (!spec.years.includes(g.year)) out.push(`scoring.guideline: ${spec.name} has ${listWords(spec.years)}`);
    else {
      const rule = spec.scale(g.year);
      const head = `${spec.name} ${g.year}`;
      const subject = spec.markers.length > 1 ? marker : '';
      const scaleWords = `scoring.scale: ${head} scores ${subject ? `${subject} as ` : ''}${rule.words}`;
      if (sc.kind === 'ordinal') {
        if (!rule.ordinal || !rule.ordinal.some((levels) => sameLevels(levels, sc.levels))) out.push(scaleWords);
      } else if (!rule.continuous || rule.continuous.measure !== sc.measure) out.push(scaleWords);
      else {
        const allowed = rule.continuous.cutoffs;
        const fits = sc.cutoffs.every((c) => allowed.some((a) => a.value === c.value && a.equalGoes === c.equalGoes));
        if (!fits) out.push(`scoring.scale.cutoffs: ${head} has the cut-offs ${rule.continuous.words}`);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reading a cell
// ---------------------------------------------------------------------------

/** One cell of a scored file, read against the plan's scale. */
export type ScoreCell = { ok: true; value: number } | { ok: false; why: 'not-a-number' | 'outside' | 'not-a-level' };

/**
 * Read one non-empty cell against the scale. A continuous cell is a number
 * (a trailing `%` is allowed on a percentage) within the scale's range. An
 * ordinal cell is one of the levels, matched ignoring case and spaces; its
 * value is the level's rank, 0 for the lowest.
 */
export function readScoreCell(text: string, scale: ScoreScale, parseNumber: (t: string) => number | undefined): ScoreCell {
  if (scale.kind === 'ordinal') {
    const k = levelKey(text);
    const i = scale.levels.findIndex((l) => levelKey(l) === k);
    return i < 0 ? { ok: false, why: 'not-a-level' } : { ok: true, value: i };
  }
  const t = MEASURES[scale.measure].unit === '%' ? text.replace(/\s*%\s*$/, '') : text;
  const n = parseNumber(t);
  if (n === undefined || !Number.isFinite(n)) return { ok: false, why: 'not-a-number' };
  if (n < scale.min || n > scale.max) return { ok: false, why: 'outside' };
  return { ok: true, value: n };
}

/**
 * What one score is in, for the results page: the value's unit (`%`, or
 * empty for a score with no unit) and the words for a difference of two
 * scores ("percentage points", "H-score points").
 */
export function scoreUnit(measure: ContinuousMeasure): { value: '%' | ''; name: string; difference: string } {
  const names: Record<ContinuousMeasure, string> = {
    'percent-positive-cells': 'percent of positive tumour cells',
    'h-score': 'H-score',
    tps: 'TPS',
    cps: 'CPS',
  };
  const unit = MEASURES[measure].unit;
  return { value: unit, name: names[measure], difference: unit === '%' ? 'percentage points' : `${names[measure]} points` };
}

/** The Bland–Altman differences of a continuous scale in words. */
function differencesWords(sc: ContinuousScale): string {
  const d = sc.differences;
  if (d.kind === 'absolute') return `Product − reference, in ${scoreUnit(sc.measure).difference}`;
  return `log(score + ${d.logOffset ?? ''}), product − reference, read back as a ratio`;
}

/** The scale in words, for a refusal: "The scale is …" or "The levels are …". */
export function scaleRefusalWords(scale: ScoreScale): string {
  if (scale.kind === 'ordinal') return `The levels are ${scale.levels.join(', ')}.`;
  const m = MEASURES[scale.measure];
  return `The scale is ${m.words}, a number from ${scale.min} to ${scale.max}.`;
}

// ---------------------------------------------------------------------------
// Words for the plan form
// ---------------------------------------------------------------------------

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function cutoffWords(s: ScoringPlan): string {
  const sc = s.scale;
  const mark = (i: number) => (i === s.primaryCutoff ? ' (primary)' : '');
  if (sc.kind === 'continuous') {
    const u = MEASURES[sc.measure].unit;
    return sc.cutoffs
      .map((c, i) => {
        const v = `${c.value}${u}`;
        return `${v}${mark(i)}: ${c.equalGoes === 'upper' ? `${v} or more against below ${v}` : `${v} or less against above ${v}`}`;
      })
      .join('; ');
  }
  const keys = sc.levels.map(levelKey);
  return sc.cutoffs
    .map((c, i) => {
      const r = keys.indexOf(levelKey(c));
      const below = r === 1 ? sc.levels[0]! : `${sc.levels[r - 1]!} or lower`;
      const above = r === sc.levels.length - 1 ? c : `${c} or higher`;
      return `${c}${mark(i)}: ${below} against ${above}`;
    })
    .join('; ');
}

/**
 * The scoring fields in words, as the plan form shows them before the lock
 * and the locked plan after it. Plan values only: no data and no counts.
 */
export function scoringWords(s: ScoringPlan): { label: string; text: string }[] {
  const sc = s.scale;
  const scale =
    sc.kind === 'continuous'
      ? `Continuous: ${MEASURES[sc.measure].words.replace(/^the /, '')}, ${sc.min} to ${sc.max}${MEASURES[sc.measure].unit}`
      : `Ordinal, lowest to highest: ${sc.levels.join(', ')}`;
  return [
    { label: 'Scored', text: MARKER_WORDS[s.marker] },
    { label: 'Antibody clone', text: s.antibody ? s.antibody.clone : 'None: not an immunostain' },
    { label: 'Platform', text: s.platform },
    { label: 'Tissue', text: s.tissue },
    { label: 'Scoring method', text: s.method === 'global' ? 'Global: the whole region is scored' : 'Hot spot: the area of highest expression is scored' },
    { label: 'Guideline', text: s.guideline ? GUIDELINES[s.guideline.id].words(s.guideline.year) : 'None named' },
    { label: 'Scale', text: capital(scale) },
    { label: 'Cut-offs', text: cutoffWords(s) },
    sc.kind === 'continuous'
      ? { label: 'Bland–Altman differences', text: differencesWords(sc) }
      : {
          label: 'Weighted kappa',
          text: `${sc.weights === 'linear' ? 'Linear weights: a disagreement of d levels out of k counts d / (k − 1)' : 'Quadratic weights: a disagreement of d levels out of k counts (d / (k − 1))²'}; unweighted kappa beside it`,
        },
    {
      label: 'Scoring region',
      text: s.region.source === 'whole-slide' ? 'Whole slide' : `Annotated region “${s.region.label ?? ''}”, annotation file SHA-256 ${s.region.annotationSha256 ?? ''}`,
    },
    ...(s.region.source === 'annotated-region' ? [{ label: 'Scoring outside the region', text: outsideWords(s.region) }] : []),
    ...(s.readers
      ? [
          {
            label: 'Readers',
            text: `${s.readers.readers.map((r) => r.name).join(', ')}. Pre-specified comparison: the product’s ${COMPARISON_WORDS[s.readers.comparison]} minus the readers’ mean ${COMPARISON_WORDS[s.readers.comparison]}, on the slides every reader and the product scored`,
          },
        ]
      : []),
  ];
}

/** How the plan judges scoring outside its region, in words. */
export function outsideWords(r: ScoringRegion): string {
  const o = r.outside ?? DEFAULT_OUTSIDE;
  const items = o.maxItems === 0 ? 'No scored item may lie outside the region on a slide' : `At most ${o.maxItems} scored item${o.maxItems === 1 ? '' : 's'} may lie outside the region on a slide`;
  const how = o.handling === 'report' ? 'a slide past that is reported as a deviation, and the results are computed as planned' : 'a slide past that is left out of that product’s results';
  return `${items}; ${how}${r.outside ? '' : ' (the default: the plan states no rule)'}.`;
}

/** True when two scales are the same (the files were read on the plan's scale). */
export function sameScale(a: ScoreScale, b: ScoreScale): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---------------------------------------------------------------------------
// Choices for the plan form (#258: the scored plan form)
// ---------------------------------------------------------------------------

/** What can be scored, as the plan form lists it. */
export const MARKER_CHOICES: readonly { value: ScoreMarker; label: string }[] = (Object.keys(MARKER_WORDS) as ScoreMarker[]).map((value) => ({ value, label: MARKER_WORDS[value] }));

/** True when the marker is scored on an immunostain, so the plan names its antibody clone. */
export function isImmunostain(marker: ScoreMarker): boolean {
  return IMMUNOSTAINS.has(marker);
}

/** True when the marker has ordinal categories only (Gleason grade groups, lymph-node categories). */
export function isOrdinalOnly(marker: ScoreMarker): boolean {
  return ORDINAL_ONLY.has(marker);
}

/** The continuous measures a marker can be scored on, with their fixed ranges. */
export function measureChoices(marker: ScoreMarker): { value: ContinuousMeasure; label: string; min: number; max: number; unit: '%' | '' }[] {
  return (Object.keys(MEASURES) as ContinuousMeasure[])
    .filter((m) => !MEASURES[m].markers || MEASURES[m].markers!.includes(marker))
    .map((m) => ({ value: m, label: capital(MEASURES[m].words.replace(/^the /, '')), min: MEASURES[m].min, max: MEASURES[m].max, unit: MEASURES[m].unit }));
}

/** The range of a continuous measure. */
export function measureRange(measure: ContinuousMeasure): { min: number; max: number; unit: '%' | '' } {
  return { min: MEASURES[measure].min, max: MEASURES[measure].max, unit: MEASURES[measure].unit };
}

/** The guidelines (each year its own choice) a plan for this marker can name. */
export function guidelineChoices(marker: ScoreMarker): { id: GuidelineId; year: number; label: string }[] {
  return GUIDELINE_IDS.filter((id) => GUIDELINES[id].markers.includes(marker)).flatMap((id) => GUIDELINES[id].years.map((year) => ({ id, year, label: GUIDELINES[id].words(year) })));
}

/**
 * The scale a guideline sets, for the form to fill in when the guideline is
 * chosen: its continuous measure and cut-offs when it has them (ER and PR
 * by percent), otherwise its first set of levels, with every level above
 * the lowest as a cut-off. Null when the guideline does not apply.
 */
export function guidelineScale(id: GuidelineId, year: number, kind?: ScoreScale['kind']): ScoreScale | null {
  const spec = GUIDELINES[id];
  if (!spec.years.includes(year)) return null;
  const rule = spec.scale(year);
  if (rule.continuous && kind !== 'ordinal') {
    const m = MEASURES[rule.continuous.measure];
    return { kind: 'continuous', measure: rule.continuous.measure, min: m.min, max: m.max, cutoffs: rule.continuous.cutoffs.map((c) => ({ ...c })), differences: { kind: 'absolute', logOffset: null } };
  }
  const levels = rule.ordinal?.[0];
  if (!levels) return null;
  return { kind: 'ordinal', levels: [...levels], cutoffs: levels.slice(1), weights: 'quadratic' };
}
