/**
 * DICOM-SEG reference import (doc §4.4, issue #174).
 *
 * A DICOM Segmentation carries its own geometry: every frame says where it
 * lies (Plane Position and Plane Orientation, per frame or shared) and which
 * segment it holds. The reader:
 *   1. reads the pixels by the file's own rule (Segmentation Type, Bits
 *      Allocated, Maximum Fractional Value; see `reconstructSegVolume`),
 *      uncompressed or RLE Lossless (what OHIF exports);
 *   2. places every frame by its own position, never by frame order, and
 *      builds the SEG's grid from them (`segStackGeometry`); frames left out
 *      (empty slices) are empty;
 *   3. resamples onto the grid of the series open in the viewer, through
 *      patient coordinates, so it lines up voxel for voxel with the masks
 *      read from the viewer. Segmented voxels on frames that match no slice
 *      of that series are left out and counted in the load message; a SEG
 *      with nothing inside the series is refused (`outsideTarget`).
 * A SEG whose frames give no position is refused (Dimension Index Values can
 * count from either end). A SEG that is incomplete, cannot be placed, or
 * whose segments hide one another is refused with one plain sentence; what
 * had to be worked out is said in the load message (`note`).
 *
 * Whether the SEG belongs to the open series at all is `segReferenceProblem`
 * (seg-reference.ts), checked before this is called.
 */

import * as dcmjsDefault from 'dcmjs';
import {
  MAX_SEG_VOXELS,
  TOO_LARGE,
  outsideTarget,
  reconstructSegVolume,
  segStackGeometry,
  type FramePlane,
  type ImportedMask,
  type SegmentationKind,
  type SegFrame,
  type SegOverlap,
} from './dicom-reconstruct';
import { resampleLabelsToGeometry } from '../ohif/bridge-core';
import { parseDicomPart10 } from '../ohif/dicom-json';
import { affineRasToLps, geometryToAffine, type Vec3, type VolumeGeometry } from '../ohif/geometry';

export type { ImportedMask } from './dicom-reconstruct';

interface DcmjsRead {
  data: {
    DicomMessage: { readFile(buffer: ArrayBuffer): { dict: Record<string, unknown>; meta?: Record<string, unknown> } };
    DicomMetaDictionary: { naturalizeDataset(dataset: Record<string, unknown>): Record<string, unknown> };
  };
}
const dcmjs = dcmjsDefault as unknown as DcmjsRead;

const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const IMPLICIT_LE = '1.2.840.10008.1.2';
const RLE_LOSSLESS = '1.2.840.10008.1.2.5';
const LABELMAP_SEG_STORAGE = '1.2.840.10008.5.1.4.1.1.66.7';

export interface DicomSegReference extends ImportedMask {
  spacing: Vec3;
  /** SegmentNumber → SegmentLabel, for the segments that have one. */
  segmentNames: Record<number, string>;
  /** What had to be worked out (slice step, overlaps, unchecked series), for the load message. */
  note?: string;
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(Array.isArray(v) ? v[0] : v);
  return Number.isFinite(n) ? n : fallback;
}

function nums(v: unknown): number[] | undefined {
  const a = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\\') : v === undefined || v === null ? [] : [v];
  const out = a.map((x) => Number(x));
  return out.length > 0 && out.every(Number.isFinite) ? out : undefined;
}

function first(v: unknown): Record<string, unknown> | undefined {
  return asArray(v)[0] as Record<string, unknown> | undefined;
}

const DEFLATE = '1.2.840.10008.1.2.1.99';
const BIG_ENDIAN = '1.2.840.10008.1.2.2';
const INCOMPLETE = 'This DICOM-SEG file is incomplete (its pixel data is cut short); copy or export it again.';
const DAMAGED = 'A compressed frame of this DICOM-SEG is damaged; copy or export it again.';
const UNREADABLE = 'This file could not be read as DICOM (it may be cut short, or not be a DICOM file); copy or export it again.';
const DEFLATED = 'This DICOM file is deflate-compressed, which cannot be read here; save it uncompressed or RLE-compressed.';
const NONE_INSIDE =
  'None of the segmented voxels of this DICOM-SEG lie inside the series open in the viewer, so it cannot be used as its reference. Check that it was made for this series.';
const UNCHECKED = 'This file does not say which series it belongs to; it was placed by its positions. Check it is for this study.';

/** The file's transfer syntax is deflate (its data set cannot be parsed without inflating it). */
function isDeflated(bytes: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 2048)));
  return head.includes(DEFLATE);
}

/**
 * Whether the bytes should go to the DICOM-SEG reader: a DICOM file whose
 * Modality is SEG (read up to the pixel data only), or a deflated file, whose
 * modality cannot be seen and which the reader refuses with a plain sentence.
 */
export function isDicomSeg(bytes: Uint8Array): boolean {
  try {
    return parseDicomPart10(bytes).Modality === 'SEG';
  } catch {
    return isDeflated(bytes);
  }
}

function parse(bytes: Uint8Array): { ds: Record<string, unknown>; transferSyntax: string } {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const parsed = dcmjs.data.DicomMessage.readFile(buf);
  const meta = dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.meta ?? {});
  return {
    ds: dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.dict),
    transferSyntax: typeof meta.TransferSyntaxUID === 'string' ? meta.TransferSyntaxUID : EXPLICIT_LE,
  };
}

/** The series open in the viewer, to say when the SEG could not be matched to it. */
export interface OpenSeriesIds {
  seriesInstanceUID: string;
  frameOfReferenceUID?: string;
}

/**
 * Parse a DICOM-SEG to a label mask (label = segment number), with the
 * SegmentLabel of each segment that has one, so scores can name the labels.
 * With `target` (the open series' grid) the mask is on that grid; without,
 * on the SEG's own grid. Throws with one plain sentence when it cannot.
 * `note` says what had to be worked out (slice step, overlaps, unchecked UIDs).
 */
export function readDicomSeg(bytes: Uint8Array, target?: VolumeGeometry, open?: OpenSeriesIds): DicomSegReference {
  if (isDeflated(bytes)) throw new Error(DEFLATED);
  let ds: Record<string, unknown>;
  let transferSyntax: string;
  try {
    ({ ds, transferSyntax } = parse(bytes));
  } catch {
    throw new Error(UNREADABLE);
  }
  if (ds.Modality !== 'SEG') {
    throw new Error(`DICOM Modality is "${String(ds.Modality)}", expected "SEG".`);
  }
  if (transferSyntax === BIG_ENDIAN) throw new Error('This DICOM-SEG is stored big-endian, which cannot be read here; save it as little endian.');
  const rows = num(ds.Rows);
  const columns = num(ds.Columns);
  const numberOfFrames = num(ds.NumberOfFrames, 1);
  const bitsAllocated = num(ds.BitsAllocated, 1);
  if (!numberOfFrames) throw new Error('This DICOM-SEG has no frames.');
  if (!rows || !columns) throw new Error('This DICOM-SEG does not give its Rows and Columns, so its pixels cannot be read.');
  if (rows * columns * numberOfFrames > MAX_SEG_VOXELS) throw new Error(TOO_LARGE);
  const kind = segmentationKind(ds, bitsAllocated);
  const pixelData = pixels(ds.PixelData, transferSyntax, { rows, columns, frames: numberOfFrames, bitsAllocated });

  const perFrame = asArray(ds.PerFrameFunctionalGroupsSequence) as Array<Record<string, unknown> | undefined>;
  const shared = first(ds.SharedFunctionalGroupsSequence);
  // A frame's own functional group first, then the shared one.
  const fromGroups = (key: string, field: string, i: number) => {
    const own = first(perFrame[i]?.[key])?.[field];
    return own !== undefined ? own : first(shared?.[key])?.[field];
  };
  const planes: FramePlane[] = [];
  const segments: number[] = [];
  for (let i = 0; i < numberOfFrames; i++) {
    const position = nums(fromGroups('PlanePositionSequence', 'ImagePositionPatient', i));
    const orientation = nums(fromGroups('PlaneOrientationSequence', 'ImageOrientationPatient', i)) ?? nums(ds.ImageOrientationPatient);
    const pixelSpacing = nums(fromGroups('PixelMeasuresSequence', 'PixelSpacing', i)) ?? nums(ds.PixelSpacing);
    const between = num(fromGroups('PixelMeasuresSequence', 'SpacingBetweenSlices', i), NaN);
    const segId = first(perFrame[i]?.SegmentIdentificationSequence) ?? first(shared?.SegmentIdentificationSequence);
    const segment = segId ? num(segId.ReferencedSegmentNumber, 1) : 1;
    segments.push(segment);
    planes.push({
      ...(position && position.length >= 3 ? { position: position.slice(0, 3) as Vec3 } : {}),
      ...(orientation ? { orientation } : {}),
      ...(pixelSpacing ? { pixelSpacing } : {}),
      ...(Number.isFinite(between) ? { spacingBetweenSlices: between } : {}),
      segment: kind === 'LABELMAP' ? 0 : segment,
    });
  }
  const thickness = num(fromGroups('PixelMeasuresSequence', 'SliceThickness', 0), NaN);
  const stack = segStackGeometry(planes, {
    rows,
    columns,
    ...(thickness > 0 ? { sliceThickness: thickness } : {}),
    ...(target ? { target } : {}),
  });
  const { geometry, z } = stack;

  const frames: SegFrame[] = segments.map((segment, f) => ({ segment, z: z[f]! }));
  const own = reconstructSegVolume({
    rows,
    columns,
    depth: geometry.dims[2],
    bitsAllocated,
    kind,
    maxFractional: num(ds.MaximumFractionalValue, 255),
    pixelData,
    frames,
  });
  const segmentNames = namesOf(ds);
  const notes = [stack.note, overlapNote(own.mask, own.overlaps, segmentNames), target ? outsideNote(own.mask, geometry, target) : '', uidNote(ds, open)]
    .filter(Boolean)
    .join(' ');
  const out = target
    ? Uint8Array.from(
        // SEG grid → open series grid, through patient coordinates (nearest neighbour).
        resampleLabelsToGeometry({ labels: own.mask, dims: geometry.dims, affineRas: affineRasToLps(geometryToAffine(geometry)) }, target)
      )
    : own.mask;
  const grid = target ?? geometry;
  return { mask: out, dims: [...grid.dims] as Vec3, spacing: [...grid.spacing] as Vec3, segmentNames, ...(notes ? { note: notes } : {}) };
}

function segmentName(n: number, names: Record<number, string>): string {
  return names[n] ? `Segment ${n} (${names[n]})` : `Segment ${n}`;
}

/** One sentence per overlap; refuses when a segment is left with no voxel. */
function overlapNote(mask: Uint8Array, overlaps: SegOverlap[], names: Record<number, string>): string {
  if (overlaps.length === 0) return '';
  const left = new Map<number, number>();
  for (const v of mask) if (v) left.set(v, (left.get(v) ?? 0) + 1);
  const lowerName = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  for (const o of overlaps) {
    if (!left.get(o.lost)) {
      throw new Error(
        `${segmentName(o.lost, names)} lies entirely inside ${lowerName(segmentName(o.kept, names))} in this DICOM-SEG, and a reference holds one label per voxel; save the segments as separate files and score them one at a time.`
      );
    }
  }
  return overlaps
    .map(
      (o) =>
        `${segmentName(o.lost, names)} overlaps ${lowerName(segmentName(o.kept, names))} in ${o.voxels.toLocaleString('en')} voxel${o.voxels === 1 ? '' : 's'}; segment ${o.kept} is kept there.`
    )
    .join(' ');
}

/**
 * Frames that match no slice of the open series: refused when nothing of the
 * SEG lies inside it (an empty reference would be scored without a word),
 * else what was left out, for the load message.
 */
function outsideNote(mask: Uint8Array, own: VolumeGeometry, target: VolumeGeometry): string {
  const out = outsideTarget(mask, own, target);
  if (out.voxels === 0) return '';
  if (out.voxels === out.total) throw new Error(NONE_INSIDE);
  const voxels = `${out.voxels.toLocaleString('en')} segmented voxel${out.voxels === 1 ? '' : 's'}`;
  const slices = out.slices ? `; ${out.slices} of its slices lie${out.slices === 1 ? 's' : ''} wholly outside it` : '';
  return `${voxels} of this DICOM-SEG ${out.voxels === 1 ? 'lies' : 'lie'} outside the series open in the viewer and ${out.voxels === 1 ? 'was' : 'were'} left out${slices}.`;
}

/** Said when neither the referenced series nor the frame of reference could be matched to the open series. */
function uidNote(ds: Record<string, unknown>, open: OpenSeriesIds | undefined): string {
  if (!open) return '';
  const series = asArray(ds.ReferencedSeriesSequence).some((it) => {
    const u = (it as { SeriesInstanceUID?: unknown } | undefined)?.SeriesInstanceUID;
    return typeof u === 'string' && u.length > 0;
  });
  const frame = typeof ds.FrameOfReferenceUID === 'string' && ds.FrameOfReferenceUID.length > 0;
  return series || (frame && open.frameOfReferenceUID) ? '' : UNCHECKED;
}

function segmentationKind(ds: Record<string, unknown>, bitsAllocated: number): SegmentationKind {
  const t = typeof ds.SegmentationType === 'string' ? ds.SegmentationType.trim().toUpperCase() : '';
  if (t === 'BINARY' || t === 'FRACTIONAL' || t === 'LABELMAP') {
    if (bitsAllocated === 1 && t !== 'BINARY') throw new Error(`This DICOM-SEG is ${t} with 1 bit per pixel, which is not valid.`);
    if (bitsAllocated === 16 && t !== 'LABELMAP') throw new Error(`This DICOM-SEG is ${t} with 16 bits per pixel, which is not valid.`);
    if (bitsAllocated !== 1 && bitsAllocated !== 8 && bitsAllocated !== 16) {
      throw new Error(`This DICOM-SEG has ${bitsAllocated} bits per pixel; only 1, 8 and 16 can be read.`);
    }
    return t;
  }
  if (ds.SOPClassUID === LABELMAP_SEG_STORAGE) return 'LABELMAP';
  throw new Error('This DICOM-SEG does not say its Segmentation Type (BINARY, FRACTIONAL or LABELMAP), so its pixels cannot be read.');
}

/** The pixel bytes of all frames, uncompressed; refused when the file holds fewer than the frames need. */
function pixels(v: unknown, transferSyntax: string, f: { rows: number; columns: number; frames: number; bitsAllocated: number }): Uint8Array {
  const fragments = frameBuffers(v);
  if (fragments.length === 0) throw new Error(INCOMPLETE);
  const framePixels = f.rows * f.columns;
  if (transferSyntax === EXPLICIT_LE || transferSyntax === IMPLICIT_LE) {
    const data = concat(fragments);
    if (data.length < Math.ceil((framePixels * f.frames * f.bitsAllocated) / 8)) throw new Error(INCOMPLETE);
    return data;
  }
  if (transferSyntax === RLE_LOSSLESS) {
    if (f.bitsAllocated === 1) {
      throw new Error('This DICOM-SEG stores 1-bit pixels RLE-compressed, which cannot be read here; save it uncompressed.');
    }
    if (fragments.length < f.frames) throw new Error(INCOMPLETE);
    if (fragments.length > f.frames) throw new Error(DAMAGED);
    const bytesPer = f.bitsAllocated / 8;
    const out = new Uint8Array(framePixels * bytesPer * f.frames);
    fragments.forEach((frag, i) => out.set(decodeRleFrame(frag, framePixels, bytesPer), i * framePixels * bytesPer));
    return out;
  }
  throw new Error('This DICOM-SEG is compressed in a way that cannot be read here; save it uncompressed or RLE-compressed.');
}

/**
 * One DICOM RLE Lossless frame (PS3.5 Annex G): a 64-byte header with the
 * segment offsets, then one PackBits segment per byte of a pixel, most
 * significant byte first. Every segment must lie inside the frame and give
 * exactly one byte per pixel. Returns little-endian pixels.
 */
function decodeRleFrame(frame: Uint8Array, pixelCount: number, bytesPerPixel: number): Uint8Array {
  if (frame.length <= 64) throw new Error(INCOMPLETE);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const count = view.getUint32(0, true);
  if (count !== bytesPerPixel) throw new Error(DAMAGED);
  const out = new Uint8Array(pixelCount * bytesPerPixel);
  for (let s = 0; s < count; s++) {
    const start = view.getUint32(4 + 4 * s, true);
    const end = s + 1 < count ? view.getUint32(8 + 4 * s, true) : frame.length;
    if (start < 64 || start >= end || end > frame.length) throw new Error(DAMAGED);
    // Segment s holds byte (count - 1 - s) of each little-endian pixel.
    const byte = count - 1 - s;
    let p = start;
    let o = 0;
    while (p < end && o < pixelCount) {
      const n = (frame[p++]! << 24) >> 24;
      if (n >= 0) {
        if (p + n + 1 > end) throw new Error(INCOMPLETE);
        for (let k = 0; k <= n && o < pixelCount; k++) out[o++ * bytesPerPixel + byte] = frame[p++]!;
      } else if (n !== -128) {
        if (p >= end) throw new Error(INCOMPLETE);
        const b = frame[p++]!;
        for (let k = 0; k < 1 - n && o < pixelCount; k++) out[o++ * bytesPerPixel + byte] = b;
      }
    }
    if (o < pixelCount) throw new Error(INCOMPLETE);
  }
  return out;
}

function frameBuffers(v: unknown): Uint8Array[] {
  const one = (x: unknown): Uint8Array | null =>
    x instanceof Uint8Array
      ? x
      : x instanceof ArrayBuffer
        ? new Uint8Array(x)
        : ArrayBuffer.isView(x)
          ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength)
          : null;
  const single = one(v);
  if (single) return [single];
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (Array.isArray(x) ? concat(x.map(one).filter((y): y is Uint8Array => !!y)) : one(x)))
    .filter((x): x is Uint8Array => !!x && x.length > 0);
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** SegmentNumber → SegmentLabel from the SegmentSequence; unlabelled segments are left out. */
function namesOf(ds: Record<string, unknown>): Record<number, string> {
  const out: Record<number, string> = {};
  for (const item of asArray(ds.SegmentSequence)) {
    const seg = item as Record<string, unknown> | undefined;
    const n = num(seg?.SegmentNumber);
    const label = typeof seg?.SegmentLabel === 'string' ? seg.SegmentLabel.trim() : '';
    if (n > 0 && label) out[n] = label;
  }
  return out;
}

function asArray(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (v === undefined || v === null) return [];
  return [v];
}
