#!/usr/bin/env node
/**
 * Check a DICOM-SEG file against the attributes PS3.3 requires of the
 * Segmentation IOD (A.51) and the Label Map Segmentation IOD (A.51.x), and
 * count the voxels of each segment, read independently of the app's own
 * reader (#156). Uses dcmjs only, so it runs offline wherever `npm ci` ran.
 *
 * Usage: node scripts/check-dicom-seg.mjs <file.dcm> [...]
 * Prints one JSON line per file; exits 1 when a file has a problem.
 *
 * What it checks (type 1 attributes, and how they must agree):
 *   - SOP Class is Segmentation Storage (66.4) or Label Map Segmentation
 *     Storage (66.7), the file meta agrees, Modality is SEG;
 *   - Segmentation Type BINARY with 1-bit pixels, or LABELMAP with 8 or 16
 *     bits; Samples per Pixel 1; MONOCHROME2;
 *   - every segment has a number, label, algorithm type and both property
 *     codes; segment numbers are unique;
 *   - one Per-frame Functional Groups item per frame, each with a position
 *     and Dimension Index Values; a BINARY frame names an existing segment;
 *   - shared pixel measures (spacing, thickness) and orientation;
 *   - Frame of Reference, Referenced Series, Dimension Organization;
 *   - the pixel data has exactly the bytes the frames need (uncompressed).
 * Not checked: anything a particular PACS adds.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import dcmjs from 'dcmjs';

export const BINARY = '1.2.840.10008.5.1.4.1.1.66.4';
export const LABELMAP = '1.2.840.10008.5.1.4.1.1.66.7';
const RLE = '1.2.840.10008.1.2.5';

const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const first = (v) => arr(v)[0];
const present = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);

/**
 * @param {Uint8Array} bytes a Part-10 file
 * @returns {{ problems: string[], type: 'binary' | 'labelmap' | null, frames: number, rows: number, columns: number, transferSyntax: string, segments: Record<string, { label: string, voxels: number | null }> }}
 */
export function checkDicomSeg(bytes) {
  const problems = [];
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const file = dcmjs.data.DicomMessage.readFile(buf);
  const meta = dcmjs.data.DicomMetaDictionary.naturalizeDataset(file.meta);
  const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(file.dict);
  const need = (name, v = ds[name]) => {
    if (!present(v)) problems.push(`${name} is missing`);
    return v;
  };

  const sop = need('SOPClassUID');
  const type = sop === BINARY ? 'binary' : sop === LABELMAP ? 'labelmap' : null;
  if (!type) problems.push(`SOPClassUID ${sop} is not a segmentation`);
  if (meta.MediaStorageSOPClassUID !== sop) problems.push('MediaStorageSOPClassUID does not match SOPClassUID');
  if (meta.MediaStorageSOPInstanceUID !== ds.SOPInstanceUID) problems.push('MediaStorageSOPInstanceUID does not match SOPInstanceUID');
  for (const n of ['SOPInstanceUID', 'StudyInstanceUID', 'SeriesInstanceUID', 'FrameOfReferenceUID', 'ContentLabel', 'InstanceNumber', 'SeriesNumber'])
    need(n);
  if (ds.Modality !== 'SEG') problems.push(`Modality is ${ds.Modality}, not SEG`);
  const segType = need('SegmentationType');
  const bits = Number(need('BitsAllocated'));
  if (type === 'binary') {
    if (segType !== 'BINARY') problems.push(`SegmentationType is ${segType}, not BINARY`);
    if (bits !== 1 || Number(ds.BitsStored) !== 1 || Number(ds.HighBit) !== 0) problems.push('a BINARY SEG must have 1-bit pixels (BitsAllocated, BitsStored 1, HighBit 0)');
  }
  if (type === 'labelmap') {
    if (segType !== 'LABELMAP') problems.push(`SegmentationType is ${segType}, not LABELMAP`);
    if (bits !== 8 && bits !== 16) problems.push('a LABELMAP SEG must have 8 or 16-bit pixels');
  }
  if (Number(ds.SamplesPerPixel) !== 1) problems.push('SamplesPerPixel must be 1');
  if (ds.PhotometricInterpretation !== 'MONOCHROME2' && !(type === 'labelmap' && ds.PhotometricInterpretation === 'PALETTE COLOR'))
    problems.push(`PhotometricInterpretation ${ds.PhotometricInterpretation} is not allowed`);
  const rows = Number(need('Rows'));
  const columns = Number(need('Columns'));
  const frames = Number(need('NumberOfFrames'));

  const segments = {};
  for (const s of arr(need('SegmentSequence'))) {
    const n = String(s.SegmentNumber ?? '');
    if (!n) problems.push('a segment has no SegmentNumber');
    if (n in segments) problems.push(`segment number ${n} appears twice`);
    for (const k of ['SegmentLabel', 'SegmentAlgorithmType', 'SegmentedPropertyCategoryCodeSequence', 'SegmentedPropertyTypeCodeSequence'])
      if (!present(s[k])) problems.push(`segment ${n} has no ${k}`);
    if (s.SegmentAlgorithmType && s.SegmentAlgorithmType !== 'MANUAL' && !present(s.SegmentAlgorithmName)) problems.push(`segment ${n} is ${s.SegmentAlgorithmType} but names no algorithm`);
    segments[n] = { label: String(s.SegmentLabel ?? ''), voxels: null };
  }

  const shared = first(need('SharedFunctionalGroupsSequence')) ?? {};
  const perFrame = arr(need('PerFrameFunctionalGroupsSequence'));
  if (perFrame.length !== frames) problems.push(`${perFrame.length} per-frame items for ${frames} frames`);
  const pm = first(shared.PixelMeasuresSequence) ?? first(perFrame[0]?.PixelMeasuresSequence);
  if (!present(pm?.PixelSpacing)) problems.push('no PixelSpacing in the pixel measures');
  if (!present(pm?.SliceThickness)) problems.push('no SliceThickness in the pixel measures');
  if (!present(first(shared.PlaneOrientationSequence)?.ImageOrientationPatient) && !present(first(perFrame[0]?.PlaneOrientationSequence)?.ImageOrientationPatient))
    problems.push('no ImageOrientationPatient');
  const frameSegment = perFrame.map((f, i) => {
    if (!present(first(f.PlanePositionSequence)?.ImagePositionPatient)) problems.push(`frame ${i + 1} has no ImagePositionPatient`);
    if (!present(first(f.FrameContentSequence)?.DimensionIndexValues)) problems.push(`frame ${i + 1} has no DimensionIndexValues`);
    const ref = first(f.SegmentIdentificationSequence)?.ReferencedSegmentNumber;
    if (type === 'binary') {
      if (!present(ref)) problems.push(`frame ${i + 1} names no segment`);
      else if (!(String(ref) in segments)) problems.push(`frame ${i + 1} names segment ${ref}, which is not in the SegmentSequence`);
    }
    return String(ref ?? '');
  });
  if (!present(first(ds.ReferencedSeriesSequence)?.SeriesInstanceUID)) problems.push('no ReferencedSeriesSequence');
  if (!present(first(ds.DimensionOrganizationSequence)?.DimensionOrganizationUID)) problems.push('no DimensionOrganizationSequence');
  if (!present(ds.DimensionIndexSequence)) problems.push('no DimensionIndexSequence');

  // Voxels per segment, from the pixel data (uncompressed only).
  const transferSyntax = String(meta.TransferSyntaxUID ?? '');
  const pixel = first(ds.PixelData);
  if (!pixel) problems.push('no PixelData');
  else if (transferSyntax !== RLE) {
    const px = new Uint8Array(pixel);
    const perFramePx = rows * columns;
    const want = type === 'binary' ? Math.ceil((perFramePx * frames) / 8) : (perFramePx * frames * bits) / 8;
    if (px.length < want || px.length > want + 1) problems.push(`PixelData has ${px.length} bytes, the frames need ${want}`);
    for (const n of Object.keys(segments)) segments[n].voxels = 0;
    if (type === 'binary') {
      for (let f = 0; f < frames; f++) {
        const s = segments[frameSegment[f]];
        if (!s) continue;
        for (let p = 0; p < perFramePx; p++) {
          const bit = f * perFramePx + p;
          if ((px[bit >> 3] >> (bit & 7)) & 1) s.voxels++;
        }
      }
    } else if (type === 'labelmap') {
      const view = bits === 16 ? new Uint16Array(px.buffer, px.byteOffset, (perFramePx * frames)) : px;
      for (let i = 0; i < perFramePx * frames; i++) {
        const s = view[i] ? segments[String(view[i])] : undefined;
        if (s) s.voxels++;
      }
    }
  }
  return { problems, type, frames, rows, columns, transferSyntax, segments };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let bad = 0;
  for (const path of process.argv.slice(2)) {
    const out = checkDicomSeg(new Uint8Array(readFileSync(path)));
    if (out.problems.length) bad++;
    console.log(JSON.stringify(out));
  }
  process.exit(bad ? 1 : 0);
}
