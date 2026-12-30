/**
 * Stop-rule log: every drift or performance alarm (Bernoulli CUSUM,
 * Page–Hinkley, PSI, chi-square, KS, a new category, or the agreement
 * z-test; warnings do not count) opens a stop-rule event that needs a
 * person's decision: continue, pause the model, or inform the vendor / report an incident, with a
 * reason and who decided. Alarms of other detectors (embedding drift, for
 * one) open events too: they need only the fields of {@link StopRuleAlarm},
 * may have no onset exam, and can name the separate model (`encoder`) whose
 * output they were computed on.
 *
 * The events live in the monitoring audit log (`alarm.raised` and
 * `alarm.acknowledged` records), so the list is read back from the hash
 * chain: an edit breaks the chain, so changes to it can be detected. Pure module.
 */

import type { AuditEvent, AuditRecord } from './audit-log';
import { splitWindows, type DriftAlarm, type DriftLayer, type WindowConfig } from './drift';
import type { EmbeddingDriftResult } from './embedding-drift';
import type { MonitorRecord } from './schema';
import { pClause, pDigitsFor } from '../ui/format';
import { scanIdentifierText, type PhiWarning } from '../benchmark/network-log';

export type StopDecision = 'continue' | 'pause' | 'retrain-escalate';

export const STOP_DECISIONS: readonly { value: StopDecision; label: string }[] = [
  { value: 'continue', label: 'Continue' },
  { value: 'pause', label: 'Pause the model' },
  { value: 'retrain-escalate', label: 'Inform the vendor / report an incident' },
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
  /** See {@link DriftAlarm.compared}; absent means "statistic". */
  compared?: DriftAlarm['compared'];
  pValue?: number;
  pUnadjusted?: number;
  pAdjustment?: DriftAlarm['pAdjustment'];
  statisticName?: string;
  alpha?: number;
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
  /** The limit: on the scale of `statistic`, or α (a p-value limit) when `compared` is "p-value". */
  threshold: number | null;
  /**
   * Which quantity was compared with `threshold`: "statistic" (CUSUM,
   * Page–Hinkley, PSI, new category, domain-classifier AUC) or "p-value"
   * (KS, chi-square, agreement z-test, MMD, KS on PCA: alarm when
   * `pValue` < α). Added after 0.15.0; records written before have no
   * `compared`, and for their window tests `threshold` is α while the
   * p-value was not stored.
   */
  compared?: 'statistic' | 'p-value';
  /** The p-value compared with α (adjusted when `pAdjustment` is set); null when not finite. */
  pValue?: number | null;
  /** The p-value before adjustment. */
  pUnadjusted?: number | null;
  /** Multiple-testing adjustment applied to `pValue`. */
  pAdjustment?: 'holm' | 'bonferroni';
  /** Name of `statistic`: "KS D", "chi-square", "z", "PSI", "MMD²", "AUC". */
  statisticName?: string;
  /** See {@link DriftAlarm.alpha}: the α the p-value also had to be below. */
  alpha?: number;
  /** Exam (pseudonymised id) and date at which a sequential detector crossed its limit. */
  onsetExamId?: string;
  onsetAt?: string;
  message: string;
  window: { baseline: WindowSpan; monitoring: WindowSpan; config: WindowConfig };
  /** The model version at the onset exam, or every model version in the monitoring window. */
  models: ModelVersion[];
  /** The separate model the alarm was computed with (see {@link StopRuleAlarm.encoder}). */
  encoder?: ModelVersion;
  /**
   * "warning" when a rule a person added fired on a drift warning (an early
   * warning, not an alarm). Absent for alarms. Added after 0.15.0, as are the
   * fields below; they ride inside the record's data, so the canonical form
   * and the hash chain are as before.
   */
  severity?: 'alarm' | 'warning';
  /** Rules a person added: the rule's id and name when it fired. */
  ruleId?: string;
  ruleName?: string;
  /** Rules a person added: what the rule was when it fired, the reference in force included. */
  ruleDef?: Record<string, unknown>;
  /** Metric rules: what the AI was compared with. */
  reference?: string;
  /** Metric rules: the periods that met the rule, with x/n. */
  periods?: { period: string; x: number; n: number; estimate: number }[];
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

/** Rules whose `threshold` was α in records written before `compared` was added. */
const LEGACY_ALPHA_RULES = new Set(['ks', 'chi-square', 'two-proportion-z', 'ks-pca']);

const num3 = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n) ? 'n/a' : Number.isInteger(n) ? String(n) : n.toFixed(3);
/** α as typed (0.01, not 0.010). */
const alphaText = (n: number | null) => (n === null ? 'n/a' : String(Number(n.toPrecision(3))));

/**
 * What the alarm compared, for the stop-rule card and the report. A window
 * test reads "Holm-adjusted p = 0.007 (alarm when p < α = 0.01); KS D =
 * 0.291": the p-value is what crossed α, the statistic is context. Other
 * rules read "Statistic 4.210, threshold 4.000"; the domain classifier, which
 * needs both, reads "AUC = 0.830 and p < 0.001 (alarm when AUC ≥ 0.700 and
 * p < α = 0.01)". A record written before the
 * p-value was stored says that α applies to a p-value it does not hold.
 */
export function comparedText(t: StopRuleTrigger): string {
  const text = comparedCore(t);
  return t.severity === 'warning' ? `Early warning: ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
}

function comparedCore(t: StopRuleTrigger): string {
  if (t.compared === 'p-value') {
    const adj = t.pAdjustment === 'holm' ? 'Holm-adjusted ' : t.pAdjustment === 'bonferroni' ? 'Bonferroni-adjusted ' : '';
    return `${adj}${pClause(t.pValue, { digits: pDigitsFor(t.threshold) })} (alarm when p < α = ${alphaText(t.threshold)}); ${t.statisticName ?? 'statistic'} = ${num3(t.statistic)}`;
  }
  if (t.compared === undefined && LEGACY_ALPHA_RULES.has(t.rule)) {
    return `Statistic ${num3(t.statistic)}; α ${alphaText(t.threshold)} applies to the p-value, which this record does not hold`;
  }
  if (t.alpha !== undefined) {
    const name = t.statisticName ?? 'Statistic';
    return `${name} = ${num3(t.statistic)} and ${pClause(t.pValue, { digits: pDigitsFor(t.alpha) })} (alarm when ${name} ≥ ${num3(t.threshold)} and p < α = ${alphaText(t.alpha)})`;
  }
  const p = t.pValue !== undefined && t.pValue !== null ? `; ${pClause(t.pValue)}` : '';
  return `Statistic ${num3(t.statistic)}, threshold ${num3(t.threshold)}${p}`;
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
        compared: a.compared ?? 'statistic',
        ...(a.pValue !== undefined ? { pValue: finite(a.pValue) } : {}),
        ...(a.pUnadjusted !== undefined ? { pUnadjusted: finite(a.pUnadjusted) } : {}),
        ...(a.pAdjustment !== undefined ? { pAdjustment: a.pAdjustment } : {}),
        ...(a.statisticName !== undefined ? { statisticName: a.statisticName } : {}),
        ...(a.alpha !== undefined ? { alpha: a.alpha } : {}),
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
 * The rule Monitor raises alarms by: one `alarm.raised` event per trigger
 * whose key the log has not seen, and none when every key is known (so a
 * report rebuilt with the same results writes nothing). Pure; the panel only
 * appends what this returns. Same records as {@link alarmRaisedEvents}.
 */
export function newAlarmEvents(log: readonly AuditRecord[], triggers: readonly StopRuleTrigger[], actor: string): AuditEvent[] {
  if (triggers.length === 0) return [];
  const seen = raisedKeys(log);
  if (triggers.every((t) => seen.has(t.key))) return [];
  return alarmRaisedEvents(log, triggers, actor);
}

/**
 * A decision reason that looks like it holds a patient identifier (a record
 * number, a date, a name, …; the identifier scan of the benchmark bundle).
 * What goes into the audit log stays there (changes to it can be detected), so the person confirms first.
 * `warnings` carry redacted samples only.
 */
export class ReasonNeedsConfirmation extends Error {
  constructor(readonly warnings: PhiWarning[]) {
    super('The reason looks like it contains a patient identifier; confirm before it goes into the audit log.');
    this.name = 'ReasonNeedsConfirmation';
  }
}

/**
 * The `alarm.acknowledged` event that records a person's decision on a
 * stop-rule event. Throws when the decision is not one of
 * {@link STOP_DECISIONS}, or the reason or the decider is blank, and throws
 * {@link ReasonNeedsConfirmation} when the reason looks like it holds an
 * identifier and `identifiersConfirmed` is not set.
 */
export function decisionEvent(
  rule: Pick<StopRuleEntry, 'seq' | 'key'>,
  input: { decision: StopDecision; reason: string; decidedBy: string; identifiersConfirmed?: boolean },
): AuditEvent {
  if (!STOP_DECISIONS.some((d) => d.value === input.decision)) throw new Error(`unknown decision "${String(input.decision)}"`);
  const reason = input.reason.trim();
  const decidedBy = input.decidedBy.trim();
  if (!reason) throw new Error('a reason is required');
  if (!decidedBy) throw new Error('who decided is required');
  if (!input.identifiersConfirmed) {
    const warnings = scanIdentifierText([reason], 'decision reason', { freeText: true });
    if (warnings.length > 0) throw new ReasonNeedsConfirmation(warnings);
  }
  return {
    kind: 'alarm.acknowledged',
    actor: decidedBy,
    data: { stopRuleSeq: rule.seq, key: rule.key, decision: input.decision, reason, decidedBy },
  };
}

/**
 * One `alarm.acknowledged` event per stop-rule event, all with the same
 * decision and reason ("Decide all"). The reason is checked for identifiers
 * once, as for a single decision; each event is still its own record.
 */
export function decisionEvents(
  rules: readonly Pick<StopRuleEntry, 'seq' | 'key'>[],
  input: { decision: StopDecision; reason: string; decidedBy: string; identifiersConfirmed?: boolean },
): AuditEvent[] {
  if (rules.length === 0) return [];
  const first = decisionEvent(rules[0]!, input);
  return [first, ...rules.slice(1).map((r) => decisionEvent(r, { ...input, identifiersConfirmed: true }))];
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
