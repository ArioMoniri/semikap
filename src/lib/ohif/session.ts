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
import type { LocalStudy } from './local-study';
import { isSupersededOpen, lostStudy, type OhifDisplaySet } from './bridge';
import { ohifBridge } from './instance';
import { preflightIdcSeries } from '../idc/dicomweb';
import type { ScalarVolume } from './volume-readers';
import type { ConvertModality } from './nifti-to-dicom';
import { ORIENTATION_UNKNOWN_WARNING } from './orientation-note';
import { nextTask } from './next-task';
import type { RestoreTarget } from '../state/saved-work';
import { ask } from '../ui/ask';

interface OpenStudyInfo {
  name: string;
  source: PickedFile | null;
  sourceFormat: SourceFormat;
  origin: 'local' | 'idc';
}

/** What is needed to open the current study again. */
type Reopen =
  | { kind: 'local'; files: PickedFile[]; modality?: ConvertModality }
  | {
      kind: 'idc';
      studyInstanceUID: string;
      seriesInstanceUIDs: string[];
      /** Annotation series shown on the images, in the order they were added. */
      annotations: string[];
      name: string;
      /** Display names of the study's series (to name the study on screen). */
      names?: Record<string, string>;
    };

/** An IDC series as the IDC browser lists it. */
export interface IdcSeriesRef {
  SeriesInstanceUID: string;
  Modality: string;
  /** Display name (seriesLabel). */
  name: string;
}

/** Series OHIF shows on top of an image series (never by themselves). */
const ANNOTATION_MODALITIES = new Set(['SEG', 'RTSTRUCT', 'SR']);
/** Annotation series OHIF hydrates into segmentations on their image series. */
const SHOWN_ON_IMAGES = new Set(['SEG', 'RTSTRUCT']);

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
 * segmentations with it. Ask first when there are any. `what` names it
 * (a file, a series): on screen only, never logged.
 */
function confirmReplaceStudy(what: string): Promise<boolean> {
  return confirmCloseStudy(`Open ${what}`);
}

/** What a local open is called in its question: the file, or how many. */
function filesName(picked: readonly { name: string }[]): string {
  return picked.length === 1 ? picked[0]!.name : `${picked.length} files`;
}

/**
 * Ask before closing a study that has segmentations (they are lost unless
 * exported): "<action> and close the open study?". Resolves to true when
 * there is nothing to lose or the person chooses Close study. The question
 * is the app's own (lib/ui/ask.ts), not `window.confirm`, which the macOS
 * desktop app answers with Cancel at once without showing it (#234). The
 * caller closes nothing before the answer.
 */
export async function confirmCloseStudy(action: string): Promise<boolean> {
  const n = useAppStore.getState().segmentations.length;
  if (n === 0) return true;
  return ask({
    id: 'close-study',
    title: `${action} and close the open study?`,
    description: `The open study has ${n} segmentation${n === 1 ? '' : 's'}. ${
      n === 1 ? 'It is' : 'They are'
    } closed too; export what you need first.`,
    confirmLabel: 'Close study',
  });
}

/** A new open makes earlier study-load errors stale. */
function clearStudyErrors(): void {
  useAppStore.getState().clearErrors('study');
}

/**
 * Show every DICOM-SEG / RTSTRUCT of an opened local study on the image
 * series it labels (what a double-click on its thumbnail in OHIF's Studies
 * panel does). Returns a warning per annotation series that failed.
 */
/**
 * Annotation series being shown. The viewport is replaced meanwhile; the
 * viewer-reload handler must not scroll the one going away ("The stack
 * viewport has been destroyed").
 */
let showingAnnotations = 0;

async function showingAnnotation<T>(show: () => Promise<T>): Promise<T> {
  showingAnnotations++;
  try {
    return await show();
  } finally {
    showingAnnotations--;
  }
}

async function showAnnotations(study: LocalStudy): Promise<string[]> {
  const annotations = (study.manifest?.studies ?? [])
    .flatMap((st) => st.series)
    .filter((s) => SHOWN_ON_IMAGES.has(String(s.Modality ?? '')));
  const warnings: string[] = [];
  for (const a of annotations) {
    try {
      await showingAnnotation(() => ohifBridge.showAnnotationSeries(a.SeriesInstanceUID));
    } catch (e) {
      const what = a.Modality === 'RTSTRUCT' ? 'The structure set' : 'The segmentation';
      warnings.push(`${what} could not be shown: ${(e as Error).message}`);
    }
  }
  return warnings;
}

/**
 * An open that failed after the viewer restarted (one it did not draw,
 * #112, or any failure of the open in the fresh viewer): the previous study
 * is gone from the viewer too, so the shell must not keep naming it.
 */
async function lostStudyCloses<T>(open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (e) {
    if (lostStudy(e)) closeStudy();
    throw e;
  }
}

/**
 * The open that owns the top bar's progress line (#164): each open takes a
 * new token, and only the holder writes or clears the line, so a replaced
 * open neither leaves its text behind nor wipes that of the open after it.
 */
let progressToken = 0;

/** Take the progress line for a new open, cleared; returns its writer. */
function takeStudyProgress(): (text: string | null) => void {
  const token = ++progressToken;
  useAppStore.getState().setStudyProgress(null);
  return (text) => {
    if (token === progressToken) useAppStore.getState().setStudyProgress(text);
  };
}

async function openLocal(files: PickedFile[], modality?: ConvertModality): Promise<string[]> {
  const progress = takeStudyProgress();
  let study: LocalStudy;
  try {
    ({ study } = await lostStudyCloses(() =>
      ohifBridge.openLocal(
        files.map((f) => ({ name: f.name, bytes: f.bytes })),
        { ...(modality ? { modality } : {}), onProgress: progress }
      )
    ));
  } finally {
    // A newer open has its own token: this clears only our own line.
    progress(null);
  }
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
  const shown = await showAnnotations(study);
  // The open's own steps above ran in this task; the series is read in the next (#240).
  await nextTask();
  await syncActiveSeries(true);
  return [...study.warnings.map((w) => `Skipped ${w}`), ...shown];
}

async function openIdc(
  studyInstanceUID: string,
  seriesInstanceUIDs: string[],
  annotations: string[],
  name: string,
  onStage: (stage: string) => void = () => undefined,
  names?: Record<string, string>
): Promise<void> {
  onStage('Loading the images');
  // A local conversion this replaces no longer owns the progress line.
  takeStudyProgress();
  await lostStudyCloses(() =>
    ohifBridge.openIdcStudy(studyInstanceUID, seriesInstanceUIDs, annotations.length ? { jumpToMiddle: false } : {})
  );
  current = { name, source: null, sourceFormat: 'dicom', origin: 'idc' };
  lastOpen = { kind: 'idc', studyInstanceUID, seriesInstanceUIDs, annotations, name, ...(names ? { names } : {}) };
  lastSeries = [];
  sourceVolumes = {};
  convertedSeries = {};
  // A DICOM-SEG / RTSTRUCT / SR opens on the image series it labels.
  for (const [i, annotation] of annotations.entries()) {
    onStage('Loading the segmentation');
    await showingAnnotation(() =>
      i === 0 || !SHOWN_ON_IMAGES.has(modalityOf(annotation))
        ? ohifBridge.showAnnotationSeries(annotation)
        : ohifBridge.addAnnotationLayer(annotation)
    );
  }
  await syncActiveSeries(true);
}

/** Modality of an IDC series of the open study ('' when not known). */
const idcModalities = new Map<string, string>();
function modalityOf(seriesUID: string): string {
  return idcModalities.get(seriesUID) ?? '';
}

/**
 * The open study as named on screen: the image series shown, and what is
 * shown on it ("CT + Segmentation", "CT + 2 segmentations").
 */
function idcStudyLabel(imageName: string, annotations: string[], names: Record<string, string>): string {
  if (annotations.length === 0) return imageName;
  if (annotations.length === 1) return `${imageName} + ${names[annotations[0]!] ?? 'annotation'}`;
  const allSeg = annotations.every((a) => modalityOf(a) === 'SEG');
  return `${imageName} + ${annotations.length} ${allSeg ? 'segmentations' : 'annotation series'}`;
}

/**
 * Add a series of the IDC study on screen to the viewer: a SEG or
 * RTSTRUCT is shown on its images next to those already shown, an image
 * series is shown in the viewport. Nothing is closed, so nothing is asked.
 */
async function addToOpenIdc(
  r: Extract<Reopen, { kind: 'idc' }>,
  chosen: IdcSeriesRef,
  studySeries: IdcSeriesRef[],
  onStage: (stage: string) => void
): Promise<void> {
  const uid = chosen.SeriesInstanceUID;
  const isAnnotation = ANNOTATION_MODALITIES.has(chosen.Modality);
  const images = studySeries.filter((s) => !ANNOTATION_MODALITIES.has(s.Modality)).map((s) => s.SeriesInstanceUID);
  // A SEG labels one of the study's image series: have them all, as an open does.
  const wanted = isAnnotation ? [...images, uid] : [uid];
  onStage(isAnnotation ? 'Loading the segmentation' : 'Loading the images');
  await ohifBridge.addIdcSeries(r.studyInstanceUID, wanted);
  const annotations = [...r.annotations];
  if (isAnnotation) {
    if (!annotations.includes(uid)) {
      await showingAnnotation(() =>
        SHOWN_ON_IMAGES.has(chosen.Modality) ? ohifBridge.addAnnotationLayer(uid) : ohifBridge.showAnnotationSeries(uid)
      );
      annotations.push(uid);
    }
  } else {
    ohifBridge.showImageSeries(uid);
  }
  const names = { ...(r.names ?? {}), ...Object.fromEntries(studySeries.map((s) => [s.SeriesInstanceUID, s.name])) };
  const shownImage = ohifBridge.tryActiveDisplaySet()?.SeriesInstanceUID;
  // Only what the view shows: annotations of another image series are not on it
  // (after a switch of series, or a SEG of another series that replaced the view).
  const onView = annotations.filter((a) => {
    const ref = ohifBridge.referencedSeriesOf(a);
    return !ref || !shownImage || ref === shownImage;
  });
  annotations.splice(0, annotations.length, ...onView);
  const imageName = (shownImage && names[shownImage]) || (isAnnotation ? undefined : chosen.name) || r.name;
  const name = idcStudyLabel(imageName, annotations, names);
  lastOpen = {
    ...r,
    seriesInstanceUIDs: [...new Set([...r.seriesInstanceUIDs, ...wanted])],
    annotations,
    name,
    names,
  };
  if (current) current = { ...current, name };
  await syncActiveSeries(true);
}

/**
 * DICOM-SEG / RTSTRUCT files opened on their own: added to the open local
 * study when they label one of its series (it is reopened with them), else
 * refused with a message that says what is missing. OHIF cannot show them
 * without their image series; opened alone they used to leave a blank
 * viewport and no message.
 */
async function withDerivedOnly(files: PickedFile[]): Promise<{ files: PickedFile[]; modality?: ConvertModality }> {
  // The DICOM reader (dcmjs) loads on first use, not with the shell (#160).
  const { derivedOnlyMessage, derivedOnlySelection } = await import('./local-study');
  const derived = derivedOnlySelection(files);
  if (!derived) return { files };
  const r = lastOpen;
  const shown = new Set([...lastSeries, useAppStore.getState().volume?.seriesInstanceUID ?? '']);
  const labelsOpenStudy = derived.every((d) => d.referencedSeriesUIDs.some((u) => shown.has(u)));
  if (r?.kind !== 'local' || !labelsOpenStudy) throw new Error(derivedOnlyMessage(derived));
  const names = new Set(files.map((f) => f.name));
  return { files: [...r.files.filter((f) => !names.has(f.name)), ...files], ...(r.modality ? { modality: r.modality } : {}) };
}

/** Open picked / dropped / example files in OHIF. Returns warnings to show (skipped files, annotations not shown). */
export async function openLocalFiles(picked: PickedFile[]): Promise<string[]> {
  return (await openLocalStudy(picked)).warnings;
}

/**
 * {@link openLocalFiles}, saying whether the files were opened: not when
 * there were none, the person kept the open study, or a newer open replaced
 * this one.
 */
export async function openLocalStudy(picked: PickedFile[]): Promise<{ opened: boolean; warnings: string[] }> {
  if (picked.length === 0) return { opened: false, warnings: [] };
  clearStudyErrors();
  const { files, modality } = await withDerivedOnly(picked);
  if (!(await confirmReplaceStudy(filesName(picked)))) return { opened: false, warnings: [] };
  // A way back belongs to the study it was set for (lib/benchmark/open-case.ts sets it after its open).
  useAppStore.getState().setReturnTo(null);
  try {
    const warnings = await openLocal(files, modality);
    clearStudyErrors();
    return { opened: true, warnings };
  } catch (e) {
    // A newer open replaced this one: nothing to report.
    if (isSupersededOpen(e)) return { opened: false, warnings: [] };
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
  if (!(await confirmReplaceStudy(`the study as ${modality}`))) return;
  clearStudyErrors();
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
  studySeries: IdcSeriesRef[] = [],
  opts: { onStage?: (stage: string) => void } = {}
): Promise<void> {
  const onStage = opts.onStage ?? (() => undefined);
  const chosen = studySeries.find((s) => s.SeriesInstanceUID === seriesInstanceUID);
  for (const s of studySeries) idcModalities.set(s.SeriesInstanceUID, s.Modality);
  // A series of the study on screen is added to it: nothing is closed (#151).
  const r = lastOpen;
  if (chosen && r?.kind === 'idc' && r.studyInstanceUID === studyInstanceUID && ohifBridge.showsIdcStudy(studyInstanceUID)) {
    clearStudyErrors();
    onStage('Checking the image proxy');
    await preflightIdcSeries(studyInstanceUID, [chosen.SeriesInstanceUID]);
    try {
      await addToOpenIdc(r, chosen, studySeries, onStage);
      clearStudyErrors();
    } catch (e) {
      if (isSupersededOpen(e)) return;
      throw e;
    }
    return;
  }
  let seriesUIDs = seriesInstanceUID ? [seriesInstanceUID] : [];
  let annotations: string[] = [];
  let label = name;
  const names = Object.fromEntries(studySeries.map((s) => [s.SeriesInstanceUID, s.name]));
  if (seriesInstanceUID && chosen && ANNOTATION_MODALITIES.has(chosen.Modality)) {
    const images = studySeries.filter((s) => !ANNOTATION_MODALITIES.has(s.Modality));
    if (images.length === 0) {
      throw new Error(`${name} is a ${chosen.Modality} series and its study has no image series to show it on.`);
    }
    seriesUIDs = [...images.map((s) => s.SeriesInstanceUID), seriesInstanceUID];
    annotations = [seriesInstanceUID];
    label = images.length === 1 ? `${images[0]!.name} + ${name}` : name;
  }
  if (!(await confirmReplaceStudy(name))) return;
  clearStudyErrors();
  useAppStore.getState().setReturnTo(null);
  // A refused, failing or unreachable image proxy is reported at once, with
  // the reason, instead of after the viewer's two-minute wait.
  onStage('Checking the image proxy');
  await preflightIdcSeries(studyInstanceUID, seriesUIDs);
  try {
    await openIdc(studyInstanceUID, seriesUIDs, annotations, label, onStage, names);
    clearStudyErrors();
  } catch (e) {
    if (isSupersededOpen(e)) return;
    const m = /^Timed out waiting for OHIF to display the study: (.*)$/s.exec((e as Error).message);
    if (m) throw new Error(`the viewer did not show the study: ${m[1]}`);
    throw e;
  }
}

function setVolumeFrom(ds: OhifDisplaySet, meta: VolumeRecord['meta'], spacingWarning: string | null): void {
  if (!current) return;
  const orientationUnknown = sourceVolumes[ds.SeriesInstanceUID]?.orientationUnknown;
  useAppStore.getState().setVolume({
    ...current,
    // Local DICOM: name the series on screen from its metadata.
    ...(current.origin === 'local' && current.sourceFormat === 'dicom' ? { name: dicomSeriesLabel(ds) } : {}),
    studyInstanceUID: ds.StudyInstanceUID,
    seriesInstanceUID: ds.SeriesInstanceUID,
    displaySetInstanceUID: ds.displaySetInstanceUID,
    meta,
    ...(spacingWarning ? { spacingWarning } : {}),
    ...(orientationUnknown ? { orientationWarning: ORIENTATION_UNKNOWN_WARNING } : {}),
  });
}

/** Counts the syncs that reached the store update: only the latest one sets it. */
let syncSeq = 0;

/**
 * Point the store's `volume` at the series in OHIF's active viewport.
 * No-op when nothing (or a non-image series such as a SEG) is shown.
 */
export async function syncActiveSeries(force = false): Promise<void> {
  if (!current) return;
  // While a study opens, OHIF announces its display sets before `current`
  // describes it: the open syncs once it has finished.
  if (!force && ohifBridge.isOpening()) return;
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
  // Reading every slice's geometry, then their spacing, then setting the
  // store (whose listeners save, and whose render names the study) took one
  // long task (#240): each is a task of its own. A sync started meanwhile is
  // the newer one and sets the store instead.
  const sync = ++syncSeq;
  await nextTask();
  if (sync !== syncSeq) return;
  const spacingWarning = ohifBridge.spacingWarningOf(ds);
  await nextTask();
  if (sync !== syncSeq) return;
  setVolumeFrom(ds, meta, spacingWarning);
}

/** Open the current study again from what is still in memory. */
async function reopen(): Promise<void> {
  const r = lastOpen;
  if (!r) throw new Error('The study is no longer in the viewer. Open it again.');
  if (r.kind === 'local') await openLocal(r.files, r.modality);
  else await openIdc(r.studyInstanceUID, r.seriesInstanceUIDs, r.annotations, r.name, undefined, r.names);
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
  const busy = () => ohifBridge.isOpening() || showingAnnotations > 0;
  if (busy()) return null;
  const ds = await ohifBridge.waitForSeriesShown(v.seriesInstanceUID, opts.waitMs ?? 20_000);
  if (ds) {
    await syncActiveSeries(true);
    syncSegmentations();
    // OHIF restores its route on slice 0; show the middle as on open. Not
    // while an open or an annotation series is replacing the viewport.
    if (!busy()) await ohifBridge.jumpToMiddleSlice();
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
 * What opens the open study again without the user choosing files (#152):
 * an example (shipped, or downloaded and kept on this device), or a public
 * archive study by its UIDs. Null for a file of one's own, and when nothing
 * is open.
 */
export function restoreTargetOfOpenStudy(): RestoreTarget | null {
  const r = lastOpen;
  if (!r || !current) return null;
  if (r.kind === 'idc') {
    const images = r.seriesInstanceUIDs.filter((u) => !r.annotations.includes(u));
    return { kind: 'idc', studyInstanceUID: r.studyInstanceUID, seriesInstanceUID: images[0] ?? null };
  }
  const hint = r.files.length === 1 ? r.files[0]!.hint : '';
  return hint.startsWith('example:') ? { kind: 'example', exampleId: hint.slice('example:'.length) } : null;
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

/**
 * Close the open study and empty the viewer (OHIF restarts with nothing
 * loaded; unsaved segmentations go with it). Used when the profile changes:
 * the next user must not see the previous user's study.
 */
export function closeViewerStudy(): void {
  closeStudy();
  ohifBridge.clearViewer();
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
  useAppStore.getState().setReturnTo(null);
}
