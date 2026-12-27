/**
 * The finding matcher (#258, slice G2; decision 3; sprint-eval §2.6 and
 * sprint-patho-eval §4.2). It pairs product findings with reference
 * findings on the same image, by the rule the locked plan states, and gives
 * each case's true positives (with their pairs), misses and false alarms.
 *
 * Rules (`criterion`), all on canonical shapes (types.ts):
 * - `iou`: box against box (2D by area, 3D by volume), IoU ≥ threshold and
 *   above 0.
 * - `centre-in-box`: the product finding's centre lies in the reference box,
 *   edges included. No tolerance (the plan's threshold is 0).
 * - `centre-distance`: the centres are at most the threshold apart, in mm
 *   (pixel spacing, or a series' affine), µm (the plan's mpp:
 *   d = √((Δx·mppX)² + (Δy·mppY)²)) or px (only where no spacing exists).
 * - `point-in-dilated-polygon`: the centre lies in the reference region
 *   (polygon with holes, or box) grown by the threshold (CAMELYON16 uses
 *   75 µm), measured in the same physical units. A centre in a hole is
 *   outside, unless it is within the threshold of the hole's edge.
 * The centre of a box is its middle, of a point the point, of a polygon or
 * mask the middle of its bounding box.
 *
 * Assignment, one product finding to at most one reference finding:
 * - `greedy-score` (VOC/COCO, FROC): product findings by score, high to low;
 *   equal scores by their best IoU (or least distance) to any reference,
 *   then by id; each takes the free reference it fits best, ties to the
 *   lower reference id. The match at one score never depends on findings
 *   below it, so the FROC curve nests. With distinct scores this is exactly
 *   `matchCase` in metrics/detection.ts (a test pins it).
 * - `max-cardinality`: the most pairs, then the largest total IoU (or the
 *   smallest total distance), then the higher scores, by the Hungarian
 *   algorithm ({@link hungarianMax}) on each connected group of possible
 *   pairs. Its weight for a possible pair is (pairs in the group + 1) +
 *   quality + 10⁻⁹·score, with quality the IoU, or 1 − d / (largest d in the
 *   group + 1) for a distance; differences in total quality under 10⁻⁹ times
 *   the scores count as ties. Rows are taken in (score, id) order and
 *   columns in id order, so the result never depends on the input order.
 *
 * Then, for the product findings left over: one that meets the rule with a
 * reference labelled as an area to ignore is absorbed (neither true nor
 * false positive); one that meets it with an already matched reference is a
 * duplicate when the plan says `duplicates: ignore`, else a false alarm.
 * References to ignore are never misses. With `annotated-rois`, findings
 * whose centre lies outside every annotated region of their image are left
 * out (and listed). Below the operating point a product finding is not
 * matched at all.
 *
 * A grid index ({@link BoxGrid}) finds the possible pairs; it gives exactly
 * the pairs of a test of every pair (the `brute` index, for tests).
 *
 * Pure module: no DOM, no storage, no network. Messages never carry ids.
 */
import { hungarianMax } from '../metrics/lesions';
import type { AnalysisPlan } from '../plan/plan';
import { invertAffine, spacingOf, toleranceProblem } from './frame';
import { BoxGrid } from './grid';
import { boxIou, shapeBox } from './shapes';
import type { Box2D, Finding, ImageRef, Polygon, Shape } from './types';
import { imageKey } from './validate';

export type MatchCriterion = 'iou' | 'centre-in-box' | 'centre-distance' | 'point-in-dilated-polygon';

/** The matching rule, as {@link matchRule} reads it from a locked plan. */
export interface MatchRule {
  criterion: MatchCriterion;
  /** IoU (unit `ratio`) or a distance in `unit`. */
  threshold: number;
  unit: 'ratio' | 'mm' | 'um' | 'px';
  assignment: 'greedy-score' | 'max-cardinality';
  duplicates: 'false-alarm' | 'ignore';
  /** The plan's µm per pixel, for a tolerance in µm. */
  mpp: { x: number; y: number } | null;
  /** Reference labels that mark an area to ignore. */
  ignoreLabels: readonly string[];
  region: 'whole-image' | 'annotated-rois';
  /** The product's operating point; null keeps every finding. */
  operatingPoint: { threshold: number; positiveWhen: 'score>=threshold' | 'score>threshold' } | null;
  /** When findings make the unit positive; null when the unit result does not come from findings. */
  unitFromFindings: { minFindings: number; minImages: number } | null;
}

/** What the matcher needs beyond the plan: data, not parameters. */
export interface MatchContext {
  /** Pixel spacing in mm of 2D images, by image key ({@link imageKey}), for a tolerance in mm. */
  pixelSpacingMm?: ReadonlyMap<string, { x: number; y: number }>;
  /** The annotated regions of each image, by image key, with `region: annotated-rois`. */
  rois?: ReadonlyMap<string, readonly (Box2D | Polygon)[]>;
  /** How possible pairs are found. `grid` (default) and `brute` give the same pairs. */
  index?: 'grid' | 'brute';
}

export interface MatchCaseInput {
  /** The unit (exam or slide): a pseudonymous key. */
  caseId: string;
  refs: readonly Finding[];
  preds: readonly Finding[];
}

/** A true positive: the reference and product finding ids, and their IoU or distance (in the rule's unit; pixels for centre-in-box). */
export interface MatchPair {
  ref: string;
  pred: string;
  value: number;
}

/** The unit's result from its findings (the exam-positive-from-findings rule). */
export interface UnitOutcome {
  /** The unit has a reference finding (not one to ignore) in the evaluated region. */
  referencePositive: boolean;
  /** The highest score at which the rule is met; null when it never is. */
  productScore: number | null;
  /** The rule is met at the operating point. */
  productPositive: boolean;
}

/** One case's outcome. Every id list is sorted. */
export interface CaseOutcome {
  caseId: string;
  /** Sorted by reference id. */
  tp: MatchPair[];
  /** References no product finding matched. */
  fn: string[];
  /** Product findings that matched nothing (and, with `duplicates: false-alarm`, extra ones on a matched reference). */
  fp: string[];
  /** Extra product findings on a matched reference, with `duplicates: ignore`: neither true nor false positives. */
  duplicates: string[];
  /** Product findings on a reference area to ignore: neither true nor false positives. */
  absorbed: string[];
  /** Product findings below the operating point. */
  belowThreshold: string[];
  /** Findings outside every annotated region (`annotated-rois`). */
  outside: { refs: string[]; preds: string[] };
  /** References labelled as areas to ignore. */
  ignoredRefs: string[];
  /** Null when the plan has no unit-from-findings rule. */
  unit: UnitOutcome | null;
}

export interface MatchResult {
  /** In case id order. */
  cases: CaseOutcome[];
  totals: {
    units: number;
    tp: number;
    fp: number;
    fn: number;
    duplicates: number;
    absorbed: number;
    /** TP / (TP + FN); NaN (not estimable) with no reference finding. */
    findingSensitivity: number;
    /** FP per unit, every unit in the denominator. */
    falseFindingsPerUnit: number;
  };
}

/** A matching job for the match worker. */
export interface MatchJob {
  cases: MatchCaseInput[];
  rule: MatchRule;
  context: MatchContext;
}

/** Messages from the match worker. */
export type MatchMessage =
  /** `ms`: how long the matching took in the worker, not counting the copy of the job and result. */
  | { type: 'done'; result: MatchResult; ms: number }
  | { type: 'error'; message: string };

/** The only tie-break the plan schema has (decision 3). */
const TIE_BREAK = 'score-desc-then-iou-desc-then-id';

/**
 * The rule for one product, read from a locked plan through its
 * `strictPlan` view, so reading a field the plan does not have throws.
 */
export function matchRule(plan: AnalysisPlan, productId: string): MatchRule {
  const m = plan.matching;
  if (!m) throw new Error('The plan has no matching rule, so finding-level results cannot be computed.');
  if (m.tieBreak !== TIE_BREAK) throw new Error('The plan’s tie-break is not one this version knows.');
  const t = plan.thresholds.find((x) => x.productId === productId);
  const u = m.unitFromFindings;
  return {
    criterion: m.criterion,
    threshold: m.threshold,
    unit: m.unit,
    assignment: m.assignment,
    duplicates: m.duplicates,
    mpp: m.mpp ? { x: m.mpp.x, y: m.mpp.y } : null,
    ignoreLabels: [...m.ignoreLabels],
    region: m.region,
    operatingPoint: t ? { threshold: t.threshold, positiveWhen: t.positiveWhen } : null,
    unitFromFindings: u ? { minFindings: u.minFindings, minImages: u.minImages } : null,
  };
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/**
 * Distance from a point to a polygon with holes (flat rings, not closed),
 * after scaling x by `sx` and y by `sy` (µm or mm per pixel); 0 inside or
 * on an edge. A point in a hole is at its distance from the hole's edge.
 */
export function pointPolygonDistance(x: number, y: number, rings: readonly ArrayLike<number>[], sx = 1, sy = 1): number {
  let inside = false;
  let best = Infinity;
  const px = x * sx;
  const py = y * sy;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = r[2 * i]!;
      const yi = r[2 * i + 1]!;
      const xj = r[2 * j]!;
      const yj = r[2 * j + 1]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      // Distance to the edge, in scaled units.
      const ax = xj * sx;
      const ay = yj * sy;
      const bx = xi * sx;
      const by = yi * sy;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d < best) best = d;
    }
  }
  return inside ? 0 : best;
}

/** How distances are measured on one image. */
interface Metric {
  /** Distance of a pixel or voxel offset, in the rule's unit. */
  dist: (dx: number, dy: number, dz: number) => number;
  /** Largest offset along x, y, z, in pixels or voxels, that can be within `r`. */
  reach: (r: number) => [number, number, number];
  /** Scale of x and y (for polygons). */
  sx: number;
  sy: number;
}

const PIXELS: Metric = { dist: (dx, dy, dz) => Math.hypot(dx, dy, dz), reach: (r) => [r, r, r], sx: 1, sy: 1 };

const diagonal = (sx: number, sy: number): Metric => ({ dist: (dx, dy) => Math.hypot(dx * sx, dy * sy), reach: (r) => [r / sx, r / sy, 0], sx, sy });

/** The metric of an image for the rule, or the reason it cannot be used. */
function metricOf(image: ImageRef, rule: MatchRule, ctx: MatchContext): Metric {
  if (rule.criterion === 'iou' || rule.criterion === 'centre-in-box') return PIXELS;
  const key = imageKey(image);
  if (rule.unit === 'um') {
    if (image.kind !== 'slide-level0') throw new Error('A tolerance in µm needs a slide with its µm per pixel; this image is not a slide.');
    if (!rule.mpp) throw new Error('A tolerance in µm needs the plan’s µm per pixel (matching.mpp).');
    if (Math.abs(image.mppX - rule.mpp.x) > 0.01 * rule.mpp.x || Math.abs(image.mppY - rule.mpp.y) > 0.01 * rule.mpp.y) {
      throw new Error('A slide’s µm per pixel differs from the plan by more than 1 %. Check the slide, or amend the plan.');
    }
    return diagonal(rule.mpp.x, rule.mpp.y);
  }
  const own = spacingOf(image);
  const given = ctx.pixelSpacingMm?.get(key);
  const spacing = own ?? (given ? { x: given.x, y: given.y, unit: 'mm' as const } : null);
  const problem = toleranceProblem({ value: rule.threshold, unit: rule.unit === 'ratio' ? 'px' : rule.unit }, spacing);
  if (problem) throw new Error(`Matching tolerance: ${problem}${rule.unit === 'mm' && !spacing ? ' Give the pixel spacing of each image.' : ''}`);
  if (rule.unit === 'px') return PIXELS;
  if (image.kind === 'dicom-series') {
    const m = image.affineIjkToLps;
    const inv = invertAffine(m);
    const row = (r: number) => Math.hypot(inv[r * 4]!, inv[r * 4 + 1]!, inv[r * 4 + 2]!);
    return {
      dist: (di, dj, dk) => Math.hypot(m[0]! * di + m[1]! * dj + m[2]! * dk, m[4]! * di + m[5]! * dj + m[6]! * dk, m[8]! * di + m[9]! * dj + m[10]! * dk),
      reach: (r) => [r * row(0), r * row(1), r * row(2)],
      sx: NaN,
      sy: NaN,
    };
  }
  return diagonal(spacing!.x, spacing!.y);
}

/** A finding made ready for matching. */
interface Prep {
  id: string;
  score: number;
  label: string | undefined;
  is3d: boolean;
  /** Centre. */
  cx: number;
  cy: number;
  cz: number;
  /** Bounding box x0, y0, z0, x1, y1, z1 (z 0 in 2D). */
  b: [number, number, number, number, number, number];
  /** Rings of a reference region (point-in-dilated-polygon). */
  rings: readonly ArrayLike<number>[] | null;
  shape: Shape;
}

function prep(f: Finding, rule: MatchRule, side: 'ref' | 'pred'): Prep {
  const s = f.shape;
  const score = f.score ?? 1;
  if (s.kind === 'box3d') return { id: f.id, score, label: f.label, shape: s, rings: null, is3d: true, cx: (s.i0 + s.i1) / 2, cy: (s.j0 + s.j1) / 2, cz: (s.k0 + s.k1) / 2, b: [s.i0, s.j0, s.k0, s.i1, s.j1, s.k1] };
  if (s.kind === 'point3d') return { id: f.id, score, label: f.label, shape: s, rings: null, is3d: true, cx: s.i, cy: s.j, cz: s.k, b: [s.i, s.j, s.k, s.i, s.j, s.k] };
  const bb = shapeBox(s)!;
  let rings: Prep['rings'] = null;
  if (side === 'ref' && rule.criterion === 'point-in-dilated-polygon') {
    if (s.kind === 'polygon') rings = s.rings;
    else if (s.kind === 'box2d') rings = [[s.x0, s.y0, s.x1, s.y0, s.x1, s.y1, s.x0, s.y1]];
    else throw new Error('Point-in-region matching needs reference regions (polygons or boxes).');
  }
  return { id: f.id, score, label: f.label, shape: s, rings, is3d: false, cx: (bb.x0 + bb.x1) / 2, cy: (bb.y0 + bb.y1) / 2, cz: 0, b: [bb.x0, bb.y0, 0, bb.x1, bb.y1, 0] };
}

function checkShapes(p: Prep, rule: MatchRule, side: 'ref' | 'pred'): void {
  const k = p.shape.kind;
  if (rule.criterion === 'iou' && k !== 'box2d' && k !== 'box3d') {
    throw new Error('IoU matching needs boxes on both sides; polygons, masks and points are not matched by IoU yet.');
  }
  if (side === 'ref' && rule.criterion === 'centre-in-box' && k !== 'box2d' && k !== 'box3d') throw new Error('Centre-in-box matching needs reference boxes.');
  if (rule.criterion === 'point-in-dilated-polygon' && p.is3d) throw new Error('Point-in-region matching is 2D only.');
}

/** The pair's IoU or distance when it meets the rule, else null. */
function pairValue(p: Prep, r: Prep, rule: MatchRule, metric: Metric): number | null {
  if (p.is3d !== r.is3d) throw new Error('2D and 3D findings cannot be matched with each other.');
  switch (rule.criterion) {
    case 'iou': {
      let v: number;
      if (p.is3d) {
        const o = (a: number) => Math.max(0, Math.min(p.b[a + 3]!, r.b[a + 3]!) - Math.max(p.b[a]!, r.b[a]!));
        const inter = o(0) * o(1) * o(2);
        const vol = (q: Prep) => (q.b[3] - q.b[0]) * (q.b[4] - q.b[1]) * (q.b[5] - q.b[2]);
        v = inter > 0 ? inter / (vol(p) + vol(r) - inter) : 0;
      } else v = boxIou(p.shape as Box2D, r.shape as Box2D);
      return v > 0 && v >= rule.threshold ? v : null;
    }
    case 'centre-in-box': {
      const inside = r.b[0] <= p.cx && p.cx <= r.b[3] && r.b[1] <= p.cy && p.cy <= r.b[4] && (!p.is3d || (r.b[2] <= p.cz && p.cz <= r.b[5]));
      return inside ? metric.dist(p.cx - r.cx, p.cy - r.cy, p.cz - r.cz) : null;
    }
    case 'centre-distance': {
      const d = metric.dist(p.cx - r.cx, p.cy - r.cy, p.cz - r.cz);
      return d <= rule.threshold ? d : null;
    }
    case 'point-in-dilated-polygon': {
      const d = pointPolygonDistance(p.cx, p.cy, r.rings!, metric.sx, metric.sy);
      return d <= rule.threshold ? d : null;
    }
  }
}

interface Edge {
  p: number;
  r: number;
  v: number;
}

/** Every pair (pred index, ref index) that meets the rule, sorted by pred then ref index. */
function edgesOf(preds: readonly Prep[], refs: readonly Prep[], rule: MatchRule, metric: Metric, index: 'grid' | 'brute'): Edge[] {
  const out: Edge[] = [];
  if (preds.length === 0 || refs.length === 0) return out;
  if (index === 'brute') {
    preds.forEach((p, i) =>
      refs.forEach((r, j) => {
        const v = pairValue(p, r, rule, metric);
        if (v !== null) out.push({ p: i, r: j, v });
      }),
    );
    return out;
  }
  // Each reference's reach: where a product finding (its box for IoU, its centre otherwise) can be and still meet the rule.
  const slack = (x: number) => x * (1 + 1e-9) + 1e-9;
  const [rx, ry] = rule.criterion === 'centre-distance' || rule.criterion === 'point-in-dilated-polygon' ? metric.reach(rule.threshold).map(slack) : [0, 0];
  const boxes = new Float64Array(refs.length * 4);
  refs.forEach((r, j) => {
    const c = rule.criterion === 'centre-distance';
    boxes[4 * j] = (c ? r.cx : r.b[0]) - rx!;
    boxes[4 * j + 1] = (c ? r.cy : r.b[1]) - ry!;
    boxes[4 * j + 2] = (c ? r.cx : r.b[3]) + rx!;
    boxes[4 * j + 3] = (c ? r.cy : r.b[4]) + ry!;
  });
  const grid = new BoxGrid(boxes);
  const found: number[] = [];
  preds.forEach((p, i) => {
    found.length = 0;
    if (rule.criterion === 'iou') grid.query(p.b[0], p.b[1], p.b[3], p.b[4], (j) => found.push(j));
    else grid.query(p.cx, p.cy, p.cx, p.cy, (j) => found.push(j));
    found.sort((a, b) => a - b);
    for (const j of found) {
      const v = pairValue(p, refs[j]!, rule, metric);
      if (v !== null) out.push({ p: i, r: j, v });
    }
  });
  return out;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Larger is better: IoU, or minus the distance. */
const goodness = (rule: MatchRule, v: number) => (rule.criterion === 'iou' ? v : -v);

/** Order of the product findings (sorted by id): score high to low, then best fit, then id. */
function predOrder(preds: readonly Prep[], key: Float64Array): Int32Array {
  const score = Float64Array.from(preds, (p) => p.score);
  return Int32Array.from(preds, (_, i) => i).sort((a, b) => score[b]! - score[a]! || key[b]! - key[a]! || a - b);
}

/** Edges sorted by pred index, as edgesOf gives them: pred i has edges[start[i] .. start[i + 1]). */
function edgeStarts(n: number, edges: readonly Edge[]): Int32Array {
  const start = new Int32Array(n + 1);
  for (const e of edges) start[e.p + 1]!++;
  for (let i = 0; i < n; i++) start[i + 1]! += start[i]!;
  return start;
}

function greedy(preds: readonly Prep[], refs: readonly Prep[], edges: readonly Edge[], rule: MatchRule): Map<number, Edge> {
  const start = edgeStarts(preds.length, edges);
  const best = new Float64Array(preds.length).fill(-Infinity);
  for (const e of edges) best[e.p] = Math.max(best[e.p]!, goodness(rule, e.v));
  const used = new Uint8Array(refs.length);
  const out = new Map<number, Edge>();
  for (const i of predOrder(preds, best)) {
    let pick: Edge | null = null;
    for (let q = start[i]!; q < start[i + 1]!; q++) {
      const e = edges[q]!;
      if (used[e.r]) continue;
      if (!pick) pick = e;
      else {
        const d = goodness(rule, e.v) - goodness(rule, pick.v);
        if (d > 0 || (d === 0 && e.r < pick.r)) pick = e;
      }
    }
    if (pick) {
      used[pick.r] = 1;
      out.set(i, pick);
    }
  }
  return out;
}

function maxCardinality(preds: readonly Prep[], refs: readonly Prep[], edges: readonly Edge[], rule: MatchRule): Map<number, Edge> {
  const n = preds.length;
  const parent = Int32Array.from({ length: n + refs.length }, (_, k) => k);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  for (const e of edges) {
    const a = find(e.p);
    const b = find(n + e.r);
    if (a !== b) parent[a] = b;
  }
  const groups = new Map<number, Edge[]>();
  for (const e of edges) {
    const g = find(e.p);
    const list = groups.get(g);
    if (list) list.push(e);
    else groups.set(g, [e]);
  }
  const out = new Map<number, Edge>();
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.set(group[0]!.p, group[0]!);
      continue;
    }
    const ps = [...new Set(group.map((e) => e.p))].sort((a, b) => preds[b]!.score - preds[a]!.score || a - b);
    const rs = [...new Set(group.map((e) => e.r))].sort((a, b) => a - b);
    const pi = new Map(ps.map((p, k) => [p, k]));
    const ri = new Map(rs.map((r, k) => [r, k]));
    const k = Math.min(ps.length, rs.length);
    const dmax = rule.criterion === 'iou' ? 0 : group.reduce((m, e) => Math.max(m, e.v), 0);
    const w = new Float64Array(ps.length * rs.length);
    const at = new Map<number, Edge>();
    for (const e of group) {
      const q = rule.criterion === 'iou' ? e.v : 1 - e.v / (dmax + 1);
      const cell = pi.get(e.p)! * rs.length + ri.get(e.r)!;
      w[cell] = k + 1 + q + 1e-9 * preds[e.p]!.score;
      at.set(cell, e);
    }
    const t = ps.length > rs.length;
    const weight = (i: number, j: number) => (t ? w[j * rs.length + i]! : w[i * rs.length + j]!);
    for (const [i, j] of hungarianMax(t ? rs.length : ps.length, t ? ps.length : rs.length, weight)) {
      const a = t ? j : i;
      const b = t ? i : j;
      const e = at.get(a * rs.length + b);
      if (e) out.set(ps[a]!, e);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

function inRegion(p: Prep, rois: readonly (Box2D | Polygon)[]): boolean {
  if (p.is3d) throw new Error('Annotated regions are 2D only.');
  return rois.some((r) => (r.kind === 'box2d' ? r.x0 <= p.cx && p.cx <= r.x1 && r.y0 <= p.cy && p.cy <= r.y1 : pointPolygonDistance(p.cx, p.cy, r.rings) === 0));
}

const meets = (score: number, op: NonNullable<MatchRule['operatingPoint']>) => (op.positiveWhen === 'score>=threshold' ? score >= op.threshold : score > op.threshold);

function groupByImage(fs: readonly Finding[]): Map<string, Finding[]> {
  const m = new Map<string, Finding[]>();
  for (const f of fs) {
    const k = imageKey(f.image);
    const list = m.get(k);
    if (list) list.push(f);
    else m.set(k, [f]);
  }
  return m;
}

/**
 * The findings in id order (code unit order, as `<` compares strings, which
 * is also the default sort's order). Refuses an id used twice. The matcher
 * keeps every list in this order, so a tie on id is a tie on position.
 */
function byId(fs: readonly Finding[], side: string): Finding[] {
  const m = new Map<string, Finding>();
  for (const f of fs) {
    if (m.has(f.id)) throw new Error(`A ${side} finding id is used twice in one case.`);
    m.set(f.id, f);
  }
  return [...m.keys()].sort().map((id) => m.get(id)!);
}

/** Every pair of product and reference finding (on the same image) that meets the rule, with its IoU or distance. Labels, regions and the operating point are not applied. */
export function eligiblePairs(preds: readonly Finding[], refs: readonly Finding[], rule: MatchRule, ctx: MatchContext = {}): MatchPair[] {
  const out: MatchPair[] = [];
  const pi = groupByImage(preds);
  for (const [key, rs] of groupByImage(refs)) {
    const ps = pi.get(key);
    if (!ps) continue;
    const metric = metricOf(rs[0]!.image, rule, ctx);
    const P = ps.map((f) => prep(f, rule, 'pred'));
    const R = rs.map((f) => prep(f, rule, 'ref'));
    P.forEach((p) => checkShapes(p, rule, 'pred'));
    R.forEach((r) => checkShapes(r, rule, 'ref'));
    for (const e of edgesOf(P, R, rule, metric, ctx.index ?? 'grid')) out.push({ pred: P[e.p]!.id, ref: R[e.r]!.id, value: e.v });
  }
  return out;
}

/** Match one case. */
export function matchCase(input: MatchCaseInput, rule: MatchRule, ctx: MatchContext = {}): CaseOutcome {
  const refsSorted = byId(input.refs, 'reference');
  const predsSorted = byId(input.preds, 'product');
  const ignore = new Set(rule.ignoreLabels);
  const out: CaseOutcome = { caseId: input.caseId, tp: [], fn: [], fp: [], duplicates: [], absorbed: [], belowThreshold: [], outside: { refs: [], preds: [] }, ignoredRefs: [], unit: null };
  const predsIn: { p: Prep; image: string }[] = [];
  let referencePositive = false;
  const refsByImage = groupByImage(refsSorted);
  const predsByImage = groupByImage(predsSorted);
  const keys = [...new Set([...refsByImage.keys(), ...predsByImage.keys()])].sort(cmp);
  const index = ctx.index ?? 'grid';
  for (const key of keys) {
    const rf = refsByImage.get(key) ?? [];
    const pf = predsByImage.get(key) ?? [];
    const image = (rf[0] ?? pf[0])!.image;
    const metric = metricOf(image, rule, ctx);
    let R = rf.map((f) => prep(f, rule, 'ref'));
    let P = pf.map((f) => prep(f, rule, 'pred'));
    R.forEach((r) => checkShapes(r, rule, 'ref'));
    P.forEach((p) => checkShapes(p, rule, 'pred'));
    if (rule.region === 'annotated-rois') {
      const rois = ctx.rois?.get(key);
      if (!rois) throw new Error('An image has no evaluated region listed. With annotated regions in the plan, give every image its regions.');
      out.outside.refs.push(...R.filter((r) => !inRegion(r, rois)).map((r) => r.id));
      out.outside.preds.push(...P.filter((p) => !inRegion(p, rois)).map((p) => p.id));
      R = R.filter((r) => inRegion(r, rois));
      P = P.filter((p) => inRegion(p, rois));
    }
    for (const p of P) predsIn.push({ p, image: key });
    const real = R.filter((r) => r.label === undefined || !ignore.has(r.label));
    const ignored = R.filter((r) => r.label !== undefined && ignore.has(r.label));
    out.ignoredRefs.push(...ignored.map((r) => r.id));
    if (real.length > 0) referencePositive = true;
    const op = rule.operatingPoint;
    const kept = op ? P.filter((p) => meets(p.score, op)) : P;
    if (op) out.belowThreshold.push(...P.filter((p) => !meets(p.score, op)).map((p) => p.id));
    const edges = edgesOf(kept, real, rule, metric, index);
    const pairs = rule.assignment === 'greedy-score' ? greedy(kept, real, edges, rule) : maxCardinality(kept, real, edges, rule);
    const matchedBy = new Array<Edge | undefined>(real.length);
    for (const e of pairs.values()) matchedBy[e.r] = e;
    const matchedRef = new Uint8Array(real.length);
    real.forEach((r, j) => {
      const e = matchedBy[j];
      if (!e) return;
      matchedRef[j] = 1;
      out.tp.push({ ref: r.id, pred: kept[e.p]!.id, value: e.v });
    });
    out.fn.push(...real.filter((_, j) => !matchedRef[j]).map((r) => r.id));
    const leftover = kept.map((_, i) => i).filter((i) => !pairs.has(i));
    const onIgnored = new Set(edgesOf(leftover.map((i) => kept[i]!), ignored, rule, metric, index).map((e) => leftover[e.p]!));
    const onMatched = new Set<number>();
    for (const e of edges) if (!pairs.has(e.p) && matchedRef[e.r]) onMatched.add(e.p);
    for (const i of leftover) {
      const id = kept[i]!.id;
      if (onIgnored.has(i)) out.absorbed.push(id);
      else if (rule.duplicates === 'ignore' && onMatched.has(i)) out.duplicates.push(id);
      else out.fp.push(id);
    }
  }
  // Each image's lists are in id order already; findings on several images need one more sort.
  if (keys.length > 1) {
    out.tp.sort((a, b) => cmp(a.ref, b.ref));
    for (const l of [out.fn, out.fp, out.duplicates, out.absorbed, out.belowThreshold, out.outside.refs, out.outside.preds, out.ignoredRefs]) l.sort();
  }
  const u = rule.unitFromFindings;
  if (u) {
    // The highest score at which at least minFindings findings on at least minImages images remain.
    predsIn.sort((a, b) => b.p.score - a.p.score || cmp(a.p.id, b.p.id));
    const images = new Set<string>();
    let productScore: number | null = null;
    for (let k = 0; k < predsIn.length; k++) {
      images.add(predsIn[k]!.image);
      if (k + 1 >= u.minFindings && images.size >= u.minImages) {
        productScore = predsIn[k]!.p.score;
        break;
      }
    }
    const op = rule.operatingPoint;
    out.unit = { referencePositive, productScore, productPositive: productScore !== null && (!op || meets(productScore, op)) };
  }
  return out;
}

/** Match every case, in case id order, with totals. Either every product finding has a score or none does. */
export function matchCases(cases: readonly MatchCaseInput[], rule: MatchRule, ctx: MatchContext = {}): MatchResult {
  let total = 0;
  let unscored = 0;
  for (const c of cases) {
    total += c.preds.length;
    for (const p of c.preds) if (p.score === undefined) unscored++;
  }
  if (unscored > 0 && unscored < total) {
    throw new Error(`${unscored} of ${total} product findings have no score. Give every finding a score, or none, so they can be ranked.`);
  }
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.caseId)) throw new Error('A case is listed twice.');
    ids.add(c.caseId);
  }
  const out = [...cases].sort((a, b) => cmp(a.caseId, b.caseId)).map((c) => matchCase(c, rule, ctx));
  const sum = (f: (o: CaseOutcome) => number) => out.reduce((s, o) => s + f(o), 0);
  const tp = sum((o) => o.tp.length);
  const fn = sum((o) => o.fn.length);
  const fp = sum((o) => o.fp.length);
  return {
    cases: out,
    totals: {
      units: out.length,
      tp,
      fp,
      fn,
      duplicates: sum((o) => o.duplicates.length),
      absorbed: sum((o) => o.absorbed.length),
      findingSensitivity: tp + fn === 0 ? NaN : tp / (tp + fn),
      falseFindingsPerUnit: out.length === 0 ? NaN : fp / out.length,
    },
  };
}
