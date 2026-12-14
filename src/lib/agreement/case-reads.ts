/**
 * Case-level reads from a table: one row per case, the first column the case
 * id and one column per reader (wide format). Each reader's read is either a
 * category (a grade, a finding present or absent) or a number (a measurement,
 * a score). Blank and "NA" cells are reads that were not made.
 *
 * Categories give Fleiss' kappa, Gwet's AC1 and Krippendorff's alpha
 * (nominal); numbers give ICC(2,1), ICC(3,1) and Krippendorff's alpha
 * (interval). Pure.
 */
import { notANumber, parseNumberCell, TableImportError, type Table } from '../stats/table-import';
import { fleissKappa, gwetAC1, krippendorffAlpha, type AlphaResult, type ChanceCorrected } from './categorical';
import { intraclassCorrelation, type IccResult } from './icc';

export type ReadKind = 'categories' | 'numbers';

export interface CaseReads {
  readers: string[];
  caseIds: string[];
  /** cases × readers; null = not read. */
  values: Array<Array<string | number | null>>;
}

/** Read a wide table of reads. Numbers are checked cell by cell. */
export function caseReadsFromTable(table: Table, kind: ReadKind): CaseReads {
  if (table.header.length < 3) {
    throw new TableImportError(
      `Expected a case column and at least two reader columns; the file has ${table.header.length} column${table.header.length === 1 ? '' : 's'}.`,
    );
  }
  const readers = table.header.slice(1).map((h, i) => h.trim() || `Reader ${i + 1}`);
  if (new Set(readers).size !== readers.length) throw new TableImportError('Two reader columns have the same name.');
  const caseIds: string[] = [];
  const values: CaseReads['values'] = [];
  table.rows.forEach((row, r) => {
    caseIds.push((row[0] ?? '').trim() || `Row ${table.rowNumbers[r] ?? r + 1}`);
    values.push(
      readers.map((reader, j) => {
        const cell = row[j + 1];
        if (kind === 'categories') {
          const t = (cell ?? '').trim();
          return t === '' || /^(na|n\/a|nan)$/i.test(t) ? null : t;
        }
        const v = parseNumberCell(cell, table.decimalComma);
        if (v === undefined) return null;
        if (!Number.isFinite(v)) throw notANumber(table.rowNumbers[r] ?? r + 1, reader, cell ?? '', table.decimalComma);
        return v;
      }),
    );
  });
  if (values.length === 0) throw new TableImportError('The file has no rows of reads.');
  return { readers, caseIds, values };
}

export type CaseAgreement =
  | { kind: 'categories'; reads: CaseReads; fleiss: ChanceCorrected; ac1: ChanceCorrected; alpha: AlphaResult }
  | { kind: 'numbers'; reads: CaseReads; icc: IccResult | null; alpha: AlphaResult };

/** "yes, no" → ['yes', 'no']: the categories a user declares (empty: taken from the reads). */
export function parseCategories(text: string): string[] {
  return [...new Set(text.split(/[,;\n]/).map((c) => c.trim()).filter(Boolean))];
}

/**
 * The agreement statistics that suit the kind of read. Declared categories
 * count even when nobody used one, so AC1 is defined when every reader gave
 * the same answer.
 */
export function caseAgreement(reads: CaseReads, kind: ReadKind, opts: { categories?: readonly string[] } = {}): CaseAgreement {
  if (kind === 'categories') {
    const cat = opts.categories && opts.categories.length > 0 ? { categories: opts.categories } : {};
    return {
      kind,
      reads,
      fleiss: fleissKappa(reads.values, cat),
      ac1: gwetAC1(reads.values, cat),
      alpha: krippendorffAlpha(reads.values, 'nominal'),
    };
  }
  const nums = reads.values as Array<Array<number | null>>;
  const complete = nums.filter((r) => r.every((v) => v !== null)).length;
  return {
    kind,
    reads,
    icc: complete >= 2 ? intraclassCorrelation(nums) : null,
    alpha: krippendorffAlpha(nums, 'interval'),
  };
}
