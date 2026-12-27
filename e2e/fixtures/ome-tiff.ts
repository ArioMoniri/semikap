/**
 * Minimal pyramidal OME-TIFF writer for tests. Generates the file in memory
 * so no binary fixture has to be committed.
 *
 * - Classic TIFF, tiled, uncompressed. 8-bit RGB by default; YCbCr and
 *   16-bit greyscale on request. Little-endian unless `byteOrder: 'MM'`.
 * - Level 0 carries OME-XML in ImageDescription with PhysicalSizeX/Y, and
 *   optionally XResolution/YResolution (RATIONAL) with ResolutionUnit.
 * - Reduced resolutions are written either as a chain of top-level IFDs
 *   (older bfconvert / QuPath exports, plain pyramidal TIFF) or as SubIFDs
 *   of IFD 0 (OME-TIFF 6 / raw2ometiff layout).
 *
 * Pure TypeScript on Uint8Array so both vitest and Playwright can use it.
 */

export interface OmeTiffOptions {
  width: number;
  height: number;
  /** Number of pyramid levels. */
  levels: number;
  /** Downsample between consecutive levels (2 for OME-TIFF, 4 for most SVS). */
  factor?: number;
  tileSize?: number;
  /** Microns per pixel at level 0; null writes no OME-XML at all. */
  mpp?: number | null;
  layout?: 'ifd-chain' | 'subifds';
  /** Level-0 pixel colour. Level k samples it at (x·factor^k, y·factor^k). */
  pixel?: (x: number, y: number) => [number, number, number];
  /** Associated images (SVS label, macro) appended to the IFD chain after
   *  the pyramid. Filled with solid blue unless `pixel` gives the colour at
   *  each of the image's own pixels. `description`, `newSubfileType` and
   *  `sourceLens` (NDPI tag 65421) are written to its IFD when given.
   *  With layout 'subifds' they are top-level IFDs after IFD 0 (another
   *  OME series). */
  associated?: AssociatedImage[];
  /** 'II' little-endian (default) or 'MM' big-endian. */
  byteOrder?: 'II' | 'MM';
  /** XResolution / YResolution in pixels per unit at level 0, written as
   *  RATIONAL tags; unit 1 = none, 2 = inch, 3 = centimetre, null = no
   *  ResolutionUnit tag. Lower levels get the resolution divided by their
   *  downsample. */
  resolution?: { x: number; y: number; unit: 1 | 2 | 3 | null };
  /** Colour model. 'ycbcr' stores the pixels as JPEG/JFIF YCbCr (no
   *  subsampling), 'gray16' stores 16-bit BlackIsZero from `gray16`. */
  photometric?: 'rgb' | 'ycbcr' | 'gray16';
  /** 16-bit sample for 'gray16' (defaults to red channel × 100). */
  gray16?: (x: number, y: number) => number;
  /** Compression tag to write. The pixel data stays uncompressed unless
   *  `tileCodec` compresses it. */
  compressionTag?: number;
  /** PhotometricInterpretation to write instead of the one `photometric`
   *  implies, for a codec that changes the colour model itself: 6 (YCbCr)
   *  for JFIF JPEG tiles encoded from RGB samples. */
  photometricTag?: 2 | 6;
  /** NewSubfileType of pyramid levels below level 0 (default 1, reduced
   *  resolution; Aperio writes 0). */
  levelSubfileType?: number;
  /** Compress each tile (full tile size, interleaved samples). */
  tileCodec?: (tile: Uint8Array, tileSize: number, samplesPerPixel: number) => Uint8Array;
  /** ImageDescription for level 0 instead of the OME-XML. */
  description?: string;

  /** SampleFormat (339) values to write, e.g. [1]: Bio-Formats writes one
   *  value even for RGB. Omitted by default. */
  sampleFormat?: number[];
  /** NDPI ZOffsetFromSlideCenter (tag 65424, nm) of the pyramid levels. */
  zOffset?: number;

  /** An ICC profile for level 0, written as InterColorProfile (34675). */
  iccProfile?: Uint8Array;
}

export interface AssociatedImage {
  width: number;
  height: number;
  pixel?: (x: number, y: number) => [number, number, number];
  description?: string;
  newSubfileType?: number;
  sourceLens?: number;
  /** NDPI ZOffsetFromSlideCenter (tag 65424, nm): another focal plane. */
  zOffset?: number;
}

/** Default pattern: pink background with a grid of dark purple discs. */
export function hePattern(x: number, y: number): [number, number, number] {
  const cx = (x % 64) - 32;
  const cy = (y % 64) - 32;
  if (cx * cx + cy * cy < 14 * 14) return [70, 40, 120];
  return [236, 190, 214];
}

interface LevelImage {
  width: number;
  height: number;
  tiles: Uint8Array[];
  /** Tags of an associated image (label, macro). */
  associated?: AssociatedImage;
}

const ASCII = 2;
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;
const UNDEFINED = 7;
const SLONG = 9;
const FLOAT = 11;

interface Entry {
  tag: number;
  type: number;
  /** RATIONAL values are flattened numerator, denominator pairs. */
  values: number[] | Uint8Array;
}

/** JFIF RGB → YCbCr, full range (what TIFF photometric 6 stores). */
function rgbToYCbCr(r: number, g: number, b: number): [number, number, number] {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return [
    clamp(0.299 * r + 0.587 * g + 0.114 * b),
    clamp(-0.168736 * r - 0.331264 * g + 0.5 * b + 128),
    clamp(0.5 * r - 0.418688 * g - 0.081312 * b + 128),
  ];
}

export function buildPyramidalOmeTiff(opts: OmeTiffOptions): Uint8Array {
  const tileSize = opts.tileSize ?? 256;
  const pixel = opts.pixel ?? hePattern;
  const layout = opts.layout ?? 'subifds';
  const mpp = opts.mpp === undefined ? 0.25 : opts.mpp;
  const le = (opts.byteOrder ?? 'II') === 'II';
  const photometric = opts.photometric ?? 'rgb';
  const spp = photometric === 'gray16' ? 1 : 3;
  const bytesPerPx = photometric === 'gray16' ? 2 : 3;
  const gray16 = opts.gray16 ?? ((x: number, y: number) => pixel(x, y)[0] * 100);

  const levels: LevelImage[] = [];
  for (let k = 0; k < opts.levels; k++) {
    const f = (opts.factor ?? 2) ** k;
    const w = Math.max(1, Math.floor(opts.width / f));
    const h = Math.max(1, Math.floor(opts.height / f));
    const tilesX = Math.ceil(w / tileSize);
    const tilesY = Math.ceil(h / tileSize);
    const tiles: Uint8Array[] = [];
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        // TIFF tiles are always full-size; padding beyond the edge is zero.
        const t = new Uint8Array(tileSize * tileSize * bytesPerPx);
        const dv = new DataView(t.buffer);
        for (let yy = 0; yy < tileSize; yy++) {
          const y = ty * tileSize + yy;
          if (y >= h) break;
          for (let xx = 0; xx < tileSize; xx++) {
            const x = tx * tileSize + xx;
            if (x >= w) break;
            const o = (yy * tileSize + xx) * bytesPerPx;
            if (photometric === 'gray16') {
              dv.setUint16(o, gray16(x * f, y * f), le);
              continue;
            }
            const rgb = pixel(x * f, y * f);
            const [a, b, c] = photometric === 'ycbcr' ? rgbToYCbCr(...rgb) : rgb;
            t[o] = a;
            t[o + 1] = b;
            t[o + 2] = c;
          }
        }
        tiles.push(opts.tileCodec ? opts.tileCodec(t, tileSize, spp) : t);
      }
    }
    levels.push({ width: w, height: h, tiles });
  }

  for (const a of opts.associated ?? []) {
    const tiles: Uint8Array[] = [];
    const tilesX = Math.ceil(a.width / tileSize);
    const tilesY = Math.ceil(a.height / tileSize);
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const t = new Uint8Array(tileSize * tileSize * 3);
        if (!a.pixel) {
          for (let o = 2; o < t.length; o += 3) t[o] = 255;
        } else {
          for (let yy = 0; yy < tileSize; yy++) {
            const y = ty * tileSize + yy;
            if (y >= a.height) break;
            for (let xx = 0; xx < tileSize; xx++) {
              const x = tx * tileSize + xx;
              if (x >= a.width) break;
              t.set(a.pixel(x, y), (yy * tileSize + xx) * 3);
            }
          }
        }
        tiles.push(t);
      }
    }
    levels.push({ width: a.width, height: a.height, tiles, associated: a });
  }

  const description =
    opts.description !== undefined
      ? new TextEncoder().encode(`${opts.description}\0`)
      : mpp === null
      ? null
      : new TextEncoder().encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">' +
            '<Image ID="Image:0" Name="fixture"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" ' +
            `Type="uint8" SizeX="${opts.width}" SizeY="${opts.height}" SizeC="3" SizeZ="1" SizeT="1" ` +
            `PhysicalSizeX="${mpp}" PhysicalSizeXUnit="µm" PhysicalSizeY="${mpp}" PhysicalSizeYUnit="µm">` +
            '<Channel ID="Channel:0:0" SamplesPerPixel="3"/></Pixels></Image></OME>\0'
        );

  const out = new ByteWriter(le);
  // Header: II or MM, 42, offset of IFD 0 (patched at the end).
  out.u8(le ? 0x49 : 0x4d);
  out.u8(le ? 0x49 : 0x4d);
  out.u16(42);
  const ifd0OffsetPos = out.length;
  out.u32(0);

  // Pixel data first.
  const tileOffsets: number[][] = levels.map((lvl) =>
    lvl.tiles.map((t) => {
      const at = out.length;
      out.bytes(t);
      return at;
    })
  );

  const entriesFor = (k: number, extra: Entry[]): Entry[] => {
    const lvl = levels[k]!;
    const a = lvl.associated;
    const e: Entry[] = [
      { tag: 254, type: LONG, values: [k === 0 ? 0 : a ? (a.newSubfileType ?? 1) : (opts.levelSubfileType ?? 1)] },
      { tag: 256, type: LONG, values: [lvl.width] },
      { tag: 257, type: LONG, values: [lvl.height] },
      { tag: 258, type: SHORT, values: spp === 1 ? [16] : [8, 8, 8] },
      { tag: 259, type: SHORT, values: [opts.compressionTag ?? 1] },
      {
        tag: 262,
        type: SHORT,
        values: [opts.photometricTag ?? (photometric === 'gray16' ? 1 : photometric === 'ycbcr' ? 6 : 2)],
      },
      { tag: 277, type: SHORT, values: [spp] },
      { tag: 284, type: SHORT, values: [1] },
      { tag: 322, type: SHORT, values: [tileSize] },
      { tag: 323, type: SHORT, values: [tileSize] },
      { tag: 324, type: LONG, values: tileOffsets[k]! },
      { tag: 325, type: LONG, values: lvl.tiles.map((t) => t.length) },
      ...extra,
    ];
    if (photometric === 'ycbcr' || opts.photometricTag === 6) e.push({ tag: 530, type: SHORT, values: [1, 1] });
    if (opts.sampleFormat) e.push({ tag: 339, type: SHORT, values: opts.sampleFormat });
    if (opts.resolution) {
      const ds = opts.width / lvl.width;
      const res = (v: number) => [Math.round((v / ds) * 1000), 1000];
      e.push({ tag: 282, type: RATIONAL, values: res(opts.resolution.x) });
      e.push({ tag: 283, type: RATIONAL, values: res(opts.resolution.y) });
      if (opts.resolution.unit !== null) e.push({ tag: 296, type: SHORT, values: [opts.resolution.unit] });
    }
    if (k === 0 && description) e.push({ tag: 270, type: ASCII, values: description });
    if (k === 0 && opts.iccProfile) e.push({ tag: 34675, type: UNDEFINED, values: opts.iccProfile });
    if (a?.description !== undefined) {
      e.push({ tag: 270, type: ASCII, values: new TextEncoder().encode(`${a.description}\0`) });
    }
    if (a?.sourceLens !== undefined) e.push({ tag: 65421, type: FLOAT, values: [a.sourceLens] });
    const z = a ? a.zOffset : opts.zOffset;
    if (z !== undefined) e.push({ tag: 65424, type: SLONG, values: [z] });
    return e.sort((a, b) => a.tag - b.tag);
  };

  if (layout === 'subifds') {
    const subOffsets: number[] = [];
    for (let k = 1; k < opts.levels; k++) {
      subOffsets.push(writeIfd(out, entriesFor(k, []), 0));
    }
    // Associated images: top-level IFDs chained after IFD 0.
    let after = 0;
    for (let k = levels.length - 1; k >= opts.levels; k--) {
      after = writeIfd(out, entriesFor(k, []), after);
    }
    const extra: Entry[] =
      subOffsets.length > 0 ? [{ tag: 330, type: LONG, values: subOffsets }] : [];
    const ifd0 = writeIfd(out, entriesFor(0, extra), after);
    out.patchU32(ifd0OffsetPos, ifd0);
  } else {
    // Write from the smallest level up so each IFD knows its successor.
    let next = 0;
    for (let k = levels.length - 1; k >= 0; k--) {
      next = writeIfd(out, entriesFor(k, []), next);
    }
    out.patchU32(ifd0OffsetPos, next);
  }
  return out.toUint8Array();
}

function writeIfd(out: ByteWriter, entries: Entry[], nextIfd: number): number {
  // Out-of-line values first, then the IFD itself (word aligned).
  const inline: Array<{ entry: Entry; count: number; data: Uint8Array }> = [];
  for (const entry of entries) {
    const data = encodeValues(entry, out.littleEndian);
    const count = entry.type === RATIONAL ? entry.values.length / 2 : entry.values.length;
    inline.push({ entry, count, data });
  }
  const offsets = inline.map(({ data }) => {
    if (data.length <= 4) return -1;
    out.align();
    const at = out.length;
    out.bytes(data);
    return at;
  });
  out.align();
  const ifdAt = out.length;
  out.u16(entries.length);
  inline.forEach(({ entry, count, data }, i) => {
    out.u16(entry.tag);
    out.u16(entry.type);
    out.u32(count);
    if (data.length <= 4) {
      const pad = new Uint8Array(4);
      pad.set(data);
      out.bytes(pad);
    } else {
      out.u32(offsets[i]!);
    }
  });
  out.u32(nextIfd);
  return ifdAt;
}

function encodeValues(entry: Entry, le: boolean): Uint8Array {
  if (entry.type === ASCII || entry.type === UNDEFINED) return entry.values as Uint8Array;
  const size = entry.type === SHORT ? 2 : 4;
  const buf = new Uint8Array(entry.values.length * size);
  const dv = new DataView(buf.buffer);
  Array.from(entry.values).forEach((v, i) => {
    if (entry.type === FLOAT) dv.setFloat32(i * 4, v, le);
    else if (entry.type === SLONG) dv.setInt32(i * 4, v, le);
    else if (size === 2) dv.setUint16(i * 2, v, le);
    else dv.setUint32(i * 4, v, le);
  });
  return buf;
}

class ByteWriter {
  private chunks: Uint8Array[] = [];
  length = 0;
  private patches: Array<{ at: number; value: number }> = [];

  constructor(readonly littleEndian = true) {}

  u8(v: number): void {
    this.bytes(new Uint8Array([v & 0xff]));
  }
  u16(v: number): void {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v, this.littleEndian);
    this.bytes(b);
  }
  u32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, this.littleEndian);
    this.bytes(b);
  }
  bytes(b: Uint8Array): void {
    this.chunks.push(b);
    this.length += b.length;
  }
  align(): void {
    if (this.length % 2 === 1) this.u8(0);
  }
  patchU32(at: number, value: number): void {
    this.patches.push({ at, value });
  }
  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    const dv = new DataView(out.buffer);
    for (const p of this.patches) dv.setUint32(p.at, p.value, this.littleEndian);
    return out;
  }
}

/** Single-level JPEG-compressed tiled TIFF from pre-encoded tiles, for
 *  decoder tests. `jpegTables` goes into the JPEGTables tag. */
export function buildJpegTiff(opts: {
  width: number;
  height: number;
  tileSize: number;
  tiles: Uint8Array[];
  jpegTables?: Uint8Array;
  /** 2 = RGB, 6 = YCbCr. */
  photometric: 2 | 6;
}): Uint8Array {
  const out = new ByteWriter(true);
  out.u8(0x49);
  out.u8(0x49);
  out.u16(42);
  const ifd0OffsetPos = out.length;
  out.u32(0);
  const offsets = opts.tiles.map((t) => {
    out.align();
    const at = out.length;
    out.bytes(t);
    return at;
  });
  const entries: Entry[] = [
    { tag: 256, type: LONG, values: [opts.width] },
    { tag: 257, type: LONG, values: [opts.height] },
    { tag: 258, type: SHORT, values: [8, 8, 8] },
    { tag: 259, type: SHORT, values: [7] },
    { tag: 262, type: SHORT, values: [opts.photometric] },
    { tag: 277, type: SHORT, values: [3] },
    { tag: 284, type: SHORT, values: [1] },
    { tag: 322, type: SHORT, values: [opts.tileSize] },
    { tag: 323, type: SHORT, values: [opts.tileSize] },
    { tag: 324, type: LONG, values: offsets },
    { tag: 325, type: LONG, values: opts.tiles.map((t) => t.length) },
  ];
  if (opts.jpegTables) entries.push({ tag: 347, type: UNDEFINED, values: opts.jpegTables });
  if (opts.photometric === 6) entries.push({ tag: 530, type: SHORT, values: [1, 1] });
  out.patchU32(ifd0OffsetPos, writeIfd(out, entries, 0));
  return out.toUint8Array();
}
