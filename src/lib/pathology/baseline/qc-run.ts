/**
 * How the slide QC reads a slide (#C1): one low-power picture of the whole
 * slide for the masks, then the tissue tiles in blocks nearer full
 * resolution for their sharpness. The reader and the arithmetic are passed
 * in, so the same steps run against a tile loader in the app (the
 * arithmetic in a worker) and against an image in the tests.
 */
import { QC_DEFAULTS, type QcGeometry, type QcMasks, type QcPicture, type QcReport, type QcSettings } from './qc';

/** Read a level-0 rectangle resampled to `tw × th`, as RGBA. */
export type RegionReader = (x: number, y: number, w: number, h: number, tw: number, th: number) => Promise<{ rgba: Uint8ClampedArray | Uint8Array; width: number; height: number }>;

/** The arithmetic, in a worker in the app. */
export interface QcCompute {
  masks(p: QcPicture, settings: QcSettings): Promise<QcMasks> | QcMasks;
  /** Sharpness of each tile of a block: `tiles` are the tiles' rectangles in the block picture's pixels. */
  sharpness(p: Pick<QcPicture, 'rgba' | 'width' | 'height'>, glassBelow: number, tiles: { x: number; y: number; w: number; h: number }[]): Promise<(number | null)[]> | (number | null)[];
  report(masks: QcMasks, slide: QcGeometry, tileSizePx: number, sharpness: Map<string, number | null>, settings: QcSettings): Promise<QcReport> | QcReport;
}

export interface QcRunOptions {
  tileSizePx: number;
  settings?: QcSettings;
  /** µm per pixel of the low-power picture; at least the slide's own. Default 8. */
  pictureMpp?: number;
  /** Longest side of the low-power picture, pixels. Default 2048. */
  pictureMax?: number;
  /** µm per pixel at which sharpness is measured; at least the slide’s own. Default 0.5. */
  sharpMpp?: number;
  signal?: AbortSignal;
  onProgress?(done: number, total: number): void;
}

/** The QC of a slide, its masks and the picture they were made on. */
export interface QcRun {
  report: QcReport;
  masks: QcMasks;
  /** µm per pixel of the masks, each axis. */
  pictureMpp: { x: number; y: number };
}

const aborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException('The slide check was stopped.', 'AbortError');
};

export async function runSlideQc(read: RegionReader, slide: QcGeometry, compute: QcCompute, opts: QcRunOptions): Promise<QcRun> {
  const settings = opts.settings ?? QC_DEFAULTS;
  const tile = opts.tileSizePx;
  if (!(Number.isInteger(tile) && tile > 0)) throw new Error('The tile size must be a whole number of pixels above 0.');
  // The low-power picture: at pictureMpp (never finer than the slide), at most pictureMax on its longer side.
  const want = Math.max(opts.pictureMpp ?? 8, slide.mppX, slide.mppY);
  let tw = Math.max(1, Math.round((slide.width * slide.mppX) / want));
  let th = Math.max(1, Math.round((slide.height * slide.mppY) / want));
  const cap = opts.pictureMax ?? 2048;
  const k = Math.max(tw, th) > cap ? cap / Math.max(tw, th) : 1;
  tw = Math.max(1, Math.round(tw * k));
  th = Math.max(1, Math.round(th * k));
  aborted(opts.signal);
  const pic = await read(0, 0, slide.width, slide.height, tw, th);
  const picture: QcPicture = { rgba: pic.rgba, width: pic.width, height: pic.height, mppX: (slide.width * slide.mppX) / pic.width, mppY: (slide.height * slide.mppY) / pic.height };
  const masks = await compute.masks(picture, settings);

  // Tissue tiles, in blocks of up to 8 × 8 tiles, read at sharpMpp.
  const cols = Math.ceil(slide.width / tile);
  const rows = Math.ceil(slide.height / tile);
  const sx = masks.width / slide.width;
  const sy = masks.height / slide.height;
  const hasTissue = (c: number, r: number) => {
    const x0 = Math.floor(c * tile * sx);
    const y0 = Math.floor(r * tile * sy);
    const x1 = Math.max(x0 + 1, Math.min(masks.width, Math.ceil(Math.min(slide.width, (c + 1) * tile) * sx)));
    const y1 = Math.max(y0 + 1, Math.min(masks.height, Math.ceil(Math.min(slide.height, (r + 1) * tile) * sy)));
    let t = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) t += masks.tissue[y * masks.width + x]!;
    return t / ((x1 - x0) * (y1 - y0)) >= settings.tileTissueShare;
  };
  const sharpMpp = Math.max(opts.sharpMpp ?? 0.5, slide.mppX, slide.mppY);
  const fx = slide.mppX / sharpMpp;
  const fy = slide.mppY / sharpMpp;
  const B = 8;
  const blocks: { c0: number; r0: number; tiles: [number, number][] }[] = [];
  for (let r0 = 0; r0 < rows; r0 += B)
    for (let c0 = 0; c0 < cols; c0 += B) {
      const tiles: [number, number][] = [];
      for (let r = r0; r < Math.min(rows, r0 + B); r++) for (let c = c0; c < Math.min(cols, c0 + B); c++) if (hasTissue(c, r)) tiles.push([c, r]);
      if (tiles.length) blocks.push({ c0, r0, tiles });
    }
  const sharp = new Map<string, number | null>();
  let done = 0;
  opts.onProgress?.(0, blocks.length);
  for (const b of blocks) {
    aborted(opts.signal);
    const x = b.c0 * tile;
    const y = b.r0 * tile;
    const w = Math.min(slide.width - x, B * tile);
    const h = Math.min(slide.height - y, B * tile);
    const bw = Math.max(1, Math.round(w * fx));
    const bh = Math.max(1, Math.round(h * fy));
    const img = await read(x, y, w, h, bw, bh);
    const kx = img.width / w;
    const ky = img.height / h;
    const rects = b.tiles.map(([c, r]) => {
      const tx = Math.floor((c * tile - x) * kx);
      const ty = Math.floor((r * tile - y) * ky);
      return { x: tx, y: ty, w: Math.min(img.width, Math.floor((Math.min(slide.width, (c + 1) * tile) - x) * kx)) - tx, h: Math.min(img.height, Math.floor((Math.min(slide.height, (r + 1) * tile) - y) * ky)) - ty };
    });
    const values = await compute.sharpness(img, masks.glassBelow, rects);
    b.tiles.forEach(([c, r], i) => sharp.set(`${c * tile},${r * tile}`, values[i] ?? null));
    opts.onProgress?.(++done, blocks.length);
  }
  const report = await compute.report(masks, slide, tile, sharp, settings);
  return { report, masks, pictureMpp: { x: picture.mppX, y: picture.mppY } };
}
