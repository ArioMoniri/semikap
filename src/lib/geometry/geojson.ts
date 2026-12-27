/**
 * GeoJSON annotation files, as QuPath and other pathology tools write them
 * (#258, decision 3, slice G1). Coordinates are level-0 pixels of the slide
 * (or pixels of the image), origin at the top-left corner, y down: the
 * canonical frame, so nothing is shifted.
 *
 * - A FeatureCollection, or a bare list of Features (older QuPath).
 * - Point → a point. MultiPoint (a QuPath points annotation) → one point
 *   finding per point. Polygon → a polygon (ring 0 outer, then holes), or a
 *   box when it is an axis-aligned rectangle. MultiPolygon → one finding per
 *   part. Other geometries are refused, by feature.
 * - Rings must be closed (last corner = first), as GeoJSON requires; the
 *   closing corner is dropped. An unclosed ring is repaired or refused by
 *   the plan's polygon rule (decision 3, error 12).
 * - Class from `properties.classification.name` (or a plain string);
 *   score from `properties.score`, or from `properties.measurements`
 *   ("score", "probability", "Detection probability"), as an object or
 *   QuPath's list of {name, value}.
 *
 * The image is the slide ({@link SlideContext}) for pathology. For an image
 * file, the FeatureCollection names it with foreign members next to
 * "features": `exam_id`, `image`, `image_width`, `image_height` (the
 * columns of a TAMIAS box file); without `exam_id` the file name, without
 * its extension, is the exam id (used in memory only, as for slides).
 */
import { GeometryImportError, type GeometryIssue } from './issues';
import { errorRows, field, fileStem, num, type GeometryImport, type ReaderOptions, type SlideContext } from './reader';
import { ringAsBox } from './shapes';
import { slideImage } from './tamias';
import type { Finding, ImageRef, Shape } from './types';
import { refuseUnverifiedSlide, validateFindings, type ImportedFinding } from './validate';

export interface GeoJsonOptions extends ReaderOptions {
  /** The file's name: its stem is the exam id when the file does not name one. Never kept. */
  fileName: string;
  /** For pathology: the slide the features are on. */
  slide?: SlideContext;
}

export interface GeoJsonImport extends GeometryImport {
  format: 'geojson';
}

/** Is this parsed JSON GeoJSON (a FeatureCollection or a list of Features)? */
export function isGeoJson(raw: unknown): boolean {
  if (Array.isArray(raw)) return raw.length > 0 && raw.every((f) => f && typeof f === 'object' && (f as { type?: unknown }).type === 'Feature');
  return !!raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'FeatureCollection';
}

const SCORE_NAMES = ['score', 'probability', 'detection probability', 'confidence'];

function scoreOf(props: Record<string, unknown>): { value: unknown; name: string } | undefined {
  const direct = field(props, 'score');
  if (direct) return direct;
  const m = props['measurements'];
  if (Array.isArray(m)) {
    for (const n of SCORE_NAMES) {
      const hit = m.find((x) => x && typeof x === 'object' && String((x as { name?: unknown }).name).toLowerCase() === n);
      if (hit) return { value: (hit as { value?: unknown }).value, name: `measurements.${n}` };
    }
  } else if (m && typeof m === 'object') {
    const f = field(m as Record<string, unknown>, ...SCORE_NAMES);
    if (f) return { value: f.value, name: `measurements.${f.name}` };
  }
  return undefined;
}

function labelOf(props: Record<string, unknown>): string | undefined {
  const c = props['classification'];
  if (typeof c === 'string') return c;
  if (c && typeof c === 'object' && typeof (c as { name?: unknown }).name === 'string') return (c as { name: string }).name;
  const n = field(props, 'label', 'class');
  return n ? String(n.value) : undefined;
}

/** Read a parsed GeoJSON file. Throws a GeometryImportError for a whole-file problem. */
export async function readGeoJson(raw: unknown, o: GeoJsonOptions): Promise<GeoJsonImport> {
  const file = o.file;
  const features = (Array.isArray(raw) ? raw : ((raw as { features?: unknown })?.features ?? [])) as unknown[];
  if (!Array.isArray(features)) {
    throw new GeometryImportError({ code: 'polygon-invalid', severity: 'error', file, field: 'features', message: 'the FeatureCollection has no "features" list.', fix: 'Export the annotations again as GeoJSON.' });
  }
  const top = (!Array.isArray(raw) && raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  let image: ImageRef;
  let examId: string;
  if (o.slide) {
    refuseUnverifiedSlide(o.slide.format, file);
    image = slideImage(o.slide);
    examId = o.slide.slideKey;
  } else {
    const w = num(field(top, 'image_width')?.value);
    const h = num(field(top, 'image_height')?.value);
    const name = field(top, 'image', 'image_id');
    if (w === undefined || h === undefined || !(w > 0 && h > 0)) {
      throw new GeometryImportError({
        code: 'image-not-found',
        severity: 'error',
        file,
        field: 'image_width',
        message: 'the file does not say which image it is drawn on, or its size.',
        fix: 'Add "image", "image_width" and "image_height" next to "features" (and "exam_id" unless the file is named after the exam).',
      });
    }
    examId = String(field(top, 'exam_id', 'examId', 'case_id')?.value ?? fileStem(o.fileName)).trim().normalize('NFC');
    image = { kind: 'image-file', imageKey: await o.pseudonymise('image', name ? String(name.value) : `${examId}\u0000image`), dims: [w, h] };
  }
  const caseKey = o.slide ? examId : await o.pseudonymise('case', examId);

  const issues: GeometryIssue[] = [];
  const err = (row: number, code: GeometryIssue['code'], message: string, fix: string, f?: string) =>
    issues.push({ code, severity: 'error', file, row, place: 'feature', ...(f ? { field: f } : {}), message, fix });
  const found: ImportedFinding[] = [];
  const rule = o.plan?.polygons ?? 'refuse';
  for (const [i, f0] of features.entries()) {
    const row = i + 1;
    const f = (f0 && typeof f0 === 'object' ? f0 : {}) as { id?: unknown; geometry?: { type?: unknown; coordinates?: unknown }; properties?: unknown };
    const props = (f.properties && typeof f.properties === 'object' ? f.properties : {}) as Record<string, unknown>;
    const g = f.geometry ?? {};
    const sF = scoreOf(props);
    const score = sF === undefined ? undefined : num(sF.value);
    if (sF !== undefined && (score === undefined || !Number.isFinite(score))) {
      err(row, 'not-a-number', 'not a number: the score.', 'Write scores as plain numbers, such as 0.82.', sF.name);
      continue;
    }
    const label = labelOf(props);
    const pt = (c: unknown): [number, number] | null => (Array.isArray(c) && c.length >= 2 && c.slice(0, 2).every((v) => typeof v === 'number' && Number.isFinite(v)) ? [c[0], c[1]] : null);
    const shapes: Shape[] = [];
    const coords = g.coordinates;
    const polygonOf = (rings: unknown, part: string): Shape | null => {
      if (!Array.isArray(rings) || rings.length === 0) {
        err(row, 'polygon-invalid', `polygon is invalid: ${part}has no rings.`, 'Redraw the outline.', 'geometry.coordinates');
        return null;
      }
      const flat: Float32Array[] = [];
      for (const [k, r] of rings.entries()) {
        const pts = Array.isArray(r) ? r.map(pt) : [];
        if (pts.length === 0 || pts.some((p) => p === null)) {
          err(row, 'not-a-number', `not a number: a corner of ${part}${k === 0 ? 'the outer ring' : `hole ${k}`}.`, 'Write coordinates as plain numbers.', 'geometry.coordinates');
          return null;
        }
        const first = pts[0]!;
        const last = pts[pts.length - 1]!;
        const closed = pts.length > 1 && first[0] === last[0] && first[1] === last[1];
        if (!closed) {
          if (rule === 'refuse') {
            err(row, 'polygon-invalid', `polygon is invalid: ${part}${k === 0 ? 'the outer ring' : `hole ${k}`} is not closed.`, 'Close the ring (last corner = first), or let the plan repair unclosed rings.', 'geometry.coordinates');
            return null;
          }
          issues.push({ code: 'polygon-invalid', severity: 'warning', file, row, place: 'feature', field: 'geometry.coordinates', message: `polygon is invalid: ${part}${k === 0 ? 'the outer ring' : `hole ${k}`} is not closed. It was closed by the plan’s rule.`, fix: 'Counted; nothing was dropped.' });
        }
        const open = closed ? pts.slice(0, -1) : pts;
        flat.push(new Float32Array(open.flatMap((p) => p!)));
      }
      const box = flat.length === 1 ? ringAsBox(flat[0]!) : null;
      return box ?? { kind: 'polygon', rings: flat };
    };
    switch (g.type) {
      case 'Point': {
        const p = pt(coords);
        if (!p) err(row, 'not-a-number', 'not a number: the point.', 'Write coordinates as plain numbers.', 'geometry.coordinates');
        else shapes.push({ kind: 'point', x: p[0], y: p[1] });
        break;
      }
      case 'MultiPoint': {
        const ps = Array.isArray(coords) ? coords.map(pt) : [null];
        if (ps.some((p) => p === null)) err(row, 'not-a-number', 'not a number: a point.', 'Write coordinates as plain numbers.', 'geometry.coordinates');
        else for (const p of ps) shapes.push({ kind: 'point', x: p![0], y: p![1] });
        break;
      }
      case 'Polygon': {
        const s = polygonOf(coords, '');
        if (s) shapes.push(s);
        break;
      }
      case 'MultiPolygon': {
        const parts = Array.isArray(coords) ? coords : [];
        const got = parts.map((p, k) => polygonOf(p, `part ${k + 1}, `));
        if (parts.length === 0) err(row, 'polygon-invalid', 'polygon is invalid: the MultiPolygon has no parts.', 'Redraw the outline.', 'geometry.coordinates');
        else if (got.every((s) => s)) shapes.push(...(got as Shape[]));
        break;
      }
      default:
        err(row, 'polygon-invalid', `polygon is invalid: a ${typeof g.type === 'string' ? g.type : 'feature with no geometry'} is not a point or a region.`, 'Export points and areas only (lines are not used).', 'geometry.type');
    }
    shapes.forEach((shape, k) => {
      const finding: Finding = {
        id: `${o.fileSha256.slice(0, 16)}:${row}${shapes.length > 1 ? `.${k + 1}` : ''}`,
        image,
        shape,
        ...(label !== undefined ? { label } : {}),
        ...(score !== undefined ? { score } : {}),
        product: o.product,
        version: o.version,
        source: { format: 'geojson', fileSha256: o.fileSha256, index: i },
      };
      found.push({ finding, row, caseKey, ...(f.id !== undefined && k === 0 ? { sourceId: String(f.id) } : {}) });
    });
  }
  const v = validateFindings(found, { ...o, place: 'feature' });
  const all = [...issues, ...v.issues];
  return { format: 'geojson', findings: v.findings, issues: all, rows: features.length, refusedRows: errorRows(all), blankIds: [] };
}
