/**
 * DICOM-SEG bytes from the dataset OHIF's `generateSegmentation` command
 * builds (@cornerstonejs/adapters: a naturalized dcmjs dataset that
 * references the source series). OHIF's own download command names the file
 * after the segmentation label and saves it from inside the viewer; TAMIAS
 * writes the Part-10 file itself so it can name and save it like its other
 * exports.
 */
import * as dcmjsNs from 'dcmjs';
import { randomUid } from './uids';

interface DcmjsWriter {
  data: {
    DicomMetaDictionary: { denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown> };
    DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
  };
}
const dcmjs = dcmjsNs as unknown as DcmjsWriter;

const EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const IMPLEMENTATION_CLASS_UID = '2.25.80302813137786398554742050926734630921';

function transferSyntax(meta: unknown): string {
  const ts = (meta as { TransferSyntaxUID?: unknown } | undefined)?.TransferSyntaxUID;
  const v = typeof ts === 'object' && ts && 'Value' in ts ? (ts as { Value?: unknown[] }).Value?.[0] : ts;
  return typeof v === 'string' && v ? v : EXPLICIT_VR_LE;
}

/**
 * Give the SEG's own UIDs (SOP Instance, Series, Dimension Organization) new
 * values from `uid`. dcmjs, which builds the dataset inside the viewer,
 * makes them with `DicomMetaDictionary.uid()`, whose `2.25.` integers are
 * usually above 2^128 and so invalid (PS3.5 B.2). The Dimension Organization
 * UID appears in several items; each old value maps to one new value, so they
 * still agree. UIDs the SEG refers to (study, frame of reference, referenced
 * series and instances) are left alone.
 */
function renewOwnUids(attrs: Record<string, unknown>, uid: () => string): void {
  attrs.SOPInstanceUID = uid();
  attrs.SeriesInstanceUID = uid();
  const dimensionUids = new Map<string, string>();
  for (const seqName of ['DimensionOrganizationSequence', 'DimensionIndexSequence']) {
    const seq = attrs[seqName];
    const items = Array.isArray(seq) ? seq : seq && typeof seq === 'object' ? [seq] : [];
    for (const item of items as Array<Record<string, unknown>>) {
      if (!('DimensionOrganizationUID' in item)) continue;
      const old = String(item.DimensionOrganizationUID ?? '');
      const next = dimensionUids.get(old) ?? uid();
      dimensionUids.set(old, next);
      item.DimensionOrganizationUID = next;
    }
  }
}

const asItems = (v: unknown): Array<Record<string, unknown>> =>
  (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []) as Array<Record<string, unknown>>;
const IMAGE_POSITION_TAG = '00200032';
/** An AT value as 8 hex digits: dcmjs gives a number (0x00200032) or a string ("00200032", "(0020,0032)"). */
const tagOf = (v: unknown): string => {
  const x = Array.isArray(v) ? v[0] : v;
  if (typeof x === 'number') return x.toString(16).padStart(8, '0').toUpperCase();
  return String(x ?? '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
};

/**
 * Give a LABELMAP SEG the dimension data PS3.3 requires and readers need
 * (highdicom refuses the file without it). The viewer writes the BINARY
 * dimensions (segment number, then position) and no Frame Content: a label
 * map frame holds every segment, so its one dimension is the position. Each
 * frame gets Dimension Index Values: the rank of its position along the
 * slice normal, 1 for the first.
 */
export function fixLabelmapDimensions(attrs: Record<string, unknown>): void {
  if (attrs.SegmentationType !== 'LABELMAP') return;
  const dims = asItems(attrs.DimensionIndexSequence).filter((d) => tagOf(d.DimensionIndexPointer) === IMAGE_POSITION_TAG);
  if (dims.length === 0) return;
  attrs.DimensionIndexSequence = dims.slice(0, 1);
  const frames = asItems(attrs.PerFrameFunctionalGroupsSequence);
  const shared = asItems(attrs.SharedFunctionalGroupsSequence)[0];
  const orientationOf = (f: Record<string, unknown>): number[] | undefined => {
    const o = asItems(f.PlaneOrientationSequence)[0]?.ImageOrientationPatient ?? asItems(shared?.PlaneOrientationSequence)[0]?.ImageOrientationPatient;
    return Array.isArray(o) && o.length === 6 ? o.map(Number) : undefined;
  };
  const positionOf = (f: Record<string, unknown>): number[] | undefined => {
    const p = asItems(f.PlanePositionSequence)[0]?.ImagePositionPatient;
    return Array.isArray(p) && p.length === 3 ? p.map(Number) : undefined;
  };
  const o = frames.map(orientationOf).find(Boolean);
  if (!o) return;
  const n = [o[1]! * o[5]! - o[2]! * o[4]!, o[2]! * o[3]! - o[0]! * o[5]!, o[0]! * o[4]! - o[1]! * o[3]!];
  const along = frames.map((f) => {
    const p = positionOf(f);
    return p ? p[0]! * n[0]! + p[1]! * n[1]! + p[2]! * n[2]! : NaN;
  });
  if (along.some((x) => !Number.isFinite(x))) return;
  // Distinct positions, to 1 µm, in order along the normal.
  const key = (x: number) => Math.round(x * 1000);
  const ranks = new Map([...new Set(along.map(key))].sort((a, b) => a - b).map((k, i) => [k, i + 1]));
  frames.forEach((f, i) => {
    const content = asItems(f.FrameContentSequence)[0] ?? {};
    f.FrameContentSequence = [{ ...content, DimensionIndexValues: [ranks.get(key(along[i]!))!] }];
  });
  attrs.PerFrameFunctionalGroupsSequence = frames;
}

/**
 * Write a naturalized DICOM-SEG dataset as a Part-10 file. The SEG's own
 * UIDs are replaced with valid ones from `uid` (default: 128 random bits).
 */
export function segDatasetToPart10(dataset: Record<string, unknown>, uid: () => string = randomUid): Uint8Array<ArrayBuffer> {
  const { _meta, ...attrs } = dataset;
  if (attrs.Modality !== 'SEG' || typeof attrs.SOPInstanceUID !== 'string') {
    throw new Error('The viewer did not produce a DICOM-SEG dataset');
  }
  renewOwnUids(attrs, uid);
  fixLabelmapDimensions(attrs);
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: attrs.SOPClassUID,
    MediaStorageSOPInstanceUID: attrs.SOPInstanceUID,
    TransferSyntaxUID: transferSyntax(_meta),
    ImplementationClassUID: IMPLEMENTATION_CLASS_UID,
    ImplementationVersionName: 'TAMIAS',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(attrs);
  return new Uint8Array(dict.write());
}
