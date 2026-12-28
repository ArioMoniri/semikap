// PNG / JPEG slide source. The image is decoded once (createImageBitmap) and
// regions are cut from it with a 2D canvas (raster-regions.ts). Fine for
// snapshots and small published slides; capped by browser canvas limits
// (~16 384 px per axis on most engines). Whole-slide images should be OME-TIFF.
//
// In a window (the slide view) the image goes to its own worker, which cuts
// the tiles, one at a time, so that drawing and reading back canvas pixels
// never holds the page (#285). A tile that leaves the view before its turn is
// not cut. In a worker (pathology inference) or Node the regions are cut
// where the loader runs.

import * as Comlink from 'comlink';
import type { SlideMetadata, TileBitmap, TileLoader } from '../../../types';
import { watchWorker } from '../../diagnostics/crash-log';
import type { RasterRegionWorkerApi } from '../../../workers/raster-region.worker';
import { createRegionCutter } from './raster-regions';
import { abortError } from './tiff-decode-pool';

type Cut = (x0: number, y0: number, w: number, h: number, targetW: number, targetH: number) => Promise<Uint8ClampedArray>;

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

  let cut: Cut;
  let dispose: () => void;
  if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
    const worker = watchWorker(
      new Worker(new URL('../../../workers/raster-region.worker.ts', import.meta.url), { type: 'module' }),
      'raster-region'
    );
    const api = Comlink.wrap<RasterRegionWorkerApi>(worker);
    await api.open(Comlink.transfer(bitmap, [bitmap]));
    cut = async (...args) => new Uint8ClampedArray(await api.cut(...args));
    dispose = () => worker.terminate();
  } else {
    const local = createRegionCutter(bitmap);
    cut = async (...args) => local.cut(...args);
    dispose = () => local.dispose();
  }

  // One region at a time, in order; a read aborted while it waits is dropped.
  let chain: Promise<unknown> = Promise.resolve();
  return {
    meta,
    readRegion(x0, y0, w, h, targetW, targetH, read): Promise<TileBitmap> {
      const run = chain.then(async () => {
        if (read?.signal?.aborted) throw abortError();
        const rgba = await cut(x0, y0, w, h, targetW, targetH);
        return { width: targetW, height: targetH, rgba };
      });
      chain = run.catch(() => undefined);
      return run;
    },
    dispose() {
      dispose();
    },
  };
}
