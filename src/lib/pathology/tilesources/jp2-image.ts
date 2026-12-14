// Stand-alone JPEG 2000 image (.jp2, .j2k). The codestream's own wavelet
// levels serve as the pyramid: level k is decoded at 1 / 2^k resolution on
// first use and kept. Each level is decoded whole (the codec has no region
// decode), so the image size is capped; larger images must be converted to
// a tiled pyramidal TIFF.

import type { SlideMetadata, TileLoader } from '../../../types';
import { Jp2kError, readJ2kHeader, readJp2, type Jp2kImage } from './jp2k';
import { decodeJp2kOffThread } from './jp2k-pool';
import { SlideFormatError } from './errors';
import { createMosaic, type MosaicLevel, type RgbaImage } from './mosaic';

/** Largest stand-alone JPEG 2000 image decoded in one piece (pixels). */
const JP2_MAX_PIXELS = 64_000_000;
/** Coarsest level kept: stop halving below this many pixels on the long side. */
const MIN_LEVEL_SIDE = 256;

export async function createJp2TileLoader(bytes: Uint8Array, filename: string): Promise<TileLoader> {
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
  if (header.width * header.height > JP2_MAX_PIXELS) {
    throw new SlideFormatError(
      `JPEG 2000 file ${filename} is ${header.width} × ${header.height} pixels. TAMIAS decodes ` +
        `stand-alone JPEG 2000 images whole and only up to ${JP2_MAX_PIXELS / 1e6} megapixels. ${convert}`
    );
  }
  if (header.subsampled || header.signed || header.bitDepth > 16 || ![1, 3, 4].includes(header.components)) {
    throw new SlideFormatError(
      `JPEG 2000 file ${filename} uses ${describe(header)}, which TAMIAS does not decode. ${convert}`
    );
  }

  const ycbcr = contents.colourSpace === 18;
  const nl = header.decompositions ?? 0;
  const levels: MosaicLevel[] = [];
  for (let k = 0; k <= nl; k++) {
    const f = 2 ** k;
    const width = Math.ceil(header.width / f);
    const height = Math.ceil(header.height / f);
    if (k > 0 && Math.max(width, height) < MIN_LEVEL_SIDE) break;
    levels.push({
      width,
      height,
      downsample: f,
      pieces: [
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
      ],
    });
  }
  // Keep every decoded level: the viewer asks for several at once, and
  // decoding a level again costs a full decode of the codestream.
  const mosaic = createMosaic(levels, { cacheBytes: JP2_MAX_PIXELS * 4 * 1.4 });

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
