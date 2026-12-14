/**
 * Local versions of the Assess-AI DART reports described in the Assess-AI
 * Report User Guide v1.0 (21 Apr 2025), computed from the monitoring records
 * on this device:
 *
 * - Accrual and completeness ("Facility Accrual Report, Raw Data Ingest"):
 *   for each accession number, whether the three artifacts arrived (the AI
 *   result, the radiology report and the DICOM study), "Complete" when all
 *   three did and "Partial" otherwise, with daily counts per artifact. The
 *   corporate view's flag for records with only an AI result is included.
 *   TAMIAS has no submission time, so the daily counts use the date each item
 *   carries: the inference date, the read label date and the study date.
 *   The radiology report counts as received when the record has a read label.
 * - Facility Concordance Dashboard: concordance between the AI result and the
 *   report label per use case (result indicator) and algorithm (manufacturer
 *   and model), by month, with a 95% interval, and the concordance and
 *   incidence counts. The guide does not say how ACR computes its interval;
 *   TAMIAS uses the Wilson score interval, as everywhere else on the page.
 * - Concordant and discordant cases with the guide's columns, filterable and
 *   downloadable as a local CSV. Identifiers are the local pseudonyms, so the
 *   cross-walk back to the RIS happens on site, as in Assess-AI.
 *
 * National comparison (the national rate and its interval) needs other
 * sites' data and is not available offline.
 */

import { binaryPairs, periodKey, proportion, type ExclusionCounts } from './concordance';
import { csvCell } from './csv';
import type { MonitorRecord } from './schema';

const day = (iso: string | undefined): string | null => (iso ? iso.slice(0, 10) : null);

/** Whether an artifact arrived: null when not, with its date when one is known. */
export type Receipt = { date: string | null } | null;

export interface AccrualRow {
  accessionNumber: string;
  acrId?: string;
  site?: string;
  aiResult: Receipt;
  report: Receipt;
  dicom: Receipt;
  /** All three artifacts received. */
  complete: boolean;
  /** Only the AI result arrived (the corporate view's flag). */
  aiOnly: boolean;
}

export interface AccrualReport {
  totals: { accessions: number; aiResults: number; reports: number; dicom: number; complete: number; partial: number; aiOnly: number };
  rows: AccrualRow[];
  daily: { date: string; aiResults: number; reports: number; dicom: number }[];
}

const DICOM_FIELDS = [
  'modality',
  'modalitiesInStudy',
  'manufacturer',
  'modelName',
  'stationName',
  'softwareVersion',
  'sliceThickness',
  'convolutionKernel',
  'kvp',
] as const;

function earliest(a: Receipt, date: string | null): Receipt {
  if (!a) return { date };
  if (a.date === null || (date !== null && date < a.date)) return { date: date ?? a.date };
  return a;
}

/** Accrual and completeness per accession number, in order of first appearance. */
export function accrualReport(records: readonly MonitorRecord[]): AccrualReport {
  const byAcc = new Map<string, AccrualRow>();
  const daily = new Map<string, { aiResults: number; reports: number; dicom: number }>();
  const bump = (date: string | null, k: 'aiResults' | 'reports' | 'dicom') => {
    if (!date) return;
    const d = daily.get(date) ?? { aiResults: 0, reports: 0, dicom: 0 };
    d[k]++;
    daily.set(date, d);
  };
  for (const r of records) {
    let row = byAcc.get(r.accessionNumber);
    if (!row) {
      row = { accessionNumber: r.accessionNumber, aiResult: null, report: null, dicom: null, complete: false, aiOnly: false };
      if (r.acrId) row.acrId = r.acrId;
      if (r.site) row.site = r.site;
      byAcc.set(r.accessionNumber, row);
      if (DICOM_FIELDS.some((k) => r[k] !== undefined)) {
        row.dicom = { date: day(r.examDate) };
        bump(row.dicom.date, 'dicom');
      }
    } else if (!row.dicom && DICOM_FIELDS.some((k) => r[k] !== undefined)) {
      row.dicom = { date: day(r.examDate) };
      bump(row.dicom.date, 'dicom');
    }
    const inf = day(r.aiResult.inferenceDate);
    row.aiResult = earliest(row.aiResult, inf);
    bump(inf, 'aiResults');
    if (r.read && !row.report) {
      row.report = { date: day(r.read.labelDateTime) };
      bump(row.report.date, 'reports');
    }
  }
  const rows = [...byAcc.values()];
  for (const row of rows) {
    row.complete = !!(row.aiResult && row.report && row.dicom);
    row.aiOnly = !!row.aiResult && !row.report && !row.dicom;
  }
  const complete = rows.filter((r) => r.complete).length;
  return {
    totals: {
      accessions: rows.length,
      aiResults: records.length,
      reports: rows.filter((r) => r.report).length,
      dicom: rows.filter((r) => r.dicom).length,
      complete,
      partial: rows.length - complete,
      aiOnly: rows.filter((r) => r.aiOnly).length,
    },
    rows,
    daily: [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, ...d })),
  };
}

const receipt = (r: Receipt): string => (r ? (r.date ?? 'Received') : 'Not Received');

/** Column names of the DART accrual table. */
const ACCRUAL_COLUMNS = [
  'Accession Number',
  'Patient Id',
  'Data Received',
  'Radiology Report Received',
  'DICOM Study Received',
  'AI Result Received',
] as const;

/** The per-accession accrual table as CSV, for a local download. */
export function accrualToCsv(report: AccrualReport): string {
  const lines = [ACCRUAL_COLUMNS.join(',')];
  for (const r of report.rows) {
    lines.push(
      [r.accessionNumber, r.acrId ?? '', r.complete ? 'Complete' : 'Partial', receipt(r.report), receipt(r.dicom), receipt(r.aiResult)]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\n');
}

/** Display text for one accrual cell. */
export function receiptText(r: Receipt): string {
  return receipt(r);
}

// ---------------------------------------------------------------------------
// Concordance dashboard
// ---------------------------------------------------------------------------

export interface ConcordanceStat {
  /** Exams where both the AI result and the report label are positive or negative. */
  n: number;
  concordant: number;
  discordant: number;
  /** Concordance rate, NaN when n is 0. */
  rate: number;
  /** Wilson 95% interval. */
  low: number;
  high: number;
  aiPositive: number;
  /** Report-positive exams: the incidence of the finding by the report. */
  reportPositive: number;
}

export interface ConcordanceMonth extends ConcordanceStat {
  /** YYYY-MM. */
  month: string;
}

export interface ConcordanceGroup {
  /** "<result indicator> | <algorithm>". */
  key: string;
  resultIndicator: string;
  /** AI manufacturer and model. */
  algorithm: string;
  versions: string[];
  overall: ConcordanceStat;
  months: ConcordanceMonth[];
  excluded: ExclusionCounts;
}

function groupOf(r: MonitorRecord): { key: string; resultIndicator: string; algorithm: string } {
  const resultIndicator = r.aiResult.resultIndicator ?? 'Unspecified';
  const algorithm = [r.aiResult.manufacturer, r.aiResult.model].filter(Boolean).join(' ');
  return { key: `${resultIndicator} | ${algorithm}`, resultIndicator, algorithm };
}

function stat(pairs: readonly { ai: 0 | 1; ref: 0 | 1 }[]): ConcordanceStat {
  const concordant = pairs.filter((p) => p.ai === p.ref).length;
  const p = proportion(concordant, pairs.length);
  return {
    n: pairs.length,
    concordant,
    discordant: pairs.length - concordant,
    rate: p.estimate,
    low: p.low,
    high: p.high,
    aiPositive: pairs.filter((x) => x.ai === 1).length,
    reportPositive: pairs.filter((x) => x.ref === 1).length,
  };
}

/** Concordance with the report label per use case and algorithm, overall and by month of the study date. */
export function concordanceDashboard(records: readonly MonitorRecord[]): ConcordanceGroup[] {
  const groups = new Map<string, MonitorRecord[]>();
  for (const r of records) {
    const g = groupOf(r).key;
    const list = groups.get(g);
    if (list) list.push(r);
    else groups.set(g, [r]);
  }
  const out: ConcordanceGroup[] = [];
  for (const [key, recs] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const { pairs, excluded } = binaryPairs(recs, 'read');
    const byMonth = new Map<string, typeof pairs>();
    for (const p of pairs) {
      const m = periodKey(p.record.examDate, 'month');
      const list = byMonth.get(m);
      if (list) list.push(p);
      else byMonth.set(m, [p]);
    }
    const g = groupOf(recs[0]!);
    out.push({
      key,
      resultIndicator: g.resultIndicator,
      algorithm: g.algorithm,
      versions: [...new Set(recs.map((r) => r.aiResult.swVersion))].sort(),
      overall: stat(pairs),
      months: [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, ps]) => ({ month, ...stat(ps) })),
      excluded,
    });
  }
  return out;
}

export interface ConcordanceCase {
  accessionNumber: string;
  acrId?: string;
  physicianId?: string;
  studyDate: string;
  scannerManufacturer?: string;
  scannerStationName?: string;
  scannerSoftwareVersion?: string;
  ageBand?: string;
  sex?: string;
  concordance: 'Concordant' | 'Discordant';
  detail: 'AI positive, report positive' | 'AI negative, report negative' | 'AI positive, report negative' | 'AI negative, report positive';
  resultIndicator: string;
  algorithm: string;
  aiVersion: string;
  month: string;
}

/** Column names for the case table: the guide's columns, then TAMIAS's. */
export const CASE_COLUMNS = [
  'Accession #',
  'Patient Id',
  'Physician Id',
  'Study Date',
  'Scanner Manufacturer',
  'Scanner Station Name',
  'Scanner Software Version',
  'Age Group',
  'Sex',
  'Concordance Flag',
  'Detail',
  'Result Indicator',
  'Algorithm',
  'AI Version',
] as const;

export type CaseFlag = 'all' | 'concordant' | 'discordant';

/** Exams with a binary AI result and report label, optionally for one group, month and flag. */
export function concordanceCases(
  records: readonly MonitorRecord[],
  opts: { group?: string; month?: string; flag?: CaseFlag } = {},
): ConcordanceCase[] {
  const flag = opts.flag ?? 'all';
  const out: ConcordanceCase[] = [];
  for (const p of binaryPairs(records, 'read').pairs) {
    const r = p.record;
    const g = groupOf(r);
    if (opts.group && g.key !== opts.group) continue;
    const month = periodKey(r.examDate, 'month');
    if (opts.month && month !== opts.month) continue;
    const agree = p.ai === p.ref;
    if ((flag === 'concordant' && !agree) || (flag === 'discordant' && agree)) continue;
    const c: ConcordanceCase = {
      accessionNumber: r.accessionNumber,
      studyDate: r.examDate.slice(0, 10),
      concordance: agree ? 'Concordant' : 'Discordant',
      detail: `AI ${p.ai ? 'positive' : 'negative'}, report ${p.ref ? 'positive' : 'negative'}` as ConcordanceCase['detail'],
      resultIndicator: g.resultIndicator,
      algorithm: g.algorithm,
      aiVersion: r.aiResult.swVersion,
      month,
    };
    if (r.acrId) c.acrId = r.acrId;
    if (r.read?.physicianId) c.physicianId = r.read.physicianId;
    if (r.manufacturer) c.scannerManufacturer = r.manufacturer;
    if (r.stationName) c.scannerStationName = r.stationName;
    if (r.softwareVersion) c.scannerSoftwareVersion = r.softwareVersion;
    if (r.ageBand) c.ageBand = r.ageBand;
    if (r.sex) c.sex = r.sex;
    out.push(c);
  }
  return out;
}

/** The case table as CSV, for a local download. */
export function casesToCsv(cases: readonly ConcordanceCase[]): string {
  const lines = [CASE_COLUMNS.join(',')];
  for (const c of cases) {
    lines.push(
      [
        c.accessionNumber,
        c.acrId ?? '',
        c.physicianId ?? '',
        c.studyDate,
        c.scannerManufacturer ?? '',
        c.scannerStationName ?? '',
        c.scannerSoftwareVersion ?? '',
        c.ageBand ?? '',
        c.sex ?? '',
        c.concordance,
        c.detail,
        c.resultIndicator,
        c.algorithm,
        c.aiVersion,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\n');
}
