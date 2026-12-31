// The tiles of a JPEG 2000 codestream (ISO/IEC 15444-1, annex A), so a large
// stand-alone image can be decoded one tile at a time instead of whole. Each
// tile is coded on its own; a tile's codestream is the main header with the
// image area set to that tile (on the same reference grid, so every wavelet
// level, code-block and precinct is where it was) followed by the tile's own
// tile-parts, renumbered as tile 0. OpenJPEG then decodes exactly the samples
// the whole image holds there.

import { Jp2kError } from './jp2k';

const SOC = 0xff4f;
const SIZ = 0xff51;
const SOT = 0xff90;
const EOC = 0xffd9;
/** Main-header markers that describe every tile at once: dropped (TLM, PLM),
 *  or impossible to split here (PPM, packed packet headers). */
const TLM = 0xff55;
const PLM = 0xff57;
const PPM = 0xff60;

export interface J2kTiling {
  /** Image area on the reference grid: XOsiz, YOsiz to Xsiz, Ysiz. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Tile grid: XTOsiz, YTOsiz and XTsiz, YTsiz. */
  tileX0: number;
  tileY0: number;
  tileWidth: number;
  tileHeight: number;
  columns: number;
  rows: number;
  /** Main-header marker segments after SOC, TLM and PLM left out. */
  main: Uint8Array[];
  /** Index in `main` of the SIZ segment. */
  siz: number;
  /** Each tile's tile-parts, in file order: [start, end) in the codestream. */
  parts: Map<number, [number, number][]>;
}

/** Index the tiles of a codestream. Throws a Jp2kError naming what stops it. */
export function indexJ2kTiles(cs: Uint8Array): J2kTiling {
  const dv = new DataView(cs.buffer, cs.byteOffset, cs.byteLength);
  if (cs.length < 4 || dv.getUint16(0) !== SOC) {
    throw new Jp2kError('JPEG 2000 data does not start with a codestream marker (SOC).');
  }
  const main: Uint8Array[] = [];
  let siz = -1;
  let p = 2;
  for (;;) {
    if (p + 4 > cs.length) throw new Jp2kError('the JPEG 2000 codestream ends in its main header.');
    const marker = dv.getUint16(p);
    if (marker === SOT) break;
    const len = dv.getUint16(p + 2);
    if (len < 2 || p + 2 + len > cs.length) throw new Jp2kError('the JPEG 2000 main header is damaged.');
    if (marker === PPM) {
      throw new Jp2kError('the codestream packs the packet headers of all tiles in its main header (PPM)');
    }
    if (marker === SIZ) siz = main.length;
    if (marker !== TLM && marker !== PLM) main.push(cs.subarray(p, p + 2 + len));
    p += 2 + len;
  }
  if (siz < 0) throw new Jp2kError('JPEG 2000 codestream has no readable SIZ marker.');
  const s = new DataView(main[siz]!.buffer, main[siz]!.byteOffset + 4);
  const t: J2kTiling = {
    x1: s.getUint32(2),
    y1: s.getUint32(6),
    x0: s.getUint32(10),
    y0: s.getUint32(14),
    tileWidth: s.getUint32(18),
    tileHeight: s.getUint32(22),
    tileX0: s.getUint32(26),
    tileY0: s.getUint32(30),
    columns: 0,
    rows: 0,
    main,
    siz,
    parts: new Map(),
  };
  if (t.tileWidth === 0 || t.tileHeight === 0) throw new Jp2kError('the JPEG 2000 tile size is zero.');
  t.columns = Math.ceil((t.x1 - t.tileX0) / t.tileWidth);
  t.rows = Math.ceil((t.y1 - t.tileY0) / t.tileHeight);
  const tiles = t.columns * t.rows;
  while (p + 12 <= cs.length && dv.getUint16(p) === SOT) {
    const index = dv.getUint16(p + 4);
    let length = dv.getUint32(p + 6);
    // Psot 0: the last tile-part, up to the end of the codestream.
    if (length === 0) length = cs.length - p - (dv.getUint16(cs.length - 2) === EOC ? 2 : 0);
    if (index >= tiles || length < 14 || p + length > cs.length) {
      throw new Jp2kError('a JPEG 2000 tile-part header is damaged.');
    }
    const list = t.parts.get(index) ?? [];
    list.push([p, p + length]);
    t.parts.set(index, list);
    p += length;
  }
  return t;
}

/** The codestream of tile `index` alone. */
export function tileCodestream(cs: Uint8Array, t: J2kTiling, index: number): Uint8Array {
  const parts = t.parts.get(index);
  if (!parts) throw new Jp2kError(`the JPEG 2000 codestream holds no data for tile ${index}.`);
  const r = tileArea(t, index);
  const siz = t.main[t.siz]!.slice();
  const s = new DataView(siz.buffer, 4);
  s.setUint32(2, r.x1);
  s.setUint32(6, r.y1);
  s.setUint32(10, r.x0);
  s.setUint32(14, r.y0);
  s.setUint32(26, r.gridX0);
  s.setUint32(30, r.gridY0);
  const size =
    2 + t.main.reduce((n, m) => n + m.length, 0) + parts.reduce((n, [a, b]) => n + b - a, 0) + 2;
  const out = new Uint8Array(size);
  const o = new DataView(out.buffer);
  o.setUint16(0, SOC);
  let w = 2;
  t.main.forEach((m, i) => {
    out.set(i === t.siz ? siz : m, w);
    w += m.length;
  });
  for (const [a, b] of parts) {
    out.set(cs.subarray(a, b), w);
    o.setUint16(w + 4, 0); // Isot: tile 0 of the one-tile image
    w += b - a;
  }
  o.setUint16(w, EOC);
  return out;
}

/** Tile `index` on the reference grid: its grid cell and the part of the image in it. */
function tileArea(t: J2kTiling, index: number) {
  const p = index % t.columns;
  const q = Math.floor(index / t.columns);
  const gridX0 = t.tileX0 + p * t.tileWidth;
  const gridY0 = t.tileY0 + q * t.tileHeight;
  return {
    gridX0,
    gridY0,
    x0: Math.max(gridX0, t.x0),
    y0: Math.max(gridY0, t.y0),
    x1: Math.min(gridX0 + t.tileWidth, t.x1),
    y1: Math.min(gridY0 + t.tileHeight, t.y1),
  };
}

/** Where tile `index` lies in the image at 1 / 2^reduce resolution. */
export function tileRect(t: J2kTiling, index: number, reduce: number) {
  const f = 2 ** reduce;
  const a = tileArea(t, index);
  const at = (v: number) => Math.ceil(v / f);
  return {
    x: at(a.x0) - at(t.x0),
    y: at(a.y0) - at(t.y0),
    w: at(a.x1) - at(a.x0),
    h: at(a.y1) - at(a.y0),
  };
}
