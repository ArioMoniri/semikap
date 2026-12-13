import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULE_MIN_N,
  alarmMessageParts,
  RULE_PRESETS,
  RULE_STATUS_LABELS,
  alarmTriggers,
  compareWithBefore,
  examPeriods,
  examRange,
  firingPeriod,
  firingRuleName,
  newFiringsAnnouncement,
  prevPeriod,
  firingTerms,
  firingMethods,
  latestValue,
  nextSteps,
  type RuleChecks,
  SUGGESTED_RULE,
  customRuleTriggers,
  decisionTargets,
  defaultRuleName,
  firingEvidence,
  firingTitle,
  periodRangeText,
  historyGroups,
  metricRun,
  monitorOverview,
  parseRules,
  ruleChange,
  ruleCondition,
  ruleDraftErrors,
  ruleFromDraft,
  ruleIdOf,
  ruleRows,
  ruleSignature,
  ruleStatus,
  type CustomRule,
  type MetricRule,
  type RuleDraft,
} from '../src/lib/monitor/alert-rules';
import { appendAuditRecord, verifyAuditLog, type AuditEvent, type AuditRecord } from '../src/lib/monitor/audit-log';
import { concordanceSeries, type PeriodPoint } from '../src/lib/monitor/concordance';
import { monitorDrift } from '../src/lib/monitor/drift';
import { parseMonitorNdjson, type MonitorRecord } from '../src/lib/monitor/schema';
import {
  ReasonNeedsConfirmation,
  alarmRaisedEvents,
  comparedText,
  decisionEvent,
  decisionEvents,
  stopRuleTriggers,
  stopRulesFromLog,
  type StopRuleAlarm,
  type StopRuleEntry,
} from '../src/lib/monitor/stop-rules';

const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;
const drift = monitorDrift(sample, { stratifyBy: 'modelName' });
const LIMITS = { cusumH: 4, psiAlarm: 0.25, alpha: 0.01 };
/** Records, the built-in checks and an image check have all run. */
const CHECKED = { records: sample, drift: true, imageCheck: true };

const agreementRule: MetricRule = {
  id: 'r1',
  kind: 'metric',
  name: 'Agreement below 0.85 for 2 months',
  metric: 'agreement',
  direction: 'below',
  threshold: 0.85,
  periods: 2,
  unit: 'month',
  minN: 10,
};

/** One exam on `date` with the given AI result and read; the rest from the sample. */
const exam = (i: number, date: string, ai: 'positive' | 'negative', read: 'positive' | 'negative', sw = '3.1.0'): MonitorRecord => ({
  ...sample[0]!,
  accessionNumber: `e${i.toString(16).padStart(15, '0')}`,
  examDate: date,
  aiResult: { ...sample[0]!.aiResult, result: ai, swVersion: sw },
  read: { ...sample[0]!.read!, result: read },
});

async function appendAll(log: AuditRecord[], events: AuditEvent[]): Promise<AuditRecord[]> {
  let out = log;
  let t = Date.parse('2026-12-01T09:00:00Z') + out.length * 1000;
  for (const e of events) out = [...out, await appendAuditRecord(out, e, { now: new Date((t += 1000)).toISOString() })];
  return out;
}

const point = (period: string, estimate: number, n = 20): PeriodPoint => {
  const p = { x: Math.round(estimate * n), n, estimate, low: estimate - 0.1, high: estimate + 0.1 };
  return { period, n, agreement: p, ppa: p, npa: p, aiPositiveRate: p, kappa: { kappa: 0, se: 0, low: 0, high: 0 } };
};

describe('rules in plain words', () => {
  it('says what a rule watches and when it fires', () => {
    expect(ruleCondition(agreementRule)).toBe('Below 0.85 in each of the last 2 months, with at least 10 exams each');
    expect(ruleCondition({ ...agreementRule, periods: 1, unit: 'week', minN: 1 })).toBe('Below 0.85 in the latest week, with at least 1 exam');
    expect(ruleCondition({ id: 'x', kind: 'input-change', name: 'n' })).toBe('Any input change, early warnings included');
    expect(defaultRuleName({ ...agreementRule, name: '' })).toBe('Agreement below 0.85 for 2 months');
    expect(defaultRuleName({ kind: 'metric', name: '', metric: 'aiPositiveRate', direction: 'above', threshold: 0.3, periods: 1, unit: 'month' })).toBe(
      'AI positive rate above 0.30 for 1 month',
    );
  });

  it('says how far one period can be from the threshold by chance, at the minimum', () => {
    // Wilson 95% range of an observed 0.85 at 30 exams.
    expect(periodRangeText({ ...agreementRule, minN: 30 })).toBe(
      'With 30 exams, an observed 0.85 is consistent with a true agreement of 0.68 to 0.94 (95% range).',
    );
    expect(periodRangeText({ ...agreementRule, minN: 1 })).toMatch(/^With 1 exam, an observed 0\.85 is consistent with a true agreement of 0\.\d\d to \d\.\d\d/);
    expect(periodRangeText({ ...agreementRule, minN: 0 })).toBe('');
    expect(periodRangeText({ ...agreementRule, metric: 'aiPositiveRate', direction: 'above', threshold: 0.3, minN: 30 })).toBe(
      'With 30 exams, an observed 0.30 is consistent with a true AI positive rate of 0.17 to 0.48 (95% range).',
    );
  });

  it('shows a threshold as typed, never rounded away', () => {
    // 0.0001 used to read "below 0.00" and "observed 0.00".
    const tiny = { ...agreementRule, threshold: 0.0001, minN: 30 };
    expect(ruleCondition(tiny)).toBe('Below 0.0001 in each of the last 2 months, with at least 30 exams each');
    expect(defaultRuleName({ ...tiny, name: '' })).toBe('Agreement below 0.0001 for 2 months');
    expect(periodRangeText(tiny)).toMatch(/^With 30 exams, an observed 0\.0001 is consistent with a true agreement of 0\.0000 to 0\.\d{4} \(95% range\)\.$/);
    expect(ruleCondition({ ...agreementRule, threshold: 0.855 })).toMatch(/^Below 0\.855 /);
    expect(ruleCondition({ ...agreementRule, threshold: 0.3 })).toMatch(/^Below 0\.30 /);
    // The signature keeps the number itself, so saved rules keep theirs.
    expect(ruleSignature({ ...agreementRule, threshold: 0.0001 }, 'read')).toBe('metric:agreement:below:0.0001:2:month:min10:read');
  });

  it('offers example chips that are valid rules, the suggested one first, at 30 exams a period', () => {
    // Its own default, not Subgroups' minimum n: a false alarm in 12 months is about 8% at 30 against 29% at 10.
    expect(DEFAULT_RULE_MIN_N).toBe(30);
    for (const p of RULE_PRESETS) if (p.draft.kind === 'metric') expect(p.draft.minN, p.id).toBe(30);
    expect(RULE_PRESETS.map((p) => p.id)).toContain('input-change');
    expect(SUGGESTED_RULE.id).toBe('agreement-below');
    for (const p of RULE_PRESETS) expect(ruleDraftErrors(p.draft), p.id).toEqual([]);
  });

  it('refuses a threshold outside 0–1, a bad period count and a name that looks like an identifier', () => {
    const d: RuleDraft = { ...agreementRule, name: '' };
    expect(ruleDraftErrors({ ...d, threshold: 1.2 })).toHaveLength(1);
    expect(ruleDraftErrors({ ...d, threshold: Number.NaN })).toHaveLength(1);
    expect(ruleDraftErrors({ ...d, periods: 0 })).toHaveLength(1);
    expect(ruleDraftErrors({ ...d, periods: 2.5 })).toHaveLength(1);
    expect(ruleDraftErrors({ ...d, minN: 0 })[0]).toMatch(/minimum number of exams/);
    expect(ruleDraftErrors({ ...d, minN: 2.5 })).toHaveLength(1);
    expect(ruleDraftErrors({ ...d, name: 'MRN 1234567 follow-up' })[0]).toMatch(/patient identifier/);
    expect(() => ruleFromDraft({ ...d, threshold: 2 }, 'r2')).toThrow(/greater than 0 and less than 1/);
    expect(ruleDraftErrors({ ...d, threshold: 0 })).toEqual(['The threshold must be greater than 0 and less than 1, for example 0.85.']);
    expect(ruleDraftErrors({ ...d, threshold: 1 })).toHaveLength(1);
    expect(ruleFromDraft(d, 'r2').name).toBe('Agreement below 0.85 for 2 months');
    expect(ruleFromDraft({ ...d, name: '  Night shift  ' }, 'r2').name).toBe('Night shift');
  });

  it('logs a rule change as a plain line, with the rule id and definition beside it', () => {
    expect(ruleChange(agreementRule, 'added', 'read')).toEqual({
      setting: 'stopRule.add',
      from: '',
      to: 'Agreement below 0.85 for 2 months: Below 0.85 in each of the last 2 months, with at least 10 exams each',
      rule: {
        id: 'r1',
        signature: 'metric:agreement:below:0.85:2:month:min10:read',
        definition: { kind: 'metric', metric: 'agreement', direction: 'below', threshold: 0.85, periods: 2, unit: 'month', minN: 10, reference: 'read' },
      },
    });
    const removed = ruleChange(agreementRule, 'removed', 'truth');
    expect(removed).toMatchObject({ setting: 'stopRule.remove', to: '' });
    expect(removed.rule.definition).toMatchObject({ reference: 'truth' });
    expect(ruleChange({ id: 'in1', kind: 'input-change', name: 'Inputs' }, 'added', 'read').rule).toEqual({
      id: 'in1',
      signature: 'input-change',
      definition: { kind: 'input-change' },
    });
  });

  it('reads saved rules back, dropping what no longer validates', () => {
    const saved = [agreementRule, { id: 'r2', kind: 'input-change', name: 'Inputs' }, { ...agreementRule, id: 'r3', threshold: 7 }, { ...agreementRule }, null, 'x'];
    expect(parseRules(saved).map((r) => r.id)).toEqual(['r1', 'r2']);
    // A rule saved before the minimum existed keeps 10, the minimum it fired with, so its signature does not change.
    const { minN: _drop, ...old } = agreementRule;
    expect(parseRules([old])[0]).toMatchObject({ minN: 10 });
    expect(ruleSignature(parseRules([old])[0]!, 'read')).toBe('metric:agreement:below:0.85:2:month:min10:read');
    expect(parseRules(undefined)).toEqual([]);
  });
});

describe('when a metric rule fires', () => {
  it('needs the latest periods to all cross the threshold, in a row', () => {
    const rule = { ...agreementRule, periods: 2 };
    expect(metricRun(rule, [point('2024-01', 0.9), point('2024-02', 0.8)])).toBeNull();
    expect(metricRun(rule, [point('2024-01', 0.8), point('2024-02', 0.8), point('2024-03', 0.9)])).toBeNull();
    const run = metricRun(rule, [point('2024-01', 0.9), point('2024-02', 0.8), point('2024-03', 0.7), point('2024-04', 0.84)]);
    expect(run?.map((p) => p.period)).toEqual(['2024-02', '2024-03', '2024-04']);
    expect(metricRun({ ...rule, direction: 'above', threshold: 0.75 }, [point('2024-01', 0.8), point('2024-02', 0.9)])?.length).toBe(2);
  });

  it('does not fire at exactly the threshold', () => {
    const rule = { ...agreementRule, periods: 1 };
    expect(metricRun(rule, [point('2024-01', 0.85)])).toBeNull();
    expect(metricRun({ ...rule, direction: 'above' }, [point('2024-01', 0.85)])).toBeNull();
    expect(metricRun(rule, [point('2024-01', 0.849)])?.length).toBe(1);
    expect(metricRun({ ...rule, direction: 'above' }, [point('2024-01', 0.851)])?.length).toBe(1);
  });

  it('breaks the run at a period with no exams or fewer than the minimum', () => {
    const rule = { ...agreementRule, periods: 2, minN: 10 };
    // February has no exams: January and March are not "2 months in a row".
    expect(metricRun(rule, [point('2024-01', 0.8), point('2024-03', 0.8)])).toBeNull();
    expect(metricRun(rule, [point('2024-01', 0.8), { ...point('2024-02', Number.NaN, 0) }, point('2024-03', 0.8)])).toBeNull();
    // February has 5 exams, under the minimum of 10.
    expect(metricRun(rule, [point('2024-01', 0.8), point('2024-02', 0.8, 5), point('2024-03', 0.8), point('2024-04', 0.8)])?.map((p) => p.period)).toEqual([
      '2024-03',
      '2024-04',
    ]);
    expect(metricRun(rule, [point('2024-01', 0.8), point('2024-02', 0.8, 5), point('2024-03', 0.8)])).toBeNull();
    // Weeks run across a year end.
    const weekly = { ...rule, unit: 'week' as const };
    expect(metricRun(weekly, [point('2024-W52', 0.8), point('2025-W01', 0.8)])?.length).toBe(2);
    expect(metricRun(weekly, [point('2024-W51', 0.8), point('2025-W01', 0.8)])).toBeNull();
    expect(metricRun(weekly, [point('2020-W53', 0.8), point('2021-W01', 0.8)])?.length).toBe(2);
  });

  it('leaves out the latest period while it is under the minimum (still filling)', () => {
    const rule = { ...agreementRule, periods: 2, minN: 10 };
    expect(metricRun(rule, [point('2024-01', 0.8), point('2024-02', 0.8), point('2024-03', 0.9, 3)])?.map((p) => p.period)).toEqual(['2024-01', '2024-02']);
    expect(metricRun(rule, [point('2024-01', 0.8), point('2024-02', 0.8), point('2024-03', 0.9, 10)])).toBeNull();
  });

  it('does not fire on two months of one exam each', () => {
    const rs = [
      ...Array.from({ length: 50 }, (_, i) => exam(i, `2024-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`, 'positive', 'positive')),
      exam(100, '2024-02-10T10:00:00Z', 'positive', 'negative'),
      exam(101, '2024-03-10T10:00:00Z', 'positive', 'negative'),
    ];
    expect(customRuleTriggers([agreementRule], { records: rs, reference: 'read', drift: null })).toEqual([]);
    expect(customRuleTriggers([{ ...agreementRule, minN: 1 }], { records: rs, reference: 'read', drift: null })).toHaveLength(1);
  });

  it('opens one event per run of the rule definition, named by its first period, on the sample records', () => {
    // The sample's monthly agreement: 0.976, 0.759, 0.844, 0.742, 0.733 (22/30), 0.652 (15/23).
    const series = concordanceSeries(sample, { period: 'month' });
    expect(series.map((p) => p.period)).toEqual(['2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06']);
    const [t, ...rest] = customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift: null });
    expect(rest).toEqual([]);
    expect(t!.key).toBe('rule:metric:agreement:below:0.85:2:month:min10:read|2024-02');
    expect(ruleSignature(agreementRule, 'read')).toBe('metric:agreement:below:0.85:2:month:min10:read');
    expect(t!.ruleLabel).toBe('Agreement below 0.85 for 2 months');
    expect(t!).toMatchObject({ ruleId: 'r1', ruleName: 'Agreement below 0.85 for 2 months', reference: 'read', layer: 'performance', threshold: 0.85 });
    expect(t!.ruleDef).toEqual({ kind: 'metric', metric: 'agreement', direction: 'below', threshold: 0.85, periods: 2, unit: 'month', minN: 10, reference: 'read' });
    expect(t!.statistic).toBeCloseTo(0.652, 3);
    expect(t!.message).toBe('Agreement 0.733 (22/30, 2024-05), 0.652 (15/23, 2024-06): below 0.85 in each of the last 2 months, with at least 10 exams each.');
    expect(t!.periods).toEqual([
      { period: '2024-05', x: 22, n: 30, estimate: expect.closeTo(0.733, 3) },
      { period: '2024-06', x: 15, n: 23, estimate: expect.closeTo(0.652, 3) },
    ]);
    // The window covers the listed periods only.
    const listed = sample.filter((r) => r.examDate >= '2024-05');
    expect(t!.window.baseline.n).toBe(0);
    expect(t!.window.monitoring).toMatchObject({ n: listed.length, from: listed[0]!.examDate, to: listed.at(-1)!.examDate });
    expect(t!.models).toEqual([{ model: 'ich-triage', swVersion: '3.1.0' }]);
    // A threshold the data never crosses opens nothing; no records, nothing either.
    expect(customRuleTriggers([{ ...agreementRule, threshold: 0.5 }], { records: sample, reference: 'read', drift: null })).toEqual([]);
    expect(customRuleTriggers([agreementRule], { records: [], reference: 'read', drift: null })).toEqual([]);
  });

  it('keeps the key when a model version changes mid-run or the same rule is added again; records the versions', () => {
    const base = [exam(1, '2024-01-10T10:00:00Z', 'positive', 'negative'), exam(2, '2024-02-10T10:00:00Z', 'positive', 'negative')];
    const rule = { ...agreementRule, minN: 1 };
    const k1 = customRuleTriggers([rule], { records: base, reference: 'read', drift: null })[0]!;
    const more = [...base, exam(3, '2024-03-10T10:00:00Z', 'positive', 'negative', '3.2.0')];
    const k2 = customRuleTriggers([rule], { records: more, reference: 'read', drift: null })[0]!;
    expect(k2.key).toBe(k1.key);
    expect(k2.models.map((m) => m.swVersion)).toEqual(['3.1.0', '3.2.0']);
    const again = customRuleTriggers([{ ...rule, id: 'r9', name: 'Same rule again' }], { records: base, reference: 'read', drift: null })[0]!;
    expect(again.key).toBe(k1.key);
    // A different definition or reference is a different rule.
    expect(customRuleTriggers([{ ...rule, threshold: 0.9 }], { records: base, reference: 'read', drift: null })[0]!.key).not.toBe(k1.key);
    expect(customRuleTriggers([rule], { records: base, reference: 'truth', drift: null })).toEqual([]);
  });

  it('orders the window by time, not by text', () => {
    const rs = [
      exam(2, '2024-03-10T10:00:00Z', 'positive', 'negative'),
      exam(1, '2024-02-10T10:00:00+00:00', 'positive', 'negative'),
      exam(3, '2024-02-20T08:00:00+05:00', 'positive', 'negative'),
    ];
    const [t] = customRuleTriggers([{ ...agreementRule, minN: 1 }], { records: rs, reference: 'read', drift: null });
    expect(t!.window.monitoring).toMatchObject({ n: 3, from: '2024-02-10T10:00:00+00:00', to: '2024-03-10T10:00:00Z' });
  });

  it('fires an input-change rule on warnings only; alarms already open built-in events', () => {
    const rule: CustomRule = { id: 'in1', kind: 'input-change', name: 'Input change detected' };
    const warn = { layer: 'input' as const, severity: 'warning' as const, method: 'psi', field: 'kvp', statistic: 0.12, threshold: 0.1, message: 'PSI 0.12' };
    const alarm = { ...warn, severity: 'alarm' as const, field: 'site' };
    const perf = { ...warn, layer: 'performance' as const };
    const ts = customRuleTriggers([rule], { records: sample, reference: 'read', drift: { alarms: [warn, alarm, perf], windows: drift.windows } });
    expect(ts).toHaveLength(1);
    expect(ts[0]!.key.startsWith('rule:input-change|input|psi|kvp')).toBe(true);
    expect(ts[0]!.ruleLabel).toBe('Input change detected: PSI');
    // It came from a warning, and says so.
    expect(ts[0]).toMatchObject({ severity: 'warning', ruleId: 'in1', ruleName: 'Input change detected', ruleDef: { kind: 'input-change' } });
    expect(comparedText(ts[0]!)).toMatch(/^Early warning: /);
    // Its key can never be one of the built-in events'.
    const builtIn = stopRuleTriggers(sample, { alarms: [warn, alarm], windows: drift.windows }).map((t) => t.key);
    expect(builtIn).not.toContain(ts[0]!.key);
  });
});

describe('what a firing shows', () => {
  it('names the rule in plain words, not layer and direction codes', () => {
    const [t] = customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift: null });
    expect(firingTitle(t!)).toBe('Agreement below 0.85 for 2 months (agreement fell)');
    const rate = customRuleTriggers([{ ...agreementRule, metric: 'aiPositiveRate', direction: 'above', threshold: 0.05, name: 'Rate' }], {
      records: sample,
      reference: 'read',
      drift: null,
    });
    expect(firingTitle(rate[0]!)).toBe('Rate (AI positive rate rose)');
    const builtIn = stopRuleTriggers(sample, drift);
    const kernel = builtIn.find((x) => x.layer === 'input' && x.field);
    expect(firingTitle(kernel!)).toMatch(/^[\w -]+ \(input: [a-z ]+\)$/);
    // The agreement CUSUM counts disagreements: its "up" is agreement falling.
    const cusum = { ...kernel!, layer: 'performance' as const, rule: 'bernoulli-cusum', ruleLabel: 'Bernoulli CUSUM', field: undefined, direction: 'up' as const };
    // "Early warning" is a severity; the running-total method has its own plain name.
    expect(firingTitle(cusum)).toBe('Running-total limit (agreement fell)');
    for (const x of builtIn) expect(firingTitle(x)).not.toMatch(/performance|: (up|down)\)/);
  });

  it('lists each period with x/n, the rule as it fired and the data dates, from the audit record', async () => {
    const [t] = customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift: null });
    // Read back from the hash-chained log, as History does.
    const log = await appendAll([], alarmRaisedEvents([], [t!], 'Local'));
    expect((await verifyAuditLog(log)).ok).toBe(true);
    const [entry] = stopRulesFromLog(log);
    const e = firingEvidence(entry!.trigger);
    expect(e.evidence).toBe('Agreement 0.733 (22/30, 2024-05), 0.652 (15/23, 2024-06)');
    expect(e.limitLabel).toBe('Rule');
    expect(e.limit).toBe('Below 0.85 in each of the last 2 months, with at least 10 exams each; compared with the radiologist read');
    const listed = sample.filter((r) => r.examDate >= '2024-05');
    expect(e.data).toBe(`Exams from ${listed[0]!.examDate.slice(0, 10)} to ${listed.at(-1)!.examDate.slice(0, 10)}`);
    // The detection time is not part of it.
    expect(JSON.stringify(e)).not.toContain(entry!.raisedAt.slice(0, 10));
  });

  it('reads the rule from the firing, as it was when it fired', () => {
    const [t] = customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift: null });
    const stored = { ...t!, reference: 'truth', ruleDef: { ...t!.ruleDef, minN: 20, reference: 'truth' } };
    expect(firingEvidence(stored).limit).toBe('Below 0.85 in each of the last 2 months, with at least 20 exams each; compared with the adjudicated truth');
    // A record without the definition still says which way and where the line was.
    const { ruleDef: _d, reference: _r, ...old } = t!;
    expect(firingEvidence(old).limit).toBe('Below 0.85');
  });

  it("shows a built-in check's own line, its test and both windows' dates", () => {
    const [t] = stopRuleTriggers(sample, drift);
    const e = firingEvidence(t!);
    expect(e.evidence).toBe(t!.message);
    expect(e.limitLabel).toBe('Test');
    expect(e.limit).toBe(comparedText(t!));
    expect(e.data).toMatch(/^Baseline \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d \(\d+ exams\), monitoring \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d \(\d+ exams\)/);
    const onset = stopRuleTriggers(sample, drift).find((x) => x.onsetAt);
    expect(firingEvidence(onset!).data).toMatch(new RegExp(`; limit crossed on ${onset!.onsetAt!.slice(0, 10)}$`));
  });
});

describe('the rule list', () => {
  async function logWith(): Promise<{ log: AuditRecord[]; entries: StopRuleEntry[] }> {
    const builtIn = stopRuleTriggers(sample, drift);
    const custom = customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift: null });
    const log = await appendAll([], alarmRaisedEvents([], [...builtIn, ...custom], 'Local profile'));
    return { log, entries: stopRulesFromLog(log) };
  }

  it('lists the built-in rules, then the ones a person added, each with its status', async () => {
    const { entries } = await logWith();
    const rows = ruleRows([agreementRule], entries, LIMITS, 'read', CHECKED);
    expect(rows.map((r) => r.id)).toEqual(['builtin:performance', 'builtin:output', 'builtin:input', 'builtin:embedding', 'r1']);
    expect(rows.map((r) => r.builtIn)).toEqual([true, true, true, true, false]);
    const r1 = rows.find((r) => r.id === 'r1')!;
    expect(r1).toMatchObject({ status: 'fired', pending: 1, firings: 1, condition: 'Below 0.85 in each of the last 2 months, with at least 10 exams each' });
    expect(rows.find((r) => r.id === 'builtin:embedding')).toMatchObject({ status: 'ok', firings: 0 });
    expect(rows.find((r) => r.id === 'builtin:input')!.condition).toBe(
      'A new value, a mix shift of 0.25 or more, or a clear change in a field (chi-square or KS test, p below 0.01 after Holm)',
    );
    // Every event belongs to exactly one row.
    expect(rows.reduce((n, r) => n + r.firings, 0)).toBe(entries.length);
  });

  it('is OK once decided, Paused when the latest decision paused the model', async () => {
    let { log, entries } = await logWith();
    const sig = ruleSignature(agreementRule, 'read');
    const mine = entries.find((e) => ruleIdOf(e) === sig)!;
    log = await appendAll(log, [decisionEvent(mine, { decision: 'pause', reason: 'Checking 20 cases.', decidedBy: 'Dr A' })]);
    entries = stopRulesFromLog(log);
    expect(ruleRows([agreementRule], entries, LIMITS, 'read', CHECKED).find((r) => r.id === 'r1')).toMatchObject({ status: 'paused', pending: 0 });
    // The same rule added again (new id) carries its history.
    expect(ruleRows([{ ...agreementRule, id: 'r7' }], entries, LIMITS, 'read', CHECKED).find((r) => r.id === 'r7')).toMatchObject({ status: 'paused', firings: 1 });
    log = await appendAll(log, [decisionEvent(mine, { decision: 'continue', reason: 'Cases reviewed, fine.', decidedBy: 'Dr A' })]);
    entries = stopRulesFromLog(log);
    expect(ruleStatus(entries.filter((e) => ruleIdOf(e) === sig), true)).toBe('ok');
    // The chain with rule firings and decisions still verifies: same record shapes.
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });

  it('decides every waiting firing of a group at once: one record each, one identifier check, chain intact', async () => {
    let { log, entries } = await logWith();
    const group = historyGroups([agreementRule], entries, 'read').find((g) => g.id === 'builtin:input')!;
    const waiting = group.entries.filter((e) => e.status === 'pending');
    expect(waiting.length).toBeGreaterThan(1);
    expect(() => decisionEvents(waiting, { decision: 'continue', reason: 'Called Smith, John.', decidedBy: 'Dr A' })).toThrow(ReasonNeedsConfirmation);
    const events = decisionEvents(waiting, { decision: 'continue', reason: 'Expected after the scanner update.', decidedBy: 'Dr A' });
    expect(events).toHaveLength(waiting.length);
    expect(new Set(events.map((e) => e.data.stopRuleSeq))).toEqual(new Set(waiting.map((e) => e.seq)));
    log = await appendAll(log, events);
    entries = stopRulesFromLog(log);
    expect(historyGroups([agreementRule], entries, 'read').find((g) => g.id === 'builtin:input')!.pending).toBe(0);
    expect((await verifyAuditLog(log)).ok).toBe(true);
    expect(decisionEvents([], { decision: 'continue', reason: 'x', decidedBy: 'y' })).toEqual([]);
  });

  it('decides only the firings shown when the form opened, and only those still waiting', async () => {
    let { log, entries } = await logWith();
    const waiting = historyGroups([agreementRule], entries, 'read')
      .find((g) => g.id === 'builtin:input')!
      .entries.filter((e) => e.status === 'pending');
    // The form opened on all but the newest; one of those was then decided on its own.
    const snapshot = waiting.slice(1);
    log = await appendAll(log, [decisionEvent(snapshot[0]!, { decision: 'continue', reason: 'Checked on its own.', decidedBy: 'Dr B' })]);
    entries = stopRulesFromLog(log);
    const targets = decisionTargets(snapshot, entries);
    expect(targets.map((e) => e.seq)).toEqual(snapshot.slice(1).map((e) => e.seq));
    expect(targets.map((e) => e.seq)).not.toContain(waiting[0]!.seq);
    expect(targets.every((e) => e.status === 'pending')).toBe(true);
  });

  it('keeps reading events of a rule that was removed (they stay in the history)', async () => {
    const { entries } = await logWith();
    const rows = ruleRows([], entries, LIMITS, 'read', CHECKED);
    expect(rows.every((r) => r.builtIn)).toBe(true);
    expect(entries.some((e) => ruleIdOf(e) === ruleSignature(agreementRule, 'read'))).toBe(true);
  });

  it('groups the history by rule, newest first, and marks a removed rule', async () => {
    const { entries } = await logWith();
    const groups = historyGroups([agreementRule], entries, 'read');
    // Every firing is in exactly one group; firings in a group are newest first.
    expect(groups.reduce((n, g) => n + g.entries.length, 0)).toBe(entries.length);
    for (const g of groups) expect(g.entries.map((e) => e.seq)).toEqual([...g.entries.map((e) => e.seq)].sort((a, b) => b - a));
    // Groups are ordered by their newest firing.
    const newest = groups.map((g) => g.entries[0]!.seq);
    expect(newest).toEqual([...newest].sort((a, b) => b - a));
    const mine = groups.find((g) => g.id === 'r1')!;
    expect(mine).toMatchObject({ name: 'Agreement below 0.85 for 2 months', builtIn: false, removed: false, pending: 1 });
    expect(groups.find((g) => g.id === 'builtin:input')).toMatchObject({ name: 'Scanner and protocol mix', builtIn: true });
    const gone = historyGroups([], entries, 'read').find((g) => !g.builtIn)!;
    expect(gone).toMatchObject({ name: 'Agreement below 0.85 for 2 months', removed: true });
  });
});

describe('overview status', () => {
  const last = sample.map((r) => Date.parse(r.examDate)).sort((a, b) => a - b).at(-1)!;
  const entry = (over: Partial<StopRuleEntry> = {}): StopRuleEntry => ({
    seq: 1,
    key: 'k',
    raisedAt: '2026-12-01T00:00:00Z',
    raisedBy: 'p',
    trigger: { models: [{ model: 'ich-triage', swVersion: '3.1.0' }] } as StopRuleEntry['trigger'],
    decisions: [],
    status: 'pending',
    ...over,
  });
  const decided = (at: string) =>
    entry({ status: 'continue', decisions: [{ seq: 2, at, decision: 'continue', reason: 'r', decidedBy: 'd' }] });

  it('is Alert while an alert waits for a decision', () => {
    const [m] = monitorOverview({ records: sample, entries: [entry()], driftAlarms: [], reference: 'read' });
    expect(m).toMatchObject({ model: 'ich-triage', versions: ['3.1.0'], status: 'alert' });
    expect(m!.reasons).toEqual(['1 alert waiting for a decision']);
  });

  it('is Watch after a decision within the latest 30 days of data or with a drift warning, OK otherwise', () => {
    const base = { records: sample, reference: 'read' as const };
    // The window is the 30 days up to the latest exam; a decision since its start counts.
    const inside = new Date(last - 5 * 86_400_000).toISOString();
    const before = new Date(last - 60 * 86_400_000).toISOString();
    expect(monitorOverview({ ...base, entries: [decided(inside)], driftAlarms: [] })[0]!.status).toBe('watch');
    expect(monitorOverview({ ...base, entries: [decided('2026-12-01T00:00:00Z')], driftAlarms: [] })[0]!.status).toBe('watch');
    expect(monitorOverview({ ...base, entries: [decided(before)], driftAlarms: [] })[0]!.status).toBe('ok');
    expect(monitorOverview({ ...base, entries: [], driftAlarms: [{ severity: 'warning' }] })[0]!.status).toBe('watch');
    expect(monitorOverview({ ...base, entries: [], driftAlarms: [{ severity: 'alarm' }] })[0]!.status).toBe('ok');
    // An event for another model does not count; one that names no model counts for all.
    const other = entry({ trigger: { models: [{ model: 'pe-detect', swVersion: '1' }] } as StopRuleEntry['trigger'] });
    expect(monitorOverview({ ...base, entries: [other], driftAlarms: [] })[0]!.status).toBe('ok');
    const none = entry({ trigger: { models: [] } as unknown as StopRuleEntry['trigger'] });
    expect(monitorOverview({ ...base, entries: [none], driftAlarms: [] })[0]!.status).toBe('alert');
  });

  it('summarises the latest 30 days of data with numbers the app already computes', () => {
    const [m] = monitorOverview({ records: sample, entries: [], driftAlarms: [], reference: 'read' });
    expect(Date.parse(m!.last30.to)).toBe(last);
    const since = last - 30 * 86_400_000;
    expect(m!.last30.exams).toBe(sample.filter((r) => Date.parse(r.examDate) > since).length);
    expect(m!.last30.agreement.n).toBeGreaterThan(0);
    expect(m!.last30.agreement.estimate).toBeGreaterThan(0);
    expect(monitorOverview({ records: [], entries: [entry()], driftAlarms: [], reference: 'read' })).toEqual([]);
  });

  it('finds the latest exam by time when offsets differ', () => {
    const rs = [exam(1, '2024-03-10T23:00:00-05:00', 'positive', 'positive'), exam(2, '2024-03-11T01:00:00Z', 'positive', 'positive')];
    // 23:00 at UTC-5 is 04:00 UTC on the 11th: later than 01:00 UTC.
    expect(monitorOverview({ records: rs, entries: [], driftAlarms: [], reference: 'read' })[0]!.last30.to).toBe('2024-03-10T23:00:00-05:00');
  });

  it('keeps exams at the same time in the order they came, for the versions and the latest exam (#161)', () => {
    // Four exams at one instant written four ways, and an older one last. Expected values
    // were produced by the code before #161 (f4d69f7), so this pins that order.
    const rs = [
      exam(1, '2024-03-11T04:00:00Z', 'positive', 'positive', '3.3.0'),
      exam(2, '2024-03-10T23:00:00-05:00', 'negative', 'positive', '3.1.0'),
      exam(3, '2024-03-11T04:00:00.000Z', 'positive', 'negative', '3.2.0'),
      exam(4, '2024-03-01T00:00:00Z', 'negative', 'negative', '3.0.0'),
      exam(5, '2024-03-11T04:00:00+00:00', 'positive', 'positive', '3.1.0'),
    ];
    const [m] = monitorOverview({ records: rs, entries: [], driftAlarms: [], reference: 'read' });
    expect(m!.versions).toEqual(['3.0.0', '3.3.0', '3.1.0', '3.2.0']);
    expect(m!.last30).toMatchObject({ from: '2024-03-01T00:00:00Z', to: '2024-03-11T04:00:00+00:00', exams: 5 });
  });
});

describe('honest rule status (Phase 3, #91)', () => {
  const none: RuleChecks = { records: [], drift: false, imageCheck: false };
  const all: RuleChecks = { records: sample, drift: true, imageCheck: true };

  it('is "no-data" for a rule with nothing to check, never OK', () => {
    expect(ruleStatus([], false)).toBe('no-data');
    expect(ruleStatus([], true)).toBe('ok');
    expect(RULE_STATUS_LABELS['no-data']).toBe('Not checked yet');
    expect(RULE_STATUS_LABELS['no-data']).not.toMatch(/OK/);
  });

  it('keeps a waiting firing or a pause visible even without data', () => {
    const pending = { status: 'pending', decisions: [] } as unknown as StopRuleEntry;
    const paused = {
      status: 'pause',
      decisions: [{ seq: 2, at: '2026-12-01T00:00:00Z', decision: 'pause', reason: 'r', decidedBy: 'd' }],
    } as unknown as StopRuleEntry;
    expect(ruleStatus([pending], false)).toBe('fired');
    expect(ruleStatus([paused], false)).toBe('paused');
  });

  it('with no records, no rule reads OK, and each says why in plain words', () => {
    const rows = ruleRows([agreementRule, { id: 'in1', kind: 'input-change', name: 'Inputs' }], [], LIMITS, 'read', none);
    expect(rows.map((r) => r.status)).toEqual(Array(6).fill('no-data'));
    expect(rows.find((r) => r.id === 'builtin:performance')!.unchecked).toBe('No exam records yet');
    expect(rows.find((r) => r.id === 'builtin:embedding')!.unchecked).toBe('No image check run yet');
    expect(rows.find((r) => r.id === 'r1')!.unchecked).toBe('No exam records yet');
    for (const r of rows) expect(r.unchecked!.length).toBeLessThanOrEqual(60);
  });

  it('is OK once there is something to check and nothing fired', () => {
    const rows = ruleRows([], [], LIMITS, 'read', all);
    expect(rows.map((r) => r.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(rows.every((r) => r.unchecked === undefined)).toBe(true);
  });

  it('says when the records are too few for the built-in checks, or for a rule’s minimum', () => {
    const few = sample.slice(0, 12);
    const rows = ruleRows([{ ...agreementRule, minN: DEFAULT_RULE_MIN_N }], [], LIMITS, 'read', { records: few, drift: false, imageCheck: false });
    expect(rows.find((r) => r.id === 'builtin:input')!.unchecked).toBe('Too few exams to compare with a baseline yet');
    expect(rows.find((r) => r.id === 'r1')).toMatchObject({ status: 'no-data', unchecked: 'No month with 30 exams yet' });
    // The same rule with a minimum the records meet is checked.
    expect(ruleRows([{ ...agreementRule, minN: 1 }], [], LIMITS, 'read', { records: few, drift: false, imageCheck: false }).find((r) => r.id === 'r1')!.status).toBe('ok');
  });
});

describe('plain names with the technical name once in a Term', () => {
  const ACRONYM = /\b(CUSUM|Page-Hinkley|PSI|KS|chi-square|Holm|MMD|AUC|PCA|NDJSON)\b/;

  it('builds each built-in condition from plain words, with every technical name inside a term part', () => {
    const rows = ruleRows([], [], LIMITS, 'read', { records: sample, drift: true, imageCheck: true }).filter((r) => r.builtIn);
    for (const r of rows) {
      expect(r.parts, r.id).toBeTruthy();
      const text = r.parts!.map((p) => (typeof p === 'string' ? p : p.text)).join('');
      expect(text).toBe(r.condition);
      for (const p of r.parts!) if (typeof p === 'string') expect(p, `${r.id}: "${p}"`).not.toMatch(ACRONYM);
    }
    const terms = rows.flatMap((r) => r.parts!.flatMap((p) => (typeof p === 'string' ? [] : [p.term])));
    for (const id of ['cusum', 'page-hinkley', 'psi', 'chi-square', 'ks', 'holm']) expect(terms).toContain(id);
    expect(rows.find((r) => r.id === 'builtin:performance')!.condition).toContain('limit 4');
    expect(rows.find((r) => r.id === 'builtin:input')!.condition).toContain('0.25 or more');
  });

  it('titles built-in firings in plain words and names the method with a Term', () => {
    const builtIn = stopRuleTriggers(sample, drift);
    for (const t of builtIn) {
      expect(firingTitle(t), t.rule).not.toMatch(ACRONYM);
      if (ACRONYM.test(t.ruleLabel)) expect(firingTerms(t).length, t.rule).toBeGreaterThan(0);
    }
    const kernel = builtIn.find((x) => x.rule === 'new-category' && x.field === 'convolutionKernel');
    expect(firingTitle(kernel!)).toBe('New value (input: convolution kernel)');
    const ks = builtIn.find((x) => x.rule === 'ks');
    if (ks) expect(firingTerms(ks)).toEqual(ks.pAdjustment === 'holm' ? ['ks', 'holm'] : ['ks']);
  });
});

describe('the period a firing covers', () => {
  it('names the months of a metric rule, then the monitoring window of a built-in check', () => {
    const [t] = customRuleTriggers([{ ...agreementRule, minN: 30 }], { records: sample, reference: 'read', drift: null });
    expect(firingPeriod(t!)).toBe('Apr to May 2024');
    const one = { ...t!, periods: [t!.periods![0]!] };
    expect(firingPeriod(one)).toBe('Apr 2024');
    const span = { ...t!, periods: [{ ...t!.periods![0]!, period: '2023-12' }, { ...t!.periods![1]!, period: '2024-01' }] };
    expect(firingPeriod(span)).toBe('Dec 2023 to Jan 2024');
    const weeks = { ...t!, periods: [{ ...t!.periods![0]!, period: '2024-W14' }, { ...t!.periods![1]!, period: '2024-W15' }] };
    expect(firingPeriod(weeks)).toBe('Weeks 14 to 15, 2024');
    const [b] = stopRuleTriggers(sample, drift);
    expect(firingPeriod(b!)).toMatch(/^[A-Z][a-z]{2} to [A-Z][a-z]{2} 2024$/);
    const noDates = { ...b!, window: { baseline: { n: 0 }, monitoring: { n: 0 }, config: {} } };
    expect(firingPeriod(noDates)).toBeNull();
  });
});

describe('next steps after a firing (§8.2)', () => {
  it('offers the exams behind it and the period before for a metric rule, at most 3', () => {
    const [t] = customRuleTriggers([{ ...agreementRule, minN: 30 }], { records: sample, reference: 'read', drift: null });
    expect(nextSteps(t!).map((s) => s.label)).toEqual(['Open the exams behind it', 'Compare with the period before']);
    const [b] = stopRuleTriggers(sample, drift).filter((x) => x.layer === 'input');
    expect(nextSteps(b!).map((s) => s.id)).toEqual(['open-exams', 'open-inputs']);
    const image = { ...b!, layer: 'embedding' as const, window: { baseline: { n: 0 }, monitoring: { n: 0 }, config: {} } };
    expect(nextSteps(image).map((s) => s.id)).toEqual(['open-inputs']);
    for (const x of stopRuleTriggers(sample, drift)) expect(nextSteps(x).length).toBeLessThanOrEqual(3);
  });

  it('compares the fired periods with as many periods just before, each with its 95% range', () => {
    const [t] = customRuleTriggers([{ ...agreementRule, minN: 30 }], { records: sample, reference: 'read', drift: null });
    const c = compareWithBefore(sample, t!, 'read')!;
    expect(c.fired.label).toBe('Apr to May 2024');
    expect(c.before.label).toBe('Feb to Mar 2024');
    expect(c.fired.n).toBe(61);
    expect(c.fired.x).toBe(45);
    expect(c.before.n).toBeGreaterThan(0);
    expect(c.before.low).toBeLessThanOrEqual(c.before.estimate);
    expect(c.before.high).toBeGreaterThanOrEqual(c.before.estimate);
    // A built-in check already compares its baseline with its monitoring window.
    expect(compareWithBefore(sample, stopRuleTriggers(sample, drift)[0]!, 'read')).toBeNull();
  });

  it('gives the dates of the exams behind a firing', () => {
    const [t] = customRuleTriggers([{ ...agreementRule, minN: 30 }], { records: sample, reference: 'read', drift: null });
    const r = examRange(t!)!;
    expect(r.from.slice(0, 7)).toBe('2024-04');
    expect(r.to.slice(0, 7)).toBe('2024-05');
  });
});

describe('the sheet shows the latest value beside the threshold', () => {
  it('reads the latest period that has the minimum number of exams', () => {
    const series = concordanceSeries(sample, { period: 'month', reference: 'read' });
    const v = latestValue(series, 'agreement', 30)!;
    expect(v.period).toBe('2024-05');
    expect(v.estimate).toBeCloseTo(22 / 30, 6);
    expect(latestValue(series, 'agreement', 10)!.period).toBe('2024-06');
    expect(latestValue(series, 'agreement', 10_000)).toBeNull();
    expect(latestValue([], 'agreement', 1)).toBeNull();
  });
});

describe('the alarm-raising rule, out of the effect', () => {
  it('collects built-in, image and person-added triggers, as the panel did', () => {
    const emb: StopRuleAlarm[] = [];
    const ts = alarmTriggers({ records: sample, drift, embeddingAlarms: emb, rules: [agreementRule], reference: 'read' });
    const expected = [...stopRuleTriggers(sample, drift), ...customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift })];
    expect(ts.map((t) => t.key)).toEqual(expected.map((t) => t.key));
    expect(alarmTriggers({ records: [], drift: null, embeddingAlarms: [], rules: [agreementRule], reference: 'read' })).toEqual([]);
  });

  it('raises image alarms without records, naming the encoder', () => {
    const a: StopRuleAlarm = { layer: 'embedding', severity: 'alarm', method: 'mmd', statistic: 0.2, threshold: 0.01, message: 'm', encoder: { model: 'enc', swVersion: '1' } };
    const ts = alarmTriggers({ records: [], drift: null, embeddingAlarms: [a], rules: [], reference: 'read' });
    expect(ts).toHaveLength(1);
    expect(ts[0]!.encoder).toEqual({ model: 'enc', swVersion: '1' });
  });
});

describe('review round 2 (#101)', () => {
  it('no built-in condition calls the running-total limit an early warning; "p below" is a Term', () => {
    const rows = ruleRows([], [], LIMITS, 'read', CHECKED).filter((r) => r.builtIn);
    for (const r of rows) {
      const text = (r.parts ?? []).map((p) => (typeof p === 'string' ? p : p.text)).join('');
      expect(text).not.toMatch(/early.warning/i);
    }
    const perf = rows.find((r) => r.name === 'Agreement drift')!;
    expect(perf.parts).toContainEqual({ term: 'cusum', text: 'running-total limit 4' });
    for (const r of rows) {
      for (const p of r.parts ?? []) if (typeof p === 'string') expect(p).not.toMatch(/p below/);
    }
    expect(perf.parts).toContainEqual({ term: 'alpha', text: 'p below 0.01' });
  });

  it('names a period from the exam date in UTC, whatever offset it was written with', () => {
    const [b] = stopRuleTriggers(sample, drift);
    const t = { ...b!, window: { ...b!.window, monitoring: { n: 5, from: '2024-03-01T01:00:00+03:00', to: '2024-04-10T00:00:00Z' } } };
    expect(firingPeriod(t)).toBe('Feb to Apr 2024');
  });

  it('a firing with no rule name and an empty label is a "Stop rule"', () => {
    const [b] = stopRuleTriggers(sample, drift);
    const e = { key: 'rule:x|1', trigger: { ...b!, ruleName: '', ruleLabel: '' } };
    expect(firingRuleName(e)).toBe('Stop rule');
  });

  it('with no exam records loaded, the steps that need them are not offered', () => {
    const [t] = customRuleTriggers([{ ...agreementRule, minN: 30 }], { records: sample, reference: 'read', drift: null });
    expect(nextSteps(t!, { records: false })).toEqual([]);
    const [b] = stopRuleTriggers(sample, drift).filter((x) => x.layer === 'input');
    expect(nextSteps(b!, { records: false }).map((s) => s.id)).toEqual(['open-inputs']);
  });

  it('the week before week 1 of 2021 is week 53 of 2020', () => {
    expect(prevPeriod('2021-W01', 'week')).toBe('2020-W53');
    expect(prevPeriod('2024-W01', 'week')).toBe('2023-W52');
    expect(prevPeriod('2024-01', 'month')).toBe('2023-12');
  });

  it('the exams behind a firing are whole periods, so the count, the table and the chart agree', () => {
    const range = { from: '2024-03-03T00:00:00Z', to: '2024-03-17T00:00:00Z' };
    const r = examPeriods(sample, range, 'month');
    expect(r.periods).toEqual(['2024-03']);
    expect(r.label).toBe('Periods touching 3 to 17 Mar 2024 (Mar 2024)');
    expect(r.records.length).toBe(sample.filter((x) => x.examDate.startsWith('2024-03')).length);
    const weeks = examPeriods(sample, range, 'week');
    expect(weeks.periods).toEqual(['2024-W09', '2024-W10', '2024-W11']);
    expect(weeks.label).toBe('Periods touching 3 to 17 Mar 2024 (Weeks 9 to 11, 2024)');
  });

  it('announces new firings once, in one short line', () => {
    expect(newFiringsAnnouncement(null, 3)).toBeNull();
    expect(newFiringsAnnouncement(3, 3)).toBeNull();
    expect(newFiringsAnnouncement(3, 2)).toBeNull();
    expect(newFiringsAnnouncement(2, 3)).toBe('1 new alert waits for a decision.');
    expect(newFiringsAnnouncement(0, 4)).toBe('4 new alerts wait for a decision.');
  });
});

/** Monitor › Agreement › Drift checks (#119): the same plain names as Alerts. */
describe('drift alarm messages in plain words', () => {
  const ACRONYM = /\b(CUSUM|Page-Hinkley)\b/;
  const d = monitorDrift(sample, { stratifyBy: 'modelName' });
  const sequential = d.alarms.filter((a) => a.method === 'bernoulli-cusum' || a.method === 'page-hinkley');

  it('the running-total limit and the gradual shift check are named plainly', () => {
    expect(sequential.length).toBeGreaterThan(0);
    for (const a of sequential) expect(a.message, a.message).not.toMatch(ACRONYM);
    expect(sequential.find((a) => a.method === 'bernoulli-cusum' && a.layer === 'output' && a.stratum === undefined)!.message).toMatch(
      /^AI positive rate rose: running-total limit passed on \d{4}-\d{2}-\d{2} \(baseline /
    );
    expect(sequential.find((a) => a.method === 'page-hinkley' && a.stratum === undefined)!.message).toMatch(/^AI positive rate rose: gradual shift check fired on \d{4}-\d{2}-\d{2} /);
    expect(sequential.find((a) => a.layer === 'performance')!.message).toMatch(/^Discordance with the radiologist read rose: running-total limit passed on /);
  });

  it('splits a message into words and Terms, the technical name in the Term', () => {
    expect(alarmMessageParts('AI positive rate rose: running-total limit passed on 2024-05-14 (baseline 0.14).')).toEqual([
      'AI positive rate rose: ',
      { term: 'cusum', text: 'running-total limit' },
      ' passed on 2024-05-14 (baseline 0.14).',
    ]);
    expect(alarmMessageParts('AI positive rate fell: gradual shift check fired on 2024-05-14.')).toEqual([
      'AI positive rate fell: ',
      { term: 'page-hinkley', text: 'gradual shift check' },
      ' fired on 2024-05-14.',
    ]);
    // A message without either is one string.
    expect(alarmMessageParts('PSI 0.31 on scanner model.')).toEqual(['PSI 0.31 on scanner model.']);
    for (const a of sequential) {
      const parts = alarmMessageParts(a.message);
      expect(parts.map((p) => (typeof p === 'string' ? p : p.text)).join('')).toBe(a.message);
      expect(parts.some((p) => typeof p !== 'string')).toBe(true);
    }
  });
});

describe('Alerts names the methods as Agreement does (#119)', () => {
  it('built-in conditions say "running-total limit" and "gradual shift"; CUSUM and Page-Hinkley are only in the Term', () => {
    const rows = ruleRows([], [], LIMITS, 'read', CHECKED).filter((r) => r.builtIn);
    const out = rows.find((r) => r.name === 'AI output drift')!;
    expect(out.parts).toContainEqual({ term: 'cusum', text: 'running-total limit 4' });
    expect(out.parts).toContainEqual({ term: 'page-hinkley', text: 'gradual shift' });
    for (const r of rows) expect(r.condition, r.name).not.toMatch(/CUSUM|Page-Hinkley/);
  });

  it('the scanner mix rule says "mix shift of 0.25 or more"; PSI is only in the Term', () => {
    const rows = ruleRows([], [], LIMITS, 'read', CHECKED).filter((r) => r.builtIn);
    const input = rows.find((r) => r.name === 'Scanner and protocol mix')!;
    expect(input.parts).toContainEqual({ term: 'psi', text: 'mix shift of 0.25 or more' });
    for (const r of rows) expect(r.condition, r.name).not.toMatch(/\(PSI\)/);
  });

  it("a firing's method is shown by its plain name; the technical name is in the Term", () => {
    const ts = stopRuleTriggers(sample, drift);
    const cusum = ts.find((t) => t.rule === 'bernoulli-cusum')!;
    expect(firingMethods(cusum)).toEqual([{ term: 'cusum', text: 'Running-total limit' }]);
    const ph = ts.find((t) => t.rule === 'page-hinkley')!;
    expect(firingMethods(ph)).toEqual([{ term: 'page-hinkley', text: 'Gradual shift check' }]);
    for (const t of ts) {
      expect(firingMethods(t).map((m) => m.term)).toEqual(firingTerms(t));
      for (const m of firingMethods(t)) expect(m.text, t.rule).not.toMatch(/CUSUM|Page-Hinkley|\(/);
    }
  });
});
