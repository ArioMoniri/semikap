/**
 * The problems an annotation import can report (#258, decision 3: "the 15
 * errors"). Each one names the file (by the label the caller gives it, such
 * as "Reference boxes"), the row, annotation or feature, and the field, says
 * what is wrong and how to fix it. Messages never hold a patient value, a
 * raw id or a file name: images are named by their pseudonymous key.
 */

/** What went wrong, with its number in decision 3's list. */
export type IssueCode =
  | 'no-frame' // 1
  | 'image-not-found' // 2
  | 'box-size' // 3
  | 'outside-image' // 4
  | 'normalized-no-size' // 5
  | 'mixed-dims' // 6
  | 'mixed-scores' // 6
  | 'not-a-number' // 7
  | 'mpp-implausible' // 8
  | 'mpp-differs' // 9
  | 'frame-not-verified' // 10
  | 'needs-series-geometry' // 11
  | 'frame-of-reference-differs' // 11
  | 'polygon-invalid' // 12
  | 'class-not-in-plan' // 13
  | 'duplicate-id' // 14
  | 'drawn-twice' // 14
  | 'size-mismatch'; // 15

/** Decision 3's number for each problem. */
export const ISSUE_NUMBER: Readonly<Record<IssueCode, number>> = {
  'no-frame': 1,
  'image-not-found': 2,
  'box-size': 3,
  'outside-image': 4,
  'normalized-no-size': 5,
  'mixed-dims': 6,
  'mixed-scores': 6,
  'not-a-number': 7,
  'mpp-implausible': 8,
  'mpp-differs': 9,
  'frame-not-verified': 10,
  'needs-series-geometry': 11,
  'frame-of-reference-differs': 11,
  'polygon-invalid': 12,
  'class-not-in-plan': 13,
  'duplicate-id': 14,
  'drawn-twice': 14,
  'size-mismatch': 15,
};

/** What a numbered place in a file is called: a CSV row, a JSON box, a COCO annotation or image, a GeoJSON feature. */
export type PlaceWord = 'row' | 'box' | 'annotation' | 'image' | 'feature';

export interface GeometryIssue {
  code: IssueCode;
  /** An error refuses the row (or the file when `row` is absent); a warning is counted and the row is kept. */
  severity: 'error' | 'warning';
  /** The file, as the screen names it ("Reference boxes", "Boxes of Product A"). */
  file: string;
  /** 1-based row of a CSV (the header line counts), or 1-based box, annotation or feature. Absent for the whole file. */
  row?: number;
  place?: PlaceWord;
  /** The column or JSON field at fault. */
  field?: string;
  /** What is wrong, starting in lower case: "box has zero or negative size." */
  message: string;
  /** How to fix it. */
  fix: string;
}

/** The plural of a place word: rows, boxes, annotations, images, features. */
export const placesWord = (p: PlaceWord = 'row') => (p === 'box' ? 'boxes' : `${p}s`);

/** "Reference boxes, row 4, field x1: box has zero or negative size. Fix …" */
export function issueText(i: GeometryIssue): string {
  const where = [i.file, ...(i.row !== undefined ? [`${i.place ?? 'row'} ${i.row}`] : []), ...(i.field ? [`field "${i.field}"`] : [])].join(', ');
  return `${where}: ${i.message} ${i.fix}`.trim();
}

/** "3, 7, 9" or "3, 7, 9 and 12 more". */
function list(rows: readonly number[], max = 8): string {
  const head = rows.slice(0, max).join(', ');
  return rows.length > max ? `${head} and ${rows.length - max} more` : head;
}

/**
 * One line per kind of problem: issues with the same code, field and
 * message are joined, with their rows listed ("Boxes of P, rows 3, 7 and 9,
 * field "x1": …"). File-level issues stay on their own line. Errors first.
 */
export function summarizeIssues(issues: readonly GeometryIssue[]): { severity: GeometryIssue['severity']; code: IssueCode; text: string }[] {
  const groups = new Map<string, GeometryIssue[]>();
  for (const i of issues) {
    const k = [i.severity, i.code, i.file, i.place ?? '', i.field ?? '', i.message, i.fix, i.row === undefined ? 'file' : 'rows'].join('\u0000');
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  const out = [...groups.values()].map((g) => {
    const i = g[0]!;
    if (g.length === 1 || i.row === undefined) return { severity: i.severity, code: i.code, text: issueText(i) };
    const rows = [...new Set(g.map((x) => x.row!))].sort((a, b) => a - b);
    const where = [i.file, `${placesWord(i.place)} ${list(rows)}`, ...(i.field ? [`field "${i.field}"`] : [])].join(', ');
    return { severity: i.severity, code: i.code, text: `${where}: ${i.message} ${i.fix}`.trim() };
  });
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
}

/** A problem that refuses the whole file. */
export class GeometryImportError extends Error {
  readonly issue: GeometryIssue;
  constructor(issue: GeometryIssue) {
    super(issueText(issue));
    this.name = 'GeometryImportError';
    this.issue = issue;
  }
}
