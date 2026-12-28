/**
 * The cell points of an immunostain detection study (#288 E5): one GeoJSON
 * FeatureCollection for the reference and one per product, each feature a
 * cell (a Point, a MultiPoint of several cells, or an outline, whose
 * position is the centre of its bounding box, the centre the matcher uses)
 * with its class in the properties key the plan names
 * (`detection.cellClasses.property`, for example `classification.name`) and,
 * for a product, its score in `properties.score` or `measurements`.
 *
 * Coordinates are level-0 pixels of the slide, origin at the top-left
 * corner, y down, read by the shared GeoJSON reader (`geometry/geojson.ts`).
 * One file covers the whole study, so every feature names its slide in
 * `properties.slide_id` (or `slide`, `slideId`), with the pseudonymous slide
 * ids of the slide list; those are replaced by the same salted pseudonyms at
 * once and never kept.
 *
 * A cell with no class, or a class value the plan lists for no class, refuses
 * the file, by feature, naming the plan's properties key and never the value.
 * Messages name the file by its role, never by its name, and no slide id.
 * Pure apart from Web Crypto: no DOM, no storage, no network.
 */
import { isGeoJson, readGeoJson } from '../../geometry/geojson';
import { issueText } from '../../geometry/issues';
import { shapeBox } from '../../geometry/shapes';
import { classOfValue, readClassProperty, type CellClassPlan } from '../../plan/cell-classes';
import { fingerprintFile, type FileFingerprint } from '../../plan/fingerprint';
import { idProblem, problemWords, slidePseudonym } from './ids';
import { rowList, SlideImportError, type PickedTable } from './table';

/** One cell as read: its position in level-0 pixels, its class value as the file writes it, and its score. */
export interface CellPoint {
  /** Unique in the file: the feature's 1-based number, and the point's within a MultiPoint. */
  id: string;
  x: number;
  y: number;
  label: string;
  score?: number;
}

export interface ParsedCellPoints {
  file: FileFingerprint;
  /** A plan product id, or null for the reference. */
  productId: string | null;
  /** The cells per slide pseudonym, in file order. */
  cells: Map<string, CellPoint[]>;
}

const SLIDE_PROPS = ['slide_id', 'slideId', 'slide'];

/** "feature 3", "features 3, 7 and 9". */
const features = (rows: readonly number[]) => `feature${rows.length > 1 ? 's' : ''} ${rowList(rows).replace(/^rows? /, '')}`;

/** The level-0 frame of no particular slide: the reader checks shapes, and each feature's slide comes from its properties. */
const ANY_SLIDE = { slideKey: 'slide', dims: [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] as const, mppX: 1, mppY: 1, mppSource: 'file' as const, format: 'geojson' };

/**
 * Read the cell points of the reference (`productId` null) or of a product,
 * with the class key and values of the plan's `detection.cellClasses`.
 */
export async function parseCellPoints(file: PickedTable, salt: string, productId: string | null, classes: Pick<CellClassPlan, 'property' | 'values'>): Promise<ParsedCellPoints> {
  const what = productId === null ? 'Reference cells' : 'Cell file';
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(file.bytes).replace(/^\uFEFF/, ''));
  } catch {
    throw new SlideImportError(`${what}: the file is not valid JSON. Export it again as GeoJSON.`);
  }
  if (!isGeoJson(raw)) throw new SlideImportError(`${what}: the file is not a GeoJSON FeatureCollection. Export it again as GeoJSON.`);
  const list = (Array.isArray(raw) ? raw : (raw as { features: unknown[] }).features) as unknown[];

  // Each feature's slide and class, from its properties.
  const noSlide: number[] = [];
  const refusedId: number[] = [];
  const noClass: number[] = [];
  const otherClass: number[] = [];
  let problem: ReturnType<typeof idProblem> = null;
  const ids: (string | null)[] = [];
  const labels: (string | null)[] = [];
  list.forEach((f, i) => {
    const props = (f && typeof f === 'object' ? (f as { properties?: unknown }).properties : null) as Record<string, unknown> | null;
    const v = props ? SLIDE_PROPS.map((k) => props[k]).find((x) => typeof x === 'string' || typeof x === 'number') : undefined;
    const id = v === undefined ? '' : String(v).trim();
    if (id === '') noSlide.push(i + 1);
    else {
      const p = idProblem(id);
      if (p) {
        refusedId.push(i + 1);
        problem ??= p;
      }
    }
    ids.push(id === '' ? null : id);
    const c = readClassProperty(props, classes.property);
    const label = typeof c === 'string' || typeof c === 'number' ? String(c) : null;
    if (label === null || label.trim() === '') noClass.push(i + 1);
    else if (classOfValue(classes, label) === null) otherClass.push(i + 1);
    labels.push(label);
  });
  if (refusedId.length > 0) {
    throw new SlideImportError(`${what}: the slide id of ${features(refusedId)}: this looks like ${problemWords(problem!)}. Use the pseudonymous slide ids of the slide list. Nothing from this file was kept.`);
  }
  if (noSlide.length > 0) {
    throw new SlideImportError(`${what}: ${features(noSlide)} name${noSlide.length > 1 ? '' : 's'} no slide. Give each feature its slide in properties.slide_id. Nothing from this file was kept.`);
  }
  const key = `properties.${classes.property}`;
  if (noClass.length > 0 || otherClass.length > 0) {
    const parts = [
      ...(noClass.length > 0 ? [`${features(noClass)} ${noClass.length > 1 ? 'have' : 'has'} no class in ${key}`] : []),
      ...(otherClass.length > 0 ? [`the class of ${features(otherClass)} is not one the plan lists for positive, negative or excluded cells`] : []),
    ];
    throw new SlideImportError(`${what}: ${parts.join('; ')}. Correct the file, or amend the plan’s cell classes. Nothing from this file was kept.`);
  }
  const slideOf = await Promise.all(ids.map((id) => slidePseudonym(salt, 'slide', id!)));

  let read;
  try {
    read = await readGeoJson(raw, {
      file: what,
      fileName: 'cells.geojson',
      slide: ANY_SLIDE,
      pseudonymise: async () => '',
      product: productId === null ? 'reference' : 'product',
      version: '',
      fileSha256: '0'.repeat(64),
      plan: { polygons: 'refuse' },
    });
  } catch (e) {
    throw new SlideImportError(`${what}: ${(e as Error).message} Nothing from this file was kept.`);
  }
  const errors = read.issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    const shown = errors.slice(0, 3).map((i) => issueText(i).replace(new RegExp(`^${what}[,:]?\\s*`), ''));
    throw new SlideImportError(`${what}: ${shown.join(' ')}${errors.length > 3 ? ` And ${errors.length - 3} more.` : ''} Nothing from this file was kept.`);
  }
  if (productId === null && read.findings.some((f) => f.finding.score !== undefined)) {
    throw new SlideImportError(`${what}: the reference’s cells have scores. Reference cells are not scored; leave the score out.`);
  }

  const cells = new Map<string, CellPoint[]>();
  const count = new Map<number, number>();
  for (const { finding: f } of read.findings) {
    const i = f.source.index;
    const s = f.shape;
    let x: number;
    let y: number;
    if (s.kind === 'point') ({ x, y } = s);
    else {
      const b = shapeBox(s)!;
      x = (b.x0 + b.x1) / 2;
      y = (b.y0 + b.y1) / 2;
    }
    const k = (count.get(i) ?? 0) + 1;
    count.set(i, k);
    const slide = slideOf[i]!;
    const cell: CellPoint = { id: `${i + 1}.${k}`, x, y, label: labels[i]!.normalize('NFC').trim(), ...(f.score !== undefined ? { score: f.score } : {}) };
    const onSlide = cells.get(slide);
    if (onSlide) onSlide.push(cell);
    else cells.set(slide, [cell]);
  }
  const fp = await fingerprintFile({
    role: productId === null ? 'reference-cells' : 'output-cells',
    productId,
    format: 'json',
    file: new Blob([file.bytes as Uint8Array<ArrayBuffer>]),
  });
  return { file: fp, productId, cells };
}
