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
 *   `alarm.raised` record, its key starting `rule:<signature>|`, where the
 *   signature spells out the rule's definition and the reference in force,
 *   so the same rule added again does not fire the same run twice. The
 *   trigger also carries the rule's id, name and definition. The audit
 *   log's record shapes and the hash chain stay as they are.
 *
 * Rule status and model status are derived from the stop-rule events read
 * back from the audit log. Pure module.
 */

import { wilsonInterval } from '../benchmark/concordance';
import { scanIdentifierText } from '../benchmark/network-log';
import { fieldLabel } from '../ui/format';
import { term, type TermId } from '../ui/glossary';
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
import {
  comparedText,
  stopRuleTriggers,
  type ModelVersion,
  type StopRuleAlarm,
  type StopRuleEntry,
  type StopRuleTrigger,
} from './stop-rules';
import { pushTo } from '../collections/group';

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
  /**
   * Fewest exams (the estimate's n) a period needs to count. A period with
   * fewer breaks the run, except the latest, which is left out while it fills.
   */
  minN: number;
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
const MAX_RULE_MIN_N = 10_000;
const MAX_NAME = 80;
/**
 * Fewest exams per period for a new rule. Its own value, not Subgroups'
 * minimum n: for "agreement below 0.85, 2 in a row" with a true 0.92, a false
 * alarm within 12 months is about 29% at 10 exams and 8% at 30, and a drop to
 * 0.75 is caught 57% against 81% of the time.
 */
export const DEFAULT_RULE_MIN_N = 30;
/** What a rule saved before rules had a minimum fired with; kept so its signature does not change. */
const LEGACY_RULE_MIN_N = 10;

/** Example chips in the Create stop rule sheet. */
export const RULE_PRESETS: ReadonlyArray<{ id: string; label: string; draft: RuleDraft }> = [
  {
    id: 'agreement-below',
    label: 'Agreement drops below 0.85',
    draft: { kind: 'metric', name: '', metric: 'agreement', direction: 'below', threshold: 0.85, periods: 2, unit: 'month', minN: DEFAULT_RULE_MIN_N },
  },
  {
    id: 'ppa-below',
    label: 'Positive agreement below 0.80',
    draft: { kind: 'metric', name: '', metric: 'ppa', direction: 'below', threshold: 0.8, periods: 2, unit: 'month', minN: DEFAULT_RULE_MIN_N },
  },
  {
    id: 'positive-rate-above',
    label: 'AI positive rate above 0.30',
    draft: { kind: 'metric', name: '', metric: 'aiPositiveRate', direction: 'above', threshold: 0.3, periods: 1, unit: 'month', minN: DEFAULT_RULE_MIN_N },
  },
  { id: 'input-change', label: 'Input change detected', draft: { kind: 'input-change', name: '' } },
];

/** The rule the empty list suggests (UX spec §8.1). */
export const SUGGESTED_RULE = RULE_PRESETS[0]!;

function periodWord(unit: PeriodUnit, n: number): string {
  const w = unit === 'month' ? 'month' : 'week';
  return n === 1 ? w : `${n} ${w}s`;
}

/**
 * A threshold as the person typed it, with at least two decimals: 0.85, 0.30,
 * 0.855, 0.0001 (not "0.00"). Up to six decimals.
 */
function thr(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const decimals = n.toFixed(6).replace(/0+$/, '').split('.')[1]?.length ?? 0;
  return n.toFixed(Math.max(2, decimals));
}

/** Decimals `thr` shows for `n`. */
const decimalsOf = (n: number) => thr(n).split('.')[1]?.length ?? 2;

/** What each metric is called in a sentence ("a true positive agreement of …"). */
const METRIC_WORDS: Record<RuleMetric, string> = {
  agreement: 'agreement',
  ppa: 'positive agreement',
  npa: 'negative agreement',
  aiPositiveRate: 'AI positive rate',
};

/** What a rule watches, in a few words. */
function ruleWatches(rule: RuleDraft): string {
  return rule.kind === 'metric' ? RULE_METRIC_LABELS[rule.metric] : 'Scanner, protocol and image inputs';
}

const exams = (n: number) => `${n} ${n === 1 ? 'exam' : 'exams'}`;

/** The condition in plain words: "Below 0.85 in each of the last 2 months, with at least 30 exams each". */
export function ruleCondition(rule: RuleDraft): string {
  if (rule.kind === 'input-change') return 'Any input change, early warnings included';
  const where =
    rule.periods === 1 ? `in the latest ${periodWord(rule.unit, 1)}` : `in each of the last ${periodWord(rule.unit, rule.periods)}`;
  const enough = `with at least ${exams(rule.minN)}${rule.periods === 1 ? '' : ' each'}`;
  return `${rule.direction === 'below' ? 'Below' : 'Above'} ${thr(rule.threshold)} ${where}, ${enough}`;
}

/**
 * How far one period's estimate can sit from the truth at the rule's minimum:
 * the Wilson 95% CI of an estimate equal to the threshold, read as the
 * true values it is consistent with. Empty for a draft that is not valid yet.
 */
export function periodRangeText(rule: Omit<MetricRule, 'id'>): string {
  const { minN: n, threshold: t } = rule;
  if (!(Number.isInteger(n) && n >= 1 && Number.isFinite(t) && t > 0 && t < 1)) return '';
  const r = wilsonInterval(t * n, n);
  const d = decimalsOf(t);
  const word = Object.hasOwn(METRIC_WORDS, rule.metric) ? METRIC_WORDS[rule.metric] : 'value';
  return `With ${exams(n)}, an observed ${thr(t)} is consistent with a true ${word} of ${r.low.toFixed(d)} to ${r.high.toFixed(d)} (95% CI).`;
}

/** A name for a rule nobody named: "Agreement below 0.85 for 2 months". */
export function defaultRuleName(rule: RuleDraft): string {
  if (rule.kind === 'input-change') return 'Input change detected';
  const span = rule.periods === 1 ? `1 ${periodWord(rule.unit, 1)}` : periodWord(rule.unit, rule.periods);
  return `${RULE_METRIC_LABELS[rule.metric]} ${rule.direction} ${thr(rule.threshold)} for ${span}`;
}

/**
 * Problems with a draft, in the words the sheet shows; empty when it can be
 * saved. The name goes into the audit log, where changes can be detected, so one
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
    if (!(Number.isFinite(d.threshold) && d.threshold > 0 && d.threshold < 1)) out.push('The threshold must be greater than 0 and less than 1, for example 0.85.');
    if (!(Number.isInteger(d.periods) && d.periods >= 1 && d.periods <= MAX_RULE_PERIODS)) {
      out.push(`The number of periods must be a whole number from 1 to ${MAX_RULE_PERIODS}.`);
    }
    if (!(Number.isInteger(d.minN) && d.minN >= 1 && d.minN <= MAX_RULE_MIN_N)) {
      out.push('The minimum number of exams per period must be a whole number, 1 or more.');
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
    ? { id, kind: 'metric', name, metric: d.metric, direction: d.direction, threshold: d.threshold, periods: d.periods, unit: d.unit, minN: d.minN }
    : { id, kind: 'input-change', name };
}

/** What a rule is, without its id and name; for a metric rule, with the reference in force. */
export type RuleDefinition =
  | { kind: 'metric'; metric: RuleMetric; direction: 'below' | 'above'; threshold: number; periods: number; unit: PeriodUnit; minN: number; reference: ReferenceKind }
  | { kind: 'input-change' };

function ruleDefinition(rule: CustomRule, reference: ReferenceKind): RuleDefinition {
  if (rule.kind === 'input-change') return { kind: 'input-change' };
  const { metric, direction, threshold, periods, unit, minN } = rule;
  return { kind: 'metric', metric, direction, threshold, periods, unit, minN, reference };
}

/**
 * The definition spelled out, "metric:agreement:below:0.85:2:month:min10:read".
 * Firings are keyed by it, so two rules with the same definition share their
 * firings and the same run never fires twice.
 */
export function ruleSignature(rule: CustomRule, reference: ReferenceKind): string {
  const d = ruleDefinition(rule, reference);
  return d.kind === 'input-change'
    ? 'input-change'
    : ['metric', d.metric, d.direction, d.threshold, d.periods, d.unit, `min${d.minN}`, d.reference].join(':');
}

/**
 * The `settings.change` entry that records a rule added or removed: a
 * plain-words line, and beside it the rule's id, signature and definition so
 * a firing can be tied to the rule that opened it.
 */
export function ruleChange(
  rule: CustomRule,
  change: 'added' | 'removed',
  reference: ReferenceKind,
): { setting: string; from: string; to: string; rule: { id: string; signature: string; definition: RuleDefinition } } {
  const text = `${rule.name}: ${ruleCondition(rule)}`;
  const def = { id: rule.id, signature: ruleSignature(rule, reference), definition: ruleDefinition(rule, reference) };
  return change === 'added'
    ? { setting: 'stopRule.add', from: '', to: text, rule: def }
    : { setting: 'stopRule.remove', from: text, to: '', rule: def };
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
        // Saved before rules had a minimum.
        minN: r.minN === undefined ? LEGACY_RULE_MIN_N : Number(r.minN),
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

/** Oldest first by the time each exam date stands for (offsets differ, so not as text). */
function byTime(rs: readonly MonitorRecord[]): MonitorRecord[] {
  // Each date read once, not twice per comparison (issue #161). The comparator
  // gives the same answer for every pair as comparing the parsed dates inline,
  // so the stable sort gives the same order, ties and invalid dates included.
  const at = rs.map((r) => Date.parse(r.examDate));
  return rs
    .map((_, i) => i)
    .sort((a, b) => at[a]! - at[b]!)
    .map((i) => rs[i]!);
}

export interface RuleInputs {
  records: readonly MonitorRecord[];
  /** What the AI is compared with, as Agreement compares it. */
  reference: ReferenceKind;
  /** Drift alarms and warnings, embedding ones included, with the windows they were computed on. */
  drift: { alarms: readonly StopRuleAlarm[]; windows: { config: WindowConfig } } | null;
}

/** The period after `key`: "2024-12" → "2025-01", "2020-W53" → "2021-W01". */
function nextPeriod(key: string, unit: PeriodUnit): string {
  if (unit === 'month') {
    const [y, m] = key.split('-').map(Number) as [number, number];
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  const [, y, w] = /^(\d{4})-W(\d{2})$/.exec(key)!.map(Number) as [number, number, number];
  // Monday of ISO week 1 is the Monday on or before 4 January.
  const jan4 = Date.UTC(y, 0, 4);
  const monday = jan4 - (((new Date(jan4).getUTCDay() || 7) - 1) * 86_400_000);
  return periodKey(new Date(monday + w * 7 * 86_400_000).toISOString(), 'week');
}

/** The period before `key`: "2025-01" → "2024-12", "2021-W01" → "2020-W53". */
/** The period before `key` ("2024-01" → "2023-12"; "2021-W01" → "2020-W53"). */
export function prevPeriod(key: string, unit: PeriodUnit): string {
  if (unit === 'month') {
    const [y, m] = key.split('-').map(Number) as [number, number];
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }
  const [, y, w] = /^(\d{4})-W(\d{2})$/.exec(key)!.map(Number) as [number, number, number];
  const jan4 = Date.UTC(y, 0, 4);
  const monday = jan4 - (((new Date(jan4).getUTCDay() || 7) - 1) * 86_400_000);
  // Monday of week `w` is (w - 1) weeks after week 1's; a week before it is (w - 2).
  return periodKey(new Date(monday + (w - 2) * 7 * 86_400_000).toISOString(), 'week');
}

/**
 * The run of consecutive periods, latest last, in which `rule` is met; null
 * when fewer than `rule.periods` of the latest periods in a row cross the
 * threshold. A period with no exams, or fewer than `rule.minN`, breaks the
 * run; the latest period is left out while it is under the minimum (it is
 * still filling). Exactly at the threshold does not cross it.
 */
export function metricRun(rule: MetricRule, series: readonly PeriodPoint[]): PeriodPoint[] | null {
  const counts = (p: PeriodPoint) => p[rule.metric].n >= rule.minN && Number.isFinite(p[rule.metric].estimate);
  const pts = [...series];
  if (pts.length && !counts(pts[pts.length - 1]!)) pts.pop();
  const crosses = (p: PeriodPoint) =>
    counts(p) && (rule.direction === 'below' ? p[rule.metric].estimate < rule.threshold : p[rule.metric].estimate > rule.threshold);
  let start = pts.length;
  while (start > 0 && crosses(pts[start - 1]!) && (start === pts.length || nextPeriod(pts[start - 1]!.period, rule.unit) === pts[start]!.period)) start--;
  const run = pts.slice(start);
  return run.length >= rule.periods ? run : null;
}

function metricTrigger(rule: MetricRule, run: PeriodPoint[], records: readonly MonitorRecord[], reference: ReferenceKind): StopRuleTrigger {
  const last = run.slice(-rule.periods);
  const listed = new Set(last.map((p) => p.period));
  const inListed = byTime(records.filter((r) => listed.has(periodKey(r.examDate, rule.unit))));
  const keys = new Set(run.map((p) => p.period));
  // Every model version seen in the run, not only in the listed periods.
  const models = versions(records.filter((r) => keys.has(periodKey(r.examDate, rule.unit))));
  const periods = last.map((p) => ({ period: p.period, x: p[rule.metric].x, n: p[rule.metric].n, estimate: p[rule.metric].estimate }));
  const values = periods.map((p) => `${p.estimate.toFixed(3)} (${p.x}/${p.n}, ${p.period})`).join(', ');
  return {
    // One event per run of periods past the threshold, per rule definition: the run's first period names it.
    key: [`${RULE_KEY}${ruleSignature(rule, reference)}`, run[0]!.period].join('|'),
    rule: `rule-${rule.metric}-${rule.direction}`,
    ruleLabel: rule.name,
    layer: rule.metric === 'aiPositiveRate' ? 'output' : 'performance',
    direction: rule.direction === 'below' ? 'down' : 'up',
    statistic: periods[periods.length - 1]!.estimate,
    threshold: rule.threshold,
    compared: 'statistic',
    statisticName: RULE_METRIC_LABELS[rule.metric],
    message: `${RULE_METRIC_LABELS[rule.metric]} ${values}: ${ruleCondition(rule).toLowerCase()}.`,
    window: {
      baseline: { n: 0 },
      monitoring: { n: inListed.length, ...(inListed.length ? { from: inListed[0]!.examDate, to: inListed[inListed.length - 1]!.examDate } : {}) },
      config: {},
    },
    models,
    ruleId: rule.id,
    ruleName: rule.name,
    ruleDef: ruleDefinition(rule, reference) as unknown as Record<string, unknown>,
    reference,
    periods,
  };
}

/** Warnings of the input layers (DICOM fields, images), as triggers of an input-change rule. */
function inputChangeTriggers(rule: InputChangeRule, inputs: RuleInputs): StopRuleTrigger[] {
  if (!inputs.drift) return [];
  const warnings = inputs.drift.alarms.filter((a) => a.severity === 'warning' && (a.layer === 'input' || a.layer === 'embedding'));
  if (warnings.length === 0) return [];
  // stopRuleTriggers keeps alarms only; a warning is what this rule asks for, and the trigger says it was one.
  const as = warnings.map((a) => ({ ...a, severity: 'alarm' as const }));
  return stopRuleTriggers(inputs.records, { alarms: as, windows: inputs.drift.windows }).map((t) => ({
    ...t,
    key: `${RULE_KEY}${ruleSignature(rule, inputs.reference)}|${t.key}`,
    ruleLabel: `${rule.name}: ${t.ruleLabel}`,
    severity: 'warning' as const,
    ruleId: rule.id,
    ruleName: rule.name,
    ruleDef: ruleDefinition(rule, inputs.reference) as unknown as Record<string, unknown>,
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
      if (run) out.push(metricTrigger(rule, run, inputs.records, inputs.reference));
    } else out.push(...inputChangeTriggers(rule, inputs));
  }
  return out;
}

/**
 * Every stop-rule trigger the records, settings and image check give now:
 * the built-in drift alarms, the image check's alarms (naming the encoder,
 * with or without records) and the rules a person added, on the same records,
 * estimates and drift results. What Monitor raised in an effect before; pure,
 * so it is unit-tested. `newAlarmEvents` (stop-rules.ts) keeps the new ones.
 */
export function alarmTriggers(input: {
  records: readonly MonitorRecord[];
  /** The records' drift result (alarms of the image check left out), or null with too few exams. */
  drift: { alarms: readonly StopRuleAlarm[]; windows: { config: WindowConfig } } | null;
  /** Image-check alarms, each naming its encoder (`embeddingStopRuleAlarms`). */
  embeddingAlarms: readonly StopRuleAlarm[];
  rules: readonly CustomRule[];
  reference: ReferenceKind;
}): StopRuleTrigger[] {
  const emb = input.embeddingAlarms;
  let drift: RuleInputs['drift'];
  if (input.drift) drift = { ...input.drift, alarms: [...input.drift.alarms.filter((a) => a.layer !== 'embedding'), ...emb] };
  else if (emb.length > 0) drift = { alarms: emb, windows: { config: {} } };
  else drift = null;
  const builtIn = drift ? stopRuleTriggers(input.records, drift) : [];
  return [...builtIn, ...customRuleTriggers(input.rules, { records: input.records, reference: input.reference, drift })];
}

// --- The rule list -------------------------------------------------------------

/** `no-data`: the rule had nothing to check (no records, too few, no image check run). Never OK without data. */
export type RuleStatus = 'ok' | 'fired' | 'paused' | 'no-data';

export const RULE_STATUS_LABELS: Record<RuleStatus, string> = {
  ok: 'OK',
  fired: 'Fired, awaiting decision',
  paused: 'Model paused',
  'no-data': 'Not checked yet',
};

/** A condition in plain words; a technical name sits in a term part, shown as a `<Term>`. */
export type ConditionPart = string | { term: TermId; text: string };

/** What the rules had to check, for their status. */
export interface RuleChecks {
  /** The exam records the rules read. */
  records: readonly MonitorRecord[];
  /** The built-in checks over the records ran: enough exams for a baseline and a monitoring window. */
  drift: boolean;
  /** An image check has run (its run is in the audit log, or one finished in this session). */
  imageCheck: boolean;
}

export interface RuleRow {
  /** `builtin:<layer>` or the rule's id. */
  id: string;
  builtIn: boolean;
  name: string;
  watches: string;
  condition: string;
  /** The condition with its technical names as term parts (built-in rules). */
  parts?: ConditionPart[];
  status: RuleStatus;
  /** Why the rule was not checked, in plain words; set when the status is `no-data`. */
  unchecked?: string;
  /** Events of this rule still waiting for a decision. */
  pending: number;
  /** Every event this rule opened. */
  firings: number;
  /** The rule a person added (absent for built-in rules). */
  rule?: CustomRule;
}

/** What a stop-rule event belongs to: `builtin:<layer>`, or the signature of the rule a person added. */
export function ruleIdOf(e: Pick<StopRuleEntry, 'key' | 'trigger'>): string {
  if (e.key.startsWith(RULE_KEY)) return e.key.slice(RULE_KEY.length).split('|')[0]!;
  return `builtin:${e.trigger.layer}`;
}

/** The rule a person added that opened `e`: same id, or same definition. */
function ownerOf(e: StopRuleEntry, rules: readonly CustomRule[], reference: ReferenceKind): CustomRule | undefined {
  if (!e.key.startsWith(RULE_KEY)) return undefined;
  const sig = ruleIdOf(e);
  return rules.find((r) => r.id === e.trigger.ruleId) ?? rules.find((r) => ruleSignature(r, reference) === sig);
}

/**
 * Status from a rule's events: waiting for a decision when any is; Model paused
 * when the latest decision on them paused the model; else OK if the rule had
 * something to check (`checked`), and "no-data" if not.
 */
export function ruleStatus(entries: readonly StopRuleEntry[], checked: boolean): RuleStatus {
  if (entries.some((e) => e.status === 'pending')) return 'fired';
  const latest = entries.flatMap((e) => e.decisions).sort((a, b) => a.seq - b.seq).at(-1);
  if (latest?.decision === 'pause') return 'paused';
  return checked ? 'ok' : 'no-data';
}

/** The limits the built-in rules use, as the Agreement options set them. */
export interface BuiltInLimits {
  cusumH: number;
  psiAlarm: number;
  alpha: number;
}

const BUILT_IN: ReadonlyArray<{ layer: DriftLayer; name: string; watches: string; condition: (l: BuiltInLimits) => ConditionPart[] }> = [
  {
    layer: 'performance',
    name: 'Agreement drift',
    watches: 'Agreement with the reader',
    condition: (l) => [
      'Falls from the baseline: past the ',
      { term: 'cusum', text: `running-total limit ${l.cusumH}` },
      ', or a clear drop (',
      { term: 'alpha', text: `p below ${l.alpha}` },
      ')',
    ],
  },
  {
    layer: 'output',
    name: 'AI output drift',
    watches: 'AI positive rate and scores',
    condition: (l) => [
      'Moves from the baseline: past the ',
      { term: 'cusum', text: `running-total limit ${l.cusumH}` },
      ', or a ',
      { term: 'page-hinkley', text: 'gradual shift' },
    ],
  },
  {
    layer: 'input',
    name: 'Scanner and protocol mix',
    watches: 'Scanner, software, kernel and slice thickness in the image headers',
    condition: (l) => [
      'A new value, a ',
      { term: 'psi', text: `mix shift of ${l.psiAlarm} or more` },
      ', or a clear change in a field (',
      { term: 'chi-square', text: 'chi-square' },
      ' or ',
      { term: 'ks', text: 'KS' },
      ' test, ',
      { term: 'alpha', text: `p below ${l.alpha}` },
      ' after ',
      { term: 'holm', text: 'Holm' },
      ')',
    ],
  },
  {
    layer: 'embedding',
    name: 'Input change (images)',
    watches: 'Images compared with a reference set',
    condition: (l) => [
      'The ',
      { term: 'input-change', text: 'image check' },
      ' finds the sets differ (',
      { term: 'alpha', text: `p below ${l.alpha}` },
      '). Run it under Inputs',
    ],
  },
];

/** The plain names of the sequential checks in drift alarm messages, and the Term that explains each. */
const MESSAGE_TERMS: readonly { text: string; term: TermId }[] = [
  { text: 'running-total limit', term: 'cusum' },
  { text: 'gradual shift check', term: 'page-hinkley' },
];

/**
 * A drift alarm's message as words and Terms (Monitor › Agreement › Drift
 * checks): each plain name of a sequential check becomes a Term that names
 * the technical method. The parts joined are the message.
 */
export function alarmMessageParts(message: string): ConditionPart[] {
  const parts: ConditionPart[] = [];
  let rest = message;
  for (;;) {
    const hits = MESSAGE_TERMS.map((t) => ({ ...t, at: rest.indexOf(t.text) })).filter((t) => t.at >= 0);
    if (!hits.length) break;
    const first = hits.reduce((a, b) => (b.at < a.at ? b : a));
    if (first.at > 0) parts.push(rest.slice(0, first.at));
    parts.push({ term: first.term, text: first.text });
    rest = rest.slice(first.at + first.text.length);
  }
  if (rest) parts.push(rest);
  return parts;
}

const partsText = (parts: readonly ConditionPart[]) => parts.map((p) => (typeof p === 'string' ? p : p.text)).join('');

/** Why a rule had nothing to check, or undefined when it had. */
function uncheckedReason(id: string, rule: CustomRule | undefined, checks: RuleChecks, series: (u: PeriodUnit) => readonly PeriodPoint[]): string | undefined {
  const records = checks.records.length > 0;
  if (id === 'builtin:embedding') return checks.imageCheck ? undefined : 'No image check run yet';
  if (rule?.kind === 'input-change') return checks.drift || checks.imageCheck ? undefined : records ? 'No input check run yet' : 'No exam records yet';
  if (!records) return 'No exam records yet';
  if (!rule) return checks.drift ? undefined : 'Too few exams to compare with a baseline yet';
  const counted = series(rule.unit).some((p) => p[rule.metric].n >= rule.minN && Number.isFinite(p[rule.metric].estimate));
  return counted ? undefined : `No ${rule.unit} with ${exams(rule.minN)} yet`;
}

/** Which row (built-in layer or rule id) each event belongs to; removed rules keep their signature. */
function rowIdOf(e: StopRuleEntry, rules: readonly CustomRule[], reference: ReferenceKind): string {
  return ownerOf(e, rules, reference)?.id ?? ruleIdOf(e);
}

/**
 * Built-in rules first, then the ones a person added, each with its status.
 * A rule with nothing to check reads "Not checked yet" and says why, never OK.
 */
export function ruleRows(
  rules: readonly CustomRule[],
  entries: readonly StopRuleEntry[],
  limits: BuiltInLimits,
  reference: ReferenceKind,
  checks: RuleChecks,
): RuleRow[] {
  const by = new Map<string, StopRuleEntry[]>();
  for (const e of entries) {
    const id = rowIdOf(e, rules, reference);
    pushTo(by, id, e);
  }
  const cache = new Map<PeriodUnit, PeriodPoint[]>();
  const series = (unit: PeriodUnit) => {
    if (!cache.has(unit)) cache.set(unit, concordanceSeries(checks.records, { period: unit, reference }));
    return cache.get(unit)!;
  };
  const row = (id: string, base: Omit<RuleRow, 'status' | 'pending' | 'firings' | 'id'>): RuleRow => {
    const es = by.get(id) ?? [];
    const why = uncheckedReason(id, base.rule, checks, series);
    const status = ruleStatus(es, why === undefined);
    return {
      id,
      ...base,
      status,
      ...(status === 'no-data' ? { unchecked: why } : {}),
      pending: es.filter((e) => e.status === 'pending').length,
      firings: es.length,
    };
  };
  return [
    ...BUILT_IN.map((b) => {
      const parts = b.condition(limits);
      return row(`builtin:${b.layer}`, { builtIn: true, name: b.name, watches: b.watches, condition: partsText(parts), parts });
    }),
    ...rules.map((r) => row(r.id, { builtIn: false, name: r.name, watches: ruleWatches(r), condition: ruleCondition(r), rule: r })),
  ];
}

/** History, one group per rule: its firings newest first. */
export interface HistoryGroup {
  /** `builtin:<layer>`, a rule's id, or the signature of a rule since removed. */
  id: string;
  name: string;
  builtIn: boolean;
  /** The rule was removed; its firings stay. */
  removed: boolean;
  entries: StopRuleEntry[];
  pending: number;
}

/** The name of the rule that opened `e`, from the event alone: the built-in rule's, or the name the rule had when it fired. */
export function firingRuleName(e: Pick<StopRuleEntry, 'key' | 'trigger'>): string {
  const builtIn = e.key.startsWith(RULE_KEY) ? undefined : BUILT_IN.find((b) => b.layer === e.trigger.layer);
  return builtIn?.name || e.trigger.ruleName || (e.trigger.ruleLabel ?? '').split(': ')[0] || 'Stop rule';
}

/** Firings grouped by the rule that opened them, the group with the newest firing first. */
export function historyGroups(rules: readonly CustomRule[], entries: readonly StopRuleEntry[], reference: ReferenceKind): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>();
  for (const e of [...entries].sort((a, b) => b.seq - a.seq)) {
    const id = rowIdOf(e, rules, reference);
    let g = groups.get(id);
    if (!g) {
      const builtIn = BUILT_IN.find((b) => `builtin:${b.layer}` === id);
      const rule = rules.find((r) => r.id === id);
      const name = rule?.name ?? firingRuleName(e);
      g = { id, name, builtIn: !!builtIn, removed: !builtIn && !rule, entries: [], pending: 0 };
      groups.set(id, g);
    }
    g.entries.push(e);
    if (e.status === 'pending') g.pending++;
  }
  return [...groups.values()];
}

/**
 * What "Decide all" records: the firings shown when the form opened (a firing
 * that arrived since is not decided unseen), as they are now, still waiting.
 */
export function decisionTargets(snapshot: readonly StopRuleEntry[], entries: readonly StopRuleEntry[]): StopRuleEntry[] {
  const now = new Map(entries.map((e) => [e.seq, e]));
  return snapshot.map((e) => now.get(e.seq)).filter((e): e is StopRuleEntry => e?.status === 'pending');
}

/** What each layer is called in a firing's heading. */
const LAYER_WORDS: Record<DriftLayer, string> = {
  performance: 'agreement',
  output: 'AI output',
  input: 'input',
  embedding: 'images',
};

/** What each built-in method is called in a firing's heading; its technical name goes in a Term. */
const PLAIN_METHODS: Readonly<Record<string, string>> = {
  // "Early warning" is kept for a warning's severity; this method's alarms are full alarms.
  'bernoulli-cusum': 'Running-total limit',
  'page-hinkley': 'Gradual shift',
  psi: 'Mix shift',
  'chi-square': 'Mix test',
  ks: 'Spread test',
  'new-category': 'New value',
  'two-proportion-z': 'Agreement test',
  mmd: 'Image check',
  'domain-classifier': 'Image check',
  'ks-pca': 'Image check',
};

const METHOD_TERMS: Readonly<Record<string, TermId>> = {
  'bernoulli-cusum': 'cusum',
  'page-hinkley': 'page-hinkley',
  psi: 'psi',
  'chi-square': 'chi-square',
  ks: 'ks',
  mmd: 'input-change',
  'domain-classifier': 'input-change',
  'ks-pca': 'input-change',
};

/** The glossary terms that explain how a firing was found: its method, and the correction when one was applied. */
export function firingTerms(t: StopRuleTrigger): TermId[] {
  const out: TermId[] = [];
  if (Object.hasOwn(METHOD_TERMS, t.rule)) out.push(METHOD_TERMS[t.rule]!);
  if (t.pAdjustment === 'holm') out.push('holm');
  return out;
}

/**
 * How a firing was found, by plain name ("Running-total limit"), each with the
 * Term that holds its technical name (CUSUM), as Agreement shows them.
 */
export function firingMethods(t: StopRuleTrigger): { term: TermId; text: string }[] {
  return firingTerms(t).map((id) => ({ term: id, text: term(id).label }));
}

/**
 * A firing's heading in plain words: "Spread test (input: slice thickness)",
 * "Agreement below 0.85 for 2 months (agreement fell)".
 */
export function firingTitle(t: StopRuleTrigger): string {
  const metric = t.ruleDef?.metric;
  const layer =
    typeof metric === 'string' && Object.hasOwn(METRIC_WORDS, metric)
      ? METRIC_WORDS[metric as RuleMetric]
      : Object.hasOwn(LAYER_WORDS, t.layer)
        ? LAYER_WORDS[t.layer]
        : String(t.layer);
  const where = [t.field ? fieldLabel(t.field).toLowerCase() : '', t.stratum].filter(Boolean).join(', ');
  // The agreement CUSUM counts disagreements: "up" there means agreement fell.
  const flip = t.layer === 'performance' && t.rule === 'bernoulli-cusum';
  const up = flip ? t.direction === 'down' : t.direction === 'up';
  const down = flip ? t.direction === 'up' : t.direction === 'down';
  const moved = down ? ' fell' : up ? ' rose' : '';
  const plain = Object.hasOwn(PLAIN_METHODS, t.rule) ? PLAIN_METHODS[t.rule] : undefined;
  const name = plain ? (t.ruleName ? `${t.ruleName}: ${plain}` : plain) : t.ruleLabel;
  return `${name} (${layer}${where ? `: ${where}${moved ? ',' : ''}` : ''}${moved})`;
}

/** What a firing is based on, for the person who decides on it. */
export interface FiringEvidence {
  /** What crossed the line: each period with its value and x/n, or the check's own line. */
  evidence: string;
  /** "Rule" for a rule a person added, "Test" for a built-in check. */
  limitLabel: 'Rule' | 'Test';
  /** The rule's condition, or what the test compared with its limit. */
  limit: string;
  /** The dates of the exams the firing is based on (not when TAMIAS noticed it). */
  data: string;
}

const day = (s: string | undefined) => (s ? s.slice(0, 10) : '?');

const spanText = (w: { n: number; from?: string; to?: string }) =>
  `${w.from ? `${day(w.from)} to ${day(w.to)}` : 'no dates'} (${exams(w.n)})`;

/** A metric rule's definition as stored with its firing, or null when it is not one. */
function storedMetricRule(def: Record<string, unknown> | undefined): Omit<MetricRule, 'id'> | null {
  if (!def || def.kind !== 'metric') return null;
  const d = { kind: 'metric', name: '', ...def } as Omit<MetricRule, 'id'>;
  return ruleDraftErrors(d).length === 0 ? d : null;
}

const REFERENCE_WORDS: Record<ReferenceKind, string> = { read: 'radiologist read', truth: 'adjudicated truth' };

/**
 * What a firing is based on, read from its `alarm.raised` record: for a rule a
 * person added, each period with its value and x/n, the rule as it was when it
 * fired and the dates of those exams; for a built-in check, its message, the
 * test against its limit and the windows' dates.
 */
export function firingEvidence(t: StopRuleTrigger): FiringEvidence {
  const w = t.window;
  if (t.periods?.length) {
    const values = t.periods.map((p) => `${Number.isFinite(p.estimate) ? p.estimate.toFixed(3) : 'n/a'} (${p.x}/${p.n}, ${p.period})`).join(', ');
    const rule = storedMetricRule(t.ruleDef);
    const ref = t.reference && Object.hasOwn(REFERENCE_WORDS, t.reference) ? REFERENCE_WORDS[t.reference as ReferenceKind] : null;
    const condition = rule
      ? ruleCondition(rule)
      : `${t.direction === 'up' ? 'Above' : 'Below'} ${t.threshold === null ? 'n/a' : thr(t.threshold)}`;
    return {
      evidence: `${t.statisticName ?? 'Value'} ${values}`,
      limitLabel: 'Rule',
      limit: ref ? `${condition}; compared with the ${ref}` : condition,
      // The x/n above count the exams with a usable read; the dates are those of every exam in the periods.
      data: w.monitoring.from ? `Exams from ${day(w.monitoring.from)} to ${day(w.monitoring.to)}` : `Periods ${t.periods.map((p) => p.period).join(', ')}`,
    };
  }
  const windows =
    w.baseline.n > 0 ? `Baseline ${spanText(w.baseline)}, monitoring ${spanText(w.monitoring)}` : `Exams ${spanText(w.monitoring)}`;
  return {
    evidence: t.message,
    limitLabel: 'Test',
    limit: comparedText(t),
    data: t.onsetAt ? `${windows}; limit crossed on ${day(t.onsetAt)}` : windows,
  };
}

// --- The period a firing covers, and what to do next --------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Apr 2024", "Apr to May 2024", "Dec 2023 to Jan 2024"; weeks "Week 14, 2024", "Weeks 14 to 15, 2024". */
function periodSpan(first: string, last: string): string {
  const week = /^(\d{4})-W(\d{2})$/;
  const a = week.exec(first);
  const b = week.exec(last);
  if (a && b) {
    const [wa, wb] = [Number(a[2]), Number(b[2])];
    if (first === last) return `Week ${wa}, ${a[1]}`;
    return a[1] === b[1] ? `Weeks ${wa} to ${wb}, ${a[1]}` : `Week ${wa}, ${a[1]} to week ${wb}, ${b[1]}`;
  }
  const [ya, ma] = first.split('-');
  const [yb, mb] = last.split('-');
  const m = (s: string | undefined) => MONTHS[Number(s) - 1] ?? s ?? '?';
  if (first === last) return `${m(ma)} ${ya}`;
  return ya === yb ? `${m(ma)} to ${m(mb)} ${ya}` : `${m(ma)} ${ya} to ${m(mb)} ${yb}`;
}

/**
 * The period a firing covers, from its record: the months (or weeks) a rule
 * a person added fired on, else the months of the check's monitoring window.
 * Null when the record holds no dates (an image check without records).
 */
export function firingPeriod(t: StopRuleTrigger): string | null {
  const keys = (t.periods ?? []).map((p) => p.period);
  if (keys.length) return periodSpan(keys[0]!, keys[keys.length - 1]!);
  const w = t.window?.monitoring;
  return w?.from && w.to ? periodSpan(periodKey(w.from, 'month'), periodKey(w.to, 'month')) : null;
}

/** "3 to 17 Mar 2024", "3 Mar to 17 Apr 2024", "3 Dec 2023 to 17 Jan 2024" (UTC days). */
function daySpan(fromIso: string, toIso: string): string {
  const a = new Date(fromIso);
  const b = new Date(toIso);
  const [da, ma, ya] = [a.getUTCDate(), MONTHS[a.getUTCMonth()], a.getUTCFullYear()];
  const [db, mb, yb] = [b.getUTCDate(), MONTHS[b.getUTCMonth()], b.getUTCFullYear()];
  if (ya !== yb) return `${da} ${ma} ${ya} to ${db} ${mb} ${yb}`;
  if (ma !== mb) return `${da} ${ma} to ${db} ${mb} ${ya}`;
  return da === db ? `${da} ${ma} ${ya}` : `${da} to ${db} ${ma} ${ya}`;
}

/**
 * The exams Agreement shows for "Open the exams behind it": every exam in the
 * whole periods (months or weeks) the firing's dates touch, so the count, the
 * table and the per-period chart all describe the same exams. Display only.
 */
export function examPeriods(
  records: readonly MonitorRecord[],
  range: { from: string; to: string },
  unit: PeriodUnit,
): { periods: string[]; records: MonitorRecord[]; label: string } {
  const first = periodKey(range.from, unit);
  const periods = [periodKey(range.to, unit)];
  while (periods[0]! > first && periods.length < 1000) periods.unshift(prevPeriod(periods[0]!, unit));
  const set = new Set(periods);
  return {
    periods,
    records: records.filter((r) => set.has(periodKey(r.examDate, unit))),
    label: `Periods touching ${daySpan(range.from, range.to)} (${periodSpan(periods[0]!, periods[periods.length - 1]!)})`,
  };
}

/** One polite line when more firings wait than before; null on the first read or when none were added. */
export function newFiringsAnnouncement(before: number | null, now: number): string | null {
  if (before === null || now <= before) return null;
  const n = now - before;
  return n === 1 ? '1 new alert waits for a decision.' : `${n} new alerts wait for a decision.`;
}

/** Whether a firing came from a rule a person added (not a built-in check). */
export function isCustomRuleKey(key: string): boolean {
  return key.startsWith(RULE_KEY);
}

/** The dates of the exams a firing is based on, or null when its record holds none. */
export function examRange(t: StopRuleTrigger): { from: string; to: string } | null {
  const w = t.window?.monitoring;
  return w?.from && w.to ? { from: w.from, to: w.to } : null;
}

export type NextStepId = 'open-exams' | 'compare-before' | 'open-inputs';

/**
 * Up to 3 things to do after a firing (UX spec §8.2), only the ones its
 * record supports; with no exam records loaded, not the ones that read them.
 */
export function nextSteps(t: StopRuleTrigger, opts: { records: boolean } = { records: true }): { id: NextStepId; label: string }[] {
  const out: { id: NextStepId; label: string }[] = [];
  if (opts.records && t.layer !== 'embedding' && examRange(t)) out.push({ id: 'open-exams', label: 'Open the exams behind it' });
  if (opts.records && t.periods?.length && storedMetricRule(t.ruleDef)) out.push({ id: 'compare-before', label: 'Compare with the period before' });
  if (t.layer === 'input') out.push({ id: 'open-inputs', label: 'Open the scanner and protocol mix' });
  if (t.layer === 'embedding') out.push({ id: 'open-inputs', label: 'Open the image check' });
  return out.slice(0, 3);
}

/** One side of "Compare with the period before": the pooled estimate with its Wilson 95% CI. */
export interface PeriodEstimate {
  label: string;
  x: number;
  n: number;
  estimate: number;
  low: number;
  high: number;
}

/**
 * A metric rule's firing next to as many periods just before it: the
 * estimate pooled over the fired periods and over the ones before, each with
 * its Wilson 95% CI, compared with the reference the rule fired with. Null
 * for a built-in check (its evidence already compares baseline and monitoring
 * windows) or when the periods before hold no usable exams.
 */
export function compareWithBefore(
  records: readonly MonitorRecord[],
  t: StopRuleTrigger,
  reference: ReferenceKind,
): { metric: string; before: PeriodEstimate; fired: PeriodEstimate } | null {
  const rule = storedMetricRule(t.ruleDef);
  if (!rule || !t.periods?.length) return null;
  const keys = t.periods.map((p) => p.period);
  const before: string[] = [];
  let k = keys[0]!;
  for (let i = 0; i < keys.length; i++) before.unshift((k = prevPeriod(k, rule.unit)));
  const ref: ReferenceKind = t.reference === 'read' || t.reference === 'truth' ? t.reference : reference;
  const pooled = (ks: readonly string[]): PeriodEstimate => {
    const set = new Set(ks);
    const p = monitorConcordance(records.filter((r) => set.has(periodKey(r.examDate, rule.unit))), { reference: ref })[rule.metric];
    return { label: periodSpan(ks[0]!, ks[ks.length - 1]!), x: p.x, n: p.n, estimate: p.estimate, low: p.low, high: p.high };
  };
  const b = pooled(before);
  if (!(b.n > 0)) return null;
  return { metric: RULE_METRIC_LABELS[rule.metric], before: b, fired: pooled(keys) };
}

/**
 * The latest value a rule would read: the newest period with at least `minN`
 * exams for `metric` (a period still filling is left out, as the rule does).
 */
export function latestValue(
  series: readonly PeriodPoint[],
  metric: RuleMetric,
  minN: number,
): { period: string; estimate: number; x: number; n: number } | null {
  for (let i = series.length - 1; i >= 0; i--) {
    const p = series[i]![metric];
    if (p.n >= minN && Number.isFinite(p.estimate)) return { period: series[i]!.period, estimate: p.estimate, x: p.x, n: p.n };
  }
  return null;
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
  /**
   * The latest 30 days of data: the 30 days up to this model's latest exam.
   * PPA and NPA (sensitivity and specificity against the reference) lead;
   * overall agreement comes second. Failed AI outputs count as misses.
   */
  last30: { from: string; to: string; exams: number; ppa: Proportion; npa: Proportion; agreement: Proportion; failed: number };
}

const DAY = 86_400_000;
export const RECENT_DAYS = 30;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One row per monitored AI model, from data the app already has:
 * - Alert: a stop-rule event for it waits for a decision;
 * - Watch: one was decided since the start of the latest 30 days of data (the
 *   same window as the numbers shown), or the drift checks show a warning;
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
}): ModelOverview[] {
  const byModel = new Map<string, MonitorRecord[]>();
  for (const r of input.records) pushTo(byModel, r.aiResult.model, r);
  const warnings = input.driftAlarms.filter((a) => a.severity === 'warning').length;
  return [...byModel.keys()].sort().map((model) => {
    const rs = byModel.get(model)!;
    const mine = input.entries.filter((e) => e.trigger.models.length === 0 || e.trigger.models.some((m) => m.model === model));
    const sorted = byTime(rs);
    const to = sorted[sorted.length - 1]!.examDate;
    const since = Date.parse(to) - RECENT_DAYS * DAY;
    const window = sorted.filter((r) => Date.parse(r.examDate) > since);
    const pending = mine.filter((e) => e.status === 'pending').length;
    const recent = mine.filter((e) => e.decisions.some((d) => Date.parse(d.at) > since)).length;
    const reasons: string[] = [];
    if (pending) reasons.push(`${plural(pending, 'alert', 'alerts')} waiting for a decision`);
    if (recent) reasons.push(`${plural(recent, 'alert', 'alerts')} decided in this window`);
    if (warnings) reasons.push(`${plural(warnings, 'drift warning', 'drift warnings')}`);
    const status: ModelStatus = pending ? 'alert' : recent || warnings ? 'watch' : 'ok';
    const c = monitorConcordance(window, { reference: input.reference });
    return {
      model,
      versions: [...new Set(sorted.map((r) => r.aiResult.swVersion))],
      status,
      reasons,
      last30: {
        from: window[0]!.examDate,
        to,
        exams: window.length,
        ppa: c.ppa,
        npa: c.npa,
        agreement: c.agreement,
        failed: window.filter((r) => r.aiResult.result === 'failed').length,
      },
    };
  });
}
