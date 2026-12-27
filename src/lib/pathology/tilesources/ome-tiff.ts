// TIFF / OME-TIFF / SVS / NDPI / Leica SCN tile source, backed by geotiff.js.
//
//   1. Open the file and collect every image: the top-level IFD chain plus
//      any SubIFDs of IFD 0 (OME-TIFF 6 and raw2ometiff store reduced
//      resolutions there, older exports chain them as top-level IFDs).
//   2. Drop label, macro and overview images by their tags first: an Aperio
//      ImageDescription line starting "label" or "macro", a NewSubfileType
//      other than 0 in an Aperio file, NDPI SourceLens -1 (macro) or -2
//      (map), and, when IFD 0 has SubIFDs, every other top-level IFD
//      (another OME series). Then keep the chain of images whose width and
//      height strictly decrease, keep the base image's aspect ratio, and
//      are a whole-number downsample of it (#262). Leica SCN files say in
//      their XML which directories form the main image's pyramid
//      (leica-scn.ts); that list is used instead. An NDPI z-stack holds one
//      pyramid per focal plane, told apart by ZOffsetFromSlideCenter (tag
//      65424): only the plane at offset 0, the scan's own focus, is used
//      (the first in the file when none is at 0).
//   3. Read MPP from, in order: the Leica SCN XML, OME-XML PhysicalSizeX/Y,
//      the Aperio "MPP = " token, TIFF XResolution/YResolution with
//      ResolutionUnit. A value that is only a default (72 or 96 dpi), has
//      no absolute unit, or lies outside 0.05 to 20 µm/px is not used; the
//      metadata says why (`mppIgnored`).
//   4. readRegion picks the coarsest level that still satisfies the
//      requested downsample, reads that window and resamples to the target
//      size. Parts of the region outside the slide come back transparent.
//
// Colour: RGB and greyscale samples are read as stored; YCbCr (NDPI),
// MinIsWhite, palette, CMYK and CIELab go through geotiff's readRGB.
// JPEG 2000 tiles (Aperio 33003 / 33005, and 33004 / 34712) are decoded by
// OpenJPEG through a geotiff decoder registered here (jp2k.ts); Aperio
// 33003 tiles hold YCbCr and come out of that decoder as RGB.
// Slides with more than 8 bits per sample are mapped to 0..255 through one
// display window per slide (`display`), never per tile.
// Channels and focal planes (#284): the OME-XML's Channel list and SizeZ, and
// the NDPI planes above, reach the metadata when there is more than one. The
// first plane (Z 0, C 0, T 0) is IFD 0, the one shown.

import { addDecoder, BaseDecoder, fromArrayBuffer, getDecoder, GeoTIFFImage } from 'geotiff';
import { isPlausibleMpp } from '../../../types/pathology';
import type {
  DisplayRange,
  MppIgnored,
  SlideChannels,
  SlideDisplayWindow,
  SlideFocalPlanes,
  SlideMetadata,
  TileBitmap,
  TileLoader,
} from '../../../types';
import { SlideFormatError } from './errors';
import { decodeJp2kOffThread } from './jp2k-pool';
import { withStandardHuffmanTables } from './jpeg-tables';
import { isLeicaScn, parseLeicaScn, type ScnLayout } from './leica-scn';
import { descendantsNamed, parseXml } from './xml';

interface LevelInfo {
  image: GeoTIFFImage;
  width: number;
  height: number;
  samples: number;
  /** Downsample relative to level 0, per axis. */
  dsX: number;
  dsY: number;
  /** Read through readRGB (colour model other than RGB / BlackIsZero). */
  convert: boolean;
  /** More than 8 bits per sample, or floating point. */
  highBit: boolean;
  /** A label, macro or overview image by its tags, or another series. */
  associated: boolean;
}

type FileDirectory = ReturnType<GeoTIFFImage['getFileDirectory']>;

type Sample =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | Float32Array
  | Float64Array;

/** Aperio 33003 (YCbCr) and 33005 (RGB), 33004, and OME 34712: JPEG 2000. */
const JPEG2000_COMPRESSION = [33003, 33004, 33005, 34712];
/** Aperio JPEG 2000: the decoder returns RGB whatever the photometric tag says. */
const APERIO_JPEG2000 = new Set([33003, 33005]);
/** Codecs geotiff decodes, plus JPEG 2000 through OpenJPEG. */
const SUPPORTED_COMPRESSION = new Set([
  1, 5, 7, 8, 32773, 32946, 34887, 50000, 50001, ...JPEG2000_COMPRESSION,
]);
/** PhotometricInterpretation read as stored: 1 BlackIsZero, 2 RGB. */
const AS_STORED_PHOTOMETRIC = new Set([1, 2]);
/** Converted by readRGB: 0 WhiteIsZero, 3 palette, 5 CMYK, 6 YCbCr, 8 CIELab. */
const CONVERTED_PHOTOMETRIC = new Set([0, 3, 5, 6, 8]);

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
  await installJpegDecoder();
  installJp2kDecoder();

  // geotiff 3.0.5 decodes lazily loaded tag arrays (tile offsets, SubIFDs)
  // as little-endian whatever the file's byte order; re-read them here.
  const view = new DataView(buf as ArrayBuffer);
  const fixByteOrder = (fd: FileDirectory) => {
    if (!tiff.littleEndian) readDeferredArraysBigEndian(fd, view);
    padPerSampleTags(fd);
  };

  const images: GeoTIFFImage[] = [];
  const count = await tiff.getImageCount();
  for (let i = 0; i < count; i++) {
    const image = await tiff.getImage(i);
    fixByteOrder(image.getFileDirectory());
    images.push(image);
  }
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
  const subImages: GeoTIFFImage[] = [];
  for (const offset of subOffsets) {
    const ifd = await tiff.parser.parseFileDirectoryAt(Number(offset));
    fixByteOrder(ifd);
    subImages.push(new GeoTIFFImage(ifd, tiff.littleEndian, tiff.cache, tiff.source));
  }
  images.push(...subImages);

  // Label, macro and overview images, by their tags (#262). With a SubIFD
  // pyramid the other top-level IFDs are other series (OME) or associated
  // images, never levels of image 0.
  const aperio = /aperio/i.test((await loadString(images[0]!.getFileDirectory(), 'ImageDescription')) ?? '');
  const associated = new Set<GeoTIFFImage>();
  for (const [i, image] of images.entries()) {
    if (i === 0) continue;
    const otherSeries = subImages.length > 0 && !subImages.includes(image);
    if (otherSeries || (await isAssociatedImage(image, aperio))) associated.add(image);
  }

  const scn = await readScnLayout(images[0]!, filename);
  const ndpiPlanes = scn ? null : await keepOneNdpiPlane(images, associated);
  const toLevel = (image: GeoTIFFImage): LevelInfo => {
    const fd = image.getFileDirectory();
    const photometric = Number(fd.getValue('PhotometricInterpretation') ?? 2);
    const aperioJp2k = APERIO_JPEG2000.has(Number(fd.getValue('Compression') ?? 1));
    return {
      image,
      width: image.getWidth(),
      height: image.getHeight(),
      samples: image.getSamplesPerPixel(),
      dsX: 1,
      dsY: 1,
      convert: CONVERTED_PHOTOMETRIC.has(photometric) && !aperioJp2k,
      highBit:
        AS_STORED_PHOTOMETRIC.has(photometric) &&
        (image.getBitsPerSample(0) > 8 || image.getSampleFormat(0) === 3),
      associated: associated.has(image),
    };
  };
  const levels = scn ? scnLevels(scn, images, toLevel, filename) : pyramidLevels(images.map(toLevel));
  if (levels.length === 0) throw new Error(`${filename} contains no readable images.`);
  const base = levels[0]!;
  for (const lvl of levels) {
    lvl.dsX = base.width / lvl.width;
    lvl.dsY = base.height / lvl.height;
    checkCodec(lvl.image, filename);
  }
  await probeJp2k(levels[levels.length - 1]!, filename);

  const display = levels.some((l) => l.highBit)
    ? createDisplayWindow(await autoDisplayRange(levels[levels.length - 1]!))
    : undefined;

  const fd = base.image.getFileDirectory();
  const desc = await loadString(fd, 'ImageDescription');
  const stated = scn?.mpp ?? parseOmeMpp(desc) ?? parseAperioMpp(desc);
  const read = stated
    ? checkMpp(stated)
    : parseResolutionMpp(
        await fd.loadValue('XResolution'),
        await fd.loadValue('YResolution'),
        await fd.loadValue('ResolutionUnit')
      );
  const mpp = read && 'mpp' in read ? read.mpp : null;
  const mppIgnored = read && 'ignored' in read ? read.ignored : undefined;
  const vendor = scn ? 'Leica' : parseVendor(desc, filename);
  const ome = scn ? null : omeStack(await loadString(images[0]!.getFileDirectory(), 'ImageDescription'), base.samples);
  const channels = ome?.channels;
  const focalPlanes = ndpiPlanes ?? ome?.focalPlanes;

  const meta: SlideMetadata = {
    width: base.width,
    height: base.height,
    mppX: mpp?.x ?? null,
    mppY: mpp?.y ?? null,
    levels: levels.length,
    downsamples: levels.map((l) => l.dsX),
    levelDims: levels.map((l) => [l.width, l.height] as [number, number]),
    sourceName: filename,
    ...(mppIgnored ? { mppIgnored } : {}),
    ...(vendor ? { vendor } : {}),
    ...(channels ? { channels } : {}),
    ...(focalPlanes ? { focalPlanes } : {}),
  };

  return {
    meta,
    ...(display ? { display } : {}),
    async readRegion(x0, y0, w, h, targetW, targetH) {
      const requested = Math.max(w / targetW, h / targetH);
      let lvl = levels[0]!;
      for (const l of levels) {
        if (Math.max(l.dsX, l.dsY) <= requested * 1.001) lvl = l;
      }
      return readLevelRegion(lvl, x0, y0, w, h, targetW, targetH, display?.current() ?? null);
    },
    dispose() {
      levels.length = 0;
    },
  };
}

/** Largest first, then strictly shrinking images with the base image's
 *  aspect ratio whose size is a whole-number downsample of the base. Images
 *  tagged as label, macro or overview never take part. The shape rules are
 *  the second safeguard: an untagged macro with the slide's aspect ratio
 *  still has a size no downsample of the base gives (#262). */
function pyramidLevels<L extends { width: number; height: number; associated: boolean }>(all: L[]): L[] {
  const byArea = all
    .filter((l) => !l.associated && l.width > 0 && l.height > 0)
    .sort((a, b) => b.width * b.height - a.width * a.height);
  const top = byArea[0];
  if (!top) return [];
  const sameShape = (l: L) => {
    const expectedH = (l.width * top.height) / top.width;
    return Math.abs(l.height - expectedH) <= Math.max(2, expectedH * 0.02);
  };
  // Writers round base / d down or up; allow one pixel more for halving step by step.
  const fits = (base: number, size: number, d: number) =>
    size >= Math.floor(base / d) - 1 && size <= Math.ceil(base / d) + 1;
  const downsampleOfBase = (l: L) => {
    const d = Math.round(top.width / l.width);
    return d >= 2 && fits(top.width, l.width, d) && fits(top.height, l.height, d);
  };
  const levels: L[] = [];
  for (const lvl of byArea) {
    const prev = levels[levels.length - 1];
    if (!prev) levels.push(lvl);
    else if (lvl.width < prev.width && lvl.height < prev.height && sameShape(lvl) && downsampleOfBase(lvl)) {
      levels.push(lvl);
    }
  }
  return levels;
}

/** NDPI SourceLens: the objective of a pyramid page, -1 for the macro, -2 for the map. */
const NDPI_SOURCE_LENS = 65421;

/** A label, macro or overview image by its own tags: an ImageDescription
 *  line that starts with "label", "macro" or "overview" (Aperio writes
 *  "label 387x463"), a NewSubfileType other than 0 in an Aperio file (its
 *  levels are 0, label 1, macro 9), a transparency mask, or an NDPI
 *  SourceLens of 0 or less. Its pixels are never read. */
async function isAssociatedImage(image: GeoTIFFImage, aperio: boolean): Promise<boolean> {
  const fd = image.getFileDirectory();
  const desc = await loadString(fd, 'ImageDescription');
  if (desc && /(?:^|[\r\n|])\s*(?:label|macro|overview)\b/i.test(desc)) return true;
  const subfile = Number(firstOf(fd.getValue('NewSubfileType')) ?? 0);
  if (aperio && subfile !== 0) return true;
  if (subfile & 4) return true;
  const lens = Number(firstOf(await fd.loadValue(NDPI_SOURCE_LENS)));
  return Number.isFinite(lens) && lens <= 0;
}

/** NDPI ZOffsetFromSlideCenter: the focus depth of a page, in nm. */
const NDPI_Z_OFFSET = 65424;

/**
 * NDPI z-stack: the pages of every plane but one are set aside as
 * `associated`, so the pyramid is that of one plane. The plane kept is the one
 * at Z offset 0 (the scan's focus), or the first page's. Null unless the file
 * has more than one plane.
 */
async function keepOneNdpiPlane(
  images: GeoTIFFImage[],
  associated: Set<GeoTIFFImage>
): Promise<SlideFocalPlanes | null> {
  const zOf = new Map<GeoTIFFImage, number>();
  for (const image of images) {
    if (associated.has(image)) continue;
    const z = Number(firstOf(await image.getFileDirectory().loadValue(NDPI_Z_OFFSET)));
    if (Number.isFinite(z)) zOf.set(image, z);
  }
  const depths = [...new Set(zOf.values())].sort((a, b) => a - b);
  if (depths.length < 2) return null;
  const kept = depths.includes(0) ? 0 : (zOf.get(images[0]!) ?? depths[0]!);
  for (const [image, z] of zOf) if (z !== kept) associated.add(image);
  return { count: depths.length, shown: depths.indexOf(kept) };
}

/**
 * Channels and focal planes from OME-XML. Channels count only when they are
 * stored as planes of their own (more samples than IFD 0 holds): an RGB image
 * described as three channels is one colour image, all of it shown.
 */
function omeStack(
  desc: string | undefined,
  samples: number
): { channels?: SlideChannels; focalPlanes?: SlideFocalPlanes } | null {
  if (!desc || !/<(\w+:)?OME[\s>]/.test(desc)) return null;
  let pixels;
  try {
    pixels = descendantsNamed(parseXml(desc), 'Pixels')[0];
  } catch {
    return null;
  }
  if (!pixels) return null;
  const list = pixels.children.filter((c) => c.name === 'Channel');
  const stored = list.reduce((n, c) => n + (Number(c.attrs.SamplesPerPixel) || 1), 0);
  const sizeZ = Number(pixels.attrs.SizeZ);
  return {
    ...(list.length > 1 && stored > samples
      ? { channels: { names: list.map((c, i) => c.attrs.Name?.trim() || `Channel ${i + 1}`), shown: [0] } }
      : {}),
    ...(Number.isInteger(sizeZ) && sizeZ > 1 ? { focalPlanes: { count: sizeZ, shown: 0 } } : {}),
  };
}

/** Leica SCN layout from the first directory's XML, or null for other TIFFs. */
async function readScnLayout(first: GeoTIFFImage, filename: string): Promise<ScnLayout | null> {
  const desc = await loadString(first.getFileDirectory(), 'ImageDescription');
  return isLeicaScn(desc) ? parseLeicaScn(desc!, filename) : null;
}

/** The directories the SCN XML names, checked against the TIFF itself. */
function scnLevels(
  scn: ScnLayout,
  images: GeoTIFFImage[],
  toLevel: (image: GeoTIFFImage) => LevelInfo,
  filename: string
): LevelInfo[] {
  const levels: LevelInfo[] = [];
  for (const l of scn.levels) {
    const image = images[l.ifd];
    if (!image) {
      throw new SlideFormatError(
        `Leica SCN file ${filename} could not be opened: its XML names TIFF directory ${l.ifd}, ` +
          `but the file has ${images.length}.`
      );
    }
    const lvl = toLevel(image);
    if (lvl.width !== l.width || lvl.height !== l.height) {
      throw new SlideFormatError(
        `Leica SCN file ${filename} could not be opened: TIFF directory ${l.ifd} is ` +
          `${lvl.width} × ${lvl.height} pixels, its XML says ${l.width} × ${l.height}.`
      );
    }
    levels.push(lvl);
  }
  return levels;
}

async function readLevelRegion(
  lvl: LevelInfo,
  x0: number,
  y0: number,
  w: number,
  h: number,
  targetW: number,
  targetH: number,
  range: DisplayRange | null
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

  const window = [wx0, wy0, wx1, wy1];
  const rgba = new Uint8ClampedArray(ww * wh * 4);
  if (lvl.convert) {
    const rgb = (await lvl.image.readRGB({ window, interleave: true })) as unknown as Uint8Array;
    toRgba(rgb, 3, rgba, null);
  } else {
    const raster = (await lvl.image.readRasters({ window, interleave: true })) as unknown as Sample;
    toRgba(raster, lvl.samples, rgba, lvl.highBit ? range : null);
  }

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

type MppRead = { mpp: MppPair } | { ignored: MppIgnored };

/** A stated resolution, used only inside the range a scanner can give. */
function checkMpp(m: MppPair): MppRead {
  return isPlausibleMpp(m.x) && isPlausibleMpp(m.y)
    ? { mpp: m }
    : { ignored: { x: m.x, y: m.y, reason: 'out-of-range' } };
}

/** Dots per inch image programs write when nothing is known (ImageMagick, Photoshop, Windows). */
const DEFAULT_DPI = new Set([72, 96]);

/** TIFF XResolution/YResolution (pixels per ResolutionUnit). NDPI and
 *  plain pyramidal TIFFs carry calibration this way. It is used only with
 *  an absolute unit, when it is not a default dpi, and in range (#262). */
function parseResolutionMpp(xRes: unknown, yRes: unknown, unitRaw: unknown): MppRead | null {
  const x = readResolution(xRes);
  const y = readResolution(yRes);
  if (x === null || y === null) return null;
  // ResolutionUnit: 1 = no absolute unit, 2 = inch, 3 = cm. Absent means
  // inch by TIFF 6.0, but writers that leave it out did not state a size.
  const unit = unitRaw === undefined ? null : Number(firstOf(unitRaw) ?? 0);
  if (unit !== 2 && unit !== 3) {
    return { ignored: { x: 25400 / x, y: 25400 / y, reason: 'no-unit' } };
  }
  const micronsPerUnit = unit === 2 ? 25400 : 10000;
  const m = { x: micronsPerUnit / x, y: micronsPerUnit / y };
  if (unit === 2 && DEFAULT_DPI.has(Math.round(x * 1000) / 1000) && DEFAULT_DPI.has(Math.round(y * 1000) / 1000)) {
    return { ignored: { ...m, reason: 'default-dpi' } };
  }
  return checkMpp(m);
}

/** A RATIONAL tag value. geotiff 3 returns [numerator, denominator] as a
 *  Uint32Array; older versions a plain array or an already divided number. */
function readResolution(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  if (!isArrayLike(v) || v.length < 2) return null;
  const num = Number(v[0]);
  const den = Number(v[1]);
  if (!(num > 0 && den > 0)) return null;
  const r = num / den;
  return Number.isFinite(r) ? r : null;
}

function isArrayLike(v: unknown): v is ArrayLike<unknown> {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}

function firstOf(v: unknown): unknown {
  return isArrayLike(v) ? v[0] : v;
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

/** Interleaved raster → RGBA. Without `range` samples are taken as 0..255;
 *  with it they are windowed linearly (low → 0, high → 255). */
function toRgba(
  src: Sample,
  samples: number,
  out: Uint8ClampedArray,
  range: DisplayRange | null
): void {
  if (samples !== 1 && samples !== 3 && samples !== 4) {
    throw new Error(`Unsupported samples per pixel: ${samples}.`);
  }
  const lo = range ? range.low : 0;
  const hi = range ? range.high : 255;
  const scale = 255 / (hi - lo || 1);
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
      out[o + 3] = samples === 4 ? alphaOf(src, s + 3) : 255;
    }
  }
}

/** Alpha is never windowed: scale it from its sample type's full range. */
function alphaOf(src: Sample, i: number): number {
  const v = src[i] as number;
  if (src instanceof Uint8Array) return v;
  if (src instanceof Uint16Array) return v / 257;
  if (src instanceof Float32Array || src instanceof Float64Array) return v * 255;
  return 255;
}

// ── display window ─────────────────────────────────────────────────────

function createDisplayWindow(auto: DisplayRange): SlideDisplayWindow {
  let range = { ...auto };
  return {
    auto,
    current: () => ({ ...range }),
    set(next) {
      if (!Number.isFinite(next.low) || !Number.isFinite(next.high) || next.high <= next.low) {
        throw new Error('The display window needs a finite minimum below its maximum.');
      }
      range = { low: next.low, high: next.high };
    },
  };
}

/** 0.5th to 99.5th percentile of the colour samples of the coarsest level,
 *  decoded at no more than 1024 px on the long side. */
async function autoDisplayRange(lvl: LevelInfo): Promise<DisplayRange> {
  // Bound the decode for single-level slides: use a central window.
  const maxSide = 4096;
  const ww = Math.min(lvl.width, maxSide);
  const wh = Math.min(lvl.height, maxSide);
  const wx = Math.floor((lvl.width - ww) / 2);
  const wy = Math.floor((lvl.height - wh) / 2);
  const f = Math.min(1, 1024 / Math.max(ww, wh));
  const raster = (await lvl.image.readRasters({
    window: [wx, wy, wx + ww, wy + wh],
    width: Math.max(1, Math.round(ww * f)),
    height: Math.max(1, Math.round(wh * f)),
    interleave: true,
  })) as unknown as Sample;
  const colour = Math.min(lvl.samples, 3);
  const values: number[] = [];
  for (let i = 0; i < raster.length; i += lvl.samples) {
    for (let c = 0; c < colour; c++) {
      const v = raster[i + c] as number;
      if (Number.isFinite(v)) values.push(v);
    }
  }
  if (values.length === 0) return { low: 0, high: 1 };
  const sorted = Float64Array.from(values).sort();
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] as number;
  const low = at(0.005);
  let high = at(0.995);
  if (high <= low) high = low + 1;
  return { low, high };
}

// ── codecs and byte order ──────────────────────────────────────────────

function checkCodec(image: GeoTIFFImage, filename: string): void {
  const c = Number(image.getFileDirectory().getValue('Compression') ?? 1);
  const convert =
    `  vips tiffsave "${filename}" out.tif --tile --pyramid --compression jpeg --Q 90 --bigtiff\n\n` +
    `or open it in QuPath and use File > Export > OME-TIFF with JPEG compression.`;
  if (!SUPPORTED_COMPRESSION.has(c)) {
    throw new SlideFormatError(
      `${filename} uses TIFF compression ${c}, which TAMIAS cannot decode. ` +
        `Re-save it with JPEG, LZW or Deflate compression, for example:\n\n` +
        convert
    );
  }
}

/** Decode one tile of the coarsest level when the slide opens, so a JPEG 2000
 *  problem (an unsupported variant, a decoder that cannot load) is reported
 *  then, with the file name, instead of as blank tiles. */
async function probeJp2k(lvl: LevelInfo, filename: string): Promise<void> {
  const c = Number(lvl.image.getFileDirectory().getValue('Compression') ?? 1);
  if (!JPEG2000_COMPRESSION.includes(c)) return;
  try {
    await lvl.image.readRasters({ window: [0, 0, 1, 1] });
  } catch (e) {
    throw new SlideFormatError(
      `${filename} uses JPEG 2000 compression (TIFF compression ${c}) and its tiles could not ` +
        `be decoded: ${(e as Error).message}\n\nRe-save it with JPEG tiles, for example:\n\n` +
        `  vips tiffsave "${filename}" out.tif --tile --pyramid --compression jpeg --Q 90 --bigtiff`
    );
  }
}

interface Jp2kDecoderParameters {
  tileWidth: number;
  tileHeight: number;
  compression: number;
  samplesPerPixel: number;
}

/** Rows in one tile or strip. RowsPerStrip may exceed ImageLength (it is
 *  often 2^32 - 1, meaning one strip); a strip then holds ImageLength rows,
 *  as in geotiff's own getTileHeight. */
async function blockRows(fd: FileDirectory, tiled: boolean): Promise<number> {
  if (tiled) return Number(await fd.loadValue('TileLength'));
  const length = Number(await fd.loadValue('ImageLength'));
  const perStrip = Number(await fd.loadValue('RowsPerStrip')) || length;
  return Math.min(perStrip, length);
}

let jp2kDecoderInstalled = false;

/** Register JPEG 2000 (OpenJPEG) for the TIFF compressions that carry it.
 *  Each tile is one codestream; Aperio 33003 tiles hold YCbCr. Tiles are
 *  padded or cropped to the TIFF tile size, as libtiff does. */
function installJp2kDecoder(): void {
  if (jp2kDecoderInstalled) return;
  jp2kDecoderInstalled = true;
  class Jp2kTiffDecoder extends BaseDecoder {
    async decodeBlock(buffer: ArrayBufferLike): Promise<ArrayBufferLike> {
      const p = this.parameters as unknown as Jp2kDecoderParameters;
      const img = await decodeJp2kOffThread(new Uint8Array(buffer), { ycbcr: p.compression === 33003 });
      if (img.components !== p.samplesPerPixel) {
        throw new Error(
          `JPEG 2000 tile has ${img.components} components, the TIFF says ${p.samplesPerPixel}.`
        );
      }
      if (img.width === p.tileWidth && img.height === p.tileHeight) return img.data.buffer;
      const Ctor = img.data instanceof Uint16Array ? Uint16Array : Uint8Array;
      const out = new Ctor(p.tileWidth * p.tileHeight * img.components);
      const rowLen = Math.min(img.width, p.tileWidth) * img.components;
      for (let y = 0; y < Math.min(img.height, p.tileHeight); y++) {
        const from = y * img.width * img.components;
        out.set(img.data.subarray(from, from + rowLen), y * p.tileWidth * img.components);
      }
      return out.buffer;
    }
  }
  addDecoder(
    JPEG2000_COMPRESSION,
    async () => Jp2kTiffDecoder,
    async (fd) => {
      const tiled = !fd.hasTag('StripOffsets');
      return {
        tileWidth: Number(await fd.loadValue(tiled ? 'TileWidth' : 'ImageWidth')),
        tileHeight: await blockRows(fd, tiled),
        planarConfiguration: Number(await fd.loadValue('PlanarConfiguration')),
        bitsPerSample: (await fd.loadValue('BitsPerSample')) as number[],
        predictor: 1,
        compression: Number(await fd.loadValue('Compression')),
        samplesPerPixel: Number((await fd.loadValue('SamplesPerPixel')) ?? 1),
      };
    },
    false
  );
}

type DecoderClass = Awaited<ReturnType<Parameters<typeof addDecoder>[1]>>;
let jpegDecoderReady: Promise<void> | null = null;

/** Register geotiff's JPEG decoder again with the JPEG Annex K Huffman
 *  tables as defaults (see jpeg-tables.ts). geotiff keeps one registry, so
 *  this applies to every TIFF opened afterwards; it runs once. */
function installJpegDecoder(): Promise<void> {
  jpegDecoderReady ??= (async () => {
    const probe = await getDecoder(7, {
      tileWidth: 1,
      tileHeight: 1,
      predictor: 1,
      bitsPerSample: 8,
      planarConfiguration: 1,
    });
    const JpegDecoder = probe.constructor as DecoderClass;
    addDecoder(
      7,
      async () => JpegDecoder,
      async (fd) => {
        const tiled = !fd.hasTag('StripOffsets');
        const params = {
          tileWidth: Number(await fd.loadValue(tiled ? 'TileWidth' : 'ImageWidth')),
          tileHeight: await blockRows(fd, tiled),
          planarConfiguration: Number(await fd.loadValue('PlanarConfiguration')),
          bitsPerSample: (await fd.loadValue('BitsPerSample')) as number[],
          predictor: Number((await fd.loadValue('Predictor')) || 1),
          JPEGTables: withStandardHuffmanTables(
            (await fd.loadValue('JPEGTables')) as Uint8Array | undefined
          ),
        };
        return params;
      }
    );
  })();
  return jpegDecoderReady;
}

/** BitsPerSample (258) and SampleFormat (339) should hold one value per
 *  sample, but Bio-Formats and others write a single value for RGB.
 *  geotiff then fails with "Unsupported data format/bitsPerSample" on
 *  sample 1; repeat the first value instead. */
function padPerSampleTags(fd: FileDirectory): void {
  const fields = (fd as unknown as { actualizedFields?: Map<number, unknown> }).actualizedFields;
  if (!(fields instanceof Map)) return;
  const samples = Number(fields.get(277) ?? 1);
  for (const tag of [258, 339]) {
    const v = fields.get(tag);
    if (!isArrayLike(v) || v.length === 0 || v.length >= samples) continue;
    const padded = Array.from(v as ArrayLike<number>);
    while (padded.length < samples) padded.push(padded[0]!);
    fields.set(tag, Uint16Array.from(padded));
  }
}

interface DeferredArrayInternals {
  arrayOffset: number;
  fieldType: number;
  length: number;
}

/** Big-endian readers and sizes per TIFF field type. */
const BIG_ENDIAN_FIELDS: Record<number, [number, (v: DataView, at: number) => number]> = {
  3: [2, (v, at) => v.getUint16(at, false)],
  4: [4, (v, at) => v.getUint32(at, false)],
  8: [2, (v, at) => v.getInt16(at, false)],
  9: [4, (v, at) => v.getInt32(at, false)],
  11: [4, (v, at) => v.getFloat32(at, false)],
  12: [8, (v, at) => v.getFloat64(at, false)],
  13: [4, (v, at) => v.getUint32(at, false)],
  16: [8, (v, at) => Number(v.getBigUint64(at, false))],
  17: [8, (v, at) => Number(v.getBigInt64(at, false))],
  18: [8, (v, at) => Number(v.getBigUint64(at, false))],
};

/** Replace geotiff's lazily loaded tag arrays with values read in the
 *  file's big-endian byte order. Works around geotiff 3.0.5, whose
 *  DeferredArray always decodes little-endian (the latest release). */
function readDeferredArraysBigEndian(fd: FileDirectory, view: DataView): void {
  const internals = fd as unknown as {
    deferredArrays?: Map<number, DeferredArrayInternals>;
    actualizedFields?: Map<number, unknown>;
  };
  const { deferredArrays, actualizedFields } = internals;
  if (!(deferredArrays instanceof Map) || !(actualizedFields instanceof Map)) return;
  for (const [tag, arr] of [...deferredArrays]) {
    const field = BIG_ENDIAN_FIELDS[arr.fieldType];
    if (!field) continue;
    const [size, read] = field;
    if (arr.arrayOffset + arr.length * size > view.byteLength) {
      throw new Error(`TIFF tag ${tag} points past the end of the file.`);
    }
    const values = new Array<number>(arr.length);
    for (let i = 0; i < arr.length; i++) values[i] = read(view, arr.arrayOffset + i * size);
    actualizedFields.set(tag, values);
    deferredArrays.delete(tag);
  }
}
