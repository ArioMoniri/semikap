/**
 * The series open in Radiology as an `ImageSource` of axial slices, for the
 * foundation models (Library workspace) and embedding drift (Monitoring). Null
 * when nothing is open. Slices are read lazily from the local copy or the
 * viewer; nothing leaves the device.
 */

import { useMemo } from 'react';
import type { ImageSource } from '../foundation/image-source';
import { useAppStore } from '../state/store';
import { selectVolume, useAppStoreLater } from '../state/use-app-store-later';
import { ohifBridge } from './instance';
import { lazySeriesSource } from './series-source';
import { sourceVolumeFor } from './session';
import { displayReorders, displayVolume } from './nifti-to-dicom';
import type { ScalarVolume } from './volume-readers';

/**
 * Axial slices of a NIfTI / NRRD file as the viewer draws them (A at the top,
 * patient's right on the left), not in the file's own in-plane order (issue
 * #150): slice k is the stored DICOM frame k.
 */
export function localSeriesVoxels(local: ScalarVolume): { voxels: ScalarVolume['voxels']; dims: [number, number, number] } {
  const shown = displayVolume(local);
  return { voxels: shown.voxels, dims: shown.dims };
}

/**
 * Whether the open series comes from a local NIfTI / NRRD file whose slices
 * are turned for display (so they differ from those of versions before #150).
 */
export function currentSeriesReordered(): boolean {
  const volume = useAppStore.getState().volume;
  const local = volume ? sourceVolumeFor(volume.seriesInstanceUID) : null;
  return !!local && displayReorders(local.affineRas);
}

export function useCurrentSeriesSource(): ImageSource | null {
  // The open study, in a render after the one that shows it (#240).
  const volume = useAppStoreLater(selectVolume);
  return useMemo(() => {
    if (!volume) return null;
    const { seriesInstanceUID, displaySetInstanceUID } = volume;
    return lazySeriesSource(volume.name, volume.meta.dims[2], async () => {
      const local = sourceVolumeFor(seriesInstanceUID);
      if (local) return localSeriesVoxels(local);
      const v = await ohifBridge.getVolume(displaySetInstanceUID);
      return { voxels: v.voxels, dims: v.dims };
    });
  }, [volume]);
}
