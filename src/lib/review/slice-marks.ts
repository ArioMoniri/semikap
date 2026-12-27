/**
 * Slices of a label marked "to check" on the slice map (#129): a tool that
 * carried a mask onto other slices (propagation, #130) marks them here, and
 * the slice map draws them hatched until they are cleared.
 *
 * Kept in memory only, for the study on screen: marks name a segmentation by
 * the viewer's id, which changes when the viewer restarts.
 */
import type { VoxelAxis } from '../ohif/planes';

export interface SliceMarksInput {
  segmentationId: string;
  /** The segment (label value) the slices belong to. */
  segmentIndex: number;
  /** The voxel axis the slice numbers are along (bridge numbering, 2 for the series' own images). */
  axis: VoxelAxis;
  /** Slices to mark, counted from 0 as the bridge counts them. */
  slices: readonly number[];
  /** What the mark means, in a few words. Default "to check". */
  note?: string;
}

export interface SliceMarks {
  slices: number[];
  note: string;
}

const DEFAULT_NOTE = 'to check';
const marks = new Map<string, SliceMarks>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (segmentationId: string, segmentIndex: number, axis: VoxelAxis) => `${segmentationId}\u0000${segmentIndex}\u0000${axis}`;

function changed(): void {
  version++;
  for (const cb of [...listeners]) cb();
}

/** Mark slices of a label "to check", replacing the marks it had along that axis. An empty list clears them. */
export function setSliceMarks(input: SliceMarksInput): void {
  const key = keyOf(input.segmentationId, input.segmentIndex, input.axis);
  const slices = [...new Set(input.slices.filter((s) => Number.isInteger(s) && s >= 0))].sort((a, b) => a - b);
  if (slices.length) marks.set(key, { slices, note: input.note?.trim() || DEFAULT_NOTE });
  else marks.delete(key);
  changed();
}

/**
 * Clear marks: of one label (`segmentIndex`), of a whole segmentation, or
 * all of them when nothing is named.
 */
export function clearSliceMarks(which: { segmentationId?: string; segmentIndex?: number } = {}): void {
  let any = false;
  for (const key of [...marks.keys()]) {
    const [id, index] = key.split('\u0000');
    if (which.segmentationId !== undefined && id !== which.segmentationId) continue;
    if (which.segmentIndex !== undefined && Number(index) !== which.segmentIndex) continue;
    marks.delete(key);
    any = true;
  }
  if (any || which.segmentationId === undefined) changed();
}

/** The marked slices of a label along an axis, or null. */
export function sliceMarksFor(segmentationId: string, segmentIndex: number, axis: VoxelAxis): SliceMarks | null {
  return marks.get(keyOf(segmentationId, segmentIndex, axis)) ?? null;
}

/** Called after every change; returns the function that stops it. */
export function subscribeSliceMarks(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** A number that changes with every change of the marks (for useSyncExternalStore). */
export function sliceMarksVersion(): number {
  return version;
}
