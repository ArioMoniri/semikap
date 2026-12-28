/// <reference lib="webworker" />
//
// Region worker for PNG / JPEG slides (#285): holds the decoded image and
// cuts the slide view's tiles from it, so drawing and reading back canvas
// pixels never holds the page. See src/lib/pathology/tilesources/single-file.ts.

import * as Comlink from 'comlink';
import { createRegionCutter, type RegionCutter } from '../lib/pathology/tilesources/raster-regions';

export interface RasterRegionWorkerApi {
  open(bitmap: ImageBitmap): void;
  cut(x0: number, y0: number, w: number, h: number, targetW: number, targetH: number): ArrayBuffer;
}

let cutter: RegionCutter | null = null;

const api: RasterRegionWorkerApi = {
  open(bitmap) {
    cutter?.dispose();
    cutter = createRegionCutter(bitmap);
  },
  cut(x0, y0, w, h, targetW, targetH) {
    if (!cutter) throw new Error('The slide image was not sent to this worker.');
    const out = cutter.cut(x0, y0, w, h, targetW, targetH).buffer as ArrayBuffer;
    return Comlink.transfer(out, [out]);
  },
};

Comlink.expose(api);
