// Decoders for the compressed frames of DICOM whole-slide images that are
// not JPEG baseline or JPEG 2000: JPEG-LS (CharLS), JPEG lossless (process 14,
// any predictor), JPEG XL (libjxl) and RLE Lossless. Each returns the frame's
// samples, interleaved, 8 or 16 bits; frame-image.ts turns them into RGBA.
// The WebAssembly decoders are loaded on first use, from same-origin files
// Vite emits (no other host, allowed by the CSP). In the slide view this runs
// in the tile decode workers; in the inference worker and in Node where it is
// called.

import type CharlsFactory from '@cornerstonejs/codec-charls/decodewasmjs';

/** A decoded frame: interleaved samples, one or three per pixel. */
export interface FrameSamples {
  width: number;
  height: number;
  /** Samples per pixel: 1 or 3. */
  components: number;
  /** Bits per sample as stored (8 or up to 16). */
  bitDepth: number;
  data: Uint8Array | Uint16Array;
}

/** What a frame should hold, from the DICOM header. */
export interface FrameLayout {
  columns: number;
  rows: number;
  samples: number;
  bitsAllocated: number;
}

/** True in a window or worker; false in Node, where Emscripten finds its
 *  WebAssembly file itself. */
function isBrowserScope(): boolean {
  const g = globalThis as { document?: unknown; WorkerGlobalScope?: unknown };
  return typeof g.document !== 'undefined' || typeof g.WorkerGlobalScope !== 'undefined';
}

// ── JPEG-LS ─────────────────────────────────────────────────────────────

type CharlsModule = Awaited<ReturnType<typeof CharlsFactory>>;
let charls: Promise<CharlsModule> | null = null;

function loadCharls(): Promise<CharlsModule> {
  charls ??= (async () => {
    const { default: factory } = await import('@cornerstonejs/codec-charls/decodewasmjs');
    const quiet = () => undefined;
    if (!isBrowserScope()) return factory({ print: quiet, printErr: quiet });
    const { default: wasmUrl } = await import('@cornerstonejs/codec-charls/decodewasm?url');
    return factory({
      print: quiet,
      printErr: quiet,
      locateFile: (path) => (path.endsWith('.wasm') ? wasmUrl : path),
    });
  })().catch((e: unknown) => {
    charls = null;
    throw new Error(`the JPEG-LS decoder (CharLS WebAssembly) could not be loaded: ${(e as Error).message}`);
  });
  return charls;
}

export async function decodeJpegLs(bytes: Uint8Array): Promise<FrameSamples> {
  const { JpegLSDecoder } = await loadCharls();
  const d = new JpegLSDecoder();
  try {
    d.getEncodedBuffer(bytes.length).set(bytes);
    try {
      d.decode();
    } catch (e) {
      throw new Error(`the JPEG-LS frame is damaged (${describe(e)})`);
    }
    const info = d.getFrameInfo();
    const bytesPer = info.bitsPerSample > 8 ? 2 : 1;
    const n = info.width * info.height * info.componentCount;
    const out = new Uint8Array(d.getDecodedBuffer());
    if (out.length < n * bytesPer) throw new Error('the JPEG-LS frame decoded short');
    let data: Uint8Array | Uint16Array =
      bytesPer === 2 ? new Uint16Array(out.buffer, 0, n) : out.subarray(0, n);
    // Interleave mode "none" decodes to one plane per component.
    if (info.componentCount > 1 && d.getInterleaveMode() === 0) {
      data = interleave(data, info.width * info.height, info.componentCount);
    }
    return {
      width: info.width,
      height: info.height,
      components: info.componentCount,
      bitDepth: info.bitsPerSample,
      data,
    };
  } finally {
    d.delete();
  }
}

// ── JPEG lossless (process 14) ──────────────────────────────────────────

export async function decodeJpegLossless(bytes: Uint8Array): Promise<FrameSamples> {
  const { Decoder } = await import('jpeg-lossless-decoder-js');
  const dec = new Decoder();
  let out: Uint8Array | Uint16Array;
  try {
    // The decoder drops the last pixel when its bit reader meets the end
    // marker while it decodes that pixel; zero bytes before the marker give
    // it data to read ahead into, and are never output.
    const end = bytes.length >= 2 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
    const copy = new Uint8Array(bytes.length + (end ? 8 : 0));
    if (end) {
      copy.set(bytes.subarray(0, bytes.length - 2));
      copy.set([0xff, 0xd9], copy.length - 2);
    } else copy.set(bytes);
    out = dec.decode(copy.buffer, 0, copy.byteLength);
  } catch (e) {
    throw new Error(`the JPEG lossless frame is damaged (${describe(e)})`);
  }
  const width = dec.xDim;
  const height = dec.yDim;
  const components = dec.numComp;
  const bitDepth = dec.precision ?? (out instanceof Uint16Array ? 16 : 8);
  if (!out || out.length < width * height * components) {
    throw new Error('the JPEG lossless frame decoded short');
  }
  return { width, height, components, bitDepth, data: out };
}

// ── JPEG XL ─────────────────────────────────────────────────────────────

type JxlDecode = (buffer: ArrayBuffer) => Promise<{ data: Uint8ClampedArray; width: number; height: number }>;
let jxl: Promise<JxlDecode> | null = null;

function loadJxl(): Promise<JxlDecode> {
  jxl ??= (async () => {
    const mod = await import('@jsquash/jxl/decode');
    let wasm: BufferSource;
    if (isBrowserScope()) {
      const { default: wasmUrl } = await import('@jsquash/jxl/codec/dec/jxl_dec.wasm?url');
      wasm = await (await fetch(wasmUrl)).arrayBuffer();
    } else {
      // Node (unit tests): the file next to the package's decoder.
      wasm = await nodeFile('@jsquash/jxl/codec/dec/jxl_dec.wasm');
    }
    await mod.init(await WebAssembly.compile(wasm));
    return mod.default as unknown as JxlDecode;
  })().catch((e: unknown) => {
    jxl = null;
    throw new Error(`the JPEG XL decoder (libjxl WebAssembly) could not be loaded: ${(e as Error).message}`);
  });
  return jxl;
}

/** JPEG XL to 8-bit samples (the decoder returns 8-bit RGBA). `components`
 *  is what the header says: 1 keeps the first channel. */
export async function decodeJpegXl(bytes: Uint8Array, components: number): Promise<FrameSamples> {
  const decode = await loadJxl();
  let img: { data: Uint8ClampedArray; width: number; height: number };
  try {
    img = await decode(bytes.slice().buffer);
  } catch (e) {
    throw new Error(`the JPEG XL frame is damaged (${describe(e)})`);
  }
  const n = img.width * img.height;
  const c = components === 1 ? 1 : 3;
  const data = new Uint8Array(n * c);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < c; k++) data[i * c + k] = img.data[i * 4 + k]!;
  }
  return { width: img.width, height: img.height, components: c, bitDepth: 8, data };
}

/** A package file's bytes, in Node only (the module names are not bundled). */
async function nodeFile(specifier: string): Promise<Uint8Array<ArrayBuffer>> {
  const fsName = 'node:fs/promises';
  const moduleName = 'node:module';
  const fs = (await import(/* @vite-ignore */ fsName)) as { readFile(p: string): Promise<Uint8Array<ArrayBuffer>> };
  const mod = (await import(/* @vite-ignore */ moduleName)) as {
    createRequire(url: string): { resolve(s: string): string };
  };
  return fs.readFile(mod.createRequire(import.meta.url).resolve(specifier));
}

// ── RLE Lossless (PS3.5 Annex G) ────────────────────────────────────────

/** RLE Lossless: one PackBits segment per byte of each sample, most
 *  significant byte first; the header gives the segment offsets. */
export function decodeRle(bytes: Uint8Array, layout: FrameLayout): FrameSamples {
  const { columns: w, rows: h, samples: c, bitsAllocated } = layout;
  const bytesPer = bitsAllocated / 8;
  if (bytesPer !== 1 && bytesPer !== 2) {
    throw new Error(`RLE frames of ${bitsAllocated}-bit samples are not read`);
  }
  if (bytes.length < 64) throw new Error('the RLE frame has no header');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const segments = dv.getUint32(0, true);
  if (segments !== c * bytesPer) {
    throw new Error(`the RLE frame holds ${segments} segments, not ${c * bytesPer}`);
  }
  const offsets: number[] = [];
  for (let s = 0; s < segments; s++) offsets.push(dv.getUint32(4 + 4 * s, true));
  const n = w * h;
  const plane = new Uint8Array(n);
  const data = bytesPer === 2 ? new Uint16Array(n * c) : new Uint8Array(n * c);
  for (let s = 0; s < segments; s++) {
    const start = offsets[s]!;
    const end = s + 1 < segments ? offsets[s + 1]! : bytes.length;
    if (start < 64 || end > bytes.length || end < start) throw new Error('the RLE frame is damaged');
    unpackBits(bytes, start, end, plane);
    const sample = Math.floor(s / bytesPer);
    const high = bytesPer === 2 && s % 2 === 0;
    for (let i = 0; i < n; i++) {
      const o = i * c + sample;
      data[o] = high ? plane[i]! << 8 : data[o]! | plane[i]!;
    }
  }
  return { width: w, height: h, components: c, bitDepth: bitsAllocated, data };
}

/** PackBits: n in 0..127 copies n + 1 bytes, -1..-127 repeats the next byte
 *  1 - n times, -128 is skipped. Stops when `out` is full. */
function unpackBits(src: Uint8Array, p: number, end: number, out: Uint8Array): void {
  let o = 0;
  while (p < end && o < out.length) {
    const n = (src[p++]! << 24) >> 24;
    if (n >= 0) {
      const count = Math.min(n + 1, out.length - o, end - p);
      out.set(src.subarray(p, p + count), o);
      o += count;
      p += n + 1;
    } else if (n !== -128) {
      const count = Math.min(1 - n, out.length - o);
      out.fill(src[p++]!, o, o + count);
      o += count;
    }
  }
  if (o < out.length) throw new Error('an RLE segment is shorter than the frame');
}

// ── helpers ─────────────────────────────────────────────────────────────

function interleave<T extends Uint8Array | Uint16Array>(planar: T, n: number, c: number): T {
  const out = new (planar.constructor as new (len: number) => T)(n * c);
  for (let k = 0; k < c; k++) for (let i = 0; i < n; i++) out[i * c + k] = planar[k * n + i]!;
  return out;
}

/** An error from a WebAssembly decoder: a message, or a pointer number. */
function describe(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === 'string' ? e : 'decoder error';
}
