/**
 * The series shown in the viewer as a foundation-model `ImageSource`: one image
 * per axial slice. Voxels are read once, on the first `get`, so creating the
 * source is free; local NIfTI / NRRD files use their own array, DICOM and IDC
 * series are read from OHIF.
 */

import type { ImageSource, PixelArray } from '../foundation/image-source';
import { volumeSliceSource } from '../foundation/image-source';

export interface SeriesVoxels {
  voxels: PixelArray;
  dims: [number, number, number];
}

export function lazySeriesSource(
  label: string,
  sliceCount: number,
  load: () => Promise<SeriesVoxels>,
  window?: { level: number; width: number }
): ImageSource {
  let inner: Promise<ImageSource> | null = null;
  return {
    label,
    count: sliceCount,
    get(i) {
      inner ??= load().then((v) => {
        if (v.dims[2] !== sliceCount) {
          throw new Error(`The series now has ${v.dims[2]} slices, not ${sliceCount}. Reopen it and try again.`);
        }
        return volumeSliceSource({ label, voxels: v.voxels, dims: v.dims, ...(window ? { window } : {}) });
      });
      inner.catch(() => {
        inner = null;
      });
      return inner.then((s) => s.get(i));
    },
  };
}
