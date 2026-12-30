// Regions of a PNG / JPEG slide: the decoded image on a backing canvas, cut
// and resampled into tiles with a 2D canvas, smoothed at high quality. The
// slide view does this in a worker (single-file.ts, #285); the inference
// worker, which is already off the page, does it where it runs.

export interface RegionCutter {
  cut(x0: number, y0: number, w: number, h: number, targetW: number, targetH: number): Uint8ClampedArray<ArrayBuffer>;
  dispose(): void;
}

/** Takes the bitmap over (and closes it). */
export function createRegionCutter(bitmap: ImageBitmap): RegionCutter {
  const bg = makeCanvas(bitmap.width, bitmap.height);
  const bgCtx = bg.getContext('2d') as CanvasRenderingContext2D | null;
  if (!bgCtx) throw new Error('Could not acquire a 2D canvas context for the slide.');
  bgCtx.drawImage(bitmap, 0, 0);
  bitmap.close();
  // One scratch canvas per tile size, cleared for each read, instead of a
  // new one per tile: less garbage to collect while zooming.
  let scratch: OffscreenCanvas | HTMLCanvasElement | null = null;
  return {
    cut(x0, y0, w, h, targetW, targetH) {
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
      return ctx.getImageData(0, 0, targetW, targetH).data;
    },
    dispose() {
      bg.width = 0;
      bg.height = 0;
    },
  };
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement('canvas'), { width: w, height: h });
}
