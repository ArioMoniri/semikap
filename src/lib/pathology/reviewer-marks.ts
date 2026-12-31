/**
 * The reviewer's marks on a slide (#287 PV3): counted points, shapes and
 * fixed-area regions, drawn on the Reviewer layer.
 *
 * - Marks are kept in level-0 pixels of the slide, the frame every other
 *   layer uses. A mark drawn on a turned or mirrored view is turned into
 *   level-0 pixels once, through the inverse of the one view transform
 *   (view-transform.ts), so it stays on its tissue in every orientation.
 *   Quarter turns and the mirror keep axes axis-aligned, so a rectangle or
 *   ellipse dragged on screen is an axis-aligned one on the slide.
 * - Areas and lengths are worked out in µm, x by mppX and y by mppY, so they
 *   are right for pixels that are not square.
 * - Notes are codes from a fixed list, never free text.
 * - Files are QuPath-style GeoJSON in level-0 pixels. Reading one goes
 *   through the one GeoJSON reader (geometry/geojson.ts); this file only
 *   turns the findings it gives into marks.
 *
 * Pure: no DOM.
 */
import type { Finding, ImageRef } from '../geometry/types';
import { applyAffine, type Affine } from './view-transform';
import type { Marker, Mpp } from './vector-layer';

// ── Codes ───────────────────────────────────────────────────────────────

/** The three kinds of counted cell, each with its own marker shape. */
export type CountClass = 'counted' | 'negative' | 'excluded';

export const COUNT_CLASSES: readonly { key: CountClass; name: string; marker: Marker; shortcut: string }[] = [
  { key: 'counted', name: 'Counted', marker: 'circle', shortcut: 'c' },
  { key: 'negative', name: 'Negative', marker: 'square', shortcut: 'n' },
  { key: 'excluded', name: 'Excluded', marker: 'cross', shortcut: 'x' },
];

/** Coded notes on a shape: a reason, never free text. */
export type NoteCode = 'missed' | 'false-alarm' | 'reference-wrong' | 'artefact' | 'out-of-focus' | 'unsure';

export const NOTE_CODES: readonly { code: NoteCode; label: string }[] = [
  { code: 'missed', label: 'Missed object' },
  { code: 'false-alarm', label: 'False alarm' },
  { code: 'reference-wrong', label: 'Reference wrong' },
  { code: 'artefact', label: 'Artefact' },
  { code: 'out-of-focus', label: 'Out of focus' },
  { code: 'unsure', label: 'Unsure' },
];

const noteLabel = (n: NoteCode | null): string | null => NOTE_CODES.find((c) => c.code === n)?.label ?? null;

/** Fixed-area counting regions. Areas in mm², never in fields: a field's size depends on the microscope. */
export interface RegionPreset {
  id: string;
  name: string;
  mm2: number;
  /** Where the area comes from, in a few words, when it stands for microscope fields. */
  note: string;
}

export const REGION_PRESETS: readonly RegionPreset[] = [
  { id: 'breast', name: 'Breast mitoses', mm2: 1.96, note: 'The area of 10 fields 0.5 mm across' },
  { id: 'meningioma', name: 'Meningioma', mm2: 1.6, note: 'The area of 10 fields 0.45 mm across' },
  { id: 'net', name: 'NET', mm2: 2, note: '' },
  { id: 'gist', name: 'GIST', mm2: 5, note: '' },
];

/** The smallest and largest custom region, mm². */
export const REGION_MM2_MIN = 0.01;
export const REGION_MM2_MAX = 100;

// ── Marks ───────────────────────────────────────────────────────────────

export type MarkTool = 'point' | 'rect' | 'ellipse' | 'polygon' | 'freehand' | 'region';

export const MARK_TOOLS: readonly { tool: MarkTool; name: string; key: string }[] = [
  { tool: 'point', name: 'Count cells', key: 'c' },
  { tool: 'rect', name: 'Rectangle', key: 'q' },
  { tool: 'ellipse', name: 'Ellipse', key: 'e' },
  { tool: 'polygon', name: 'Polygon', key: 'p' },
  { tool: 'freehand', name: 'Freehand', key: 'l' },
  { tool: 'region', name: 'Counting region', key: 'g' },
];

export type ReviewerMark =
  | { id: number; kind: 'point'; cls: CountClass; x: number; y: number }
  | { id: number; kind: 'rect'; x0: number; y0: number; x1: number; y1: number; note: NoteCode | null }
  | {
      id: number;
      kind: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      note: NoteCode | null;
      /** A fixed-area counting region: its area in mm² and the preset's name, if any. */
      region?: { mm2: number; name: string | null };
    }
  | {
      id: number;
      kind: 'polygon';
      /** x0, y0, x1, y1, …: one open ring (the last vertex is not a copy of the first). */
      pts: number[];
      freehand: boolean;
      note: NoteCode | null;
    };

export type ShapeMark = Exclude<ReviewerMark, { kind: 'point' }>;

/** A mark before it has an id. */
export type NewMark = ReviewerMark extends infer T ? (T extends ReviewerMark ? Omit<T, 'id'> : never) : never;

export const isShape = (m: ReviewerMark): m is ShapeMark => m.kind !== 'point';

// ── Geometry ────────────────────────────────────────────────────────────

/** Ramanujan's second approximation; exact for a circle, within 4e-5 relative for any ellipse. */
export function ellipsePerimeter(a: number, b: number): number {
  if (a === 0 && b === 0) return 0;
  const h = ((a - b) / (a + b)) ** 2;
  return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

/** Signed shoelace area of an open ring, x and y scaled by sx and sy. */
function ringArea(pts: ArrayLike<number>, sx = 1, sy = 1): number {
  const n = pts.length >> 1;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    s += pts[2 * i]! * sx * (pts[2 * j + 1]! * sy) - pts[2 * j]! * sx * (pts[2 * i + 1]! * sy);
  }
  return s / 2;
}

function ringLength(pts: ArrayLike<number>, sx = 1, sy = 1): number {
  const n = pts.length >> 1;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    s += Math.hypot((pts[2 * j]! - pts[2 * i]!) * sx, (pts[2 * j + 1]! - pts[2 * i + 1]!) * sy);
  }
  return s;
}

export interface MarkMeasure {
  /** Level-0 pixels², and the perimeter in level-0 pixels (x and y alike). */
  areaPx: number;
  perimeterPx: number;
  /** µm² and µm, x by mppX and y by mppY; null when the resolution is not known. */
  areaUm2: number | null;
  perimeterUm: number | null;
}

/** Area and perimeter of a shape. */
export function measureMark(m: ShapeMark, mpp: Mpp | null): MarkMeasure {
  const ok = !!mpp && mpp.x > 0 && mpp.y > 0 && Number.isFinite(mpp.x) && Number.isFinite(mpp.y);
  const sx = ok ? mpp.x : 1;
  const sy = ok ? mpp.y : 1;
  let areaPx: number;
  let perimeterPx: number;
  let area: number;
  let perimeter: number;
  if (m.kind === 'rect') {
    const w = Math.abs(m.x1 - m.x0);
    const h = Math.abs(m.y1 - m.y0);
    areaPx = w * h;
    perimeterPx = 2 * (w + h);
    area = w * sx * h * sy;
    perimeter = 2 * (w * sx + h * sy);
  } else if (m.kind === 'ellipse') {
    areaPx = Math.PI * m.rx * m.ry;
    perimeterPx = ellipsePerimeter(m.rx, m.ry);
    // Axis-aligned on the slide, so its semi-axes in µm are rx·mppX and ry·mppY exactly.
    area = Math.PI * m.rx * sx * m.ry * sy;
    perimeter = ellipsePerimeter(m.rx * sx, m.ry * sy);
  } else {
    areaPx = Math.abs(ringArea(m.pts));
    perimeterPx = ringLength(m.pts);
    area = Math.abs(ringArea(m.pts, sx, sy));
    perimeter = ringLength(m.pts, sx, sy);
  }
  return { areaPx, perimeterPx, areaUm2: ok ? area : null, perimeterUm: ok ? perimeter : null };
}

/** The level-0 semi-axes of a circle of `mm2` on the slide: a circle in µm, an ellipse in pixels that are not square. */
export function regionRadii(mm2: number, mpp: Mpp): { rx: number; ry: number } {
  const r = Math.sqrt((mm2 * 1e6) / Math.PI);
  return { rx: r / mpp.x, ry: r / mpp.y };
}

/** Is the level-0 point inside the shape (the edge counts as inside)? */
export function markContains(m: ShapeMark, x: number, y: number): boolean {
  if (m.kind === 'rect') return x >= Math.min(m.x0, m.x1) && x <= Math.max(m.x0, m.x1) && y >= Math.min(m.y0, m.y1) && y <= Math.max(m.y0, m.y1);
  if (m.kind === 'ellipse') {
    if (!(m.rx > 0 && m.ry > 0)) return false;
    return ((x - m.cx) / m.rx) ** 2 + ((y - m.cy) / m.ry) ** 2 <= 1 + 1e-12;
  }
  const p = m.pts;
  const n = p.length >> 1;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[2 * i]!;
    const yi = p[2 * i + 1]!;
    const xj = p[2 * j]!;
    const yj = p[2 * j + 1]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The counted points inside a shape, by class. */
export function countsIn(shape: ShapeMark, marks: readonly ReviewerMark[]): Record<CountClass, number> {
  const out: Record<CountClass, number> = { counted: 0, negative: 0, excluded: 0 };
  for (const m of marks) if (m.kind === 'point' && markContains(shape, m.x, m.y)) out[m.cls]++;
  return out;
}

/** Points by class over the whole slide. */
export function countAll(marks: readonly ReviewerMark[]): Record<CountClass, number> {
  const out: Record<CountClass, number> = { counted: 0, negative: 0, excluded: 0 };
  for (const m of marks) if (m.kind === 'point') out[m.cls]++;
  return out;
}

/** An ellipse as an open ring of `n` vertices. */
function ellipseRing(cx: number, cy: number, rx: number, ry: number, n = 128): number[] {
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = (2 * Math.PI * k) / n;
    out.push(cx + rx * Math.cos(t), cy + ry * Math.sin(t));
  }
  return out;
}

/** The ring a shape is drawn and saved as. */
export function markRing(m: ShapeMark): number[] {
  if (m.kind === 'rect') {
    const [x0, x1] = [Math.min(m.x0, m.x1), Math.max(m.x0, m.x1)];
    const [y0, y1] = [Math.min(m.y0, m.y1), Math.max(m.y0, m.y1)];
    return [x0, y0, x1, y0, x1, y1, x0, y1];
  }
  if (m.kind === 'ellipse') return ellipseRing(m.cx, m.cy, m.rx, m.ry);
  return m.pts;
}

/**
 * A shape dragged on screen from `a` to `b` (viewer CSS pixels), as level-0
 * corners: `inv` is the inverse of the view transform shown.
 */
export function dragToLevel0(inv: Affine, a: readonly [number, number], b: readonly [number, number]): { x0: number; y0: number; x1: number; y1: number } {
  const [ax, ay] = applyAffine(inv, a[0], a[1]);
  const [bx, by] = applyAffine(inv, b[0], b[1]);
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

/**
 * Add a freehand vertex unless it is within `minStep` level-0 pixels of the
 * last one kept: the outline keeps its shape with a vertex per few screen
 * pixels instead of one per pointer event.
 */
export function addFreehandPoint(pts: number[], x: number, y: number, minStep: number): number[] {
  const n = pts.length;
  if (n >= 2 && Math.hypot(x - pts[n - 2]!, y - pts[n - 1]!) < minStep) return pts;
  return [...pts, x, y];
}

// ── Undo and redo ───────────────────────────────────────────────────────

export interface MarkHistory {
  past: readonly (readonly ReviewerMark[])[];
  present: readonly ReviewerMark[];
  future: readonly (readonly ReviewerMark[])[];
}

/** Steps kept for undo. */
const UNDO_STEPS = 200;

export const emptyHistory = (): MarkHistory => ({ past: [], present: [], future: [] });

export function commit(h: MarkHistory, next: readonly ReviewerMark[]): MarkHistory {
  if (next === h.present) return h;
  return { past: [...h.past, h.present].slice(-UNDO_STEPS), present: next, future: [] };
}

export function undo(h: MarkHistory): MarkHistory {
  if (h.past.length === 0) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future] };
}

export function redo(h: MarkHistory): MarkHistory {
  if (h.future.length === 0) return h;
  return { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) };
}

export const nextMarkId = (marks: readonly ReviewerMark[]): number => marks.reduce((a, m) => Math.max(a, m.id), 0) + 1;

// ── Words ───────────────────────────────────────────────────────────────

const num = (v: number, digits: number) => v.toLocaleString('en', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/** "1,234 µm²" up to 0.1 mm², then "0.123 mm²"; pixels when the resolution is not known. */
export function areaText(m: MarkMeasure): string {
  if (m.areaUm2 === null) return `${num(m.areaPx, 0)} px²`;
  if (m.areaUm2 >= 1e5) return `${num(m.areaUm2 / 1e6, 3)} mm²`;
  return `${num(m.areaUm2, 0)} µm²`;
}

export function perimeterText(m: MarkMeasure): string {
  if (m.perimeterUm === null) return `${num(m.perimeterPx, 0)} px`;
  if (m.perimeterUm >= 1e4) return `${num(m.perimeterUm / 1e3, 2)} mm`;
  return `${num(m.perimeterUm, 0)} µm`;
}

export function markName(m: ReviewerMark): string {
  if (m.kind === 'point') return COUNT_CLASSES.find((c) => c.key === m.cls)!.name;
  if (m.kind === 'rect') return 'Rectangle';
  if (m.kind === 'ellipse') return m.region ? 'Counting region' : 'Ellipse';
  return m.freehand ? 'Freehand' : 'Polygon';
}

// ── Drawing ─────────────────────────────────────────────────────────────

/** The slide key the reviewer's findings are drawn under (never a slide name). */
const DRAW_KEY = 'reviewer';

const drawImage = (dims: readonly [number, number]): ImageRef => ({
  kind: 'slide-level0',
  slideKey: DRAW_KEY,
  dims,
  mppX: 1,
  mppY: 1,
  mppSource: 'manual',
  reader: 'tamias',
});

const drawFinding = (m: ReviewerMark, image: ImageRef, shape: Finding['shape']): Finding => ({
  id: `reviewer:${m.id}`,
  image,
  shape,
  product: 'reviewer',
  version: '',
  source: { format: 'geojson', fileSha256: '', index: m.id },
});

/**
 * The marks as findings to draw, one list per layer: the shapes, then the
 * points of each class (each layer has its own marker). Packed with
 * `packFindings(…, { slideKey: REVIEWER_DRAW_KEY, mppX: null, mppY: null })`.
 */
export function marksForDrawing(marks: readonly ReviewerMark[], dims: readonly [number, number]): { shapes: Finding[]; points: Record<CountClass, Finding[]> } {
  const image = drawImage(dims);
  const shapes: Finding[] = [];
  const points: Record<CountClass, Finding[]> = { counted: [], negative: [], excluded: [] };
  for (const m of marks) {
    if (m.kind === 'point') points[m.cls].push(drawFinding(m, image, { kind: 'point', x: m.x, y: m.y }));
    else if (m.kind === 'rect') {
      const r = markRing(m);
      shapes.push(drawFinding(m, image, { kind: 'box2d', x0: r[0]!, y0: r[1]!, x1: r[4]!, y1: r[5]! }));
    } else if (markRing(m).length >= 6) shapes.push(drawFinding(m, image, { kind: 'polygon', rings: [Float32Array.from(markRing(m))] }));
  }
  return { shapes, points };
}

export const REVIEWER_DRAW_KEY = DRAW_KEY;

// ── GeoJSON ─────────────────────────────────────────────────────────────

/** Point class colours in the file (QuPath shows a class in its colour). */
const CLASS_RGB: Record<CountClass, [number, number, number]> = {
  counted: [255, 255, 255],
  negative: [86, 180, 233],
  excluded: [128, 128, 128],
};

const round = (v: number) => Math.round(v * 1000) / 1000;

const closed = (r: readonly number[]): number[][] => {
  const out: number[][] = [];
  for (let i = 0; i + 1 < r.length; i += 2) out.push([round(r[i]!), round(r[i + 1]!)]);
  if (out.length > 0) out.push([...out[0]!]);
  return out;
};

/**
 * The marks as a QuPath-style GeoJSON FeatureCollection in level-0 pixels:
 * points as Point features classed "Counted", "Negative" or "Excluded";
 * shapes as closed Polygons (an ellipse as 128 corners), classed by their
 * note when they have one. Area and perimeter go in `measurements`. No slide
 * name or file name is written.
 */
export function marksToGeoJson(marks: readonly ReviewerMark[], mpp: Mpp | null): { type: 'FeatureCollection'; features: unknown[] } {
  const features = marks.map((m) => {
    if (m.kind === 'point') {
      const c = COUNT_CLASSES.find((k) => k.key === m.cls)!;
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [round(m.x), round(m.y)] },
        properties: { objectType: 'annotation', classification: { name: c.name, color: CLASS_RGB[m.cls] } },
      };
    }
    const me = measureMark(m, mpp);
    const label = noteLabel(m.note);
    const measurements: Record<string, number> =
      me.areaUm2 !== null && me.perimeterUm !== null
        ? { 'Area µm^2': round(me.areaUm2), 'Perimeter µm': round(me.perimeterUm) }
        : { 'Area px^2': round(me.areaPx), 'Perimeter px': round(me.perimeterPx) };
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [closed(markRing(m))] },
      properties: {
        objectType: 'annotation',
        ...(m.kind === 'ellipse' && m.region ? { name: m.region.name ? `${m.region.name}, ${m.region.mm2} mm²` : `${m.region.mm2} mm²` } : {}),
        ...(label ? { classification: { name: label, color: [255, 255, 255] } } : {}),
        measurements,
      },
    };
  });
  return { type: 'FeatureCollection', features };
}

export interface MarksImport {
  marks: ReviewerMark[];
  /** Points whose class is not one of the three, read as Counted. */
  otherClass: number;
  /** Holes of polygons, which are not kept. */
  holes: number;
  /** Shapes that are not points or regions (masks, 3D). */
  skipped: number;
}

const byLabel = <T extends string>(list: readonly { label?: string; name?: string; code?: T; key?: T }[], label: string | undefined): T | null => {
  if (!label) return null;
  const l = label.trim().toLowerCase();
  const hit = list.find((x) => (x.label ?? x.name ?? '').toLowerCase() === l);
  return (hit?.code ?? hit?.key ?? null) as T | null;
};

/**
 * Marks from the findings the GeoJSON reader gave for one file: Points by
 * class name, boxes as rectangles, polygons by their outer ring. Ids start
 * at `firstId`.
 */
export function marksFromFindings(findings: readonly Finding[], firstId: number): MarksImport {
  const marks: ReviewerMark[] = [];
  let otherClass = 0;
  let holes = 0;
  let skipped = 0;
  let id = firstId;
  for (const f of findings) {
    const s = f.shape;
    if (s.kind === 'point') {
      const cls = byLabel<CountClass>(COUNT_CLASSES, f.label);
      if (!cls) otherClass++;
      marks.push({ id: id++, kind: 'point', cls: cls ?? 'counted', x: s.x, y: s.y });
      continue;
    }
    const note = byLabel<NoteCode>(NOTE_CODES, f.label);
    if (s.kind === 'box2d') marks.push({ id: id++, kind: 'rect', x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, note });
    else if (s.kind === 'polygon' && s.rings[0] && s.rings[0].length >= 6) {
      holes += s.rings.length - 1;
      marks.push({ id: id++, kind: 'polygon', pts: Array.from(s.rings[0]), freehand: false, note });
    } else skipped++;
  }
  return { marks, otherClass, holes, skipped };
}

// ── Tool settings ───────────────────────────────────────────────────────

/** The settings the tools draw with. */
export interface MarkSettings {
  tool: MarkTool | null;
  cls: CountClass;
  /** The note new shapes get. */
  note: NoteCode | null;
  /** The counting region: a preset's id, or "custom". */
  region: string;
  customMm2: number;
}

export const DEFAULT_MARK_SETTINGS: MarkSettings = { tool: null, cls: 'counted', note: null, region: 'net', customMm2: 1 };

/** The area and name of the counting region the settings give. */
export function regionArea(s: MarkSettings): { mm2: number; name: string | null } {
  const p = REGION_PRESETS.find((r) => r.id === s.region);
  return p ? { mm2: p.mm2, name: p.name } : { mm2: s.customMm2, name: null };
}


/** "5 counted, 1 negative, 0 excluded". */
export const countsText = (c: Record<CountClass, number>): string => COUNT_CLASSES.map((k) => `${c[k.key]} ${k.name.toLowerCase()}`).join(', ');

/** "Ellipse · 0.123 mm² · perimeter 1,234 µm · 5 counted, 1 negative, 0 excluded". */
export function shapeLine(s: ShapeMark, all: readonly ReviewerMark[], mpp: Mpp | null): string {
  const me = measureMark(s, mpp);
  const note = noteLabel(s.note);
  return [markName(s), areaText(me), `perimeter ${perimeterText(me)}`, countsText(countsIn(s, all)), note].filter(Boolean).join(' · ');
}

