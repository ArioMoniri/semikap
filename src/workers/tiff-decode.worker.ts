/// <reference lib="webworker" />
//
// TIFF tile decode worker (#285): runs geotiff's decoders, with the ones
// TAMIAS registers (tiff-decoders.ts), off the main thread for the slide
// viewer. See src/lib/pathology/tilesources/tiff-decode-pool.ts.

import * as Comlink from 'comlink';
import { decodeTiffTile } from '../lib/pathology/tilesources/tiff-decoders';
import { resampleWindow } from '../lib/pathology/tilesources/resample';
import type { ResampleJob, TiffDecoderParameters } from '../lib/pathology/tilesources/tiff-decode-pool';

export interface TiffDecodeWorkerApi {
  decode(compression: number, params: TiffDecoderParameters, buffer: ArrayBuffer): Promise<ArrayBuffer>;
  resample(job: ResampleJob, rgba: ArrayBuffer): Promise<ArrayBuffer>;
}

const api: TiffDecodeWorkerApi = {
  async decode(compression, params, buffer) {
    const out = await decodeTiffTile(compression, params, buffer);
    return Comlink.transfer(out, [out]);
  },
  async resample(job, rgba) {
    const out = resampleWindow(new Uint8ClampedArray(rgba), job).buffer as ArrayBuffer;
    return Comlink.transfer(out, [out]);
  },
};

Comlink.expose(api);
