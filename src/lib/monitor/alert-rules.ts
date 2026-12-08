/**
 * Monitor › Alerts and Overview (UX spec §3.4, §12): the stop rules as a
 * list, rules a person adds, and each monitored model's status.
 *
 * Two kinds of rule:
 * - Built in, one per drift layer: every drift alarm already opens a
 *   stop-rule event (lib/monitor/stop-rules.ts). Nothing here changes that.
 * - Added by a person ("Agreement below 0.85 for 2 months", "Input change
 *   detected"). They read numbers the Agreement and Inputs pages already
 *   show (the per-period estimates, the drift warnings); nothing new is
 *   estimated. When one is met it opens a stop-rule event through the same
 *   `alarm.raised` record, its key starting `rule:<id>|`, so the audit log's
 *   record shapes and the hash chain stay as they are.
 *
 * Rule status and model status are derived from the stop-rule events read
 * back from the audit log. Pure module.
 */

import { scanIdentifierText } from '../benchmark/network-log';
import {
  concordanceSeries,
  monitorConcordance,
  periodKey,
  type PeriodPoint,
  type PeriodUnit,
  type Proportion,
  type ReferenceKind,
} from './concordance';
import type { DriftAlarm, DriftLayer, WindowConfig } from './drift';
import type { MonitorRecord } from './schema';
import { stopRuleTriggers, type ModelVersion, type StopRuleAlarm, type StopRuleEntry, type StopRuleTrigger } from './stop-rules';

export const RULE_METRICS = ['agreement', 'ppa', 'npa', 'aiPositiveRate'] as const;
export type RuleMetric = (typeof RULE_METRICS)[number];

/** What each metric is called in a rule. */
export const RULE_METRIC_LABELS: Record<RuleMetric, string> = {
  agreement: 'Agreement',
  ppa: 'Positive agreement (PPA)',
  npa: 'Negative agreement (NPA)',
  aiPositiveRate: 'AI positive rate',
};

export interface MetricRule {
  id: string;
  kind: 'metric';
  name: string;
  metric: RuleMetric;
  direction: 'below' | 'above';
  /** On the 0–1 scale of the estimate. */
  threshold: number;
  /** Consecutive periods the estimate has to stay past the threshold. */
  periods: number;
  /** Calendar months or ISO weeks, as Agreement groups the exams. */
  unit: PeriodUnit;
}

/** Any input change, early warnings included (alarms open a stop rule on their own). */
export interface InputChangeRule {
  id: string;
  kind: 'input-change';
  name: string;
}

export type CustomRule = MetricRule | InputChangeRule;
export type RuleDraft = Omit<MetricRule, 'id'> | Omit<InputChangeRule, 'id'>;

const MAX_RULE_PERIODS = 12;
const MAX_NAME = 80;

/** Example chips in the Create stop rule sheet. */
export const RULE_PRESETS: ReadonlyArray<{ id: string; label: string; draft: RuleDraft }> = [
  {
    id: 'agreement-below',
    label: 'Agreement drops below 0.85',
    draft: { kind: 'metric', name: '', metric: 'agreement', direction: 'below', threshold: 0.85, periods: 2, unit: 'month' },
  },
  {
    id: 'ppa-below',
    label: 'Positive agreement below 0.80',
    draft: { kind: 'metric', name: '', metric: 'ppa', direction: 'below', threshold: 0.8, periods: 2, unit: 'month' },
  },
  {
    id: 'positive-rate-above',
    label: 'AI positive rate above 0.30',
    draft: { kind: 'metric', name: '', metric: 'aiPositiveRate', direction: 'above', threshold: 0.3, periods: 1, unit: 'month' },
  },
  { id: 'input-change', label: 'Input change detected', draft: { kind: 'input-change', name: '' } },
];

/** The rule the empty list suggests (UX spec §8.1). */
export const SUGGESTED_RULE = RULE_PRESETS[0]!;

function periodWord(unit: PeriodUnit, n: number): string {
  const w = unit === 'month' ? 'month' : 'week';
  return n === 1 ? w : `${n} ${w}s`;
}

const two = (n: number) => n.toFixed(2);

/** What a rule watches, in a few words. */
function ruleWatches(rule: RuleDraft): string {
  return rule.kind === 'metric' ? RULE_METRIC_LABELS[rule.metric] : 'Scanner, protocol and image inputs';
}

/** The condition in plain words: "Below 0.85 in each of the last 2 months". */
export function ruleCondition(rule: RuleDraft): string {
  if (rule.kind === 'input-change') return 'Any input change, early warnings included';
  const where =
    rule.periods === 1 ? `in the latest ${periodWord(rule.unit, 1)}` : `in each of the last ${periodWord(rule.unit, rule.periods)}`;
  return `${rule.direction === 'below' ? 'Below' : 'Above'} ${two(rule.threshold)} ${where}`;
}

/** A name for a rule nobody named: "Agreement below 0.85 for 2 months". */
export function defaultRuleName(rule: RuleDraft): string {
  if (rule.kind === 'input-change') return 'Input change detected';
  const span = rule.periods === 1 ? `1 ${periodWord(rule.unit, 1)}` : periodWord(rule.unit, rule.periods);
  return `${RULE_METRIC_LABELS[rule.metric]} ${rule.direction} ${two(rule.threshold)} for ${span}`;
}

/**
 * Problems with a draft, in the words the sheet shows; empty when it can be
 * saved. The name goes into the audit log, which cannot be edited, so one
 * that looks like it holds a patient identifier is refused.
 */
export function ruleDraftErrors(d: RuleDraft): string[] {
  const out: string[] = [];
  if (d.name.trim().length > MAX_NAME) out.push(`Keep the name under ${MAX_NAME} characters.`);
  if (d.name.trim() && scanIdentifierText([d.name], 'rule name').length > 0) {
    out.push('The name looks like it contains a patient identifier. Name the rule after what it watches.');
  }
  if (d.kind === 'metric') {
    if (!RULE_METRICS.includes(d.metric)) out.push('Choose what the rule watches.');
    if (d.unit !== 'month' && d.unit !== 'week') out.push('Choose months or weeks.');
    if (!(Number.isFinite(d.threshold) && d.threshold > 0 && d.threshold < 1)) out.push('The threshold must be between 0 and 1, for example 0.85.');
    if (!(Number.isInteger(d.periods) && d.periods >= 1 && d.periods <= MAX_RULE_PERIODS)) {
      out.push(`The number of periods must be a whole number from 1 to ${MAX_RULE_PERIODS}.`);
    }
  }
  return out;
}

/** The draft as a rule, with its name filled in. Throws when `ruleDraftErrors` is not empty. */
export function ruleFromDraft(d: RuleDraft, id: string): CustomRule {
  const errors = ruleDraftErrors(d);
  if (errors.length) throw new Error(errors.join(' '));
  const name = d.name.trim() || defaultRuleName(d);
  return d.kind === 'metric'
    ? { id, kind: 'metric', name, metric: d.metric, direction: d.direction, threshold: d.threshold, periods: d.periods, unit: d.unit }
    : { id, kind: 'input-change', name };
}

/** The `settings.change` entry that records a rule added or removed (a plain-words line, no ids). */
export function ruleChange(rule: CustomRule, change: 'added' | 'removed'): { setting: string; from: string; to: string } {
  const text = `${rule.name}: ${ruleCondition(rule)}`;
  return change === 'added' ? { setting: 'stopRule.add', from: '', to: text } : { setting: 'stopRule.remove', from: text, to: '' };
}

/** Saved rules, keeping only the ones that still validate. */
export function parseRules(raw: unknown): CustomRule[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomRule[] = [];
  const ids = new Set<string>();
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue;
    const r = v as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(r.id) || ids.has(r.id) || typeof r.name !== 'string' || !r.name.trim()) continue;
    let rule: CustomRule | null = null;
    if (r.kind === 'input-change') rule = { id: r.id, kind: 'input-change', name: r.name };
    else if (r.kind === 'metric' && (r.direction === 'below' || r.direction === 'above')) {
      rule = {
        id: r.id,
        kind: 'metric',
        name: r.name,
        metric: r.metric as RuleMetric,
        direction: r.direction,
        threshold: Number(r.threshold),
        periods: Number(r.periods),
        unit: r.unit as PeriodUnit,
      };
    }
    if (rule && ruleDraftErrors(rule).length === 0) {
      ids.add(rule.id);
      out.push(rule);
    }
  }
  return out;
}

// --- Firing ------------------------------------------------------------------

/** Prefix of the stop-rule event key of a rule added by a person. */
const RULE_KEY = 'rule:';

function versions(rs: readonly MonitorRecord[]): ModelVersion[] {
  const seen = new Map<string, ModelVersion>();
  for (const r of rs) seen.set(`${r.aiResult.model}\u0000${r.aiResult.swVersion}`, { model: r.aiResult.model, swVersion: r.aiResult.swVersion });
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
}

export interface RuleInputs {
  records: readonly MonitorRecord[];
  /** What the AI is compared with, as Agreement compares it. */
  reference: ReferenceKind;
  /** Drift alarms and warnings, embedding ones included, with the windows they were computed on. */
  drift: { alarms: readonly StopRuleAlarm[]; windows: { config: WindowConfig } } | null;
}

/**
 * The run of periods, latest last, in which `rule` is met; null when the
 * latest `rule.periods` periods with exams do not all cross the threshold.
 */
export function metricRun(rule: MetricRule, series: readonly PeriodPoint[]): PeriodPoint[] | null {
  const pts = series.filter((p) => p[rule.metric].n > 0 && Number.isFinite(p[rule.metric].estimate));
  const crosses = (p: PeriodPoint) => (rule.direction === 'below' ? p[rule.metric].estimate < rule.threshold : p[rule.metric].estimate > rule.threshold);
  let start = pts.length;
  while (start > 0 && crosses(pts[start - 1]!)) start--;
  const run = pts.slice(start);
  return run.length >= rule.periods ? run : null;
}

function metricTrigger(rule: MetricRule, run: PeriodPoint[], records: readonly MonitorRecord[]): StopRuleTrigger {
  const keys = new Set(run.map((p) => p.period));
  const inRun = records.filter((r) => keys.has(periodKey(r.examDate, rule.unit)));
  const models = versions(inRun);
  const last = run.slice(-rule.periods);
  const values = last.map((p) => `${p[rule.metric].estimate.toFixed(3)} (${p.period})`).join(', ');
  const latest = last[last.length - 1]![rule.metric].estimate;
  return {
    // One event per run of periods past the threshold: the run's first period names it.
    key: [`${RULE_KEY}${rule.id}`, run[0]!.period, models.map((m) => `${m.model}@${m.swVersion}`).join(',')].join('|'),
    rule: `rule-${rule.metric}-${rule.direction}`,
    ruleLabel: rule.name,
    layer: rule.metric === 'aiPositiveRate' ? 'output' : 'performance',
    direction: rule.direction === 'below' ? 'down' : 'up',
    statistic: latest,
    threshold: rule.threshold,
    compared: 'statistic',
    statisticName: RULE_METRIC_LABELS[rule.metric],
    message: `${RULE_METRIC_LABELS[rule.metric]} ${values}: ${ruleCondition(rule).toLowerCase()}.`,
    window: {
      baseline: { n: 0 },
      monitoring: { n: inRun.length, ...(inRun.length ? { from: inRun[0]!.examDate, to: inRun[inRun.length - 1]!.examDate } : {}) },
      config: {},
    },
    models,
  };
}

/** Warnings of the input layers (DICOM fields, images), as triggers of an input-change rule. */
function inputChangeTriggers(rule: InputChangeRule, inputs: RuleInputs): StopRuleTrigger[] {
  if (!inputs.drift) return [];
  const warnings = inputs.drift.alarms.filter((a) => a.severity === 'warning' && (a.layer === 'input' || a.layer === 'embedding'));
  if (warnings.length === 0) return [];
  // stopRuleTriggers keeps alarms only; a warning is what this rule asks for.
  const as = warnings.map((a) => ({ ...a, severity: 'alarm' as const }));
  return stopRuleTriggers(inputs.records, { alarms: as, windows: inputs.drift.windows }).map((t) => ({
    ...t,
    key: `${RULE_KEY}${rule.id}|${t.key}`,
    ruleLabel: `${rule.name}: ${t.ruleLabel}`,
  }));
}

/**
 * Stop-rule triggers of the rules a person added that are met now. A metric
 * rule reads the same per-period estimates Agreement shows (by month or by
 * week, as the rule says).
 */
export function customRuleTriggers(rules: readonly CustomRule[], inputs: RuleInputs): StopRuleTrigger[] {
  const out: StopRuleTrigger[] = [];
  const series = new Map<PeriodUnit, PeriodPoint[]>();
  for (const rule of rules) {
    if (rule.kind === 'metric') {
      if (inputs.records.length === 0) continue;
      if (!series.has(rule.unit)) series.set(rule.unit, concordanceSeries(inputs.records, { period: rule.unit, reference: inputs.reference }));
      const run = metricRun(rule, series.get(rule.unit)!);
      if (run) out.push(metricTrigger(rule, run, inputs.records));
    } else out.push(...inputChangeTriggers(rule, inputs));
  }
  return out;
}

// --- The rule list -------------------------------------------------------------

export type RuleStatus = 'ok' | 'fired' | 'paused';

export const RULE_STATUS_LABELS: Record<RuleStatus, string> = {
  ok: 'OK',
  fired: 'Fired, awaiting decision',
  paused: 'Paused',
};

export interface RuleRow {
  /** `builtin:<layer>` or the rule's id. */
  id: string;
  builtIn: boolean;
  name: string;
  watches: string;
  condition: string;
  status: RuleStatus;
  /** Events of this rule still waiting for a decision. */
  pending: number;
  /** Every event this rule opened. */
  firings: number;
  /** The rule a person added (absent for built-in rules). */
  rule?: CustomRule;
}

/** The rule (row id) a stop-rule event belongs to. */
export function ruleIdOf(e: Pick<StopRuleEntry, 'key' | 'trigger'>): string {
  if (e.key.startsWith(RULE_KEY)) return e.key.slice(RULE_KEY.length).split('|')[0]!;
  return `builtin:${e.trigger.layer}`;
}

/**
 * Status from a rule's events: waiting for a decision when any is; Paused
 * when the latest decision on them paused the model; else OK.
 */
export function ruleStatus(entries: readonly StopRuleEntry[]): RuleStatus {
  if (entries.some((e) => e.status === 'pending')) return 'fired';
  const latest = entries.flatMap((e) => e.decisions).sort((a, b) => a.seq - b.seq).at(-1);
  return latest?.decision === 'pause' ? 'paused' : 'ok';
}

/** The limits the built-in rules use, as the Agreement options set them. */
export interface BuiltInLimits {
  cusumH: number;
  psiAlarm: number;
  alpha: number;
}

const BUILT_IN: ReadonlyArray<{ layer: DriftLayer; name: string; watches: string; condition: (l: BuiltInLimits) => string }> = [
  {
    layer: 'performance',
    name: 'Agreement drift',
    watches: 'Agreement with the reader',
    condition: (l) => `Falls from the baseline (CUSUM limit ${l.cusumH}, or p < ${l.alpha})`,
  },
  {
    layer: 'output',
    name: 'AI output drift',
    watches: 'AI positive rate and scores',
    condition: (l) => `Shift from the baseline (CUSUM limit ${l.cusumH}, Page-Hinkley)`,
  },
  {
    layer: 'input',
    name: 'Scanner and protocol mix',
    watches: 'DICOM fields: scanner, software, kernel, slice thickness',
    condition: (l) => `A new value, PSI ${l.psiAlarm} or more, or p < ${l.alpha} after Holm`,
  },
  {
    layer: 'embedding',
    name: 'Input change (images)',
    watches: 'Images compared with a reference set',
    condition: (l) => `The image sets differ, p < ${l.alpha} (run under Inputs)`,
  },
];

/** Built-in rules first, then the ones a person added, each with its status. */
export function ruleRows(rules: readonly CustomRule[], entries: readonly StopRuleEntry[], limits: BuiltInLimits): RuleRow[] {
  const by = new Map<string, StopRuleEntry[]>();
  for (const e of entries) {
    const id = ruleIdOf(e);
    by.set(id, [...(by.get(id) ?? []), e]);
  }
  const row = (id: string, base: Omit<RuleRow, 'status' | 'pending' | 'firings' | 'id'>): RuleRow => {
    const es = by.get(id) ?? [];
    return { id, ...base, status: ruleStatus(es), pending: es.filter((e) => e.status === 'pending').length, firings: es.length };
  };
  return [
    ...BUILT_IN.map((b) =>
      row(`builtin:${b.layer}`, { builtIn: true, name: b.name, watches: b.watches, condition: b.condition(limits) }),
    ),
    ...rules.map((r) => row(r.id, { builtIn: false, name: r.name, watches: ruleWatches(r), condition: ruleCondition(r), rule: r })),
  ];
}

// --- Overview ----------------------------------------------------------------

export type ModelStatus = 'ok' | 'watch' | 'alert';

export const MODEL_STATUS_LABELS: Record<ModelStatus, string> = { ok: 'OK', watch: 'Watch', alert: 'Alert' };

export interface ModelOverview {
  /** The AI model's name (aiResult.model). */
  model: string;
  versions: string[];
  status: ModelStatus;
  /** Why, in plain words; empty when OK. */
  reasons: string[];
  /** The 30 days up to this model's latest exam. */
  last30: { from: string; to: string; exams: number; agreement: Proportion };
}

const DAY = 86_400_000;
export const RECENT_DAYS = 30;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One row per monitored AI model, from data the app already has:
 * - Alert: a stop-rule event for it waits for a decision;
 * - Watch: one was decided in the last 30 days, or the drift checks show a warning;
 * - OK otherwise.
 * Events that name no model (image input change without records) count for every model.
 * Drift warnings come from checks over all records, so they count for every model too.
 */
export function monitorOverview(input: {
  records: readonly MonitorRecord[];
  entries: readonly StopRuleEntry[];
  /** Drift alarms of every layer, warnings included (only warnings are read). */
  driftAlarms: readonly Pick<DriftAlarm, 'severity'>[];
  reference: ReferenceKind;
  /** "Now", for "decided in the last 30 days" (tests fix it). */
  now: number;
}): ModelOverview[] {
  const byModel = new Map<string, MonitorRecord[]>();
  for (const r of input.records) byModel.set(r.aiResult.model, [...(byModel.get(r.aiResult.model) ?? []), r]);
  const warnings = input.driftAlarms.filter((a) => a.severity === 'warning').length;
  return [...byModel.keys()].sort().map((model) => {
    const rs = byModel.get(model)!;
    const mine = input.entries.filter((e) => e.trigger.models.length === 0 || e.trigger.models.some((m) => m.model === model));
    const pending = mine.filter((e) => e.status === 'pending').length;
    const recent = mine.filter((e) => e.decisions.some((d) => input.now - Date.parse(d.at) <= RECENT_DAYS * DAY)).length;
    const reasons: string[] = [];
    if (pending) reasons.push(`${plural(pending, 'alarm', 'alarms')} waiting for a decision`);
    if (recent) reasons.push(`${plural(recent, 'alarm', 'alarms')} decided in the last ${RECENT_DAYS} days`);
    if (warnings) reasons.push(`${plural(warnings, 'drift warning', 'drift warnings')}`);
    const status: ModelStatus = pending ? 'alert' : recent || warnings ? 'watch' : 'ok';
    const sorted = [...rs].sort((a, b) => (a.examDate < b.examDate ? -1 : a.examDate > b.examDate ? 1 : 0));
    const to = sorted[sorted.length - 1]!.examDate;
    const since = Date.parse(to) - RECENT_DAYS * DAY;
    const window = sorted.filter((r) => Date.parse(r.examDate) > since);
    return {
      model,
      versions: [...new Set(sorted.map((r) => r.aiResult.swVersion))],
      status,
      reasons,
      last30: {
        from: window[0]!.examDate,
        to,
        exams: window.length,
        agreement: monitorConcordance(window, { reference: input.reference }).agreement,
      },
    };
  });
}
