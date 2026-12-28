// PNG / JPEG slide source. Decodes the image once into a backing canvas and
// serves regions by drawing into a small canvas. Fine for snapshots and
// small published slides; capped by browser canvas limits (~16 384 px per
// axis on most engines). Whole-slide images should be OME-TIFF.

import type { SlideMetadata, TileLoader } from '../../../types';
import { abortError } from './tiff-decode-pool';

export async function createSingleFileTileLoader(
  bytes: Uint8Array,
  filename: string
): Promise<TileLoader> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes.slice() as Uint8Array<ArrayBuffer>]));
  } catch {
    throw new Error(
      `Could not decode ${filename} as an image. The file may be damaged or not a PNG/JPEG.`
    );
  }

  const meta: SlideMetadata = {
    width: bitmap.width,
    height: bitmap.height,
    mppX: null,
    mppY: null,
    levels: 1,
    downsamples: [1],
    levelDims: [[bitmap.width, bitmap.height]],
    sourceName: filename,
  };

  const bg = makeCanvas(bitmap.width, bitmap.height);
  const bgCtx = bg.getContext('2d') as CanvasRenderingContext2D | null;
  if (!bgCtx) throw new Error('Could not acquire a 2D canvas context for the slide.');
  bgCtx.drawImage(bitmap, 0, 0);
  bitmap.close();

  let scratch: OffscreenCanvas | HTMLCanvasElement | null = null;

  return {
    meta,
    async readRegion(x0, y0, w, h, targetW, targetH, read) {
      // One region per task: the slide view asks for many tiles in one frame,
      // and cutting them all in one go would hold the page (#285). A tile
      // that left the view meanwhile is not cut at all.
      await nextTask();
      if (read?.signal?.aborted) throw abortError();
      // One scratch canvas per tile size, cleared for each read, instead of a
      // new one per tile: less garbage for the page to collect while zooming.
      if (!scratch || scratch.width !== targetW || scratch.height !== targetH) {
        scratch = makeCanvas(targetW, targetH);
      }
      const ctx = scratch.getContext('2d') as CanvasRenderingContext2D | null;
      if (!ctx) throw new Error('Could not acquire a 2D canvas context for a region read.');
      ctx.clearRect(0, 0, targetW, targetH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      // Source rectangles outside the image are clipped by drawImage, so
      // edge regions come back with transparent padding.
      ctx.drawImage(bg as CanvasImageSource, x0, y0, w, h, 0, 0, targetW, targetH);
      return {
        width: targetW,
        height: targetH,
        rgba: ctx.getImageData(0, 0, targetW, targetH).data,
      };
    },
    dispose() {
      bg.width = 0;
      bg.height = 0;
    },
  };
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement('canvas'), { width: w, height: h });
}
