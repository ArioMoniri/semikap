/**
 * Names for the label values of a scored mask, so the per-label score table
 * reads "bright_voxels" rather than "1". Names come from the model manifest
 * (`output.labels`) or from the segments of a viewer segmentation. With a
 * label schema, masks are first mapped onto the schema's values. Pure.
 */

import { SchemaAligner, type LabelMatch, type LabelSchema } from '../labels/schema';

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

/**
 * Bring masks scored against each other (a prediction and its reference, or
 * several readers) onto one label schema, so "liver" is compared with "liver"
 * whatever value each file gives it. Each mask needs its own value → name
 * map; labels the schema does not know are paired by name between the masks.
 */
export function alignToLabelSchema(
  masks: ReadonlyArray<{ mask: ArrayLike<number>; names?: LabelNames }>,
  schema: LabelSchema
): Array<{ mask: Uint8Array<ArrayBuffer>; names: Record<number, string>; matches: LabelMatch[] }> {
  const aligner = new SchemaAligner(schema);
  return masks.map((m) => aligner.align(m.mask, m.names ?? {}));
}
