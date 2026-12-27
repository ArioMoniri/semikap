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
  type DriftParameters,
  type FieldShares,
  type InputField,
  type MonitorDriftResult,
} from './drift';
import type { MonitorRecord } from './schema';
import { minMax } from './stats';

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

/** A span of days, short enough for one line: "1 Jan to 22 Feb 2024", or "20 Dec 2023 to 18 Jan 2024" across a new year. */
export function dateSpan(from: string, to: string): string {
  const a = longDate(from).split(' ');
  const b = longDate(to).split(' ');
  const short = (p: string[]) => `${p[0]} ${p[1]!.slice(0, 3)}`;
  return a[2] === b[2] ? `${short(a)} to ${short(b)} ${b[2]}` : `${short(a)} ${a[2]} to ${short(b)} ${b[2]}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The scanner and protocol check in one sentence: what changed and from
 * when, or that nothing clearly did. A new value dates from its first exam;
 * a shifted mix from the start of the period compared. A field with a new
 * value is not counted again as shifted.
 */
export function inputVerdict(drift: MonitorDriftResult | null, params: Partial<DriftParameters> = {}): Verdict {
  const need = drift?.parameters.minSamples ?? params.minSamples ?? DRIFT_DEFAULTS.minSamples;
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

/** `newValues`: the values the check counted as new (categorical fields only; numeric ones are not tested for new values). */
function mixRows(base: readonly MonitorRecord[], mon: readonly MonitorRecord[], field: InputField, newValues: readonly string[]): MixRow[] {
  const fresh = new Set(newValues);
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
    return { value, reference, since, change: since - reference, isNew: fresh.has(value) };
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
        rows: mixRows(w.baseline, w.monitoring, f.field, f.newCategories),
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

/** Changed fields shown open; unchanged ones folded; ones too few exams could test on their own line. */
export function splitFields(fields: readonly FieldMix[]): { changed: FieldMix[]; unchanged: FieldMix[]; untested: FieldMix[] } {
  return {
    changed: fields.filter((f) => f.status === 'alarm' || f.status === 'warning'),
    unchanged: fields.filter((f) => f.status === 'none'),
    untested: fields.filter((f) => f.status === 'too-few'),
  };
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
  const newest = minMax(records.map((r) => Date.parse(r.examDate)))!.max;
  const from = newest - days * 86_400_000;
  return records.filter((r) => Date.parse(r.examDate) >= from);
}

/** Weeks for the short ranges, so the chart has more than a point or two. */
export function chartUnit(range: InputRange, unit: PeriodUnit): PeriodUnit {
  return range === 'all' ? unit : 'week';
}

/** What the range does, in at most 120 characters. */
export function rangeNote(since: number, shown: number): string {
  return `Checks: reference period vs ${since.toLocaleString('en')} exams since (Agreement › Options). The range changes the charts only: ${shown.toLocaleString('en')} shown.`;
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
  opts: { range: InputRange; unit: PeriodUnit; params?: Partial<DriftParameters> },
): InputsView {
  const fields = fieldMixes(records, drift);
  const shown = recordsInRange(records, opts.range);
  const reference = drift ? referencePeriod(records, drift.windows.config) : null;
  const unit = chartUnit(opts.range, opts.unit);
  return {
    verdict: inputVerdict(drift, opts.params),
    alarms: drift ? drift.alarms.filter((a) => a.layer === 'input') : [],
    fields,
    // The main values are ranked over every record, so each keeps its line colour in every range.
    shares: fields.map((f) =>
      fieldSharesByPeriod(shown, f.field, unit, { reference, values: fieldSharesByPeriod(records, f.field, unit, { reference }).values }),
    ),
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

// ---------------------------------------------------------------------------
// The example image check
// ---------------------------------------------------------------------------

const TOY_NAMES = ['lung', 'bone', 'colon'].flatMap((p) => Array.from({ length: 8 }, (_, i) => `${p}_0${i}.png`));

/** What the example says about its sets (at most 120 characters). */
export const TOY_IMAGES_NOTE = 'Toy example: 8 and 16 real image patches, each repeated to reach the 20-image minimum. The encoder is made up.';

/**
 * The example's two sets: the 8 CT lung patches of the toy demo 3 times (24)
 * against its 8 CT bone and 8 H&E colon patches twice (32), to reach the
 * 20-image minimum. Only the exact bundled toy set is accepted, so a
 * person's own images are never repeated.
 */
export function toyExampleSets(images: readonly File[]): { reference: File[]; current: File[] } {
  const names = images.map((f) => f.name).sort();
  if (names.length !== TOY_NAMES.length || names.some((n, i) => n !== [...TOY_NAMES].sort()[i])) {
    throw new Error('The example runs only on the bundled toy demo images.');
  }
  const copies = (prefixes: string[], n: number) =>
    images
      .filter((f) => prefixes.some((p) => f.name.startsWith(p)))
      .flatMap((f) => Array.from({ length: n }, (_, c) => new File([f], `${c}_${f.name}`, { type: f.type })));
  return { reference: copies(['lung_'], 3), current: copies(['bone_', 'colon_'], 2) };
}
