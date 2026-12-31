/**
 * Biomarker scores from cells (#C3): each score with its formula and the
 * counts behind it. Research tools: numbers to compare with a reader's or a
 * product's, never a diagnosis.
 *
 * The cells come from the built-in nuclei baseline (cells-run.ts) or from an
 * imported cell file (GeoJSON points with a class and, where given, a bin).
 * A cell is counted (not excluded) and has a bin 0 to 3; for a membrane
 * score, also how much of its ring is stained; for TPS and CPS, its kind
 * (tumour cell, lymphocyte, macrophage, other).
 *
 * The formulas:
 * - Ki-67 index: positive (1+ or more) over counted tumour nuclei, in %.
 * - H-score: 1 × %1+ + 2 × %2+ + 3 × %3+ of counted cells (0 to 300).
 * - Allred: proportion score (0: none; 1: under 1%; 2: 1 to 10%; 3: over
 *   10% to a third; 4: over a third to two thirds; 5: over two thirds)
 *   plus intensity score (the mean bin of positive cells, rounded: 1 weak,
 *   2 intermediate, 3 strong); 0 when no cell is positive.
 * - Membrane 0 to 3+ (the 2018 HER2 wording, with the later low and
 *   ultralow groups): 3+ when over 10% of tumour cells have complete,
 *   intense (3+) rings; else 2+ when over 10% have complete weak to
 *   moderate rings; else 1+ when over 10% have incomplete rings; else 0,
 *   split into ultralow (some incomplete rings, at most 10%) and null (none).
 *   "Low" is 1+, or 2+ with a negative in situ test, which this cannot know.
 * - TPS: PD-L1 positive tumour cells over all tumour cells, in %.
 * - CPS: PD-L1 positive tumour cells, lymphocytes and macrophages over all
 *   tumour cells, times 100, capped at 100.
 * - Mitoses: the count in a region over its area, per mm².
 *
 * Pure: no DOM, no storage, no network.
 */

export type CellKind = 'tumour' | 'lymphocyte' | 'macrophage' | 'other';

export interface ScoreCell {
  /** Level-0 pixels. */
  x: number;
  y: number;
  /** 0 to 3; null for an excluded cell. */
  bin: 0 | 1 | 2 | 3 | null;
  /** Share of the ring stained, 0..1, when known (membrane scores). */
  ringComplete?: number;
  /** What the cell is; tumour when not known. */
  kind?: CellKind;
}

export interface Fraction {
  numerator: number;
  denominator: number;
  /** numerator / denominator × 100, or null with no denominator. */
  percent: number | null;
}

const frac = (numerator: number, denominator: number): Fraction => ({ numerator, denominator, percent: denominator ? (100 * numerator) / denominator : null });

const counted = (cells: readonly ScoreCell[]) => cells.filter((c) => c.bin !== null);
const tumour = (cells: readonly ScoreCell[]) => counted(cells).filter((c) => (c.kind ?? 'tumour') === 'tumour');

export interface Ki67Score {
  index: Fraction;
  excluded: number;
  formula: string;
}

export function ki67Index(cells: readonly ScoreCell[]): Ki67Score {
  const t = tumour(cells);
  return {
    index: frac(t.filter((c) => c.bin! >= 1).length, t.length),
    excluded: cells.length - counted(cells).length,
    formula: 'Ki-67 index = positive tumour nuclei (1+ or more) ÷ counted tumour nuclei × 100',
  };
}

export interface HScore {
  /** 0 to 300, or null with no counted cell. */
  value: number | null;
  /** Counted cells per bin, 0 to 3+. */
  bins: [number, number, number, number];
  counted: number;
  formula: string;
}

export function hScore(cells: readonly ScoreCell[]): HScore {
  const c = counted(cells);
  const bins: [number, number, number, number] = [0, 0, 0, 0];
  for (const x of c) bins[x.bin!]++;
  const n = c.length;
  return {
    value: n ? (100 * (bins[1] + 2 * bins[2] + 3 * bins[3])) / n : null,
    bins,
    counted: n,
    formula: 'H-score = 1 × %1+ + 2 × %2+ + 3 × %3+ (of counted cells, 0 to 300)',
  };
}

export interface AllredScore {
  proportion: 0 | 1 | 2 | 3 | 4 | 5;
  intensity: 0 | 1 | 2 | 3;
  total: number;
  positive: Fraction;
  formula: string;
}

/** The Allred proportion score of a positive fraction 0..1. */
export function allredProportion(p: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (p <= 0) return 0;
  if (p < 0.01) return 1;
  if (p <= 0.1) return 2;
  if (p <= 1 / 3) return 3;
  if (p <= 2 / 3) return 4;
  return 5;
}

export function allred(cells: readonly ScoreCell[]): AllredScore {
  const c = counted(cells);
  const pos = c.filter((x) => x.bin! >= 1);
  const p = c.length ? pos.length / c.length : 0;
  const proportion = allredProportion(p);
  const mean = pos.length ? pos.reduce((a, x) => a + x.bin!, 0) / pos.length : 0;
  const intensity = (pos.length ? Math.min(3, Math.max(1, Math.round(mean))) : 0) as AllredScore['intensity'];
  return {
    proportion,
    intensity,
    total: proportion + intensity,
    positive: frac(pos.length, c.length),
    formula: 'Allred = proportion score (0 to 5) + intensity score (0 to 3, the mean bin of positive cells)',
  };
}

export interface MembraneScore {
  category: '0' | '1+' | '2+' | '3+';
  /** Within 0: some incomplete rings (ultralow) or none (null). */
  zero: 'ultralow' | 'null' | null;
  /** 1+ or 2+ (2+ needs a negative in situ test, not known here). */
  low: boolean;
  completeIntense: Fraction;
  completeWeakModerate: Fraction;
  incomplete: Fraction;
  /** A ring this complete or more counts as complete. */
  completeAt: number;
  /** A ring this complete or more, and less than complete, counts as incomplete. */
  incompleteAt: number;
  formula: string;
}

export function membraneScore(cells: readonly ScoreCell[], completeAt = 0.9, incompleteAt = 0.1): MembraneScore {
  const t = tumour(cells);
  let ci = 0;
  let cwm = 0;
  let inc = 0;
  for (const c of t) {
    const r = c.ringComplete ?? 0;
    if (c.bin! < 1 || r < incompleteAt) continue;
    if (r >= completeAt) {
      if (c.bin === 3) ci++;
      else cwm++;
    } else inc++;
  }
  const n = t.length;
  const over = (k: number) => n > 0 && k / n > 0.1;
  const category: MembraneScore['category'] = over(ci) ? '3+' : over(cwm) ? '2+' : over(inc) ? '1+' : '0';
  return {
    category,
    zero: category === '0' ? (inc + cwm + ci > 0 ? 'ultralow' : 'null') : null,
    low: category === '1+' || category === '2+',
    completeIntense: frac(ci, n),
    completeWeakModerate: frac(cwm, n),
    incomplete: frac(inc, n),
    completeAt,
    incompleteAt,
    formula: '3+: complete intense rings in over 10% of tumour cells; 2+: complete weak to moderate rings in over 10%; 1+: incomplete rings in over 10%; else 0 (ultralow: some, null: none)',
  };
}

export interface PdL1Scores {
  tps: Fraction;
  /** Capped at 100; null with no tumour cell. */
  cps: number | null;
  positiveTumour: number;
  positiveLymphocytes: number;
  positiveMacrophages: number;
  tumourCells: number;
  formulaTps: string;
  formulaCps: string;
}

export function pdl1Scores(cells: readonly ScoreCell[]): PdL1Scores {
  const c = counted(cells);
  const kind = (x: ScoreCell) => x.kind ?? 'tumour';
  const t = c.filter((x) => kind(x) === 'tumour');
  const pt = t.filter((x) => x.bin! >= 1).length;
  const pl = c.filter((x) => kind(x) === 'lymphocyte' && x.bin! >= 1).length;
  const pm = c.filter((x) => kind(x) === 'macrophage' && x.bin! >= 1).length;
  return {
    tps: frac(pt, t.length),
    cps: t.length ? Math.min(100, (100 * (pt + pl + pm)) / t.length) : null,
    positiveTumour: pt,
    positiveLymphocytes: pl,
    positiveMacrophages: pm,
    tumourCells: t.length,
    formulaTps: 'TPS = PD-L1 positive tumour cells ÷ all tumour cells × 100',
    formulaCps: 'CPS = (positive tumour cells + positive lymphocytes + positive macrophages) ÷ all tumour cells × 100, at most 100',
  };
}

/** A fixed-area circle in level-0 pixels (an ellipse for pixels that are not square). */
export interface Circle {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  mm2: number;
}

/** The circle of `mm2` about a centre, for µm per pixel `mpp`. */
export function circleOf(cx: number, cy: number, mm2: number, mpp: { x: number; y: number }): Circle {
  const r = Math.sqrt((mm2 * 1e6) / Math.PI);
  return { cx, cy, rx: r / mpp.x, ry: r / mpp.y, mm2 };
}

export const inCircle = (c: Circle, x: number, y: number) => ((x - c.cx) / c.rx) ** 2 + ((y - c.cy) / c.ry) ** 2 <= 1 + 1e-12;

export interface Hotspot {
  circle: Circle;
  /** Points of `weight` inside the circle. */
  count: number;
  /** Every point inside it. */
  total: number;
}

/**
 * The fixed-area circle that holds the most points `weight` keeps, its
 * centre on a grid of a quarter radius within `bounds` (level-0 pixels;
 * the circle may reach past them). Ties go to the first centre in reading
 * order. Null with no point kept.
 */
export function hotspot(
  points: readonly { x: number; y: number }[],
  weight: (i: number) => boolean,
  mm2: number,
  mpp: { x: number; y: number },
  bounds: { x: number; y: number; width: number; height: number },
): Hotspot | null {
  const base = circleOf(0, 0, mm2, mpp);
  if (!points.some((_, i) => weight(i))) return null;
  // Points in buckets of one radius.
  const bx = base.rx;
  const by = base.ry;
  const buckets = new Map<string, number[]>();
  points.forEach((p, i) => {
    const k = `${Math.floor(p.x / bx)},${Math.floor(p.y / by)}`;
    const b = buckets.get(k);
    if (b) b.push(i);
    else buckets.set(k, [i]);
  });
  let best: Hotspot | null = null;
  const sx = bx / 4;
  const sy = by / 4;
  // At least one centre per axis, in the middle of bounds smaller than a step.
  for (let cy = bounds.y + Math.min(sy, bounds.height) / 2; cy <= bounds.y + bounds.height; cy += sy)
    for (let cx = bounds.x + Math.min(sx, bounds.width) / 2; cx <= bounds.x + bounds.width; cx += sx) {
      const c = { ...base, cx, cy };
      let count = 0;
      let total = 0;
      const gx = Math.floor(cx / bx);
      const gy = Math.floor(cy / by);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          for (const i of buckets.get(`${gx + dx},${gy + dy}`) ?? []) {
            if (!inCircle(c, points[i]!.x, points[i]!.y)) continue;
            total++;
            if (weight(i)) count++;
          }
        }
      if (!best || count > best.count) best = { circle: c, count, total };
    }
  return best;
}

export interface MitosisDensity {
  count: number;
  areaMm2: number;
  perMm2: number | null;
  formula: string;
}

export function mitosesPerArea(points: readonly { x: number; y: number }[], region: Circle | null, areaMm2: number): MitosisDensity {
  const count = region ? points.filter((p) => inCircle(region, p.x, p.y)).length : points.length;
  const area = region ? region.mm2 : areaMm2;
  return { count, areaMm2: area, perMm2: area > 0 ? count / area : null, formula: 'Mitoses per mm² = mitotic figures in the region ÷ the region’s area' };
}

/**
 * Cells from an imported GeoJSON FeatureCollection of points (level-0
 * pixels): the kind from the class name's first part ("Tumor", "Tumour",
 * "Lymphocyte", "Immune cells", "Macrophage", else other), positive when the
 * class name says Positive or the bin is 1+ or more, the bin from
 * `properties.bin` ("0" to "3+") or else 1 for positive and 0 for
 * negative, excluded for a class name of Excluded or Ignore. Outlines are
 * taken at the centre of their bounding box. Returns the cells and the
 * number of features skipped (no position, or no class).
 */
export function cellsFromGeoJson(text: string): { cells: ScoreCell[]; skipped: number } {
  const fc = JSON.parse(text) as { type?: string; features?: unknown[] };
  if (fc?.type !== 'FeatureCollection' || !Array.isArray(fc.features)) throw new Error('This is not a GeoJSON FeatureCollection.');
  const cells: ScoreCell[] = [];
  let skipped = 0;
  for (const f of fc.features as { geometry?: { type?: string; coordinates?: unknown }; properties?: Record<string, unknown> }[]) {
    const at = centreOf(f?.geometry);
    const props = f?.properties ?? {};
    const cls = props.classification as { name?: unknown } | string | undefined;
    const name = typeof cls === 'string' ? cls : typeof cls?.name === 'string' ? cls.name : null;
    if (!at || name === null) {
      skipped++;
      continue;
    }
    const lower = name.toLowerCase();
    const head = lower.split(':')[0]!.trim();
    const kind: CellKind = /tumou?r/.test(head) ? 'tumour' : /lympho|immune/.test(head) ? 'lymphocyte' : /macrophage|histiocyte/.test(head) ? 'macrophage' : head === 'positive' || head === 'negative' ? 'tumour' : 'other';
    const binText = typeof props.bin === 'string' ? props.bin : null;
    const fromText = binText ? (['0', '1+', '2+', '3+'].indexOf(binText.trim()) as -1 | 0 | 1 | 2 | 3) : -1;
    const excluded = /\b(excluded|ignore)\b/.test(lower);
    const positive = /\bpositive\b/.test(lower) || fromText >= 1;
    const bin = excluded ? null : fromText >= 0 ? fromText : positive ? 1 : 0;
    const ring = (props.measurements as Record<string, unknown> | undefined)?.['Ring: DAB complete'];
    cells.push({ x: at[0], y: at[1], bin: bin as ScoreCell['bin'], kind, ...(typeof ring === 'number' ? { ringComplete: ring } : {}) });
  }
  return { cells, skipped };
}

function centreOf(g: { type?: string; coordinates?: unknown } | undefined): [number, number] | null {
  if (!g) return null;
  const pts: number[][] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v) && v.length >= 2 && typeof v[0] === 'number' && typeof v[1] === 'number') pts.push(v as number[]);
    else if (Array.isArray(v)) v.forEach(walk);
  };
  walk(g.coordinates);
  if (!pts.length || !pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null;
  if (g.type === 'Point') return [pts[0]![0]!, pts[0]![1]!];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p[0]!);
    y0 = Math.min(y0, p[1]!);
    x1 = Math.max(x1, p[0]!);
    y1 = Math.max(y1, p[1]!);
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

/**
 * One slide's score as a slide score file (`slide_id,score`), the layout a
 * study reads for a product's or a reader's scores. A number is written with
 * up to 4 decimals; an ordinal level as its text.
 */
export function slideScoreCsv(slideId: string, score: number | string | null): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const s = score === null ? '' : typeof score === 'number' ? String(Number(score.toFixed(4))) : score;
  return `slide_id,score\n${cell(slideId)},${cell(s)}\n`;
}
