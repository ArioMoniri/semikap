/**
 * Turn files the user picked or dropped into a study the embedded OHIF viewer
 * can open through its `dicomjson` data source.
 *
 *  - DICOM Part-10 files are used as they are (their header becomes the
 *    DICOM-JSON metadata; the bytes are served from a blob: URL).
 *  - NIfTI / NRRD volumes are converted to one DICOM series per volume
 *    (see nifti-to-dicom.ts), with geometry carried over from the affine.
 *
 * Nothing leaves the device: every instance URL is a same-origin blob: URL.
 */
import { buildDicomJsonManifest, parseDicomPart10, type DicomJsonManifest, type ManifestInstance } from './dicom-json';
import { volumeToDicomSeries } from './nifti-to-dicom';
import { readVolumeFile, type ScalarVolume } from './volume-readers';

export interface LocalStudyFile {
  name: string;
  bytes: Uint8Array;
}

export interface LocalStudy {
  /** Display name: the first file, plus a count when there are several. */
  name: string;
  kind: 'dicom' | 'volume';
  manifest: DicomJsonManifest;
  studyInstanceUIDs: string[];
  seriesInstanceUIDs: string[];
  /** blob: URLs created for the instances (revoke when the study is closed). */
  urls: string[];
  /** Per-file problems for files that were skipped. */
  warnings: string[];
  /**
   * NIfTI / NRRD sources as parsed (file voxel order, voxel→RAS affine), by
   * the SeriesInstanceUID they were converted to. Models with
   * `orientation: "native"` run on these, not on OHIF's re-sorted slices.
   */
  sourceVolumes: Record<string, ScalarVolume>;
}

export interface PrepareOptions {
  createUrl?: (bytes: Uint8Array) => string;
  /** UID generator (tests). */
  uid?: () => string;
}

const VOLUME_EXT = /\.(nii|nii\.gz|nrrd)$/i;

function defaultCreateUrl(bytes: Uint8Array): string {
  return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/dicom' }));
}

export async function prepareLocalStudy(files: LocalStudyFile[], opts: PrepareOptions = {}): Promise<LocalStudy> {
  const createUrl = opts.createUrl ?? defaultCreateUrl;
  const entries: ManifestInstance[] = [];
  const urls: string[] = [];
  const warnings: string[] = [];
  let converted = 0;
  const sourceVolumes: Record<string, ScalarVolume> = {};

  for (const file of files) {
    if (VOLUME_EXT.test(file.name)) {
      try {
        const vol = await readVolumeFile(file.name, file.bytes);
        const series = volumeToDicomSeries(vol, { name: file.name, ...(opts.uid ? { uid: opts.uid } : {}) });
        sourceVolumes[series.seriesInstanceUID] = vol;
        for (const inst of series.instances) {
          const url = createUrl(inst.bytes);
          urls.push(url);
          entries.push({ metadata: inst.metadata, url });
        }
        converted += 1;
      } catch (e) {
        warnings.push(`${file.name}: ${(e as Error).message}`);
      }
      continue;
    }
    let metadata;
    try {
      metadata = parseDicomPart10(file.bytes);
    } catch {
      warnings.push(`${file.name}: not a DICOM, NIfTI or NRRD file`);
      continue;
    }
    const url = createUrl(file.bytes);
    urls.push(url);
    entries.push({ metadata, url });
  }

  if (entries.length === 0) {
    throw new Error(`No readable image in the selection${warnings.length ? ` (${warnings.join('; ')})` : ''}`);
  }

  const manifest = buildDicomJsonManifest(entries);
  const first = files[0]?.name ?? 'study';
  return {
    name: files.length > 1 ? `${first} (+${files.length - 1} more)` : first,
    kind: converted > 0 && converted === files.length - warnings.length ? 'volume' : 'dicom',
    manifest,
    studyInstanceUIDs: manifest.studies.map((s) => s.StudyInstanceUID),
    seriesInstanceUIDs: manifest.studies.flatMap((s) => s.series.map((x) => x.SeriesInstanceUID)),
    urls,
    warnings,
    sourceVolumes,
  };
}
