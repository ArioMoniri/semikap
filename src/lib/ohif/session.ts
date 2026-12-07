/**
 * Shell-side session glue: opens studies in OHIF through the bridge and
 * mirrors what OHIF shows (active series, segmentations) into the app store
 * so panels can react to it.
 */
import { useAppStore } from '../state/store';
import { detectSourceFormat, type Modality, type SourceFormat } from '../../types';
import type { PickedFile } from '../fs/filesystem';
import { volumeMetaFromGeometry } from './bridge-core';
import { ohifBridge } from './instance';

interface OpenStudyInfo {
  name: string;
  source: PickedFile | null;
  sourceFormat: SourceFormat;
  origin: 'local' | 'idc';
}

let current: OpenStudyInfo | null = null;

const MODALITIES: readonly Modality[] = ['CT', 'MR', 'PT', 'XR', 'US'];

/** Open picked / dropped / example files in OHIF. Returns per-file warnings. */
export async function openLocalFiles(files: PickedFile[]): Promise<string[]> {
  if (files.length === 0) return [];
  const { study } = await ohifBridge.openLocal(files.map((f) => ({ name: f.name, bytes: f.bytes })));
  const first = files[0]!;
  const fmt = detectSourceFormat(first.name);
  current = {
    name: study.name,
    source: first,
    sourceFormat: study.kind === 'dicom' ? 'dicom' : fmt,
    origin: 'local',
  };
  await syncActiveSeries(true);
  return study.warnings;
}

/** Open an IDC study (optionally one series) through OHIF's IDC data source. */
export async function openIdcSeries(studyInstanceUID: string, seriesInstanceUID: string | null, name: string): Promise<void> {
  await ohifBridge.openIdcStudy(studyInstanceUID, seriesInstanceUID ? [seriesInstanceUID] : []);
  current = { name, source: null, sourceFormat: 'dicom', origin: 'idc' };
  await syncActiveSeries(true);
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
  store.setVolume({
    ...current,
    studyInstanceUID: ds.StudyInstanceUID,
    seriesInstanceUID: ds.SeriesInstanceUID,
    displaySetInstanceUID: ds.displaySetInstanceUID,
    meta,
  });
}

export function syncSegmentations(): void {
  useAppStore.getState().setSegmentations(ohifBridge.listSegmentations());
}

/** Forget the open study (the viewer keeps showing it until the next open). */
export function closeStudy(): void {
  current = null;
  useAppStore.getState().setVolume(null);
  useAppStore.getState().setSegmentations([]);
}
