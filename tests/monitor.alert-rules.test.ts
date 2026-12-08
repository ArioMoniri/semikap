import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RULE_PRESETS,
  SUGGESTED_RULE,
  customRuleTriggers,
  defaultRuleName,
  metricRun,
  monitorOverview,
  parseRules,
  ruleChange,
  ruleCondition,
  ruleDraftErrors,
  ruleFromDraft,
  ruleIdOf,
  ruleRows,
  ruleStatus,
  type CustomRule,
  type MetricRule,
  type RuleDraft,
} from '../src/lib/monitor/alert-rules';
import { appendAuditRecord, verifyAuditLog, type AuditEvent, type AuditRecord } from '../src/lib/monitor/audit-log';
import { concordanceSeries, type PeriodPoint } from '../src/lib/monitor/concordance';
import { monitorDrift } from '../src/lib/monitor/drift';
import { parseMonitorNdjson } from '../src/lib/monitor/schema';
import { alarmRaisedEvents, decisionEvent, stopRuleTriggers, stopRulesFromLog, type StopRuleEntry } from '../src/lib/monitor/stop-rules';

const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;
const drift = monitorDrift(sample, { stratifyBy: 'modelName' });
const LIMITS = { cusumH: 4, psiAlarm: 0.25, alpha: 0.01 };

const agreementRule: MetricRule = {
  id: 'r1',
  kind: 'metric',
  name: 'Agreement below 0.85 for 2 months',
  metric: 'agreement',
  direction: 'below',
  threshold: 0.85,
  periods: 2,
  unit: 'month',
};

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
    expect(ruleCondition(agreementRule)).toBe('Below 0.85 in each of the last 2 months');
    expect(ruleCondition({ ...agreementRule, periods: 1, unit: 'week' })).toBe('Below 0.85 in the latest week');
    expect(ruleCondition({ id: 'x', kind: 'input-change', name: 'n' })).toBe('Any input change, early warnings included');
    expect(defaultRuleName({ ...agreementRule, name: '' })).toBe('Agreement below 0.85 for 2 months');
    expect(defaultRuleName({ kind: 'metric', name: '', metric: 'aiPositiveRate', direction: 'above', threshold: 0.3, periods: 1, unit: 'month' })).toBe(
      'AI positive rate above 0.30 for 1 month',
    );
  });

  it('offers example chips that are valid rules, the suggested one first', () => {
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
    expect(ruleDraftErrors({ ...d, name: 'MRN 1234567 follow-up' })[0]).toMatch(/patient identifier/);
    expect(() => ruleFromDraft({ ...d, threshold: 2 }, 'r2')).toThrow(/between 0 and 1/);
    expect(ruleFromDraft(d, 'r2').name).toBe('Agreement below 0.85 for 2 months');
    expect(ruleFromDraft({ ...d, name: '  Night shift  ' }, 'r2').name).toBe('Night shift');
  });

  it('logs a rule change as a plain line, no ids', () => {
    expect(ruleChange(agreementRule, 'added')).toEqual({
      setting: 'stopRule.add',
      from: '',
      to: 'Agreement below 0.85 for 2 months: Below 0.85 in each of the last 2 months',
    });
    expect(ruleChange(agreementRule, 'removed').to).toBe('');
  });

  it('reads saved rules back, dropping what no longer validates', () => {
    const saved = [agreementRule, { id: 'r2', kind: 'input-change', name: 'Inputs' }, { ...agreementRule, id: 'r3', threshold: 7 }, { ...agreementRule }, null, 'x'];
    expect(parseRules(saved).map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(parseRules(undefined)).toEqual([]);
  });
});

describe('when a metric rule fires', () => {
  it('needs the latest periods with exams to all cross the threshold', () => {
    const rule = { ...agreementRule, periods: 2 };
    expect(metricRun(rule, [point('2024-01', 0.9), point('2024-02', 0.8)])).toBeNull();
    expect(metricRun(rule, [point('2024-01', 0.8), point('2024-02', 0.8), point('2024-03', 0.9)])).toBeNull();
    const run = metricRun(rule, [point('2024-01', 0.9), point('2024-02', 0.8), point('2024-03', 0.7), point('2024-04', 0.84)]);
    expect(run?.map((p) => p.period)).toEqual(['2024-02', '2024-03', '2024-04']);
    // A period with no exams is skipped, not counted as crossing.
    expect(metricRun(rule, [point('2024-01', 0.8), { ...point('2024-02', Number.NaN, 0) }, point('2024-03', 0.8)])?.length).toBe(2);
    expect(metricRun({ ...rule, direction: 'above', threshold: 0.75 }, [point('2024-01', 0.8), point('2024-02', 0.9)])?.length).toBe(2);
  });

  it('opens one event per run, named by its first period, on the sample records', () => {
    // The sample's monthly agreement: 0.976, 0.759, 0.844, 0.742, 0.733, 0.652.
    const series = concordanceSeries(sample, { period: 'month' });
    expect(series.map((p) => p.period)).toEqual(['2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06']);
    const [t, ...rest] = customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift: null });
    expect(rest).toEqual([]);
    expect(t!.key).toBe('rule:r1|2024-02|ich-triage@3.1.0');
    expect(t!.ruleLabel).toBe('Agreement below 0.85 for 2 months');
    expect(t!.layer).toBe('performance');
    expect(t!.statistic).toBeCloseTo(0.652, 3);
    expect(t!.threshold).toBe(0.85);
    expect(t!.message).toBe('Agreement 0.733 (2024-05), 0.652 (2024-06): below 0.85 in each of the last 2 months.');
    expect(t!.window.baseline.n).toBe(0);
    expect(t!.window.monitoring.n).toBe(sample.filter((r) => r.examDate >= '2024-02').length);
    expect(t!.models).toEqual([{ model: 'ich-triage', swVersion: '3.1.0' }]);
    // A threshold the data never crosses opens nothing; no records, nothing either.
    expect(customRuleTriggers([{ ...agreementRule, threshold: 0.5 }], { records: sample, reference: 'read', drift: null })).toEqual([]);
    expect(customRuleTriggers([agreementRule], { records: [], reference: 'read', drift: null })).toEqual([]);
  });

  it('fires an input-change rule on warnings only; alarms already open built-in events', () => {
    const rule: CustomRule = { id: 'in1', kind: 'input-change', name: 'Input change detected' };
    const warn = { layer: 'input' as const, severity: 'warning' as const, method: 'psi', field: 'kvp', statistic: 0.12, threshold: 0.1, message: 'PSI 0.12' };
    const alarm = { ...warn, severity: 'alarm' as const, field: 'site' };
    const perf = { ...warn, layer: 'performance' as const };
    const ts = customRuleTriggers([rule], { records: sample, reference: 'read', drift: { alarms: [warn, alarm, perf], windows: drift.windows } });
    expect(ts).toHaveLength(1);
    expect(ts[0]!.key.startsWith('rule:in1|input|psi|kvp')).toBe(true);
    expect(ts[0]!.ruleLabel).toBe('Input change detected: PSI');
    // Its key can never be one of the built-in events'.
    const builtIn = stopRuleTriggers(sample, { alarms: [warn, alarm], windows: drift.windows }).map((t) => t.key);
    expect(builtIn).not.toContain(ts[0]!.key);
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
    const rows = ruleRows([agreementRule], entries, LIMITS);
    expect(rows.map((r) => r.id)).toEqual(['builtin:performance', 'builtin:output', 'builtin:input', 'builtin:embedding', 'r1']);
    expect(rows.map((r) => r.builtIn)).toEqual([true, true, true, true, false]);
    const r1 = rows.find((r) => r.id === 'r1')!;
    expect(r1).toMatchObject({ status: 'fired', pending: 1, firings: 1, condition: 'Below 0.85 in each of the last 2 months' });
    expect(rows.find((r) => r.id === 'builtin:embedding')).toMatchObject({ status: 'ok', firings: 0 });
    expect(rows.find((r) => r.id === 'builtin:input')!.condition).toBe('A new value, PSI 0.25 or more, or p < 0.01 after Holm');
    // Every event belongs to exactly one row.
    expect(rows.reduce((n, r) => n + r.firings, 0)).toBe(entries.length);
  });

  it('is OK once decided, Paused when the latest decision paused the model', async () => {
    let { log, entries } = await logWith();
    const mine = entries.find((e) => ruleIdOf(e) === 'r1')!;
    log = await appendAll(log, [decisionEvent(mine, { decision: 'pause', reason: 'Checking 20 cases.', decidedBy: 'Dr A' })]);
    entries = stopRulesFromLog(log);
    expect(ruleRows([agreementRule], entries, LIMITS).find((r) => r.id === 'r1')).toMatchObject({ status: 'paused', pending: 0 });
    log = await appendAll(log, [decisionEvent(mine, { decision: 'continue', reason: 'Cases reviewed, fine.', decidedBy: 'Dr A' })]);
    entries = stopRulesFromLog(log);
    expect(ruleStatus(entries.filter((e) => ruleIdOf(e) === 'r1'))).toBe('ok');
    // The chain with rule firings and decisions still verifies: same record shapes.
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });

  it('keeps reading events of a rule that was removed (they stay in the history)', async () => {
    const { entries } = await logWith();
    const rows = ruleRows([], entries, LIMITS);
    expect(rows.every((r) => r.builtIn)).toBe(true);
    expect(entries.some((e) => ruleIdOf(e) === 'r1')).toBe(true);
  });
});

describe('overview status', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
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

  it('is Alert while an alarm waits for a decision', () => {
    const [m] = monitorOverview({ records: sample, entries: [entry()], driftAlarms: [], reference: 'read', now });
    expect(m).toMatchObject({ model: 'ich-triage', versions: ['3.1.0'], status: 'alert' });
    expect(m!.reasons).toEqual(['1 alarm waiting for a decision']);
  });

  it('is Watch after a recent decision or with a drift warning, OK otherwise', () => {
    const base = { records: sample, reference: 'read' as const, now };
    expect(monitorOverview({ ...base, entries: [decided('2026-12-01T00:00:00Z')], driftAlarms: [] })[0]!.status).toBe('watch');
    expect(monitorOverview({ ...base, entries: [decided('2026-10-01T00:00:00Z')], driftAlarms: [] })[0]!.status).toBe('ok');
    expect(monitorOverview({ ...base, entries: [], driftAlarms: [{ severity: 'warning' }] })[0]!.status).toBe('watch');
    expect(monitorOverview({ ...base, entries: [], driftAlarms: [{ severity: 'alarm' }] })[0]!.status).toBe('ok');
    // An event for another model does not count; one that names no model counts for all.
    const other = entry({ trigger: { models: [{ model: 'pe-detect', swVersion: '1' }] } as StopRuleEntry['trigger'] });
    expect(monitorOverview({ ...base, entries: [other], driftAlarms: [] })[0]!.status).toBe('ok');
    const none = entry({ trigger: { models: [] } as unknown as StopRuleEntry['trigger'] });
    expect(monitorOverview({ ...base, entries: [none], driftAlarms: [] })[0]!.status).toBe('alert');
  });

  it('summarises the 30 days up to the latest exam with numbers the app already computes', () => {
    const [m] = monitorOverview({ records: sample, entries: [], driftAlarms: [], reference: 'read', now });
    const last = sample.map((r) => r.examDate).sort().at(-1)!;
    expect(m!.last30.to).toBe(last);
    const since = Date.parse(last) - 30 * 86_400_000;
    expect(m!.last30.exams).toBe(sample.filter((r) => Date.parse(r.examDate) > since).length);
    expect(m!.last30.agreement.n).toBeGreaterThan(0);
    expect(m!.last30.agreement.estimate).toBeGreaterThan(0);
    expect(monitorOverview({ records: [], entries: [entry()], driftAlarms: [], reference: 'read', now })).toEqual([]);
  });
});
