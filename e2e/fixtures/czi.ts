/**
 * Minimal Zeiss CZI file written in memory: the ZISRAWFILE header, one
 * ZISRAWSUBBLOCK segment per subblock, the ZISRAWDIRECTORY and (optionally)
 * ZISRAWMETADATA with the pixel size, laid out as the CZI specification and
 * libCZI describe it.
 */

export interface CziSubblock {
  /** Level-0 rectangle. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Stored pixel size; smaller than w × h for pyramid subblocks. */
  storedW?: number;
  storedH?: number;
  /** Other dimensions (C, Z, T, S, M, ...) and their index. */
  dims?: Record<string, number>;
  /** 0 Gray8, 1 Gray16, 3 Bgr24, 4 Bgr48, 9 Bgra32, ... */
  pixelType: number;
  /** 0 none, 1 JPEG, 4 JPEG XR, 5 zstd0, 6 zstd1, ... */
  compression: number;
  /** The stored bytes. */
  data: Uint8Array;
}

export interface CziOptions {
  subblocks: CziSubblock[];
  /** Pixel size in µm (written in metres, as ZEN does). */
  mpp?: number;
  /** FilePart of the header (0 for a single-file CZI). */
  filePart?: number;
  /** Channel names, written as ZEN does under
   *  Metadata/Information/Image/Dimensions/Channels (Channel Id="Channel:n" Name=...). */
  channels?: string[];
}

const ALIGN = 32;

class Writer {
  bytes: number[] = [];
  get length() {
    return this.bytes.length;
  }
  u8(v: number) {
    this.bytes.push(v & 0xff);
  }
  i32(v: number) {
    this.bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  }
  i64(v: number) {
    this.i32(v % 2 ** 32);
    this.i32(Math.floor(v / 2 ** 32));
  }
  f32(v: number) {
    const b = new Uint8Array(new Float32Array([v]).buffer);
    this.bytes.push(...b);
  }
  text(s: string, n: number) {
    for (let i = 0; i < n; i++) this.u8(i < s.length ? s.charCodeAt(i) : 0);
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.u8(0);
  }
  data(b: Uint8Array) {
    for (const v of b) this.bytes.push(v);
  }
  patch64(at: number, v: number) {
    const w = new Writer();
    w.i64(v);
    this.bytes.splice(at, 8, ...w.bytes);
  }
  align() {
    while (this.length % ALIGN) this.u8(0);
  }
  /** Segment header; returns where the used size goes. */
  segment(id: string, used: number) {
    this.text(id, 16);
    const allocated = Math.ceil(used / ALIGN) * ALIGN;
    this.i64(allocated);
    this.i64(used);
  }
}

function dimsOf(s: CziSubblock): Array<[string, number, number, number]> {
  const out: Array<[string, number, number, number]> = [
    ['X', s.x, s.w, s.storedW ?? s.w],
    ['Y', s.y, s.h, s.storedH ?? s.h],
  ];
  for (const [name, index] of Object.entries(s.dims ?? { C: 0 })) out.push([name, index, 1, 1]);
  return out;
}

function entry(w: Writer, s: CziSubblock, filePosition: number) {
  const dims = dimsOf(s);
  w.text('DV', 2);
  w.i32(s.pixelType);
  w.i64(filePosition);
  w.i32(0); // FilePart
  w.i32(s.compression);
  const pyramid = (s.storedW ?? s.w) < s.w ? 2 : 0;
  w.u8(pyramid);
  w.zeros(5);
  w.i32(dims.length);
  for (const [name, start, size, stored] of dims) {
    w.text(name, 4);
    w.i32(start);
    w.i32(size);
    w.f32(start);
    w.i32(stored);
  }
}

const entrySize = (s: CziSubblock) => 32 + dimsOf(s).length * 20;

export function buildCzi(opts: CziOptions): Uint8Array {
  const w = new Writer();
  // File header segment.
  w.segment('ZISRAWFILE', 512);
  w.i32(1); // Major
  w.i32(0); // Minor
  w.i32(0);
  w.i32(0);
  w.zeros(16); // PrimaryFileGuid
  w.zeros(16); // FileGuid
  w.i32(opts.filePart ?? 0);
  const directoryAt = w.length;
  w.i64(0); // DirectoryPosition
  const metadataAt = w.length;
  w.i64(0); // MetadataPosition
  w.i32(0); // UpdatePending
  w.i64(0); // AttachmentDirectoryPosition
  while (w.length < 32 + 512) w.u8(0);

  const positions: number[] = [];
  for (const s of opts.subblocks) {
    w.align();
    positions.push(w.length);
    const fixed = Math.max(256, 16 + entrySize(s));
    w.segment('ZISRAWSUBBLOCK', fixed + s.data.length);
    const start = w.length;
    w.i32(0); // MetadataSize
    w.i32(0); // AttachmentSize
    w.i64(s.data.length);
    entry(w, s, positions[positions.length - 1]!);
    while (w.length < start + fixed) w.u8(0);
    w.data(s.data);
  }

  w.align();
  const directory = w.length;
  const entries = new Writer();
  opts.subblocks.forEach((s, i) => entry(entries, s, positions[i]!));
  w.segment('ZISRAWDIRECTORY', 128 + entries.length);
  w.i32(opts.subblocks.length);
  w.zeros(124);
  w.data(new Uint8Array(entries.bytes));
  w.patch64(directoryAt, directory);

  if (opts.mpp !== undefined || opts.channels) {
    const metres = opts.mpp === undefined ? null : (opts.mpp * 1e-6).toExponential();
    const scaling =
      metres === null
        ? ''
        : `<Scaling><Items>` +
          `<Distance Id="X"><Value>${metres}</Value><DefaultUnitFormat>µm</DefaultUnitFormat></Distance>` +
          `<Distance Id="Y"><Value>${metres}</Value></Distance>` +
          `</Items></Scaling>`;
    const channels = opts.channels
      ? `<Information><Image><Dimensions><Channels>` +
        opts.channels.map((name, i) => `<Channel Id="Channel:${i}" Name="${name}"><Fluor>${name}</Fluor></Channel>`).join('') +
        `</Channels></Dimensions></Image></Information>`
      : '';
    const xml = new TextEncoder().encode(`<ImageDocument><Metadata>${channels}${scaling}</Metadata></ImageDocument>`);
    w.align();
    const metadata = w.length;
    w.segment('ZISRAWMETADATA', 256 + xml.length);
    w.i32(xml.length);
    w.i32(0);
    w.zeros(248);
    w.data(xml);
    w.patch64(metadataAt, metadata);
  }
  w.align();
  return new Uint8Array(w.bytes);
}

/** Uncompressed samples in CZI order (B, G, R[, A]; 16-bit little-endian)
 *  from an RGB(A) or grey pattern. */
export function cziSamples(
  w: number,
  h: number,
  pixelType: 0 | 1 | 3 | 4 | 9,
  pixel: (x: number, y: number) => number[]
): Uint8Array {
  const samples = pixelType === 0 || pixelType === 1 ? 1 : pixelType === 9 ? 4 : 3;
  const wide = pixelType === 1 || pixelType === 4;
  const out = new Uint8Array(w * h * samples * (wide ? 2 : 1));
  let o = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = pixel(x, y);
      const ordered = samples === 1 ? [p[0]!] : samples === 3 ? [p[2]!, p[1]!, p[0]!] : [p[2]!, p[1]!, p[0]!, p[3]!];
      for (const v of ordered) {
        out[o++] = v & 0xff;
        if (wide) out[o++] = (v >> 8) & 0xff;
      }
    }
  }
  return out;
}
