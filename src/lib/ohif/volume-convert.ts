/**
 * One NIfTI / NRRD file → the DICOM series the viewer shows (issue #164).
 *
 * The same function runs in the conversion worker
 * (src/workers/volume-convert.worker.ts) and, where no worker starts, in the
 * page; so the series is the same byte for byte either way. Nothing leaves
 * the device.
 */
import { displayReorders, guessModality, volumeToDicomSeries, type ConvertedSeries, type ConvertModality } from './nifti-to-dicom';
import { readVolumeFile, type ScalarVolume } from './volume-readers';
import { contentUids } from './uids';

export interface ConvertedVolume {
  /** The file as parsed (file voxel order, voxel→RAS affine). */
  volume: ScalarVolume;
  series: ConvertedSeries;
  /**
   * For a file stored reordered for display (#150): the SeriesInstanceUID
   * earlier TAMIAS versions gave it, so a SEG saved against that layout is
   * recognised and explained instead of loading mirrored.
   */
  legacySeriesUID?: string;
}

export interface ConvertVolumeOptions {
  /** Modality to convert as (default: guessed). */
  modality?: ConvertModality;
  /** UID generator (tests). Default: derived from the file's contents. */
  uid?: () => string;
  /** Slices written so far, of all. */
  onProgress?: (done: number, total: number) => void;
}

export async function convertVolumeFile(name: string, bytes: Uint8Array, opts: ConvertVolumeOptions = {}): Promise<ConvertedVolume> {
  const vol = await readVolumeFile(name, bytes);
  const modality = opts.modality ?? guessModality(vol.voxels, name);
  // Study, series and frame-of-reference UIDs, then one per slice.
  let uid = opts.uid;
  let legacySeriesUID: string | undefined;
  if (!uid) {
    // Files whose voxels are reordered for display (issue #150) get UIDs
    // that differ from those of earlier TAMIAS versions, which stored them
    // in file order: a DICOM-SEG exported against the old pixel layout then
    // no longer matches by UID, rather than loading mirrored. Files already
    // in display order keep their UIDs.
    const reordered = displayReorders(vol.affineRas);
    const salt = reordered ? `${modality}:display-order` : modality;
    const own = await contentUids(bytes, 3 + vol.dims[2], salt);
    if (reordered) legacySeriesUID = (await contentUids(bytes, 2, modality))[1]!;
    let next = 0;
    uid = () => own[next++]!;
  }
  const series = volumeToDicomSeries(vol, {
    name,
    uid,
    modality,
    ...(opts.onProgress ? { onSlice: opts.onProgress } : {}),
  });
  return { volume: vol, series, ...(legacySeriesUID ? { legacySeriesUID } : {}) };
}

/** Messages of the conversion worker. */
export type ConvertMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; result: ConvertedVolume }
  | { type: 'error'; message: string };

/** What the page sends the conversion worker. */
export interface ConvertRequest {
  name: string;
  bytes: Uint8Array;
  modality?: ConvertModality;
}

/** Buffers of a result that move to the page instead of being copied. */
export function resultTransfers(r: ConvertedVolume): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  out.add(r.volume.voxels.buffer as ArrayBuffer);
  for (const inst of r.series.instances) out.add(inst.bytes.buffer);
  return [...out];
}
