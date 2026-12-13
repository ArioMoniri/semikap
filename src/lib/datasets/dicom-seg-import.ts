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
 *      read from the viewer.
 * Dimension Index Values are used only when no frame has a position, and
 * only onto an open series of the same size, with a note that says so. A SEG
 * that cannot be placed is refused with one plain sentence.
 *
 * Whether the SEG belongs to the open series at all is `segReferenceProblem`
 * (seg-reference.ts), checked before this is called.
 */

import * as dcmjsDefault from 'dcmjs';
import {
  reconstructSegVolume,
  segStackGeometry,
  type FramePlane,
  type ImportedMask,
  type SegmentationKind,
  type SegFrame,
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
  /** Set when the frames were placed by Dimension Index Values (no positions in the file). */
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

/** Whether the bytes are a DICOM file whose Modality is SEG (read up to the pixel data only). */
export function isDicomSeg(bytes: Uint8Array): boolean {
  try {
    return parseDicomPart10(bytes).Modality === 'SEG';
  } catch {
    return false;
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

/**
 * Parse a DICOM-SEG to a label mask (label = segment number), with the
 * SegmentLabel of each segment that has one, so scores can name the labels.
 * With `target` (the open series' grid) the mask is on that grid; without,
 * on the SEG's own grid. Throws with one plain sentence when it cannot.
 */
export function readDicomSeg(bytes: Uint8Array, target?: VolumeGeometry): DicomSegReference {
  let ds: Record<string, unknown>;
  let transferSyntax: string;
  try {
    ({ ds, transferSyntax } = parse(bytes));
  } catch (e) {
    throw new Error(`Not a valid DICOM file (${(e as Error).message}).`);
  }
  if (ds.Modality !== 'SEG') {
    throw new Error(`DICOM Modality is "${String(ds.Modality)}", expected "SEG".`);
  }
  const rows = num(ds.Rows);
  const columns = num(ds.Columns);
  const numberOfFrames = num(ds.NumberOfFrames, 1);
  const bitsAllocated = num(ds.BitsAllocated, 1);
  if (!rows || !columns || !numberOfFrames) {
    throw new Error('This DICOM-SEG has no Rows, Columns or Number of Frames.');
  }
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
  const dimIndex: Array<number | undefined> = [];
  for (let i = 0; i < numberOfFrames; i++) {
    const position = nums(fromGroups('PlanePositionSequence', 'ImagePositionPatient', i));
    const orientation = nums(fromGroups('PlaneOrientationSequence', 'ImageOrientationPatient', i)) ?? nums(ds.ImageOrientationPatient);
    planes.push({
      ...(position && position.length >= 3 ? { position: position.slice(0, 3) as Vec3 } : {}),
      ...(orientation ? { orientation } : {}),
    });
    const segId = first(perFrame[i]?.SegmentIdentificationSequence) ?? first(shared?.SegmentIdentificationSequence);
    segments.push(segId ? num(segId.ReferencedSegmentNumber, 1) : 1);
    const div = nums(first(perFrame[i]?.FrameContentSequence)?.DimensionIndexValues);
    dimIndex.push(div ? div[div.length - 1] : undefined);
  }
  const pixelSpacing = nums(fromGroups('PixelMeasuresSequence', 'PixelSpacing', 0)) ?? nums(ds.PixelSpacing);
  const between = num(fromGroups('PixelMeasuresSequence', 'SpacingBetweenSlices', 0), NaN);

  let geometry: VolumeGeometry;
  let z: number[];
  let note: string | undefined;
  if (planes.every((p) => !p.position)) {
    // Last resort: Dimension Index Values, onto an open series of the same size.
    const fitsTarget =
      target &&
      target.dims[0] === columns &&
      target.dims[1] === rows &&
      dimIndex.every((d) => d !== undefined && Number.isInteger(d) && d >= 1 && d <= target.dims[2]);
    if (!fitsTarget) {
      throw new Error('This DICOM-SEG gives no slice positions for its frames, so it cannot be placed on the image.');
    }
    geometry = target;
    z = dimIndex.map((d) => d! - 1);
    note = 'The file has no slice positions, so its frames were placed by their index numbers on the open series.';
  } else {
    const hints = [...(target && parallelSlices(target, planes) ? [target.spacing[2]] : []), ...(between > 0 ? [between] : [])];
    ({ geometry, z } = segStackGeometry(planes, { rows, columns, ...(pixelSpacing ? { pixelSpacing } : {}), stepHints: hints }));
  }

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
  if (!target || geometry === target) {
    return { mask: own.mask, dims: [...geometry.dims] as Vec3, spacing: [...geometry.spacing] as Vec3, segmentNames, ...(note ? { note } : {}) };
  }
  // SEG grid → open series grid, through patient coordinates (nearest neighbour).
  const onTarget = resampleLabelsToGeometry(
    { labels: own.mask, dims: geometry.dims, affineRas: affineRasToLps(geometryToAffine(geometry)) },
    target
  );
  return { mask: Uint8Array.from(onTarget), dims: [...target.dims] as Vec3, spacing: [...target.spacing] as Vec3, segmentNames };
}

/** The open series' slices run along the SEG's frame normal. */
function parallelSlices(target: VolumeGeometry, planes: FramePlane[]): boolean {
  const o = planes.find((p) => p.orientation)?.orientation;
  if (!o) return false;
  const n = [o[1]! * o[5]! - o[2]! * o[4]!, o[2]! * o[3]! - o[0]! * o[5]!, o[0]! * o[4]! - o[1]! * o[3]!];
  const k = target.direction.slice(6, 9);
  const len = Math.hypot(n[0]!, n[1]!, n[2]!) * Math.hypot(k[0]!, k[1]!, k[2]!);
  return len > 0 && Math.abs(Math.abs(n[0]! * k[0]! + n[1]! * k[1]! + n[2]! * k[2]!) / len - 1) < 1e-3;
}

function segmentationKind(ds: Record<string, unknown>, bitsAllocated: number): SegmentationKind {
  const t = typeof ds.SegmentationType === 'string' ? ds.SegmentationType.trim().toUpperCase() : '';
  if (t === 'BINARY' || t === 'FRACTIONAL' || t === 'LABELMAP') {
    if (bitsAllocated === 1 && t !== 'BINARY') throw new Error(`This DICOM-SEG is ${t} with 1 bit per pixel, which is not valid.`);
    if (bitsAllocated === 16 && t !== 'LABELMAP') throw new Error(`This DICOM-SEG is ${t} with 16 bits per pixel, which is not valid.`);
    if (bitsAllocated !== 1 && bitsAllocated !== 8 && bitsAllocated !== 16) {
      throw new Error(`This DICOM-SEG has ${bitsAllocated} bits per pixel, which cannot be read.`);
    }
    return t;
  }
  if (ds.SOPClassUID === LABELMAP_SEG_STORAGE) return 'LABELMAP';
  throw new Error('This DICOM-SEG does not say its Segmentation Type (BINARY, FRACTIONAL or LABELMAP), so its pixels cannot be read.');
}

/** The pixel bytes of all frames, uncompressed. */
function pixels(v: unknown, transferSyntax: string, f: { rows: number; columns: number; frames: number; bitsAllocated: number }): Uint8Array {
  const fragments = frameBuffers(v);
  if (fragments.length === 0) throw new Error('This DICOM-SEG has no pixel data.');
  if (transferSyntax === EXPLICIT_LE || transferSyntax === IMPLICIT_LE) return concat(fragments);
  if (transferSyntax === RLE_LOSSLESS) {
    if (f.bitsAllocated === 1) throw new Error('This DICOM-SEG stores 1-bit pixels RLE-compressed, which cannot be read.');
    if (fragments.length !== f.frames) throw new Error('The compressed frames of this DICOM-SEG do not match its Number of Frames.');
    const bytesPer = f.bitsAllocated / 8;
    const framePixels = f.rows * f.columns;
    const out = new Uint8Array(framePixels * bytesPer * f.frames);
    fragments.forEach((frag, i) => out.set(decodeRleFrame(frag, framePixels, bytesPer), i * framePixels * bytesPer));
    return out;
  }
  throw new Error('This DICOM-SEG is compressed in a way that cannot be read here; save it uncompressed or RLE-compressed.');
}

/**
 * One DICOM RLE Lossless frame (PS3.5 Annex G): a 64-byte header with the
 * segment offsets, then one PackBits segment per byte of a pixel, most
 * significant byte first. Returns little-endian pixels.
 */
function decodeRleFrame(frame: Uint8Array, pixelCount: number, bytesPerPixel: number): Uint8Array {
  if (frame.length < 64) throw new Error('A compressed frame of this DICOM-SEG is cut short.');
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const count = view.getUint32(0, true);
  if (count !== bytesPerPixel) throw new Error('A compressed frame of this DICOM-SEG has an unexpected layout.');
  const out = new Uint8Array(pixelCount * bytesPerPixel);
  for (let s = 0; s < count; s++) {
    const start = view.getUint32(4 + 4 * s, true);
    const end = s + 1 < count ? view.getUint32(8 + 4 * s, true) : frame.length;
    // Segment s holds byte (count - 1 - s) of each little-endian pixel.
    const byte = count - 1 - s;
    let p = start;
    let o = 0;
    while (p < end && o < pixelCount) {
      const n = (frame[p++]! << 24) >> 24;
      if (n >= 0) {
        for (let k = 0; k <= n && o < pixelCount && p < end; k++) out[o++ * bytesPerPixel + byte] = frame[p++]!;
      } else if (n !== -128) {
        const b = frame[p++]!;
        for (let k = 0; k < 1 - n && o < pixelCount; k++) out[o++ * bytesPerPixel + byte] = b;
      }
    }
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
