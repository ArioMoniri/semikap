/**
 * Shell-side session glue: opens studies in OHIF through the bridge and
 * mirrors what OHIF shows (active series, segmentations) into the app store
 * so panels can react to it.
 *
 * OHIF can lose what it shows: its iframe can reload, or the user can
 * navigate inside it. OHIF then rebuilds its display sets with new UIDs and
 * drops unsaved segmentations. {@link onViewerLoaded} re-syncs the store after
 * every (re)load, and {@link ensureStudyDisplayed}, called before inference,
 * SAM and export, re-resolves the series or reopens the study from the files
 * still held in memory, so those actions never run against a stale series.
 */
import { useAppStore, type VolumeRecord } from '../state/store';
import { detectSourceFormat, type Modality, type SourceFormat } from '../../types';
import type { PickedFile } from '../fs/filesystem';
import { dicomSeriesLabel, volumeMetaFromGeometry } from './bridge-core';
import { derivedOnlyMessage, derivedOnlySelection } from './local-study';
import { isSupersededOpen, type OhifDisplaySet } from './bridge';
import { ohifBridge } from './instance';
import type { ScalarVolume } from './volume-readers';
import type { ConvertModality } from './nifti-to-dicom';

interface OpenStudyInfo {
  name: string;
  source: PickedFile | null;
  sourceFormat: SourceFormat;
  origin: 'local' | 'idc';
}

/** What is needed to open the current study again. */
type Reopen =
  | { kind: 'local'; files: PickedFile[]; modality?: ConvertModality }
  | { kind: 'idc'; studyInstanceUID: string; seriesInstanceUIDs: string[]; annotation: string | null; name: string };

/** An IDC series as the IDC browser lists it. */
export interface IdcSeriesRef {
  SeriesInstanceUID: string;
  Modality: string;
  /** Display name (seriesLabel). */
  name: string;
}

/** Series OHIF shows on top of an image series (never by themselves). */
const ANNOTATION_MODALITIES = new Set(['SEG', 'RTSTRUCT', 'SR']);

let current: OpenStudyInfo | null = null;
let lastOpen: Reopen | null = null;
/** SeriesInstanceUIDs of the open local study. */
let lastSeries: string[] = [];
/** Parsed NIfTI / NRRD sources of the open local study, by SeriesInstanceUID. */
let sourceVolumes: Record<string, ScalarVolume> = {};
/** blob: URLs of converted (NIfTI / NRRD → DICOM) instances, by SeriesInstanceUID. */
let convertedSeries: Record<string, { name: string; urls: string[] }> = {};

const MODALITIES: readonly Modality[] = ['CT', 'MR', 'PT', 'XR', 'US'];

/**
 * Opening another study replaces the one in the viewer, and its
 * segmentations with it. Ask first when there are any.
 */
function confirmReplaceStudy(): boolean {
  const n = useAppStore.getState().segmentations.length;
  if (n === 0 || typeof window === 'undefined' || typeof window.confirm !== 'function') return true;
  return window.confirm(
    `The open study has ${n} segmentation${n === 1 ? '' : 's'}. Opening another study closes ${
      n === 1 ? 'it' : 'them'
    }; export what you need first. Open the new study?`
  );
}

async function openLocal(files: PickedFile[], modality?: ConvertModality): Promise<string[]> {
  const { study } = await ohifBridge.openLocal(
    files.map((f) => ({ name: f.name, bytes: f.bytes })),
    modality ? { modality } : {}
  );
  const first = files[0]!;
  const fmt = detectSourceFormat(first.name);
  sourceVolumes = study.sourceVolumes;
  convertedSeries = study.convertedSeries;
  lastOpen = { kind: 'local', files, ...(modality ? { modality } : {}) };
  lastSeries = study.seriesInstanceUIDs ?? [];
  current = {
    name: study.name,
    source: first,
    sourceFormat: study.kind === 'dicom' ? 'dicom' : fmt,
    origin: 'local',
  };
  await syncActiveSeries(true);
  return study.warnings;
}

async function openIdc(
  studyInstanceUID: string,
  seriesInstanceUIDs: string[],
  annotation: string | null,
  name: string
): Promise<void> {
  await ohifBridge.openIdcStudy(studyInstanceUID, seriesInstanceUIDs);
  // A DICOM-SEG / RTSTRUCT / SR opens on the image series it labels.
  if (annotation) await ohifBridge.showAnnotationSeries(annotation);
  current = { name, source: null, sourceFormat: 'dicom', origin: 'idc' };
  lastOpen = { kind: 'idc', studyInstanceUID, seriesInstanceUIDs, annotation, name };
  lastSeries = [];
  sourceVolumes = {};
  convertedSeries = {};
  await syncActiveSeries(true);
}

/**
 * DICOM-SEG / RTSTRUCT files opened on their own: added to the open local
 * study when they label one of its series (it is reopened with them), else
 * refused with a message that says what is missing. OHIF cannot show them
 * without their image series; opened alone they used to leave a blank
 * viewport and no message.
 */
function withDerivedOnly(files: PickedFile[]): { files: PickedFile[]; modality?: ConvertModality } {
  const derived = derivedOnlySelection(files);
  if (!derived) return { files };
  const r = lastOpen;
  const shown = new Set([...lastSeries, useAppStore.getState().volume?.seriesInstanceUID ?? '']);
  const labelsOpenStudy = derived.every((d) => d.referencedSeriesUIDs.some((u) => shown.has(u)));
  if (r?.kind !== 'local' || !labelsOpenStudy) throw new Error(derivedOnlyMessage(derived));
  const names = new Set(files.map((f) => f.name));
  return { files: [...r.files.filter((f) => !names.has(f.name)), ...files], ...(r.modality ? { modality: r.modality } : {}) };
}

/** Open picked / dropped / example files in OHIF. Returns per-file warnings. */
export async function openLocalFiles(picked: PickedFile[]): Promise<string[]> {
  if (picked.length === 0) return [];
  const { files, modality } = withDerivedOnly(picked);
  if (!confirmReplaceStudy()) return [];
  try {
    return await openLocal(files, modality);
  } catch (e) {
    // A newer open replaced this one: nothing to report.
    if (isSupersededOpen(e)) return [];
    throw e;
  }
}

/**
 * Reopen the current NIfTI / NRRD study converted as another modality (CT
 * or MR: storage class, window and rescale type follow it). Asks first when
 * segmentations would be lost.
 */
export async function convertLocalStudyAs(modality: ConvertModality): Promise<void> {
  const r = lastOpen;
  if (r?.kind !== 'local') return;
  if (!confirmReplaceStudy()) return;
  try {
    await openLocal(r.files, modality);
  } catch (e) {
    if (isSupersededOpen(e)) return;
    throw e;
  }
}

/**
 * Open an IDC study (optionally one series) through OHIF's IDC data source.
 * `studySeries` (the study's series as listed) lets a DICOM-SEG, RTSTRUCT or
 * SR open on the study's image series: OHIF cannot show one by itself, and
 * used to wait two minutes and fail. Errors carry the viewer's own reason.
 */
export async function openIdcSeries(
  studyInstanceUID: string,
  seriesInstanceUID: string | null,
  name: string,
  studySeries: IdcSeriesRef[] = []
): Promise<void> {
  const chosen = studySeries.find((s) => s.SeriesInstanceUID === seriesInstanceUID);
  let seriesUIDs = seriesInstanceUID ? [seriesInstanceUID] : [];
  let annotation: string | null = null;
  let label = name;
  if (seriesInstanceUID && chosen && ANNOTATION_MODALITIES.has(chosen.Modality)) {
    const images = studySeries.filter((s) => !ANNOTATION_MODALITIES.has(s.Modality));
    if (images.length === 0) {
      throw new Error(`${name} is a ${chosen.Modality} series and its study has no image series to show it on.`);
    }
    seriesUIDs = [...images.map((s) => s.SeriesInstanceUID), seriesInstanceUID];
    annotation = seriesInstanceUID;
    label = images.length === 1 ? `${images[0]!.name} + ${name}` : name;
  }
  if (!confirmReplaceStudy()) return;
  try {
    await openIdc(studyInstanceUID, seriesUIDs, annotation, label);
  } catch (e) {
    if (isSupersededOpen(e)) return;
    const m = /^Timed out waiting for OHIF to display the study: (.*)$/s.exec((e as Error).message);
    if (m) throw new Error(`the viewer did not show the study: ${m[1]}`);
    throw e;
  }
}

function setVolumeFrom(ds: OhifDisplaySet, meta: VolumeRecord['meta']): void {
  if (!current) return;
  const spacingWarning = ohifBridge.spacingWarningOf(ds);
  useAppStore.getState().setVolume({
    ...current,
    // Local DICOM: name the series on screen from its metadata.
    ...(current.origin === 'local' && current.sourceFormat === 'dicom' ? { name: dicomSeriesLabel(ds) } : {}),
    studyInstanceUID: ds.StudyInstanceUID,
    seriesInstanceUID: ds.SeriesInstanceUID,
    displaySetInstanceUID: ds.displaySetInstanceUID,
    meta,
    ...(spacingWarning ? { spacingWarning } : {}),
  });
}

/**
 * Point the store's `volume` at the series in OHIF's active viewport.
 * No-op when nothing (or a non-image series such as a SEG) is shown.
 */
export async function syncActiveSeries(force = false): Promise<void> {
  if (!current) return;
  const ds = ohifBridge.tryActiveDisplaySet();
  if (!ds?.imageIds?.length) return;
  const store = useAppStore.getState();
  if (!force && store.volume?.displaySetInstanceUID === ds.displaySetInstanceUID) return;
  let geometry;
  try {
    geometry = await ohifBridge.geometryOf(ds);
  } catch {
    return;
  }
  const meta = volumeMetaFromGeometry(geometry);
  const mod = MODALITIES.find((m) => m === ds.Modality);
  if (mod) meta.modality = mod;
  setVolumeFrom(ds, meta);
}

/** Open the current study again from what is still in memory. */
async function reopen(): Promise<void> {
  const r = lastOpen;
  if (!r) throw new Error('The study is no longer in the viewer. Open it again.');
  if (r.kind === 'local') await openLocal(r.files, r.modality);
  else await openIdc(r.studyInstanceUID, r.seriesInstanceUIDs, r.annotation, r.name);
}

/**
 * Make sure OHIF shows the series the store points at, and return the
 * up-to-date record. Re-points the store at a rebuilt display set of the same
 * series, or reopens the study when OHIF no longer has it. Throws with a
 * plain message when neither works, so a Run never fails silently.
 */
export async function ensureStudyDisplayed(): Promise<VolumeRecord> {
  const store = useAppStore.getState();
  const v = store.volume;
  if (!v) throw new Error('No image is open in the viewer.');
  await ohifBridge.waitForReady();
  const ds = ohifBridge.findDisplaySetForSeries(v.seriesInstanceUID);
  if (ds) {
    if (ds.displaySetInstanceUID !== v.displaySetInstanceUID) {
      store.setVolume({ ...v, displaySetInstanceUID: ds.displaySetInstanceUID });
    }
    return useAppStore.getState().volume!;
  }
  try {
    await reopen();
  } catch (e) {
    if (isSupersededOpen(e)) throw new Error('Another study is being opened.');
    throw new Error(`The viewer no longer shows ${v.name} and it could not be reopened: ${(e as Error).message}`);
  }
  const again = useAppStore.getState().volume;
  if (!again || !ohifBridge.findDisplaySetForSeries(again.seriesInstanceUID)) {
    throw new Error(`The viewer no longer shows ${v.name}. Open it again.`);
  }
  return again;
}

/**
 * After the OHIF iframe (re)loaded: wait for the open study's series to
 * reappear (OHIF reloads its route and refetches the in-memory manifest),
 * else reopen it. Then re-sync series and segmentations. Returns a message
 * for the user when the study had to be reopened or could not be.
 */
export async function onViewerLoaded(opts: { waitMs?: number } = {}): Promise<string | null> {
  const v = useAppStore.getState().volume;
  if (!current || !v) return null;
  // The bridge restarts the viewer itself while it opens a study.
  if (ohifBridge.isOpening()) return null;
  const ds = await ohifBridge.waitForSeriesShown(v.seriesInstanceUID, opts.waitMs ?? 20_000);
  if (ds) {
    await syncActiveSeries(true);
    syncSegmentations();
    // OHIF restores its route on slice 0; show the middle as on open.
    await ohifBridge.jumpToMiddleSlice();
    return null;
  }
  try {
    await reopen();
    syncSegmentations();
    return `The viewer was reloaded; ${v.name} was opened again. Segmentations that were not exported are gone.`;
  } catch (e) {
    if (isSupersededOpen(e)) return null;
    return `The viewer was reloaded and ${v.name} could not be reopened (${(e as Error).message}). Open it again.`;
  }
}

/**
 * The original NIfTI / NRRD volume (file voxel order, voxel→RAS affine) a
 * displayed series was converted from, or null for DICOM / IDC series.
 */
export function sourceVolumeFor(seriesInstanceUID: string): ScalarVolume | null {
  return sourceVolumes[seriesInstanceUID] ?? null;
}

/** blob: URLs of the DICOM instances a NIfTI / NRRD series was converted to. */
export function convertedSeriesFor(seriesInstanceUID: string): { name: string; urls: string[] } | null {
  return convertedSeries[seriesInstanceUID] ?? null;
}

export function syncSegmentations(): void {
  useAppStore.getState().setSegmentations(ohifBridge.listSegmentations());
}

/** Forget the open study (the viewer keeps showing it until the next open). */
export function closeStudy(): void {
  current = null;
  lastOpen = null;
  lastSeries = [];
  sourceVolumes = {};
  convertedSeries = {};
  useAppStore.getState().setVolume(null);
  useAppStore.getState().setSegmentations([]);
}
