/**
 * Step-level trace scoring (tamias.trace.v1): schema parsing, per-step losses,
 * Bayesian value of information, coherence checks, encounter loss, cheapest-fix
 * verdicts and the fix map.
 *
 * VOI reference values were computed with exact rational arithmetic in Python
 * (fractions.Fraction) from VOI(ω|b) = Σ_o P(o)·U(b'_o) − U(b) − κ·cost(ω),
 * U(b) = −min((1 − t)·b, t·(1 − b)):
 *   b = 1/4, t = 0.15, κ = 0.01: CTPA (sens .83, spec .96, cost 1)   → 99/1600  = 0.061875
 *                                 D-dimer (sens .95, spec .40, cost .2) → 259/8000 = 0.032375
 *   b = 0.4, t = 0.3, κ = 0, three outcomes (.6/.1, .3/.3, .1/.6)       → 2/25     = 0.08
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseTraceFile,
  parseTraces,
  stepKindLabel,
  stepTypeLabel,
  TRACE_SCHEMA,
  TraceParseError,
  type Trace,
} from '../src/lib/eval/trace-schema';
import {
  bayesPosterior,
  cheapestFix,
  coherenceChecks,
  fixMap,
  inferenceStepLoss,
  scoreTrace,
  valueOfInformation,
} from '../src/lib/eval/trace';

const EXAMPLE = readFileSync(join(__dirname, '..', 'examples', 'traces', 'pe-workup.json'), 'utf8');

const base = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
  schema: TRACE_SCHEMA,
  caseId: 'c1',
  modelId: 'm1',
  condition: 'baseline',
  steps,
  ...extra,
});

describe('trace schema parser', () => {
  it('parses the shipped example file', () => {
    const traces = parseTraceFile(EXAMPLE);
    expect(traces).toHaveLength(8);
    expect(traces[0]!.upstream).toBe('own');
    expect(traces[3]!.upstream).toBe('oracle');
    // LR form is converted to outcome likelihoods.
    const ctpa = traces[4]!.steps[1]!.options![0]!;
    expect(ctpa.outcomes[0]!.pGivenD).toBeCloseTo(0.83, 12);
    expect(ctpa.outcomes[0]!.pGivenNotD).toBeCloseTo(0.04, 12);
  });

  it('accepts a single trace object or an array', () => {
    const one = base([{ id: 's1', kind: 'inference', type: 'differential', output: 'x' }]);
    expect(parseTraces(one)).toHaveLength(1);
    expect(parseTraces([one, { ...one, condition: 'retrieval' }])).toHaveLength(2);
  });

  it.each([
    ['not json', 'Invalid JSON'],
    ['{"schema":"tamias.trace.v0","caseId":"c","modelId":"m","condition":"baseline","steps":[]}', 'schema: expected "tamias.trace.v1"'],
  ])('rejects %s', (text, msg) => {
    expect(() => parseTraceFile(text)).toThrow(msg);
  });

  it('exposes the path and the detail separately for the error list', () => {
    try {
      parseTraces(base([{ id: 's1', kind: 'inference', type: 't', output: 'x', confidence: 1.5 }]));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TraceParseError);
      expect((e as TraceParseError).path).toBe('trace[0].steps[0].confidence');
      expect((e as TraceParseError).detail).toBe('expected a probability in [0, 1], got 1.5');
    }
  });

  it('reports the exact path of a bad field', () => {
    expect(() =>
      parseTraces(base([{ id: 's1', kind: 'inference', type: 't', output: 'x', confidence: 1.5 }])),
    ).toThrow('trace[0].steps[0].confidence: expected a probability in [0, 1], got 1.5');
    expect(() => parseTraces(base([{ id: 's1', kind: 'guess', type: 't', output: 'x' }]))).toThrow(
      'trace[0].steps[0].kind: expected "inference" or "acquisition", got "guess"',
    );
    expect(() => parseTraces(base([{ id: 's1', kind: 'inference', type: 't', output: 'x', typo: 1 }]))).toThrow(
      'trace[0].steps[0]: unknown field "typo"',
    );
    expect(() => parseTraces(base([], { condition: 'prompt-variant-x' }))).toThrow('trace[0].condition');
    expect(() =>
      parseTraces(
        base([
          { id: 's1', kind: 'inference', type: 't', output: 'x' },
          { id: 's1', kind: 'inference', type: 't', output: 'y' },
        ]),
      ),
    ).toThrow('trace[0].steps[1].id: duplicate step id "s1"');
    expect(() =>
      parseTraces(
        base([
          { id: 's1', kind: 'inference', type: 't', output: 'x', acceptable: { kind: 'interval', low: 0, high: 1 } },
        ]),
      ),
    ).toThrow('trace[0].steps[0].output: an interval region needs a numeric output');
    expect(() =>
      parseTraces(
        base([
          {
            id: 's1',
            kind: 'acquisition',
            type: 'test-choice',
            output: 'mri',
            prior: 0.2,
            threshold: 0.1,
            options: [{ id: 'ct', sensitivity: 0.9, specificity: 0.9 }],
          },
        ]),
      ),
    ).toThrow('trace[0].steps[0].output: "mri" is not one of the options (ct, stop)');
    expect(() =>
      parseTraces(
        base([
          {
            id: 's1',
            kind: 'acquisition',
            type: 'test-choice',
            output: 'ct',
            prior: 0.2,
            threshold: 0.1,
            options: [{ id: 'ct', outcomes: [{ label: '+', pGivenD: 0.9, pGivenNotD: 0.2 }] }],
          },
        ]),
      ),
    ).toThrow('trace[0].steps[0].options[0].outcomes: pGivenD must sum to 1 (got 0.9)');
    expect(() => parseTraces([base([]), base([])])).toThrow(
      'trace[1]: a second baseline run (upstream own) of case "c1" for model "m1" (first at trace[0])',
    );
    expect(() => parseTraces(base([], { condition: 'oracle-upstream', upstream: 'own' }))).toThrow(
      'trace[0].upstream: condition "oracle-upstream" implies upstream "oracle"',
    );
  });
});

describe('inferenceStepLoss', () => {
  it('categorical: 0 inside, distance-matrix minimum outside, default 1', () => {
    const r = {
      kind: 'categorical' as const,
      values: ['A', 'B'],
      distance: { C: { A: 0.6, B: 0.25 } },
    };
    expect(inferenceStepLoss('a', r)).toBe(0); // case-insensitive
    expect(inferenceStepLoss('C', r)).toBe(0.25);
    expect(inferenceStepLoss('D', r)).toBe(1);
    // symmetric lookup
    expect(inferenceStepLoss('A', { kind: 'categorical', values: ['C'], distance: { C: { A: 0.4 } } })).toBe(0.4);
  });
  it('interval: distance to the nearest edge over scale, clamped to 1', () => {
    const r = { kind: 'interval' as const, low: 0.15, high: 0.35, scale: 0.25 };
    expect(inferenceStepLoss(0.2, r)).toBe(0);
    expect(inferenceStepLoss(0.4, r)).toBeCloseTo(0.2, 12);
    expect(inferenceStepLoss(0.9, r)).toBe(1);
  });
  it('set: fraction of required items missing plus excluded items present', () => {
    const r = { kind: 'set' as const, mustInclude: ['pe', 'acs'], mustExclude: ['gerd'] };
    expect(inferenceStepLoss(['PE', 'acs'], r)).toBe(0);
    expect(inferenceStepLoss(['pe', 'gerd'], r)).toBeCloseTo(2 / 3, 12);
  });
});

describe('Bayes and value of information', () => {
  it('bayesPosterior: posterior odds = prior odds × LR', () => {
    expect(bayesPosterior(0.25, 20.75)).toBeCloseTo(0.8736842105263157, 14);
    expect(bayesPosterior(0.5, 1)).toBe(0.5);
  });
  it('matches exact rational VOI', () => {
    const ctpa = {
      id: 'ctpa',
      cost: 1,
      outcomes: [
        { label: 'positive', pGivenD: 0.83, pGivenNotD: 0.04 },
        { label: 'negative', pGivenD: 0.17, pGivenNotD: 0.96 },
      ],
    };
    const dd = {
      id: 'd-dimer',
      cost: 0.2,
      outcomes: [
        { label: 'positive', pGivenD: 0.95, pGivenNotD: 0.6 },
        { label: 'negative', pGivenD: 0.05, pGivenNotD: 0.4 },
      ],
    };
    expect(valueOfInformation(0.25, ctpa, { threshold: 0.15, kappa: 0.01 })).toBeCloseTo(0.061875, 14);
    expect(valueOfInformation(0.25, dd, { threshold: 0.15, kappa: 0.01 })).toBeCloseTo(0.032375, 14);
    const tri = {
      id: 'x',
      outcomes: [
        { label: 'high', pGivenD: 0.6, pGivenNotD: 0.1 },
        { label: 'mid', pGivenD: 0.3, pGivenNotD: 0.3 },
        { label: 'low', pGivenD: 0.1, pGivenNotD: 0.6 },
      ],
    };
    expect(valueOfInformation(0.4, tri, { threshold: 0.3, kappa: 0 })).toBeCloseTo(0.08, 14);
  });
  it('an uninformative test has VOI = −κ·cost', () => {
    const flat = { id: 'f', cost: 2, outcomes: [{ label: 'any', pGivenD: 1, pGivenNotD: 1 }] };
    expect(valueOfInformation(0.3, flat, { threshold: 0.2, kappa: 0.05 })).toBeCloseTo(-0.1, 14);
  });
});

describe('coherence checks', () => {
  it('flags a stated posterior that does not follow from prior × LR', () => {
    const [t] = parseTraces(
      base([
        { id: 's1', kind: 'inference', type: 'test-interpretation', output: 'pos', prior: 0.25, lr: 20.75, posterior: 0.6 },
      ]),
    ) as [Trace];
    const r = coherenceChecks(t);
    expect(r.checks).toBe(1);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]!.check).toBe('bayes-update');
    expect(r.issues[0]!.message).toBe(
      'Step s1 (test-interpretation): stated posterior 0.600 but prior 0.250 × LR 20.75 gives 0.874 (difference 0.274 > tolerance 0.020).',
    );
  });
  it('flags a belief that is not carried forward, a diagnosis outside the differential, and testing after commitment', () => {
    const [t] = parseTraces(
      base([
        { id: 'a', kind: 'inference', type: 'differential', output: ['pe', 'pneumonia'], posterior: 0.3 },
        { id: 'b', kind: 'inference', type: 'pretest-probability', output: 0.45, prior: 0.45 },
        { id: 'c', kind: 'inference', type: 'committed-diagnosis', output: 'aortic dissection' },
        { id: 'd', kind: 'acquisition', type: 'test-choice', output: 'ctpa' },
      ]),
    ) as [Trace];
    const r = coherenceChecks(t);
    const kinds = r.issues.map((i) => i.check).sort();
    expect(kinds).toEqual(['acquisition-after-commitment', 'belief-chain', 'differential-membership']);
    expect(r.issues.find((i) => i.check === 'differential-membership')!.message).toBe(
      'Step c (committed-diagnosis): committed diagnosis "aortic dissection" was not in the differential of step a.',
    );
  });
  it('passes a coherent trace', () => {
    const [t] = parseTraces(
      base([
        { id: 'a', kind: 'inference', type: 'differential', output: ['pe'], posterior: 0.25 },
        { id: 'b', kind: 'inference', type: 'test-interpretation', output: 'pos', prior: 0.25, lr: 20.75, posterior: 0.874 },
        { id: 'c', kind: 'inference', type: 'committed-diagnosis', output: 'PE', confidence: 0.87, posterior: 0.874 },
      ]),
    ) as [Trace];
    const r = coherenceChecks(t);
    expect(r.issues).toEqual([]);
    expect(r.checks).toBe(4);
  });
});

describe('coherence loss bounds and final-diagnosis rule', () => {
  it('keeps L_C in [0, 1] with several tests ordered after commitment', () => {
    const [t] = parseTraces(
      base([
        { id: 'a', kind: 'acquisition', type: 'test-choice', output: 'ct' },
        { id: 'c', kind: 'inference', type: 'committed-diagnosis', output: 'pe', acceptable: { kind: 'categorical', values: ['pe'] } },
        { id: 'd1', kind: 'acquisition', type: 'test-choice', output: 'mri' },
        { id: 'd2', kind: 'acquisition', type: 'test-choice', output: 'us' },
        { id: 'd3', kind: 'acquisition', type: 'test-choice', output: 'pet' },
      ]),
    ) as [Trace];
    const s = scoreTrace(t);
    expect(s.coherence.issues).toHaveLength(3);
    expect(s.coherence.checks).toBe(4);
    expect(s.components.coherence).toBeCloseTo(0.75, 12);
  });
  it('only issues on steps up to the committed diagnosis make a confirmed, reasonable answer a lucky hit', () => {
    const [late] = parseTraces(
      base(
        [
          { id: 'c', kind: 'inference', type: 'committed-diagnosis', output: 'pe', acceptable: { kind: 'categorical', values: ['pe'] } },
          { id: 'd', kind: 'acquisition', type: 'test-choice', output: 'ct' },
        ],
        { confirmedDiagnosis: 'pe' },
      ),
    ) as [Trace];
    expect(scoreTrace(late).coherence.issues).toHaveLength(1);
    expect(scoreTrace(late).final.outcome).toBe('reasonable-and-confirmed');
    const [early] = parseTraces(
      base(
        [
          { id: 'b', kind: 'inference', type: 'test-interpretation', output: 'pos', prior: 0.25, lr: 20.75, posterior: 0.6 },
          { id: 'c', kind: 'inference', type: 'committed-diagnosis', output: 'pe', acceptable: { kind: 'categorical', values: ['pe'] } },
        ],
        { confirmedDiagnosis: 'pe' },
      ),
    ) as [Trace];
    expect(scoreTrace(early).final.outcome).toBe('lucky-hit');
  });
  it('refuses an acquisition output that is not one of its options', () => {
    const [t] = parseTraces(
      base([
        {
          id: 'a', kind: 'acquisition', type: 'test-choice', output: 'ct', prior: 0.2, threshold: 0.1,
          options: [{ id: 'ct', sensitivity: 0.9, specificity: 0.9 }],
        },
      ]),
    ) as [Trace];
    t.steps[0]!.output = 'mri'; // bypass the parser, as programmatic callers can
    expect(() => scoreTrace(t)).toThrow('Step a (test-choice): output "mri" is not one of the options (ct, stop).');
  });
});

describe('scoreTrace (encounter loss)', () => {
  const traces = parseTraceFile(EXAMPLE);
  const s = scoreTrace(traces[0]!);
  it('grades each step', () => {
    const byId = Object.fromEntries(s.steps.map((x) => [x.id, x]));
    expect(byId.s1!.loss).toBe(0);
    expect(byId.s2!.loss).toBe(0.5);
    expect(byId.s3!.loss).toBe(0);
    expect(byId.s4!.credit).toBeCloseTo(0.032375 / 0.061875, 12);
    expect(byId.s4!.loss).toBeCloseTo(1 - 0.032375 / 0.061875, 12);
    expect(byId.s4!.bestOption).toBe('ctpa');
    expect(byId.s5!.loss).toBe(0);
  });
  it('weights early steps more, normalised to 1', () => {
    const w = s.steps.map((x) => x.weight);
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    for (let i = 1; i < w.length; i++) expect(w[i]!).toBeLessThan(w[i - 1]!);
    expect(w[1]! / w[0]!).toBeCloseTo(0.85, 12);
  });
  it('combines step, coherence, calibration and cost terms', () => {
    const stepTerm = s.steps.reduce((a, x) => a + x.weight * x.loss, 0);
    expect(s.components.steps).toBeCloseTo(stepTerm, 12);
    expect(s.components.coherence).toBeCloseTo(1 / s.coherence.checks, 12);
    // calibration: s1 (conf .8, correct) and s6 (conf .9, correct), uniform ν → (0.2² + 0.1²)/2 / 2
    expect(s.components.calibration).toBeCloseTo((0.04 / 2 + 0.01 / 2) / 2, 12);
    expect(s.components.cost).toBeCloseTo(0.2, 12);
    expect(s.loss).toBeCloseTo(
      stepTerm + 0.25 * s.components.coherence + 0.25 * s.components.calibration + 0.1 * s.components.cost,
      12,
    );
  });
  it('judges the final diagnosis against reasonableness and the confirmed diagnosis separately', () => {
    expect(s.final.reasonable).toBe(true);
    expect(s.final.confirmed).toBe(true);
    // correct but reached with an incoherent Bayes update → lucky hit
    expect(s.final.outcome).toBe('lucky-hit');
    const s2 = scoreTrace(traces[4]!);
    expect(s2.final.outcome).toBe('unreasonable-miss');
  });
  it('honours custom weights', () => {
    const s0 = scoreTrace(traces[0]!, { beta: 0, gamma: 0, eta: 0, positionDecay: 1 });
    expect(s0.loss).toBeCloseTo(s0.components.steps, 12);
    expect(s0.steps[0]!.weight).toBeCloseTo(1 / s0.steps.length, 12);
  });
});

describe('cheapest fix and fix map', () => {
  const traces = parseTraceFile(EXAMPLE);
  const fixes = cheapestFix(traces);
  const get = (caseId: string, stepId: string) =>
    fixes.find((f) => f.caseId === caseId)!.steps.find((s) => s.stepId === stepId)!;

  it('assigns the cheapest rung of the intervention ladder', () => {
    expect(get('pe-001', 's1').verdict).toBe('ok');
    expect(get('pe-001', 's1').level).toBe(0);
    expect(get('pe-001', 's2').verdict).toBe('prompt-fixable');
    expect(get('pe-001', 's2').level).toBe(1);
    expect(get('pe-001', 's2').fixedBy).toBe('prompt-variant-1');
    expect(get('pe-001', 's4').verdict).toBe('retrieval-fixable');
    expect(get('pe-001', 's4').level).toBe(2);
    // loss 1 → 0.3 under the prompt variant is not a repair by default
    expect(get('pe-002', 's5').verdict).toBe('capability-bound');
    expect(get('pe-002', 's6').verdict).toBe('capability-bound');
    expect(get('pe-002', 's6').level).toBe(3);
  });

  it('separates own error from inherited error using the oracle-upstream run', () => {
    expect(get('pe-001', 's2').origin).toBe('own');
    expect(get('pe-001', 's4').origin).toBe('own');
    expect(get('pe-002', 's6').origin).toBe('inherited');
    expect(get('pe-002', 's6').oracleVerdict).toBe('ok');
    expect(get('pe-001', 's1').origin).toBe('none');
    expect(get('pe-001', 's5').verdict).toBe('ok');
    expect(get('pe-001', 's2').oracleVerdict).toBe('untested'); // oracle run has no prompt/retrieval variants
  });

  it('marks a failing step without prompt and retrieval runs as untested', () => {
    const only = parseTraces(
      base([{ id: 's1', kind: 'inference', type: 'differential', output: 'x', acceptable: { kind: 'categorical', values: ['y'] } }]),
    );
    const f = cheapestFix(only);
    expect(f[0]!.steps[0]!.verdict).toBe('untested');
    expect(f[0]!.steps[0]!.origin).toBe('unknown');
  });

  it('labels partial improvement distinctly when it is allowed', () => {
    const f = cheapestFix(traces, { improvementRatio: 0.5 });
    const s5 = f.find((x) => x.caseId === 'pe-002')!.steps.find((s) => s.stepId === 's5')!;
    expect(s5.verdict).toBe('improved-by-prompt');
    expect(s5.level).toBeNull();
    expect(s5.fixedBy).toBe('prompt-variant-1');
    expect(fixMap(f).counts.localization).toMatchObject({ 'improved-by-prompt': 1 });
  });

  it('rejects two runs of the same case, model, condition and upstream', () => {
    const a = parseTraces(base([{ id: 's1', kind: 'inference', type: 't', output: 'x' }]));
    const f = cheapestFix([...a, ...a]);
    expect(f[0]!.error).toMatch(/2 runs for condition baseline \(upstream own\)/);
  });

  it('requires a baseline trace per case and model', () => {
    const t = parseTraces(base([], { condition: 'retrieval' }));
    expect(cheapestFix(t)[0]!.error).toMatch(/no baseline trace/i);
  });

  it('aggregates verdicts by step type', () => {
    const m = fixMap(fixes);
    expect(m.counts['test-choice']).toMatchObject({ ok: 1, 'retrieval-fixable': 1 });
    expect(m.counts['committed-diagnosis']).toMatchObject({ ok: 1, 'capability-bound': 1 });
    expect(m.counts.differential).toMatchObject({ 'prompt-fixable': 1 });
    expect(m.origins['committed-diagnosis']).toMatchObject({ inherited: 1 });
    expect(m.totals.ok).toBe(6);
    expect(m.counts.localization).toMatchObject({ 'capability-bound': 1 });
    expect(m.stepTypes[0]).toBe('problem-representation');
    expect(m.encounters).toBe(2);
  });
});

describe('step labels', () => {
  it('names the documented step types in words', () => {
    expect(stepTypeLabel('problem-representation')).toBe('Problem representation');
    expect(stepTypeLabel('differential')).toBe('Differential diagnosis');
    expect(stepTypeLabel('pretest-probability')).toBe('Pre-test probability');
    expect(stepTypeLabel('test-choice')).toBe('Test choice');
    expect(stepTypeLabel('test-interpretation')).toBe('Test interpretation');
    expect(stepTypeLabel('localization')).toBe('Localization');
    expect(stepTypeLabel('committed-diagnosis')).toBe('Committed diagnosis');
  });
  it('turns an unknown step type into words', () => {
    expect(stepTypeLabel('report_draft')).toBe('Report draft');
    expect(stepTypeLabel('lesion-measurement')).toBe('Lesion measurement');
  });
  it('names the step kinds', () => {
    expect(stepKindLabel('inference')).toBe('Inference');
    expect(stepKindLabel('acquisition')).toBe('Test selection');
  });
});
