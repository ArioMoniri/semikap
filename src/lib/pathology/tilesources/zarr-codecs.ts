// Zarr chunk codecs that run under the app's Content-Security-Policy (A5).
// zarrita's default Blosc, LZ4 and Zstandard codecs are Emscripten builds
// that create functions from strings at run time, which `script-src` without
// 'unsafe-eval' forbids. These replace them:
//   - Blosc (version 1 frames): the header, block starts and split streams
//     read here; LZ4 and zlib streams decoded here or by the browser;
//     Zstandard streams by zstddec (the same decoder CZI uses); byte shuffle
//     undone here. BloscLZ, Snappy and bit shuffle are refused by name.
//   - LZ4 (numcodecs framing: a 4-byte little-endian size, then one block).
//   - Zstandard.

import { ZSTDDecoder } from 'zstddec/stream';

let zstdReady: Promise<ZSTDDecoder> | null = null;
function zstd(): Promise<ZSTDDecoder> {
  zstdReady ??= (async () => {
    const d = new ZSTDDecoder();
    await d.init();
    return d;
  })();
  return zstdReady;
}

/** One LZ4 block (no frame) into exactly `size` bytes. */
export function lz4Block(src: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let s = 0;
  let d = 0;
  while (s < src.length) {
    const token = src[s++]!;
    let lit = token >> 4;
    if (lit === 15) {
      let b;
      do {
        b = src[s++]!;
        lit += b;
      } while (b === 255 && s < src.length);
    }
    if (d + lit > size || s + lit > src.length) throw new Error('an LZ4 block runs past its end');
    out.set(src.subarray(s, s + lit), d);
    s += lit;
    d += lit;
    if (s >= src.length) break; // the last sequence has literals only
    const offset = src[s]! | (src[s + 1]! << 8);
    s += 2;
    if (offset === 0 || offset > d) throw new Error('an LZ4 block has a bad match offset');
    let len = (token & 15) + 4;
    if ((token & 15) === 15) {
      let b;
      do {
        b = src[s++]!;
        len += b;
      } while (b === 255 && s < src.length);
    }
    if (d + len > size) throw new Error('an LZ4 block runs past its end');
    for (let k = 0; k < len; k++, d++) out[d] = out[d - offset]!;
  }
  if (d !== size) throw new Error('an LZ4 block is shorter than its size says');
  return out;
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice() as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const COMPRESSORS = ['BloscLZ', 'LZ4', 'Snappy', 'zlib', 'Zstandard'];

/** Decode one Blosc version 1 frame. */
export async function bloscDecode(frame: Uint8Array): Promise<Uint8Array> {
  if (frame.length < 16) throw new Error('a Blosc frame is shorter than its header');
  const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const flags = frame[2]!;
  const typesize = frame[3]! || 1;
  const nbytes = dv.getUint32(4, true);
  const blocksize = dv.getUint32(8, true);
  const out = new Uint8Array(nbytes);
  if (flags & 0x02) {
    // MEMCPYED: the data follows the header as it is.
    out.set(frame.subarray(16, 16 + nbytes));
    return out;
  }
  const code = flags >> 5;
  if (flags & 0x04 && typesize > 1) throw new Error('Blosc bit shuffle is not read; save the chunks with byte shuffle or none');
  if (code !== 1 && code !== 3 && code !== 4) {
    throw new Error(`Blosc with ${COMPRESSORS[code] ?? `compressor ${code}`} is not read; LZ4, zlib and Zstandard are`);
  }
  const nblocks = Math.ceil(nbytes / blocksize);
  const dontSplit = (flags & 0x10) !== 0;
  for (let b = 0; b < nblocks; b++) {
    const bsize = b === nblocks - 1 ? nbytes - b * blocksize : blocksize;
    const nsplits = !dontSplit && typesize <= 16 && blocksize / typesize >= 128 && bsize % typesize === 0 ? typesize : 1;
    const neblock = bsize / nsplits;
    let p = dv.getUint32(16 + b * 4, true);
    const block = new Uint8Array(bsize);
    for (let k = 0; k < nsplits; k++) {
      const csize = dv.getUint32(p, true);
      p += 4;
      const src = frame.subarray(p, p + csize);
      p += csize;
      let part: Uint8Array;
      if (csize === neblock) part = src;
      else if (code === 1) part = lz4Block(src, neblock);
      else if (code === 4) part = (await zstd()).decode(src, neblock);
      else part = await inflate(src);
      if (part.length !== neblock) throw new Error('a Blosc stream decodes to the wrong size');
      block.set(part, k * neblock);
    }
    // Undo the byte shuffle: byte j of every element was stored together.
    if (flags & 0x01 && typesize > 1) {
      const n = Math.floor(bsize / typesize);
      const dst = out.subarray(b * blocksize, b * blocksize + bsize);
      for (let j = 0; j < typesize; j++) for (let i = 0; i < n; i++) dst[i * typesize + j] = block[j * n + i]!;
      dst.set(block.subarray(n * typesize), n * typesize);
    } else {
      out.set(block, b * blocksize);
    }
  }
  return out;
}

type Entry = { fromConfig: (config: unknown) => unknown; kind: 'bytes_to_bytes' };
const entry = (name: string, decode: (b: Uint8Array) => Promise<Uint8Array> | Uint8Array): Entry => ({
  kind: 'bytes_to_bytes',
  fromConfig: () => ({
    kind: 'bytes_to_bytes',
    encode: () => {
      throw new Error(`${name} encoding is not used`);
    },
    decode,
  }),
});

const BLOSC = entry('Blosc', bloscDecode);
const LZ4 = entry('LZ4', (b) => lz4Block(b.subarray(4), new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true)));
// Zstandard frames give their own size; zstddec needs it.
const ZSTD = entry('Zstandard', async (b) => (await zstd()).decode(b, zstdFrameSize(b)));

/** The content size a Zstandard frame header states (single-segment or with Frame_Content_Size). */
export function zstdFrameSize(b: Uint8Array): number {
  if (b.length < 6 || b[0] !== 0x28 || b[1] !== 0xb5 || b[2] !== 0x2f || b[3] !== 0xfd) throw new Error('a chunk is not a Zstandard frame');
  const fhd = b[4]!;
  const fcsFlag = fhd >> 6;
  const single = (fhd >> 5) & 1;
  const dictFlag = fhd & 3;
  let p = 5 + (single ? 0 : 1) + [0, 1, 2, 4][dictFlag]!;
  const size = fcsFlag === 0 ? (single ? 1 : 0) : [1, 2, 4, 8][fcsFlag]!;
  if (size === 0) throw new Error('a Zstandard chunk does not state its size');
  let v = 0;
  for (let k = 0; k < size; k++) v += b[p + k]! * 2 ** (8 * k);
  if (size === 2) v += 256;
  p += size;
  return v;
}

/** Put these codecs in zarrita's registry, for v2 (numcodecs ids) and v3 names. */
export function installZarrCodecs(registry: Map<string, () => Promise<unknown>>): void {
  for (const [names, e] of [
    [['blosc', 'numcodecs.blosc'], BLOSC],
    [['lz4', 'numcodecs.lz4'], LZ4],
    [['zstd', 'numcodecs.zstd'], ZSTD],
  ] as const) {
    for (const n of names) registry.set(n, async () => e);
  }
}
