// Decoders for the stand-alone image tiles inside MRXS and CZI files
// (JPEG, PNG, BMP), returning RGBA.
//
// JPEG and PNG go through the browser's decoder (createImageBitmap). Where
// that does not exist (Node, which the unit tests use, or a worker without
// it) JPEG falls back to geotiff's JavaScript decoder. BMP is decoded here.

import { getDecoder } from 'geotiff';
import type { RgbaImage } from './mosaic';

export type RasterFormat = 'jpeg' | 'png' | 'bmp' | 'jpegxr';

/** Decode one image tile. `what` names the slide format for errors. */
export async function decodeRasterImage(
  bytes: Uint8Array,
  format: RasterFormat,
  what: string
): Promise<RgbaImage> {
  try {
    if (format === 'bmp') return decodeBmp(bytes);
    if (format === 'jpegxr') return await decodeJpegXrRgba(bytes);
    if (typeof createImageBitmap === 'function') return await decodeWithBrowser(bytes, format);
    if (format === 'jpeg') return await decodeJpegInJs(bytes);
  } catch (e) {
    throw new Error(`${what}: a ${format.toUpperCase()} tile could not be decoded (${(e as Error).message}).`);
  }
  throw new Error(`${what}: ${format.toUpperCase()} tiles need a browser image decoder.`);
}

/** An 8-bit JPEG XR tile (MRXS) as RGBA. */
async function decodeJpegXrRgba(bytes: Uint8Array): Promise<RgbaImage> {
  const { decodeJpegXr } = await import('./jpegxr');
  const img = await decodeJpegXr(bytes);
  if (img.data instanceof Uint16Array) throw new Error('16-bit JPEG XR tiles are not read here');
  const n = img.width * img.height;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * img.samples;
    if (img.samples === 1) rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = img.data[o]!;
    else {
      rgba[i * 4] = img.data[o + 2]!;
      rgba[i * 4 + 1] = img.data[o + 1]!;
      rgba[i * 4 + 2] = img.data[o]!;
    }
    rgba[i * 4 + 3] = img.samples === 4 ? img.data[o + 3]! : 255;
  }
  return { width: img.width, height: img.height, rgba };
}

async function decodeWithBrowser(bytes: Uint8Array, format: RasterFormat): Promise<RgbaImage> {
  const type = format === 'png' ? 'image/png' : 'image/jpeg';
  const bitmap = await createImageBitmap(new Blob([bytes.slice() as Uint8Array<ArrayBuffer>], { type }));
  try {
    const { width, height } = bitmap;
    const canvas: OffscreenCanvas | HTMLCanvasElement =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
    if (!ctx) throw new Error('no 2D canvas context');
    ctx.drawImage(bitmap, 0, 0);
    return { width, height, rgba: ctx.getImageData(0, 0, width, height).data };
  } finally {
    bitmap.close();
  }
}

/** Baseline or progressive JPEG with geotiff's decoder. JFIF (YCbCr) is
 *  converted to RGB unless an Adobe marker says the data is already RGB. */
async function decodeJpegInJs(bytes: Uint8Array): Promise<RgbaImage> {
  const info = readJpegInfo(bytes);
  const decoder = await getDecoder(7, {
    tileWidth: info.width,
    tileHeight: info.height,
    predictor: 1,
    bitsPerSample: 8,
    planarConfiguration: 1,
  });
  const raw = new Uint8Array(await decoder.decode(bytes.slice().buffer));
  const n = info.width * info.height;
  const c = info.components;
  if (raw.length < n * c) throw new Error('short JPEG data');
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (c === 1) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = raw[i]!;
    } else if (info.rgb) {
      rgba[o] = raw[i * c]!;
      rgba[o + 1] = raw[i * c + 1]!;
      rgba[o + 2] = raw[i * c + 2]!;
    } else {
      const y = raw[i * c]!;
      const cb = raw[i * c + 1]! - 128;
      const cr = raw[i * c + 2]! - 128;
      rgba[o] = y + 1.402 * cr;
      rgba[o + 1] = y - 0.344136 * cb - 0.714136 * cr;
      rgba[o + 2] = y + 1.772 * cb;
    }
    rgba[o + 3] = 255;
  }
  return { width: info.width, height: info.height, rgba };
}

/** Size, component count and colour transform from the JPEG markers. */
function readJpegInfo(b: Uint8Array): { width: number; height: number; components: number; rgb: boolean } {
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('not a JPEG stream');
  let p = 2;
  let adobeTransform: number | null = null;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) {
      p++;
      continue;
    }
    const marker = b[p + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2;
      continue;
    }
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    if (marker === 0xee && len >= 14 && String.fromCharCode(...b.subarray(p + 4, p + 9)) === 'Adobe') {
      adobeTransform = b[p + 15]!;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (b[p + 5]! << 8) | b[p + 6]!;
      const width = (b[p + 7]! << 8) | b[p + 8]!;
      const components = b[p + 9]!;
      return { width, height, components, rgb: components === 3 && adobeTransform === 0 };
    }
    p += 2 + len;
  }
  throw new Error('no JPEG frame header');
}

/** Uncompressed BMP: 24- or 32-bit BGR(A), or 8-bit with a palette. */
function decodeBmp(b: Uint8Array): RgbaImage {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 54 || b[0] !== 0x42 || b[1] !== 0x4d) throw new Error('not a BMP file');
  const dataOffset = dv.getUint32(10, true);
  const headerSize = dv.getUint32(14, true);
  const width = dv.getInt32(18, true);
  const rawHeight = dv.getInt32(22, true);
  const bpp = dv.getUint16(28, true);
  const compression = dv.getUint32(30, true);
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  if (width <= 0 || height === 0) throw new Error('BMP has no pixels');
  if (!(compression === 0 || (compression === 3 && bpp === 32))) {
    throw new Error(`compressed BMP (method ${compression}) is not supported`);
  }
  if (bpp !== 24 && bpp !== 32 && bpp !== 8) throw new Error(`${bpp}-bit BMP is not supported`);
  const stride = Math.ceil((width * bpp) / 32) * 4;
  if (dataOffset + stride * height > b.length) throw new Error('BMP pixel data is truncated');
  const palette = bpp === 8 ? 14 + headerSize : 0;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = dataOffset + (topDown ? y : height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (bpp === 8) {
        const e = palette + b[row + x]! * 4;
        rgba[o] = b[e + 2]!;
        rgba[o + 1] = b[e + 1]!;
        rgba[o + 2] = b[e]!;
      } else {
        const s = row + x * (bpp / 8);
        rgba[o] = b[s + 2]!;
        rgba[o + 1] = b[s + 1]!;
        rgba[o + 2] = b[s]!;
      }
      rgba[o + 3] = 255;
    }
  }
  return { width, height, rgba };
}
