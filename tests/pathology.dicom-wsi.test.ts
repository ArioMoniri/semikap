/**
 * DICOM whole-slide images (VL Whole Slide Microscopy Image Storage) in the
 * slide view.
 *
 * Two kinds of input:
 *   - tiny files written here with dcmjs, uncompressed, whose pixel values are
 *     worked out by hand (tag parsing, the pixel data walk, the frame order of
 *     TILED_FULL and TILED_SPARSE, the pyramid, the spacing);
 *   - real slides from IDC, cut to a few tiles with their compressed frames
 *     copied byte for byte (tests/fixtures/pathology/dicom-wsi, built by
 *     scripts/build_dicom_wsi_fixture.py): a GTEx slide in JPEG baseline with two
 *     levels and a CPTAC-COAD level in JPEG 2000. Their decoded tiles are
 *     compared with Pillow's decoding, recorded in fixtures.json.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as dcmjsNs from 'dcmjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDicomWsiTileLoader,
  locatePixelData,
  parseDicomWsiInstance,
  tiledFullPosition,
  wsiPyramid,
} from '../src/lib/pathology/tilesources/dicom-wsi';
import { openSlide, sniffSlideContainer } from '../src/lib/pathology/tilesources/index';
import { slideFromFiles } from '../src/lib/pathology/slide-files';

interface Dcmjs {
  data: {
    DicomDict: new (meta: Record<string, unknown>) => {
      dict: Record<string, unknown>;
      write(): ArrayBuffer;
    };
    DicomMetaDictionary: {
      denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown>;
    };
  };
}
const dcmjs = dcmjsNs as unknown as Dcmjs;

const WSI = '1.2.840.10008.5.1.4.1.1.77.1.6';
const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const DIR = 'tests/fixtures/pathology/dicom-wsi';
const SENTINELS = [
  'SENTINEL^NAME^Q7X',
  'SENTINEL-ID-Q7X',
  'SENTINEL-ACC-Q7X',
  'SENTINEL-SLIDE-Q7X',
  'SENTINEL',
];

interface Fixture {
  file: string;
  bytes: number;
  sha256: string;
  transfer_syntax: string;
  tile: [number, number];
  tiles: [number, number];
  size: [number, number];
  pixel_spacing_mm: [number, number];
  tile_mean_rgb: [number, number, number][];
}
const FIXTURES = (
  JSON.parse(readFileSync(`${DIR}/fixtures.json`, 'utf8')) as { fixtures: Fixture[] }
).fixtures;
const fixture = (file: string) => FIXTURES.find((f) => f.file === file)!;
const bytesOf = (file: string) => new Uint8Array(readFileSync(`${DIR}/${file}`));

// ── tiny DICOM files ────────────────────────────────────────────────────

interface SynthOptions {
  imageType?: string;
  size: [number, number];
  tile: [number, number];
  /** One RGB (or grey) frame per tile, in the file's frame order. */
  frames: Uint8Array[];
  samples?: 1 | 3;
  spacingMm?: [number, number] | null;
  organisation?: 'TILED_FULL' | 'TILED_SPARSE';
  /** 1-based column / row of each frame's top left pixel (TILED_SPARSE). */
  positions?: [number, number][];
  focalPlanes?: number;
  opticalPaths?: string[];
  series?: string;
  transferSyntax?: string;
  sopClass?: string;
  /** Extra attributes, e.g. an icon image sequence. */
  extra?: Record<string, unknown>;
}

let uidCounter = 0;

/** A Part 10 file: header written by dcmjs, native pixel data appended here. */
function synth(o: SynthOptions): Uint8Array {
  const samples = o.samples ?? 3;
  const sop = `2.25.${++uidCounter}`;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: o.sopClass ?? WSI,
    MediaStorageSOPInstanceUID: sop,
    TransferSyntaxUID: o.transferSyntax ?? EXPLICIT_LE,
    ImplementationClassUID: '2.25.1',
  };
  const shared: Record<string, unknown> = {};
  if (o.spacingMm !== null) {
    shared.PixelMeasuresSequence = [
      { PixelSpacing: o.spacingMm ?? [0.0005, 0.0005], SliceThickness: 0 },
    ];
  }
  const ds: Record<string, unknown> = {
    SOPClassUID: o.sopClass ?? WSI,
    SOPInstanceUID: sop,
    StudyInstanceUID: '2.25.900',
    SeriesInstanceUID: o.series ?? '2.25.901',
    Modality: 'SM',
    PatientName: 'SENTINEL^NAME^Q7X',
    PatientID: 'SENTINEL-ID-Q7X',
    AccessionNumber: 'SENTINEL-ACC-Q7X',
    ContainerIdentifier: 'SENTINEL-SLIDE-Q7X',
    Manufacturer: 'Test scanner',
    ImageType: ['DERIVED', 'PRIMARY', o.imageType ?? 'VOLUME', 'NONE'],
    DimensionOrganizationType: o.organisation ?? 'TILED_FULL',
    TotalPixelMatrixColumns: o.size[0],
    TotalPixelMatrixRows: o.size[1],
    TotalPixelMatrixFocalPlanes: o.focalPlanes ?? 1,
    NumberOfOpticalPaths: o.opticalPaths?.length ?? 1,
    OpticalPathSequence: (o.opticalPaths ?? ['1']).map((id) => ({
      OpticalPathIdentifier: id,
      OpticalPathDescription: `Path ${id}`,
    })),
    SharedFunctionalGroupsSequence: [shared],
    Columns: o.tile[0],
    Rows: o.tile[1],
    NumberOfFrames: String(o.frames.length),
    SamplesPerPixel: samples,
    PhotometricInterpretation: samples === 3 ? 'RGB' : 'MONOCHROME2',
    ...(samples === 3 ? { PlanarConfiguration: 0 } : {}),
    BitsAllocated: 8,
    BitsStored: 8,
    HighBit: 7,
    PixelRepresentation: 0,
    ...(o.extra ?? {}),
  };
  if (o.positions) {
    ds.PerFrameFunctionalGroupsSequence = o.positions.map(([c, r]) => ({
      PlanePositionSlideSequence: [
        {
          ColumnPositionInTotalImagePixelMatrix: c,
          RowPositionInTotalImagePixelMatrix: r,
          ZOffsetInSlideCoordinateSystem: 0,
        },
      ],
    }));
  }
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(ds);
  const head = new Uint8Array(dict.write());
  let n = 0;
  for (const f of o.frames) n += f.length;
  const padded = n + (n % 2);
  const out = new Uint8Array(head.length + 12 + padded);
  out.set(head);
  // (7FE0,0010) OB, explicit length.
  out.set([0xe0, 0x7f, 0x10, 0x00, 0x4f, 0x42, 0, 0], head.length);
  new DataView(out.buffer).setUint32(head.length + 8, padded, true);
  let p = head.length + 12;
  for (const f of o.frames) {
    out.set(f, p);
    p += f.length;
  }
  return out;
}

/** A tile filled with one colour. */
function solid(w: number, h: number, rgb: [number, number, number]): Uint8Array {
  const out = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) out.set(rgb, i * 3);
  return out;
}

/** Colour of tile (col, row): distinct for every tile of a small grid. */
const colourOf = (col: number, row: number): [number, number, number] => [
  10 + col * 40,
  10 + row * 40,
  200,
];

/** Mean RGB of an RGBA buffer, skipping transparent pixels. */
function meanRgb(rgba: Uint8ClampedArray): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    r += rgba[i]!;
    g += rgba[i + 1]!;
    b += rgba[i + 2]!;
    n++;
  }
  return [r / n, g / n, b / n];
}

const px = (rgba: Uint8ClampedArray, w: number, x: number, y: number) =>
  Array.from(rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4));

// ── tests ───────────────────────────────────────────────────────────────

describe('frame index to tile position (TILED_FULL)', () => {
  it('runs along each row first, then down', () => {
    const grid = { columns: 3, rows: 2, focalPlanes: 1, opticalPaths: 1 };
    expect([0, 1, 2, 3, 4, 5].map((k) => tiledFullPosition(k, grid))).toEqual([
      { column: 0, row: 0, plane: 0, path: 0 },
      { column: 1, row: 0, plane: 0, path: 0 },
      { column: 2, row: 0, plane: 0, path: 0 },
      { column: 0, row: 1, plane: 0, path: 0 },
      { column: 1, row: 1, plane: 0, path: 0 },
      { column: 2, row: 1, plane: 0, path: 0 },
    ]);
  });

  it('then through the focal planes, then the optical paths', () => {
    const grid = { columns: 2, rows: 2, focalPlanes: 3, opticalPaths: 2 };
    expect(tiledFullPosition(3, grid)).toEqual({ column: 1, row: 1, plane: 0, path: 0 });
    expect(tiledFullPosition(4, grid)).toEqual({ column: 0, row: 0, plane: 1, path: 0 });
    expect(tiledFullPosition(11, grid)).toEqual({ column: 1, row: 1, plane: 2, path: 0 });
    expect(tiledFullPosition(12, grid)).toEqual({ column: 0, row: 0, plane: 0, path: 1 });
    expect(tiledFullPosition(23, grid)).toEqual({ column: 1, row: 1, plane: 2, path: 1 });
  });
});

describe('reading the header', () => {
  it('reads the size, the tiles and the spacing (mm per pixel, rows first) as µm/px', () => {
    const file = synth({
      size: [5, 3],
      tile: [4, 2],
      frames: [1, 2, 3, 4].map(() => solid(4, 2, [1, 2, 3])),
      spacingMm: [0.0005, 0.00025],
    });
    const inst = parseDicomWsiInstance(file);
    expect(inst).toMatchObject({
      flavour: 'VOLUME',
      organisation: 'TILED_FULL',
      totalColumns: 5,
      totalRows: 3,
      tileColumns: 4,
      tileRows: 2,
      frames: 4,
      samples: 3,
      photometric: 'RGB',
      transferSyntax: EXPLICIT_LE,
    });
    // PixelSpacing is (between rows, between columns): y first.
    expect(inst.mpp).toEqual({ x: 0.25, y: 0.5 });
  });

  it('keeps no patient or specimen attribute', () => {
    const inst = parseDicomWsiInstance(
      synth({ size: [2, 2], tile: [2, 2], frames: [solid(2, 2, [0, 0, 0])] })
    );
    const text = JSON.stringify(inst, (_k, v) =>
      v instanceof Uint8Array ? `<${v.length} bytes>` : v
    );
    for (const s of SENTINELS) expect(text).not.toContain(s);
  });

  it('finds the top-level pixel data past an icon image that holds pixel data of its own', () => {
    const icon = {
      IconImageSequence: [
        {
          Rows: 1,
          Columns: 1,
          SamplesPerPixel: 1,
          BitsAllocated: 8,
          PixelData: new Uint8Array([7, 7]).buffer,
        },
      ],
    };
    const file = synth({
      size: [2, 1],
      tile: [2, 1],
      frames: [solid(2, 1, [9, 8, 7])],
      extra: icon,
    });
    const at = locatePixelData(file, { explicit: true });
    expect(at).not.toBeNull();
    expect(Array.from(file.subarray(at!.valueStart, at!.valueStart + 6))).toEqual([
      9, 8, 7, 9, 8, 7,
    ]);
    // Undefined-length sequences and items are walked as well.
    const undefinedLength = new Uint8Array([
      // (0008,1115) SQ, undefined length; one item of undefined length holding (0008,0100) SH "AB"
      0x08, 0x00, 0x15, 0x11, 0x53, 0x51, 0, 0, 0xff, 0xff, 0xff, 0xff, 0xfe, 0xff, 0x00, 0xe0,
      0xff, 0xff, 0xff, 0xff, 0x08, 0x00, 0x00, 0x01, 0x53, 0x48, 2, 0, 0x41, 0x42, 0xfe, 0xff,
      0x0d, 0xe0, 0, 0, 0, 0, 0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0,
      // (7FE0,0010) OB length 2
      0xe0, 0x7f, 0x10, 0x00, 0x4f, 0x42, 0, 0, 2, 0, 0, 0, 5, 6,
    ]);
    expect(locatePixelData(undefinedLength, { explicit: true, start: 0 })).toEqual({
      headerEnd: 46,
      valueStart: 58,
      length: 2,
    });
  });

  it('reads the frame positions of TILED_SPARSE from the per-frame functional groups', () => {
    const file = synth({
      size: [8, 4],
      tile: [4, 2],
      organisation: 'TILED_SPARSE',
      frames: [solid(4, 2, colourOf(1, 1)), solid(4, 2, colourOf(0, 0))],
      positions: [
        [5, 3],
        [1, 1],
      ],
    });
    const inst = parseDicomWsiInstance(file);
    expect(inst.organisation).toBe('TILED_SPARSE');
    expect(inst.positions).toEqual([
      { column: 1, row: 1, plane: 0, path: 0 },
      { column: 0, row: 0, plane: 0, path: 0 },
    ]);
  });
});

describe('the pyramid', () => {
  const level = (size: [number, number], imageType = 'VOLUME', series?: string) =>
    synth({
      size,
      tile: [size[0], size[1]],
      frames: [solid(size[0], size[1], [50, 60, 70])],
      imageType,
      ...(series ? { series } : {}),
    });

  it('is built from the VOLUME images only, largest first, with their downsamples', () => {
    const instances = [
      level([4, 2]),
      level([16, 8]),
      level([3, 3], 'LABEL'),
      level([6, 3], 'OVERVIEW'),
      level([2, 1], 'THUMBNAIL'),
      level([8, 4]),
    ].map((b) => parseDicomWsiInstance(b));
    const p = wsiPyramid(instances);
    expect(p.levels.map((l) => [l.totalColumns, l.totalRows])).toEqual([
      [16, 8],
      [8, 4],
      [4, 2],
    ]);
    expect(p.downsamples).toEqual([1, 2, 4]);
    expect(p.skipped).toEqual({ LABEL: 1, OVERVIEW: 1, THUMBNAIL: 1 });
  });

  it('refuses images of two slides at once', () => {
    const instances = [level([8, 4], 'VOLUME', '2.25.1'), level([8, 4], 'VOLUME', '2.25.2')].map(
      (b) => parseDicomWsiInstance(b)
    );
    expect(() => wsiPyramid(instances)).toThrow(/2 slides.*one slide at a time/);
  });

  it('refuses a selection with only a label and an overview', () => {
    const instances = [level([3, 3], 'LABEL'), level([6, 3], 'OVERVIEW')].map((b) =>
      parseDicomWsiInstance(b)
    );
    expect(() => wsiPyramid(instances)).toThrow(/no pyramid level.*label.*overview/i);
  });
});

describe('reading regions', () => {
  it('puts TILED_FULL frames in place, crops the edge tiles and reads the lower level', async () => {
    // 6 × 3 pixels in tiles of 4 × 2: 2 columns, 2 rows; the right and bottom tiles are cut.
    const frames = [colourOf(0, 0), colourOf(1, 0), colourOf(0, 1), colourOf(1, 1)].map((c) =>
      solid(4, 2, c)
    );
    const base = synth({ size: [6, 3], tile: [4, 2], frames });
    const half = synth({ size: [3, 2], tile: [3, 2], frames: [solid(3, 2, [100, 100, 100])] });
    const loader = await createDicomWsiTileLoader(
      base,
      'base.dcm',
      [{ path: 'half.dcm', bytes: half }],
      { decodePool: null }
    );
    expect(loader.meta).toMatchObject({
      width: 6,
      height: 3,
      levels: 2,
      downsamples: [1, 2],
      mppX: 0.5,
      mppY: 0.5,
      vendor: 'Test scanner',
    });
    const t = await loader.readRegion(0, 0, 6, 3, 6, 3);
    expect(px(t.rgba, 6, 0, 0)).toEqual([...colourOf(0, 0), 255]);
    expect(px(t.rgba, 6, 4, 0)).toEqual([...colourOf(1, 0), 255]);
    expect(px(t.rgba, 6, 3, 2)).toEqual([...colourOf(0, 1), 255]);
    expect(px(t.rgba, 6, 5, 2)).toEqual([...colourOf(1, 1), 255]);
    const low = await loader.readRegion(0, 0, 6, 3, 3, 2);
    expect(px(low.rgba, 3, 1, 1)).toEqual([100, 100, 100, 255]);
  });

  it('places TILED_SPARSE frames where their positions say and leaves missing tiles empty', async () => {
    const file = synth({
      size: [8, 4],
      tile: [4, 2],
      organisation: 'TILED_SPARSE',
      frames: [solid(4, 2, colourOf(1, 1)), solid(4, 2, colourOf(0, 0))],
      positions: [
        [5, 3],
        [1, 1],
      ],
    });
    const loader = await createDicomWsiTileLoader(file, 'sparse.dcm', [], { decodePool: null });
    const t = await loader.readRegion(0, 0, 8, 4, 8, 4);
    expect(px(t.rgba, 8, 0, 0)).toEqual([...colourOf(0, 0), 255]);
    expect(px(t.rgba, 8, 7, 3)).toEqual([...colourOf(1, 1), 255]);
    expect(px(t.rgba, 8, 6, 0)[3]).toBe(0);
  });

  it('shows the first focal plane and optical path and says how many there are', async () => {
    const frames = [
      solid(2, 2, [1, 1, 1]),
      solid(2, 2, [2, 2, 2]),
      solid(2, 2, [3, 3, 3]),
      solid(2, 2, [4, 4, 4]),
    ];
    const file = synth({
      size: [2, 2],
      tile: [2, 2],
      frames,
      focalPlanes: 2,
      opticalPaths: ['A', 'B'],
    });
    const loader = await createDicomWsiTileLoader(file, 'stack.dcm', [], { decodePool: null });
    expect(loader.meta.focalPlanes).toEqual({ count: 2, shown: 0 });
    expect(loader.meta.channels).toEqual({ names: ['Path A', 'Path B'], shown: [0] });
    const t = await loader.readRegion(0, 0, 2, 2, 2, 2);
    expect(px(t.rgba, 2, 1, 1)).toEqual([1, 1, 1, 255]);
  });

  it('reads greyscale frames', async () => {
    const file = synth({
      size: [2, 1],
      tile: [2, 1],
      samples: 1,
      frames: [new Uint8Array([30, 220])],
    });
    const loader = await createDicomWsiTileLoader(file, 'grey.dcm', [], { decodePool: null });
    const t = await loader.readRegion(0, 0, 2, 1, 2, 1);
    expect(Array.from(t.rgba)).toEqual([30, 30, 30, 255, 220, 220, 220, 255]);
  });
});

describe('the real fixtures', () => {
  it('are the files fixtures.json and SOURCES.json describe, each under 2 MB together', () => {
    const sources = JSON.parse(readFileSync(`${DIR}/SOURCES.json`, 'utf8')) as {
      files: { file: string; sha256: string }[];
    };
    let total = 0;
    for (const f of FIXTURES) {
      const b = bytesOf(f.file);
      total += b.length;
      expect(b.length).toBe(f.bytes);
      expect(createHash('sha256').update(b).digest('hex')).toBe(f.sha256);
      expect(sources.files.find((s) => s.file === f.file)?.sha256).toBe(f.sha256);
    }
    expect(total).toBeLessThan(2 * 1024 * 1024);
  });
});

describe('transfer syntaxes', () => {
  it('names a transfer syntax it cannot decode', async () => {
    // MPEG-2 video: a DICOM transfer syntax, never a slide's.
    const file = synth({
      size: [2, 2],
      tile: [2, 2],
      frames: [solid(2, 2, [0, 0, 0])],
      transferSyntax: '1.2.840.10008.1.2.4.100',
    });
    const err = await createDicomWsiTileLoader(file, 'v.dcm', [], { decodePool: null }).catch(
      (e: Error) => e
    );
    expect(err.message).toMatch(
      /v\.dcm is a DICOM whole-slide image in a transfer syntax TAMIAS does not know \(1\.2\.840\.10008\.1\.2\.4\.100\)/
    );
    expect(err.message).toMatch(/JPEG \(baseline, extended and lossless\), JPEG-LS, JPEG 2000/);
  });

  it('refuses samples it cannot show, saying why', async () => {
    const wide = (transferSyntax: string, extra: Record<string, unknown>) =>
      synth({
        size: [2, 2],
        tile: [2, 2],
        samples: 1,
        frames: [new Uint8Array(8)],
        transferSyntax,
        extra: { BitsAllocated: 16, BitsStored: 16, HighBit: 15, PixelRepresentation: 0, ...extra },
      });
    const why = async (file: Uint8Array) =>
      ((await createDicomWsiTileLoader(file, 's.dcm', [], { decodePool: null }).catch(
        (e: Error) => e
      )) as Error).message;
    expect(await why(wide(EXPLICIT_LE, { PixelRepresentation: 1 }))).toMatch(
      /s\.dcm is a DICOM whole-slide image with signed 16-bit samples\. TAMIAS reads unsigned samples/
    );
    expect(await why(wide('1.2.840.10008.1.2.4.110', {}))).toMatch(
      /16-bit samples in JPEG XL\. The JPEG XL decoder in TAMIAS returns 8 bits per sample/
    );
    expect(await why(wide('1.2.840.10008.1.2.4.51', { BitsStored: 12, HighBit: 11 }))).toMatch(
      /12-bit samples in JPEG extended, which the browser's JPEG decoder does not read/
    );
    expect(await why(wide(EXPLICIT_LE, { BitsAllocated: 32, BitsStored: 32, HighBit: 31 }))).toMatch(
      /one sample of 32 bits per pixel\. TAMIAS reads greyscale and colour DICOM whole-slide images of 8 to 16 bits per sample/
    );
  });

  it('opens real JPEG baseline levels (GTEx, IDC) with the tiles Pillow decodes', async () => {
    const l0 = fixture('gtex/level-0.dcm');
    const l1 = fixture('gtex/level-1.dcm');
    expect(l0.transfer_syntax).toBe('1.2.840.10008.1.2.4.50');
    const loader = await openSlide({
      bytes: bytesOf(l1.file),
      filename: 'level-1.dcm',
      files: [{ path: 'gtex/level-0.dcm', bytes: bytesOf(l0.file) }],
    });
    expect(loader.meta).toMatchObject({
      width: 1920,
      height: 1440,
      levels: 2,
      mppX: 0.4942,
      mppY: 0.4942,
      vendor: 'Leica Biosystems',
    });
    expect(loader.meta.downsamples).toEqual([1, 2]);
    expect(loader.meta.colourProfile).toMatchObject({ colourSpace: 'RGB' });
    const [tw, th] = l0.tile;
    for (const k of [0, 9, 20, 47]) {
      const col = k % l0.tiles[0];
      const row = Math.floor(k / l0.tiles[0]);
      const t = await loader.readRegion(col * tw, row * th, tw, th, tw, th);
      const m = meanRgb(t.rgba);
      l0.tile_mean_rgb[k]!.forEach((v, c) => expect(Math.abs(m[c]! - v)).toBeLessThan(1.5));
    }
    // A read at half resolution comes from level 1.
    const low = await loader.readRegion(0, 0, 480, 480, 240, 240);
    l1.tile_mean_rgb[0]!.forEach((v, c) =>
      expect(Math.abs(meanRgb(low.rgba)[c]! - v)).toBeLessThan(1.5)
    );
  });

  it('opens a real JPEG 2000 level with 4:2:2 YCbCr codestreams (CPTAC-COAD, IDC)', async () => {
    const f = fixture('cptac/level-0.dcm');
    expect(f.transfer_syntax).toBe('1.2.840.10008.1.2.4.91');
    const loader = await openSlide({ bytes: bytesOf(f.file), filename: 'level-0.dcm' });
    expect(loader.meta).toMatchObject({
      width: 1024,
      height: 768,
      levels: 1,
      mppX: 4.0016,
      mppY: 4.0016,
    });
    for (let k = 0; k < f.tile_mean_rgb.length; k++) {
      const col = k % f.tiles[0];
      const row = Math.floor(k / f.tiles[0]);
      const t = await loader.readRegion(col * 256, row * 256, 256, 256, 256, 256);
      const m = meanRgb(t.rgba);
      f.tile_mean_rgb[k]!.forEach((v, c) => expect(Math.abs(m[c]! - v)).toBeLessThan(1.5));
    }
  });
});

describe('routing and privacy', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a DICOM whole-slide image is sniffed as DICOM and opened, not refused', async () => {
    const bytes = bytesOf('cptac/level-0.dcm');
    expect(sniffSlideContainer(bytes)).toBe('dicom');
    await expect(openSlide({ bytes, filename: 'x.dcm' })).resolves.toMatchObject({
      meta: { width: 1024 },
    });
  });

  it('groups the DICOM files of a pick into one slide, the largest first', () => {
    const small = { name: 'b.dcm', bytes: bytesOf('gtex/level-1.dcm'), hint: 'b.dcm' };
    const big = { name: 'a.dcm', bytes: bytesOf('gtex/level-0.dcm'), hint: 'a.dcm' };
    const note = {
      name: 'README.txt',
      bytes: new TextEncoder().encode('hello'),
      hint: 'README.txt',
    };
    const slide = slideFromFiles([small, note, big])!;
    expect(slide).toMatchObject({ name: 'a.dcm', format: 'dicom' });
    expect(slide.files?.map((f) => f.path)).toEqual(['b.dcm']);
  });

  it('never logs, shows or keeps the patient attributes', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m)
    );
    const loader = await openSlide({
      bytes: bytesOf('gtex/level-0.dcm'),
      filename: 'level-0.dcm',
      files: [{ path: 'level-1.dcm', bytes: bytesOf('gtex/level-1.dcm') }],
    });
    await loader.readRegion(0, 0, 480, 480, 240, 240);
    const broken = synth({
      size: [2, 2],
      tile: [2, 2],
      frames: [solid(2, 2, [0, 0, 0])],
      transferSyntax: '1.2.840.10008.1.2.4.100',
    });
    const err = (await openSlide({ bytes: broken, filename: 'b.dcm' }).catch(
      (e: Error) => e
    )) as Error;
    expect(err).toBeInstanceOf(Error);
    const said = [
      JSON.stringify(loader.meta),
      err.message,
      ...spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' '))),
    ].join('\n');
    for (const s of SENTINELS) expect(said).not.toContain(s);
  });

  it('still sends other DICOM files to Radiology', async () => {
    const ct = synth({
      size: [2, 2],
      tile: [2, 2],
      frames: [solid(2, 2, [0, 0, 0])],
      sopClass: '1.2.840.10008.5.1.4.1.1.2',
    });
    const err = (await openSlide({ bytes: ct, filename: 'ct.dcm' }).catch(
      (e: Error) => e
    )) as Error;
    expect(err.message).toMatch(/^ct\.dcm is a DICOM file, not a slide\. Open it in Radiology/);
  });
});
