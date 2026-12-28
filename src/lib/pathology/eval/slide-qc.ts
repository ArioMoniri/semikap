/**
 * The files of a slide-QC evaluation (#288 E7): the study's QC reference file
 * and each QC product's flags, per slide or per tile.
 *
 * One table per file (CSV, TSV, semicolons or .xlsx, through the shared
 * reader), one row per assessed slide or tile and flag class:
 * - a slide id (the slide list's pseudonymous ids);
 * - for tiles, `x` and `y`: the tile's top-left corner in level-0 pixels of
 *   the slide, on the plan's tile grid (multiples of `slideQc.tileSizePx`);
 * - a flag class, one of the plan's (`slideQc.flagClasses`); an empty cell or
 *   `none` means the slide or tile was assessed and not flagged. A slide or
 *   tile with several flags has one row per class.
 * - a product column is optional in a product's file; when present it must
 *   name the QC product the file was chosen for.
 * Every slide or tile a file assesses must appear in it at least once: a
 * slide or tile the file does not list was not assessed (for a product: it
 * gave no output there), which the results count and never read as "no flag".
 *
 * Slide ids are replaced by the slide list's salted pseudonyms at once. An id
 * that looks like an accession number, a barcode or a name refuses the whole
 * file, by row, without the value. Messages name the file by its role, never
 * by its name, and never an id.
 *
 * Pure apart from Web Crypto; no DOM, no storage, no network.
 */
import type { FileFingerprint } from '../../plan/fingerprint';
import type { SlideQcPlan } from '../../plan/plan';
import type { QcAssessed } from '../../study/eval-unit';
import { idProblem, problemWords, slidePseudonym } from './ids';
import { SLIDE_ID_ALIASES } from './slide-manifest';
import { cellText, findColumn, hashSlideTable, readSlideTable, requireColumn, roleWords, rowList, SlideImportError, type PickedTable, type SlideFileRole } from './table';

const CLASS_ALIASES = ['flag', 'flagClass', 'flag_class', 'class', 'qc', 'qcFlag', 'qc_flag', 'artefact', 'artifact'];
const X_ALIASES = ['x', 'tileX', 'tile_x', 'x0', 'left'];
const Y_ALIASES = ['y', 'tileY', 'tile_y', 'y0', 'top'];
const PRODUCT_ALIASES = ['product', 'productId', 'vendor', 'model', 'algorithm'];

export interface ParsedQcFlags {
  file: FileFingerprint;
  /** The QC product the file is for, or null for the QC reference. */
  productId: string | null;
  unit: SlideQcPlan['unit'];
  /** Per slide pseudonym: what the file assessed on it, tiles sorted by y then x. */
  slides: Map<string, QcAssessed[]>;
  /** Data rows read. */
  rows: number;
  /** First file row of each slide, for the data check's messages. */
  firstRow: Map<string, number>;
}

/** A flag cell as the plan's class: trimmed, lower case, spaces and underscores as hyphens. */
export function qcClassOf(cell: string): string {
  return cell.trim().normalize('NFC').toLowerCase().replace(/[\s_]+/g, '-');
}

/**
 * Read a QC reference file (`productId` null) or one QC product's flags,
 * against the plan's QC section. Throws {@link SlideImportError} on a row
 * that does not fit; nothing of the file is kept then.
 */
export async function parseQcFlags(file: PickedTable, salt: string, qc: Pick<SlideQcPlan, 'unit' | 'tileSizePx' | 'flagClasses'>, productId: string | null): Promise<ParsedQcFlags> {
  const role: SlideFileRole = productId === null ? 'qc-reference' : 'qc-output';
  const what = roleWords(role);
  const table = await readSlideTable(file, role);
  const sc = requireColumn(table, role, 'slide id', SLIDE_ID_ALIASES);
  const cc = requireColumn(table, role, 'flag class', CLASS_ALIASES);
  const xc = findColumn(table, X_ALIASES);
  const yc = findColumn(table, Y_ALIASES);
  const pc = productId === null ? -1 : findColumn(table, PRODUCT_ALIASES);
  const tiles = qc.unit === 'tile';
  if (tiles && (xc < 0 || yc < 0)) throw new SlideImportError(`${what}: the plan flags tiles, so each row needs the tile’s x and y in level-0 pixels (columns x and y).`);

  // Ids first: a refused id stops the file before anything is pseudonymised.
  const refused: number[] = [];
  let problem: ReturnType<typeof idProblem> = null;
  const noSlide: number[] = [];
  table.rows.forEach((r, i) => {
    const v = cellText(r, sc);
    if (v === null) {
      noSlide.push(table.rowNumbers[i]!);
      return;
    }
    const p = idProblem(v);
    if (p) {
      refused.push(table.rowNumbers[i]!);
      problem ??= p;
    }
  });
  if (refused.length > 0) {
    throw new SlideImportError(`${what}: column "slide id", ${rowList(refused)}: this looks like ${problemWords(problem!)}. Use the pseudonymous slide ids of the slide list. Nothing from this file was kept.`);
  }
  if (noSlide.length > 0) throw new SlideImportError(`${what}: ${rowList(noSlide)} name no slide. Nothing from this file was kept.`);

  const classes = new Set(qc.flagClasses);
  const badClass: number[] = [];
  const badTile: number[] = [];
  const slideTile: number[] = [];
  const otherProduct: number[] = [];
  const size = qc.tileSizePx ?? 1;
  const bySlide = new Map<string, Map<string, QcAssessed>>();
  const firstRow = new Map<string, number>();
  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i]!;
    const row = table.rowNumbers[i]!;
    const p = cellText(r, pc);
    if (p !== null && p !== productId) otherProduct.push(row);
    const c = cellText(r, cc);
    const flag = c === null ? null : qcClassOf(c);
    if (flag !== null && flag !== 'none' && !classes.has(flag)) badClass.push(row);
    let tile: QcAssessed['tile'] = null;
    if (tiles) {
      const tx = cellText(r, xc);
      const ty = cellText(r, yc);
      const x = tx === null || !/^\d+$/.test(tx) ? NaN : Number(tx);
      const y = ty === null || !/^\d+$/.test(ty) ? NaN : Number(ty);
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x % size !== 0 || y % size !== 0) {
        badTile.push(row);
        continue;
      }
      tile = { x, y };
    } else if (cellText(r, xc) !== null || cellText(r, yc) !== null) slideTile.push(row);
    const key = await slidePseudonym(salt, 'slide', cellText(r, sc)!);
    if (!firstRow.has(key)) firstRow.set(key, row);
    const m = bySlide.get(key) ?? new Map<string, QcAssessed>();
    bySlide.set(key, m);
    const tk = tile ? `${tile.x},${tile.y}` : '';
    const a = m.get(tk) ?? { tile, flags: [] };
    m.set(tk, a);
    if (flag !== null && flag !== 'none' && classes.has(flag) && !a.flags.includes(flag)) a.flags.push(flag);
  }
  if (otherProduct.length > 0) throw new SlideImportError(`${what}: ${rowList(otherProduct)} name another product than ${JSON.stringify(productId)}. Save one file per QC product.`);
  if (badClass.length > 0) {
    throw new SlideImportError(
      `${what}: ${rowList(badClass)}: the flag class is not one of the plan’s (${qc.flagClasses.join(', ')}). Leave the cell empty, or write none, when a ${tiles ? 'tile' : 'slide'} was assessed and not flagged. Nothing from this file was kept.`,
    );
  }
  if (badTile.length > 0) {
    throw new SlideImportError(
      `${what}: ${rowList(badTile)}: the tile’s x and y must be whole level-0 pixel positions on the plan’s ${size}-pixel tile grid (multiples of ${size}). Nothing from this file was kept.`,
    );
  }
  if (slideTile.length > 0) throw new SlideImportError(`${what}: ${rowList(slideTile)} give a tile position, but the plan flags whole slides. Nothing from this file was kept.`);

  const order = qc.flagClasses;
  const slides = new Map<string, QcAssessed[]>();
  for (const [k, m] of bySlide) {
    const list = [...m.values()]
      .map((a) => ({ tile: a.tile, flags: [...a.flags].sort((p, q) => order.indexOf(p) - order.indexOf(q)) }))
      .sort((a, b) => (a.tile && b.tile ? a.tile.y - b.tile.y || a.tile.x - b.tile.x : 0));
    slides.set(k, list);
  }
  return { file: await hashSlideTable(file, table, role, productId), productId, unit: qc.unit, slides, rows: table.rows.length, firstRow };
}
