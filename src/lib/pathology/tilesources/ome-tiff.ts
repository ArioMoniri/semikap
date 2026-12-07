// TIFF / OME-TIFF / SVS / NDPI tile source, backed by geotiff.js.
//
//   1. Open the file and collect every image: the top-level IFD chain plus
//      any SubIFDs of IFD 0 (OME-TIFF 6 and raw2ometiff store reduced
//      resolutions there, older exports chain them as top-level IFDs).
//   2. Keep the chain of images whose width and height strictly decrease;
//      that drops label / macro thumbnails stored alongside the pyramid.
//   3. Read MPP from, in order: OME-XML PhysicalSizeX/Y, the Aperio
//      "MPP = " token, TIFF XResolution/YResolution with ResolutionUnit.
//   4. readRegion picks the coarsest level that still satisfies the
//      requested downsample, reads that window and resamples to the target
//      size. Parts of the region outside the slide come back transparent.

import { fromArrayBuffer, GeoTIFFImage } from 'geotiff';
import type { SlideMetadata, TileBitmap, TileLoader } from '../../../types';

interface LevelInfo {
  image: GeoTIFFImage;
  width: number;
  height: number;
  samples: number;
  /** Downsample relative to level 0, per axis. */
  dsX: number;
  dsY: number;
}

type FileDirectory = ReturnType<GeoTIFFImage['getFileDirectory']>;

/** Build a tile loader for any TIFF-based slide. Errors fast (with an
 *  explanatory message) when the file is not a readable TIFF. */
export async function createOmeTiffTileLoader(
  bytes: Uint8Array,
  filename: string
): Promise<TileLoader> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

  let tiff: Awaited<ReturnType<typeof fromArrayBuffer>>;
  try {
    tiff = await fromArrayBuffer(buf as ArrayBuffer);
  } catch (e) {
    throw new Error(`Could not open ${filename} as a TIFF: ${(e as Error).message}.`);
  }

  const images: GeoTIFFImage[] = [];
  const count = await tiff.getImageCount();
  for (let i = 0; i < count; i++) images.push(await tiff.getImage(i));
  if (images.length === 0) throw new Error(`${filename} contains no images.`);

  // SubIFDs of the first image (OME-TIFF pyramids).
  const subIfds = (await images[0]!.getFileDirectory().loadValue('SubIFDs')) as
    | ArrayLike<number | bigint>
    | number
    | bigint
    | undefined;
  const subOffsets =
    subIfds === undefined
      ? []
      : typeof subIfds === 'number' || typeof subIfds === 'bigint'
        ? [subIfds]
        : Array.from(subIfds);
  for (const offset of subOffsets) {
    const ifd = await tiff.parser.parseFileDirectoryAt(Number(offset));
    images.push(new GeoTIFFImage(ifd, tiff.littleEndian, tiff.cache, tiff.source));
  }

  const all: LevelInfo[] = images
    .map((image) => ({
      image,
      width: image.getWidth(),
      height: image.getHeight(),
      samples: image.getSamplesPerPixel(),
      dsX: 1,
      dsY: 1,
    }))
    .filter((l) => l.width > 0 && l.height > 0);
  if (all.length === 0) throw new Error(`${filename} contains no readable images.`);

  // Largest first, then keep strictly shrinking images with the base image's
  // aspect ratio. This drops SVS label and macro images, which sit in the
  // same IFD chain but show the glass slide, not the scanned area.
  const byArea = [...all].sort((a, b) => b.width * b.height - a.width * a.height);
  const top = byArea[0]!;
  const sameShape = (l: LevelInfo) => {
    const expectedH = (l.width * top.height) / top.width;
    return Math.abs(l.height - expectedH) <= Math.max(2, expectedH * 0.02);
  };
  const levels: LevelInfo[] = [];
  for (const lvl of byArea) {
    const prev = levels[levels.length - 1];
    if (!prev) levels.push(lvl);
    else if (lvl.width < prev.width && lvl.height < prev.height && sameShape(lvl)) levels.push(lvl);
  }
  const base = levels[0]!;
  for (const lvl of levels) {
    lvl.dsX = base.width / lvl.width;
    lvl.dsY = base.height / lvl.height;
  }

  const fd = base.image.getFileDirectory();
  const desc = await loadString(fd, 'ImageDescription');
  const mpp =
    parseOmeMpp(desc) ??
    parseAperioMpp(desc) ??
    parseResolutionMpp(
      await fd.loadValue('XResolution'),
      await fd.loadValue('YResolution'),
      await fd.loadValue('ResolutionUnit')
    );
  const vendor = parseVendor(desc, filename);

  const meta: SlideMetadata = {
    width: base.width,
    height: base.height,
    mppX: mpp?.x ?? null,
    mppY: mpp?.y ?? null,
    levels: levels.length,
    downsamples: levels.map((l) => l.dsX),
    levelDims: levels.map((l) => [l.width, l.height] as [number, number]),
    sourceName: filename,
    ...(vendor ? { vendor } : {}),
  };

  return {
    meta,
    async readRegion(x0, y0, w, h, targetW, targetH) {
      const requested = Math.max(w / targetW, h / targetH);
      let lvl = levels[0]!;
      for (const l of levels) {
        if (Math.max(l.dsX, l.dsY) <= requested * 1.001) lvl = l;
      }
      return readLevelRegion(lvl, x0, y0, w, h, targetW, targetH);
    },
    dispose() {
      levels.length = 0;
    },
  };
}

async function readLevelRegion(
  lvl: LevelInfo,
  x0: number,
  y0: number,
  w: number,
  h: number,
  targetW: number,
  targetH: number
): Promise<TileBitmap> {
  const out = new Uint8ClampedArray(targetW * targetH * 4);
  // Requested rectangle in this level's pixel grid (fractional).
  const fx0 = x0 / lvl.dsX;
  const fy0 = y0 / lvl.dsY;
  const fx1 = (x0 + w) / lvl.dsX;
  const fy1 = (y0 + h) / lvl.dsY;
  // Integer read window, clamped to the image.
  const wx0 = clamp(Math.floor(fx0), 0, lvl.width);
  const wy0 = clamp(Math.floor(fy0), 0, lvl.height);
  const wx1 = clamp(Math.ceil(fx1), 0, lvl.width);
  const wy1 = clamp(Math.ceil(fy1), 0, lvl.height);
  const ww = wx1 - wx0;
  const wh = wy1 - wy0;
  if (ww <= 0 || wh <= 0) return { width: targetW, height: targetH, rgba: out };

  const raster = (await lvl.image.readRasters({
    window: [wx0, wy0, wx1, wy1],
    interleave: true,
  })) as unknown as Uint8Array | Uint16Array | Float32Array;
  const rgba = new Uint8ClampedArray(ww * wh * 4);
  toRgba(raster, lvl.samples, rgba);

  // Where the window lands in the target image.
  const sx = targetW / (fx1 - fx0);
  const sy = targetH / (fy1 - fy0);
  const dx = (wx0 - fx0) * sx;
  const dy = (wy0 - fy0) * sy;

  const exact =
    Math.abs(sx - 1) < 1e-9 &&
    Math.abs(sy - 1) < 1e-9 &&
    Number.isInteger(dx) &&
    Number.isInteger(dy);
  if (exact) {
    // Straight copy, no resampling (the common case for OSD tiles).
    for (let row = 0; row < wh; row++) {
      const ty = dy + row;
      if (ty < 0 || ty >= targetH) continue;
      const cols = Math.min(ww, targetW - dx);
      if (cols <= 0) continue;
      out.set(rgba.subarray(row * ww * 4, (row * ww + cols) * 4), (ty * targetW + dx) * 4);
    }
    return { width: targetW, height: targetH, rgba: out };
  }

  const src = makeCanvas(ww, wh);
  const srcCtx = src.getContext('2d') as CanvasRenderingContext2D | null;
  const dst = makeCanvas(targetW, targetH);
  const dstCtx = dst.getContext('2d') as CanvasRenderingContext2D | null;
  if (!srcCtx || !dstCtx) throw new Error('Could not acquire a 2D canvas context.');
  srcCtx.putImageData(new ImageData(rgba, ww, wh), 0, 0);
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';
  dstCtx.drawImage(src as CanvasImageSource, dx, dy, ww * sx, wh * sy);
  return {
    width: targetW,
    height: targetH,
    rgba: dstCtx.getImageData(0, 0, targetW, targetH).data,
  };
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement('canvas'), { width: w, height: h });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

async function loadString(
  fd: FileDirectory,
  tag: Parameters<FileDirectory['loadValue']>[0]
): Promise<string | undefined> {
  const v = (await fd.loadValue(tag)) as unknown;
  return typeof v === 'string' ? v : undefined;
}

// ── Vendor metadata parsing ────────────────────────────────────────────

interface MppPair {
  x: number;
  y: number;
}

/** OME-XML form: produced by QuPath, bfconvert, bioformats2raw, etc. */
function parseOmeMpp(desc: string | undefined): MppPair | null {
  if (!desc) return null;
  const xMatch = /PhysicalSizeX\s*=\s*"([^"]+)"/i.exec(desc);
  const yMatch = /PhysicalSizeY\s*=\s*"([^"]+)"/i.exec(desc);
  if (!xMatch || !yMatch) return null;
  const x = Number(xMatch[1]);
  const y = Number(yMatch[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0) return null;
  // Default unit in OME 2016+ is µm; honour an explicit unit when set.
  const xUnit = /PhysicalSizeXUnit\s*=\s*"([^"]+)"/i.exec(desc)?.[1] ?? 'µm';
  const yUnit = /PhysicalSizeYUnit\s*=\s*"([^"]+)"/i.exec(desc)?.[1] ?? 'µm';
  return { x: toMicrons(x, xUnit), y: toMicrons(y, yUnit) };
}

/** Aperio SVS: pipe-delimited ImageDescription with "MPP = 0.2492". */
function parseAperioMpp(desc: string | undefined): MppPair | null {
  if (!desc || !/aperio/i.test(desc)) return null;
  const m = /\bMPP\s*=\s*([0-9.]+)/i.exec(desc);
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v) || v <= 0) return null;
  return { x: v, y: v };
}

/** TIFF XResolution/YResolution (pixels per ResolutionUnit). NDPI and
 *  plain pyramidal TIFFs carry calibration this way. */
function parseResolutionMpp(xRes: unknown, yRes: unknown, unitRaw: unknown): MppPair | null {
  const x = readResolution(xRes);
  const y = readResolution(yRes);
  if (x === null || y === null) return null;
  // ResolutionUnit: 1 = no absolute unit (skip), 2 = inch, 3 = cm.
  const unit = typeof unitRaw === 'number' ? unitRaw : 0;
  const micronsPerUnit = unit === 2 ? 25400 : unit === 3 ? 10000 : null;
  if (micronsPerUnit === null) return null;
  return { x: micronsPerUnit / x, y: micronsPerUnit / y };
}

function readResolution(v: unknown): number | null {
  if (typeof v === 'number') return v > 0 ? v : null;
  if (Array.isArray(v) && v.length === 2) {
    const [num, den] = v as [unknown, unknown];
    if (typeof num === 'number' && typeof den === 'number' && den > 0 && num > 0) {
      return num / den;
    }
  }
  return null;
}

function toMicrons(v: number, unit: string): number {
  switch (unit.toLowerCase()) {
    case 'nm':
    case 'nanometer':
    case 'nanometre':
      return v * 0.001;
    case 'mm':
    case 'millimeter':
    case 'millimetre':
      return v * 1000;
    case 'cm':
    case 'centimeter':
    case 'centimetre':
      return v * 10000;
    default:
      return v; // µm, um, micrometre, or unrecognised: assume µm
  }
}

function parseVendor(desc: string | undefined, filename: string): string | undefined {
  if (desc) {
    if (/aperio/i.test(desc)) return 'Aperio';
    if (/hamamatsu/i.test(desc) || /\bndp(\.|i)/i.test(desc)) return 'Hamamatsu';
    if (/qupath/i.test(desc)) return 'QuPath';
    if (/bioformats|<OME[\s>]/i.test(desc)) return 'OME';
  }
  const f = filename.toLowerCase();
  if (f.endsWith('.svs')) return 'Aperio';
  if (f.endsWith('.ndpi')) return 'Hamamatsu';
  return undefined;
}

// ── pixel format conversion ────────────────────────────────────────────

/** Interleaved raster → RGBA. 16-bit / float data is linearly windowed
 *  to its own min..max. */
function toRgba(
  src: Uint8Array | Uint16Array | Float32Array,
  samples: number,
  out: Uint8ClampedArray
): void {
  if (samples !== 1 && samples !== 3 && samples !== 4) {
    throw new Error(`Unsupported samples per pixel: ${samples}.`);
  }
  let lo = 0;
  let hi = 255;
  if (!(src instanceof Uint8Array)) {
    lo = Infinity;
    hi = -Infinity;
    for (let i = 0; i < src.length; i++) {
      const v = src[i] as number;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (hi === lo) {
      lo = 0;
      hi = 1;
    }
  }
  const scale = 255 / (hi - lo);
  const npx = out.length / 4;
  for (let i = 0; i < npx; i++) {
    const o = i * 4;
    if (samples === 1) {
      const v = ((src[i] as number) - lo) * scale;
      out[o] = v;
      out[o + 1] = v;
      out[o + 2] = v;
      out[o + 3] = 255;
    } else {
      const s = i * samples;
      out[o] = ((src[s] as number) - lo) * scale;
      out[o + 1] = ((src[s + 1] as number) - lo) * scale;
      out[o + 2] = ((src[s + 2] as number) - lo) * scale;
      out[o + 3] = samples === 4 ? ((src[s + 3] as number) - lo) * scale : 255;
    }
  }
}
