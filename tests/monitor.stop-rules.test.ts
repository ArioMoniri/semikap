import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appendAuditRecord, verifyAuditLog, type AuditEvent, type AuditRecord } from '../src/lib/monitor/audit-log';
import { monitorDrift, type DriftAlarm, type MonitorDriftResult } from '../src/lib/monitor/drift';
import { parseMonitorNdjson, type MonitorRecord } from '../src/lib/monitor/schema';
import { embeddingDrift } from '../src/lib/monitor/embedding-drift';
import { encoderVersion } from '../src/lib/monitor/embedding-sets';
import {
  ReasonNeedsConfirmation,
  STOP_DECISIONS,
  alarmRaisedEvents,
  comparedText,
  decisionEvent,
  embeddingDriftRunEvent,
  embeddingStopRuleAlarms,
  newAlarmEvents,
  stopRuleTriggers,
  stopRulesFromLog,
  type StopRuleAlarm,
} from '../src/lib/monitor/stop-rules';

const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;
const drift = monitorDrift(sample, { stratifyBy: 'modelName' });

async function appendAll(log: AuditRecord[], events: AuditEvent[]): Promise<AuditRecord[]> {
  let out = log;
  let t = Date.parse('2026-12-01T09:00:00Z') + out.length * 1000;
  for (const e of events) out = [...out, await appendAuditRecord(out, e, { now: new Date((t += 1000)).toISOString() })];
  return out;
}

describe('stop-rule triggers', () => {
  it('has alarms to work with in the fixture', () => {
    expect(drift.alarms.some((a) => a.severity === 'alarm')).toBe(true);
    expect(drift.alarms.some((a) => a.severity === 'warning')).toBe(true);
  });

  it('turns every alarm, and no warning, into a trigger with rule, statistic, threshold, window and model', () => {
    const triggers = stopRuleTriggers(sample, drift);
    const alarms = drift.alarms.filter((a) => a.severity === 'alarm');
    expect(triggers).toHaveLength(alarms.length);
    const times = sample.map((r) => r.examDate).sort();
    for (const t of triggers) {
      expect(t.rule).toMatch(/^(chi-square|ks|psi|new-category|bernoulli-cusum|page-hinkley|two-proportion-z)$/);
      expect(Number.isFinite(t.statistic)).toBe(true);
      expect(Number.isFinite(t.threshold)).toBe(true);
      expect(t.models).toEqual([{ model: 'ich-triage', swVersion: '3.1.0' }]);
      expect(t.window.baseline.n).toBe(drift.windows.baseline);
      expect(t.window.monitoring.n).toBe(drift.windows.monitoring);
      expect(t.window.baseline.from).toBe(times[0]);
      expect(t.window.monitoring.to).toBe(times[times.length - 1]);
      expect(t.message.length).toBeGreaterThan(0);
    }
    const cusum = triggers.find((t) => t.rule === 'bernoulli-cusum' && t.onsetExamId);
    expect(cusum).toBeDefined();
    expect(cusum!.ruleLabel).toMatch(/CUSUM/);
    // Keys are unique: one trigger per alarm.
    expect(new Set(triggers.map((t) => t.key)).size).toBe(triggers.length);
  });

  it('takes the model of the onset exam for a sequential alarm', () => {
    const recs: MonitorRecord[] = sample.map((r, i) => (i % 2 ? { ...r, aiResult: { ...r.aiResult, swVersion: '3.2.0' } } : r));
    const d = monitorDrift(recs, { stratifyBy: 'modelName' });
    const t = stopRuleTriggers(recs, d).find((x) => x.onsetExamId);
    expect(t).toBeDefined();
    const onset = recs.find((r) => r.accessionNumber === t!.onsetExamId)!;
    expect(t!.models).toEqual([{ model: onset.aiResult.model, swVersion: onset.aiResult.swVersion }]);
    // A window-level alarm lists every model version in the monitoring window.
    const w = stopRuleTriggers(recs, d).find((x) => !x.onsetExamId);
    expect(w?.models).toEqual([
      { model: 'ich-triage', swVersion: '3.1.0' },
      { model: 'ich-triage', swVersion: '3.2.0' },
    ]);
  });

  it('drops non-finite statistics instead of failing to hash them', () => {
    const fake: MonitorDriftResult = {
      ...drift,
      alarms: [{ layer: 'output', severity: 'alarm', method: 'psi', statistic: NaN, threshold: 0.25, message: 'm' } as DriftAlarm],
    };
    const [t] = stopRuleTriggers(sample, fake);
    expect(t!.statistic).toBeNull();
  });

  it('opens events for alarms of other detectors: no onset exam, a separate encoder model', async () => {
    const embedding = (version: string): StopRuleAlarm => ({
      layer: 'input',
      severity: 'alarm',
      method: 'mmd',
      statistic: 0.042,
      threshold: 0.02,
      message: 'Image embeddings moved away from the baseline.',
      encoder: { model: 'dinov2-vits14', swVersion: version },
    });
    const triggers = stopRuleTriggers(sample, { ...drift, alarms: [embedding('1'), embedding('2'), { ...embedding('1'), severity: 'warning' }] });
    expect(triggers).toHaveLength(2);
    const [t] = triggers;
    expect(t!.rule).toBe('mmd');
    expect(t!.ruleLabel).toBe('Input change: MMD');
    expect(t!.onsetExamId).toBeUndefined();
    expect(t!.onsetAt).toBeUndefined();
    expect(t!.encoder).toEqual({ model: 'dinov2-vits14', swVersion: '1' });
    // The AI model is still the one monitored, from the monitoring window.
    expect(t!.models).toEqual([{ model: 'ich-triage', swVersion: '3.1.0' }]);
    // A different encoder version is a different event.
    expect(new Set(triggers.map((x) => x.key)).size).toBe(2);

    const log = await appendAll([], alarmRaisedEvents([], triggers, 'Dr A'));
    const rules = stopRulesFromLog(log);
    expect(rules.map((r) => r.status)).toEqual(['pending', 'pending']);
    expect(rules[0]!.trigger.encoder).toEqual({ model: 'dinov2-vits14', swVersion: '1' });
    expect(alarmRaisedEvents(log, triggers, 'Dr A')).toEqual([]);
  });

  it('labels the embedding drift methods, and shows other methods by name', () => {
    const alarm = (method: string): StopRuleAlarm => ({ layer: 'embedding', severity: 'alarm', method, statistic: 1, threshold: 0.5, message: 'm' });
    const labels = stopRuleTriggers(sample, { ...drift, alarms: ['mmd', 'domain-classifier', 'ks-pca', 'site-detector'].map(alarm) }).map((t) => t.ruleLabel);
    expect(labels).toEqual(['Input change: MMD', 'Input change: domain classifier AUC', 'Input change: KS on PCA', 'site-detector']);
  });
});

describe('embedding drift alarms as stop-rule events', () => {
  // Two clearly different sets: every embedding test alarms.
  const n = 60;
  const d = 4;
  const ref = new Float32Array(n * d);
  const cur = new Float32Array(n * d);
  for (let i = 0; i < n * d; i++) {
    ref[i] = Math.sin(i * 12.9898) * 0.1;
    cur[i] = Math.sin(i * 78.233) * 0.1 + 1;
  }
  const result = embeddingDrift({ n, d, data: ref }, { n, d, data: cur }, { permutations: 200, seed: 7, model: 'Toy encoder 1 (fp32)', reference: 'Reference', current: 'Current' });
  const model = { label: 'Toy encoder 1 (fp32)', name: 'Toy encoder', version: '1', sha256: 'ab'.repeat(32) };
  const encoder = encoderVersion(model);

  it('names the encoder by model id and revision', () => {
    expect(encoder).toEqual({ model: 'Toy encoder', swVersion: `1+sha256:${'ab'.repeat(6)}` });
    expect(encoderVersion({ ...model, hfRepo: 'org/toy-encoder' }).model).toBe('org/toy-encoder');
    expect(encoderVersion({ label: 'x', name: 'x', version: '2' })).toEqual({ model: 'x', swVersion: '2' });
  });

  it('opens a pending stop-rule event with the encoder in the key and no onset exam', async () => {
    expect(result.alarms.some((a) => a.severity === 'alarm')).toBe(true);
    const emb = embeddingStopRuleAlarms(result.alarms, encoder);
    expect(emb.every((a) => a.layer === 'embedding' && a.encoder === encoder)).toBe(true);
    const triggers = stopRuleTriggers(sample, { ...drift, alarms: [...drift.alarms, ...emb] });
    const embTriggers = triggers.filter((t) => t.layer === 'embedding');
    expect(embTriggers).toHaveLength(result.alarms.filter((a) => a.severity === 'alarm').length);
    for (const t of embTriggers) {
      expect(t.key).toContain(`encoder:Toy encoder@1+sha256:${'ab'.repeat(6)}`);
      expect(t.onsetExamId).toBeUndefined();
      expect(t.encoder).toEqual(encoder);
      expect(t.ruleLabel).toMatch(/^Input change: /);
    }
    // The drift alarms are still there, once each.
    expect(triggers.length - embTriggers.length).toBe(drift.alarms.filter((a) => a.severity === 'alarm').length);
    // Every event waits for a person's decision.
    const log = await appendAll([], alarmRaisedEvents([], triggers, 'Dr A'));
    const rules = stopRulesFromLog(log).filter((r) => r.trigger.layer === 'embedding');
    expect(rules.length).toBe(embTriggers.length);
    expect(rules.every((r) => r.status === 'pending')).toBe(true);
    // Another encoder revision is another event.
    const other = embeddingStopRuleAlarms(result.alarms, { ...encoder, swVersion: '2' });
    expect(alarmRaisedEvents(log, stopRuleTriggers(sample, { ...drift, alarms: other }), 'Dr A').length).toBe(embTriggers.length);
  });

  it('opens events with no monitoring records loaded', () => {
    const triggers = stopRuleTriggers([], { alarms: embeddingStopRuleAlarms(result.alarms, encoder), windows: { config: {} } });
    expect(triggers.length).toBeGreaterThan(0);
    expect(triggers[0]!.models).toEqual([]);
    expect(triggers[0]!.window.monitoring.n).toBe(0);
  });

  it('logs the run with the encoder and the tests, not the set names', async () => {
    const named = { ...result, reference: 'Baseline Q3', current: 'scan_MRN123' };
    const e = embeddingDriftRunEvent(named, encoder, 'Dr A');
    expect(e.kind).toBe('embedding-drift.run');
    expect(e.actor).toBe('Dr A');
    expect(e.data.encoder).toEqual(encoder);
    expect(e.data).toMatchObject({ nReference: n, nCurrent: n, d });
    expect(JSON.stringify(e)).not.toContain('Baseline Q3');
    expect(JSON.stringify(e)).not.toContain('MRN123');
    const log = await appendAll([], [e]);
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });
});

describe('stop-rule log', () => {
  it('raises each alarm once, even when the report is rebuilt', async () => {
    const triggers = stopRuleTriggers(sample, drift);
    const first = alarmRaisedEvents([], triggers, 'Dr A');
    expect(first).toHaveLength(triggers.length);
    expect(first.every((e) => e.kind === 'alarm.raised' && e.actor === 'Dr A')).toBe(true);
    const log = await appendAll([], first);
    expect(alarmRaisedEvents(log, triggers, 'Dr A')).toEqual([]);
    expect(alarmRaisedEvents(log, [...triggers, { ...triggers[0]!, key: 'new|key' }], 'Dr A')).toHaveLength(1);
  });

  it('lists open stop rules and the decisions taken on them, newest decision last', async () => {
    const triggers = stopRuleTriggers(sample, drift).slice(0, 2);
    let log = await appendAll([], alarmRaisedEvents([], triggers, 'Dr A'));
    let rules = stopRulesFromLog(log);
    expect(rules).toHaveLength(2);
    expect(rules.every((r) => r.status === 'pending' && r.decisions.length === 0)).toBe(true);
    expect(rules[0]!.trigger).toEqual(triggers[0]);

    log = await appendAll(log, [decisionEvent(rules[0]!, { decision: 'pause', reason: 'Rate doubled on one scanner.', decidedBy: 'Dr A' })]);
    log = await appendAll(log, [decisionEvent(rules[0]!, { decision: 'continue', reason: 'Vendor confirmed a protocol change; reviewed 20 cases.', decidedBy: 'Dr B' })]);
    rules = stopRulesFromLog(log);
    expect(rules[0]!.status).toBe('continue');
    expect(rules[0]!.decisions.map((d) => [d.decision, d.decidedBy])).toEqual([
      ['pause', 'Dr A'],
      ['continue', 'Dr B'],
    ]);
    expect(rules[1]!.status).toBe('pending');
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });

  it('records the decision as an acknowledgement that points at the raised alarm', () => {
    const rule = { seq: 7, key: 'k', raisedAt: '2026-12-01T00:00:00Z' };
    const e = decisionEvent(rule, { decision: 'retrain-escalate', reason: '  Escalated to the vendor.  ', decidedBy: 'Dr A' });
    expect(e).toEqual({
      kind: 'alarm.acknowledged',
      actor: 'Dr A',
      data: { stopRuleSeq: 7, key: 'k', decision: 'retrain-escalate', reason: 'Escalated to the vendor.', decidedBy: 'Dr A' },
    });
  });

  it('requires a decision from the list, a reason and who decided', () => {
    const rule = { seq: 0, key: 'k', raisedAt: '2026-12-01T00:00:00Z' };
    expect(() => decisionEvent(rule, { decision: 'ignore' as never, reason: 'x', decidedBy: 'a' })).toThrow(/decision/);
    expect(() => decisionEvent(rule, { decision: 'continue', reason: '   ', decidedBy: 'a' })).toThrow(/reason/);
    expect(() => decisionEvent(rule, { decision: 'continue', reason: 'ok', decidedBy: ' ' })).toThrow(/who decided/);
    expect(STOP_DECISIONS.map((d) => d.value)).toEqual(['continue', 'pause', 'retrain-escalate']);
  });

  it('words the escalation for a bought product: inform the vendor or report an incident (#263)', () => {
    // A department cannot retrain a CE-marked product; the stored value stays so old logs still verify.
    expect(STOP_DECISIONS.map((d) => d.label)).toEqual(['Continue', 'Pause the model', 'Inform the vendor / report an incident']);
    expect(STOP_DECISIONS.some((d) => /retrain/i.test(d.label))).toBe(false);
  });

  it('ignores a decision that points at no raised alarm', async () => {
    const log = await appendAll([], [
      { kind: 'alarm.acknowledged', actor: 'x', data: { stopRuleSeq: 5, key: 'k', decision: 'continue', reason: 'r', decidedBy: 'x' } },
    ]);
    expect(stopRulesFromLog(log)).toEqual([]);
  });
});

describe('what a window-test alarm compares (#57)', () => {
  const triggers = stopRuleTriggers(sample, drift);

  it('records the p-value compared with alpha, and names the statistic, for KS and chi-square', () => {
    const window = triggers.filter((t) => t.rule === 'ks' || t.rule === 'chi-square');
    expect(window.length).toBeGreaterThan(0);
    for (const t of window) {
      expect(t.compared).toBe('p-value');
      expect(t.pValue).not.toBeNull();
      expect(t.pValue!).toBeLessThan(t.threshold!);
      expect(t.statisticName).toMatch(/^(KS D|chi-square)$/);
      if (t.layer === 'input') {
        expect(t.pAdjustment).toBe('holm');
        expect(t.pUnadjusted!).toBeLessThanOrEqual(t.pValue!);
      }
      const text = comparedText(t);
      expect(text).toMatch(/p (< 0\.001|= 0\.\d{3}) \(alarm when p < α = 0\.01\)/);
      expect(text).toContain(`${t.statisticName} = ${t.statistic!.toFixed(3)}`);
      expect(text).not.toMatch(/threshold/);
    }
  });

  it('marks sequential and PSI alarms as comparing the statistic itself', () => {
    for (const t of triggers.filter((x) => ['bernoulli-cusum', 'page-hinkley', 'psi', 'new-category'].includes(x.rule))) {
      expect(t.compared).toBe('statistic');
      expect(comparedText(t)).toMatch(/^Statistic [\d.]+, threshold [\d.]+$/);
    }
  });

  it('records the agreement z-test p-value', () => {
    const alarms: DriftAlarm[] = [
      { layer: 'performance', severity: 'alarm', method: 'two-proportion-z', statistic: -3.1, threshold: 0.01, compared: 'p-value', pValue: 0.002, statisticName: 'z', message: 'm' },
    ];
    const [t] = stopRuleTriggers(sample, { ...drift, alarms });
    expect(comparedText(t!)).toBe('p = 0.002 (alarm when p < α = 0.01); z = -3.100');
  });

  it('says "p < 0.001", not "p = < 0.001", and shows enough digits to compare with a small α', () => {
    const base: DriftAlarm = { layer: 'performance', severity: 'alarm', method: 'two-proportion-z', statistic: -5, threshold: 0.01, compared: 'p-value', pValue: 0.00001, statisticName: 'z', message: 'm' };
    const one = (a: DriftAlarm) => comparedText(stopRuleTriggers(sample, { ...drift, alarms: [a] })[0]!);
    expect(one(base)).toBe('p < 0.001 (alarm when p < α = 0.01); z = -5');
    // α = 0.001: p = 0.0004 must not read "p < 0.001", and 0.0012 must not read "0.001".
    expect(one({ ...base, threshold: 0.001, pValue: 0.0004 })).toBe('p = 0.0004 (alarm when p < α = 0.001); z = -5');
    expect(one({ ...base, threshold: 0.001, pValue: 0.0012, severity: 'alarm' })).toMatch(/^p = 0\.0012 /);
    expect(one({ ...base, threshold: 0.0001, pValue: 0.00004 })).toMatch(/^p = 0\.00004 \(alarm when p < α = 0\.0001\)/);
  });

  it('shows both conditions of the domain classifier, α included', () => {
    const a: DriftAlarm = { layer: 'embedding', severity: 'alarm', method: 'domain-classifier', statistic: 0.83, threshold: 0.7, compared: 'statistic', pValue: 0.0004, alpha: 0.01, statisticName: 'AUC', message: 'm' };
    const [t] = stopRuleTriggers(sample, { ...drift, alarms: [a] });
    expect(t!.alpha).toBe(0.01);
    expect(comparedText(t!)).toBe('AUC = 0.830 and p < 0.001 (alarm when AUC ≥ 0.700 and p < α = 0.01)');
  });

  it('reads older records without the new fields and does not imply the statistic crossed alpha', async () => {
    const [t] = triggers.filter((x) => x.rule === 'ks');
    const { compared: _c, pValue: _p, pUnadjusted: _u, pAdjustment: _a, statisticName: _n, ...old } = t!;
    const log = await appendAll([], [{ kind: 'alarm.raised', actor: 'a', data: { key: old.key, trigger: old as unknown as Record<string, unknown> } }]);
    const [e] = stopRulesFromLog(log);
    expect(comparedText(e!.trigger)).toMatch(/^Statistic [\d.]+; α 0\.01 applies to the p-value, which this record does not hold$/);
  });

  it('keeps the existing audit fields (statistic and threshold) next to the new ones', async () => {
    const log = await appendAll([], alarmRaisedEvents([], triggers, 'p'));
    const ks = log.find((r) => (r.data.trigger as { rule: string }).rule === 'ks')!;
    const tr = ks.data.trigger as Record<string, unknown>;
    expect(Object.keys(tr)).toEqual(expect.arrayContaining(['statistic', 'threshold', 'compared', 'pValue', 'statisticName']));
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });
});

describe('decision reasons are scanned for identifiers', () => {
  const rule = { seq: 3, key: 'k' };

  it('asks for confirmation when the reason looks like it holds a patient identifier', () => {
    let err: unknown;
    try {
      decisionEvent(rule, { decision: 'pause', reason: 'Checked MRN 1234567 with Smith, John.', decidedBy: 'Dr A' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ReasonNeedsConfirmation);
    const kinds = (err as ReasonNeedsConfirmation).warnings.map((w) => w.kind);
    expect(kinds).toEqual(expect.arrayContaining(['mrn', 'name-like']));
    // Samples are redacted; the reason itself is not in the error.
    expect(JSON.stringify((err as ReasonNeedsConfirmation).warnings)).not.toContain('1234567');
  });

  it('records the reason once the person confirms, and a clean reason at once', () => {
    const e = decisionEvent(rule, { decision: 'pause', reason: 'Checked MRN 12345678.', decidedBy: 'Dr A', identifiersConfirmed: true });
    expect(e.data.reason).toBe('Checked MRN 12345678.');
    expect(decisionEvent(rule, { decision: 'continue', reason: 'Positive rate rose on one scanner; paused while 20 cases are reviewed.', decidedBy: 'Dr A' }).kind).toBe(
      'alarm.acknowledged',
    );
  });
});

describe('the reason check catches common ways of writing a person or a date', () => {
  const rule = { seq: 4, key: 'k' };
  const flagged = (reason: string): boolean => {
    try {
      decisionEvent(rule, { decision: 'pause', reason, decidedBy: 'QA lead' });
      return false;
    } catch (e) {
      if (e instanceof ReasonNeedsConfirmation) return true;
      throw e;
    }
  };

  it.each([
    'Patient John Smith',
    'Reviewed by Jane Doe',
    'pt Smith J',
    'Doe J',
    'Mr. Jones',
    'DOB 03/04/1980',
    'seen 3 Apr 1980',
    'NHS 943 476 5919',
    'scan from 12.05.2023 reread',
    'seen on March 3, 1980',
    'Dr Patel asked for a pause',
    'mrn: A12345',
  ])('asks for confirmation: %s', (reason) => {
    expect(flagged(reason)).toBe(true);
  });

  it.each([
    'Positive rate rose on one scanner; paused while 20 cases are reviewed.',
    'Monitoring Alert after Holm Bonferroni correction on Model A; checked the KS D of 0.291.',
    'Drift on site 2 since the March scanner upgrade; nnU-Net v2 and TotalSegmentator both affected.',
    'Patient safety review found no harm; continue with weekly checks.',
    'Version 0.15.0 baseline, alpha 0.01, window of 200 exams.',
  ])('records at once: %s', (reason) => {
    expect(flagged(reason)).toBe(false);
  });
});

describe('newAlarmEvents: the alarm-raising rule, unit-tested (#91)', () => {
  it('returns one event per new key and nothing for keys already in the log', async () => {
    const triggers = stopRuleTriggers(sample, drift);
    expect(triggers.length).toBeGreaterThan(1);
    const first = newAlarmEvents([], triggers, 'Local');
    expect(first).toHaveLength(new Set(triggers.map((t) => t.key)).size);
    expect(first.every((e) => e.kind === 'alarm.raised')).toBe(true);
    const log = await appendAll([], first);
    expect(newAlarmEvents(log, triggers, 'Local')).toEqual([]);
    // A trigger listed twice opens one event.
    const fresh = { ...triggers[0]!, key: 'new|key' };
    const again = newAlarmEvents(log, [fresh, fresh, ...triggers], 'Local');
    expect(again).toHaveLength(1);
    expect(again[0]!.data.key).toBe('new|key');
    // The same records as alarmRaisedEvents writes: the record kinds and the chain are unchanged.
    expect(first).toEqual(alarmRaisedEvents([], triggers, 'Local'));
    expect((await verifyAuditLog(await appendAll(log, again))).ok).toBe(true);
  });
});
