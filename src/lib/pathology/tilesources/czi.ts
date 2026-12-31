// Zeiss CZI reader. A CZI file is a list of segments, each with a 32-byte
// header (a 16-byte name such as "ZISRAWSUBBLOCK", then the allocated and
// used sizes). The file header points to the subblock directory and to the
// XML metadata. Every subblock is one stored image with its place on the
// slide: X and Y give the level-0 rectangle (Start, Size) and the stored
// pixel size, so a subblock stored smaller than its rectangle belongs to a
// pyramid level (downsample = Size / StoredSize).
//
// What is shown: every scene and mosaic tile of the first channel, focal
// plane, time point (and the first index of any other dimension), composited
// by the shared mosaic. With more than one channel or focal plane the
// metadata says so (#284), with the channel names and colours from the XML
// metadata, and each other channel and plane opens as a loader of its own
// (`planes`, A1). Without pyramid subblocks only the full-resolution
// level exists and zoomed-out views are computed from it.
//
// Decoded here: uncompressed, JPEG, JPEG XR (jpegxr.ts, the usual
// compression of Zeiss scanners) and Zstandard (both CZI variants) subblocks
// in Gray8, Gray16, Bgr24, Bgr48 and Bgra32. LZW gets a message with the
// conversion to use.

import { ZSTDDecoder } from 'zstddec/stream';
import type {
  DisplayRange,
  SlideChannels,
  SlideDisplayWindow,
  SlideFocalPlanes,
  SlideMetadata,
  TileLoader,
} from '../../../types';
import { SlideFormatError } from './errors';
import { createMosaic, type MosaicLevel, type MosaicPiece, type RgbaImage } from './mosaic';
import { decodeJpegXr } from './jpegxr';
import { decodeRasterImage } from './raster';
import { child, descendantsNamed, parseXml, type XmlElement } from './xml';

const MAGIC = 'ZISRAWFILE';
/** Without pyramid subblocks, the largest full-resolution image opened. */
const NO_PYRAMID_MAX_PIXELS = 256_000_000;

const PIXEL_TYPES: Record<number, string> = {
  0: 'Gray8',
  1: 'Gray16',
  2: 'Gray32Float',
  3: 'Bgr24',
  4: 'Bgr48',
  8: 'Bgr96Float',
  9: 'Bgra32',
  10: 'Gray64ComplexFloat',
  11: 'Bgr192ComplexFloat',
  12: 'Gray32',
  13: 'Gray64',
};

/** Supported pixel types: samples per pixel and bytes per sample. */
const LAYOUT: Record<number, { samples: number; bytes: 1 | 2 }> = {
  0: { samples: 1, bytes: 1 },
  1: { samples: 1, bytes: 2 },
  3: { samples: 3, bytes: 1 },
  4: { samples: 3, bytes: 2 },
  9: { samples: 4, bytes: 1 },
};

const COMPRESSION: Record<number, string> = {
  0: 'uncompressed',
  1: 'JPEG',
  2: 'LZW',
  4: 'JPEG XR',
  5: 'Zstandard',
  6: 'Zstandard',
};

export function isCziFile(b: Uint8Array): boolean {
  if (b.length < 16) return false;
  for (let i = 0; i < MAGIC.length; i++) if (b[i] !== MAGIC.charCodeAt(i)) return false;
  return true;
}

interface Dim {
  start: number;
  size: number;
  stored: number;
}

interface Entry {
  pixelType: number;
  filePosition: number;
  filePart: number;
  compression: number;
  dims: Map<string, Dim>;
}

export async function createCziTileLoader(
  bytes: Uint8Array,
  filename: string,
  /** The channel and focal plane to show, by order of their C and Z indices (A1). */
  pick?: { channel: number; plane: number }
): Promise<TileLoader> {
  const what = `CZI file ${filename}`;
  const fail = (msg: string) => new SlideFormatError(`${what} could not be opened: ${msg}`);
  const convert =
    `Convert it to OME-TIFF first, for example with bioformats2raw and raw2ometiff:\n\n` +
    `  bioformats2raw "${filename}" out.zarr && raw2ometiff out.zarr out.ome.tif\n\n` +
    `or open it in QuPath and use File > Export > OME-TIFF, or export it from ZEN as OME-TIFF.`;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const i64 = (at: number) => {
    if (at + 8 > bytes.length) throw fail('the file ends early.');
    return Number(dv.getBigInt64(at, true));
  };
  const i32 = (at: number) => {
    if (at + 4 > bytes.length) throw fail('the file ends early.');
    return dv.getInt32(at, true);
  };
  const segmentId = (at: number) => {
    if (at < 0 || at + 32 > bytes.length) return '';
    let s = '';
    for (let i = 0; i < 16 && bytes[at + i]; i++) s += String.fromCharCode(bytes[at + i]!);
    return s;
  };

  if (!isCziFile(bytes)) throw fail('it does not start with the ZISRAWFILE header.');
  const filePart = i32(80);
  const directoryAt = i64(84);
  const metadataAt = i64(92);
  if (filePart !== 0) {
    throw new SlideFormatError(
      `${what} is part ${filePart + 1} of a CZI slide split over several files. TAMIAS opens ` +
        `single-file CZI only. ${convert}`
    );
  }
  if (segmentId(directoryAt) !== 'ZISRAWDIRECTORY') throw fail('the subblock directory is missing.');

  // ── directory ──
  const entries: Entry[] = [];
  const count = i32(directoryAt + 32);
  let at = directoryAt + 32 + 128;
  for (let n = 0; n < count; n++) {
    const entry = readEntry(at);
    entries.push(entry.entry);
    at += entry.size;
  }
  function readEntry(p: number): { entry: Entry; size: number } {
    if (bytes[p] !== 0x44 || bytes[p + 1] !== 0x56) throw fail('a subblock directory entry is damaged.');
    const dimCount = i32(p + 28);
    if (dimCount < 0 || dimCount > 64) throw fail('a subblock directory entry is damaged.');
    const dims = new Map<string, Dim>();
    for (let d = 0; d < dimCount; d++) {
      const q = p + 32 + d * 20;
      let name = '';
      for (let i = 0; i < 4 && bytes[q + i]; i++) name += String.fromCharCode(bytes[q + i]!);
      dims.set(name, { start: i32(q + 4), size: i32(q + 8), stored: i32(q + 16) });
    }
    return {
      entry: {
        pixelType: i32(p + 2),
        filePosition: i64(p + 6),
        filePart: i32(p + 14),
        compression: i32(p + 18),
        dims,
      },
      size: 32 + dimCount * 20,
    };
  }
  if (entries.length === 0) throw fail('it holds no images.');
  if (entries.some((e) => e.filePart !== 0)) {
    throw new SlideFormatError(`${what} keeps its images in several files. TAMIAS opens single-file CZI only. ${convert}`);
  }

  // Every index of C and Z in the file; the lowest is the one shown, unless
  // another is picked.
  const indices = (dim: string) =>
    [...new Set(entries.filter((e) => e.dims.has('X') && e.dims.has('Y')).map((e) => e.dims.get(dim)?.start))]
      .filter((v): v is number => v !== undefined)
      .sort((a, b) => a - b);
  const channelIndices = indices('C');
  const planeIndices = indices('Z');
  const planeCount = planeIndices.length;
  // One plane: the lowest index of every dimension other than the slide
  // plane (X, Y), mosaic tiles (M) and scenes (S); C and Z as picked.
  const lowest = new Map<string, number>();
  for (const e of entries) {
    for (const [name, d] of e.dims) {
      if ('XYMS'.includes(name)) continue;
      lowest.set(name, Math.min(lowest.get(name) ?? Infinity, d.start));
    }
  }
  if (pick) {
    const c = channelIndices[pick.channel];
    const z = planeIndices[pick.plane];
    if ((channelIndices.length > 0 && c === undefined) || (planeIndices.length > 0 && z === undefined)) {
      throw fail(`it has no channel ${pick.channel + 1}, focal plane ${pick.plane + 1}.`);
    }
    if (c !== undefined) lowest.set('C', c);
    if (z !== undefined) lowest.set('Z', z);
  }
  const plane = entries.filter((e) => {
    if (!e.dims.has('X') || !e.dims.has('Y')) return false;
    for (const [name, min] of lowest) if ((e.dims.get(name)?.start ?? min) !== min) return false;
    return true;
  });
  if (plane.length === 0) throw fail('no subblock has a position on the slide.');

  const pixelType = plane[0]!.pixelType;
  const layout = LAYOUT[pixelType];
  if (!layout) {
    const name = PIXEL_TYPES[pixelType] ?? `pixel type ${pixelType}`;
    throw new SlideFormatError(`${what} stores ${name} pixels, which TAMIAS does not display. ${convert}`);
  }
  if (plane.some((e) => e.pixelType !== pixelType)) throw fail('its images mix pixel types.');
  const compressions = new Set(plane.map((e) => e.compression));
  for (const c of compressions) {
    if (![0, 1, 4, 5, 6].includes(c)) {
      const name = COMPRESSION[c] ?? `compression ${c}`;
      throw new SlideFormatError(`${what} uses ${name} compression, which TAMIAS does not decode. ${convert}`);
    }
  }
  if (layout.bytes === 2 && compressions.has(1)) throw fail('it has JPEG images with 16-bit pixels.');

  // ── levels ──
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of plane) {
    const x = e.dims.get('X')!;
    const y = e.dims.get('Y')!;
    minX = Math.min(minX, x.start);
    minY = Math.min(minY, y.start);
    maxX = Math.max(maxX, x.start + x.size);
    maxY = Math.max(maxY, y.start + y.size);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  const byDownsample = new Map<number, MosaicPiece[]>();
  plane.forEach((e, i) => {
    const x = e.dims.get('X')!;
    const y = e.dims.get('Y')!;
    if (x.stored <= 0 || y.stored <= 0) return;
    const ratio = x.size / x.stored;
    const ds = ratio < 1.25 ? 1 : Math.round(ratio);
    const piece: MosaicPiece = {
      x: Math.round((x.start - minX) / ds),
      y: Math.round((y.start - minY) / ds),
      w: x.stored,
      h: y.stored,
      srcX: 0,
      srcY: 0,
      image: { key: `czi:${i}`, decode: () => decodeRgba(e) },
    };
    const list = byDownsample.get(ds);
    if (list) list.push(piece);
    else byDownsample.set(ds, [piece]);
  });
  if (!byDownsample.has(1)) throw fail('it has no full-resolution images.');
  const levels: MosaicLevel[] = [...byDownsample.keys()]
    .sort((a, b) => a - b)
    .map((ds) => ({
      width: Math.ceil(width / ds),
      height: Math.ceil(height / ds),
      downsample: ds,
      pieces: byDownsample.get(ds)!,
    }));
  if (levels.length === 1 && width * height > NO_PYRAMID_MAX_PIXELS) {
    throw new SlideFormatError(
      `${what} is ${width} × ${height} pixels and has no image pyramid, so every zoomed-out view ` +
        `would decode the whole slide. Save it with a pyramid in ZEN, or convert it. ${convert}`
    );
  }

  // ── pixels ──
  /** The stored (possibly compressed) bytes of a subblock. */
  function subblockData(e: Entry): Uint8Array {
    const segment = e.filePosition;
    if (segmentId(segment) !== 'ZISRAWSUBBLOCK') throw fail('a subblock is missing from the file.');
    // MetadataSize, AttachmentSize, DataSize, then the directory entry,
    // padded to 256 bytes; the subblock's metadata comes before the data.
    const metadataSize = i32(segment + 32);
    const dataSize = i64(segment + 40);
    if (metadataSize < 0 || dataSize < 0) throw fail('a subblock header has a negative size.');
    const entrySize = readEntry(segment + 48).size;
    const start = segment + 32 + Math.max(256, 16 + entrySize) + metadataSize;
    if (start + dataSize > bytes.length) throw fail('a subblock runs past the end of the file.');
    return bytes.subarray(start, start + dataSize);
  }

  async function samplesOf(e: Entry): Promise<Uint8Array | Uint16Array> {
    const data = subblockData(e);
    const w = e.dims.get('X')!.stored;
    const h = e.dims.get('Y')!.stored;
    const expected = w * h * layout!.samples * layout!.bytes;
    if (e.compression === 4) return jpegXrSamples(data, w, h);
    let raw: Uint8Array;
    if (e.compression === 0) raw = data;
    else if (e.compression === 5) raw = await zstd(data, expected);
    else {
      // zstd1: a small header (its own length first, then typed chunks), then the frame.
      const headerSize = data[0] ?? 0;
      let hiLo = false;
      for (let p = 1; p < headerSize; ) {
        if (data[p] !== 1) throw fail(`a Zstandard subblock has an unknown header chunk ${data[p]}.`);
        hiLo = ((data[p + 1] ?? 0) & 1) === 1;
        p += 2;
      }
      raw = await zstd(data.subarray(Math.max(1, headerSize)), expected);
      if (hiLo && layout!.bytes === 2) raw = unpackHiLo(raw);
    }
    if (raw.length < expected) throw fail('a subblock holds fewer pixels than its size says.');
    if (layout!.bytes === 1) return raw.subarray(0, expected);
    const out = new Uint16Array(expected / 2);
    const view = new DataView(raw.buffer, raw.byteOffset, expected);
    for (let i = 0; i < out.length; i++) out[i] = view.getUint16(i * 2, true);
    return out;
  }

  async function jpegXrSamples(data: Uint8Array, w: number, h: number): Promise<Uint8Array | Uint16Array> {
    let img;
    try {
      img = await decodeJpegXr(data);
    } catch (e) {
      throw fail(`a JPEG XR subblock could not be decoded (${(e as Error).message}).`);
    }
    if (img.width < w || img.height < h) throw fail('a JPEG XR subblock is smaller than its size says.');
    const bits = img.data instanceof Uint16Array ? 2 : 1;
    if (img.samples !== layout!.samples || bits !== layout!.bytes) {
      throw fail(`a JPEG XR subblock holds ${img.samples} samples of ${bits * 8} bits, not the subblock's pixel type.`);
    }
    if (img.width === w && img.height === h) return img.data;
    // Cropped to the subblock's stored size.
    const out = bits === 1 ? new Uint8Array(w * h * img.samples) : new Uint16Array(w * h * img.samples);
    for (let y = 0; y < h; y++) out.set(img.data.subarray(y * img.width * img.samples, (y * img.width + w) * img.samples), y * w * img.samples);
    return out;
  }

  async function zstd(data: Uint8Array, expected: number): Promise<Uint8Array> {
    try {
      return (await zstdDecoder()).decode(data, expected);
    } catch (e) {
      throw fail(`a Zstandard subblock could not be decompressed (${(e as Error).message}).`);
    }
  }

  async function decodeRgba(e: Entry): Promise<RgbaImage> {
    const w = e.dims.get('X')!.stored;
    const h = e.dims.get('Y')!.stored;
    if (e.compression === 1) {
      const img = await decodeRasterImage(subblockData(e), 'jpeg', what);
      if (img.width < w || img.height < h) throw fail('a JPEG subblock is smaller than its size says.');
      return img.width === w && img.height === h ? img : crop(img, w, h);
    }
    return toRgba(await samplesOf(e), w, h, layout!.samples, display?.current() ?? null);
  }

  // ── display window for 16-bit slides ──
  let display: SlideDisplayWindow | undefined;
  const mosaic = createMosaic(levels);
  if (layout.bytes === 2) {
    const coarsest = levels[levels.length - 1]!;
    const sample: number[] = [];
    for (const piece of coarsest.pieces) {
      const e = plane[Number(piece.image.key.slice(4))]!;
      const s = await samplesOf(e);
      const colour = Math.min(layout.samples, 3);
      const step = Math.max(1, Math.floor(s.length / layout.samples / 65536)) * layout.samples;
      for (let i = 0; i < s.length; i += step) for (let c = 0; c < colour; c++) sample.push(s[i + c]!);
      if (sample.length > 1_000_000) break;
    }
    display = displayWindow(percentiles(sample), () => mosaic.clearCache());
  }

  const xml = metadataXml(metadataAt);
  const colours = channelColours(xml, channelIndices);
  const channels: SlideChannels | null =
    channelIndices.length > 1
      ? {
          names: channelNames(xml, channelIndices),
          shown: [pick?.channel ?? 0],
          ...(colours.some((c) => c) ? { colours } : {}),
        }
      : null;
  const focalPlanes: SlideFocalPlanes | null = planeCount > 1 ? { count: planeCount, shown: pick?.plane ?? 0 } : null;
  const meta: SlideMetadata = {
    width,
    height,
    ...mppOf(xml),
    ...mosaic.levelMeta(),
    vendor: 'Zeiss',
    sourceName: filename,
    ...(channels ? { channels } : {}),
    ...(focalPlanes ? { focalPlanes } : {}),
  };
  return {
    meta,
    ...(display ? { display } : {}),
    // Each channel and plane opens as a loader of its own (A1).
    ...(!pick && (channels || focalPlanes)
      ? {
          planes: {
            readable: (c: number, z: number) =>
              c >= 0 && c < Math.max(1, channelIndices.length) && z >= 0 && z < Math.max(1, planeCount),
            open: (c: number, z: number) => createCziTileLoader(bytes, filename, { channel: c, plane: z }),
          },
        }
      : {}),
    readRegion: (x0, y0, w, h, tw, th) => mosaic.readRegion(x0, y0, w, h, tw, th),
    dispose: () => mosaic.clearCache(),
  };

  function metadataXml(p: number): XmlElement | null {
    if (!p || segmentId(p) !== 'ZISRAWMETADATA') return null;
    const xmlSize = i32(p + 32);
    const start = p + 32 + 256;
    if (xmlSize <= 0 || start + xmlSize > bytes.length) return null;
    try {
      return parseXml(new TextDecoder().decode(bytes.subarray(start, start + xmlSize)));
    } catch {
      return null;
    }
  }

  function mppOf(xml: XmlElement | null): { mppX: number | null; mppY: number | null } {
    if (!xml) return { mppX: null, mppY: null };
    const scale: Record<string, number> = {};
    for (const d of descendantsNamed(xml, 'Distance')) {
      const value = Number(descendantsNamed(d, 'Value')[0]?.text.trim());
      if (d.attrs.Id && Number.isFinite(value) && value > 0) scale[d.attrs.Id] = value * 1e6;
    }
    const x = scale.X ?? null;
    return { mppX: x, mppY: scale.Y ?? x };
  }
}

/** Channel names for the C indices of the file: from Information/Image/
 *  Dimensions/Channels (ZEN), else DisplaySetting/Channels; "Channel n"
 *  when the file names none. */
function channelNames(xml: XmlElement | null, indices: number[]): string[] {
  const listed = (el: XmlElement | undefined) => (el ? el.children.filter((c) => c.name === 'Channel') : []);
  const info = xml ? descendantsNamed(xml, 'Information')[0] : undefined;
  let list = listed(child(info, 'Image', 'Dimensions', 'Channels'));
  if (list.length === 0 && xml) list = listed(child(descendantsNamed(xml, 'DisplaySetting')[0], 'Channels'));
  return indices.map((c, k) => list[c]?.attrs.Name?.trim() || `Channel ${k + 1}`);
}

/** Display colours of the channels (Color "#AARRGGBB" or "#RRGGBB"), from the same lists. */
function channelColours(xml: XmlElement | null, indices: number[]): Array<[number, number, number] | null> {
  const listed = (el: XmlElement | undefined) => (el ? el.children.filter((c) => c.name === 'Channel') : []);
  const display = xml ? listed(child(descendantsNamed(xml, 'DisplaySetting')[0], 'Channels')) : [];
  const info = xml ? listed(child(descendantsNamed(xml, 'Information')[0], 'Image', 'Dimensions', 'Channels')) : [];
  return indices.map((c) => {
    const el = display[c] ?? info[c];
    const text = el ? (child(el, 'Color')?.text ?? '').trim() : '';
    const m = /^#(?:[0-9a-f]{2})?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
    return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : null;
  });
}

let zstdReady: Promise<ZSTDDecoder> | null = null;
function zstdDecoder(): Promise<ZSTDDecoder> {
  zstdReady ??= (async () => {
    const d = new ZSTDDecoder();
    await d.init();
    return d;
  })();
  return zstdReady;
}

/** "Hi-lo byte packing": all low bytes first, then all high bytes. */
function unpackHiLo(packed: Uint8Array): Uint8Array {
  const half = packed.length >> 1;
  const out = new Uint8Array(half * 2);
  for (let i = 0; i < half; i++) {
    out[i * 2] = packed[i]!;
    out[i * 2 + 1] = packed[half + i]!;
  }
  return out;
}

/** Interleaved samples in CZI order (B, G, R[, A]) → RGBA. 16-bit samples
 *  are windowed with `range`. */
function toRgba(
  s: Uint8Array | Uint16Array,
  w: number,
  h: number,
  samples: number,
  range: DisplayRange | null
): RgbaImage {
  const n = w * h;
  const rgba = new Uint8ClampedArray(n * 4);
  const lo = range?.low ?? 0;
  const scale = range ? 255 / (range.high - range.low || 1) : 1;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const k = i * samples;
    if (samples === 1) {
      const v = (s[k]! - lo) * scale;
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
    } else {
      rgba[o] = (s[k + 2]! - lo) * scale;
      rgba[o + 1] = (s[k + 1]! - lo) * scale;
      rgba[o + 2] = (s[k]! - lo) * scale;
    }
    rgba[o + 3] = samples === 4 ? s[k + 3]! : 255;
  }
  return { width: w, height: h, rgba };
}

function crop(img: RgbaImage, w: number, h: number): RgbaImage {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) rgba.set(img.rgba.subarray(y * img.width * 4, (y * img.width + w) * 4), y * w * 4);
  return { width: w, height: h, rgba };
}

/** 0.5th to 99.5th percentile, as for 16-bit TIFF slides. */
function percentiles(values: number[]): DisplayRange {
  if (values.length === 0) return { low: 0, high: 65535 };
  const sorted = Float64Array.from(values).sort();
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]!;
  const low = at(0.005);
  let high = at(0.995);
  if (high <= low) high = low + 1;
  return { low, high };
}

function displayWindow(auto: DisplayRange, changed: () => void): SlideDisplayWindow {
  let range = { ...auto };
  return {
    auto,
    current: () => ({ ...range }),
    set(next) {
      if (!Number.isFinite(next.low) || !Number.isFinite(next.high) || next.high <= next.low) {
        throw new Error('The display window needs a finite minimum below its maximum.');
      }
      range = { low: next.low, high: next.high };
      changed();
    },
  };
}
