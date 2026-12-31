// Ventana BIF (BigTIFF from VENTANA scanners). The pyramid levels are TIFF
// directories described "level=N mag=M"; the full-resolution level holds an
// XMP packet (<EncodeInfo>) that says how its camera tiles join: the tiles of
// each scanned area (AOI) are numbered from 1 in a serpentine, starting at
// the bottom left (left to right on the bottom row, right to left on the next
// one up, and so on), and each <TileJointInfo> gives the overlap of two
// neighbouring tiles in pixels: Direction LEFT or RIGHT for a horizontal pair,
// UP for a vertical one. The TIFF stores every tile whole, side by side, so
// without the joints the slide shows a seam and a shift at each overlap.
//
// Placement (verified on a real DP 200 slide, where joints of 24 px and of 0
// alternate between columns): the tile right of another starts OverlapX
// pixels before the other's right edge; the tile above another ends OverlapY
// pixels below the other's top. Each tile is shown up to where the next one
// starts, so overlaps are not drawn twice. The lower levels are the same
// grid shrunk: each of their TIFF tiles holds downsample × downsample camera
// tiles, each placed where its full-resolution tile is.
//
// A BIF without stitching XML (a "Ventana TIFF") is read as a plain
// pyramidal TIFF by the caller.

import type { GeoTIFFImage, Pool } from 'geotiff';
import { createMosaic, type Mosaic, type MosaicLevel, type MosaicPiece, type RgbaImage } from './mosaic';
import { descendantsNamed, parseXml, type XmlElement } from './xml';

export interface BifArea {
  /** First tile column and row of the area in the TIFF tile grid. */
  startCol: number;
  startRow: number;
  across: number;
  down: number;
  /** Level-0 position of each tile's top left corner, row-major within the area. */
  x: number[];
  y: number[];
}

export interface BifLayout {
  tileW: number;
  tileH: number;
  areas: BifArea[];
  /** Size of the stitched full-resolution image. */
  width: number;
  height: number;
}

const num = (el: XmlElement, name: string): number => {
  const v = Number(el.attrs[name]);
  if (!Number.isFinite(v)) throw new Error(`its stitching XML has no number in ${el.name} ${name}`);
  return v;
};

/** The serpentine tile number (1-based) as a column and row from the top. */
export function serpentine(n: number, across: number, down: number): { col: number; row: number } {
  const k = n - 1;
  const fromBottom = Math.floor(k / across);
  let col = k % across;
  if (fromBottom % 2 === 1) col = across - 1 - col;
  return { col, row: down - 1 - fromBottom };
}

/** The stitching of a BIF's full-resolution level from its XMP, or null when there is none. */
export function parseBifLayout(xmp: string | undefined, tileW: number, tileH: number): BifLayout | null {
  if (!xmp || !xmp.includes('<EncodeInfo') || !xmp.includes('ImageInfo')) return null;
  const doc = parseXml(xmp);
  const infos = descendantsNamed(doc, 'ImageInfo');
  const origins = descendantsNamed(doc, 'AoiOrigin')[0]?.children ?? [];
  const areas: BifArea[] = [];
  infos.forEach((info, i) => {
    if (info.attrs.AOIScanned !== undefined && num(info, 'AOIScanned') === 0) return;
    if (num(info, 'Width') !== tileW || num(info, 'Height') !== tileH) {
      throw new Error(`its tiles are ${tileW} × ${tileH} px but the stitching XML says ${info.attrs.Width} × ${info.attrs.Height}`);
    }
    const origin = origins[i];
    const startCol = origin ? Math.round(num(origin, 'OriginX') / tileW) : 0;
    const startRow = origin ? Math.round(num(origin, 'OriginY') / tileH) : 0;
    const across = num(info, 'NumCols');
    const down = num(info, 'NumRows');
    if (!(across >= 1 && down >= 1)) throw new Error('an area of its stitching XML has no tiles');
    // Steps between neighbours: right of (col, row), and below (col, row).
    const stepRight = new Map<number, { dx: number; dy: number }>();
    const stepDown = new Map<number, { dx: number; dy: number }>();
    const at = (c: number, r: number) => r * across + c;
    for (const j of info.children.filter((c) => c.name === 'TileJointInfo')) {
      const a = serpentine(num(j, 'Tile1'), across, down);
      const b = serpentine(num(j, 'Tile2'), across, down);
      const ox = num(j, 'OverlapX');
      const oy = num(j, 'OverlapY');
      const dir = j.attrs.Direction;
      if (dir === 'LEFT' || dir === 'RIGHT') {
        if (a.row !== b.row || Math.abs(a.col - b.col) !== 1) throw new Error(`a ${dir} joint of its stitching XML joins tiles that are not side by side`);
        const left = a.col < b.col ? a : b;
        stepRight.set(at(left.col, left.row), { dx: tileW - ox, dy: -oy });
      } else if (dir === 'UP') {
        if (a.col !== b.col || Math.abs(a.row - b.row) !== 1) throw new Error('an UP joint of its stitching XML joins tiles that are not one above the other');
        const top = a.row < b.row ? a : b;
        stepDown.set(at(top.col, top.row), { dx: -ox, dy: tileH - oy });
      } else {
        throw new Error(`its stitching XML has a joint direction "${dir}"`);
      }
    }
    // Positions: down the first column, then along each row.
    const x = new Array<number>(across * down);
    const y = new Array<number>(across * down);
    x[0] = 0;
    y[0] = 0;
    for (let r = 1; r < down; r++) {
      const s = stepDown.get(at(0, r - 1)) ?? { dx: 0, dy: tileH };
      x[at(0, r)] = x[at(0, r - 1)]! + s.dx;
      y[at(0, r)] = y[at(0, r - 1)]! + s.dy;
    }
    for (let r = 0; r < down; r++) {
      for (let c = 1; c < across; c++) {
        const s = stepRight.get(at(c - 1, r)) ?? { dx: tileW, dy: 0 };
        x[at(c, r)] = x[at(c - 1, r)]! + s.dx;
        y[at(c, r)] = y[at(c - 1, r)]! + s.dy;
      }
    }
    areas.push({ startCol, startRow, across, down, x, y });
  });
  if (areas.length === 0) return null;
  // Areas side by side in the tile grid keep their grid offset (one area: none).
  let width = 0;
  let height = 0;
  for (const a of areas) {
    const ox = a.startCol * tileW;
    const oy = a.startRow * tileH;
    for (let k = 0; k < a.x.length; k++) {
      a.x[k] = a.x[k]! + ox;
      a.y[k] = a.y[k]! + oy;
      width = Math.max(width, a.x[k]! + tileW);
      height = Math.max(height, a.y[k]! + tileH);
    }
  }
  return { tileW, tileH, areas, width: Math.ceil(width), height: Math.ceil(height) };
}

export interface BifLevel {
  image: GeoTIFFImage;
  /** Level-0 pixels per pixel of this level (1, 2, 4, …). */
  downsample: number;
}

/** A mosaic of the stitched slide: every level placed by the full-resolution joints. */
export function createBifMosaic(layout: BifLayout, levels: BifLevel[], pool: () => Pool | null): Mosaic {
  const { tileW, tileH } = layout;
  const mosaicLevels: MosaicLevel[] = levels.map(({ image, downsample: ds }, li) => {
    const sw = tileW / ds;
    const sh = tileH / ds;
    const tiffW = image.getWidth();
    const tiffH = image.getHeight();
    const decoded = new Map<string, Promise<RgbaImage>>();
    const tiffTile = (tc: number, tr: number): Promise<RgbaImage> => {
      const key = `${tc}:${tr}`;
      let p = decoded.get(key);
      if (!p) {
        p = readTile(image, tc, tr, tileW, tileH, tiffW, tiffH, pool());
        decoded.set(key, p);
        // The mosaic caches what it draws; this map only joins requests in flight.
        void p.finally(() => decoded.delete(key));
      }
      return p;
    };
    const pieces: MosaicPiece[] = [];
    for (const a of layout.areas) {
      for (let r = 0; r < a.down; r++) {
        for (let c = 0; c < a.across; c++) {
          const k = r * a.across + c;
          // Shown up to where the next tile starts.
          const right = c + 1 < a.across ? a.x[k + 1]! - a.x[k]! : tileW;
          const below = r + 1 < a.down ? a.y[k + a.across]! - a.y[k]! : tileH;
          const w = Math.max(1, Math.round(Math.min(tileW, right) / ds));
          const h = Math.max(1, Math.round(Math.min(tileH, below) / ds));
          // This camera tile's part of the level's TIFF.
          const px = (a.startCol + c) * sw;
          const py = (a.startRow + r) * sh;
          const tc = Math.floor(px / tileW);
          const tr = Math.floor(py / tileH);
          pieces.push({
            x: Math.round(a.x[k]! / ds),
            y: Math.round(a.y[k]! / ds),
            w: Math.min(w, Math.ceil(sw)),
            h: Math.min(h, Math.ceil(sh)),
            srcX: Math.round(px - tc * tileW),
            srcY: Math.round(py - tr * tileH),
            image: { key: `bif:${li}:${tc}:${tr}`, decode: () => tiffTile(tc, tr) },
          });
        }
      }
    }
    return { width: Math.ceil(layout.width / ds), height: Math.ceil(layout.height / ds), downsample: ds, pieces };
  });
  return createMosaic(mosaicLevels);
}

/** One TIFF tile as RGBA (edge tiles cropped to the image). */
async function readTile(
  image: GeoTIFFImage,
  tc: number,
  tr: number,
  tileW: number,
  tileH: number,
  width: number,
  height: number,
  pool: Pool | null
): Promise<RgbaImage> {
  const x0 = tc * tileW;
  const y0 = tr * tileH;
  const x1 = Math.min(width, x0 + tileW);
  const y1 = Math.min(height, y0 + tileH);
  const w = x1 - x0;
  const h = y1 - y0;
  const rgb = (await image.readRGB({ window: [x0, y0, x1, y1], interleave: true, ...(pool ? { pool } : {}) })) as unknown as ArrayLike<number>;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = rgb[i * 3]!;
    rgba[i * 4 + 1] = rgb[i * 3 + 1]!;
    rgba[i * 4 + 2] = rgb[i * 3 + 2]!;
    rgba[i * 4 + 3] = 255;
  }
  return { width: w, height: h, rgba };
}
