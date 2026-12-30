// Region reader for slides stored as separately encoded images placed on a
// canvas: MRXS camera tiles, CZI subblocks, and the levels of a stand-alone
// JPEG 2000 image. Each pyramid level is a list of pieces (a rectangle of a
// decoded image put at a position in the level). Pieces may overlap or leave
// gaps; gaps come back transparent.
//
// Resampling is plain JavaScript (no canvas), so the same code runs in the
// viewer, in the inference worker and in Node:
//   - shrinking: every source pixel is added to the target pixel its centre
//     falls in, and each target pixel is the mean of what it received (a box
//     filter), so tiles from different pieces blend at their seams;
//   - enlarging: each target pixel takes the source pixel under its centre.
// Decoded images are kept in a least-recently-used cache.

import type { SlideMetadata, TileBitmap } from '../../../types';
import { maxOf } from '../../stats/extent';

export interface RgbaImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface MosaicImage {
  /** Unique within the slide; the cache key. */
  key: string;
  decode(): Promise<RgbaImage>;
}

export interface MosaicPiece {
  /** Destination rectangle in this level's pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Top-left of the piece inside the decoded image. */
  srcX: number;
  srcY: number;
  image: MosaicImage;
}

export interface MosaicLevel {
  width: number;
  height: number;
  /** Level-0 pixels per level pixel. */
  downsample: number;
  pieces: MosaicPiece[];
}

export interface Mosaic {
  readRegion(
    x0: number,
    y0: number,
    w: number,
    h: number,
    targetW: number,
    targetH: number
  ): Promise<TileBitmap>;
  /** Forget decoded images (after a display change). */
  clearCache(): void;
  levelMeta(): Pick<SlideMetadata, 'levels' | 'downsamples' | 'levelDims'>;
}

interface IndexedLevel extends MosaicLevel {
  cell: number;
  buckets: Map<number, number[]> | null;
  cols: number;
}

const DEFAULT_CACHE_BYTES = 192 * 1024 * 1024;
const PARALLEL_DECODES = 6;

/** `levels` must be sorted finest first; level 0 has downsample 1. */
export function createMosaic(levels: MosaicLevel[], opts: { cacheBytes?: number } = {}): Mosaic {
  if (levels.length === 0) throw new Error('A mosaic needs at least one level.');
  const indexed: IndexedLevel[] = levels.map((l) => {
    const cell = Math.max(64, maxOf(l.pieces.slice(0, 64).map((p) => Math.max(p.w, p.h))));
    return { ...l, cell, buckets: null, cols: Math.ceil(l.width / cell) + 1 };
  });
  const cache = new ImageCache(opts.cacheBytes ?? DEFAULT_CACHE_BYTES);

  return {
    async readRegion(x0, y0, w, h, targetW, targetH) {
      const requested = Math.max(w / targetW, h / targetH);
      let lvl = indexed[0]!;
      for (const l of indexed) if (l.downsample <= requested * 1.001) lvl = l;
      return composite(lvl, cache, x0, y0, w, h, targetW, targetH);
    },
    clearCache() {
      cache.clear();
    },
    levelMeta() {
      return {
        levels: levels.length,
        downsamples: levels.map((l) => l.downsample),
        levelDims: levels.map((l) => [l.width, l.height] as [number, number]),
      };
    },
  };
}

function piecesIn(lvl: IndexedLevel, x0: number, y0: number, x1: number, y1: number): MosaicPiece[] {
  if (!lvl.buckets) {
    lvl.buckets = new Map();
    lvl.pieces.forEach((p, i) => {
      const cx0 = Math.max(0, Math.floor(p.x / lvl.cell));
      const cy0 = Math.max(0, Math.floor(p.y / lvl.cell));
      const cx1 = Math.max(cx0, Math.floor((p.x + p.w - 1) / lvl.cell));
      const cy1 = Math.max(cy0, Math.floor((p.y + p.h - 1) / lvl.cell));
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= Math.min(cx1, lvl.cols - 1); cx++) {
          const k = cy * lvl.cols + cx;
          const list = lvl.buckets!.get(k);
          if (list) list.push(i);
          else lvl.buckets!.set(k, [i]);
        }
      }
    });
  }
  const seen = new Set<number>();
  const out: MosaicPiece[] = [];
  const cx0 = Math.max(0, Math.floor(x0 / lvl.cell));
  const cy0 = Math.max(0, Math.floor(y0 / lvl.cell));
  const cx1 = Math.min(lvl.cols - 1, Math.floor((x1 - 1) / lvl.cell));
  const cy1 = Math.floor((y1 - 1) / lvl.cell);
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      for (const i of lvl.buckets.get(cy * lvl.cols + cx) ?? []) {
        if (seen.has(i)) continue;
        seen.add(i);
        const p = lvl.pieces[i]!;
        if (p.x < x1 && p.x + p.w > x0 && p.y < y1 && p.y + p.h > y0) out.push(p);
      }
    }
  }
  return out;
}

/** Target index range [a, b) that source coordinate `p` contributes to. */
function axisRange(p: number, f0: number, scale: number, n: number): [number, number] {
  if (scale >= 1) {
    const t = Math.floor((p + 0.5 - f0) / scale);
    return t >= 0 && t < n ? [t, t + 1] : [0, 0];
  }
  const a = Math.max(0, Math.ceil((p - f0) / scale - 0.5));
  const b = Math.min(n, Math.ceil((p + 1 - f0) / scale - 0.5));
  return a < b ? [a, b] : [0, 0];
}

async function composite(
  lvl: IndexedLevel,
  cache: ImageCache,
  x0: number,
  y0: number,
  w: number,
  h: number,
  targetW: number,
  targetH: number
): Promise<TileBitmap> {
  const out = new Uint8ClampedArray(targetW * targetH * 4);
  const ds = lvl.downsample;
  const fx0 = x0 / ds;
  const fy0 = y0 / ds;
  const sx = w / ds / targetW;
  const sy = h / ds / targetH;
  const wx0 = Math.max(0, Math.floor(fx0));
  const wy0 = Math.max(0, Math.floor(fy0));
  const wx1 = Math.min(lvl.width, Math.ceil((x0 + w) / ds));
  const wy1 = Math.min(lvl.height, Math.ceil((y0 + h) / ds));
  if (wx1 <= wx0 || wy1 <= wy0) return { width: targetW, height: targetH, rgba: out };

  // Per source column / row: which target columns / rows it lands in.
  const colA = new Int32Array(wx1 - wx0);
  const colB = new Int32Array(wx1 - wx0);
  const countX = new Uint32Array(targetW);
  for (let px = wx0; px < wx1; px++) {
    const [a, b] = axisRange(px, fx0, sx, targetW);
    colA[px - wx0] = a;
    colB[px - wx0] = b;
    for (let t = a; t < b; t++) countX[t]!++;
  }
  const rowA = new Int32Array(wy1 - wy0);
  const rowB = new Int32Array(wy1 - wy0);
  const countY = new Uint32Array(targetH);
  for (let py = wy0; py < wy1; py++) {
    const [a, b] = axisRange(py, fy0, sy, targetH);
    rowA[py - wy0] = a;
    rowB[py - wy0] = b;
    for (let t = a; t < b; t++) countY[t]!++;
  }

  const sum = new Float32Array(targetW * targetH * 4);
  const covered = new Uint32Array(targetW * targetH);
  const pieces = piecesIn(lvl, wx0, wy0, wx1, wy1);
  for (let i = 0; i < pieces.length; i += PARALLEL_DECODES) {
    const batch = pieces.slice(i, i + PARALLEL_DECODES);
    const images = await Promise.all(batch.map((p) => cache.get(p.image)));
    batch.forEach((p, j) => accumulate(p, images[j]!));
  }

  function accumulate(p: MosaicPiece, img: RgbaImage): void {
    const px0 = Math.max(wx0, p.x, p.x - p.srcX);
    const py0 = Math.max(wy0, p.y, p.y - p.srcY);
    const px1 = Math.min(wx1, p.x + p.w, p.x - p.srcX + img.width);
    const py1 = Math.min(wy1, p.y + p.h, p.y - p.srcY + img.height);
    for (let py = py0; py < py1; py++) {
      const ta = rowA[py - wy0]!;
      const tb = rowB[py - wy0]!;
      if (ta >= tb) continue;
      const srcRow = (py - p.y + p.srcY) * img.width;
      for (let px = px0; px < px1; px++) {
        const ca = colA[px - wx0]!;
        const cb = colB[px - wx0]!;
        if (ca >= cb) continue;
        const s = (srcRow + px - p.x + p.srcX) * 4;
        const r = img.rgba[s]!;
        const g = img.rgba[s + 1]!;
        const b = img.rgba[s + 2]!;
        const a = img.rgba[s + 3]!;
        for (let ty = ta; ty < tb; ty++) {
          for (let tx = ca; tx < cb; tx++) {
            const t = ty * targetW + tx;
            sum[t * 4] += r;
            sum[t * 4 + 1] += g;
            sum[t * 4 + 2] += b;
            sum[t * 4 + 3] += a;
            covered[t]!++;
          }
        }
      }
    }
  }

  for (let ty = 0; ty < targetH; ty++) {
    for (let tx = 0; tx < targetW; tx++) {
      const t = ty * targetW + tx;
      const n = covered[t]!;
      if (n === 0) continue;
      const o = t * 4;
      out[o] = sum[o]! / n;
      out[o + 1] = sum[o + 1]! / n;
      out[o + 2] = sum[o + 2]! / n;
      // Partly covered target pixels (slide edges, gaps) fade out.
      out[o + 3] = sum[o + 3]! / Math.max(n, countX[tx]! * countY[ty]!);
    }
  }
  return { width: targetW, height: targetH, rgba: out };
}

/** Decoded images by key, least recently used dropped first. */
class ImageCache {
  private entries = new Map<string, Promise<RgbaImage>>();
  private sizes = new Map<string, number>();
  private bytes = 0;

  constructor(private readonly limit: number) {}

  get(image: MosaicImage): Promise<RgbaImage> {
    const hit = this.entries.get(image.key);
    if (hit) {
      this.entries.delete(image.key);
      this.entries.set(image.key, hit);
      return hit;
    }
    const p = image.decode();
    this.entries.set(image.key, p);
    p.then(
      (img) => {
        if (this.entries.get(image.key) !== p) return;
        this.sizes.set(image.key, img.rgba.byteLength);
        this.bytes += img.rgba.byteLength;
        this.evict();
      },
      () => this.entries.delete(image.key)
    );
    return p;
  }

  clear(): void {
    this.entries.clear();
    this.sizes.clear();
    this.bytes = 0;
  }

  private evict(): void {
    for (const key of this.entries.keys()) {
      if (this.bytes <= this.limit || this.entries.size <= 1) break;
      const size = this.sizes.get(key);
      if (size === undefined) continue; // still decoding
      this.entries.delete(key);
      this.sizes.delete(key);
      this.bytes -= size;
    }
  }
}
