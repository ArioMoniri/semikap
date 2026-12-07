/**
 * Which voxel grid an exported mask is written on.
 *
 * OHIF stores segmentations on its display grid: the DICOM series TAMIAS
 * converted a NIfTI / NRRD file into, in OHIF's slice order and LPS. For a
 * local NIfTI / NRRD source the export maps the mask back onto the file's
 * own grid (shape, voxel order and affine), so `nib.load(mask)` lines up
 * array-to-array with `nib.load(input)`. The two grids differ only by axis
 * permutation and flips, so the nearest-neighbour mapping is exact.
 * DICOM and IDC series have no file grid and export on the display grid.
 */
import { resampleLabelsToGeometry } from '../ohif/bridge-core';
import { affineRasToLps, geometryToAffine, type Affine, type Vec3, type VolumeGeometry } from '../ohif/geometry';
import { lpsAffineToRas } from '../inference/orientation';

export interface ExportMask {
  labels: Uint8Array | Uint16Array;
  dims: Vec3;
  /** Voxel → RAS (NIfTI sform). */
  affineRas: Affine;
}

/** VolumeGeometry (LPS) of a voxel→RAS affine. Columns keep their exact length. */
export function geometryFromRasAffine(affineRas: Affine, dims: Vec3): VolumeGeometry {
  const lps = affineRasToLps(affineRas);
  const spacing = [0, 1, 2].map((c) => Math.hypot(lps[0]![c]!, lps[1]![c]!, lps[2]![c]!) || 1) as Vec3;
  const direction: number[] = [];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) direction.push(lps[r]![c]! / spacing[c]!);
  return { dims: [...dims] as Vec3, spacing, origin: [lps[0]![3]!, lps[1]![3]!, lps[2]![3]!], direction };
}

export function maskForExport(
  seg: VolumeGeometry & { labels: Uint8Array | Uint16Array },
  source: { dims: Vec3; affineRas: Affine } | null
): ExportMask {
  if (!source) {
    return { labels: seg.labels, dims: [...seg.dims] as Vec3, affineRas: lpsAffineToRas(geometryToAffine(seg)) };
  }
  const labels = resampleLabelsToGeometry(
    { labels: seg.labels, dims: seg.dims, affineRas: lpsAffineToRas(geometryToAffine(seg)) },
    geometryFromRasAffine(source.affineRas, source.dims)
  );
  return { labels, dims: [...source.dims] as Vec3, affineRas: source.affineRas.map((r) => r.slice()) };
}
