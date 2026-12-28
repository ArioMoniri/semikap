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
 * With a scored plan (#288 E1) the reference and the scores are read against
 * the plan's scale instead: a number within a continuous scale's range
 * (Ki-67 %, H-score, TPS), or one of an ordinal scale's levels (HER2 0 to
 * 3+, Grade Group 1 to 5), kept as its rank. A value off the scale refuses
 * the file, by row, with the scale in the message and never the value.
 *
 * Slide ids are replaced by the same pseudonyms as the slide list's, so
 * the files join without keeping the raw ids. Rows that give a slide twice
 * are kept aside and listed by the data check; nothing is silently chosen.
 */
import type { FileFingerprint } from '../../plan/fingerprint';
import { readScoreCell, scaleRefusalWords, type ScoreCell, type ScoreScale } from '../../plan/scoring';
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

/**
 * A reference read on a scored plan's scale: each value is a number within
 * a continuous scale, or the rank of an ordinal level (0 for the lowest).
 */
export interface ParsedSlideScoreReference extends Keyed<number | null> {
  file: FileFingerprint;
  rows: number;
  /** The scale the file was read on. */
  scale: ScoreScale;
}

const WHY_WORDS: Record<Exclude<ScoreCell, { ok: true }>['why'], string> = {
  'not-a-number': 'is not a number on the plan’s scale',
  outside: 'is outside the plan’s scale',
  'not-a-level': 'is not one of the plan’s levels',
};

/** Read a scored column against the scale; rows that do not fit are collected by reason. */
function scoredReader(scale: ScoreScale, decimalComma: boolean) {
  const bad = new Map<string, number[]>();
  return {
    read(t: string | null, row: number): number | null {
      if (t === null) return null;
      const c = readScoreCell(t, scale, (x) => parseNumberCell(x, decimalComma));
      if (c.ok) return c.value;
      bad.set(c.why, [...(bad.get(c.why) ?? []), row]);
      return null;
    },
    /** Throw when any row did not fit. */
    check(role: SlideFileRole, what: string, empty: string) {
      if (bad.size === 0) return;
      const parts = (Object.keys(WHY_WORDS) as (keyof typeof WHY_WORDS)[])
        .filter((w) => bad.has(w))
        .map((w) => ({ rows: bad.get(w)!, text: `${rowList(bad.get(w)!)}: the ${what} ${WHY_WORDS[w]}` }))
        .sort((a, b) => a.rows[0]! - b.rows[0]!)
        .map((x) => x.text);
      throw new SlideImportError(`${roleWords(role)}: ${parts.join('; ')}. ${scaleRefusalWords(scale)} Leave the cell empty when ${empty}. Nothing from this file was kept.`);
    },
  };
}

/**
 * Read a reference file. Without a scale the reference is yes/no; with a
 * scored plan's scale each value is read against it. Throws
 * {@link SlideImportError} on a value that does not fit.
 */
export async function parseSlideReference(file: PickedTable, salt: string, scale?: null): Promise<ParsedSlideReference>;
export async function parseSlideReference(file: PickedTable, salt: string, scale: ScoreScale): Promise<ParsedSlideScoreReference>;
export async function parseSlideReference(file: PickedTable, salt: string, scale: ScoreScale | null): Promise<ParsedSlideReference | ParsedSlideScoreReference>;
export async function parseSlideReference(file: PickedTable, salt: string, scale: ScoreScale | null = null): Promise<ParsedSlideReference | ParsedSlideScoreReference> {
  const role: SlideFileRole = 'reference';
  const table = await readSlideTable(file, role);
  const sc = requireColumn(table, role, 'slide id', SLIDE_ID_ALIASES);
  const rc = requireColumn(table, role, 'reference', REFERENCE_ALIASES);
  if (scale) {
    const reader = scoredReader(scale, table.decimalComma);
    const keyed = await keyRows(table, sc, salt, role, (r, row) => reader.read(cellText(r, rc), row));
    reader.check(role, 'reference', 'a slide has no reference');
    return { ...keyed, file: await hashSlideTable(file, table, role, null), rows: table.rows.length, scale: structuredClone(scale) };
  }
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
  /** The scored plan's scale the file was read on; absent for a yes/no plan's scores. */
  scale?: ScoreScale;
}

/**
 * Read one product's score file. `productId` is the plan's id of the product
 * the file was chosen for. Throws {@link SlideImportError} on a score that is
 * not a finite number (or, with a scored plan's `scale`, not on the scale),
 * or a product column naming another product.
 */
export async function parseSlideScores(
  file: PickedTable,
  salt: string,
  productId: string,
  scale: ScoreScale | null = null,
  /** `reader-output`: a reader's scores (#288 E4); `productId` is then the plan's reader id. */
  role: Extract<SlideFileRole, 'output' | 'reader-output'> = 'output',
): Promise<ParsedSlideScores> {
  const table = await readSlideTable(file, role);
  const sc = requireColumn(table, role, 'slide id', SLIDE_ID_ALIASES);
  const vc = requireColumn(table, role, 'score', SCORE_ALIASES);
  const pc = findColumn(table, PRODUCT_ALIASES);
  const otherProduct: number[] = [];
  const notNumbers: number[] = [];
  const reader = scale ? scoredReader(scale, table.decimalComma) : null;
  const keyed = await keyRows(table, sc, salt, role, (r, row) => {
    const p = cellText(r, pc);
    if (p !== null && p !== productId) otherProduct.push(row);
    const t = cellText(r, vc);
    if (reader) return reader.read(t, row);
    if (t === null) return null;
    const n = parseNumberCell(t, table.decimalComma);
    if (n === undefined || !Number.isFinite(n)) {
      notNumbers.push(row);
      return null;
    }
    return n;
  });
  if (otherProduct.length > 0) {
    const who = role === 'output' ? 'product' : 'reader';
    throw new SlideImportError(`${roleWords(role)}: ${rowList(otherProduct)} name another ${who} than ${JSON.stringify(productId)}. Save one file per ${who}.`);
  }
  if (notNumbers.length > 0) throw new SlideImportError(`${roleWords(role)}: ${rowList(notNumbers)}: the score is not a finite number. Leave it empty when the product gave no output.`);
  reader?.check(role, 'score', 'the product gave no output');
  return { ...keyed, file: await hashSlideTable(file, table, role, productId), productId, rows: table.rows.length, ...(scale ? { scale: structuredClone(scale) } : {}) };
}
