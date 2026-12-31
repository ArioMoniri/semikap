/**
 * Plan files: an analysis plan saved as JSON and loaded again (#258).
 *
 * A plan file is the plan itself, `tamias.plan.v1`, exactly as the study
 * store keeps it, written in canonical key order ({@link canonicalV2}) and
 * indented. It is always a draft: the fields TAMIAS sets at the lock
 * (`appVersion`, `statsVersion`, `dataSha256`) are null in the file, and a
 * file that holds them has them cleared when it is read. Locking happens in
 * the app only, with the usual lock hash rules; loading a file never gives a
 * locked plan.
 *
 * Reading is strict: the file must be JSON, a plan object with the plan
 * schema id, every field the schema has (null when it does not apply), of the
 * right type and in range, and no other key. Each problem names the field. A
 * plan still being filled in may hold empty text and empty lists, so a saved
 * draft loads again as it was; what still keeps it from being locked is
 * listed with it, from {@link validatePlan}.
 *
 * Round trip: `readPlanFile(planFileText(p))` gives `p` with the lock fields
 * null, equal under {@link canonicalV2}, so it has the same plan hash.
 *
 * Pure module: no DOM, no storage, no network.
 */
import { canonicalV2 } from './canonical';
import { COMPARISON_WORDS, scoringWords } from './scoring';
import { PLAN_SCHEMA, planShapeProblems, validatePlan, type AnalysisPlan } from './plan';

/** The largest plan file read, in bytes. A plan is a few kilobytes. */
export const PLAN_FILE_MAX_BYTES = 1_000_000;

/** The name a saved plan file gets. No title or other text from the plan goes into it. */
export const PLAN_FILE_NAME = 'analysis-plan.json';

const LOCK_FIELDS = ['appVersion', 'statsVersion', 'dataSha256'] as const;

/** The plan as a draft: the fields set at the lock are null. */
function asDraft(plan: AnalysisPlan): AnalysisPlan {
  return { ...plan, appVersion: null, statsVersion: null, dataSha256: null };
}

/**
 * A plan problem in plain words, naming the field: "Field scoring.scale.min:
 * must be a number." The validator's own messages start with the field's
 * path; any other message is kept as it is.
 */
export function planFileWords(problem: string): string {
  const m = /^([a-z]\w*(?:\.[A-Za-z]\w*|\[\d+\])*)(:)?\s+(.*)$/.exec(problem);
  if (!m) return problem;
  const [, path, colon, rest] = m;
  let what = rest!;
  if (!colon) {
    if (what === 'is not a plan field') return `Field ${path}: TAMIAS plans have no such field. Remove it from the file.`;
    what = what.replace(/^must be a finite number$/, 'must be a number').replace(/^is missing \(use null when it does not apply\)$/, 'is missing. Give it, or null when it does not apply.');
  }
  const text = what.charAt(0).toUpperCase() + what.slice(1);
  return `Field ${path}: ${text}${/[.!?]$/.test(text) ? '' : '.'}`;
}

/**
 * The plan file's text, or why the plan cannot be saved yet (a box that does
 * not hold a number, say). The text ends with a newline.
 */
export function planFileText(plan: AnalysisPlan): { ok: true; text: string } | { ok: false; problems: string[] } {
  const draft = asDraft(plan);
  const problems = planShapeProblems(draft, { draft: true });
  if (problems.length > 0) return { ok: false, problems: problems.map(planFileWords) };
  return { ok: true, text: `${JSON.stringify(JSON.parse(canonicalV2(draft)), null, 2)}\n` };
}

export type PlanFileRead =
  | {
      ok: true;
      plan: AnalysisPlan;
      /** The file held a locked plan's version fields, and they were cleared. */
      clearedLock: boolean;
      /** What still keeps the plan from being locked, in the validator's words. Empty when nothing does. */
      beforeLock: string[];
    }
  | { ok: false; problems: string[] };

const refuse = (...problems: string[]): PlanFileRead => ({ ok: false, problems });

/** Read a plan file's bytes as UTF-8 (a byte-order mark is allowed) and check it. */
export function readPlanFileBytes(bytes: Uint8Array): PlanFileRead {
  if (bytes.length > PLAN_FILE_MAX_BYTES) return refuse(`The file is ${bytes.length} bytes. A plan file is at most ${PLAN_FILE_MAX_BYTES} bytes.`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return refuse('The file is not UTF-8 text. A plan file is JSON text.');
  }
  return readPlanFile(text);
}

/** Read a plan file's text and check it. */
export function readPlanFile(text: string): PlanFileRead {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return refuse('The file is not JSON. A plan file is the JSON TAMIAS writes with Save plan file.');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return refuse('The file holds no plan: a plan file is one JSON object.');
  const o = v as Record<string, unknown>;
  if (o.schema === 'tamias.study.v1' || o.schema === 'tamias.studies-export.v1') {
    return refuse('This is a study file, not a plan file. Save the plan from its study with Save plan file, and load that.');
  }
  if (o.schema !== PLAN_SCHEMA) return refuse(`Field schema: Must be ${PLAN_SCHEMA}. This file is not a TAMIAS plan file.`);
  const clearedLock = LOCK_FIELDS.some((k) => o[k] !== null && o[k] !== undefined);
  const draft: Record<string, unknown> = { ...o };
  for (const k of LOCK_FIELDS) if (k in draft) draft[k] = null;
  const problems = planShapeProblems(draft, { draft: true });
  if (problems.length > 0) return { ok: false, problems: problems.map(planFileWords) };
  const plan = draft as unknown as AnalysisPlan;
  return { ok: true, plan, clearedLock, beforeLock: validatePlan(plan) };
}

const pct = (x: number) => `${Number((x * 100).toPrecision(6))}%`;

const METRIC_WORDS: Record<AnalysisPlan['endpoints']['primary']['metric'], string> = {
  sensitivity: 'Sensitivity',
  specificity: 'Specificity',
  'false-alarm-rate': 'False-alarm rate',
  'false-alarms-per-100': 'False alarms per 100',
  auc: 'AUC',
  'finding-sensitivity': 'Finding sensitivity',
  'false-findings-per-unit': 'False findings per unit',
};

/**
 * The plan in short lines, shown before a loaded plan file is used: what it
 * evaluates, on which products, how, and what is set. Plan values only.
 */
export function planSummary(plan: AnalysisPlan): { label: string; text: string }[] {
  const name = (id: string) => plan.products.find((p) => p.id === id)?.name ?? id;
  const e = plan.endpoints.primary;
  const target =
    e.target === null ? 'no target, so no verdict' : `target ${e.metric === 'sensitivity' || e.metric === 'specificity' ? pct(e.target) : String(e.target)}`;
  const out: { label: string; text: string }[] = [
    { label: 'Title', text: plan.title.trim() || 'Not set' },
    { label: 'Evaluates', text: plan.domain === 'pathology' ? 'Pathology slides' : 'Radiology exams' },
    {
      label: 'Products',
      text: plan.products.length === 0 ? 'None' : plan.products.map((p) => `${p.name}${p.version ? ` ${p.version}` : ''}${p.id === plan.productUnderTest ? ' (under test)' : ''}`).join('; '),
    },
    { label: 'Primary endpoint', text: `${METRIC_WORDS[e.metric]} of ${name(e.productId)}, ${target}` },
    {
      label: 'Endpoint kind',
      text: plan.scoring
        ? `Scored, ${plan.scoring.scale.kind}: read at the cut-offs`
        : plan.thresholds.length > 0
          ? `Yes or no at a threshold: ${plan.thresholds.map((t) => `${name(t.productId)} ${t.positiveWhen === 'score>=threshold' ? 'at or above' : 'above'} ${t.threshold}`).join('; ')}`
          : 'Yes or no at a threshold (none set yet)',
    },
  ];
  if (plan.scoring) {
    for (const w of scoringWords(plan.scoring)) if (w.label === 'Scored' || w.label === 'Scale' || w.label === 'Cut-offs') out.push(w);
    if (plan.scoring.readers) out.push({ label: 'Readers', text: `${plan.scoring.readers.readers.length} readers, compared by ${COMPARISON_WORDS[plan.scoring.readers.comparison]}` });
  }
  if (plan.detection) out.push({ label: 'Detection', text: plan.detection.cellClasses ? 'Cells by class, matched by position' : 'Findings matched by position' });
  if (plan.slideQc) out.push({ label: 'Slide QC', text: `${plan.slideQc.products.map((p) => p.name).join(', ')}: ${plan.slideQc.flagClasses.join(', ')}` });
  out.push({ label: 'No output', text: plan.failureHandling.primary === 'intention-to-diagnose' ? 'Counts against the product' : 'Left out' });
  if (plan.prevalences) out.push({ label: 'Declared prevalences', text: plan.prevalences.map((d) => `${d.label} ${pct(d.value)}`).join('; ') });
  out.push({ label: 'Bootstrap', text: `${plan.bootstrap.resamples} resamples by ${plan.bootstrap.cluster}, seed ${plan.bootstrap.seed}; alpha ${plan.alpha}` });
  return out;
}
