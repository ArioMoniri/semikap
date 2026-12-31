// Stand-alone JPEG 2000 image (.jp2, .j2k). The codestream's own wavelet
// levels serve as the pyramid: level k is decoded at 1 / 2^k resolution on
// first use and kept. Up to 64 megapixels each level is decoded whole (the
// codec has no region decode). Larger images are decoded by their codestream
// tiles (jp2-tiles.ts): each tile at each level on its own, as the view
// needs it, and the coarse levels of 16 megapixels or less whole. A larger
// image stored as one tile cannot be split and must be converted to a tiled
// pyramidal TIFF.

import type { SlideMetadata, TileLoader } from '../../../types';
import { Jp2kError, readJ2kHeader, readJp2, type Jp2kImage } from './jp2k';
import { decodeJp2kOffThread } from './jp2k-pool';
import { indexJ2kTiles, tileCodestream, tileRect, type J2kTiling } from './jp2-tiles';
import { SlideFormatError } from './errors';
import { createMosaic, type MosaicLevel, type RgbaImage } from './mosaic';

/** Largest stand-alone JPEG 2000 image decoded in one piece (pixels). */
const JP2_MAX_PIXELS = 64_000_000;
/** Coarsest level kept: stop halving below this many pixels on the long side. */
const MIN_LEVEL_SIDE = 256;

export interface Jp2LoaderOptions {
  /** Largest image decoded in one piece; above it, by tiles. The tests lower it. */
  maxWholePixels?: number;
}

export async function createJp2TileLoader(
  bytes: Uint8Array,
  filename: string,
  opts: Jp2LoaderOptions = {}
): Promise<TileLoader> {
  const maxWhole = opts.maxWholePixels ?? JP2_MAX_PIXELS;
  let contents: ReturnType<typeof readJp2>;
  let header: ReturnType<typeof readJ2kHeader>;
  try {
    contents = readJp2(bytes);
    header = readJ2kHeader(contents.codestream);
  } catch (e) {
    throw new SlideFormatError(`JPEG 2000 file ${filename} could not be read: ${(e as Error).message}`);
  }
  const convert =
    `Convert it to a tiled pyramidal TIFF first, for example:\n\n` +
    `  vips tiffsave "${filename}" out.tif --tile --pyramid --compression jpeg --Q 90 --bigtiff`;
  const mp = (n: number) => `${Math.round(n / 1e5) / 10} megapixels`;
  let tiling: J2kTiling | null = null;
  if (header.width * header.height > maxWhole) {
    const size = `JPEG 2000 file ${filename} is ${header.width} × ${header.height} pixels`;
    const limit = `TAMIAS decodes stand-alone JPEG 2000 images over ${mp(maxWhole)} tile by tile`;
    try {
      tiling = indexJ2kTiles(contents.codestream);
    } catch (e) {
      throw new SlideFormatError(`${size}. ${limit}, and its tiles cannot be read one by one: ${(e as Error).message} ${convert}`);
    }
    if (tiling.columns * tiling.rows === 1) {
      throw new SlideFormatError(`${size} in a single tile. ${limit}; a single tile would have to be decoded whole. ${convert}`);
    }
    if (tiling.tileWidth * tiling.tileHeight > maxWhole) {
      throw new SlideFormatError(
        `${size} in tiles of ${tiling.tileWidth} × ${tiling.tileHeight}. ${limit}, with tiles of up to ${mp(maxWhole)}. ${convert}`
      );
    }
  }
  if (header.subsampled || header.signed || header.bitDepth > 16 || ![1, 3, 4].includes(header.components)) {
    throw new SlideFormatError(
      `JPEG 2000 file ${filename} uses ${describe(header)}, which TAMIAS does not decode. ${convert}`
    );
  }

  const ycbcr = contents.colourSpace === 18;
  const nl = header.decompositions ?? 0;
  const levels: MosaicLevel[] = [];
  // A level is decoded whole when it is small enough (always without tiling).
  const wholeLevel = Math.min(maxWhole, tiling ? maxWhole / 4 : maxWhole);
  for (let k = 0; k <= nl; k++) {
    const f = 2 ** k;
    const width = Math.ceil((header.offsetX + header.width) / f) - Math.ceil(header.offsetX / f);
    const height = Math.ceil((header.offsetY + header.height) / f) - Math.ceil(header.offsetY / f);
    if (k > 0 && Math.max(width, height) < MIN_LEVEL_SIDE) break;
    const whole = !tiling || width * height <= wholeLevel;
    levels.push({
      width,
      height,
      downsample: f,
      pieces: whole
        ? [
            {
              x: 0,
              y: 0,
              w: width,
              h: height,
              srcX: 0,
              srcY: 0,
              image: {
                key: `jp2:${k}`,
                decode: async () =>
                  toRgba(await decodeJp2kOffThread(contents.codestream, { reduce: k, ycbcr }), filename),
              },
            },
          ]
        : tilePieces(contents.codestream, tiling!, k, ycbcr, filename),
    });
  }
  // Without tiles, keep every decoded level: the viewer asks for several at
  // once, and decoding a level again costs a full decode of the codestream.
  const mosaic = tiling ? createMosaic(levels) : createMosaic(levels, { cacheBytes: JP2_MAX_PIXELS * 4 * 1.4 });

  const meta: SlideMetadata = {
    width: header.width,
    height: header.height,
    mppX: contents.mpp?.x ?? null,
    mppY: contents.mpp?.y ?? null,
    ...mosaic.levelMeta(),
    sourceName: filename,
  };
  return {
    meta,
    readRegion: (x0, y0, w, h, tw, th) => mosaic.readRegion(x0, y0, w, h, tw, th),
    dispose: () => mosaic.clearCache(),
  };
}

/** One piece per codestream tile of level `k`, each decoded on its own. */
function tilePieces(
  cs: Uint8Array,
  t: J2kTiling,
  k: number,
  ycbcr: boolean,
  filename: string
): MosaicLevel['pieces'] {
  const pieces: MosaicLevel['pieces'] = [];
  for (let i = 0; i < t.columns * t.rows; i++) {
    const r = tileRect(t, i, k);
    if (r.w <= 0 || r.h <= 0 || !t.parts.has(i)) continue;
    pieces.push({
      ...r,
      srcX: 0,
      srcY: 0,
      image: {
        key: `jp2:${k}:${i}`,
        decode: async () => {
          const img = toRgba(await decodeJp2kOffThread(tileCodestream(cs, t, i), { reduce: k, ycbcr }), filename);
          if (img.width !== r.w || img.height !== r.h) {
            throw new Jp2kError(`JPEG 2000 file ${filename}: tile ${i} decoded to ${img.width} × ${img.height} pixels, not ${r.w} × ${r.h}.`);
          }
          return img;
        },
      },
    });
  }
  return pieces;
}

function describe(h: ReturnType<typeof readJ2kHeader>): string {
  if (h.subsampled) return 'subsampled colour components';
  if (h.signed) return 'signed samples';
  if (h.bitDepth > 16) return `${h.bitDepth}-bit samples`;
  return `${h.components} colour components`;
}

/** Interleaved samples (1, 3 or 4 per pixel, 8 or 16 bits) → RGBA. */
function toRgba(img: Jp2kImage, filename: string): RgbaImage {
  const n = img.width * img.height;
  const c = img.components;
  if (img.data.length < n * c) throw new Jp2kError(`JPEG 2000 file ${filename} decoded short.`);
  const scale = 255 / (2 ** img.bitDepth - 1);
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const s = i * c;
    const o = i * 4;
    const r = img.data[s]! * scale;
    rgba[o] = r;
    rgba[o + 1] = c >= 3 ? img.data[s + 1]! * scale : r;
    rgba[o + 2] = c >= 3 ? img.data[s + 2]! * scale : r;
    rgba[o + 3] = c === 4 ? img.data[s + 3]! * scale : 255;
  }
  return { width: img.width, height: img.height, rgba };
}
