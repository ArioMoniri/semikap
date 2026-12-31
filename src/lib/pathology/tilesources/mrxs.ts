// 3DHISTECH MIRAX (.mrxs). The .mrxs file is a small index; the slide lives
// in a folder of the same name holding Slidedat.ini (an INI file describing
// the scan), Index.dat (a binary index) and Data*.dat (the image tiles).
// This follows OpenSlide's description of the format.
//
// Slidedat.ini:
//   [GENERAL]       SLIDE_ID, IMAGENUMBER_X / _Y (camera images across and
//                   down), CameraImageDivisionsPerSide (images per photo side)
//   [HIERARCHICAL]  INDEXFILE; HIER_0_NAME = "Slide zoom level" with one
//                   section per zoom level (HIER_0_VAL_n_SECTION); NONHIER_n_*
//                   records (camera positions, label, macro)
//                   Fluorescence slides add a "Slide filter level" hierarchy,
//                   one section per filter (FILTER_NAME, STORING_CHANNEL_NUMBER,
//                   DATA_IN_THIS_FILTER_LEVEL): filters that share a filter
//                   level are stored in the colour channels of the same images
//   [DATAFILE]      FILE_COUNT, FILE_n
//   level sections  IMAGE_FORMAT (JPEG, PNG, BMP24), DIGITIZER_WIDTH / _HEIGHT
//                   (image size), IMAGE_CONCAT_FACTOR, OVERLAP_X / _Y,
//                   MICROMETER_PER_PIXEL_X / _Y
//
// Index.dat (little-endian int32): "01.02", the SLIDE_ID, a pointer to the
// hierarchical table (one pointer per zoom level) and one to the
// non-hierarchical table (one pointer per record). Each record starts with
// 0 and a pointer to a chain of pages; a page holds a count, the next page
// pointer and entries. A zoom-level entry is (image index, offset, length,
// data file number); the image index is y · IMAGENUMBER_X + x.
//
// Placement: the camera takes photos, each split into divisions² images, and
// records where each photo was taken (VIMSLIDE_POSITION_BUFFER, or the
// zlib-compressed StitchingIntensityLayer). Images of one photo sit edge to
// edge at the photo's position. Without a position record, photos are laid
// out on a grid with the nominal overlap. Zoom level n concatenates 2^k
// images of level n-1 per side (k = its IMAGE_CONCAT_FACTOR) at half size;
// once an image spans several photos it is cut into per-photo pieces, each
// placed at its photo's position.

import type { SlideChannels, SlideFile, SlideMetadata, SlidePlanes, TileLoader } from '../../../types';
import { SlideFormatError } from './errors';
import { createMosaic, type MosaicLevel, type MosaicPiece } from './mosaic';
import { decodeRasterImage, type RasterFormat } from './raster';

type Ini = Map<string, Map<string, string>>;

/** INI as written by the scanner: [SECTION] and KEY = value lines. */
export function parseIni(text: string): Ini {
  const out: Ini = new Map();
  let section: Map<string, string> | null = null;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      section = new Map();
      out.set(head[1]!.trim(), section);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0 && section) section.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return out;
}

/** True for a Slidedat.ini (as opposed to the .mrxs index file). */
export function isMrxsSlidedat(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 64 * 1024));
  return /^\s*(\uFEFF)?\s*\[/.test(head) && /\[HIERARCHICAL\]/.test(head) && /\[GENERAL\]/.test(head);
}

interface LevelSection {
  concatExponent: number;
  overlapX: number;
  overlapY: number;
  mppX: number;
  mppY: number;
  imageW: number;
  imageH: number;
  format: RasterFormat;
}

/** Folder-relative lookup of the slide's other files, by base name. */
function fileIndex(files: SlideFile[]): Map<string, SlideFile> {
  const map = new Map<string, SlideFile>();
  for (const f of files) {
    const base = f.path.split('/').pop()!.toLowerCase();
    if (!map.has(base)) map.set(base, f);
  }
  return map;
}

export async function createMrxsTileLoader(
  slidedat: Uint8Array,
  filename: string,
  files: SlideFile[]
): Promise<TileLoader> {
  const fail = (why: string) => new SlideFormatError(`MRXS slide ${filename} could not be opened: ${why}`);
  const missing = (name: string) =>
    fail(
      `${name} is missing. Select the .mrxs file together with its data folder: drop both ` +
        `(or the folder that holds them), or use Open folder.`
    );
  const ini = parseIni(new TextDecoder().decode(slidedat));
  const get = (section: string, key: string): string => {
    const v = ini.get(section)?.get(key);
    if (v === undefined) throw fail(`Slidedat.ini has no ${key} in [${section}].`);
    return v;
  };
  const num = (section: string, key: string): number => {
    const v = Number(get(section, key));
    if (!Number.isFinite(v)) throw fail(`${key} in [${section}] of Slidedat.ini is not a number.`);
    return v;
  };

  const slideId = get('GENERAL', 'SLIDE_ID');
  const imagesX = num('GENERAL', 'IMAGENUMBER_X');
  const imagesY = num('GENERAL', 'IMAGENUMBER_Y');
  const divisionsRaw = ini.get('GENERAL')?.get('CameraImageDivisionsPerSide');
  const divisions = divisionsRaw === undefined ? 1 : Number(divisionsRaw);
  if (!(imagesX > 0 && imagesY > 0 && divisions > 0)) throw fail('the image grid size is invalid.');

  // The zoom levels must be hierarchy 0, as in every slide OpenSlide has seen.
  if (get('HIERARCHICAL', 'HIER_0_NAME') !== 'Slide zoom level') {
    throw fail('the first hierarchy is not "Slide zoom level"; this MRXS layout is not supported.');
  }
  const zoomLevels = num('HIERARCHICAL', 'HIER_0_COUNT');
  if (!(zoomLevels > 0)) throw fail('it has no zoom levels.');
  const sections: LevelSection[] = [];
  for (let i = 0; i < zoomLevels; i++) {
    const name = get('HIERARCHICAL', `HIER_0_VAL_${i}_SECTION`);
    if (!ini.has(name)) throw fail(`Slidedat.ini has no [${name}] section.`);
    const format = get(name, 'IMAGE_FORMAT');
    const fmt: RasterFormat | null =
      format === 'JPEG'
        ? 'jpeg'
        : format === 'PNG'
          ? 'png'
          : format === 'BMP24'
            ? 'bmp'
            : // JPEG XR (A5): the name not confirmed on a real slide; both likely spellings are taken.
              format === 'JPEGXR' || format === 'JXR'
              ? 'jpegxr'
              : null;
    if (!fmt) throw fail(`its tiles use image format ${format}; only JPEG, PNG, BMP24 and JPEG XR are supported.`);
    const s: LevelSection = {
      concatExponent: num(name, 'IMAGE_CONCAT_FACTOR'),
      overlapX: num(name, 'OVERLAP_X'),
      overlapY: num(name, 'OVERLAP_Y'),
      mppX: num(name, 'MICROMETER_PER_PIXEL_X'),
      mppY: num(name, 'MICROMETER_PER_PIXEL_Y'),
      imageW: num(name, 'DIGITIZER_WIDTH'),
      imageH: num(name, 'DIGITIZER_HEIGHT'),
      format: fmt,
    };
    if (s.imageW <= 0 || s.imageH <= 0 || s.concatExponent < 0 || (i > 0 && s.concatExponent < 1)) {
      throw fail(`zoom level ${i} has an invalid image size or concatenation factor.`);
    }
    sections.push(s);
  }

  const filters = filterChannels(ini);
  const channels = filters?.channels ?? null;

  const byName = fileIndex(files);
  const indexName = get('HIERARCHICAL', 'INDEXFILE');
  const indexFile = byName.get(indexName.toLowerCase());
  if (!indexFile) throw missing(indexName);
  const dataCount = num('DATAFILE', 'FILE_COUNT');
  const dataFiles: Array<SlideFile | undefined> = [];
  const dataNames: string[] = [];
  for (let i = 0; i < dataCount; i++) {
    const n = get('DATAFILE', `FILE_${i}`);
    dataNames.push(n);
    dataFiles.push(byName.get(n.toLowerCase()));
  }
  const dataFile = (fileno: number): SlideFile => {
    if (fileno < 0 || fileno >= dataCount) throw fail(`Index.dat names data file ${fileno}, which does not exist.`);
    const f = dataFiles[fileno];
    if (!f) throw missing(dataNames[fileno]!);
    return f;
  };

  // ── Index.dat ──
  const idx = indexFile.bytes;
  const dv = new DataView(idx.buffer, idx.byteOffset, idx.byteLength);
  const i32 = (at: number): number => {
    if (at < 0 || at + 4 > idx.length) throw fail('Index.dat is truncated or damaged.');
    return dv.getInt32(at, true);
  };
  const version = new TextDecoder().decode(idx.subarray(0, 5));
  if (version !== '01.02') throw fail(`Index.dat has version "${version}"; only 01.02 is supported.`);
  const idBytes = new TextEncoder().encode(slideId);
  if (new TextDecoder().decode(idx.subarray(5, 5 + idBytes.length)) !== slideId) {
    throw fail('Index.dat belongs to a different slide (its SLIDE_ID does not match Slidedat.ini).');
  }
  const hierRoot = 5 + idBytes.length;
  const nonhierRoot = hierRoot + 4;

  /** Data pages of the record at `recordPtr`, flattened to int32 rows. */
  const readPages = (recordPtr: number, entrySize: number): number[][] => {
    if (i32(recordPtr) !== 0) throw fail('Index.dat is damaged (a record does not start with 0).');
    let page = i32(recordPtr + 4);
    const rows: number[][] = [];
    const seen = new Set<number>();
    while (page !== 0 && !seen.has(page)) {
      seen.add(page);
      const count = i32(page);
      const next = i32(page + 4);
      if (count < 0 || page + 8 + count * entrySize * 4 > idx.length) {
        throw fail('Index.dat is damaged (a data page runs past the end of the file).');
      }
      for (let e = 0; e < count; e++) {
        const at = page + 8 + e * entrySize * 4;
        rows.push(Array.from({ length: entrySize }, (_, k) => i32(at + k * 4)));
      }
      page = next;
    }
    return rows;
  };

  // ── camera positions ──
  const nonhier = nonhierRecords(ini);
  const npositions = Math.floor(imagesX / divisions) * Math.floor(imagesY / divisions);
  const positionsX = Math.floor(imagesX / divisions);
  const level0Concat = 2 ** sections[0]!.concatExponent;
  let positions: Int32Array;
  const positionRecord = nonhier.get('VIMSLIDE_POSITION_BUFFER') ?? nonhier.get('StitchingIntensityLayer');
  if (positionRecord !== undefined) {
    // The non-hierarchical table holds one pointer per record; the first
    // page entry is (0, 0, offset, size, file number).
    const table = i32(nonhierRoot);
    const rows = readPages(i32(table + 4 * positionRecord.index), 5);
    const first = rows[0];
    if (!first) throw fail('the camera position record in Index.dat is empty.');
    const [, , offset, size, fileno] = first as [number, number, number, number, number];
    let raw = slice(dataFile(fileno).bytes, offset, size, fail);
    if (positionRecord.name === 'StitchingIntensityLayer') raw = await inflate(raw, fail);
    if (raw.length !== npositions * 9) {
      throw fail(`the camera position record holds ${raw.length} bytes, ${npositions * 9} were expected.`);
    }
    positions = new Int32Array(npositions * 2);
    const pv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let i = 0; i < npositions; i++) {
      // Flag byte, then x and y in level-0 image pixels.
      positions[i * 2] = pv.getInt32(i * 9 + 1, true) * level0Concat;
      positions[i * 2 + 1] = pv.getInt32(i * 9 + 5, true) * level0Concat;
    }
  } else {
    const s0 = sections[0]!;
    positions = new Int32Array(npositions * 2);
    for (let i = 0; i < npositions; i++) {
      positions[i * 2] = (i % positionsX) * (s0.imageW * divisions - s0.overlapX);
      positions[i * 2 + 1] = Math.floor(i / positionsX) * (s0.imageH * divisions - s0.overlapY);
    }
  }
  const usePositions = positionRecord !== undefined || sections[0]!.overlapX !== 0 || sections[0]!.overlapY !== 0;

  // Level-0 size: images edge to edge, less the overlap between photos.
  const s0 = sections[0]!;
  let baseW = 0;
  let baseH = 0;
  for (let i = 0; i < imagesX; i++) {
    baseW += i % divisions !== divisions - 1 || i === imagesX - 1 ? s0.imageW : s0.imageW - s0.overlapX;
  }
  for (let i = 0; i < imagesY; i++) {
    baseH += i % divisions !== divisions - 1 || i === imagesY - 1 ? s0.imageH : s0.imageH - s0.overlapY;
  }

  // ── zoom levels ──
  const hierTable = i32(hierRoot);
  const active = new Set<number>();
  const levels: MosaicLevel[] = [];
  let totalExponent = 0;
  for (let z = 0; z < zoomLevels; z++) {
    const sec = sections[z]!;
    totalExponent += sec.concatExponent;
    if (totalExponent > 24) throw fail('the zoom levels concatenate too many images.');
    const imageConcat = 2 ** totalExponent;
    const positionsPerImage = Math.max(1, imageConcat / divisions);
    const tilesPerImage = usePositions ? positionsPerImage : 1;
    const positionsPerTile = usePositions ? 1 : positionsPerImage;
    const tileW = sec.imageW / tilesPerImage;
    const tileH = sec.imageH / tilesPerImage;
    const pieces: MosaicPiece[] = [];

    const position = (xx: number, yy: number): [number, number] | null => {
      const xp = Math.floor(xx / divisions);
      const yp = Math.floor(yy / divisions);
      const cp = yp * positionsX + xp;
      if (cp >= npositions) return null;
      const px = positions[cp * 2]! + s0.imageW * (xx - xp * divisions);
      const py = positions[cp * 2 + 1]! + s0.imageH * (yy - yp * divisions);
      if (z === 0) {
        // Unused positions are often stored as (0, 0); only the first may be there.
        if (positions[cp * 2] === 0 && positions[cp * 2 + 1] === 0 && (xp !== 0 || yp !== 0)) return null;
        active.add(cp);
        return [px, py];
      }
      for (let y = yp; y < yp + positionsPerTile; y++) {
        for (let x = xp; x < xp + positionsPerTile; x++) {
          if (active.has(y * positionsX + x)) return [px, py];
        }
      }
      return null;
    };

    for (const [imageIndex, offset, length, fileno] of readPages(i32(hierTable + 4 * z), 4) as Array<
      [number, number, number, number]
    >) {
      if (imageIndex < 0 || offset < 0 || length < 0) throw fail('Index.dat has a negative tile entry.');
      const x = imageIndex % imagesX;
      const y = Math.floor(imageIndex / imagesX);
      if (y >= imagesY || x % imageConcat !== 0 || y % imageConcat !== 0) {
        throw fail(`Index.dat places a zoom level ${z} image at an impossible grid position.`);
      }
      const file = dataFile(fileno);
      const image = {
        key: `mrxs:${fileno}:${offset}`,
        decode: () => decodeRasterImage(slice(file.bytes, offset, length, fail), sec.format, `MRXS slide ${filename}`),
      };
      for (let yi = 0; yi < tilesPerImage; yi++) {
        const yy = y + yi * divisions;
        if (yy >= imagesY) break;
        for (let xi = 0; xi < tilesPerImage; xi++) {
          const xx = x + xi * divisions;
          if (xx >= imagesX) break;
          const pos = position(xx, yy);
          if (!pos) continue;
          pieces.push({
            x: Math.round(pos[0] / imageConcat),
            y: Math.round(pos[1] / imageConcat),
            w: Math.round(tileW),
            h: Math.round(tileH),
            srcX: Math.round(tileW * xi),
            srcY: Math.round(tileH * yi),
            image,
          });
        }
      }
    }
    levels.push({
      width: Math.floor(baseW / imageConcat),
      height: Math.floor(baseH / imageConcat),
      downsample: imageConcat / level0Concat,
      pieces,
    });
  }
  if (levels[0]!.pieces.length === 0) throw fail('Index.dat lists no tiles for the full-resolution level.');

  const mosaic = createMosaic(levels);
  const meta: SlideMetadata = {
    width: levels[0]!.width,
    height: levels[0]!.height,
    mppX: s0.mppX > 0 ? s0.mppX : null,
    mppY: s0.mppY > 0 ? s0.mppY : null,
    ...mosaic.levelMeta(),
    vendor: '3DHISTECH',
    sourceName: filename,
    ...(channels ? { channels } : {}),
  };
  const readRegion: TileLoader['readRegion'] = (x0, y0, w, h, tw, th) => mosaic.readRegion(x0, y0, w, h, tw, th);
  // Filters stored together in the colour channels of one image each open as
  // that colour channel, in grey (A1). Filters in filter levels of their own
  // are listed but not read.
  const component = (c: number): number | null => {
    const storing = filters?.storing[c];
    return channels?.shown.includes(c) && storing !== undefined && storing >= 0 && storing <= 2 ? 2 - storing : null;
  };
  const planes: SlidePlanes | undefined =
    channels && channels.shown.length > 1
      ? {
          readable: (c, z) => z === 0 && component(c) !== null,
          open: async (c) => {
            const k = component(c);
            if (k === null) throw new SlideFormatError(`${filename}: the filter ${channels.names[c]} is stored in a filter level TAMIAS does not read yet.`);
            return {
              meta: { ...meta, channels: { ...channels, shown: [c] } },
              async readRegion(x0, y0, w, h, tw, th) {
                const tile = await readRegion(x0, y0, w, h, tw, th);
                const p = tile.rgba;
                for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = p[i + k]!;
                return tile;
              },
              dispose: () => undefined,
            };
          },
        }
      : undefined;
  return {
    meta,
    ...(planes ? { planes } : {}),
    readRegion,
    dispose: () => mosaic.clearCache(),
  };
}

/**
 * The filters of a fluorescence slide (#284), when it has more than one. The
 * zoom levels hold the images of the first filter level; a filter is shown
 * when its data is in that level (3DHISTECH stores up to three filters in the
 * colour channels of one image, as STORING_CHANNEL_NUMBER says).
 */
function filterChannels(ini: Ini): { channels: SlideChannels; storing: number[] } | null {
  const h = ini.get('HIERARCHICAL');
  if (!h) return null;
  const count = Number(h.get('HIER_COUNT') ?? 0);
  for (let k = 0; k < count; k++) {
    if (h.get(`HIER_${k}_NAME`) !== 'Slide filter level') continue;
    const n = Number(h.get(`HIER_${k}_COUNT`) ?? 0);
    if (!(n > 1)) return null;
    const firstLevel = h.get(`HIER_${k}_VAL_0`);
    const names: string[] = [];
    const shown: number[] = [];
    const storing: number[] = [];
    const colours: Array<[number, number, number] | null> = [];
    for (let i = 0; i < n; i++) {
      const section = ini.get(h.get(`HIER_${k}_VAL_${i}_SECTION`) ?? '');
      names.push(section?.get('FILTER_NAME') || `Channel ${i + 1}`);
      const level = section?.get('DATA_IN_THIS_FILTER_LEVEL');
      if (level === undefined ? i === 0 : level === firstLevel) shown.push(i);
      storing.push(Number(section?.get('STORING_CHANNEL_NUMBER') ?? -1));
      const rgb = ['COLOR_R', 'COLOR_G', 'COLOR_B'].map((key) => Number(section?.get(key)));
      colours.push(rgb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255) ? (rgb as [number, number, number]) : null);
    }
    return {
      channels: {
        names,
        shown: shown.length > 0 ? shown : [0],
        ...(colours.some((c) => c) ? { colours } : {}),
      },
      storing,
    };
  }
  return null;
}

/** Record numbers of the named non-hierarchical records (their first value). */
function nonhierRecords(ini: Ini): Map<string, { name: string; index: number }> {
  const h = ini.get('HIERARCHICAL');
  const out = new Map<string, { name: string; index: number }>();
  const count = Number(h?.get('NONHIER_COUNT') ?? 0);
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const name = h?.get(`NONHIER_${i}_NAME`);
    const n = Number(h?.get(`NONHIER_${i}_COUNT`) ?? 0);
    if (name && !out.has(name)) out.set(name, { name, index: offset });
    offset += n;
  }
  return out;
}

function slice(
  bytes: Uint8Array,
  offset: number,
  length: number,
  fail: (why: string) => Error
): Uint8Array {
  if (offset + length > bytes.length) throw fail('a tile runs past the end of its data file.');
  return bytes.subarray(offset, offset + length);
}

/** zlib-wrapped deflate (the StitchingIntensityLayer record). */
async function inflate(data: Uint8Array, fail: (why: string) => Error): Promise<Uint8Array> {
  try {
    const stream = new Blob([data.slice() as Uint8Array<ArrayBuffer>])
      .stream()
      .pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (e) {
    throw fail(`the camera position record could not be decompressed (${(e as Error).message}).`);
  }
}
