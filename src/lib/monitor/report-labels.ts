/**
 * Report labels as a reference standard: read reports from a CSV (an id and a
 * report column), label every finding with the rule-based extractor, let the
 * user override labels (an override, or a confirmation without change, makes
 * the label "confirmed"; untouched labels stay "extracted"), export the labels
 * with their provenance, and copy them into monitoring records as the
 * radiologist read. Report text stays in memory on this device; exports carry
 * labels, trigger words and character offsets, not the report text. Pure,
 * apart from hashing ids with the profile salt.
 */

import { csvCell, parseCsvLines } from './csv';
import { EXTRACTOR_VERSION, extractLabels, type ExtractOptions, type Mention, type SectionKind } from './report-extract';
import { lexiconId, type LabelValue, type Lexicon } from './report-lexicon';
import { pseudonymise, type MonitorRecord, type ReadResult } from './schema';

export interface ReportText {
  id: string;
  text: string;
}

export interface ReportsImportResult {
  reports: ReportText[];
  errors: { line: number; message: string }[];
}

const ID_COLUMNS = ['id', 'report_id', 'exam_id', 'examid', 'accession', 'accession_number', 'study_id', 'case_id'];
const TEXT_COLUMNS = ['report', 'report_text', 'text', 'reporttext', 'narrative', 'body'];

/** Reports from CSV or TSV: one row per report, with an id column and a report column. */
export function parseReportsCsv(text: string): ReportsImportResult {
  const rows = parseCsvLines(text.replace(/^\uFEFF/, ''));
  if (rows.length === 0) return { reports: [], errors: [{ line: 1, message: 'The file is empty.' }] };
  const header = rows[0]!.cells.map((c) => c.trim().toLowerCase());
  const ii = header.findIndex((h) => ID_COLUMNS.includes(h));
  const ti = header.findIndex((h) => TEXT_COLUMNS.includes(h));
  const errors: ReportsImportResult['errors'] = [];
  if (ii < 0) errors.push({ line: 1, message: `No id column (${ID_COLUMNS.join(', ')}).` });
  if (ti < 0) errors.push({ line: 1, message: `No report column (${TEXT_COLUMNS.join(', ')}).` });
  if (errors.length > 0) return { reports: [], errors };
  const reports: ReportText[] = [];
  const seen = new Set<string>();
  for (const { line, cells } of rows.slice(1)) {
    const id = (cells[ii] ?? '').trim();
    const body = cells[ti] ?? '';
    if (!id) errors.push({ line, message: 'The id is empty.' });
    else if (seen.has(id)) errors.push({ line, message: `Report id ${id} is listed twice.` });
    else if (!body.trim()) errors.push({ line, message: `The report of ${id} is empty.` });
    else {
      seen.add(id);
      reports.push({ id, text: body });
    }
  }
  return { reports, errors };
}

export type Provenance = 'extracted' | 'confirmed';

export interface LabelRow {
  reportId: string;
  findingId: string;
  /** The label in force: the user's when confirmed, else the extracted one. */
  label: LabelValue;
  /** What the rules said. */
  extracted: LabelValue;
  provenance: Provenance;
  /** The mention that decided the extracted label. */
  evidence: Mention | null;
}

/** One row per report and finding, all "extracted". */
export function labelReports(reports: readonly ReportText[], lexicon: Lexicon, opts: ExtractOptions = {}): LabelRow[] {
  const rows: LabelRow[] = [];
  for (const r of reports) {
    for (const f of extractLabels(r.text, lexicon, opts).findings) {
      rows.push({ reportId: r.id, findingId: f.findingId, label: f.label, extracted: f.label, provenance: 'extracted', evidence: f.evidence });
    }
  }
  return rows;
}

/** Set a label by hand; the row becomes "confirmed" even when the label is unchanged. */
export function overrideLabel(rows: readonly LabelRow[], reportId: string, findingId: string, label: LabelValue): LabelRow[] {
  return rows.map((r) => (r.reportId === reportId && r.findingId === findingId ? { ...r, label, provenance: 'confirmed' } : r));
}

/** Undo an override: back to the extracted label. */
export function resetLabel(rows: readonly LabelRow[], reportId: string, findingId: string): LabelRow[] {
  return rows.map((r) => (r.reportId === reportId && r.findingId === findingId ? { ...r, label: r.extracted, provenance: 'extracted' } : r));
}

const CSV_HEADER = [
  'report_id',
  'finding',
  'label',
  'provenance',
  'extracted_label',
  'section',
  'finding_text',
  'finding_start',
  'finding_end',
  'trigger',
  'trigger_kind',
  'trigger_start',
  'trigger_end',
  'historical',
  'stable',
  'extractor_version',
];

function extractorOf(lexicon: Lexicon): string {
  return `${EXTRACTOR_VERSION} ${lexiconId(lexicon)}`;
}

/** Labels as CSV with provenance. Offsets point into the original report; the report text itself is not written. */
export function labelsToCsv(rows: readonly LabelRow[], lexicon: Lexicon): string {
  const version = extractorOf(lexicon);
  const lines = [CSV_HEADER.join(',')];
  for (const r of rows) {
    const e = r.evidence;
    const t = e?.trigger;
    lines.push(
      [
        r.reportId,
        r.findingId,
        r.label,
        r.provenance,
        r.extracted,
        e?.section ?? '',
        e?.text ?? '',
        e ? String(e.start) : '',
        e ? String(e.end) : '',
        t?.text ?? '',
        t?.kind ?? '',
        t ? String(t.start) : '',
        t ? String(t.end) : '',
        e ? String(e.historical) : '',
        e ? String(e.stable) : '',
        version,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

interface JsonLabel {
  reportId: string;
  findingId: string;
  label: LabelValue;
  provenance: Provenance;
  extracted: LabelValue;
  section?: SectionKind;
  finding?: { text: string; start: number; end: number };
  trigger?: { kind: string; text: string; start: number; end: number; position: 'pre' | 'post' };
  historical?: boolean;
  stable?: boolean;
}

/** Labels as `tamias.report-labels.v1` JSON, with the extractor and lexicon versions. */
export function labelsToJson(rows: readonly LabelRow[], lexicon: Lexicon, generatedAt = new Date().toISOString()): string {
  const labels = rows.map((r): JsonLabel => {
    const out: JsonLabel = { reportId: r.reportId, findingId: r.findingId, label: r.label, provenance: r.provenance, extracted: r.extracted };
    const e = r.evidence;
    if (e) {
      out.section = e.section;
      out.finding = { text: e.text, start: e.start, end: e.end };
      if (e.trigger) out.trigger = { ...e.trigger };
      out.historical = e.historical;
      out.stable = e.stable;
    }
    return out;
  });
  return `${JSON.stringify(
    { schema: 'tamias.report-labels.v1', extractorVersion: EXTRACTOR_VERSION, lexicon: lexiconId(lexicon), generatedAt, labels },
    null,
    2,
  )}\n`;
}

export interface ApplyOptions {
  findingId: string;
  /** "negative" (default): a report that does not mention the finding is a negative read. "skip": leave the read as it is. */
  notMentionedAs?: 'negative' | 'skip';
  extractorVersion: string;
  labelDateTime: string;
  /** Profile salt: report ids that are not exam ids are hashed with it, as on import. */
  salt?: string;
}

export interface ApplyResult {
  records: MonitorRecord[];
  /** Records whose read was set from a label. */
  matched: number;
  /** Report ids with no monitoring record. */
  unmatched: string[];
  /** Matched records left alone because the finding was not mentioned and `notMentionedAs` is "skip". */
  skipped: number;
}

/**
 * Use the labels of one finding as the radiologist read of the matching
 * monitoring records: `read.source` is "report-rules" for extracted labels and
 * "manual" for confirmed ones, with the extractor version and label time.
 * Records without a report are returned unchanged (the same objects).
 */
export async function applyLabelsToMonitorRecords(
  records: readonly MonitorRecord[],
  rows: readonly LabelRow[],
  opts: ApplyOptions,
): Promise<ApplyResult> {
  const byExam = new Map(records.map((r, i) => [r.examId, i]));
  const updates = new Map<number, LabelRow>();
  const unmatched: string[] = [];
  for (const row of rows) {
    if (row.findingId !== opts.findingId) continue;
    let idx = byExam.get(row.reportId);
    if (idx === undefined && opts.salt) idx = byExam.get(await pseudonymise(row.reportId, opts.salt));
    if (idx === undefined) unmatched.push(row.reportId);
    else updates.set(idx, row);
  }
  let matched = 0;
  let skipped = 0;
  const out = records.map((rec, i) => {
    const row = updates.get(i);
    if (!row) return rec;
    let result: ReadResult;
    if (row.label === 'not-mentioned') {
      if ((opts.notMentionedAs ?? 'negative') === 'skip') {
        skipped++;
        return rec;
      }
      result = 'negative';
    } else {
      result = row.label;
    }
    matched++;
    return {
      ...rec,
      read: {
        result,
        source: row.provenance === 'confirmed' ? ('manual' as const) : ('report-rules' as const),
        extractorVersion: opts.extractorVersion,
        labelDateTime: opts.labelDateTime,
      },
    };
  });
  return { records: out, matched, unmatched, skipped };
}
