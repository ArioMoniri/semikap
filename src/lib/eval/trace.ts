/**
 * Step-level scoring of diagnostic traces (`tamias.trace.v1`, see ./trace-schema).
 *
 * Adapts the step-level framework of mechanism-aware adaptation for clinical
 * diagnostic agents (Hassoon & Dredze): an encounter is graded step by step,
 * inference steps against an acceptable region and acquisition steps by value of
 * information; coherence and calibration are scored separately; and each failing
 * step gets the cheapest intervention that repairs it, on a ladder of nested
 * reachable-output sets B⁽¹⁾ ⊆ B⁽²⁾ ⊆ B⁽³⁾ (prompting ⊆ retrieval ⊆ retraining).
 *
 *   ℓ_i(a_i; R_i) = inf_{a* ∈ R_i} d_i(a_i, a*)                       inference step loss
 *   VOI(ω | b)    = E_o[U(b'_{ω,o})] − U(b) − κ·cost(ω)                acquisition value
 *   U(b)          = −min((1 − t)·b, t·(1 − b))                         Bayes-act utility at threshold t
 *   L(τ)          = Σ_inf λ_i ℓ_i + Σ_acq λ_i (1 − C_i) + β L_C + γ L_cal + η L_cost
 *
 * U(b) is minus the expected elementary loss ℓ_t of ./decision under the best
 * action, so acquisition grading and calibration scoring use the same costs.
 * Formulas and conventions: docs/EVALUATION.md.
 *
 * Pure and deterministic.
 */

import { thresholdScorer, type ThresholdWeight } from './decision';
import type { AcceptableRegion, AcquisitionOption, StepOutput, Trace, TraceStep } from './trace-schema';
import { maxOf, minOf } from '../stats/extent';

// --- Step losses ------------------------------------------------------------

function norm(s: string): string {
  return s.trim().toLowerCase();
}

function lookupDistance(
  matrix: Record<string, Record<string, number>> | undefined,
  a: string,
  b: string,
): number | undefined {
  if (!matrix) return undefined;
  for (const [from, row] of Object.entries(matrix)) {
    for (const [to, d] of Object.entries(row)) {
      const f = norm(from);
      const t = norm(to);
      if ((f === a && t === b) || (f === b && t === a)) return d;
    }
  }
  return undefined;
}

/** ℓ(a; R) ∈ [0, 1]: zero inside the acceptable region, the distance to it outside. */
export function inferenceStepLoss(output: StepOutput, region: AcceptableRegion): number {
  if (region.kind === 'categorical') {
    if (typeof output !== 'string') throw new Error('A categorical region needs a string output.');
    const a = norm(output);
    const values = region.values.map(norm);
    if (values.includes(a)) return 0;
    let best = Infinity;
    for (const v of values) best = Math.min(best, lookupDistance(region.distance, a, v) ?? region.defaultDistance ?? 1);
    return Math.min(1, best);
  }
  if (region.kind === 'interval') {
    if (typeof output !== 'number') throw new Error('An interval region needs a numeric output.');
    const dist = output < region.low ? region.low - output : output > region.high ? output - region.high : 0;
    return Math.min(1, dist / (region.scale ?? 1));
  }
  if (!Array.isArray(output)) throw new Error('A set region needs a list output.');
  const have = new Set(output.map(norm));
  const inc = region.mustInclude.map(norm);
  const exc = (region.mustExclude ?? []).map(norm);
  const missing = inc.filter((x) => !have.has(x)).length;
  const wrong = exc.filter((x) => have.has(x)).length;
  return (missing + wrong) / (inc.length + exc.length);
}

// --- Bayes and value of information ----------------------------------------

/** Posterior probability from prior probability and likelihood ratio (odds form). */
export function bayesPosterior(prior: number, lr: number): number {
  if (prior === 0) return 0;
  if (prior === 1) return 1;
  const odds = (prior / (1 - prior)) * lr;
  return odds === Infinity ? 1 : odds / (1 + odds);
}

/** U(b) = −min((1 − t)·b, t·(1 − b)): minus the expected loss of the best act at belief b. */
function decisionUtility(b: number, threshold: number): number {
  return -Math.min((1 - threshold) * b, threshold * (1 - b));
}

/** VOI(ω | b) = Σ_o P(o) U(b'_o) − U(b) − κ·cost(ω), with b'_o from Bayes' rule. */
export function valueOfInformation(
  belief: number,
  option: Pick<AcquisitionOption, 'outcomes'> & { cost?: number },
  ctx: { threshold: number; kappa?: number },
): number {
  let eu = 0;
  for (const o of option.outcomes) {
    const pd = belief * o.pGivenD;
    const pn = (1 - belief) * o.pGivenNotD;
    const po = pd + pn;
    if (po <= 0) continue;
    eu += po * decisionUtility(pd / po, ctx.threshold);
  }
  return eu - decisionUtility(belief, ctx.threshold) - (ctx.kappa ?? 0) * (option.cost ?? 0);
}

export interface AcquisitionGrade {
  /** C ∈ [0, 1]. */
  credit: number;
  /** VOI per option id, including "stop" (= 0). */
  voi: Record<string, number>;
  bestOption: string;
}

/**
 * Credit for an acquisition choice: (VOI(chosen) − min VOI)/(max VOI − min VOI) over the
 * options plus "stop" (VOI 0). 1 when the chosen action is (one of) the best.
 */
function gradeAcquisition(step: TraceStep): AcquisitionGrade | null {
  if (!step.options || step.prior === undefined || step.threshold === undefined) return null;
  const voi: Record<string, number> = { stop: 0 };
  for (const o of step.options) {
    voi[o.id] = valueOfInformation(step.prior, o, { threshold: step.threshold, kappa: step.kappa ?? 0 });
  }
  const vals = Object.values(voi);
  const max = maxOf(vals);
  const min = minOf(vals);
  const bestOption = Object.keys(voi).find((k) => voi[k] === max)!;
  const chosen = voi[String(step.output)];
  if (chosen === undefined) {
    throw new Error(
      `Step ${step.id} (${step.type}): output ${JSON.stringify(step.output)} is not one of the options (${Object.keys(voi)
        .filter((k) => k !== 'stop')
        .concat('stop')
        .join(', ')}).`,
    );
  }
  const credit = max - min < 1e-12 ? 1 : (chosen - min) / (max - min);
  return { credit, voi, bestOption };
}

// --- Coherence --------------------------------------------------------------

export type CoherenceCheck =
  | 'bayes-update'
  | 'belief-chain'
  | 'confidence-posterior'
  | 'differential-membership'
  | 'acquisition-after-commitment';

export interface CoherenceIssue {
  check: CoherenceCheck;
  stepId: string;
  message: string;
}

export interface CoherenceReport {
  /** Number of checks that applied to this trace. */
  checks: number;
  issues: CoherenceIssue[];
}

const f3 = (x: number) => x.toFixed(3);
const lrFmt = (x: number) => String(Number(x.toPrecision(4)));

function isCommitment(s: TraceStep): boolean {
  return s.kind === 'inference' && /committed|final[-_ ]?diagnosis/i.test(s.type);
}

function isDifferential(s: TraceStep): boolean {
  return s.kind === 'inference' && /differential/i.test(s.type) && Array.isArray(s.output);
}

/** Index of the committed-diagnosis step (or the last inference step), −1 if none. */
function finalStepIndex(steps: readonly TraceStep[]): number {
  for (let i = steps.length - 1; i >= 0; i--) if (isCommitment(steps[i]!)) return i;
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i]!.kind === 'inference') return i;
  return -1;
}

/**
 * Internal-consistency checks, each returning the specific inconsistency:
 *  - bayes-update: stated posterior = prior updated by the reported LR (± tolerance);
 *  - belief-chain: a step's prior equals the latest earlier stated posterior;
 *  - confidence-posterior: stated confidence agrees with the stated posterior;
 *  - differential-membership: the committed diagnosis was in the latest differential;
 *  - acquisition-after-commitment: no test is ordered after committing.
 */
export function coherenceChecks(trace: Trace, opts: { tolerance?: number } = {}): CoherenceReport {
  const tol = opts.tolerance ?? 0.02;
  const issues: CoherenceIssue[] = [];
  let checks = 0;
  const label = (s: TraceStep) => `Step ${s.id} (${s.type})`;
  let lastPosterior: { value: number; step: TraceStep } | null = null;
  let lastDifferential: TraceStep | null = null;
  const steps = trace.steps;

  for (const s of steps) {
    if (s.prior !== undefined && s.lr !== undefined && s.posterior !== undefined) {
      checks++;
      const expected = bayesPosterior(s.prior, s.lr);
      const diff = Math.abs(expected - s.posterior);
      if (diff > tol) {
        issues.push({
          check: 'bayes-update',
          stepId: s.id,
          message: `${label(s)}: stated posterior ${f3(s.posterior)} but prior ${f3(s.prior)} × LR ${lrFmt(s.lr)} gives ${f3(expected)} (difference ${f3(diff)} > tolerance ${f3(tol)}).`,
        });
      }
    }
    if (s.prior !== undefined && lastPosterior) {
      checks++;
      const diff = Math.abs(s.prior - lastPosterior.value);
      if (diff > tol) {
        issues.push({
          check: 'belief-chain',
          stepId: s.id,
          message: `${label(s)}: starts from prior ${f3(s.prior)} but step ${lastPosterior.step.id} ended at posterior ${f3(lastPosterior.value)}.`,
        });
      }
    }
    if (s.confidence !== undefined && s.posterior !== undefined) {
      checks++;
      const diff = Math.abs(s.confidence - s.posterior);
      if (diff > tol) {
        issues.push({
          check: 'confidence-posterior',
          stepId: s.id,
          message: `${label(s)}: stated confidence ${f3(s.confidence)} disagrees with its posterior ${f3(s.posterior)}.`,
        });
      }
    }
    if (isCommitment(s) && typeof s.output === 'string' && lastDifferential) {
      checks++;
      const dx = (lastDifferential.output as string[]).map(norm);
      if (!dx.includes(norm(s.output))) {
        issues.push({
          check: 'differential-membership',
          stepId: s.id,
          message: `${label(s)}: committed diagnosis "${s.output}" was not in the differential of step ${lastDifferential.id}.`,
        });
      }
    }
    if (s.posterior !== undefined) lastPosterior = { value: s.posterior, step: s };
    if (isDifferential(s)) lastDifferential = s;
  }

  // One check per acquisition step (each either precedes the commitment or not), so
  // issues ≤ checks and L_C stays in [0, 1].
  const commitIdx = steps.findIndex(isCommitment);
  if (commitIdx >= 0) {
    checks += steps.filter((s) => s.kind === 'acquisition').length;
    const late = steps.slice(commitIdx + 1).filter((s) => s.kind === 'acquisition');
    for (const s of late) {
      issues.push({
        check: 'acquisition-after-commitment',
        stepId: s.id,
        message: `${label(s)}: test ordered after the diagnosis was committed in step ${steps[commitIdx]!.id}.`,
      });
    }
  }
  return { checks, issues };
}

// --- Encounter loss ---------------------------------------------------------

export interface EncounterConfig {
  /** λ multiplier per position: λ_i ∝ decay^i (early pivotal steps weigh more). Default 0.85. */
  positionDecay?: number;
  /** Per-step-type weight multipliers (default 1). */
  typeWeights?: Record<string, number>;
  /** Normalise step weights to sum to 1 (default true). */
  normalize?: boolean;
  /** Coherence weight β (default 0.25). */
  beta?: number;
  /** Calibration weight γ (default 0.25). */
  gamma?: number;
  /** Cost weight η (default 0.1). */
  eta?: number;
  /** Total acquisition cost that counts as L_cost = 1 (default 1). */
  costScale?: number;
  /** Threshold weighting for the calibration score (default uniform = Brier/2). */
  nu?: ThresholdWeight;
  /** Probability tolerance for coherence checks (default 0.02). */
  tolerance?: number;
}

export interface StepScore {
  id: string;
  type: string;
  kind: TraceStep['kind'];
  /** ℓ_i for inference steps, 1 − C_i for acquisition steps. */
  loss: number;
  /** Normalised λ_i. */
  weight: number;
  credit?: number;
  voi?: Record<string, number>;
  bestOption?: string;
}

export type FinalOutcome = 'reasonable-and-confirmed' | 'careful-miss' | 'lucky-hit' | 'unreasonable-miss' | 'unjudged';

export interface FinalJudgement {
  stepId: string | null;
  output: StepOutput | null;
  /** Inside the acceptable region (what was reasonable given the evidence). */
  reasonable: boolean | null;
  /** Equal to the confirmed diagnosis (tracked separately). */
  confirmed: boolean | null;
  outcome: FinalOutcome;
}

export interface TraceScore {
  caseId: string;
  modelId: string;
  condition: string;
  upstream: Trace['upstream'];
  /** Graded steps only (those with an acceptable region or acquisition options). */
  steps: StepScore[];
  coherence: CoherenceReport;
  components: {
    /** Σ λ_i ℓ_i + Σ λ_i (1 − C_i). */
    steps: number;
    /** L_C = issues / checks. */
    coherence: number;
    /** L_cal = mean S_ν(confidence, step correct) over steps with a stated confidence. */
    calibration: number;
    /** L_cost = Σ acquisition cost / costScale. */
    cost: number;
  };
  /** L(τ). */
  loss: number;
  final: FinalJudgement;
}

function stepLoss(s: TraceStep): { loss: number; grade?: AcquisitionGrade } | null {
  if (s.kind === 'acquisition') {
    const g = gradeAcquisition(s);
    if (g) return { loss: 1 - g.credit, grade: g };
  }
  if (s.acceptable) return { loss: inferenceStepLoss(s.output, s.acceptable) };
  return null;
}

/** Score one trace: per-step losses, coherence, calibration, cost and L(τ). */
export function scoreTrace(trace: Trace, cfg: EncounterConfig = {}): TraceScore {
  const decay = cfg.positionDecay ?? 0.85;
  const beta = cfg.beta ?? 0.25;
  const gamma = cfg.gamma ?? 0.25;
  const eta = cfg.eta ?? 0.1;
  const costScale = cfg.costScale ?? 1;
  const calScore = thresholdScorer(cfg.nu ?? { kind: 'uniform' });

  const graded: StepScore[] = [];
  const raw: number[] = [];
  const calib: number[] = [];
  let cost = 0;
  for (const s of trace.steps) {
    if (s.kind === 'acquisition') {
      const chosen = s.options?.find((o) => o.id === s.output);
      cost += s.cost ?? chosen?.cost ?? 0;
    }
    const r = stepLoss(s);
    if (!r) continue;
    const pos = graded.length;
    raw.push(s.weight ?? (cfg.typeWeights?.[s.type] ?? 1) * decay ** pos);
    const sc: StepScore = { id: s.id, type: s.type, kind: s.kind, loss: r.loss, weight: 0 };
    if (r.grade) {
      sc.credit = r.grade.credit;
      sc.voi = r.grade.voi;
      sc.bestOption = r.grade.bestOption;
    }
    graded.push(sc);
    if (s.confidence !== undefined) calib.push(calScore(s.confidence, r.loss === 0 ? 1 : 0));
  }
  const total = raw.reduce((a, b) => a + b, 0);
  const normalize = cfg.normalize ?? true;
  graded.forEach((g, i) => {
    g.weight = normalize ? (total > 0 ? raw[i]! / total : 0) : raw[i]!;
  });

  const coherence = coherenceChecks(trace, { tolerance: cfg.tolerance });
  const components = {
    steps: graded.reduce((a, g) => a + g.weight * g.loss, 0),
    coherence: coherence.checks > 0 ? coherence.issues.length / coherence.checks : 0,
    calibration: calib.length ? calib.reduce((a, b) => a + b, 0) / calib.length : 0,
    cost: cost / costScale,
  };
  const loss = components.steps + beta * components.coherence + gamma * components.calibration + eta * components.cost;

  // Final diagnosis: reasonable (acceptable region) vs confirmed, tracked separately.
  const fi = finalStepIndex(trace.steps);
  const fs = fi >= 0 ? trace.steps[fi]! : null;
  const reasonable = fs?.acceptable ? inferenceStepLoss(fs.output, fs.acceptable) === 0 : null;
  const confirmed =
    fs && trace.confirmedDiagnosis !== undefined && typeof fs.output === 'string'
      ? norm(fs.output) === norm(trace.confirmedDiagnosis)
      : null;
  let outcome: FinalOutcome = 'unjudged';
  // Only incoherence in the steps that led to the diagnosis (up to and including the
  // committed step) makes a correct answer "lucky"; a test ordered afterwards does not.
  const upstreamIds = new Set(trace.steps.slice(0, fi + 1).map((x) => x.id));
  const incoherentUpstream = coherence.issues.some(
    (i) => i.check !== 'acquisition-after-commitment' && upstreamIds.has(i.stepId),
  );
  if (reasonable !== null && confirmed !== null) {
    if (confirmed && (!reasonable || incoherentUpstream)) outcome = 'lucky-hit';
    else if (confirmed) outcome = 'reasonable-and-confirmed';
    else outcome = reasonable ? 'careful-miss' : 'unreasonable-miss';
  }

  return {
    caseId: trace.caseId,
    modelId: trace.modelId,
    condition: trace.condition,
    upstream: trace.upstream,
    steps: graded,
    coherence,
    components,
    loss,
    final: { stepId: fs?.id ?? null, output: fs?.output ?? null, reasonable, confirmed, outcome },
  };
}

// --- Cheapest fix -----------------------------------------------------------

export type Verdict =
  | 'ok'
  | 'prompt-fixable'
  | 'retrieval-fixable'
  | 'improved-by-prompt'
  | 'improved-by-retrieval'
  | 'capability-bound'
  | 'untested';
export type Origin = 'none' | 'own' | 'inherited' | 'unknown';

export const VERDICTS: readonly Verdict[] = [
  'ok',
  'prompt-fixable',
  'retrieval-fixable',
  'improved-by-prompt',
  'improved-by-retrieval',
  'capability-bound',
  'untested',
];
const ORIGINS: readonly Origin[] = ['none', 'own', 'inherited', 'unknown'];

/** Ladder level ℓ*: 0 = already acceptable, 1 = prompting, 2 = retrieval, 3 = retraining. */
const LEVEL: Record<Verdict, number | null> = {
  ok: 0,
  'prompt-fixable': 1,
  'retrieval-fixable': 2,
  'improved-by-prompt': null,
  'improved-by-retrieval': null,
  'capability-bound': 3,
  untested: null,
};

export interface FixConfig extends EncounterConfig {
  /** Step loss at or below this counts as acceptable (default 0). */
  okTolerance?: number;
  /**
   * When > 0, an intervention that cuts the loss to ≤ this fraction of the baseline loss
   * without reaching okTolerance is reported as improved-by-prompt / improved-by-retrieval
   * (not as a fix). Default 0: only full repairs count.
   */
  improvementRatio?: number;
}

export interface StepFix {
  stepId: string;
  type: string;
  baselineLoss: number;
  verdict: Verdict;
  level: number | null;
  /** Condition that repaired the step (for prompt/retrieval verdicts). */
  fixedBy?: string;
  /** Own error vs error inherited from upstream steps (from the oracle-upstream run). */
  origin: Origin;
  /** The same ladder evaluated on the oracle-upstream runs, when present. */
  oracleVerdict?: Verdict;
}

export interface EncounterFix {
  caseId: string;
  modelId: string;
  /** Score of the baseline (own-upstream) trace. */
  baseline: TraceScore | null;
  steps: StepFix[];
  error?: string;
}

function lossById(score: TraceScore): Map<string, number> {
  return new Map(score.steps.map((s) => [s.id, s.loss]));
}

interface Arm {
  baseline?: TraceScore;
  prompts: TraceScore[];
  retrieval: TraceScore[];
}

function ladder(
  stepId: string,
  baselineLoss: number,
  arm: Arm,
  ok: (l: number) => boolean,
  ratio: number,
): { verdict: Verdict; fixedBy?: string } {
  if (ok(baselineLoss)) return { verdict: 'ok' };
  const repaired = (l: number | undefined) => l !== undefined && ok(l);
  const improved = (l: number | undefined) => ratio > 0 && l !== undefined && l <= ratio * baselineLoss;
  for (const p of arm.prompts) {
    if (repaired(lossById(p).get(stepId))) return { verdict: 'prompt-fixable', fixedBy: p.condition };
  }
  for (const r of arm.retrieval) {
    if (repaired(lossById(r).get(stepId))) return { verdict: 'retrieval-fixable', fixedBy: r.condition };
  }
  for (const p of arm.prompts) {
    if (improved(lossById(p).get(stepId))) return { verdict: 'improved-by-prompt', fixedBy: p.condition };
  }
  for (const r of arm.retrieval) {
    if (improved(lossById(r).get(stepId))) return { verdict: 'improved-by-retrieval', fixedBy: r.condition };
  }
  const triedPrompt = arm.prompts.some((p) => lossById(p).has(stepId));
  const triedRetrieval = arm.retrieval.some((r) => lossById(r).has(stepId));
  return { verdict: triedPrompt && triedRetrieval ? 'capability-bound' : 'untested' };
}

/**
 * Cheapest-fix verdict for every graded step of every (case, model) encounter.
 *
 * For a step that fails in the baseline run: prompt-fixable if some prompt variant
 * repairs it (loss ≤ okTolerance); otherwise retrieval-fixable if the retrieval run
 * repairs it; otherwise (only when improvementRatio > 0) improved-by-prompt /
 * improved-by-retrieval for a partial reduction; otherwise capability-bound when both
 * were tried, untested when either is missing. Steps are matched across runs by id.
 * The same ladder is run on the oracle-upstream traces (oracleVerdict), and
 * origin = inherited when the step is acceptable once its upstream inputs are correct.
 */
export function cheapestFix(traces: readonly Trace[], cfg: FixConfig = {}): EncounterFix[] {
  const tolOk = cfg.okTolerance ?? 0;
  const ratio = cfg.improvementRatio ?? 0;
  const ok = (l: number) => l <= tolOk + 1e-12;
  const groups = new Map<string, Trace[]>();
  for (const t of traces) {
    const k = JSON.stringify([t.caseId, t.modelId]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(t);
  }
  const out: EncounterFix[] = [];
  for (const group of groups.values()) {
    const { caseId, modelId } = group[0]!;
    const runs = new Map<string, number>();
    for (const t of group) {
      const k = `${t.condition} (upstream ${t.upstream})`;
      runs.set(k, (runs.get(k) ?? 0) + 1);
    }
    const dup = [...runs].find(([, n]) => n > 1);
    if (dup) {
      out.push({
        caseId,
        modelId,
        baseline: null,
        steps: [],
        error: `${dup[1]} runs for condition ${dup[0]} of case ${caseId}, model ${modelId}; keep one per condition.`,
      });
      continue;
    }
    let scored: TraceScore[];
    try {
      scored = group.map((t) => scoreTrace(t, cfg));
    } catch (e) {
      out.push({ caseId, modelId, baseline: null, steps: [], error: (e as Error).message });
      continue;
    }
    const arm = (up: Trace['upstream']): Arm => ({
      baseline: scored.find(
        (s) => s.upstream === up && (s.condition === 'baseline' || s.condition === 'oracle-upstream'),
      ),
      prompts: scored.filter((s) => s.upstream === up && s.condition.startsWith('prompt-variant-')),
      retrieval: scored.filter((s) => s.upstream === up && s.condition === 'retrieval'),
    });
    const own = arm('own');
    const oracle = arm('oracle');
    if (!own.baseline) {
      out.push({ caseId, modelId, baseline: null, steps: [], error: `No baseline trace for case ${caseId}, model ${modelId}.` });
      continue;
    }
    const oracleLoss = oracle.baseline ? lossById(oracle.baseline) : null;
    const steps: StepFix[] = own.baseline.steps.map((s) => {
      const v = ladder(s.id, s.loss, own, ok, ratio);
      const fix: StepFix = {
        stepId: s.id,
        type: s.type,
        baselineLoss: s.loss,
        verdict: v.verdict,
        level: LEVEL[v.verdict],
        origin: 'none',
      };
      if (v.fixedBy) fix.fixedBy = v.fixedBy;
      if (!ok(s.loss)) {
        const lo = oracleLoss?.get(s.id);
        fix.origin = lo === undefined ? 'unknown' : ok(lo) ? 'inherited' : 'own';
      }
      const ol = oracleLoss?.get(s.id);
      if (oracle.baseline && ol !== undefined) fix.oracleVerdict = ladder(s.id, ol, oracle, ok, ratio).verdict;
      return fix;
    });
    out.push({ caseId, modelId, baseline: own.baseline, steps });
  }
  return out;
}

export interface FixMap {
  /** Step types in order of first appearance. */
  stepTypes: string[];
  counts: Record<string, Record<Verdict, number>>;
  origins: Record<string, Record<Origin, number>>;
  totals: Record<Verdict, number>;
  /** Encounters (case × model) that contributed. */
  encounters: number;
}

/** Aggregate cheapest-fix verdicts across encounters: counts by step type × verdict (and × origin). */
export function fixMap(fixes: readonly EncounterFix[], opts: { modelId?: string } = {}): FixMap {
  const zeroV = () => Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<Verdict, number>;
  const zeroO = () => Object.fromEntries(ORIGINS.map((v) => [v, 0])) as Record<Origin, number>;
  const m: FixMap = { stepTypes: [], counts: {}, origins: {}, totals: zeroV(), encounters: 0 };
  for (const f of fixes) {
    if (opts.modelId !== undefined && f.modelId !== opts.modelId) continue;
    if (f.error) continue;
    m.encounters++;
    for (const s of f.steps) {
      if (!m.counts[s.type]) {
        m.stepTypes.push(s.type);
        m.counts[s.type] = zeroV();
        m.origins[s.type] = zeroO();
      }
      m.counts[s.type]![s.verdict]++;
      m.origins[s.type]![s.origin]++;
      m.totals[s.verdict]++;
    }
  }
  return m;
}
