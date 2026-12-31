/**
 * Built-in tissue detection and slide QC (#C1): a classical, transparent
 * baseline. Every rule is a threshold on a plain colour or sharpness
 * measure, listed in {@link QC_DEFAULTS} and shown in the panel.
 *
 * - Tissue: pixels darker than bare glass (Otsu's threshold of the
 *   luminance, kept within a sensible band) or clearly coloured, cleaned of
 *   specks and small holes. Glass, label and slide edges are not tissue.
 * - Pen mark: strongly saturated green or blue ink (hues no H&E or
 *   haematoxylin-DAB stain gives at low power), and near-black ink.
 * - Fold: tissue much more saturated and darker than the slide's own tissue
 *   (saturation minus value, as in the fold literature), in patches.
 * - Bubble: round holes in the tissue with a dark rim (the edge of trapped
 *   air under the coverslip). A weak rule: few bubbles are found by colour.
 * - Blur: per tile, the mean squared gradient of the luminance (Tenengrad)
 *   read at 0.5 µm per pixel, below a threshold.
 * - Out of focus: a slide whose blurred share of tissue tiles is large.
 * - Evaluable: enough tissue, and artefacts cover at most a set share of it,
 *   and the slide is not out of focus. Each reason is given.
 *
 * Masks are worked out on a low-power picture of the whole slide; blur on
 * tiles read nearer full resolution. Pure: no DOM, no storage, no network.
 */
import { close, dilate, fillHoles, connectedComponents, open, otsuThreshold, removeSmall, type Size } from './morphology';

/** The flag classes this baseline gives, in the slide-QC evaluation's spelling. */
export const BASELINE_QC_CLASSES = ['no-tissue', 'blur', 'out-of-focus', 'fold', 'pen-mark', 'bubble'] as const;
export type BaselineQcClass = (typeof BASELINE_QC_CLASSES)[number];

export interface QcSettings {
  /** Least tissue for an evaluable slide, mm². */
  minTissueMm2: number;
  /** Most of the tissue that artefacts (pen, fold, bubble, blurred tiles) may cover for an evaluable slide, 0..1. */
  maxArtefactShare: number;
  /** A tile is blurred below this sharpness (mean squared luminance gradient, 8-bit units², read at 0.5 µm per pixel). */
  blurBelow: number;
  /** The slide is out of focus when at least this share of its tissue tiles is blurred, 0..1. */
  outOfFocusShare: number;
  /** A tile is flagged for an artefact covering at least this share of its tissue, 0..1. */
  tileArtefactShare: number;
  /** A tile counts as tissue (and is checked for blur) with at least this share of tissue, 0..1. */
  tileTissueShare: number;
  /** Least saturation of pen ink, 0..1. */
  penSaturation: number;
  /** A fold is tissue whose saturation minus value is at least this much above the tissue's median. */
  foldMargin: number;
}

export const QC_DEFAULTS: Readonly<QcSettings> = Object.freeze({
  minTissueMm2: 0.5,
  maxArtefactShare: 0.5,
  blurBelow: 400,
  outOfFocusShare: 0.25,
  tileArtefactShare: 0.25,
  tileTissueShare: 0.1,
  penSaturation: 0.4,
  foldMargin: 0.35,
});

/** An RGBA picture of a level-0 rectangle, with its µm per picture pixel. */
export interface QcPicture extends Size {
  rgba: Uint8ClampedArray | Uint8Array;
  /** µm per picture pixel, each axis. */
  mppX: number;
  mppY: number;
}

export interface QcMasks extends Size {
  tissue: Uint8Array;
  pen: Uint8Array;
  fold: Uint8Array;
  bubble: Uint8Array;
  /** The luminance below which a pixel is tissue (Otsu's, kept within 160..235). */
  glassBelow: number;
}

interface Hsv {
  /** Degrees, 0..360; NaN for greys. */
  h: Float32Array;
  s: Float32Array;
  v: Float32Array;
  lum: Float32Array;
}

function hsv(p: QcPicture): Hsv {
  const n = p.width * p.height;
  const h = new Float32Array(n);
  const s = new Float32Array(n);
  const v = new Float32Array(n);
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = p.rgba[i * 4]!;
    const g = p.rgba[i * 4 + 1]!;
    const b = p.rgba[i * 4 + 2]!;
    const a = p.rgba[i * 4 + 3]!;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const d = mx - mn;
    // Transparent pixels (outside the slide) read as glass.
    if (a < 128) {
      h[i] = NaN;
      s[i] = 0;
      v[i] = 1;
      lum[i] = 255;
      continue;
    }
    v[i] = mx / 255;
    s[i] = mx === 0 ? 0 : d / mx;
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    if (d === 0) h[i] = NaN;
    else if (mx === r) h[i] = (60 * ((g - b) / d) + 360) % 360;
    else if (mx === g) h[i] = 60 * ((b - r) / d) + 120;
    else h[i] = 60 * ((r - g) / d) + 240;
  }
  return { h, s, v, lum };
}

function median(values: Float32Array, mask: Uint8Array): number {
  const hist = new Float64Array(2001);
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    if (!mask[i]) continue;
    const b = Math.round((Math.min(1, Math.max(-1, values[i]!)) + 1) * 1000);
    hist[b]!++;
    n++;
  }
  if (n === 0) return 0;
  let c = 0;
  for (let b = 0; b < hist.length; b++) {
    c += hist[b]!;
    if (c >= n / 2) return b / 1000 - 1;
  }
  return 0;
}

/** Pixels per µm-sized structuring radius, at least 1. */
const px = (um: number, mpp: number) => Math.max(1, Math.round(um / mpp));

/** Tissue, pen, fold and bubble masks of a low-power picture of the slide. */
export function qcMasks(p: QcPicture, settings: QcSettings = QC_DEFAULTS): QcMasks {
  const size = { width: p.width, height: p.height };
  const n = p.width * p.height;
  const { h, s, v, lum } = hsv(p);

  // Pen: green to blue ink, strongly saturated; near-black ink.
  const pen = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const hue = h[i]!;
    if ((hue >= 70 && hue <= 235 && s[i]! >= settings.penSaturation && v[i]! <= 0.95) || lum[i]! < 35) pen[i] = 1;
  }
  const penClean = removeSmall(open(pen, size, 1), size, Math.max(4, Math.round(2500 / (p.mppX * p.mppY))));

  // Tissue: darker than glass, or coloured.
  let t = otsuThreshold(lum, 0, 255);
  t = Math.min(235, Math.max(160, t ?? 220));
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (!penClean[i] && (lum[i]! < t || s[i]! > 0.18) && lum[i]! >= 35) raw[i] = 1;
  const rx = px(12, p.mppX);
  const ry = px(12, p.mppY);
  let tissue = close(open(raw, size, Math.max(1, rx >> 1), Math.max(1, ry >> 1)), size, rx, ry);
  const holeArea = Math.round(20000 / (p.mppX * p.mppY));
  tissue = fillHoles(tissue, size, holeArea);
  tissue = removeSmall(tissue, size, Math.max(8, Math.round(10000 / (p.mppX * p.mppY))));
  for (let i = 0; i < n; i++) if (penClean[i]) tissue[i] = 0;

  // Fold: saturation minus value well above the tissue's median.
  const sv = new Float32Array(n);
  for (let i = 0; i < n; i++) sv[i] = s[i]! - v[i]!;
  const med = median(sv, tissue);
  const fold = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (tissue[i] && sv[i]! >= med + settings.foldMargin) fold[i] = 1;
  const foldClean = removeSmall(open(fold, size, 1), size, Math.max(4, Math.round(5000 / (p.mppX * p.mppY))));

  // Bubble: round holes inside the tissue's outline with a dark rim.
  const bubble = bubbles(tissue, lum, size, p);

  return { ...size, tissue, pen: penClean, fold: foldClean, bubble, glassBelow: t };
}

/** Round holes enclosed by tissue whose rim is darker than the tissue around. */
function bubbles(tissue: Uint8Array, lum: Float32Array, size: Size, p: QcPicture): Uint8Array {
  const n = size.width * size.height;
  const filled = fillHoles(tissue, size);
  const holes = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (filled[i] && !tissue[i]) holes[i] = 1;
  const c = connectedComponents(holes, size);
  const out = new Uint8Array(n);
  if (c.count === 0) return out;
  const minArea = Math.round(2000 / (p.mppX * p.mppY));
  // Bounding boxes and the rim (one dilation step) of each hole.
  const minX = new Int32Array(c.count + 1).fill(size.width);
  const minY = new Int32Array(c.count + 1).fill(size.height);
  const maxX = new Int32Array(c.count + 1).fill(-1);
  const maxY = new Int32Array(c.count + 1).fill(-1);
  for (let i = 0; i < n; i++) {
    const l = c.labels[i]!;
    if (!l) continue;
    const x = i % size.width;
    const y = (i - x) / size.width;
    if (x < minX[l]!) minX[l] = x;
    if (y < minY[l]!) minY[l] = y;
    if (x > maxX[l]!) maxX[l] = x;
    if (y > maxY[l]!) maxY[l] = y;
  }
  const rim = dilate(holes, size, 2);
  const rimSum = new Float64Array(c.count + 1);
  const rimN = new Float64Array(c.count + 1);
  let tissueSum = 0;
  let tissueN = 0;
  for (let i = 0; i < n; i++) if (tissue[i]) {
    tissueSum += lum[i]!;
    tissueN++;
  }
  const tissueMean = tissueN ? tissueSum / tissueN : 255;
  // The rim pixel belongs to the hole whose label is nearest; a 5 × 5 search is enough.
  for (let i = 0; i < n; i++) {
    if (!rim[i] || holes[i] || !tissue[i]) continue;
    const x = i % size.width;
    const y = (i - x) / size.width;
    let l = 0;
    for (let dy = -2; dy <= 2 && !l; dy++)
      for (let dx = -2; dx <= 2 && !l; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < size.width && yy < size.height) l = c.labels[yy * size.width + xx]!;
      }
    if (!l) continue;
    rimSum[l]! += lum[i]!;
    rimN[l]!++;
  }
  for (let l = 1; l <= c.count; l++) {
    const area = c.areas[l]!;
    if (area < minArea) continue;
    const bw = maxX[l]! - minX[l]! + 1;
    const bh = maxY[l]! - minY[l]! + 1;
    // Round: fills most of its bounding ellipse, and not elongated.
    const roundness = area / ((Math.PI / 4) * bw * bh);
    const aspect = Math.min(bw, bh) / Math.max(bw, bh);
    const rimMean = rimN[l] ? rimSum[l]! / rimN[l]! : 255;
    if (roundness >= 0.8 && aspect >= 0.6 && rimMean < tissueMean - 20) {
      for (let i = 0; i < n; i++) if (c.labels[i] === l) out[i] = 1;
    }
  }
  return out;
}

/** Tissue pixels of a tile read nearer full resolution: darker than glass or coloured, not ink. */
function tileTissueMask(p: Pick<QcPicture, 'rgba' | 'width' | 'height'>, glassBelow: number): Uint8Array {
  const n = p.width * p.height;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = p.rgba[i * 4]!;
    const g = p.rgba[i * 4 + 1]!;
    const b = p.rgba[i * 4 + 2]!;
    if (p.rgba[i * 4 + 3]! < 128) continue;
    const mx = Math.max(r, g, b);
    const s = mx === 0 ? 0 : (mx - Math.min(r, g, b)) / mx;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if ((lum < glassBelow || s > 0.18) && lum >= 35) out[i] = 1;
  }
  return out;
}

/**
 * The sharpness of a tile: the mean squared gradient of the luminance
 * (central differences across and down, the Tenengrad measure without its
 * Sobel smoothing), on the pixels `mask` keeps (all when no mask). Low for a
 * blurred tile; higher for a sharp one. Null when there are too few pixels
 * or no contrast to judge. It depends on the resolution it is read at
 * (see qc-run.ts) and on how strongly the slide is stained.
 */
export function tileSharpness(p: Pick<QcPicture, 'rgba' | 'width' | 'height'>, mask?: Uint8Array): number | null {
  const { width: w, height: h, rgba } = p;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
  let n = 0;
  let t = 0;
  let g = 0;
  let g2 = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (mask && !mask[i]) continue;
      const gx = lum[i + 1]! - lum[i - 1]!;
      const gy = lum[i + w]! - lum[i - w]!;
      n++;
      t += gx * gx + gy * gy;
      g += lum[i]!;
      g2 += lum[i]! * lum[i]!;
    }
  if (n < 64) return null;
  const lumVar = g2 / n - (g / n) ** 2;
  if (lumVar < 4) return null;
  return t / n;
}

/** One tile on the QC grid: its top-left corner in level-0 pixels and what was found. */
export interface QcTile {
  x: number;
  y: number;
  /** Share of the tile that is tissue, 0..1. */
  tissue: number;
  /** Sharpness, or null when not measured (too little tissue or contrast). */
  sharpness: number | null;
  flags: BaselineQcClass[];
}

export interface QcReport {
  /** Tissue area, mm². */
  tissueMm2: number;
  /** Share of the tissue under each artefact, 0..1 (blur: share of tissue tiles blurred). */
  share: { pen: number; fold: number; bubble: number; blur: number };
  /** Share of tissue under any artefact, 0..1. */
  artefactShare: number;
  outOfFocus: boolean;
  evaluable: boolean;
  /** Why the slide is not evaluable, in words; empty when it is. */
  reasons: string[];
  /** Slide-level flags. */
  flags: BaselineQcClass[];
  tiles: QcTile[];
  tileSizePx: number;
  settings: QcSettings;
}

/** How the QC's low-power picture maps to level 0. */
export interface QcGeometry {
  /** Slide size in level-0 pixels. */
  width: number;
  height: number;
  /** Level-0 µm per pixel. */
  mppX: number;
  mppY: number;
}

/**
 * The QC report from the masks of the low-power picture (covering the whole
 * slide) and the sharpness of each tile on the grid of `tileSizePx` level-0
 * pixels (`sharpness(x, y)` for the tile at that corner; null when not
 * measured). Tiles are listed row by row from the top-left corner.
 */
export function qcReport(
  masks: QcMasks,
  slide: QcGeometry,
  tileSizePx: number,
  sharpness: ReadonlyMap<string, number | null>,
  settings: QcSettings = QC_DEFAULTS,
): QcReport {
  const sx = masks.width / slide.width;
  const sy = masks.height / slide.height;
  const pxArea = (slide.mppX / sx) * (slide.mppY / sy);
  let tissueN = 0;
  let pen = 0;
  let fold = 0;
  let bubble = 0;
  for (let i = 0; i < masks.tissue.length; i++) {
    if (masks.pen[i]) pen++;
    if (!masks.tissue[i] && !masks.bubble[i]) continue;
    tissueN++;
    if (masks.fold[i]) fold++;
    if (masks.bubble[i]) bubble++;
  }
  const tissueMm2 = (tissueN * pxArea) / 1e6;
  const cols = Math.ceil(slide.width / tileSizePx);
  const rows = Math.ceil(slide.height / tileSizePx);
  const tiles: QcTile[] = [];
  let tissueTiles = 0;
  let blurred = 0;
  const any = new Uint8Array(masks.tissue.length);
  for (let i = 0; i < any.length; i++) any[i] = masks.fold[i] || masks.bubble[i] ? 1 : 0;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x = c * tileSizePx;
      const y = r * tileSizePx;
      const x0 = Math.floor(x * sx);
      const y0 = Math.floor(y * sy);
      const x1 = Math.max(x0 + 1, Math.min(masks.width, Math.ceil(Math.min(slide.width, x + tileSizePx) * sx)));
      const y1 = Math.max(y0 + 1, Math.min(masks.height, Math.ceil(Math.min(slide.height, y + tileSizePx) * sy)));
      let all = 0;
      let t = 0;
      let tp = 0;
      let tf = 0;
      let tb = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = yy * masks.width + xx;
          all++;
          if (masks.pen[i]) tp++;
          if (masks.tissue[i] || masks.bubble[i]) {
            t++;
            if (masks.fold[i]) tf++;
            if (masks.bubble[i]) tb++;
          }
        }
      const share = all ? t / all : 0;
      const flags: BaselineQcClass[] = [];
      const sharp = sharpness.get(`${x},${y}`) ?? null;
      const hasTissue = share >= settings.tileTissueShare;
      if (hasTissue) {
        tissueTiles++;
        if (sharp !== null && sharp < settings.blurBelow) {
          flags.push('blur');
          blurred++;
          for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) any[yy * masks.width + xx] = 1;
        }
        if (tf / t >= settings.tileArtefactShare) flags.push('fold');
        if (tb / t >= settings.tileArtefactShare) flags.push('bubble');
      }
      if (all && tp / all >= settings.tileArtefactShare / 2) flags.push('pen-mark');
      tiles.push({ x, y, tissue: share, sharpness: sharp, flags: BASELINE_QC_CLASSES.filter((k) => flags.includes(k)) });
    }
  let anyN = 0;
  for (let i = 0; i < any.length; i++) if (any[i] && (masks.tissue[i] || masks.bubble[i])) anyN++;
  const of = (k: number) => (tissueN ? k / tissueN : 0);
  const share = { pen: tissueN ? pen / (tissueN + pen) : pen > 0 ? 1 : 0, fold: of(fold), bubble: of(bubble), blur: tissueTiles ? blurred / tissueTiles : 0 };
  // Pen over tissue removes it from the tissue mask, so it counts in full.
  const artefactShare = tissueN + pen ? Math.min(1, (anyN + pen) / (tissueN + pen)) : 0;
  const outOfFocus = tissueTiles > 0 && share.blur >= settings.outOfFocusShare;
  const reasons: string[] = [];
  if (tissueMm2 < settings.minTissueMm2) reasons.push(`Too little tissue: ${fmt(tissueMm2)} mm², less than ${settings.minTissueMm2} mm².`);
  if (outOfFocus) reasons.push(`Out of focus: ${pct(share.blur)} of tissue tiles are blurred (${pct(settings.outOfFocusShare)} or more).`);
  if (artefactShare > settings.maxArtefactShare) reasons.push(`Artefacts cover ${pct(artefactShare)} of the tissue, more than ${pct(settings.maxArtefactShare)}.`);
  const flags: BaselineQcClass[] = [];
  if (tissueMm2 < settings.minTissueMm2) flags.push('no-tissue');
  for (const k of ['blur', 'fold', 'pen-mark', 'bubble'] as const) if (tiles.some((t) => t.flags.includes(k))) flags.push(k);
  if (outOfFocus) flags.push('out-of-focus');
  return {
    tissueMm2,
    share,
    artefactShare,
    outOfFocus,
    evaluable: reasons.length === 0,
    reasons,
    flags: BASELINE_QC_CLASSES.filter((k) => flags.includes(k)),
    tiles,
    tileSizePx,
    settings: { ...settings },
  };
}

const fmt = (v: number) => (v >= 10 ? v.toFixed(1) : v.toFixed(2));
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Overlay colours of the QC mask, "#rrggbb" with an alpha 0..255. */
export const QC_OVERLAY_COLOURS = {
  tissue: [46, 160, 67, 70],
  pen: [200, 0, 200, 190],
  fold: [255, 140, 0, 190],
  bubble: [0, 190, 220, 190],
  blur: [240, 210, 0, 150],
} as const;

/**
 * The QC mask as an RGBA picture of the masks' size: tissue light green,
 * pen magenta, fold orange, bubble cyan, blurred tiles yellow. Later layers
 * paint over earlier ones.
 */
export function qcOverlay(masks: QcMasks, report: QcReport, slide: QcGeometry): Uint8ClampedArray {
  const { width: w, height: h } = masks;
  const out = new Uint8ClampedArray(w * h * 4);
  const paint = (i: number, c: readonly number[]) => {
    out[i * 4] = c[0]!;
    out[i * 4 + 1] = c[1]!;
    out[i * 4 + 2] = c[2]!;
    out[i * 4 + 3] = c[3]!;
  };
  for (let i = 0; i < w * h; i++) if (masks.tissue[i]) paint(i, QC_OVERLAY_COLOURS.tissue);
  const sx = w / slide.width;
  const sy = h / slide.height;
  for (const t of report.tiles) {
    if (!t.flags.includes('blur')) continue;
    const x0 = Math.floor(t.x * sx);
    const y0 = Math.floor(t.y * sy);
    const x1 = Math.min(w, Math.ceil((t.x + report.tileSizePx) * sx));
    const y1 = Math.min(h, Math.ceil((t.y + report.tileSizePx) * sy));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (masks.tissue[y * w + x]) paint(y * w + x, QC_OVERLAY_COLOURS.blur);
  }
  for (let i = 0; i < w * h; i++) {
    if (masks.fold[i]) paint(i, QC_OVERLAY_COLOURS.fold);
    if (masks.bubble[i]) paint(i, QC_OVERLAY_COLOURS.bubble);
    if (masks.pen[i]) paint(i, QC_OVERLAY_COLOURS.pen);
  }
  return out;
}

/**
 * The report as a QC flags file for the slide-QC evaluation (one product's
 * flags, eval/slide-qc.ts): a CSV with `slide_id`, `x`, `y` and `flag` per
 * tile (or `slide_id` and `flag` per slide), one row per flag and one row
 * with an empty flag for a tile assessed and not flagged. Only the plan's
 * flag classes are written; a baseline class the plan does not list is left
 * out, so the file never refuses. `productId` fills a product column.
 */
export function qcFlagsCsv(
  report: QcReport,
  args: { slideId: string; unit: 'slide' | 'tile'; flagClasses: readonly string[]; productId?: string },
): string {
  const keep = new Set(args.flagClasses);
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const prod = args.productId !== undefined ? `,${cell(args.productId)}` : '';
  const head = args.unit === 'tile' ? 'slide_id,x,y,flag' : 'slide_id,flag';
  const lines = [`${head}${args.productId !== undefined ? ',product' : ''}`];
  const id = cell(args.slideId);
  if (args.unit === 'slide') {
    const f = report.flags.filter((k) => keep.has(k));
    if (f.length === 0) lines.push(`${id},${prod}`);
    for (const k of f) lines.push(`${id},${k}${prod}`);
  } else {
    for (const t of report.tiles) {
      const f = t.flags.filter((k) => keep.has(k));
      if (f.length === 0) lines.push(`${id},${t.x},${t.y},${prod}`);
      for (const k of f) lines.push(`${id},${t.x},${t.y},${k}${prod}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The sharpness of each tile rectangle of a block picture (pixels of the block), on its tissue pixels. */
function blockSharpness(p: Pick<QcPicture, 'rgba' | 'width' | 'height'>, glassBelow: number, tiles: readonly { x: number; y: number; w: number; h: number }[]): (number | null)[] {
  return tiles.map((t) => {
    if (t.w < 8 || t.h < 8) return null;
    const rgba = new Uint8ClampedArray(t.w * t.h * 4);
    for (let y = 0; y < t.h; y++) rgba.set(p.rgba.subarray(((t.y + y) * p.width + t.x) * 4, ((t.y + y) * p.width + t.x + t.w) * 4), y * t.w * 4);
    const tile = { rgba, width: t.w, height: t.h };
    return tileSharpness(tile, tileTissueMask(tile, glassBelow));
  });
}

/** The arithmetic of the slide QC, run where it is called (the worker uses it as it is). */
export const QC_COMPUTE = { masks: qcMasks, sharpness: blockSharpness, report: qcReport };
