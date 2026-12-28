// Resample a read window into an OSD tile with a 2D canvas, smoothed at
// high quality. The slide view runs this in the tile decode workers (#285);
// elsewhere (the inference worker, or the page without a pool) it runs where
// it is called. Pure function of its inputs; no DOM when OffscreenCanvas exists.

import type { ResampleJob } from './tiff-decode-pool';

export function resampleWindow(rgba: Uint8ClampedArray, job: ResampleJob): Uint8ClampedArray<ArrayBuffer> {
  const src = makeCanvas(job.width, job.height);
  const srcCtx = src.getContext('2d') as CanvasRenderingContext2D | null;
  const dst = makeCanvas(job.targetW, job.targetH);
  const dstCtx = dst.getContext('2d') as CanvasRenderingContext2D | null;
  if (!srcCtx || !dstCtx) throw new Error('Could not acquire a 2D canvas context.');
  const data = rgba.buffer instanceof ArrayBuffer ? (rgba as Uint8ClampedArray<ArrayBuffer>) : new Uint8ClampedArray(rgba);
  srcCtx.putImageData(new ImageData(data, job.width, job.height), 0, 0);
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';
  dstCtx.drawImage(src as CanvasImageSource, job.dx, job.dy, job.drawW, job.drawH);
  return dstCtx.getImageData(0, 0, job.targetW, job.targetH).data;
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement('canvas'), { width: w, height: h });
}
