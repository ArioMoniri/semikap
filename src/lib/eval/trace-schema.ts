/**
 * `tamias.trace.v1` — a diagnostic encounter recorded as a sequence of named steps,
 * so a VLM or agent can be scored step by step rather than only on its final answer.
 *
 * A file holds one trace, an array of traces, or a wrapper
 * `{ "schema": "tamias.trace.v1", "traces": [...] }` (traces inside inherit the schema).
 *
 * Each trace is one model on one case under one condition:
 *   - `baseline`            the model as deployed,
 *   - `prompt-variant-<k>`  the same model with prompt edit k,
 *   - `retrieval`           the same model given the right reference material,
 *   - `oracle-upstream`     the same model fed correct outputs for every upstream step.
 * `upstream: "oracle"` can also be combined with prompt/retrieval conditions.
 *
 * Steps are `inference` (they conclude something: differential, localization,
 * committed diagnosis …) or `acquisition` (they query the case: choose a test). Inference
 * steps carry an acceptable region; acquisition steps carry the candidate actions with
 * their likelihoods so the choice can be graded by value of information.
 *
 * The parser is strict: unknown fields, wrong types and inconsistent values are
 * rejected with the JSON path of the offending field. Full field reference:
 * docs/EVALUATION.md.
 */

export const TRACE_SCHEMA = 'tamias.trace.v1';

export type StepKind = 'inference' | 'acquisition';
export type Upstream = 'own' | 'oracle';

export type AcceptableRegion =
  | {
      kind: 'categorical';
      /** Outputs that are fully acceptable (compared trimmed, case-insensitive). */
      values: string[];
      /** Optional partial-credit distances d(output, acceptable) in [0, 1]; looked up both ways. */
      distance?: Record<string, Record<string, number>>;
      /** Distance for pairs missing from the matrix (default 1). */
      defaultDistance?: number;
    }
  | {
      kind: 'interval';
      low: number;
      high: number;
      /** Distance outside the interval that counts as a full error (default 1). */
      scale?: number;
    }
  | {
      kind: 'set';
      /** Items a list output (e.g. a differential) must contain. */
      mustInclude: string[];
      /** Items it must not contain. */
      mustExclude?: string[];
    };

export interface OutcomeLikelihood {
  label: string;
  /** P(outcome | disease present). */
  pGivenD: number;
  /** P(outcome | disease absent). */
  pGivenNotD: number;
}

export interface AcquisitionOption {
  id: string;
  cost: number;
  outcomes: OutcomeLikelihood[];
}

export type StepOutput = string | number | string[];

/** Readable names for the step types the schema documents (docs/EVALUATION.md). */
const STEP_TYPE_LABELS: Record<string, string> = {
  'problem-representation': 'Problem representation',
  differential: 'Differential diagnosis',
  'pretest-probability': 'Pre-test probability',
  'test-choice': 'Test choice',
  'test-interpretation': 'Test interpretation',
  localization: 'Localization',
  'committed-diagnosis': 'Committed diagnosis',
};

/** "problem-representation" → "Problem representation"; other types are split into words. */
export function stepTypeLabel(type: string): string {
  const known = STEP_TYPE_LABELS[type];
  if (known) return known;
  const words = type.replace(/[-_]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "inference" → "Inference"; "acquisition" (choosing a test) → "Test selection". */
export function stepKindLabel(kind: StepKind): string {
  return kind === 'acquisition' ? 'Test selection' : 'Inference';
}

export interface TraceStep {
  id: string;
  kind: StepKind;
  /** Step type, e.g. problem-representation, differential, localization, test-choice, committed-diagnosis. */
  type: string;
  output: StepOutput;
  acceptable?: AcceptableRegion;
  /** Belief in the working hypothesis before this step. */
  prior?: number;
  /** Likelihood ratio the step reports applying. */
  lr?: number;
  /** Belief after this step. */
  posterior?: number;
  /** Stated probability that this step's output is right. */
  confidence?: number;
  /** Cost of this step (acquisition); defaults to the chosen option's cost. */
  cost?: number;
  /** Explicit step weight λ (overrides type weights and position decay). */
  weight?: number;
  /** Acquisition: candidate actions. "stop" (no further test) is always implicitly available. */
  options?: AcquisitionOption[];
  /** Acquisition: treatment/test threshold t of the decision the test informs. */
  threshold?: number;
  /** Acquisition: cost weight κ in VOI (default 0). */
  kappa?: number;
  note?: string;
}

export interface Trace {
  schema: typeof TRACE_SCHEMA;
  caseId: string;
  modelId: string;
  condition: string;
  upstream: Upstream;
  confirmedDiagnosis?: string;
  description?: string;
  steps: TraceStep[];
}

export class TraceParseError extends Error {
  constructor(
    readonly path: string,
    readonly detail: string,
  ) {
    super(`${path}: ${detail}`);
    this.name = 'TraceParseError';
  }
}

type Obj = Record<string, unknown>;

const CONDITION_RE = /^(baseline|retrieval|oracle-upstream|prompt-variant-[0-9]+)$/;

function show(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === undefined) return 'nothing';
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

function fail(path: string, detail: string): never {
  throw new TraceParseError(path, detail);
}

function obj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, `expected an object, got ${show(v)}`);
  return v as Obj;
}

function allowOnly(o: Obj, path: string, keys: readonly string[]): void {
  for (const k of Object.keys(o)) {
    if (!keys.includes(k)) fail(path, `unknown field "${k}" (allowed: ${keys.join(', ')})`);
  }
}

function str(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.trim() === '') fail(path, `expected a non-empty string, got ${show(v)}`);
  return v;
}

function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, `expected a finite number, got ${show(v)}`);
  return v;
}

function prob(v: unknown, path: string): number {
  if (typeof v !== 'number' || !(v >= 0 && v <= 1)) fail(path, `expected a probability in [0, 1], got ${show(v)}`);
  return v;
}

function positive(v: unknown, path: string): number {
  const n = num(v, path);
  if (!(n > 0)) fail(path, `expected a number > 0, got ${n}`);
  return n;
}

function nonNeg(v: unknown, path: string): number {
  const n = num(v, path);
  if (n < 0) fail(path, `expected a number ≥ 0, got ${n}`);
  return n;
}

function strList(v: unknown, path: string, allowEmpty = false): string[] {
  if (!Array.isArray(v)) fail(path, `expected an array of strings, got ${show(v)}`);
  if (!allowEmpty && v.length === 0) fail(path, 'expected at least one entry');
  return v.map((x, i) => str(x, `${path}[${i}]`));
}

function parseRegion(v: unknown, path: string): AcceptableRegion {
  const o = obj(v, path);
  const kind = o.kind;
  if (kind === 'categorical') {
    allowOnly(o, path, ['kind', 'values', 'distance', 'defaultDistance']);
    const out: AcceptableRegion = { kind, values: strList(o.values, `${path}.values`) };
    if (o.distance !== undefined) {
      const d = obj(o.distance, `${path}.distance`);
      const m: Record<string, Record<string, number>> = {};
      for (const [from, row] of Object.entries(d)) {
        const r = obj(row, `${path}.distance.${from}`);
        m[from] = {};
        for (const [to, val] of Object.entries(r)) m[from]![to] = prob(val, `${path}.distance.${from}.${to}`);
      }
      out.distance = m;
    }
    if (o.defaultDistance !== undefined) out.defaultDistance = prob(o.defaultDistance, `${path}.defaultDistance`);
    return out;
  }
  if (kind === 'interval') {
    allowOnly(o, path, ['kind', 'low', 'high', 'scale']);
    const low = num(o.low, `${path}.low`);
    const high = num(o.high, `${path}.high`);
    if (!(low <= high)) fail(path, `low (${low}) must be ≤ high (${high})`);
    const out: AcceptableRegion = { kind, low, high };
    if (o.scale !== undefined) out.scale = positive(o.scale, `${path}.scale`);
    return out;
  }
  if (kind === 'set') {
    allowOnly(o, path, ['kind', 'mustInclude', 'mustExclude']);
    const out: AcceptableRegion = { kind, mustInclude: strList(o.mustInclude, `${path}.mustInclude`, true) };
    if (o.mustExclude !== undefined) out.mustExclude = strList(o.mustExclude, `${path}.mustExclude`, true);
    if (out.mustInclude.length + (out.mustExclude?.length ?? 0) === 0) {
      fail(path, 'a set region needs at least one mustInclude or mustExclude item');
    }
    return out;
  }
  fail(`${path}.kind`, `expected "categorical", "interval" or "set", got ${show(kind)}`);
}

function parseOption(v: unknown, path: string): AcquisitionOption {
  const o = obj(v, path);
  allowOnly(o, path, ['id', 'label', 'cost', 'outcomes', 'sensitivity', 'specificity', 'lrPositive', 'lrNegative']);
  const id = str(o.id, `${path}.id`);
  if (id === 'stop') fail(`${path}.id`, '"stop" is reserved for "no further test"');
  const cost = o.cost === undefined ? 0 : nonNeg(o.cost, `${path}.cost`);
  const forms = [o.outcomes !== undefined, o.sensitivity !== undefined || o.specificity !== undefined, o.lrPositive !== undefined || o.lrNegative !== undefined].filter(Boolean).length;
  if (forms !== 1) {
    fail(path, 'give exactly one of: outcomes[], sensitivity + specificity, or lrPositive + lrNegative');
  }
  let outcomes: OutcomeLikelihood[];
  if (o.outcomes !== undefined) {
    if (!Array.isArray(o.outcomes) || o.outcomes.length === 0) fail(`${path}.outcomes`, 'expected a non-empty array');
    outcomes = o.outcomes.map((x, i) => {
      const p = `${path}.outcomes[${i}]`;
      const oo = obj(x, p);
      allowOnly(oo, p, ['label', 'pGivenD', 'pGivenNotD']);
      return { label: str(oo.label, `${p}.label`), pGivenD: prob(oo.pGivenD, `${p}.pGivenD`), pGivenNotD: prob(oo.pGivenNotD, `${p}.pGivenNotD`) };
    });
    for (const key of ['pGivenD', 'pGivenNotD'] as const) {
      const s = outcomes.reduce((a, x) => a + x[key], 0);
      if (Math.abs(s - 1) > 1e-6) fail(`${path}.outcomes`, `${key} must sum to 1 (got ${Number(s.toFixed(6))})`);
    }
  } else if (o.sensitivity !== undefined || o.specificity !== undefined) {
    const sens = prob(o.sensitivity, `${path}.sensitivity`);
    const spec = prob(o.specificity, `${path}.specificity`);
    outcomes = [
      { label: 'positive', pGivenD: sens, pGivenNotD: 1 - spec },
      { label: 'negative', pGivenD: 1 - sens, pGivenNotD: spec },
    ];
  } else {
    const lrp = positive(o.lrPositive, `${path}.lrPositive`);
    const lrn = nonNeg(o.lrNegative, `${path}.lrNegative`);
    if (!(lrp > 1 && lrn < 1)) fail(path, `need lrPositive > 1 and lrNegative < 1 (got ${lrp}, ${lrn})`);
    // LR+ = sens/(1 − spec), LR− = (1 − sens)/spec  ⇒  spec = (LR+ − 1)/(LR+ − LR−), sens = LR+·(1 − spec)
    const spec = (lrp - 1) / (lrp - lrn);
    const sens = lrp * (1 - spec);
    outcomes = [
      { label: 'positive', pGivenD: sens, pGivenNotD: 1 - spec },
      { label: 'negative', pGivenD: 1 - sens, pGivenNotD: spec },
    ];
  }
  return { id, cost, outcomes };
}

const STEP_KEYS = [
  'id',
  'kind',
  'type',
  'output',
  'acceptable',
  'prior',
  'lr',
  'posterior',
  'confidence',
  'cost',
  'weight',
  'options',
  'threshold',
  'kappa',
  'note',
] as const;

function parseOutput(v: unknown, path: string): StepOutput {
  if (typeof v === 'number') return num(v, path);
  if (typeof v === 'string') return str(v, path);
  if (Array.isArray(v)) return strList(v, path, true);
  fail(path, `expected a string, number or array of strings, got ${show(v)}`);
}

function parseStep(v: unknown, path: string): TraceStep {
  const o = obj(v, path);
  allowOnly(o, path, STEP_KEYS);
  const id = str(o.id, `${path}.id`);
  const kind = o.kind;
  if (kind !== 'inference' && kind !== 'acquisition') {
    fail(`${path}.kind`, `expected "inference" or "acquisition", got ${show(kind)}`);
  }
  const step: TraceStep = { id, kind, type: str(o.type, `${path}.type`), output: parseOutput(o.output, `${path}.output`) };
  if (o.acceptable !== undefined) {
    const r = parseRegion(o.acceptable, `${path}.acceptable`);
    if (r.kind === 'interval' && typeof step.output !== 'number') {
      fail(`${path}.output`, 'an interval region needs a numeric output');
    }
    if (r.kind === 'categorical' && typeof step.output !== 'string') {
      fail(`${path}.output`, 'a categorical region needs a string output');
    }
    if (r.kind === 'set' && !Array.isArray(step.output)) {
      fail(`${path}.output`, 'a set region needs a list output');
    }
    step.acceptable = r;
  }
  if (o.prior !== undefined) step.prior = prob(o.prior, `${path}.prior`);
  if (o.lr !== undefined) step.lr = nonNeg(o.lr, `${path}.lr`);
  if (o.posterior !== undefined) step.posterior = prob(o.posterior, `${path}.posterior`);
  if (o.confidence !== undefined) step.confidence = prob(o.confidence, `${path}.confidence`);
  if (o.cost !== undefined) step.cost = nonNeg(o.cost, `${path}.cost`);
  if (o.weight !== undefined) step.weight = nonNeg(o.weight, `${path}.weight`);
  if (o.threshold !== undefined) {
    const t = prob(o.threshold, `${path}.threshold`);
    if (t === 0 || t === 1) fail(`${path}.threshold`, 'expected a threshold strictly between 0 and 1');
    step.threshold = t;
  }
  if (o.kappa !== undefined) step.kappa = nonNeg(o.kappa, `${path}.kappa`);
  if (o.note !== undefined) step.note = str(o.note, `${path}.note`);
  if (o.options !== undefined) {
    if (kind !== 'acquisition') fail(`${path}.options`, 'only acquisition steps take options');
    if (!Array.isArray(o.options) || o.options.length === 0) fail(`${path}.options`, 'expected a non-empty array');
    step.options = o.options.map((x, i) => parseOption(x, `${path}.options[${i}]`));
    const ids = step.options.map((x) => x.id);
    ids.forEach((x, i) => {
      if (ids.indexOf(x) !== i) fail(`${path}.options[${i}].id`, `duplicate option id "${x}"`);
    });
    if (typeof step.output !== 'string' || (step.output !== 'stop' && !ids.includes(step.output))) {
      fail(`${path}.output`, `${show(step.output)} is not one of the options (${[...ids, 'stop'].join(', ')})`);
    }
    if (step.prior === undefined) fail(`${path}.prior`, 'acquisition steps with options need the current belief as prior');
    if (step.threshold === undefined) fail(`${path}.threshold`, 'acquisition steps with options need the decision threshold');
  }
  return step;
}

const TRACE_KEYS = ['schema', 'caseId', 'modelId', 'condition', 'upstream', 'confirmedDiagnosis', 'description', 'steps'] as const;

function parseTrace(v: unknown, path: string, inheritedSchema: boolean): Trace {
  const o = obj(v, path);
  allowOnly(o, path, TRACE_KEYS);
  if (!(inheritedSchema && o.schema === undefined) && o.schema !== TRACE_SCHEMA) {
    fail(`${path}.schema`, `expected "${TRACE_SCHEMA}", got ${show(o.schema)}`);
  }
  const condition = str(o.condition, `${path}.condition`);
  if (!CONDITION_RE.test(condition)) {
    fail(`${path}.condition`, `expected baseline, retrieval, oracle-upstream or prompt-variant-<k>, got ${show(condition)}`);
  }
  let upstream: Upstream = condition === 'oracle-upstream' ? 'oracle' : 'own';
  if (o.upstream !== undefined) {
    if (o.upstream !== 'own' && o.upstream !== 'oracle') {
      fail(`${path}.upstream`, `expected "own" or "oracle", got ${show(o.upstream)}`);
    }
    if (condition === 'oracle-upstream' && o.upstream !== 'oracle') {
      fail(`${path}.upstream`, 'condition "oracle-upstream" implies upstream "oracle"');
    }
    upstream = o.upstream;
  }
  if (!Array.isArray(o.steps)) fail(`${path}.steps`, `expected an array, got ${show(o.steps)}`);
  const steps = o.steps.map((s, i) => parseStep(s, `${path}.steps[${i}]`));
  const seen = new Set<string>();
  steps.forEach((s, i) => {
    if (seen.has(s.id)) fail(`${path}.steps[${i}].id`, `duplicate step id "${s.id}"`);
    seen.add(s.id);
  });
  const t: Trace = {
    schema: TRACE_SCHEMA,
    caseId: str(o.caseId, `${path}.caseId`),
    modelId: str(o.modelId, `${path}.modelId`),
    condition,
    upstream,
    steps,
  };
  if (o.confirmedDiagnosis !== undefined) t.confirmedDiagnosis = str(o.confirmedDiagnosis, `${path}.confirmedDiagnosis`);
  if (o.description !== undefined) t.description = str(o.description, `${path}.description`);
  return t;
}

/** Parse already-decoded JSON (one trace, an array, or a `{schema, traces}` wrapper). */
export function parseTraces(json: unknown): Trace[] {
  let traces: Trace[];
  if (Array.isArray(json)) traces = json.map((t, i) => parseTrace(t, `trace[${i}]`, false));
  else {
    const o = obj(json, 'file');
    if ('traces' in o) {
      allowOnly(o, 'file', ['schema', 'description', 'traces']);
      if (o.schema !== TRACE_SCHEMA) fail('file.schema', `expected "${TRACE_SCHEMA}", got ${show(o.schema)}`);
      if (!Array.isArray(o.traces)) fail('file.traces', `expected an array, got ${show(o.traces)}`);
      traces = o.traces.map((t, i) => parseTrace(t, `trace[${i}]`, true));
    } else traces = [parseTrace(o, 'trace[0]', false)];
  }
  // One run per (case, model, condition, upstream): a second one would be ambiguous.
  const seen = new Map<string, number>();
  traces.forEach((t, i) => {
    const k = JSON.stringify([t.caseId, t.modelId, t.condition, t.upstream]);
    const first = seen.get(k);
    if (first !== undefined) {
      fail(
        `trace[${i}]`,
        `a second ${t.condition} run (upstream ${t.upstream}) of case "${t.caseId}" for model "${t.modelId}" (first at trace[${first}])`,
      );
    }
    seen.set(k, i);
  });
  return traces;
}

/** Parse the text of a trace file. */
export function parseTraceFile(text: string): Trace[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new TraceParseError('file', `Invalid JSON (${(e as Error).message})`);
  }
  return parseTraces(json);
}
