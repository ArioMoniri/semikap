/**
 * Display formatting shared by the panels: counted nouns, locale-neutral
 * dates and readable labels for record field names (tests/format.test.ts).
 */

const NUMBER = new Intl.NumberFormat('en');

/** "1 record", "8 records", "2 case studies". Never "record(s)". */
export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${NUMBER.format(n)} ${n === 1 ? singular : plural}`;
}

/** The counted nouns {@link ofCount} reads, plural to singular. */
const COUNTED: Record<string, string> = {
  exams: 'exam',
  slides: 'slide',
  patients: 'patient',
  cases: 'case',
  tiles: 'tile',
  cells: 'cell',
  units: 'unit',
  pairs: 'pair',
  objects: 'object',
  findings: 'finding',
};

/**
 * "7 of 8 reference-positive slides", "1 of 1 reference-positive slide", "0
 * of 1 slide the product flags": the first counted noun of a plural label is
 * made singular when the denominator is 1. A label with none is kept.
 */
export function ofCount(numerator: number, denominator: number, label: string): string {
  const words = denominator === 1 ? label.replace(/\b(exams|slides|patients|cases|tiles|cells|units|pairs|objects|findings)\b/, (w) => COUNTED[w]!) : label;
  return `${numerator} of ${denominator} ${words}`;
}

/** Options for {@link formatP}. */
export interface FormatPOptions {
  /** Decimals, and the floor below which "< 0.0…1" is shown. Default 3. */
  digits?: number;
}

/**
 * A p-value for display: three decimals (or `digits`), "< 0.001" below that
 * (never "0.0000"), and "—" when it is missing or not a finite number.
 */
export function formatP(p: number | null | undefined, opts: FormatPOptions = {}): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  const digits = opts.digits ?? 3;
  const floor = 10 ** -digits;
  return p < floor ? `< ${floor.toFixed(digits)}` : p.toFixed(digits);
}

/** "p = 0.007", "p < 0.001" (not "p = < 0.001"), "p = —". */
export function pClause(p: number | null | undefined, opts: FormatPOptions = {}): string {
  const text = formatP(p, opts);
  return text.startsWith('<') ? `p ${text}` : `p = ${text}`;
}

/** Decimals that show a p-value next to α: 3, or one more than α has (α = 0.001 gives 4). */
export function pDigitsFor(alpha: number | null | undefined): number {
  if (alpha === null || alpha === undefined || !(alpha > 0) || !Number.isFinite(alpha)) return 3;
  return Math.max(3, Math.ceil(-Math.log10(alpha) - 1e-9) + 1);
}

function toDate(v: string | number | Date | undefined | null): Date | null {
  if (v === undefined || v === null || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** ISO calendar date (YYYY-MM-DD), the same in every locale. */
export function formatDate(v: string | number | Date | undefined | null): string {
  const d = toDate(v);
  return d ? d.toISOString().slice(0, 10) : 'Unknown';
}

/** ISO date and minute, in UTC so two sites read the same value. */
export function formatDateTime(v: string | number | Date | undefined | null): string {
  const d = toDate(v);
  return d ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'Unknown';
}

/** Local calendar date (YYYY-MM-DD) of a time, in the user's time zone. */
function localIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Whole local calendar days from `a` to `b` (both midnights, so DST cannot skew it). */
function calendarDays(a: Date, b: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(b) - day(a)) / 86_400_000);
}

/**
 * When something happened, as people say it: "just now", "5 min ago",
 * "2 h ago", "yesterday", "3 days ago", then the local date. For lists the
 * user reads at a glance (Home's recent files); records, audit and exports
 * keep UTC (`formatDateTime`).
 */
export function relativeTime(v: string | number | Date | undefined | null, now: number = Date.now()): string {
  const d = toDate(v);
  if (!d) return 'Unknown';
  const ms = now - d.getTime();
  if (ms < 60_000) return 'just now';
  const min = Math.floor(ms / 60_000);
  // Under an hour, minutes say it best even across midnight ("5 min ago", not "yesterday").
  if (min < 60) return `${min} min ago`;
  const days = calendarDays(d, new Date(now));
  if (days === 0) return `${Math.floor(min / 60)} h ago`;
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return localIsoDate(d);
}

/** Local date and minute ("2026-12-08 14:05"), in the user's time zone: Alerts and Home's alert card. */
export function formatLocalMinute(v: string | number | Date | undefined | null): string {
  const d = toDate(v);
  if (!d) return 'Unknown';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${localIsoDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The full local date and time ("Tuesday 8 December 2026 at 14:05"), for a tooltip and screen readers. */
export function formatLocalDateTime(v: string | number | Date | undefined | null): string {
  const d = toDate(v);
  return d ? new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' }).format(d) : 'Unknown';
}

const FIELD_LABELS: Record<string, string> = {
  modality: 'Modality',
  bodyPart: 'Body part',
  contrast: 'Contrast',
  manufacturer: 'Manufacturer',
  sex: 'Sex',
  ageBand: 'Age band',
  ageYears: 'Age (years)',
  site: 'Site',
  dice: 'Dice',
  iou: 'IoU',
  hd95Mm: 'HD95 (mm)',
  assdMm: 'ASSD (mm)',
  auroc: 'AUROC',
  inferMs: 'Inference time (ms)',
  caseId: 'Case ID',
  patientId: 'Patient ID',
  examId: 'Exam ID',
  patientKey: 'Patient key',
  scannerModel: 'Scanner model',
  stationName: 'Station name',
  softwareVersion: 'Software version',
  convolutionKernel: 'Convolution kernel',
  sliceThicknessMm: 'Slice thickness (mm)',
  kvp: 'kVp',
  aiResult: 'AI result',
  referenceResult: 'Reference result',
  readerResult: 'Reader result',
};

/** "bodyPart" → "Body part"; unknown camelCase or snake_case names are split into words. */
export function fieldLabel(key: string): string {
  const known = FIELD_LABELS[key];
  if (known) return known;
  const words = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A file size: "820 KB", "12.4 MB", "1.2 GB". */
export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
