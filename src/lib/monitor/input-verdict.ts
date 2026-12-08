/**
 * Monitor › Inputs, in words (UX spec PR 16): one verdict sentence per check,
 * a share table per DICOM field with the test behind it, and the display
 * range. The range changes what the chart shows only: the verdict, the table
 * and the alarms always come from the drift result over every record, so a
 * range can never hide or raise an alarm. Pure; the panel renders it.
 */

import { DEFAULT_PROFILE_ID, profileScope, type KVStore } from '../workspace/profiles';
import { fieldLabel } from '../ui/format';
import type { PeriodUnit } from './concordance';
import {
  DRIFT_DEFAULTS,
  fieldSharesByPeriod,
  inputValue,
  referencePeriod,
  splitWindows,
  type DriftAlarm,
  type FieldShares,
  type InputField,
  type MonitorDriftResult,
} from './drift';
import type { MonitorRecord } from './schema';

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

export interface Verdict {
  tone: 'changed' | 'watch' | 'none' | 'too-few';
  text: string;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "5 April 2024" (UTC, like the exam dates). */
export function longDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The scanner and protocol check in one sentence: what changed and from
 * when, or that nothing clearly did. A new value dates from its first exam;
 * a shifted mix from the start of the period compared. A field with a new
 * value is not counted again as shifted.
 */
export function inputVerdict(drift: MonitorDriftResult | null): Verdict {
  const need = drift?.parameters.minSamples ?? DRIFT_DEFAULTS.minSamples;
  const tooFew: Verdict = { tone: 'too-few', text: `Too few exams to compare with a reference period yet: ${need} needed in each` };
  if (!drift || !drift.input.fields.some((f) => f.status === 'tested')) return tooFew;
  const alarms = drift.input.alarms;
  const fresh = alarms.filter((a) => a.severity === 'alarm' && a.method === 'new-category');
  const newFields = new Set(fresh.map((a) => a.field));
  const shifted = new Set(alarms.filter((a) => a.severity === 'alarm' && a.method !== 'new-category' && !newFields.has(a.field)).map((a) => a.field));
  if (fresh.length + shifted.size > 0) {
    const firstNew = fresh.map((a) => a.at).filter((t): t is string => !!t).sort()[0];
    const from = firstNew ?? drift.windows.monitoringStart;
    const parts = [
      ...(fresh.length ? [plural(fresh.length, 'new value', 'new values')] : []),
      ...(shifted.size ? [plural(shifted.size, 'field shifted', 'fields shifted')] : []),
    ];
    return { tone: 'changed', text: `Scanner and protocol mix changed${from ? ` from ${longDate(from)}` : ''}: ${parts.join(', ')}` };
  }
  // One small change per field, however many warnings it raised.
  const warnings = new Set(alarms.filter((a) => a.severity === 'warning').map((a) => a.field)).size;
  if (warnings > 0) {
    return { tone: 'watch', text: `No clear change since the reference period; ${plural(warnings, 'small change', 'small changes')} to look at` };
  }
  return { tone: 'none', text: 'No clear change since the reference period' };
}

/** The image check in one sentence, from its alarm and warning counts (a run or its audit record). */
export function imageVerdict(r: { alarms: number; warnings: number }): Verdict {
  if (r.alarms > 0) return { tone: 'changed', text: 'The current images look different from the reference set' };
  if (r.warnings > 0) return { tone: 'watch', text: 'A small difference from the reference set; look at the images before acting' };
  return { tone: 'none', text: 'No clear change from the reference set' };
}

// ---------------------------------------------------------------------------
// Share table per field
// ---------------------------------------------------------------------------

export interface MixRow {
  value: string;
  /** Share of exams in the reference period (0–1). */
  reference: number;
  /** Share of exams since (the period compared). */
  since: number;
  /** since − reference. */
  change: number;
  /** Not seen in the reference period. */
  isNew: boolean;
}

/** The test that decided a field, for "How we decided". */
export interface MixTest {
  kind: 'chi-square' | 'ks';
  statistic: number;
  df?: number;
  p: number;
  /** Holm-adjusted across the fields tested. */
  pAdjusted: number;
}

export interface FieldMix {
  field: InputField;
  label: string;
  status: 'alarm' | 'warning' | 'none' | 'too-few';
  rows: MixRow[];
  nReference: number;
  nSince: number;
  test: MixTest | null;
  /** Mix shift (PSI); NaN when not computed. */
  psi: number;
  alarms: DriftAlarm[];
  /** Some expected counts stay below the minimum even after pooling: warnings only. */
  sparse: boolean;
}

const MAX_ROWS = 6;
const RANK: Record<FieldMix['status'], number> = { alarm: 0, warning: 1, none: 2, 'too-few': 3 };

function mixRows(base: readonly MonitorRecord[], mon: readonly MonitorRecord[], field: InputField): MixRow[] {
  const tally = (rs: readonly MonitorRecord[]) => {
    const m = new Map<string, number>();
    for (const r of rs) m.set(inputValue(r, field), (m.get(inputValue(r, field)) ?? 0) + 1);
    return m;
  };
  const cb = tally(base);
  const cm = tally(mon);
  const share = (m: Map<string, number>, v: string, n: number) => (n > 0 ? (m.get(v) ?? 0) / n : 0);
  const rows = [...new Set([...cb.keys(), ...cm.keys()])].map((value) => {
    const reference = share(cb, value, base.length);
    const since = share(cm, value, mon.length);
    return { value, reference, since, change: since - reference, isNew: !cb.has(value) && cm.has(value) };
  });
  // Changed and new values first, then the largest.
  rows.sort((a, b) => Number(b.isNew) - Number(a.isNew) || Math.max(b.reference, b.since) - Math.max(a.reference, a.since) || a.value.localeCompare(b.value));
  if (rows.length <= MAX_ROWS + 1) return rows;
  const kept = rows.slice(0, MAX_ROWS);
  const rest = rows.slice(MAX_ROWS);
  const reference = rest.reduce((a, r) => a + r.reference, 0);
  const since = rest.reduce((a, r) => a + r.since, 0);
  return [...kept, { value: 'Other values', reference, since, change: since - reference, isNew: false }];
}

/**
 * One entry per DICOM field the check compared: value shares in the
 * reference period and since, the test and the alarms. Changed fields first.
 */
export function fieldMixes(records: readonly MonitorRecord[], drift: MonitorDriftResult | null): FieldMix[] {
  if (!drift) return [];
  const w = splitWindows(records, drift.windows.config);
  return drift.input.fields
    .map((f): FieldMix => {
      const alarms = drift.input.alarms.filter((a) => a.field === f.field);
      const status: FieldMix['status'] = f.status !== 'tested' ? 'too-few' : f.alarm ? 'alarm' : f.warning ? 'warning' : 'none';
      const test: MixTest | null =
        f.pAdjusted === undefined
          ? null
          : f.ks
            ? { kind: 'ks', statistic: f.ks.d, p: f.ks.p, pAdjusted: f.pAdjusted }
            : f.chi2
              ? { kind: 'chi-square', statistic: f.chi2.chi2, df: f.chi2.df, p: f.chi2.p, pAdjusted: f.pAdjusted }
              : null;
      return {
        field: f.field,
        label: fieldLabel(f.field),
        status,
        rows: mixRows(w.baseline, w.monitoring, f.field),
        nReference: f.nBaseline,
        nSince: f.nMonitoring,
        test,
        psi: f.psi,
        alarms,
        sparse: !!f.sparse,
      };
    })
    .sort((a, b) => RANK[a.status] - RANK[b.status]);
}

// ---------------------------------------------------------------------------
// Display range
// ---------------------------------------------------------------------------

export type InputRange = '30d' | '90d' | 'all';

export const INPUT_RANGES: readonly { id: InputRange; label: string; days: number | null }[] = [
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '90 days', days: 90 },
  { id: 'all', label: 'All', days: null },
];

/** The records within the range, counted back from the newest exam (not from today). */
export function recordsInRange(records: readonly MonitorRecord[], range: InputRange): MonitorRecord[] {
  const days = INPUT_RANGES.find((r) => r.id === range)?.days ?? null;
  if (days === null || records.length === 0) return [...records];
  const newest = Math.max(...records.map((r) => Date.parse(r.examDate)));
  const from = newest - days * 86_400_000;
  return records.filter((r) => Date.parse(r.examDate) >= from);
}

/** Weeks for the short ranges, so the chart has more than a point or two. */
export function chartUnit(range: InputRange, unit: PeriodUnit): PeriodUnit {
  return range === 'all' ? unit : 'week';
}

const RANGE_KEY = 'tamias.monitor.inputs-range.v1';

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* access can throw in sandboxed contexts */
  }
  return null;
}

/** The range last chosen in this profile ("All" by default). */
export function readInputRange(profileId: string | null, store: KVStore | null = defaultStore()): InputRange {
  try {
    const v = store?.getItem(profileScope(profileId ?? DEFAULT_PROFILE_ID).key(RANGE_KEY));
    return INPUT_RANGES.some((r) => r.id === v) ? (v as InputRange) : 'all';
  } catch {
    return 'all';
  }
}

export function writeInputRange(profileId: string | null, range: InputRange, store: KVStore | null = defaultStore()): void {
  try {
    store?.setItem(profileScope(profileId ?? DEFAULT_PROFILE_ID).key(RANGE_KEY), range);
  } catch {
    /* storage full or blocked: the choice still holds for this session */
  }
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export interface InputsView {
  verdict: Verdict;
  alarms: DriftAlarm[];
  fields: FieldMix[];
  /** Chart data for each field, over the records in the range only. */
  shares: FieldShares[];
  /** How many exams the chart shows. */
  shown: number;
}

/**
 * Everything Monitor › Inputs shows. `drift` is computed from every record;
 * `range` only picks which records the charts draw. The reference period in
 * the charts is the one the checks used.
 */
export function inputsView(
  records: readonly MonitorRecord[],
  drift: MonitorDriftResult | null,
  opts: { range: InputRange; unit: PeriodUnit },
): InputsView {
  const fields = fieldMixes(records, drift);
  const shown = recordsInRange(records, opts.range);
  const reference = drift ? referencePeriod(records, drift.windows.config) : null;
  const unit = chartUnit(opts.range, opts.unit);
  return {
    verdict: inputVerdict(drift),
    alarms: drift ? drift.alarms.filter((a) => a.layer === 'input') : [],
    fields,
    shares: fields.map((f) => fieldSharesByPeriod(shown, f.field, unit, { reference })),
    shown: shown.length,
  };
}

// ---------------------------------------------------------------------------
// Image check: expected time, said before the run
// ---------------------------------------------------------------------------

/** Seconds per image when this computer has not embedded with the encoder yet: a guess. */
const GUESS_SECONDS_PER_IMAGE = 0.5;

/**
 * Rough run time: embedding the images that are not saved sets, then the
 * three tests (about 6 s for 2 × 1,000 images at 500 permutations; the
 * kernel grows with the square of the images, the permutations linearly).
 */
export function expectedRunSeconds(s: { toEmbed: number; nReference: number; nCurrent: number; permutations: number; secondsPerImage?: number }): number {
  const per = s.secondsPerImage ?? GUESS_SECONDS_PER_IMAGE;
  const n = Math.min(s.nReference, 1000) + Math.min(s.nCurrent, 1000);
  const compare = 6 * (n / 2000) ** 2 * (s.permutations / 500);
  return s.toEmbed * per + compare + 1;
}

/** "about 20 seconds", "about 3 minutes". */
export function durationText(seconds: number): string {
  if (seconds < 10) return 'a few seconds';
  if (seconds < 90) return `about ${Math.round(seconds / 5) * 5} seconds`;
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} minutes`;
  const h = Math.round(seconds / 360) / 10;
  return `about ${h} hours`;
}
