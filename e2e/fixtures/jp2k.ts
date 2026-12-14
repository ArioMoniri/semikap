/**
 * JPEG 2000 test data made in memory with OpenJPEG's encoder (the full build
 * of @cornerstonejs/codec-openjpeg; the app itself only loads the decoder).
 * Node only: used by vitest and by Playwright specs on the Node side.
 */

import { createRequire } from 'node:module';

interface EncoderModule {
  J2KEncoder: new () => {
    getDecodedBuffer(info: {
      width: number;
      height: number;
      bitsPerSample: number;
      componentCount: number;
      isSigned: boolean;
      isUsingColorTransform: boolean;
    }): Uint8Array;
    setQuality(lossless: boolean, quality: number): void;
    setDecompositions(n: number): void;
    encode(): void;
    getEncodedBuffer(): Uint8Array;
    delete(): void;
  };
}

/** Encode interleaved 8-bit samples losslessly. Synchronous once loaded. */
export type J2kEncode = (
  samples: Uint8Array,
  width: number,
  height: number,
  components: number,
  decompositions?: number
) => Uint8Array;

let encoder: Promise<J2kEncode> | null = null;

export function loadJ2kEncoder(): Promise<J2kEncode> {
  encoder ??= (async () => {
    const require = createRequire(import.meta.url);
    const factory = require('@cornerstonejs/codec-openjpeg/wasmjs') as (o: object) => Promise<EncoderModule>;
    const mod = await factory({ print: () => {}, printErr: () => {} });
    return (samples, width, height, components, decompositions = 0) => {
      const enc = new mod.J2KEncoder();
      try {
        const buf = enc.getDecodedBuffer({
          width,
          height,
          bitsPerSample: 8,
          componentCount: components,
          isSigned: false,
          isUsingColorTransform: false,
        });
        buf.set(samples.subarray(0, width * height * components));
        enc.setQuality(true, 0);
        enc.setDecompositions(decompositions);
        enc.encode();
        return enc.getEncodedBuffer().slice();
      } finally {
        enc.delete();
      }
    };
  })();
  return encoder;
}

/** Interleaved samples from a per-pixel function. */
export function samplesOf(
  width: number,
  height: number,
  pixel: (x: number, y: number) => number[]
): Uint8Array {
  const first = pixel(0, 0);
  const out = new Uint8Array(width * height * first.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out.set(pixel(x, y), (y * width + x) * first.length);
  }
  return out;
}

function box(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Wrap a codestream in a minimal JP2 file. `colourSpace`: 16 sRGB,
 *  17 greyscale, 18 sYCC. `pixelsPerMetre` writes a capture resolution box. */
export function wrapJp2(
  codestream: Uint8Array,
  opts: { width: number; height: number; components: number; colourSpace: number; pixelsPerMetre?: number }
): Uint8Array {
  const sig = new Uint8Array([0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a]);
  const ftyp = box('ftyp', new Uint8Array([0x6a, 0x70, 0x32, 0x20, 0, 0, 0, 0, 0x6a, 0x70, 0x32, 0x20]));
  const ihdr = new Uint8Array(14);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, opts.height);
  dv.setUint32(4, opts.width);
  dv.setUint16(8, opts.components);
  ihdr[10] = 7; // 8 bits, unsigned
  ihdr[11] = 7; // JPEG 2000 compression
  const colr = new Uint8Array(7);
  colr[0] = 1;
  new DataView(colr.buffer).setUint32(3, opts.colourSpace);
  const header = [box('ihdr', ihdr), box('colr', colr)];
  if (opts.pixelsPerMetre) {
    // N / D * 10^E pixels per metre, with D = 1.
    const e = Math.max(0, Math.ceil(Math.log10(opts.pixelsPerMetre / 65535)));
    const n = Math.round(opts.pixelsPerMetre / 10 ** e);
    const resc = new Uint8Array(10);
    const rv = new DataView(resc.buffer);
    rv.setUint16(0, n);
    rv.setUint16(2, 1);
    rv.setUint16(4, n);
    rv.setUint16(6, 1);
    rv.setInt8(8, e);
    rv.setInt8(9, e);
    header.push(box('res ', box('resc', resc)));
  }
  return concat([sig, ftyp, box('jp2h', concat(header)), box('jp2c', codestream)]);
}
