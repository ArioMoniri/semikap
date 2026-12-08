/**
 * Display formatting shared by the panels: counted nouns, locale-neutral
 * dates and readable labels for record field names (tests/format.test.ts).
 */

const NUMBER = new Intl.NumberFormat('en');

/** "1 record", "8 records", "2 case studies". Never "record(s)". */
export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${NUMBER.format(n)} ${n === 1 ? singular : plural}`;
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
