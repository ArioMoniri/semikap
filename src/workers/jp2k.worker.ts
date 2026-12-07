/// <reference lib="webworker" />
//
// JPEG 2000 decode worker: runs OpenJPEG (WebAssembly) off the main thread
// for the slide viewer. See src/lib/pathology/tilesources/jp2k-pool.ts.

import * as Comlink from 'comlink';
import { decodeJp2k, type Jp2kDecodeOptions, type Jp2kImage } from '../lib/pathology/tilesources/jp2k';

export interface Jp2kWorkerApi {
  decode(codestream: Uint8Array, opts: Jp2kDecodeOptions): Promise<Jp2kImage>;
}

const api: Jp2kWorkerApi = {
  async decode(codestream, opts) {
    const image = await decodeJp2k(codestream, opts);
    return Comlink.transfer(image, [image.data.buffer as ArrayBuffer]);
  },
};

Comlink.expose(api);
