/**
 * Minimal pyramidal OME-TIFF writer for tests. Generates the file in memory
 * so no binary fixture has to be committed.
 *
 * - Classic little-endian TIFF, tiled, uncompressed, 8-bit RGB.
 * - Level 0 carries OME-XML in ImageDescription with PhysicalSizeX/Y.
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
   *  the pyramid, filled with solid blue. Only with layout 'ifd-chain'. */
  associated?: Array<{ width: number; height: number }>;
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
}

const SHORT = 3;
const LONG = 4;
const ASCII = 2;

interface Entry {
  tag: number;
  type: number;
  values: number[] | Uint8Array;
}

export function buildPyramidalOmeTiff(opts: OmeTiffOptions): Uint8Array {
  const tileSize = opts.tileSize ?? 256;
  const pixel = opts.pixel ?? hePattern;
  const layout = opts.layout ?? 'subifds';
  const mpp = opts.mpp === undefined ? 0.25 : opts.mpp;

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
        const t = new Uint8Array(tileSize * tileSize * 3);
        for (let yy = 0; yy < tileSize; yy++) {
          const y = ty * tileSize + yy;
          if (y >= h) break;
          for (let xx = 0; xx < tileSize; xx++) {
            const x = tx * tileSize + xx;
            if (x >= w) break;
            const [r, g, b] = pixel(x * f, y * f);
            const o = (yy * tileSize + xx) * 3;
            t[o] = r;
            t[o + 1] = g;
            t[o + 2] = b;
          }
        }
        tiles.push(t);
      }
    }
    levels.push({ width: w, height: h, tiles });
  }

  if (opts.associated?.length && layout !== 'ifd-chain') {
    throw new Error('associated images need the ifd-chain layout');
  }
  for (const a of opts.associated ?? []) {
    const tiles: Uint8Array[] = [];
    const count = Math.ceil(a.width / tileSize) * Math.ceil(a.height / tileSize);
    for (let i = 0; i < count; i++) {
      const t = new Uint8Array(tileSize * tileSize * 3);
      for (let o = 2; o < t.length; o += 3) t[o] = 255;
      tiles.push(t);
    }
    levels.push({ width: a.width, height: a.height, tiles });
  }

  const description =
    mpp === null
      ? null
      : new TextEncoder().encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">' +
            '<Image ID="Image:0" Name="fixture"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" ' +
            `Type="uint8" SizeX="${opts.width}" SizeY="${opts.height}" SizeC="3" SizeZ="1" SizeT="1" ` +
            `PhysicalSizeX="${mpp}" PhysicalSizeXUnit="µm" PhysicalSizeY="${mpp}" PhysicalSizeYUnit="µm">` +
            '<Channel ID="Channel:0:0" SamplesPerPixel="3"/></Pixels></Image></OME>\0'
        );

  const out = new ByteWriter();
  // Header: II, 42, offset of IFD 0 (patched at the end).
  out.u8(0x49);
  out.u8(0x49);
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
    const e: Entry[] = [
      { tag: 254, type: LONG, values: [k === 0 ? 0 : 1] },
      { tag: 256, type: LONG, values: [lvl.width] },
      { tag: 257, type: LONG, values: [lvl.height] },
      { tag: 258, type: SHORT, values: [8, 8, 8] },
      { tag: 259, type: SHORT, values: [1] },
      { tag: 262, type: SHORT, values: [2] },
      { tag: 277, type: SHORT, values: [3] },
      { tag: 284, type: SHORT, values: [1] },
      { tag: 322, type: SHORT, values: [tileSize] },
      { tag: 323, type: SHORT, values: [tileSize] },
      { tag: 324, type: LONG, values: tileOffsets[k]! },
      { tag: 325, type: LONG, values: lvl.tiles.map((t) => t.length) },
      ...extra,
    ];
    if (k === 0 && description) e.push({ tag: 270, type: ASCII, values: description });
    return e.sort((a, b) => a.tag - b.tag);
  };

  if (layout === 'subifds') {
    const subOffsets: number[] = [];
    for (let k = 1; k < levels.length; k++) {
      subOffsets.push(writeIfd(out, entriesFor(k, []), 0));
    }
    const extra: Entry[] =
      subOffsets.length > 0 ? [{ tag: 330, type: LONG, values: subOffsets }] : [];
    const ifd0 = writeIfd(out, entriesFor(0, extra), 0);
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
    const data = encodeValues(entry);
    const count = entry.values.length;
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

function encodeValues(entry: Entry): Uint8Array {
  if (entry.type === ASCII) return entry.values as Uint8Array;
  const size = entry.type === SHORT ? 2 : 4;
  const buf = new Uint8Array(entry.values.length * size);
  const dv = new DataView(buf.buffer);
  Array.from(entry.values).forEach((v, i) => {
    if (size === 2) dv.setUint16(i * 2, v, true);
    else dv.setUint32(i * 4, v, true);
  });
  return buf;
}

class ByteWriter {
  private chunks: Uint8Array[] = [];
  length = 0;
  private patches: Array<{ at: number; value: number }> = [];

  u8(v: number): void {
    this.bytes(new Uint8Array([v & 0xff]));
  }
  u16(v: number): void {
    this.bytes(new Uint8Array([v & 0xff, (v >> 8) & 0xff]));
  }
  u32(v: number): void {
    this.bytes(new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff]));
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
    for (const p of this.patches) dv.setUint32(p.at, p.value, true);
    return out;
  }
}
