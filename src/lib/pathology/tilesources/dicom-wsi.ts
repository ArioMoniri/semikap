// DICOM whole-slide images (VL Whole Slide Microscopy Image Storage,
// 1.2.840.10008.5.1.4.1.1.77.1.6): one file per pyramid level, as scanners
// and IDC export them. The header of each file is read with dcmjs (the parser
// Radiology already uses), up to the pixel data only; the pixel data itself is
// never copied: its frames are found here with a small walk of the
// encapsulated items, and each frame stays a view into the file.
//
// Pyramid: the VOLUME images of one series (one PyramidUID), largest first.
// LABEL, OVERVIEW and THUMBNAIL images are never levels, and are decoded only
// through `associated.read`, which the app calls only while the user has the
// label and macro switch on (A2): a label image can show a name or a barcode.
// Frames are placed by TILED_FULL order (along each
// row, then down, then focal planes, then optical paths) or, for
// TILED_SPARSE, by each frame's Plane Position (Slide). The first focal plane
// and optical path are shown, as for the other formats (#284).
//
// Transfer syntaxes: JPEG baseline and extended (8-bit), decoded by the
// browser's image decoder; JPEG 2000 and JPEG 2000 lossless, by OpenJPEG; and
// uncompressed Explicit and Implicit VR Little Endian. Others are refused by name.
//
// Privacy: no attribute about the person, the specimen or the study is read
// into the loader. Errors name the file the user picked and the transfer
// syntax, nothing from the header.

import * as dcmjsNs from 'dcmjs';
import type {
  AssociatedImageKind,
  SlideAssociatedImages,
  SlideChannels,
  SlideFile,
  SlideFocalPlanes,
  SlideMetadata,
  TileLoader,
} from '../../../types';
import { SlideFormatError } from './errors';
import type { FrameDecodeOptions, FrameFormat } from './frame-image';
import { decodeFrameImage } from './frame-image';
import { readJ2kHeader } from './jp2k';
import { createMosaic, type MosaicLevel, type MosaicPiece, type RgbaImage } from './mosaic';
import { slideColourProfile } from './slide-colour';
import { abortError, sharedTiffDecodePool, type TiffDecodePool } from './tiff-decode-pool';

interface Logger {
  getLevel(): number;
  setLevel(level: number | 'silent', persist?: boolean): void;
  getLogger(name: string): Logger;
}

interface DcmjsReader {
  log: Logger;
  data: {
    DicomMessage: {
      readFile(
        buffer: ArrayBuffer,
        options?: Record<string, unknown>
      ): { dict: Record<string, unknown>; meta: Record<string, unknown> };
    };
    DicomMetaDictionary: {
      naturalizeDataset(ds: Record<string, unknown>): Record<string, unknown>;
    };
  };
}
const dcmjs = dcmjsNs as unknown as DcmjsReader;

/** Read a header with dcmjs's logging off: a warning about a value could
 *  quote it, and the header holds the patient's name. */
function quietly<T>(fn: () => T): T {
  const loggers = [dcmjs.log, dcmjs.log.getLogger('validation.dcmjs')];
  const levels = loggers.map((l) => l.getLevel());
  loggers.forEach((l) => l.setLevel('silent', false));
  try {
    return fn();
  } finally {
    loggers.forEach((l, i) => l.setLevel(levels[i]!, false));
  }
}

const WSI_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.77.1.6';

const IMPLICIT_LE = '1.2.840.10008.1.2';

/** How each transfer syntax is decoded, or its name when it is not. */
const TRANSFER_SYNTAXES: Record<string, { name: string; codec?: 'native' | FrameFormat }> = {
  [IMPLICIT_LE]: { name: 'Implicit VR Little Endian', codec: 'native' },
  '1.2.840.10008.1.2.1': { name: 'Explicit VR Little Endian', codec: 'native' },
  '1.2.840.10008.1.2.4.50': { name: 'JPEG baseline', codec: 'jpeg' },
  '1.2.840.10008.1.2.4.51': { name: 'JPEG extended', codec: 'jpeg' },
  '1.2.840.10008.1.2.4.90': { name: 'JPEG 2000 lossless', codec: 'j2k' },
  '1.2.840.10008.1.2.4.91': { name: 'JPEG 2000', codec: 'j2k' },
  '1.2.840.10008.1.2.1.99': { name: 'Deflated Explicit VR Little Endian' },
  '1.2.840.10008.1.2.2': { name: 'Explicit VR Big Endian' },
  '1.2.840.10008.1.2.4.57': { name: 'JPEG Lossless' },
  '1.2.840.10008.1.2.4.70': { name: 'JPEG Lossless, first-order prediction' },
  '1.2.840.10008.1.2.4.80': { name: 'JPEG-LS Lossless' },
  '1.2.840.10008.1.2.4.81': { name: 'JPEG-LS Near-Lossless' },
  '1.2.840.10008.1.2.4.110': { name: 'JPEG XL Lossless' },
  '1.2.840.10008.1.2.4.111': { name: 'JPEG XL JPEG Recompression' },
  '1.2.840.10008.1.2.4.112': { name: 'JPEG XL' },
  '1.2.840.10008.1.2.4.201': { name: 'High-Throughput JPEG 2000 Lossless' },
  '1.2.840.10008.1.2.4.202': { name: 'High-Throughput JPEG 2000 Lossless (RPCL)' },
  '1.2.840.10008.1.2.4.203': { name: 'High-Throughput JPEG 2000' },
  '1.2.840.10008.1.2.5': { name: 'RLE Lossless' },
};

/** Where a frame is: tile column and row (0-based), focal plane and optical path. */
export interface TilePosition {
  column: number;
  row: number;
  plane: number;
  path: number;
}

/** One DICOM file of a whole-slide image, as far as the slide view needs it. */
export interface WsiInstance {
  /** ImageType value 3: VOLUME, LABEL, OVERVIEW, THUMBNAIL (or what the file says). */
  flavour: string;
  /** PyramidUID, else SeriesInstanceUID: which images belong to one slide. */
  pyramidKey: string;
  organisation: 'TILED_FULL' | 'TILED_SPARSE';
  transferSyntax: string;
  totalColumns: number;
  totalRows: number;
  tileColumns: number;
  tileRows: number;
  frames: number;
  samples: number;
  photometric: string;
  planar: number;
  bitsAllocated: number;
  /** From SharedFunctionalGroupsSequence › PixelMeasuresSequence › PixelSpacing. */
  mpp: { x: number; y: number } | null;
  focalPlanes: number;
  /** Optical path names, in file order (OpticalPathDescription, else the identifier). */
  opticalPaths: string[];
  /** TILED_SPARSE: each frame's position. TILED_FULL: null (computed). */
  positions: TilePosition[] | null;
  manufacturer: string | null;
  /** ICC Profile (0028,2000) of the first optical path, or of the image. */
  icc: Uint8Array | null;
  /** Frame `k` (0-based), a view into the file where it is one fragment. */
  frame(k: number): Uint8Array;
}

// ── element walk ────────────────────────────────────────────────────────

/** VRs with a 4-byte length after two reserved bytes (explicit VR). */
const LONG_VR = new Set([
  'OB',
  'OD',
  'OF',
  'OL',
  'OV',
  'OW',
  'SQ',
  'SV',
  'UC',
  'UN',
  'UR',
  'UT',
  'UV',
]);
const UNDEFINED = 0xffffffff;

export interface PixelDataLocation {
  /** Offset of the (7FE0,0010) tag: the header is everything before it. */
  headerEnd: number;
  /** Offset of its value. */
  valueStart: number;
  /** Its length, or 0xFFFFFFFF for encapsulated pixel data. */
  length: number;
}

class Walker {
  constructor(
    private readonly b: Uint8Array,
    private readonly dv: DataView,
    private p: number
  ) {}

  get offset(): number {
    return this.p;
  }

  private need(n: number): void {
    if (this.p + n > this.b.length) throw new Error('the file ends inside its header');
  }

  /** Read one element header; returns its tag, VR (explicit only) and value length. */
  element(explicit: boolean): { tag: number; vr: string | null; length: number } {
    this.need(8);
    const group = this.dv.getUint16(this.p, true);
    const elem = this.dv.getUint16(this.p + 2, true);
    const tag = ((group << 16) | elem) >>> 0;
    if (group === 0xfffe || !explicit) {
      const length = this.dv.getUint32(this.p + 4, true);
      this.p += 8;
      return { tag, vr: null, length };
    }
    const vr = String.fromCharCode(this.b[this.p + 4]!, this.b[this.p + 5]!);
    if (LONG_VR.has(vr)) {
      this.need(12);
      const length = this.dv.getUint32(this.p + 8, true);
      this.p += 12;
      return { tag, vr, length };
    }
    const length = this.dv.getUint16(this.p + 6, true);
    this.p += 8;
    return { tag, vr, length };
  }

  skip(n: number): void {
    this.need(n);
    this.p += n;
  }

  /** Skip a value of undefined length: a sequence of items, or (in pixel data) fragments. */
  skipUndefined(explicit: boolean): void {
    for (;;) {
      const it = this.element(explicit);
      if (it.tag === 0xfffee0dd) return;
      if (it.tag !== 0xfffee000)
        throw new Error('a sequence of undefined length holds something that is not an item');
      if (it.length !== UNDEFINED) {
        this.skip(it.length);
        continue;
      }
      // An item of undefined length: its elements, up to the item delimiter.
      for (;;) {
        const el = this.element(explicit);
        if (el.tag === 0xfffee00d) break;
        this.value(el, explicit);
      }
    }
  }

  value(el: { vr: string | null; length: number }, explicit: boolean): void {
    if (el.length !== UNDEFINED) return this.skip(el.length);
    // Undefined-length UN is encoded as Implicit VR Little Endian (PS3.5 6.2.2).
    this.skipUndefined(explicit && el.vr !== 'UN');
  }
}

/** Find the top-level Pixel Data element. `start` is where the data set
 *  begins (after the file meta group); pixel data inside sequences (an icon
 *  image) is skipped with its sequence. */
export function locatePixelData(
  bytes: Uint8Array,
  opts: { explicit: boolean; start?: number }
): PixelDataLocation | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = new Walker(bytes, dv, opts.start ?? dataSetStart(bytes, dv));
  while (w.offset + 8 <= bytes.length) {
    const at = w.offset;
    const el = w.element(opts.explicit);
    if (el.tag === 0x7fe00010) return { headerEnd: at, valueStart: w.offset, length: el.length };
    w.value(el, opts.explicit);
  }
  return null;
}

/** Offset after the file meta group (group 0002, always explicit VR LE). */
function dataSetStart(b: Uint8Array, dv: DataView): number {
  const w = new Walker(b, dv, 132);
  while (w.offset + 8 <= b.length && dv.getUint16(w.offset, true) === 0x0002) {
    w.value(w.element(true), true);
  }
  return w.offset;
}

/** The file meta group's TransferSyntaxUID and MediaStorageSOPClassUID. */
function readFileMeta(b: Uint8Array): { transferSyntax: string; sopClass: string } {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const w = new Walker(b, dv, 132);
  let transferSyntax = '';
  let sopClass = '';
  const text = (n: number) =>
    String.fromCharCode(...b.subarray(w.offset, w.offset + n))
      .replace(/[\0 ]+$/, '')
      .trim();
  while (w.offset + 8 <= b.length && dv.getUint16(w.offset, true) === 0x0002) {
    const el = w.element(true);
    if (el.tag === 0x00020010) transferSyntax = text(el.length);
    if (el.tag === 0x00020002) sopClass = text(el.length);
    w.value(el, true);
  }
  return { transferSyntax, sopClass };
}

/** True for a Part 10 file whose file meta group names the WSI SOP class. */
function isDicomWsiFile(b: Uint8Array): boolean {
  if (
    !(b.length >= 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d)
  )
    return false;
  try {
    return readFileMeta(b).sopClass === WSI_SOP_CLASS;
  } catch {
    return false;
  }
}

// ── header ──────────────────────────────────────────────────────────────

type Ds = Record<string, unknown>;

function first(v: unknown): unknown {
  return Array.isArray(v) ? v[0] : v;
}
function str(v: unknown): string | null {
  const x = first(v);
  if (typeof x === 'number') return String(x);
  return typeof x === 'string' && x.trim() ? x.trim() : null;
}
function num(v: unknown): number | null {
  const s = str(v);
  if (s === null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function item(v: unknown): Ds | null {
  const x = first(v);
  return x && typeof x === 'object' && !(x instanceof ArrayBuffer) && !ArrayBuffer.isView(x)
    ? (x as Ds)
    : null;
}
function bytesOf(v: unknown): Uint8Array | null {
  const x = Array.isArray(v) && v.length === 1 ? v[0] : v;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  return null;
}
/** mm to µm, without the binary rounding noise of 0.0004942 × 1000. */
const mmToUm = (mm: number) => Number((mm * 1000).toPrecision(12));

/** Read the header of one file and index its frames. Throws a plain Error
 *  (the caller adds the file name) when the file is not a readable WSI. */
export function parseDicomWsiInstance(bytes: Uint8Array): WsiInstance {
  const { transferSyntax, sopClass } = readFileMeta(bytes);
  if (sopClass !== WSI_SOP_CLASS) throw new Error('it is not a whole-slide image');
  if (!transferSyntax) throw new Error('its file meta group names no transfer syntax');
  const explicit = transferSyntax !== IMPLICIT_LE;
  const codec = TRANSFER_SYNTAXES[transferSyntax]?.codec;
  // A deflated or big-endian data set cannot be walked; its transfer syntax is refused by name.
  const walkable =
    transferSyntax !== '1.2.840.10008.1.2.1.99' && transferSyntax !== '1.2.840.10008.1.2.2';
  let at: PixelDataLocation | null = null;
  try {
    at = walkable ? locatePixelData(bytes, { explicit }) : null;
  } catch (e) {
    if (codec) throw e;
  }
  if (codec && !at) throw new Error('it holds no pixel data');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerEnd = at?.headerEnd ?? (walkable ? bytes.length : dataSetStart(bytes, dv));
  // dcmjs reads the header only, from a copy that stops at the pixel data.
  const head = bytes.slice(0, headerEnd).buffer;
  const ds = quietly(() => {
    const parsed = dcmjs.data.DicomMessage.readFile(head, {
      ignoreErrors: true,
      untilTag: '7FE00010',
    });
    return dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.dict);
  });

  const imageType = Array.isArray(ds.ImageType)
    ? (ds.ImageType as unknown[]).map((v) => String(v).trim().toUpperCase())
    : [];
  const shared = item(ds.SharedFunctionalGroupsSequence);
  const measures = item(shared?.PixelMeasuresSequence);
  const spacing = Array.isArray(measures?.PixelSpacing)
    ? (measures!.PixelSpacing as unknown[]).map(Number)
    : null;
  const paths = Array.isArray(ds.OpticalPathSequence) ? (ds.OpticalPathSequence as Ds[]) : [];
  const pathIds = paths.map((p, i) => str(p.OpticalPathIdentifier) ?? String(i + 1));
  const organisation =
    str(ds.DimensionOrganizationType) === 'TILED_SPARSE' ? 'TILED_SPARSE' : 'TILED_FULL';
  const frames = num(ds.NumberOfFrames) ?? 1;
  const tileColumns = num(ds.Columns) ?? 0;
  const tileRows = num(ds.Rows) ?? 0;
  const samples = num(ds.SamplesPerPixel) ?? 1;
  const bitsAllocated = num(ds.BitsAllocated) ?? 8;

  const inst: WsiInstance = {
    flavour: imageType[2] ?? 'VOLUME',
    pyramidKey: str(ds.PyramidUID) ?? str(ds.SeriesInstanceUID) ?? '',
    organisation,
    transferSyntax,
    totalColumns: num(ds.TotalPixelMatrixColumns) ?? tileColumns,
    totalRows: num(ds.TotalPixelMatrixRows) ?? tileRows,
    tileColumns,
    tileRows,
    frames,
    samples,
    photometric: str(ds.PhotometricInterpretation) ?? (samples === 1 ? 'MONOCHROME2' : 'RGB'),
    planar: num(ds.PlanarConfiguration) ?? 0,
    bitsAllocated,
    mpp:
      spacing && spacing.length === 2 && spacing.every((v) => Number.isFinite(v) && v > 0)
        ? { x: mmToUm(spacing[1]!), y: mmToUm(spacing[0]!) }
        : null,
    focalPlanes: Math.max(1, num(ds.TotalPixelMatrixFocalPlanes) ?? 1),
    opticalPaths: paths.map(
      (p, i) => str(p.OpticalPathDescription) ?? `Optical path ${pathIds[i]}`
    ),
    positions:
      organisation === 'TILED_SPARSE'
        ? sparsePositions(ds, frames, tileColumns, tileRows, pathIds)
        : null,
    manufacturer: str(ds.Manufacturer),
    icc: bytesOf(item(paths[0])?.ICCProfile) ?? bytesOf(ds.ICCProfile),
    frame: () => {
      throw new Error('it holds no pixel data');
    },
  };
  if (!inst.opticalPaths.length) inst.opticalPaths = ['Optical path 1'];
  if (at && codec) {
    let index: ((k: number) => Uint8Array) | null = null;
    inst.frame = (k) => {
      index ??=
        codec === 'native'
          ? nativeFrames(bytes, at, inst)
          : encapsulatedFrames(bytes, at, ds, frames);
      return index(k);
    };
  }
  return inst;
}

/** 0-based tile positions of TILED_SPARSE frames (Plane Position (Slide) is 1-based pixels). */
function sparsePositions(
  ds: Ds,
  frames: number,
  tw: number,
  th: number,
  pathIds: string[]
): TilePosition[] {
  const perFrame = Array.isArray(ds.PerFrameFunctionalGroupsSequence)
    ? (ds.PerFrameFunctionalGroupsSequence as Ds[])
    : [];
  if (perFrame.length !== frames)
    throw new Error('it is TILED_SPARSE but does not give the position of every frame');
  const raw = perFrame.map((f) => {
    const pos = item(f.PlanePositionSlideSequence);
    const col = num(pos?.ColumnPositionInTotalImagePixelMatrix);
    const row = num(pos?.RowPositionInTotalImagePixelMatrix);
    if (col === null || row === null) throw new Error('a TILED_SPARSE frame has no position');
    const z = num(pos?.ZOffsetInSlideCoordinateSystem) ?? 0;
    const path = str(item(f.OpticalPathIdentificationSequence)?.OpticalPathIdentifier);
    return { col, row, z, path };
  });
  const zs = [...new Set(raw.map((r) => r.z))].sort((a, b) => a - b);
  return raw.map((r) => ({
    column: Math.floor((r.col - 1) / tw),
    row: Math.floor((r.row - 1) / th),
    plane: zs.indexOf(r.z),
    path: r.path === null ? 0 : Math.max(0, pathIds.indexOf(r.path)),
  }));
}

/** TILED_FULL frame order: along each row of tiles, then down, then focal planes, then optical paths. */
export function tiledFullPosition(
  k: number,
  grid: { columns: number; rows: number; focalPlanes: number; opticalPaths: number }
): TilePosition {
  const perPlane = grid.columns * grid.rows;
  const inPlane = k % perPlane;
  return {
    column: inPlane % grid.columns,
    row: Math.floor(inPlane / grid.columns),
    plane: Math.floor(k / perPlane) % grid.focalPlanes,
    path: Math.floor(k / (perPlane * grid.focalPlanes)),
  };
}

function nativeFrames(
  bytes: Uint8Array,
  at: PixelDataLocation,
  inst: WsiInstance
): (k: number) => Uint8Array {
  const size = inst.tileColumns * inst.tileRows * inst.samples * (inst.bitsAllocated / 8);
  if (at.length === UNDEFINED || at.valueStart + size * inst.frames > bytes.length) {
    throw new Error('its pixel data is shorter than its frames');
  }
  return (k) => bytes.subarray(at.valueStart + k * size, at.valueStart + (k + 1) * size);
}

/** Frames of encapsulated pixel data: by the Extended Offset Table, the Basic
 *  Offset Table, one fragment per frame, or the start markers of the codestreams. */
function encapsulatedFrames(
  bytes: Uint8Array,
  at: PixelDataLocation,
  ds: Ds,
  frames: number
): (k: number) => Uint8Array {
  if (at.length !== UNDEFINED) throw new Error('its compressed pixel data is not encapsulated');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = new Walker(bytes, dv, at.valueStart);
  const botItem = w.element(false);
  if (botItem.tag !== 0xfffee000) throw new Error('its compressed pixel data has no offset table');
  const bot: number[] = [];
  for (let i = 0; i + 4 <= botItem.length; i += 4) bot.push(dv.getUint32(w.offset + i, true));
  w.skip(botItem.length);
  const base = w.offset;
  const fragments: { start: number; length: number; rel: number }[] = [];
  while (w.offset + 8 <= bytes.length) {
    const rel = w.offset - base;
    const it = w.element(false);
    if (it.tag === 0xfffee0dd) break;
    if (it.tag !== 0xfffee000 || it.length === UNDEFINED)
      throw new Error('its compressed pixel data is damaged');
    fragments.push({ start: w.offset, length: it.length, rel });
    w.skip(it.length);
  }
  const join = (list: typeof fragments): Uint8Array => {
    if (list.length === 1) return bytes.subarray(list[0]!.start, list[0]!.start + list[0]!.length);
    const out = new Uint8Array(list.reduce((n, f) => n + f.length, 0));
    let p = 0;
    for (const f of list) {
      out.set(bytes.subarray(f.start, f.start + f.length), p);
      p += f.length;
    }
    return out;
  };

  const eot = bytesOf(ds.ExtendedOffsetTable);
  const eotLengths = bytesOf(ds.ExtendedOffsetTableLengths);
  if (eot && eotLengths && eot.length === frames * 8 && eotLengths.length === frames * 8) {
    const o = new DataView(eot.buffer, eot.byteOffset, eot.byteLength);
    const l = new DataView(eotLengths.buffer, eotLengths.byteOffset, eotLengths.byteLength);
    return (k) => {
      const start = base + Number(o.getBigUint64(k * 8, true)) + 8;
      return bytes.subarray(start, start + Number(l.getBigUint64(k * 8, true)));
    };
  }
  let groups: (typeof fragments)[];
  if (bot.length === frames && frames > 1) {
    groups = bot.map((from, k) =>
      fragments.filter((f) => f.rel >= from && (k + 1 >= bot.length || f.rel < bot[k + 1]!))
    );
  } else if (fragments.length === frames) {
    groups = fragments.map((f) => [f]);
  } else if (frames === 1) {
    groups = [fragments];
  } else {
    // Frames split over several fragments without an offset table: a new
    // frame starts with a JPEG SOI or a JPEG 2000 SOC marker.
    groups = [];
    for (const f of fragments) {
      const b0 = bytes[f.start];
      const b1 = bytes[f.start + 1];
      const starts = b0 === 0xff && (b1 === 0xd8 || b1 === 0x4f);
      if (starts || groups.length === 0) groups.push([f]);
      else groups[groups.length - 1]!.push(f);
    }
  }
  if (groups.length !== frames || groups.some((g) => g.length === 0)) {
    throw new Error(`its pixel data holds ${groups.length} frames, the header says ${frames}`);
  }
  return (k) => join(groups[k]!);
}

// ── pyramid ─────────────────────────────────────────────────────────────

export interface WsiPyramid {
  /** Largest first. */
  levels: WsiInstance[];
  /** Level-0 pixels per level pixel, along x. */
  downsamples: number[];
  /** Images not used as levels, by ImageType value 3. */
  skipped: Record<string, number>;
  /** Optical paths of the base level, across its files. */
  opticalPaths: string[];
}

/** The pyramid of the VOLUME images of one slide. */
export function wsiPyramid(instances: WsiInstance[]): WsiPyramid {
  const skipped: Record<string, number> = {};
  const volumes: WsiInstance[] = [];
  for (const inst of instances) {
    if (inst.flavour === 'VOLUME') volumes.push(inst);
    else skipped[inst.flavour] = (skipped[inst.flavour] ?? 0) + 1;
  }
  if (volumes.length === 0) {
    throw new SlideFormatError(
      'The DICOM files hold no pyramid level of a slide, only label, overview or thumbnail images. ' +
        'Choose the files of the slide itself (ImageType VOLUME), all levels of one series.'
    );
  }
  const slides = new Set(volumes.map((v) => v.pyramidKey));
  if (slides.size > 1) {
    throw new SlideFormatError(
      `The selection holds ${slides.size} slides (DICOM series). Open one slide at a time: choose the files or the folder of one series.`
    );
  }
  const bySize = new Map<string, WsiInstance[]>();
  for (const v of volumes) {
    const key = `${v.totalColumns}x${v.totalRows}`;
    bySize.set(key, [...(bySize.get(key) ?? []), v]);
  }
  const sized = [...bySize.values()].sort((a, b) => b[0]!.totalColumns - a[0]!.totalColumns);
  const base = sized[0]![0]!;
  // Levels keep the base's aspect ratio: the height a level's downsample
  // gives, within a pixel (sizes are rounded) or 1 %.
  const levels = sized
    .map((g) => g[0]!)
    .filter((l) => {
      const expected = base.totalRows / (base.totalColumns / l.totalColumns);
      return Math.abs(expected - l.totalRows) <= Math.max(1, 0.01 * l.totalRows);
    });
  // Optical paths stored in files of their own (one file per path and level).
  const perFile = [...new Set(sized[0]!.map((f) => f.opticalPaths[0]!))];
  const opticalPaths = perFile.length > 1 ? perFile : base.opticalPaths;
  return {
    levels,
    downsamples: levels.map((l) => base.totalColumns / l.totalColumns),
    skipped,
    opticalPaths,
  };
}

// ── loader ──────────────────────────────────────────────────────────────

/** True for "DICM" after the 128-byte preamble. */
const isPart10 = (b: Uint8Array) =>
  b.length >= 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d;

function unsupportedSyntax(filename: string, uid: string): SlideFormatError {
  const name = TRANSFER_SYNTAXES[uid]?.name ?? 'a transfer syntax TAMIAS does not know';
  return new SlideFormatError(
    `${filename} is a DICOM whole-slide image in ${name} (${uid}), which TAMIAS does not decode yet. ` +
      `TAMIAS reads DICOM whole-slide images in JPEG baseline, JPEG 2000 and uncompressed. ` +
      `Convert the slide to OME-TIFF and open that here, for example in QuPath (File > Export > OME-TIFF) or with bioformats2raw and raw2ometiff.`
  );
}

/** Open the DICOM files of one whole-slide image. `bytes` is the file the
 *  user picked (or the largest); `files` the other files of the pick. */
export async function createDicomWsiTileLoader(
  bytes: Uint8Array,
  filename: string,
  files: SlideFile[] = [],
  opts: { decodePool?: TiffDecodePool | null } = {}
): Promise<TileLoader> {
  const pool = opts.decodePool === undefined ? sharedTiffDecodePool() : opts.decodePool;
  const parse = (b: Uint8Array, name: string): WsiInstance => {
    try {
      return parseDicomWsiInstance(b);
    } catch (e) {
      if (e instanceof SlideFormatError) throw e;
      throw new SlideFormatError(
        `${name} is a DICOM whole-slide image that could not be read: ${(e as Error).message}.`
      );
    }
  };
  const instances = [parse(bytes, filename)];
  for (const f of files) {
    if (isPart10(f.bytes) && isDicomWsiFile(f.bytes))
      instances.push(parse(f.bytes, f.path.slice(f.path.lastIndexOf('/') + 1)));
  }
  const pyramid = wsiPyramid(instances);
  for (const l of pyramid.levels) {
    if (!TRANSFER_SYNTAXES[l.transferSyntax]?.codec)
      throw unsupportedSyntax(filename, l.transferSyntax);
    if (l.bitsAllocated !== 8 || (l.samples !== 1 && l.samples !== 3)) {
      throw new SlideFormatError(
        `${filename} is a DICOM whole-slide image with ${l.samples} samples of ${l.bitsAllocated} bits per pixel. ` +
          `TAMIAS reads 8-bit greyscale and colour DICOM whole-slide images.`
      );
    }
    if (l.tileColumns <= 0 || l.tileRows <= 0 || l.totalColumns <= 0 || l.totalRows <= 0) {
      throw new SlideFormatError(
        `${filename} is a DICOM whole-slide image without a valid image size.`
      );
    }
  }
  const base = pyramid.levels[0]!;
  const mpp = base.mpp ?? scaledMpp(pyramid);
  const colour = base.icc ? slideColourProfile(base.icc) : null;

  const mosaicLevels: MosaicLevel[] = pyramid.levels.map((lvl, li) => ({
    width: lvl.totalColumns,
    height: lvl.totalRows,
    downsample: pyramid.downsamples[li]!,
    pieces: piecesOf(lvl, li, pool),
  }));
  const mosaic = createMosaic(mosaicLevels);

  const channels: SlideChannels | undefined =
    pyramid.opticalPaths.length > 1 ? { names: pyramid.opticalPaths, shown: [0] } : undefined;
  const focalPlanes: SlideFocalPlanes | undefined =
    base.focalPlanes > 1 ? { count: base.focalPlanes, shown: 0 } : undefined;
  const meta: SlideMetadata = {
    width: base.totalColumns,
    height: base.totalRows,
    mppX: mpp?.x ?? null,
    mppY: mpp?.y ?? null,
    ...mosaic.levelMeta(),
    sourceName: filename,
    ...(base.manufacturer ? { vendor: base.manufacturer } : {}),
    ...(colour ? { colourProfile: colour.info } : {}),
    ...(channels ? { channels } : {}),
    ...(focalPlanes ? { focalPlanes } : {}),
  };

  // Label, overview and thumbnail images (A2): listed by ImageType, decoded
  // only when the app asks (the user turned the label and macro switch on).
  const extraKinds: Record<string, AssociatedImageKind> = { LABEL: 'label', OVERVIEW: 'overview', THUMBNAIL: 'thumbnail' };
  const extras = new Map<AssociatedImageKind, WsiInstance>();
  for (const inst of instances) {
    const kind = extraKinds[inst.flavour];
    if (kind && !extras.has(kind)) extras.set(kind, inst);
  }
  const associated: SlideAssociatedImages | undefined =
    extras.size > 0
      ? {
          kinds: [...extras.keys()],
          async read(kind, maxSide) {
            const inst = extras.get(kind);
            if (!inst) throw new SlideFormatError(`${filename} has no ${kind} image.`);
            if (!TRANSFER_SYNTAXES[inst.transferSyntax]?.codec || inst.bitsAllocated !== 8) {
              throw new SlideFormatError(`The ${kind} image of ${filename} uses an encoding TAMIAS does not decode.`);
            }
            const m = createMosaic([
              { width: inst.totalColumns, height: inst.totalRows, downsample: 1, pieces: piecesOf(inst, 0, pool) },
            ]);
            const s = Math.min(1, maxSide / Math.max(inst.totalColumns, inst.totalRows));
            const tw = Math.max(1, Math.round(inst.totalColumns * s));
            const th = Math.max(1, Math.round(inst.totalRows * s));
            const tile = await m.readRegion(0, 0, inst.totalColumns, inst.totalRows, tw, th);
            m.clearCache();
            return tile;
          },
        }
      : undefined;

  return {
    meta,
    ...(associated ? { associated } : {}),
    async readRegion(x0, y0, w, h, targetW, targetH, read) {
      if (read?.signal?.aborted) throw abortError();
      const tile = await mosaic.readRegion(x0, y0, w, h, targetW, targetH);
      if (read?.signal?.aborted) throw abortError();
      // The colour profile is for display only (#286).
      if (read?.colourProfile && colour) {
        tile.rgba = new Uint8ClampedArray(await colour.toSrgb(tile.rgba, pool, read.signal));
      }
      return tile;
    },
    dispose() {
      mosaic.clearCache();
    },
  };
}

/** A base level without its own spacing: from a lower level's, scaled. */
function scaledMpp(p: WsiPyramid): { x: number; y: number } | null {
  const i = p.levels.findIndex((l) => l.mpp);
  if (i < 0) return null;
  const l = p.levels[i]!;
  const base = p.levels[0]!;
  return {
    x: Number(((l.mpp!.x * l.totalColumns) / base.totalColumns).toPrecision(12)),
    y: Number(((l.mpp!.y * l.totalRows) / base.totalRows).toPrecision(12)),
  };
}

/** One mosaic piece per frame of the first focal plane and optical path. */
function piecesOf(lvl: WsiInstance, li: number, pool: TiffDecodePool | null): MosaicPiece[] {
  const columns = Math.ceil(lvl.totalColumns / lvl.tileColumns);
  const rows = Math.ceil(lvl.totalRows / lvl.tileRows);
  const grid = {
    columns,
    rows,
    focalPlanes: lvl.focalPlanes,
    opticalPaths: Math.max(1, lvl.opticalPaths.length),
  };
  const pieces: MosaicPiece[] = [];
  const decode = frameDecoder(lvl, pool);
  for (let k = 0; k < lvl.frames; k++) {
    const pos = lvl.positions ? lvl.positions[k]! : tiledFullPosition(k, grid);
    if (pos.plane !== 0 || pos.path !== 0) continue;
    if (!lvl.positions && k >= columns * rows) break;
    const x = pos.column * lvl.tileColumns;
    const y = pos.row * lvl.tileRows;
    if (x >= lvl.totalColumns || y >= lvl.totalRows) continue;
    pieces.push({
      x,
      y,
      w: Math.min(lvl.tileColumns, lvl.totalColumns - x),
      h: Math.min(lvl.tileRows, lvl.totalRows - y),
      srcX: 0,
      srcY: 0,
      image: { key: `${li}:${k}`, decode: () => decode(k) },
    });
  }
  return pieces;
}

/** How the frames of one level become RGBA. */
function frameDecoder(
  lvl: WsiInstance,
  pool: TiffDecodePool | null
): (k: number) => Promise<RgbaImage> {
  const codec = TRANSFER_SYNTAXES[lvl.transferSyntax]!.codec!;
  if (codec === 'native') return async (k) => nativeToRgba(lvl.frame(k), lvl);
  const what = (e: unknown) =>
    new Error(
      `A ${TRANSFER_SYNTAXES[lvl.transferSyntax]!.name} frame of the DICOM whole-slide image could not be decoded: ${(e as Error).message}`
    );
  let options: FrameDecodeOptions | null = null;
  return async (k) => {
    const frame = lvl.frame(k);
    try {
      options ??= codec === 'j2k' ? j2kOptions(frame, lvl.photometric) : {};
      return pool
        ? await pool.decodeImage(codec, frame, options)
        : await decodeFrameImage(codec, frame, options);
    } catch (e) {
      throw what(e);
    }
  };
}

/** JPEG 2000 frames hold RGB, or YCbCr that OpenJPEG converts itself (a
 *  component transform, or subsampled colour). Only full-resolution YCbCr
 *  without a transform is converted here. */
function j2kOptions(frame: Uint8Array, photometric: string): FrameDecodeOptions {
  if (!photometric.startsWith('YBR_FULL')) return {};
  const h = readJ2kHeader(frame);
  return h.mct || h.subsampled || h.components < 3 ? {} : { ycbcr: true };
}

function nativeToRgba(frame: Uint8Array, lvl: WsiInstance): RgbaImage {
  const n = lvl.tileColumns * lvl.tileRows;
  const rgba = new Uint8ClampedArray(n * 4);
  const c = lvl.samples;
  const planar = c === 3 && lvl.planar === 1;
  const invert = lvl.photometric === 'MONOCHROME1';
  const ybr = lvl.photometric === 'YBR_FULL';
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (c === 1) {
      const v = invert ? 255 - frame[i]! : frame[i]!;
      rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
    } else {
      const a = planar ? frame[i]! : frame[i * 3]!;
      const b = planar ? frame[n + i]! : frame[i * 3 + 1]!;
      const d = planar ? frame[2 * n + i]! : frame[i * 3 + 2]!;
      if (ybr) {
        rgba[o] = a + 1.402 * (d - 128);
        rgba[o + 1] = a - 0.344136 * (b - 128) - 0.714136 * (d - 128);
        rgba[o + 2] = a + 1.772 * (b - 128);
      } else {
        rgba[o] = a;
        rgba[o + 1] = b;
        rgba[o + 2] = d;
      }
    }
    rgba[o + 3] = 255;
  }
  return { width: lvl.tileColumns, height: lvl.tileRows, rgba };
}
