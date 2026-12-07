/**
 * Stop-rule log: every drift or performance alarm (Bernoulli CUSUM,
 * Page–Hinkley, PSI, chi-square, KS, a new category, or the agreement
 * z-test; warnings do not count) opens a stop-rule event that needs a
 * person's decision: continue, pause the model, or retrain / escalate, with a
 * reason and who decided. Alarms of other detectors (embedding drift, for
 * one) open events too: they need only the fields of {@link StopRuleAlarm},
 * may have no onset exam, and can name the separate model (`encoder`) whose
 * output they were computed on.
 *
 * The events live in the monitoring audit log (`alarm.raised` and
 * `alarm.acknowledged` records), so the list is read back from the hash
 * chain and cannot be edited without breaking it. Pure module.
 */

import type { AuditEvent, AuditRecord } from './audit-log';
import { splitWindows, type DriftAlarm, type DriftLayer, type WindowConfig } from './drift';
import type { EmbeddingDriftResult } from './embedding-drift';
import type { MonitorRecord } from './schema';

export type StopDecision = 'continue' | 'pause' | 'retrain-escalate';

export const STOP_DECISIONS: readonly { value: StopDecision; label: string }[] = [
  { value: 'continue', label: 'Continue' },
  { value: 'pause', label: 'Pause the model' },
  { value: 'retrain-escalate', label: 'Retrain or escalate' },
];

export interface ModelVersion {
  model: string;
  swVersion: string;
}

/**
 * What a stop-rule event needs from an alarm. {@link DriftAlarm} has this
 * shape; so can alarms of detectors added later.
 */
export interface StopRuleAlarm {
  layer: DriftLayer;
  severity: DriftAlarm['severity'];
  /** The detector; one without a label below is shown by this name. */
  method: string;
  field?: string;
  stratum?: string;
  direction?: 'up' | 'down';
  statistic: number;
  threshold: number;
  /** Exam at which a sequential detector crossed its limit; absent for window tests and embedding drift. */
  accessionNumber?: string;
  at?: string;
  message: string;
  /** The model whose output the alarm was computed on, when it is not the monitored AI model (an image encoder for embedding drift). */
  encoder?: ModelVersion;
}

interface WindowSpan {
  n: number;
  /** First and last exam date-time in the window. */
  from?: string;
  to?: string;
}

/** What fired: everything a reviewer needs to judge the alarm later. */
export interface StopRuleTrigger {
  /** Identity of the alarm: one stop-rule event per key. */
  key: string;
  /** The detector, e.g. "bernoulli-cusum". */
  rule: string;
  ruleLabel: string;
  layer: DriftLayer;
  field?: string;
  stratum?: string;
  direction?: 'up' | 'down';
  /** Null when the statistic was not a finite number. */
  statistic: number | null;
  threshold: number | null;
  /** Exam (pseudonymised id) and date at which a sequential detector crossed its limit. */
  onsetExamId?: string;
  onsetAt?: string;
  message: string;
  window: { baseline: WindowSpan; monitoring: WindowSpan; config: WindowConfig };
  /** The model version at the onset exam, or every model version in the monitoring window. */
  models: ModelVersion[];
  /** The separate model the alarm was computed with (see {@link StopRuleAlarm.encoder}). */
  encoder?: ModelVersion;
}

export interface StopRuleDecision {
  seq: number;
  at: string;
  decision: StopDecision;
  reason: string;
  decidedBy: string;
}

export interface StopRuleEntry {
  /** Sequence number of the `alarm.raised` record. */
  seq: number;
  key: string;
  raisedAt: string;
  raisedBy: string;
  trigger: StopRuleTrigger;
  decisions: StopRuleDecision[];
  /** The latest decision, or pending. */
  status: StopDecision | 'pending';
}

const METHOD_LABELS: Readonly<Record<string, string>> = {
  'chi-square': 'Chi-square test',
  ks: 'Kolmogorov-Smirnov test',
  psi: 'PSI',
  'new-category': 'New category',
  'bernoulli-cusum': 'Bernoulli CUSUM',
  'page-hinkley': 'Page-Hinkley',
  'two-proportion-z': 'Agreement z-test',
  mmd: 'Input change: MMD',
  'domain-classifier': 'Input change: domain classifier AUC',
  'ks-pca': 'Input change: KS on PCA',
};

function methodLabel(method: string): string {
  return Object.hasOwn(METHOD_LABELS, method) ? METHOD_LABELS[method]! : method;
}

export function decisionLabel(d: StopDecision | 'pending'): string {
  return d === 'pending' ? 'Waiting for a decision' : STOP_DECISIONS.find((x) => x.value === d)!.label;
}

function finite(n: number): number | null {
  return Number.isFinite(n) ? n : null;
}

function span(rs: readonly MonitorRecord[]): WindowSpan {
  return { n: rs.length, ...(rs.length ? { from: rs[0]!.examDate, to: rs[rs.length - 1]!.examDate } : {}) };
}

function versions(rs: readonly MonitorRecord[]): ModelVersion[] {
  const seen = new Map<string, ModelVersion>();
  for (const r of rs) seen.set(`${r.aiResult.model}\u0000${r.aiResult.swVersion}`, { model: r.aiResult.model, swVersion: r.aiResult.swVersion });
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
}

/**
 * One trigger per alarm (severity "alarm") of a drift result. `records` must
 * be the records the drift result was computed from, so the windows can be
 * described by their first and last exams. Alarms from other detectors can be
 * added to `alarms` (`{ ...drift, alarms: [...drift.alarms, ...more] }`).
 */
export function stopRuleTriggers(
  records: readonly MonitorRecord[],
  drift: { alarms: readonly StopRuleAlarm[]; windows: { config: WindowConfig } },
): StopRuleTrigger[] {
  const w = splitWindows(records, drift.windows.config);
  const window = { baseline: span(w.baseline), monitoring: span(w.monitoring), config: drift.windows.config };
  const windowModels = versions(w.monitoring);
  const byId = new Map(records.map((r) => [r.accessionNumber, r]));
  return drift.alarms
    .filter((a) => a.severity === 'alarm')
    .map((a) => {
      const onset = a.accessionNumber !== undefined ? byId.get(a.accessionNumber) : undefined;
      const models = onset ? versions([onset]) : windowModels;
      const key = [
        a.layer,
        a.method,
        a.field ?? '',
        a.stratum ?? '',
        a.direction ?? '',
        a.accessionNumber ?? '',
        models.map((m) => `${m.model}@${m.swVersion}`).join(','),
        ...(a.encoder ? [`encoder:${a.encoder.model}@${a.encoder.swVersion}`] : []),
      ].join('|');
      const t: StopRuleTrigger = {
        key,
        rule: a.method,
        ruleLabel: methodLabel(a.method),
        layer: a.layer,
        ...(a.field !== undefined ? { field: a.field } : {}),
        ...(a.stratum !== undefined ? { stratum: a.stratum } : {}),
        ...(a.direction !== undefined ? { direction: a.direction } : {}),
        statistic: finite(a.statistic),
        threshold: finite(a.threshold),
        ...(a.accessionNumber !== undefined ? { onsetExamId: a.accessionNumber } : {}),
        ...(a.at !== undefined ? { onsetAt: a.at } : {}),
        message: a.message,
        window,
        models,
        ...(a.encoder ? { encoder: { model: a.encoder.model, swVersion: a.encoder.swVersion } } : {}),
      };
      return t;
    });
}

/**
 * Embedding-drift alarms (layer "embedding") as stop-rule alarms naming the
 * image encoder they were computed with, so an alarm from another encoder or
 * revision opens its own event. They have no onset exam. Pass them to
 * {@link stopRuleTriggers} next to the drift alarms.
 */
export function embeddingStopRuleAlarms(alarms: readonly DriftAlarm[], encoder: ModelVersion): StopRuleAlarm[] {
  return alarms.filter((a) => a.layer === 'embedding').map((a) => ({ ...a, encoder }));
}

/**
 * The audit event for one embedding-drift run: the encoder, set sizes and the
 * results of the three tests. Set names are left out (they are the user's to
 * choose and could have been typed from a file name); the alarms themselves
 * are logged as stop-rule events.
 */
export function embeddingDriftRunEvent(r: EmbeddingDriftResult, encoder: ModelVersion, actor: string): AuditEvent {
  const count = (sev: DriftAlarm['severity']) => r.alarms.filter((a) => a.severity === sev).length;
  return {
    kind: 'embedding-drift.run',
    actor,
    data: {
      encoder: { model: encoder.model, swVersion: encoder.swVersion },
      nReference: r.nReference,
      nCurrent: r.nCurrent,
      totalReference: r.totalReference,
      totalCurrent: r.totalCurrent,
      d: r.d,
      parameters: Object.fromEntries(Object.entries(r.parameters).map(([k, v]) => [k, finite(v)])),
      mmd: { mmd2: finite(r.mmd.mmd2), pValue: finite(r.mmd.pValue), permutations: r.mmd.permutations, sigma: finite(r.mmd.sigma) },
      classifier: { auc: finite(r.classifier.auc), low: finite(r.classifier.low), high: finite(r.classifier.high), pValue: finite(r.classifier.pValue) },
      ks: { components: r.ks.components.length, minPAdjusted: finite(r.ks.minPAdjusted) },
      alarms: count('alarm'),
      warnings: count('warning'),
    },
  };
}

function raisedKeys(log: readonly AuditRecord[]): Set<string> {
  const keys = new Set<string>();
  for (const r of log) if (r.kind === 'alarm.raised' && typeof r.data.key === 'string') keys.add(r.data.key);
  return keys;
}

/**
 * `alarm.raised` events for the triggers the log has not seen yet. An alarm
 * with the same rule, layer, field, stratum, direction, onset exam and model
 * version is recorded once, however often the report is rebuilt.
 */
export function alarmRaisedEvents(log: readonly AuditRecord[], triggers: readonly StopRuleTrigger[], actor: string): AuditEvent[] {
  const seen = raisedKeys(log);
  const out: AuditEvent[] = [];
  for (const t of triggers) {
    if (seen.has(t.key)) continue;
    seen.add(t.key);
    out.push({ kind: 'alarm.raised', actor, data: { key: t.key, trigger: t as unknown as Record<string, unknown> } });
  }
  return out;
}

/**
 * The `alarm.acknowledged` event that records a person's decision on a
 * stop-rule event. Throws when the decision is not one of
 * {@link STOP_DECISIONS}, or the reason or the decider is blank.
 */
export function decisionEvent(
  rule: Pick<StopRuleEntry, 'seq' | 'key'>,
  input: { decision: StopDecision; reason: string; decidedBy: string },
): AuditEvent {
  if (!STOP_DECISIONS.some((d) => d.value === input.decision)) throw new Error(`unknown decision "${String(input.decision)}"`);
  const reason = input.reason.trim();
  const decidedBy = input.decidedBy.trim();
  if (!reason) throw new Error('a reason is required');
  if (!decidedBy) throw new Error('who decided is required');
  return {
    kind: 'alarm.acknowledged',
    actor: decidedBy,
    data: { stopRuleSeq: rule.seq, key: rule.key, decision: input.decision, reason, decidedBy },
  };
}

/** Stop-rule events in the order they fired, each with its decisions. */
export function stopRulesFromLog(log: readonly AuditRecord[]): StopRuleEntry[] {
  const bySeq = new Map<number, StopRuleEntry>();
  const out: StopRuleEntry[] = [];
  for (const r of log) {
    if (r.kind === 'alarm.raised' && typeof r.data.key === 'string' && r.data.trigger && typeof r.data.trigger === 'object') {
      const e: StopRuleEntry = {
        seq: r.seq,
        key: r.data.key,
        raisedAt: r.ts,
        raisedBy: r.actor,
        trigger: r.data.trigger as StopRuleTrigger,
        decisions: [],
        status: 'pending',
      };
      bySeq.set(r.seq, e);
      out.push(e);
    } else if (r.kind === 'alarm.acknowledged') {
      const e = bySeq.get(r.data.stopRuleSeq as number);
      const decision = r.data.decision as StopDecision;
      if (!e || !STOP_DECISIONS.some((d) => d.value === decision)) continue;
      e.decisions.push({ seq: r.seq, at: r.ts, decision, reason: String(r.data.reason ?? ''), decidedBy: String(r.data.decidedBy ?? r.actor) });
      e.status = decision;
    }
  }
  return out;
}
