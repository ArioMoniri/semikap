/**
 * OHIF DICOM-JSON study manifests for local files.
 *
 * OHIF's `dicomjson` data source loads a JSON document listing studies →
 * series → instances, each instance carrying its naturalized metadata and a
 * URL its image loader can fetch. TAMIAS builds that manifest in memory from
 * files the user picked; instance URLs are same-origin `blob:` URLs prefixed
 * with `dicomweb:` (cornerstone's WADO-URI loader). Nothing is uploaded.
 */

import * as dcmjsNs from 'dcmjs';
import type { DicomMetadata } from './nifti-to-dicom';

interface DcmjsReader {
  data: {
    DicomMessage: { readFile(buffer: ArrayBuffer, options?: Record<string, unknown>): { dict: Record<string, unknown> } };
    DicomMetaDictionary: { naturalizeDataset(ds: Record<string, unknown>): Record<string, unknown> };
  };
}
const dcmjs = dcmjsNs as unknown as DcmjsReader;

export interface ManifestInstance {
  metadata: DicomMetadata;
  url: string;
}

export interface ManifestSeries {
  SeriesInstanceUID: string;
  SeriesNumber?: unknown;
  SeriesDescription?: unknown;
  Modality?: unknown;
  SliceThickness?: unknown;
  instances: ManifestInstance[];
}

export interface ManifestStudy {
  StudyInstanceUID: string;
  StudyDate?: unknown;
  StudyTime?: unknown;
  StudyDescription?: unknown;
  PatientName?: unknown;
  PatientID?: unknown;
  AccessionNumber?: unknown;
  NumInstances: number;
  Modalities: string;
  series: ManifestSeries[];
}

export interface DicomJsonManifest {
  studies: ManifestStudy[];
}

function isBinary(v: unknown): boolean {
  return v instanceof ArrayBuffer || ArrayBuffer.isView(v);
}

/**
 * Make dcmjs-naturalized attributes JSON-safe the way OHIF's DICOM-JSON
 * expects: person names as plain strings, no binary (bulk) values, no dcmjs
 * private bookkeeping keys.
 */
export function toJsonSafe(ds: Record<string, unknown>): DicomMetadata {
  const out: DicomMetadata = {};
  for (const [key, value] of Object.entries(ds)) {
    if (key.startsWith('_') || key === 'PixelData') continue;
    if (isBinary(value)) continue;
    if (Array.isArray(value)) {
      if (value.some(isBinary)) continue;
      if (value.length > 0 && value.every((v) => v && typeof v === 'object' && 'Alphabetic' in (v as object))) {
        out[key] = (value as Array<{ Alphabetic?: string }>).map((v) => v.Alphabetic ?? '').join('\\');
        continue;
      }
      if (value.length > 0 && value.every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
        out[key] = value.map((item) => toJsonSafe(item as Record<string, unknown>));
        continue;
      }
      out[key] = value.length === 1 && key.endsWith('Name') ? value[0] : value;
      continue;
    }
    if (value && typeof value === 'object') {
      if ('Alphabetic' in (value as object)) {
        out[key] = (value as { Alphabetic?: string }).Alphabetic ?? '';
        continue;
      }
      out[key] = toJsonSafe(value as Record<string, unknown>);
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** Parse a DICOM Part-10 file's metadata (pixel data and bulk values dropped). */
export function parseDicomPart10(bytes: Uint8Array): DicomMetadata {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let dict: Record<string, unknown>;
  try {
    dict = dcmjs.data.DicomMessage.readFile(ab, { untilTag: '7FE00010', includeUntilTagValue: false }).dict;
  } catch (e) {
    throw new Error(`Not a readable DICOM Part-10 file (${(e as Error).message})`);
  }
  return toJsonSafe(dcmjs.data.DicomMetaDictionary.naturalizeDataset(dict));
}

const num = (v: unknown): number => {
  const n = Array.isArray(v) ? Number(v[0]) : Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function withDicomwebScheme(url: string): string {
  return url.startsWith('dicomweb:') ? url : `dicomweb:${url}`;
}

/** Group instances into the DICOM-JSON study → series → instances tree. */
export function buildDicomJsonManifest(entries: ManifestInstance[]): DicomJsonManifest {
  const studies = new Map<string, ManifestStudy>();
  for (const { metadata: md, url } of entries) {
    const studyUID = String(md.StudyInstanceUID ?? '');
    const seriesUID = String(md.SeriesInstanceUID ?? '');
    if (!studyUID || !seriesUID || !md.SOPInstanceUID) {
      throw new Error('DICOM instance is missing Study/Series/SOP Instance UID');
    }
    let study = studies.get(studyUID);
    if (!study) {
      study = {
        StudyInstanceUID: studyUID,
        StudyDate: md.StudyDate,
        StudyTime: md.StudyTime,
        StudyDescription: md.StudyDescription,
        PatientName: md.PatientName,
        PatientID: md.PatientID,
        AccessionNumber: md.AccessionNumber,
        NumInstances: 0,
        Modalities: '',
        series: [],
      };
      studies.set(studyUID, study);
    }
    let series = study.series.find((s) => s.SeriesInstanceUID === seriesUID);
    if (!series) {
      series = {
        SeriesInstanceUID: seriesUID,
        SeriesNumber: md.SeriesNumber,
        SeriesDescription: md.SeriesDescription,
        Modality: md.Modality,
        SliceThickness: md.SliceThickness,
        instances: [],
      };
      study.series.push(series);
    }
    series.instances.push({ metadata: md, url: withDicomwebScheme(url) });
    study.NumInstances++;
  }
  for (const study of studies.values()) {
    const modalities = new Set<string>();
    for (const s of study.series) {
      s.instances.sort((a, b) => num(a.metadata.InstanceNumber) - num(b.metadata.InstanceNumber));
      if (s.Modality) modalities.add(String(s.Modality));
    }
    study.series.sort((a, b) => num(a.SeriesNumber) - num(b.SeriesNumber));
    study.Modalities = [...modalities].join('\\');
  }
  return { studies: [...studies.values()] };
}
