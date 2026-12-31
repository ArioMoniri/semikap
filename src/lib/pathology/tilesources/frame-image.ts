// One compressed frame of a DICOM whole-slide image, decoded to RGBA.
// JPEG baseline goes through the browser's image decoder (createImageBitmap;
// in Node, which the unit tests use, geotiff's JavaScript decoder); JPEG 2000
// and High-Throughput JPEG 2000 through OpenJPEG; JPEG-LS, JPEG lossless,
// JPEG XL and RLE through frame-codecs.ts. In the slide view this runs in the
// tile decode workers (#285, tiff-decode.worker.ts); in the inference worker
// and in Node it runs where it is called.
//
// Above 8 bits per sample the samples are mapped to the screen through the
// slide's display window (`window`), the same window for every tile.

import type { DisplayRange } from '../../../types';
import {
  decodeJpegLossless,
  decodeJpegLs,
  decodeJpegXl,
  decodeRle,
  type FrameLayout,
  type FrameSamples,
} from './frame-codecs';
import { decodeJp2k } from './jp2k';
import type { RgbaImage } from './mosaic';
import { decodeRasterImage } from './raster';

export type { FrameLayout, FrameSamples } from './frame-codecs';

export type FrameFormat = 'jpeg' | 'j2k' | 'jpeg-ls' | 'jpeg-lossless' | 'jpeg-xl' | 'rle';

export interface FrameDecodeOptions {
  /** The samples are full-range YCbCr (YBR_FULL) and are converted to RGB.
   *  JPEG 2000: only without a component transform (OpenJPEG converts those). */
  ycbcr?: boolean;
  /** What the header says the frame holds (RLE needs it; the others check it). */
  layout?: FrameLayout;
  /** Above 8 bits: the stored values shown as black and white. */
  window?: DisplayRange;
  /** MONOCHROME1: low values are white. */
  invert?: boolean;
}

/** Decode a frame to its samples, interleaved (not for JPEG baseline). */
export async function decodeFrameSamples(
  format: Exclude<FrameFormat, 'jpeg'>,
  bytes: Uint8Array,
  opts: FrameDecodeOptions = {}
): Promise<FrameSamples> {
  let s: FrameSamples;
  if (format === 'j2k') {
    const img = await decodeJp2k(bytes, {
      allowSubsampled: true,
      ...(opts.ycbcr ? { ycbcr: true } : {}),
    });
    s = { ...img };
  } else if (format === 'jpeg-ls') s = await decodeJpegLs(bytes);
  else if (format === 'jpeg-lossless') s = await decodeJpegLossless(bytes);
  else if (format === 'jpeg-xl') s = await decodeJpegXl(bytes, opts.layout?.samples ?? 3);
  else {
    if (!opts.layout) throw new Error('an RLE frame needs its size from the header');
    s = decodeRle(bytes, opts.layout);
  }
  const l = opts.layout;
  if (l && (s.width !== l.columns || s.height !== l.rows || s.components !== l.samples)) {
    throw new Error(
      `the frame holds ${s.width} × ${s.height} pixels of ${s.components} samples; the header says ${l.columns} × ${l.rows} of ${l.samples}`
    );
  }
  if (opts.ycbcr && format !== 'j2k' && s.components === 3 && s.bitDepth <= 8) {
    ycbcrToRgb(s.data as Uint8Array);
  }
  return s;
}

export async function decodeFrameImage(
  format: FrameFormat,
  bytes: Uint8Array,
  opts: FrameDecodeOptions = {}
): Promise<RgbaImage> {
  if (format === 'jpeg') return decodeRasterImage(bytes, 'jpeg', 'DICOM whole-slide image');
  return samplesToRgba(await decodeFrameSamples(format, bytes, opts), opts);
}

/** Samples to RGBA: 8-bit as they are, more through the display window. */
export function samplesToRgba(s: FrameSamples, opts: FrameDecodeOptions = {}): RgbaImage {
  const n = s.width * s.height;
  const c = s.components;
  const d = s.data;
  const rgba = new Uint8ClampedArray(n * 4);
  const wide = s.bitDepth > 8 || d instanceof Uint16Array;
  if (wide && !opts.window) throw new Error('samples above 8 bits need a display window');
  const lo = wide ? opts.window!.low : 0;
  const scale = wide ? 255 / (opts.window!.high - opts.window!.low || 1) : 1;
  const inv = opts.invert === true;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (c < 3) {
      let v = wide ? (d[i * c]! - lo) * scale : d[i * c]!;
      if (inv) v = 255 - Math.min(255, Math.max(0, v));
      rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
    } else if (wide) {
      rgba[o] = (d[i * c]! - lo) * scale;
      rgba[o + 1] = (d[i * c + 1]! - lo) * scale;
      rgba[o + 2] = (d[i * c + 2]! - lo) * scale;
    } else {
      rgba[o] = d[i * c]!;
      rgba[o + 1] = d[i * c + 1]!;
      rgba[o + 2] = d[i * c + 2]!;
    }
    rgba[o + 3] = 255;
  }
  return { width: s.width, height: s.height, rgba };
}

/** Full-range YCbCr (JFIF) to RGB, in place, three samples per pixel. */
export function ycbcrToRgb(px: Uint8Array): void {
  for (let i = 0; i + 2 < px.length; i += 3) {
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
