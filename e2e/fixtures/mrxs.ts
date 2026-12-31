/**
 * Minimal 3DHISTECH MRXS slide written in memory: Slidedat.ini, Index.dat
 * and one Data0000.dat, laid out as OpenSlide documents the format.
 *
 * Without `positions`, camera images sit on a plain grid and every zoom
 * level n > 0 halves the previous one (IMAGE_CONCAT_FACTOR 1). With
 * `positions` (level-0 pixel position of each camera photo) only the
 * full-resolution level is written, and each image is filled from the
 * level-0 pattern at the place it is put, so a reader that ignores the
 * positions reads the wrong pixels.
 */

import { bmp24 } from './raster';

export interface MrxsOptions {
  imagesX: number;
  imagesY: number;
  imageW: number;
  imageH: number;
  /** Zoom levels without `positions` (default 1). */
  levels?: number;
  /** CameraImageDivisionsPerSide (default 1). */
  divisions?: number;
  overlap?: [number, number];
  mpp?: number;
  /** Level-0 colour. */
  pixel: (x: number, y: number) => number[];
  /** Encode one tile; defaults to BMP24. */
  encode?: (w: number, h: number, pixel: (x: number, y: number) => number[]) => Uint8Array;
  format?: 'BMP24' | 'JPEG' | 'PNG' | 'JPEGXR';
  /** Camera photo positions, row by row. */
  positions?: Array<[number, number]>;
  /** How the positions are stored. */
  positionRecord?: 'VIMSLIDE_POSITION_BUFFER' | 'StitchingIntensityLayer';
  /** zlib compression for StitchingIntensityLayer (Node's deflateSync). */
  deflate?: (b: Uint8Array) => Uint8Array;
  /** Level-0 image indices to leave out of the index (empty glass). */
  skip?: number[];
  slideId?: string;
  /** A "Slide filter level" hierarchy (fluorescence): one section per
   *  filter, written as 3DHISTECH scanners do (FILTER_NAME, COLOR_R/G/B,
   *  STORING_CHANNEL_NUMBER, DATA_IN_THIS_FILTER_LEVEL). */
  filters?: Array<{ name: string; color: [number, number, number]; storingChannel: number; dataLevel?: string }>;
  /** SLIDE_TYPE in [GENERAL], e.g. SLIDE_TYPE_FLUORESCENCE. */
  slideType?: string;
}

export interface MrxsFiles {
  slidedat: Uint8Array;
  index: Uint8Array;
  data: Uint8Array;
  mrxs: Uint8Array;
}

class LeWriter {
  bytes: number[] = [];
  get length() {
    return this.bytes.length;
  }
  i32(v: number) {
    this.bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  }
  patch(at: number, v: number) {
    this.bytes[at] = v & 0xff;
    this.bytes[at + 1] = (v >> 8) & 0xff;
    this.bytes[at + 2] = (v >> 16) & 0xff;
    this.bytes[at + 3] = (v >>> 24) & 0xff;
  }
  text(s: string) {
    this.bytes.push(...new TextEncoder().encode(s));
  }
}

export function buildMrxs(o: MrxsOptions): MrxsFiles {
  const slideId = o.slideId ?? '0123456789abcdef0123456789abcdef';
  const divisions = o.divisions ?? 1;
  const levels = o.positions ? 1 : (o.levels ?? 1);
  const encode = o.encode ?? bmp24;
  const [ovX, ovY] = o.overlap ?? [0, 0];
  const filters = o.filters ?? [];

  // Data file: every image, per level.
  const data: number[] = [];
  const entries: Array<Array<[number, number, number]>> = [];
  for (let z = 0; z < levels; z++) {
    const c = 2 ** z;
    const list: Array<[number, number, number]> = [];
    for (let y = 0; y < o.imagesY; y += c) {
      for (let x = 0; x < o.imagesX; x += c) {
        const index = y * o.imagesX + x;
        if (z === 0 && o.skip?.includes(index)) continue;
        let origin: [number, number];
        if (o.positions) {
          const perRow = o.imagesX / divisions;
          const p = o.positions[Math.floor(y / divisions) * perRow + Math.floor(x / divisions)]!;
          origin = [p[0] + (x % divisions) * o.imageW, p[1] + (y % divisions) * o.imageH];
        } else {
          origin = [(x / c) * o.imageW * c, (y / c) * o.imageH * c];
        }
        const tile = encode(o.imageW, o.imageH, (u, v) => o.pixel(origin[0] + u * c, origin[1] + v * c));
        list.push([index, data.length, tile.length]);
        data.push(...tile);
      }
    }
    entries.push(list);
  }

  // Position record, appended to the data file.
  let positionEntry: [number, number] | null = null;
  if (o.positions) {
    const raw = new Uint8Array(o.positions.length * 9);
    const dv = new DataView(raw.buffer);
    o.positions.forEach(([x, y], i) => {
      raw[i * 9] = 1;
      dv.setInt32(i * 9 + 1, x, true);
      dv.setInt32(i * 9 + 5, y, true);
    });
    const stored = o.positionRecord === 'StitchingIntensityLayer' ? o.deflate!(raw) : raw;
    positionEntry = [data.length, stored.length];
    data.push(...stored);
  }

  // Index.dat
  const w = new LeWriter();
  w.text('01.02');
  w.text(slideId);
  const hierRootAt = w.length;
  w.i32(0);
  w.i32(0); // non-hierarchical root
  const hierTable = w.length;
  w.patch(hierRootAt, hierTable);
  for (let z = 0; z < levels; z++) w.i32(0);
  entries.forEach((list, z) => {
    const record = w.length;
    w.patch(hierTable + z * 4, record);
    w.i32(0);
    w.i32(record + 8);
    // Two pages, so the page chain is exercised.
    const half = Math.ceil(list.length / 2);
    const pages = [list.slice(0, half), list.slice(half)];
    pages.forEach((page, pi) => {
      const at = w.length;
      w.i32(page.length);
      w.i32(0);
      for (const [index, offset, length] of page) {
        w.i32(index);
        w.i32(offset);
        w.i32(length);
        w.i32(0);
      }
      if (pi === 0 && pages[1]!.length > 0) w.patch(at + 4, w.length);
    });
  });
  if (positionEntry) {
    // Two records: 0 (the thumbnail, left as a null pointer so a reader
    // that miscounts fails) and 1 (the camera positions).
    const table = w.length;
    w.patch(hierRootAt + 4, table);
    w.i32(0);
    w.i32(0);
    const record = w.length;
    w.patch(table + 4, record);
    w.i32(0);
    w.i32(record + 8);
    w.i32(1); // entries in the page
    w.i32(0); // next page
    w.i32(0);
    w.i32(0);
    w.i32(positionEntry[0]);
    w.i32(positionEntry[1]);
    w.i32(0);
  }

  const format = o.format ?? 'BMP24';
  const sections = Array.from({ length: levels }, (_, z) =>
    [
      `[LAYER_0_LEVEL_${z}_SECTION]`,
      `OVERLAP_X = ${z === 0 ? ovX : 0}`,
      `OVERLAP_Y = ${z === 0 ? ovY : 0}`,
      `MICROMETER_PER_PIXEL_X = ${(o.mpp ?? 0.25) * 2 ** z}`,
      `MICROMETER_PER_PIXEL_Y = ${(o.mpp ?? 0.25) * 2 ** z}`,
      `IMAGE_FORMAT = ${format}`,
      `IMAGE_FILL_COLOR_BGR = 16777215`,
      `DIGITIZER_WIDTH = ${o.imageW}`,
      `DIGITIZER_HEIGHT = ${o.imageH}`,
      `IMAGE_CONCAT_FACTOR = ${z === 0 ? 0 : 1}`,
    ].join('\r\n')
  );
  const nonhier = o.positions
    ? [
        'NONHIER_COUNT = 2',
        'NONHIER_0_NAME = Scan data layer',
        'NONHIER_0_COUNT = 1',
        'NONHIER_0_VAL_0 = ScanDataLayer_SlideThumbnail',
        'NONHIER_0_VAL_0_SECTION = NONHIER_0_VAL_0_SECTION',
        `NONHIER_1_NAME = ${o.positionRecord ?? 'VIMSLIDE_POSITION_BUFFER'}`,
        'NONHIER_1_COUNT = 1',
        'NONHIER_1_VAL_0 = default',
        'NONHIER_1_VAL_0_SECTION = NONHIER_1_VAL_0_SECTION',
      ]
    : ['NONHIER_COUNT = 0'];
  const ini = [
    '﻿[GENERAL]',
    `SLIDE_ID = ${slideId}`,
    `IMAGENUMBER_X = ${o.imagesX}`,
    `IMAGENUMBER_Y = ${o.imagesY}`,
    'OBJECTIVE_MAGNIFICATION = 20',
    ...(o.slideType ? [`SLIDE_TYPE = ${o.slideType}`] : []),
    `CameraImageDivisionsPerSide = ${divisions}`,
    '[HIERARCHICAL]',
    `HIER_COUNT = ${filters.length > 0 ? 2 : 1}`,
    'HIER_0_NAME = Slide zoom level',
    `HIER_0_COUNT = ${levels}`,
    ...Array.from({ length: levels }, (_, z) => `HIER_0_VAL_${z} = ZoomLevel_${z}\r\nHIER_0_VAL_${z}_SECTION = LAYER_0_LEVEL_${z}_SECTION`),
    ...(filters.length > 0
      ? [
          'HIER_1_NAME = Slide filter level',
          `HIER_1_COUNT = ${filters.length}`,
          'HIER_1_DEFAULT = 0',
          ...filters.map((_, i) => `HIER_1_VAL_${i} = FilterLevel_${i}\r\nHIER_1_VAL_${i}_SECTION = LAYER_1_LEVEL_${i}_SECTION`),
        ]
      : []),
    ...nonhier,
    'INDEXFILE = Index.dat',
    '[DATAFILE]',
    'FILE_COUNT = 1',
    'FILE_0 = Data0000.dat',
    ...sections,
    ...filters.map((f, i) =>
      [
        `[LAYER_1_LEVEL_${i}_SECTION]`,
        `FILTER_NAME = ${f.name}`,
        `COLOR_R = ${f.color[0]}`,
        `COLOR_G = ${f.color[1]}`,
        `COLOR_B = ${f.color[2]}`,
        `STORING_CHANNEL_NUMBER = ${f.storingChannel}`,
        `DATA_IN_THIS_FILTER_LEVEL = ${f.dataLevel ?? 'FilterLevel_0'}`,
      ].join('\r\n')
    ),
    '',
  ].join('\r\n');

  return {
    slidedat: new TextEncoder().encode(ini),
    index: Uint8Array.from(w.bytes),
    data: Uint8Array.from(data),
    mrxs: new TextEncoder().encode('[GENERAL]\r\nSLIDE_VERSION = 01.03\r\n'),
  };
}
