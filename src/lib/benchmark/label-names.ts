/**
 * Names for the label values of a scored mask, so the per-label score table
 * reads "bright_voxels" rather than "1". Names come from the model manifest
 * (`output.labels`) or from the segments of a viewer segmentation. Pure.
 */

/** Label value → name, as a manifest's `output.labels` or a segmentation's segments give it. */
export type LabelNames = Readonly<Record<number, string>>;

/** Segments of a viewer segmentation ({index, label}) as a label value → name map; blank names are dropped. */
export function segmentNameMap(segments: readonly { index: number; label: string }[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const s of segments) if (s.label.trim()) out[s.index] = s.label.trim();
  return out;
}

/** The first name any source gives the label (prediction first), else "Label n". */
export function labelName(label: number, sources: readonly (LabelNames | undefined)[]): string {
  for (const names of sources) {
    const n = names?.[label];
    if (n && n.trim()) return n.trim();
  }
  return `Label ${label}`;
}
