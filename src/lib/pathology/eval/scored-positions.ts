/**
 * Where a scored pathology study was scored (#288 E6): the locked scoring
 * region of each slide, and the positions the reference or a product scored
 * (cells, points, outlines or tiles), so the results can check that scoring
 * stayed inside the region the plan locked.
 *
 * Both are GeoJSON FeatureCollections, as QuPath and other tools write them,
 * read by the shared GeoJSON reader (`geometry/geojson.ts`): coordinates are
 * level-0 pixels of the slide, origin at the top-left corner, y down. Unlike
 * a one-slide QuPath export, one file covers the whole study, so every
 * feature names its slide in `properties.slide_id` (or `slide`, `slideId`),
 * with the pseudonymous slide ids of the slide list; those are replaced by
 * the same salted pseudonyms at once and never kept.
 *
 * - The scoring region file is the annotation file the plan locks by its
 *   SHA-256 (`scoring.region.annotationSha256`). Its features whose class
 *   (`properties.classification.name`, or `label`) is the plan's region label
 *   are the region, as polygons or boxes; a slide's region is the union of
 *   its features (a MultiPolygon is one feature with several parts). Features
 *   of other classes are counted and not used.
 * - A positions file holds the points or shapes that were scored. A shape's
 *   position is the centre of its bounding box, the centre the matcher uses.
 *
 * Messages name the file by its role, never by its name, and no slide id.
 * Pure apart from Web Crypto: no DOM, no storage, no network.
 */
import { readGeoJson, isGeoJson } from '../../geometry/geojson';
import { issueText } from '../../geometry/issues';
import { shapeBox } from '../../geometry/shapes';
import type { Point2D, Polygon, Shape } from '../../geometry/types';
import { fingerprintFile, type FileFingerprint } from '../../plan/fingerprint';
import type { ScoringRegion } from '../../plan/scoring';
import { idProblem, problemWords, slidePseudonym } from './ids';
import { rowList, SlideImportError, type PickedTable } from './table';

/** The locked scoring region of each slide that has one. */
export interface ParsedScoringRegion {
  file: FileFingerprint;
  /** The plan's region label the file was read for. */
  label: string;
  /** Region polygons per slide pseudonym (outer ring, then holes). */
  regions: Map<string, Polygon[]>;
  /** Features of another class, not used. */
  otherFeatures: number;
}

/** The positions one reader or product scored, per slide. */
export interface ParsedScoredPositions {
  file: FileFingerprint;
  /** A plan product id, or null for the reference. */
  productId: string | null;
  positions: Map<string, Point2D[]>;
}

const SLIDE_PROPS = ['slide_id', 'slideId', 'slide'];

const ROLE_WORDS = { region: 'Scoring region file', reference: 'Reference positions', output: 'Positions file' } as const;
type Role = keyof typeof ROLE_WORDS;

/** The level-0 frame of no particular slide: the reader checks shapes, and each feature's slide comes from its properties. */
const ANY_SLIDE = { slideKey: 'slide', dims: [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] as const, mppX: 1, mppY: 1, mppSource: 'file' as const, format: 'geojson' };

/** "feature 3", "features 3, 7 and 9". */
const features = (rows: readonly number[]) => `feature${rows.length > 1 ? 's' : ''} ${rowList(rows).replace(/^rows? /, '')}`;

/** Each feature's slide pseudonym and the shapes read, by feature index (0-based). */
async function readFeatures(file: PickedTable, salt: string, role: Role): Promise<{ slideOf: string[]; shapes: { index: number; shape: Shape; label: string | undefined }[] }> {
  const what = ROLE_WORDS[role];
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(file.bytes).replace(/^\uFEFF/, ''));
  } catch {
    throw new SlideImportError(`${what}: the file is not valid JSON. Export it again as GeoJSON.`);
  }
  if (!isGeoJson(raw)) throw new SlideImportError(`${what}: the file is not a GeoJSON FeatureCollection. Export it again as GeoJSON.`);
  const list = (Array.isArray(raw) ? raw : (raw as { features: unknown[] }).features) as unknown[];

  // Each feature's slide, by its pseudonym.
  const noSlide: number[] = [];
  const refused: number[] = [];
  let problem: ReturnType<typeof idProblem> = null;
  const ids: (string | null)[] = list.map((f, i) => {
    const props = (f && typeof f === 'object' ? (f as { properties?: unknown }).properties : null) as Record<string, unknown> | null;
    const v = props ? SLIDE_PROPS.map((k) => props[k]).find((x) => typeof x === 'string' || typeof x === 'number') : undefined;
    const id = v === undefined ? '' : String(v).trim();
    if (id === '') {
      noSlide.push(i + 1);
      return null;
    }
    const p = idProblem(id);
    if (p) {
      refused.push(i + 1);
      problem ??= p;
    }
    return id;
  });
  if (refused.length > 0) {
    throw new SlideImportError(`${what}: the slide id of ${features(refused)}: this looks like ${problemWords(problem!)}. Use the pseudonymous slide ids of the slide list. Nothing from this file was kept.`);
  }
  if (noSlide.length > 0) {
    throw new SlideImportError(`${what}: ${features(noSlide)} name${noSlide.length > 1 ? '' : 's'} no slide. Give each feature its slide in properties.slide_id. Nothing from this file was kept.`);
  }
  const slideOf = await Promise.all(ids.map((id) => slidePseudonym(salt, 'slide', id!)));

  // The shapes, through the shared reader (one frame for all: only the shapes are kept).
  let read;
  try {
    read = await readGeoJson(raw, {
      file: what,
      fileName: 'positions.geojson',
      slide: ANY_SLIDE,
      pseudonymise: async () => '',
      product: role === 'output' ? 'product' : 'reference',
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
  return {
    slideOf,
    shapes: read.findings.map((f) => ({ index: f.finding.source.index, shape: f.finding.shape, label: f.finding.label })),
  };
}

const labelKey = (s: string) => s.normalize('NFC').trim().toLowerCase();

/**
 * Read the locked scoring region file: the features of the plan's region
 * label, per slide. `region` must be an annotated region.
 */
export async function parseScoringRegion(file: PickedTable, salt: string, region: ScoringRegion): Promise<ParsedScoringRegion> {
  if (region.source !== 'annotated-region' || region.label === null) throw new SlideImportError('Scoring region file: the plan scores the whole slide, so it has no region file.');
  const { slideOf, shapes } = await readFeatures(file, salt, 'region');
  const want = labelKey(region.label);
  const regions = new Map<string, Polygon[]>();
  const points: number[] = [];
  let other = 0;
  for (const s of shapes) {
    if (s.label === undefined || labelKey(s.label) !== want) {
      other++;
      continue;
    }
    const sh = s.shape;
    let poly: Polygon | null = null;
    if (sh.kind === 'polygon') poly = sh;
    else if (sh.kind === 'box2d') poly = { kind: 'polygon', rings: [new Float32Array([sh.x0, sh.y0, sh.x1, sh.y0, sh.x1, sh.y1, sh.x0, sh.y1])] };
    if (!poly) {
      points.push(s.index + 1);
      continue;
    }
    const k = slideOf[s.index]!;
    regions.set(k, [...(regions.get(k) ?? []), poly]);
  }
  if (points.length > 0) {
    throw new SlideImportError(`Scoring region file: ${features(points)} of the region “${region.label}” ${points.length > 1 ? 'are points' : 'is a point'}, not an area. Nothing from this file was kept.`);
  }
  const fp = await fingerprintFile({ role: 'scoring-region', productId: null, format: 'json', file: new Blob([file.bytes as Uint8Array<ArrayBuffer>]) });
  return { file: fp, label: region.label, regions, otherFeatures: other };
}

/**
 * Read a positions file of the reference (`productId` null) or of a product:
 * the position of each scored item per slide.
 */
export async function parseScoredPositions(file: PickedTable, salt: string, productId: string | null): Promise<ParsedScoredPositions> {
  const { slideOf, shapes } = await readFeatures(file, salt, productId === null ? 'reference' : 'output');
  const positions = new Map<string, Point2D[]>();
  for (const s of shapes) {
    const sh = s.shape;
    let p: Point2D | null = null;
    if (sh.kind === 'point') p = sh;
    else {
      const b = shapeBox(sh);
      if (b) p = { kind: 'point', x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    }
    if (!p) continue;
    const k = slideOf[s.index]!;
    positions.set(k, [...(positions.get(k) ?? []), p]);
  }
  const fp = await fingerprintFile({
    role: productId === null ? 'reference-positions' : 'output-positions',
    productId,
    format: 'json',
    file: new Blob([file.bytes as Uint8Array<ArrayBuffer>]),
  });
  return { file: fp, productId, positions };
}
