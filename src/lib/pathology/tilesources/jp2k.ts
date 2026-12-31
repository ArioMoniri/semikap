// JPEG 2000 decoding with OpenJPEG compiled to WebAssembly
// (@cornerstonejs/codec-openjpeg, the build OHIF and Cornerstone use).
//
// Used for Aperio SVS tiles (TIFF compression 33003 = YCbCr, 33005 = RGB),
// generic JPEG 2000 TIFF tiles (33004, 34712) and standalone .jp2 / .j2k
// images. The codec is loaded on first use; in a window the calls go through
// a worker pool (jp2k-pool.ts), in workers and in Node they run here.
//
// Header parsing (SIZ, COD, JP2 boxes) is plain TypeScript so a file can be
// checked before any WebAssembly is loaded.

import type OpenJpegFactory from '@cornerstonejs/codec-openjpeg/decodewasmjs';

/** Codestream facts from the SIZ and COD markers. */
export interface J2kHeader {
  width: number;
  height: number;
  components: number;
  /** Bits per sample of component 0. */
  bitDepth: number;
  signed: boolean;
  /** True when a component is stored at a lower resolution (4:2:0, 4:2:2). */
  subsampled: boolean;
  /** Wavelet decomposition levels (COD), or null when the marker is missing. */
  decompositions: number | null;
  /** The COD marker names a multiple component transform (the decoder
   *  returns RGB from YCbCr-transformed data itself). */
  mct: boolean;
  /** Image area offset on the reference grid (XOsiz, YOsiz). */
  offsetX: number;
  offsetY: number;
}

export interface Jp2kDecodeOptions {
  /** Treat three components as YCbCr (Aperio 33003, JP2 sYCC) and convert
   *  them to RGB. */
  ycbcr?: boolean;
  /** Decode at 1 / 2^reduce of the full resolution. */
  reduce?: number;
  /** Accept three components with subsampled colour (4:2:2, 4:2:0), as
   *  DICOM whole-slide images from Aperio scans hold. OpenJPEG upsamples
   *  them and converts YCbCr to RGB itself, so `ycbcr` must not be set. */
  allowSubsampled?: boolean;
}

export interface Jp2kImage {
  width: number;
  height: number;
  components: number;
  bitDepth: number;
  /** Interleaved samples; Uint16Array above 8 bits. */
  data: Uint8Array | Uint16Array;
}

/** A JPEG 2000 problem with a message that names the format. */
export class Jp2kError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Jp2kError';
  }
}

const SOC = 0xff4f;
const SIZ = 0xff51;
const COD = 0xff52;
const SOT = 0xff90;

/** True for a raw JPEG 2000 codestream (SOC followed by SIZ). */
export function isJ2kCodestream(b: Uint8Array): boolean {
  return b.length >= 4 && b[0] === 0xff && b[1] === 0x4f && b[2] === 0xff && b[3] === 0x51;
}

const JP2_SIGNATURE = [0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a];

/** True for a JP2 file (signature box). */
export function isJp2File(b: Uint8Array): boolean {
  return b.length >= 12 && JP2_SIGNATURE.every((v, i) => b[i] === v);
}

/** Read the SIZ and COD markers of a codestream. */
export function readJ2kHeader(cs: Uint8Array): J2kHeader {
  const dv = new DataView(cs.buffer, cs.byteOffset, cs.byteLength);
  if (cs.length < 4 || dv.getUint16(0) !== SOC) {
    throw new Jp2kError('JPEG 2000 data does not start with a codestream marker (SOC).');
  }
  let header: J2kHeader | null = null;
  let p = 2;
  while (p + 4 <= cs.length) {
    const marker = dv.getUint16(p);
    if (marker === SOT) break;
    const len = dv.getUint16(p + 2);
    if (len < 2 || p + 2 + len > cs.length) break;
    const s = p + 4;
    if (marker === SIZ && len >= 41) {
      const xsiz = dv.getUint32(s + 2);
      const ysiz = dv.getUint32(s + 6);
      const xo = dv.getUint32(s + 10);
      const yo = dv.getUint32(s + 14);
      const components = dv.getUint16(s + 34);
      if (len < 38 + 3 * components) break;
      let subsampled = false;
      for (let c = 0; c < components; c++) {
        if (cs[s + 37 + 3 * c] !== 1 || cs[s + 38 + 3 * c] !== 1) subsampled = true;
      }
      const ssiz = cs[s + 36]!;
      header = {
        width: xsiz - xo,
        height: ysiz - yo,
        components,
        bitDepth: (ssiz & 0x7f) + 1,
        signed: (ssiz & 0x80) !== 0,
        subsampled,
        decompositions: null,
        mct: false,
        offsetX: xo,
        offsetY: yo,
      };
    } else if (marker === COD && header && len >= 12) {
      header.mct = cs[s + 4] === 1;
      header.decompositions = cs[s + 5]!;
    }
    p += 2 + len;
  }
  if (!header) throw new Jp2kError('JPEG 2000 codestream has no readable SIZ marker.');
  return header;
}

/** What a JP2 file says about its codestream. */
export interface Jp2Contents {
  codestream: Uint8Array;
  /** Enumerated colour space of the colr box: 16 sRGB, 17 greyscale, 18 sYCC. */
  colourSpace: number | null;
  /** Capture resolution from the res box, in µm per pixel. */
  mpp: { x: number; y: number } | null;
}

/** Find the codestream, colour space and resolution in a JP2 file. A raw
 *  codestream (.j2k, .j2c) is returned as is. */
export function readJp2(bytes: Uint8Array): Jp2Contents {
  if (isJ2kCodestream(bytes)) return { codestream: bytes, colourSpace: null, mpp: null };
  if (!isJp2File(bytes)) throw new Jp2kError('Not a JPEG 2000 file (no JP2 signature).');
  const out: Jp2Contents = { codestream: new Uint8Array(0), colourSpace: null, mpp: null };
  const damaged = (why: string) => new Jp2kError(`JP2 file is damaged: ${why}.`);
  const walk = (start: number, end: number) => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = start;
    while (p + 8 <= end) {
      let len = dv.getUint32(p);
      const type = String.fromCharCode(bytes[p + 4]!, bytes[p + 5]!, bytes[p + 6]!, bytes[p + 7]!);
      let head = 8;
      if (len === 1) {
        if (p + 16 > end) throw damaged(`its '${type}' box ends inside its 64-bit length`);
        len = Number(dv.getBigUint64(p + 8));
        head = 16;
      } else if (len === 0) len = end - p;
      if (len < head || p + len > end) break;
      const body = p + head;
      const size = p + len - body;
      if (type === 'jp2c') out.codestream = bytes.subarray(body, p + len);
      else if (type === 'jp2h' || type === 'res ') walk(body, p + len);
      else if (type === 'colr' && size >= 1 && bytes[body] === 1 && out.colourSpace === null) {
        if (size < 7) throw damaged(`its colour specification box holds ${size} bytes, not 7`);
        out.colourSpace = dv.getUint32(body + 3);
      } else if (type === 'resc' || (type === 'resd' && !out.mpp)) {
        if (size < 10) throw damaged(`its resolution box '${type}' holds ${size} bytes, not 10`);
        // VR_N, VR_D, HR_N, HR_D (u16), VR_E, HR_E (s8): pixels per metre.
        const vr = (dv.getUint16(body) / dv.getUint16(body + 2)) * 10 ** dv.getInt8(body + 8);
        const hr = (dv.getUint16(body + 4) / dv.getUint16(body + 6)) * 10 ** dv.getInt8(body + 9);
        if (vr > 0 && hr > 0 && Number.isFinite(vr) && Number.isFinite(hr)) {
          out.mpp = { x: 1e6 / hr, y: 1e6 / vr };
        }
      }
      p += len;
    }
  };
  walk(12, bytes.length);
  if (out.codestream.length === 0) throw new Jp2kError('JP2 file has no codestream (jp2c box).');
  return out;
}

// ── codec ───────────────────────────────────────────────────────────────

type CodecModule = Awaited<ReturnType<typeof OpenJpegFactory>>;

let codec: Promise<CodecModule> | null = null;
/** Messages OpenJPEG printed during the current decode. */
let codecLog: string[] = [];

/** True in a window or worker; false in Node, where Emscripten finds the
 *  WebAssembly file next to its own script. */
function isBrowserScope(): boolean {
  const g = globalThis as { document?: unknown; WorkerGlobalScope?: unknown };
  return typeof g.document !== 'undefined' || typeof g.WorkerGlobalScope !== 'undefined';
}

function loadCodec(): Promise<CodecModule> {
  codec ??= (async () => {
    const { default: factory } = await import('@cornerstonejs/codec-openjpeg/decodewasmjs');
    const log = (t: string) => {
      if (codecLog.length < 20) codecLog.push(t);
    };
    if (!isBrowserScope()) return factory({ print: log, printErr: log });
    // Same-origin asset URL emitted by Vite (no CDN, allowed by the CSP).
    const { default: wasmUrl } = await import('@cornerstonejs/codec-openjpeg/decodewasm?url');
    return factory({
      print: log,
      printErr: log,
      locateFile: (path) => (path.endsWith('.wasm') ? wasmUrl : path),
    });
  })().catch((e: unknown) => {
    codec = null;
    throw new Jp2kError(
      `The JPEG 2000 decoder (OpenJPEG WebAssembly) could not be loaded: ${(e as Error).message}`
    );
  });
  return codec;
}

/** Decode a JPEG 2000 codestream (or a JP2 file) to interleaved samples. */
export async function decodeJp2k(input: Uint8Array, opts: Jp2kDecodeOptions = {}): Promise<Jp2kImage> {
  const cs = isJp2File(input) ? readJp2(input).codestream : input;
  const header = readJ2kHeader(cs);
  if (header.subsampled && !(opts.allowSubsampled && header.components === 3)) {
    throw new Jp2kError(
      'JPEG 2000 data with subsampled colour components (for example 4:2:0) is not supported.'
    );
  }
  if (header.signed || header.bitDepth > 16) {
    throw new Jp2kError(
      `JPEG 2000 data with ${header.signed ? 'signed ' : ''}${header.bitDepth}-bit samples is not supported.`
    );
  }
  const reduce = Math.max(0, Math.floor(opts.reduce ?? 0));
  const { J2KDecoder } = await loadCodec();
  const decoder = new J2KDecoder();
  codecLog = [];
  try {
    decoder.getEncodedBuffer(cs.length).set(cs);
    if (reduce > 0) decoder.decodeSubResolution(reduce, 0);
    else decoder.decode();
    const info = decoder.getFrameInfo();
    const f = 2 ** reduce;
    const width = Math.ceil((header.width + header.offsetX) / f) - Math.ceil(header.offsetX / f);
    const height = Math.ceil((header.height + header.offsetY) / f) - Math.ceil(header.offsetY / f);
    const bytesPerSample = info.bitsPerSample > 8 ? 2 : 1;
    const decoded = decoder.getDecodedBuffer();
    const expected = width * height * info.componentCount * bytesPerSample;
    if (info.width === 0 || info.componentCount === 0 || decoded.length !== expected) {
      const why = codecLog.filter((m) => m.includes('[ERROR]')).map((m) => m.replace('[ERROR] ', ''));
      throw new Jp2kError(
        `JPEG 2000 data could not be decoded${why.length ? `: ${why.join('; ')}` : '.'}`
      );
    }
    // Copy out of the WebAssembly heap (new Uint8Array(view) also makes an
    // array of this realm, which the heap's own view may not be in Node).
    const bytes = new Uint8Array(decoded);
    const data = bytesPerSample === 2 ? new Uint16Array(bytes.buffer) : bytes;
    if (opts.ycbcr && info.componentCount >= 3 && bytesPerSample === 1) {
      ycbcrToRgb(bytes, info.componentCount);
    }
    return { width, height, components: info.componentCount, bitDepth: info.bitsPerSample, data };
  } finally {
    decoder.delete();
  }
}

/** JFIF YCbCr → RGB in place (full range, as Aperio 33003 and sYCC store it). */
function ycbcrToRgb(px: Uint8Array, stride: number): void {
  for (let i = 0; i + 2 < px.length; i += stride) {
    const y = px[i]!;
    const cb = px[i + 1]! - 128;
    const cr = px[i + 2]! - 128;
    px[i] = clamp8(y + 1.402 * cr);
    px[i + 1] = clamp8(y - 0.344136 * cb - 0.714136 * cr);
    px[i + 2] = clamp8(y + 1.772 * cb);
  }
}

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}
