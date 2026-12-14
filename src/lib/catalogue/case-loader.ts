/**
 * One catalogue case as a batch run needs it: the CT volume and the reference
 * on its grid, in the catalogue's label space (1 liver, 2 tumour, 0 the rest)
 * (ported from v0.16.2's src/lib/catalog/case-loader.ts; #192, S9).
 *
 * The CT series and the DICOM-SEG are downloaded from the IDC bucket, each
 * checked against its pin (./idc-files.ts). Multi-phase CT series are cut to
 * the acquisition the catalogue pins. The SEG is placed on the CT by its own
 * geometry, the same reader Evaluate uses for a DICOM-SEG reference
 * (lib/datasets/dicom-seg-import.ts), with its segments read by name: liver
 * (and a planned liver remnant, which lies inside it) as 1, tumour, mass or
 * lesion as 2, where tumour wins; vessels and anything else are left out.
 *
 * Nothing is kept on disk: the files are held in memory while the case is
 * read, and the volume while the models run on it.
 */

import { readDicomSeg } from '../datasets/dicom-seg-import';
import type { ScalarVolume } from '../ohif/volume-readers';
import { readDicomCtSeries } from './dicom-series';
import { fetchSeries, type SeriesFile } from './idc-files';
import { REFERENCE_LABELS, type CatalogueCase } from './datasets';

/**
 * The catalogue label of a DICOM-SEG segment, from its name. Word-anchored;
 * lesion words win over vessel words, so "portal vein tumour thrombus" is
 * tumour (v0.16.2's rule).
 */
export function classifySegment(name: string): 0 | 1 | 2 {
  const d = name.toLowerCase().replace(/_/g, ' ');
  if (/\b(tumou?rs?|mass(es)?|lesions?|neoplasms?|carcinoma|hcc|metasta\w*)\b/.test(d)) return 2;
  if (/\b(veins?|vessels?|arter\w*|aorta|portal|ivc|cava)\b/.test(d)) return 0;
  if (/\bliver\b/.test(d)) return 1;
  return 0;
}

export interface LoadedCase {
  image: ScalarVolume;
  /** The reference on the image's grid: 1 liver, 2 tumour. */
  reference: Uint8Array;
  /** The reference's label names. */
  labels: Readonly<Record<number, string>>;
}

/** A case from its files: the CT series (one acquisition when given) and the SEG on it. */
export function caseFromFiles(ct: ReadonlyArray<{ bytes: Uint8Array }>, seg: Uint8Array, acquisition?: number): LoadedCase {
  const image = readDicomCtSeries(ct, acquisition === undefined ? {} : { acquisition });
  const ref = readDicomSeg(seg, image.geometry, undefined, { relabel: (_n, name) => classifySegment(name), onto: 'case' });
  const { geometry: _g, ...volume } = image;
  return { image: volume, reference: ref.mask, labels: REFERENCE_LABELS };
}

export interface LoadCaseOptions {
  signal?: AbortSignal;
  /** Bytes read of the case's `total`. */
  onProgress?: (p: { loaded: number; total: number }) => void;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

/** Download a catalogue case and read it. */
export async function loadCatalogueCase(c: CatalogueCase, opts: LoadCaseOptions = {}): Promise<LoadedCase> {
  const total = c.ct.bytes + c.seg.bytes;
  const common = { ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) };
  const ct: SeriesFile[] = await fetchSeries(c.ct, { ...common, onProgress: (n) => opts.onProgress?.({ loaded: n, total }) });
  const seg = await fetchSeries(c.seg, { ...common, onProgress: (n) => opts.onProgress?.({ loaded: c.ct.bytes + n, total }) });
  if (seg.length !== 1) throw new Error('The reference of this case is not one DICOM-SEG file.');
  return caseFromFiles(ct, seg[0]!.bytes, c.acquisition);
}
