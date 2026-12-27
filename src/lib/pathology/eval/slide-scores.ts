/**
 * Slide-level files of a pathology study (#258 slice D2; pathology feature
 * report P2): the reference standard per slide, and each product's score per
 * slide.
 *
 * - Reference: a slide id and a reference column (1/0, positive/negative,
 *   true/false, yes/no, present/absent). An empty or "NA" cell means the slide
 *   has no usable reference; it is kept and counted, never read as negative.
 * - Scores: one file per product, with a slide id and a score column. A
 *   product column is optional; when present it must name the product the
 *   file was chosen for. An empty score cell means the product gave no output
 *   for that slide (a technical failure), which the plan's failure rule
 *   handles. Several products are several files.
 *
 * Slide ids are replaced by the same pseudonyms as the slide list's, so
 * the files join without keeping the raw ids. Rows that give a slide twice
 * are kept aside and listed by the data check; nothing is silently chosen.
 */
import type { FileFingerprint } from '../../plan/fingerprint';
import { coerceBinaryLabel } from '../../stats/results-import';
import { parseNumberCell } from '../../stats/table-import';
import { idProblem, problemWords, slidePseudonym } from './ids';
import { SLIDE_ID_ALIASES } from './slide-manifest';
import { cellText, findColumn, hashSlideTable, readSlideTable, requireColumn, roleWords, rowList, SlideImportError, type PickedTable, type SlideFileRole } from './table';

const REFERENCE_ALIASES = ['reference', 'truth', 'label', 'gt', 'ground_truth', 'groundTruth', 'diagnosis', 'outcome'];
const SCORE_ALIASES = ['score', 'probability', 'prob', 'output', 'value', 'prediction'];
const PRODUCT_ALIASES = ['product', 'productId', 'vendor', 'model', 'algorithm'];

/** Slide rows keyed by slide pseudonym, with the file rows behind each. */
interface Keyed<T> {
  /** One value per slide that appears once. */
  values: Map<string, { row: number; value: T }>;
  /** Slides given on more than one row: the rows, per slide. Their values are not used. */
  duplicates: { slideKey: string; rows: number[] }[];
}

async function keyRows<T>(
  table: { rows: string[][]; rowNumbers: number[] },
  slideCol: number,
  salt: string,
  role: SlideFileRole,
  read: (row: readonly string[], rowNumber: number) => T,
): Promise<Keyed<T>> {
  const refused: number[] = [];
  let problem: ReturnType<typeof idProblem> = null;
  table.rows.forEach((r, i) => {
    const v = cellText(r, slideCol);
    const p = v === null ? null : idProblem(v);
    if (p) {
      refused.push(table.rowNumbers[i]!);
      problem ??= p;
    }
  });
  if (refused.length > 0) {
    throw new SlideImportError(
      `${roleWords(role)}: column "slide id", ${rowList(refused)}: this looks like ${problemWords(problem!)}. Use the pseudonymous slide ids of the slide list. Nothing from this file was kept.`,
    );
  }
  const byKey = new Map<string, { row: number; value: T }[]>();
  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i]!;
    const id = cellText(r, slideCol);
    if (id === null) continue;
    const key = await slidePseudonym(salt, 'slide', id);
    const row = table.rowNumbers[i]!;
    byKey.set(key, [...(byKey.get(key) ?? []), { row, value: read(r, row) }]);
  }
  const values = new Map<string, { row: number; value: T }>();
  const duplicates: Keyed<T>['duplicates'] = [];
  for (const [slideKey, rows] of byKey) {
    if (rows.length === 1) values.set(slideKey, rows[0]!);
    else duplicates.push({ slideKey, rows: rows.map((x) => x.row) });
  }
  return { values, duplicates };
}

export interface ParsedSlideReference extends Keyed<boolean | null> {
  file: FileFingerprint;
  rows: number;
}

/** Read a reference file. Throws {@link SlideImportError} on a value that is not a reference label. */
export async function parseSlideReference(file: PickedTable, salt: string): Promise<ParsedSlideReference> {
  const role: SlideFileRole = 'reference';
  const table = await readSlideTable(file, role);
  const sc = requireColumn(table, role, 'slide id', SLIDE_ID_ALIASES);
  const rc = requireColumn(table, role, 'reference', REFERENCE_ALIASES);
  const notLabels: number[] = [];
  const keyed = await keyRows(table, sc, salt, role, (r, row) => {
    const t = cellText(r, rc);
    if (t === null) return null;
    const v = coerceBinaryLabel(t);
    if (v === undefined) notLabels.push(row);
    return v === 1;
  });
  if (notLabels.length > 0) {
    throw new SlideImportError(`${roleWords(role)}: ${rowList(notLabels)}: the reference is not 1 or 0 (positive or negative). Leave it empty when a slide has no reference.`);
  }
  return { ...keyed, file: await hashSlideTable(file, table, role, null), rows: table.rows.length };
}

export interface ParsedSlideScores extends Keyed<number | null> {
  file: FileFingerprint;
  productId: string;
  rows: number;
}

/**
 * Read one product's score file. `productId` is the plan's id of the product
 * the file was chosen for. Throws {@link SlideImportError} on a score that is
 * not a finite number, or a product column naming another product.
 */
export async function parseSlideScores(file: PickedTable, salt: string, productId: string): Promise<ParsedSlideScores> {
  const role: SlideFileRole = 'output';
  const table = await readSlideTable(file, role);
  const sc = requireColumn(table, role, 'slide id', SLIDE_ID_ALIASES);
  const vc = requireColumn(table, role, 'score', SCORE_ALIASES);
  const pc = findColumn(table, PRODUCT_ALIASES);
  const otherProduct: number[] = [];
  const notNumbers: number[] = [];
  const keyed = await keyRows(table, sc, salt, role, (r, row) => {
    const p = cellText(r, pc);
    if (p !== null && p !== productId) otherProduct.push(row);
    const t = cellText(r, vc);
    if (t === null) return null;
    const n = parseNumberCell(t, table.decimalComma);
    if (n === undefined || !Number.isFinite(n)) {
      notNumbers.push(row);
      return null;
    }
    return n;
  });
  if (otherProduct.length > 0) {
    throw new SlideImportError(`${roleWords(role)}: ${rowList(otherProduct)} name another product than ${JSON.stringify(productId)}. Save one file per product.`);
  }
  if (notNumbers.length > 0) throw new SlideImportError(`${roleWords(role)}: ${rowList(notNumbers)}: the score is not a finite number. Leave it empty when the product gave no output.`);
  return { ...keyed, file: await hashSlideTable(file, table, role, productId), productId, rows: table.rows.length };
}
