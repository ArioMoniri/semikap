/// <reference lib="webworker" />
//
// TIFF tile decode worker (#285): runs geotiff's decoders, with the ones
// TAMIAS registers (tiff-decoders.ts), off the main thread for the slide
// viewer. See src/lib/pathology/tilesources/tiff-decode-pool.ts.

import * as Comlink from 'comlink';
import lcmsWasmUrl from 'lcms-wasm/dist/lcms.wasm?url';
import { createSrgbTransform, MAX_WORKER_PROFILES, type SrgbTransform } from '../lib/pathology/colour-profile';
import {
  decodeFrameImage,
  decodeFrameSamples,
  type FrameDecodeOptions,
  type FrameFormat,
  type FrameSamples,
} from '../lib/pathology/tilesources/frame-image';
import { decodeTiffTile } from '../lib/pathology/tilesources/tiff-decoders';
import { resampleWindow } from '../lib/pathology/tilesources/resample';
import type { DecodedImage, ResampleJob, SampleFormat, TiffDecoderParameters } from '../lib/pathology/tilesources/tiff-decode-pool';

export interface TiffDecodeWorkerApi {
  decode(compression: number, params: TiffDecoderParameters, buffer: ArrayBuffer): Promise<ArrayBuffer>;
  transformColour(key: string, profile: Uint8Array | null, rgba: ArrayBuffer): Promise<ArrayBuffer>;
  resample(job: ResampleJob, rgba: ArrayBuffer): Promise<ArrayBuffer>;
  decodeImage(format: FrameFormat, buffer: ArrayBuffer, opts: FrameDecodeOptions): Promise<DecodedImage>;
  decodeSamples(format: SampleFormat, buffer: ArrayBuffer, opts: FrameDecodeOptions): Promise<FrameSamples>;
}

/** Colour transforms by profile key; a slide view holds one or two. */
const transforms = new Map<string, Promise<SrgbTransform>>();

const api: TiffDecodeWorkerApi = {
  async decode(compression, params, buffer) {
    const out = await decodeTiffTile(compression, params, buffer);
    return Comlink.transfer(out, [out]);
  },
  async transformColour(key, profile, rgba) {
    let t = transforms.get(key);
    if (!t) {
      if (!profile) throw new Error('The colour profile was not sent to this worker.');
      t = createSrgbTransform(profile, { wasmUrl: lcmsWasmUrl });
      transforms.set(key, t);
      while (transforms.size > MAX_WORKER_PROFILES) {
        const [oldest, old] = transforms.entries().next().value!;
        transforms.delete(oldest);
        void old.then((x) => x.dispose()).catch(() => undefined);
      }
    }
    const out = (await t).apply(new Uint8Array(rgba)).buffer as ArrayBuffer;
    return Comlink.transfer(out, [out]);
  },
  async resample(job, rgba) {
    const out = resampleWindow(new Uint8ClampedArray(rgba), job).buffer as ArrayBuffer;
    return Comlink.transfer(out, [out]);
  },
  async decodeImage(format, buffer, opts) {
    const img = await decodeFrameImage(format, new Uint8Array(buffer), opts);
    const out = img.rgba.byteOffset === 0 && img.rgba.byteLength === img.rgba.buffer.byteLength ? (img.rgba.buffer as ArrayBuffer) : img.rgba.slice().buffer;
    return Comlink.transfer({ width: img.width, height: img.height, rgba: out }, [out]);
  },
  async decodeSamples(format, buffer, opts) {
    const s = await decodeFrameSamples(format, new Uint8Array(buffer), opts);
    const data = s.data.byteOffset === 0 && s.data.byteLength === s.data.buffer.byteLength ? s.data : s.data.slice();
    return Comlink.transfer({ ...s, data }, [data.buffer as ArrayBuffer]);
  },
};

Comlink.expose(api);
