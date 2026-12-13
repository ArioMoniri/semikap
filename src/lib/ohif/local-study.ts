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
import { displayReorders, guessModality, volumeToDicomSeries, type ConvertModality } from './nifti-to-dicom';
import { readVolumeFile, type ScalarVolume } from './volume-readers';
import { contentUids } from './uids';
import { annotationSeriesLabel, dicomSeriesLabel } from './bridge-core';

export interface LocalStudyFile {
  name: string;
  bytes: Uint8Array;
}

export interface LocalStudy {
  /**
   * Display name: the NIfTI / NRRD file name, or for DICOM the largest image
   * series' description, modality and number (plus how many other series).
   */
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
  /** blob: URLs of the DICOM instances each NIfTI / NRRD file was converted to. */
  convertedSeries: Record<string, { name: string; urls: string[] }>;
}

export interface PrepareOptions {
  createUrl?: (bytes: Uint8Array) => string;
  /** UID generator (tests). Default: derived from each file's contents. */
  uid?: () => string;
  /** Modality NIfTI / NRRD files are converted as (default: guessed). */
  modality?: ConvertModality;
}

const VOLUME_EXT = /\.(nii|nii\.gz|nrrd)$/i;

/**
 * DICOM objects that annotate an image series rather than being one: OHIF
 * cannot show them without the series they reference.
 */
const DERIVED_MODALITIES = new Set(['SEG', 'RTSTRUCT', 'SR', 'KO', 'PR']);
const DERIVED_NAMES: Record<string, string> = { SEG: 'DICOM-SEG', RTSTRUCT: 'RT Structure Set', SR: 'Structured Report' };

export interface DerivedFile {
  name: string;
  modality: string;
  /** SeriesInstanceUIDs the object refers to (ReferencedSeriesSequence). */
  referencedSeriesUIDs: string[];
}

function referencedSeries(md: Record<string, unknown>): string[] {
  const seq = md.ReferencedSeriesSequence;
  const items = Array.isArray(seq) ? seq : seq && typeof seq === 'object' ? [seq] : [];
  return items
    .map((it) => (it as { SeriesInstanceUID?: unknown }).SeriesInstanceUID)
    .filter((u): u is string => typeof u === 'string' && u.length > 0);
}

/**
 * When every file of a selection is a DICOM SEG / RTSTRUCT / SR (nothing to
 * display by itself), describe them; otherwise null.
 */
export function derivedOnlySelection(files: LocalStudyFile[]): DerivedFile[] | null {
  if (files.length === 0) return null;
  const out: DerivedFile[] = [];
  for (const f of files) {
    if (VOLUME_EXT.test(f.name)) return null;
    let md;
    try {
      md = parseDicomPart10(f.bytes);
    } catch {
      return null;
    }
    const modality = String(md.Modality ?? '');
    if (!DERIVED_MODALITIES.has(modality)) return null;
    out.push({ name: f.name, modality, referencedSeriesUIDs: referencedSeries(md) });
  }
  return out;
}

/** What to tell the user who opened only SEG / RTSTRUCT files. */
export function derivedOnlyMessage(files: DerivedFile[]): string {
  const kinds = [...new Set(files.map((f) => DERIVED_NAMES[f.modality] ?? `DICOM ${f.modality}`))].join(' / ');
  const names = files.map((f) => f.name).join(', ');
  const one = files.length === 1;
  return (
    `${names} ${one ? 'is a' : 'are'} ${kinds}${one ? '' : ' files'} and the image series ${one ? 'it labels is' : 'they label is'} not loaded. ` +
    'Open it together with that series: pick or drop the series files and the SEG at once.'
  );
}

/**
 * Why a SEG / RTSTRUCT opened with images was left out: it was saved for a
 * NIfTI / NRRD file before that file was stored in display order (#150), or
 * it labels a series that is not in the selection.
 */
function derivedMismatchMessage(name: string, legacyFor: string | undefined): string {
  if (legacyFor) {
    return (
      `${name}: saved by an earlier version of TAMIAS for ${legacyFor}, when that file was shown turned round. ` +
      'It cannot be placed on the image as it is shown now. ' +
      'Open it together with the "Converted DICOM series" zip exported at the same time, or draw it again.'
    );
  }
  return `${name}: this segmentation belongs to another series, which is not among the files opened. The image opened without it.`;
}

function studyName(manifest: DicomJsonManifest): string {
  const series = manifest.studies.flatMap((st) => st.series);
  const images = series.filter((s) => !DERIVED_MODALITIES.has(String(s.Modality ?? '')));
  const main = [...images].sort((a, b) => b.instances.length - a.instances.length)[0];
  if (!main) return 'DICOM study';
  const others = series.length - 1;
  return `${dicomSeriesLabel(main)}${others > 0 ? ` +${others} more series` : ''}`;
}

/**
 * Give SEG / RTSTRUCT series without a real description ("Research Derived
 * series") the name of the model that made them, or of their segments.
 * OHIF names the segmentation it loads after the SeriesDescription.
 */
function nameAnnotationSeries(manifest: DicomJsonManifest): void {
  for (const series of manifest.studies.flatMap((st) => st.series)) {
    const md = series.instances[0]?.metadata;
    const label = md ? annotationSeriesLabel(md) : null;
    if (!label) continue;
    series.SeriesDescription = label;
    for (const inst of series.instances) inst.metadata.SeriesDescription = label;
  }
}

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
  const convertedSeries: Record<string, { name: string; urls: string[] }> = {};
  /** Image series in the selection (converted or DICOM). */
  const imageSeries = new Set<string>();
  /** Series UID earlier TAMIAS versions gave a reordered file → its name. */
  const legacySeries = new Map<string, string>();
  /** SEG / RTSTRUCT / SR files, added once every image series is known. */
  const annotations: { file: LocalStudyFile; metadata: Record<string, unknown> }[] = [];

  for (const file of files) {
    if (VOLUME_EXT.test(file.name)) {
      try {
        const vol = await readVolumeFile(file.name, file.bytes);
        const modality = opts.modality ?? guessModality(vol.voxels, file.name);
        // Study, series and frame-of-reference UIDs, then one per slice.
        let uid = opts.uid;
        if (!uid) {
          // Files whose voxels are reordered for display (issue #150) get
          // UIDs that differ from those of earlier TAMIAS versions, which
          // stored them in file order: a DICOM-SEG exported against the old
          // pixel layout then no longer matches by UID, rather than loading
          // mirrored. Files already in display order keep their UIDs.
          const reordered = displayReorders(vol.affineRas);
          const salt = reordered ? `${modality}:display-order` : modality;
          const own = await contentUids(file.bytes, 3 + vol.dims[2], salt);
          if (reordered) legacySeries.set((await contentUids(file.bytes, 2, modality))[1]!, file.name);
          let next = 0;
          uid = () => own[next++]!;
        }
        const series = volumeToDicomSeries(vol, { name: file.name, uid, modality });
        sourceVolumes[series.seriesInstanceUID] = vol;
        const seriesUrls: string[] = [];
        for (const inst of series.instances) {
          const url = createUrl(inst.bytes);
          urls.push(url);
          seriesUrls.push(url);
          entries.push({ metadata: inst.metadata, url });
        }
        convertedSeries[series.seriesInstanceUID] = { name: file.name, urls: seriesUrls };
        imageSeries.add(series.seriesInstanceUID);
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
    if (DERIVED_MODALITIES.has(String(metadata.Modality ?? ''))) {
      annotations.push({ file, metadata });
      continue;
    }
    if (typeof metadata.SeriesInstanceUID === 'string') imageSeries.add(metadata.SeriesInstanceUID);
    const url = createUrl(file.bytes);
    urls.push(url);
    entries.push({ metadata, url });
  }

  for (const { file, metadata } of annotations) {
    const refs = referencedSeries(metadata);
    // A SEG whose series is not open would leave OHIF with nothing to show
    // ("No study open"): open the images without it and say why. File names
    // go to the screen only.
    if (imageSeries.size > 0 && refs.length > 0 && !refs.some((r) => imageSeries.has(r))) {
      warnings.push(derivedMismatchMessage(file.name, refs.map((r) => legacySeries.get(r)).find((n) => n !== undefined)));
      continue;
    }
    const url = createUrl(file.bytes);
    urls.push(url);
    entries.push({ metadata, url });
  }

  if (entries.length === 0) {
    throw new Error(`No readable image in the selection${warnings.length ? ` (${warnings.join('; ')})` : ''}`);
  }
  if (converted === 0) {
    const derived = derivedOnlySelection(files.filter((f) => !warnings.some((w) => w.startsWith(`${f.name}: `))));
    if (derived) throw new Error(derivedOnlyMessage(derived));
  }

  const manifest = buildDicomJsonManifest(entries);
  nameAnnotationSeries(manifest);
  const opened = files.filter((f) => !warnings.some((w) => w.startsWith(`${f.name}: `)));
  const first = opened[0]?.name ?? 'study';
  const onlyVolumes = converted > 0 && converted === opened.length;
  return {
    name: onlyVolumes ? (opened.length > 1 ? `${first} (+${opened.length - 1} more)` : first) : studyName(manifest),
    kind: onlyVolumes ? 'volume' : 'dicom',
    manifest,
    studyInstanceUIDs: manifest.studies.map((s) => s.StudyInstanceUID),
    seriesInstanceUIDs: manifest.studies.flatMap((s) => s.series.map((x) => x.SeriesInstanceUID)),
    urls,
    warnings,
    sourceVolumes,
    convertedSeries,
  };
}
