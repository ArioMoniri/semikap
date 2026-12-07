/** Per-label voxel counts and volumes of a label map (for the Export panel). */
import type { Vec3 } from '../ohif/geometry';

export interface LabelStat {
  index: number;
  label: string;
  voxels: number;
  /** Volume in millilitres. */
  ml: number;
}

export function labelStats(
  labels: ArrayLike<number>,
  spacing: Vec3,
  segments: { index: number; label: string }[]
): LabelStat[] {
  const counts = new Map<number, number>();
  for (let i = 0; i < labels.length; i++) {
    const v = labels[i]!;
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  for (const s of segments) if (!counts.has(s.index)) counts.set(s.index, 0);
  const voxMl = (spacing[0] * spacing[1] * spacing[2]) / 1000;
  const names = new Map(segments.map((s) => [s.index, s.label]));
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, voxels]) => ({
      index,
      label: names.get(index) ?? `Label ${index}`,
      voxels,
      ml: Number((voxels * voxMl).toPrecision(12)),
    }));
}
