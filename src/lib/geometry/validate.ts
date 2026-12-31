/**
 * The validator every importer and every TAMIAS decoder goes through (#258,
 * decision 3, slice G1). It checks findings already in the canonical frame
 * against what the study knows (its images, series geometry and plan) and
 * gives decision 3's errors with the file, row and field.
 *
 * What it does with each problem:
 * - an error refuses that finding (it is not returned), or the whole file
 *   when the issue has no row;
 * - a box up to 1 px beyond the image is clipped to it and counted as a
 *   warning; more than 1 px beyond is an error (decision 3, error 4);
 * - a reference drawn twice (same image and class, IoU > 0.9) keeps the
 *   first and drops the second with a warning (error 14);
 * - an unclosed or repeated-vertex polygon ring is repaired when the plan's
 *   rule says so, and counted; otherwise refused. A ring that crosses itself
 *   or has fewer than 3 vertices is always refused. Nothing is dropped
 *   silently (error 12).
 */
import { isPlausibleMpp } from '../../types/pathology';
import { GeometryImportError, placesWord, type GeometryIssue, type IssueCode, type PlaceWord } from './issues';
import { boxIou, selfIntersection, shapeBox } from './shapes';
import type { Affine4x4, Finding, ImageRef, Shape, ToleranceUnit } from './types';

/** A finding as an importer read it, with where it came from. */
export interface ImportedFinding {
  finding: Finding;
  /** Row, box, annotation or feature number (1-based), as messages give it. */
  row: number;
  /** The exam or slide the finding belongs to: a pseudonymous key. */
  caseKey: string;
  /** The id the file gave the finding (COCO annotation id, GeoJSON feature id), checked for duplicates. */
  sourceId?: string;
}

/** An image the study knows, by its key (see {@link imageKey}). */
export interface KnownImage {
  dims?: readonly [number, number];
  /** The slide's format, for pathology: SCN and CZI frames are not verified yet (error 10). */
  format?: string;
  /** The slide's µm per pixel as the study recorded it. */
  mpp?: { x: number; y: number };
}

/** A series whose geometry is loaded, by its key. */
export interface KnownSeries {
  affineIjkToLps: Affine4x4;
  dims: readonly [number, number, number];
  frameOfReferenceUid?: string;
}

/** What polygons whose rings are unclosed or repeat a vertex become. */
export type PolygonRule = 'refuse' | 'repair';

export interface ValidateContext {
  /** The file as the screen names it. */
  file: string;
  place?: PlaceWord;
  /** The study's images. When given, a finding on another image is error 2, and image sizes are compared (15). */
  images?: ReadonlyMap<string, KnownImage>;
  /** Series geometry loaded. 3D findings need theirs (11). */
  series?: ReadonlyMap<string, KnownSeries>;
  plan?: {
    /** The plan's class map. When given, other labels are error 13. */
    classes?: readonly string[];
    /** The mpp the plan locked; a slide that differs by more than 1 % blocks the lock (9). */
    mpp?: { x: number; y: number };
    /** The tolerance's unit. With µm, a slide with no plausible mpp is an error, otherwise a warning (8). */
    toleranceUnit?: ToleranceUnit;
    polygons?: PolygonRule;
  };
  /** Reference findings: a box drawn twice is de-duplicated (14). */
  reference?: boolean;
}

/**
 * Slide formats whose level-0 frame is not verified against OpenSlide (decision 3, PR B5).
 * MRXS is verified: on a real slide (CMU-1, CC0) TAMIAS's level 0 has OpenSlide's size and the
 * same pixels at the same coordinates (tests/pathology.slide-frame.test.ts). SCN is not: TAMIAS's
 * level 0 is the slide's first image, OpenSlide's the whole slide around it, offset by the
 * image's position (10778, 35096 px on Leica-1), and the program that drew an annotation may use
 * either. CZI is not checked against a reader with JPEG XR yet.
 */
const UNVERIFIED_SLIDE_FORMATS: ReadonlySet<string> = new Set(['scn', 'czi']);

/** Refuse an annotation file for a slide whose format's frame is not verified (decision 3, error 10). */
export function refuseUnverifiedSlide(format: string, file: string): void {
  if (!UNVERIFIED_SLIDE_FORMATS.has(format.toLowerCase())) return;
  throw new GeometryImportError({
    code: 'frame-not-verified',
    severity: 'error',
    file,
    message: `the frame is not verified for this slide format (${format.toUpperCase()}): its level-0 pixels may not line up with the program that drew the annotations.`,
    fix: FIX.frame,
  });
}

/** The key an image is known by: its pseudonymous key or UID (with the frame of a multi-frame instance). */
export function imageKey(r: ImageRef): string {
  switch (r.kind) {
    case 'dicom-instance':
      return r.frame !== undefined ? `${r.sopInstanceUid}#${r.frame}` : r.sopInstanceUid;
    case 'dicom-series':
      return r.seriesInstanceUid;
    case 'image-file':
      return r.imageKey;
    case 'slide-level0':
      return r.slideKey;
  }
}

/** Width and height of the image a finding is drawn on, if known. */
function imageDims(r: ImageRef, known?: KnownImage): readonly [number, number] | undefined {
  if (r.kind === 'image-file' || r.kind === 'slide-level0') return r.dims;
  if (r.kind === 'dicom-series') return [r.dims[0], r.dims[1]];
  return known?.dims;
}

const FIX = {
  imageNotFound: 'Check the image is one of this study’s cases, or add it to the case list.',
  boxSize: 'Each box needs x1 > x0 and y1 > y0 (or w and h above 0).',
  outside: 'Check the image size and the frame (px or normalized, xyxy or xywh).',
  nan: 'Write coordinates and scores as plain numbers, such as 12.5.',
  mpp: 'Enter the slide’s µm per pixel in the slide list, or use a pixel tolerance.',
  mppPlan: 'Check this is the slide the plan was written for, or amend the plan.',
  frame: 'Export the annotations from a TIFF, SVS or NDPI copy of the slide, or wait for a TAMIAS version that verifies this format.',
  series: 'Open the series in the viewer first, so its geometry is loaded, then import again.',
  forUid: 'Check the annotations were drawn on this series.',
  polygon: 'Fix the outline in the drawing program, or let the plan repair unclosed rings.',
  polygonRefused: 'Redraw the outline so it does not cross itself and has at least 3 corners.',
  klass: 'Map this class to one of the plan’s classes, or add it to the plan.',
  dupId: 'Give each annotation its own id.',
  drawnTwice: 'The second copy was not used.',
  sizeMismatch: 'Check the annotations belong to this image, or that the image was not resized.',
  mixedDims: 'Put 2D and 3D boxes in separate files.',
  mixedScores: 'Give every box a score, or none: an unscored box would otherwise rank as score 1.',
} as const;

function shapeNumbers(s: Shape): number[] {
  switch (s.kind) {
    case 'box2d':
      return [s.x0, s.y0, s.x1, s.y1];
    case 'box3d':
      return [s.i0, s.j0, s.k0, s.i1, s.j1, s.k1];
    case 'point':
      return [s.x, s.y];
    case 'point3d':
      return [s.i, s.j, s.k];
    case 'polygon':
      return s.rings.flatMap((r) => [...r]);
    case 'mask':
      return [s.bbox.x0, s.bbox.y0, s.bbox.x1, s.bbox.y1];
  }
}

const is3d = (s: Shape) => s.kind === 'box3d' || s.kind === 'point3d';

/** Ratio of two mpps' largest relative difference. */
const mppDiff = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.max(Math.abs(a.x - b.x) / b.x, Math.abs(a.y - b.y) / b.y);

/** Repair a polygon's rings by the plan's rule: drop repeated vertices. Returns the repaired rings and the problem, if any. */
function checkRings(rings: Float32Array[], rule: PolygonRule): { rings: Float32Array[]; problem?: string; refused: boolean } {
  let problem: string | undefined;
  const out: Float32Array[] = [];
  for (const [k, r] of rings.entries()) {
    const pts: number[] = [];
    let repeated = false;
    for (let i = 0; i < r.length; i += 2) {
      const n = pts.length;
      if (n >= 2 && pts[n - 2] === r[i] && pts[n - 1] === r[i + 1]) repeated = true;
      else pts.push(r[i]!, r[i + 1]!);
    }
    if (pts.length >= 4 && pts[0] === pts[pts.length - 2] && pts[1] === pts[pts.length - 1]) {
      pts.length -= 2;
      repeated = true;
    }
    const which = k === 0 ? 'the outer ring' : `hole ${k}`;
    if (pts.length < 6) return { rings, refused: true, problem: `polygon is invalid: ${which} has fewer than 3 corners.` };
    const cross = selfIntersection(pts);
    if (cross) return { rings, refused: true, problem: `polygon is invalid: ${which} crosses itself near corner ${cross}.` };
    if (repeated) {
      problem ??= `polygon is invalid: ${which} repeats a corner.`;
      if (rule === 'refuse') return { rings, refused: true, problem };
    }
    out.push(new Float32Array(pts));
  }
  return { rings: out, refused: false, ...(problem ? { problem } : {}) };
}

/**
 * Check findings against the study. Returns the findings that can be used
 * (clipped, repaired or de-duplicated as above) and every issue. Throws a
 * {@link GeometryImportError} for a problem that refuses the whole file
 * (mixed 2D and 3D, mixed scored and unscored, a slide format whose frame
 * is not verified).
 */
export function validateFindings(found: readonly ImportedFinding[], ctx: ValidateContext): { findings: ImportedFinding[]; issues: GeometryIssue[] } {
  const issues: GeometryIssue[] = [];
  const place = ctx.place ?? 'row';
  const at = (code: IssueCode, row: number | undefined, message: string, fix: string, field?: string, severity: GeometryIssue['severity'] = 'error'): GeometryIssue => ({
    code,
    severity,
    file: ctx.file,
    ...(row !== undefined ? { row, place } : {}),
    ...(field ? { field } : {}),
    message,
    fix,
  });
  const refuseFile = (i: GeometryIssue): never => {
    throw new GeometryImportError(i);
  };

  // Whole-file checks (decision 3, errors 6 and 10).
  const rowsOf = (fs: readonly ImportedFinding[]) => {
    const rows = [...new Set(fs.map((f) => f.row))];
    return `${rows.slice(0, 8).join(', ')}${rows.length > 8 ? ' and more' : ''}`;
  };
  const d3 = found.filter((f) => is3d(f.finding.shape));
  if (d3.length > 0 && d3.length < found.length) {
    const minority = d3.length <= found.length / 2 ? d3 : found.filter((f) => !is3d(f.finding.shape));
    refuseFile(at('mixed-dims', undefined, `mixed 2D and 3D boxes in one file (${placesWord(place)} ${rowsOf(minority)} differ from the rest).`, FIX.mixedDims));
  }
  const scored = found.filter((f) => f.finding.score !== undefined);
  if (scored.length > 0 && scored.length < found.length) {
    const unscored = found.filter((f) => f.finding.score === undefined);
    refuseFile(at('mixed-scores', undefined, `mixed scored and unscored boxes: ${unscored.length} of ${found.length} have no score (${placesWord(place)} ${rowsOf(unscored)}).`, FIX.mixedScores));
  }
  for (const f of found) {
    const format = ctx.images?.get(imageKey(f.finding.image))?.format;
    if (format) refuseUnverifiedSlide(format, ctx.file);
  }

  const kept: ImportedFinding[] = [];
  const seenIds = new Map<string, number>();
  const dimsSeen = new Map<string, { dims: readonly [number, number]; row: number }>();
  const mppChecked = new Set<string>();
  for (const f of found) {
    const { finding, row } = f;
    const s = finding.shape;
    const key = imageKey(finding.image);
    const known = ctx.images?.get(key);

    // 7: numbers.
    if (shapeNumbers(s).some((v) => !Number.isFinite(v))) {
      issues.push(at('not-a-number', row, 'a coordinate is not a number or is not finite.', FIX.nan));
      continue;
    }
    if (finding.score !== undefined && !Number.isFinite(finding.score)) {
      issues.push(at('not-a-number', row, 'the score is not a number or is not finite.', FIX.nan, 'score'));
      continue;
    }
    // 14: ids.
    for (const id of [finding.id, ...(f.sourceId !== undefined ? [`source:${f.sourceId}`] : [])]) {
      const first = seenIds.get(id);
      if (first !== undefined) issues.push(at('duplicate-id', row, `duplicate finding id: ${place} ${first} has the same id.`, FIX.dupId, 'id'));
      else seenIds.set(id, row);
    }
    if (issues.some((i) => i.row === row && i.code === 'duplicate-id')) continue;
    // 2: image.
    if (ctx.images && !known) {
      issues.push(at('image-not-found', row, `image not found: ${key} is not one of this study’s cases.`, FIX.imageNotFound));
      continue;
    }
    // 15: image size.
    const dims = imageDims(finding.image, known);
    if (known?.dims && dims && (dims[0] !== known.dims[0] || dims[1] !== known.dims[1])) {
      issues.push(at('size-mismatch', row, `the file claims image size ${dims[0]} × ${dims[1]}, but the image is ${known.dims[0]} × ${known.dims[1]}.`, FIX.sizeMismatch, 'image size'));
      continue;
    }
    if (dims && finding.image.kind === 'image-file') {
      const prev = dimsSeen.get(key);
      if (prev && (prev.dims[0] !== dims[0] || prev.dims[1] !== dims[1])) {
        issues.push(at('size-mismatch', row, `the file claims image size ${dims[0]} × ${dims[1]} for ${key}, but ${place} ${prev.row} gives ${prev.dims[0]} × ${prev.dims[1]}.`, FIX.sizeMismatch, 'image size'));
        continue;
      }
      if (!prev) dimsSeen.set(key, { dims, row });
    }
    // 8, 9: slide resolution.
    if (finding.image.kind === 'slide-level0' && !mppChecked.has(key)) {
      mppChecked.add(key);
      const m = { x: finding.image.mppX, y: finding.image.mppY };
      if (!isPlausibleMpp(m.x) || !isPlausibleMpp(m.y)) {
        const severe = ctx.plan?.toleranceUnit === 'um';
        issues.push(
          at(
            'mpp-implausible',
            row,
            `${
              Number.isFinite(m.x) && Number.isFinite(m.y)
                ? `the slide’s resolution, ${+m.x.toFixed(3)} × ${+m.y.toFixed(3)} µm per pixel, is outside the 0.05 to 20 µm per pixel slide scanners give${[25400 / 72, 25400 / 96].some((d) => Math.abs(m.x - d) < 0.01) ? ' (a 72 or 96 dpi placeholder)' : ''}.`
                : 'the slide’s resolution is not known (no µm per pixel).'
            }${severe ? ' A tolerance in µm cannot be used.' : ''}`,
            FIX.mpp,
            'mpp',
            severe ? 'error' : 'warning',
          ),
        );
        if (severe) continue;
      } else if (ctx.plan?.mpp && mppDiff(m, ctx.plan.mpp) > 0.01) {
        issues.push(at('mpp-differs', row, `the slide’s mpp ${m.x} × ${m.y} differs from the plan’s ${ctx.plan.mpp.x} × ${ctx.plan.mpp.y} by more than 1 %.`, FIX.mppPlan, 'mpp'));
        continue;
      }
    }
    // 11: 3D needs the series.
    if (is3d(s)) {
      if (finding.image.kind !== 'dicom-series' || !ctx.series?.has(key)) {
        issues.push(at('needs-series-geometry', row, 'this 3D finding needs its series’ geometry, which is not loaded.', FIX.series));
        continue;
      }
      const ser = ctx.series.get(key)!;
      if (ser.frameOfReferenceUid && finding.image.frameOfReferenceUid && ser.frameOfReferenceUid !== finding.image.frameOfReferenceUid) {
        issues.push(at('frame-of-reference-differs', row, 'the Frame of Reference UID differs from the loaded series.', FIX.forUid));
        continue;
      }
    }
    // 3: size.
    if (s.kind === 'box2d' || s.kind === 'mask') {
      const b = s.kind === 'box2d' ? s : s.bbox;
      if (!(b.x1 > b.x0) || !(b.y1 > b.y0)) {
        issues.push(at('box-size', row, `box has zero or negative size (${!(b.x1 > b.x0) ? 'x1 ≤ x0' : 'y1 ≤ y0'}).`, FIX.boxSize, !(b.x1 > b.x0) ? 'x1' : 'y1'));
        continue;
      }
    }
    if (s.kind === 'box3d' && !(s.i1 > s.i0 && s.j1 > s.j0 && s.k1 > s.k0)) {
      issues.push(at('box-size', row, 'box has zero or negative size.', FIX.boxSize));
      continue;
    }
    let shape: Shape = s;
    // 12: polygons.
    if (s.kind === 'polygon') {
      const c = checkRings(s.rings, ctx.plan?.polygons ?? 'refuse');
      if (c.refused) {
        issues.push(at('polygon-invalid', row, c.problem!, c.problem!.includes('repeats') ? FIX.polygon : FIX.polygonRefused, 'geometry'));
        continue;
      }
      if (c.problem) issues.push(at('polygon-invalid', row, `${c.problem} It was repaired by the plan’s rule.`, 'Counted; nothing was dropped.', 'geometry', 'warning'));
      shape = { kind: 'polygon', rings: c.rings };
    }
    // 4: outside the image.
    if (dims) {
      const outside = outsideBy(shape, dims);
      if (outside > 1) {
        issues.push(at('outside-image', row, `the ${shape.kind === 'point' ? 'point' : 'box'} lies outside the image (${round(outside)} px beyond its ${dims[0]} × ${dims[1]} pixels).`, FIX.outside));
        continue;
      }
      if (outside > 0) {
        shape = clip(shape, dims);
        issues.push(at('outside-image', row, `the box lies up to ${round(outside)} px outside the image; it was clipped to the image.`, 'Counted; nothing was dropped.', undefined, 'warning'));
      }
    }
    // 13: class.
    if (ctx.plan?.classes && finding.label !== undefined && !ctx.plan.classes.includes(finding.label)) {
      issues.push(at('class-not-in-plan', row, `class not in the plan’s class map (${ctx.plan.classes.length} classes).`, FIX.klass, 'label'));
      continue;
    }
    // 14: the same reference drawn twice.
    if (ctx.reference && shape.kind === 'box2d') {
      const b = shape;
      const twin = kept.find((k) => k.finding.shape.kind === 'box2d' && imageKey(k.finding.image) === key && k.finding.label === finding.label && boxIou(k.finding.shape, b) > 0.9);
      if (twin) {
        issues.push(at('drawn-twice', row, `the same reference is drawn twice: ${place} ${twin.row} overlaps it with IoU above 0.9.`, FIX.drawnTwice, undefined, 'warning'));
        continue;
      }
    }
    kept.push(shape === s ? f : { ...f, finding: { ...finding, shape } });
  }
  return { findings: kept, issues };
}

const round = (v: number) => Math.round(v * 100) / 100;

/** How far a 2D shape reaches beyond [0, w] × [0, h], in pixels (0 when inside). */
function outsideBy(s: Shape, [w, h]: readonly [number, number]): number {
  const b = shapeBox(s);
  return b ? Math.max(0, -b.x0, b.x1 - w, -b.y0, b.y1 - h) : 0;
}

/** Clip a 2D shape into [0, w] × [0, h]. */
function clip(s: Shape, [w, h]: readonly [number, number]): Shape {
  const cx = (v: number) => Math.min(w, Math.max(0, v));
  const cy = (v: number) => Math.min(h, Math.max(0, v));
  switch (s.kind) {
    case 'box2d':
      return { kind: 'box2d', x0: cx(s.x0), y0: cy(s.y0), x1: cx(s.x1), y1: cy(s.y1) };
    case 'point':
      return { kind: 'point', x: cx(s.x), y: cy(s.y) };
    case 'polygon':
      return { kind: 'polygon', rings: s.rings.map((r) => r.map((v, i) => (i % 2 ? cy(v) : cx(v)))) };
    default:
      return s; // a mask's box is pixel-aligned: it lies inside or more than 1 px out
  }
}
