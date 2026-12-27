/**
 * On which slices each label is drawn (#129): the slice map under the viewer
 * is drawn from this.
 *
 * A label volume is stored x fastest, then y, then z (the series' voxel
 * grid, as the viewer bridge reads it), and a slice is a plane of that grid
 * along one voxel axis: 0 for sagittal columns, 1 for coronal rows, 2 for the
 * images of the series. Slice numbers here start at 0, as the bridge counts
 * them; a person reads them from 1.
 */
import type { VoxelAxis } from '../ohif/planes';

type Grid = readonly [number, number, number];

export interface LabelSliceProfile {
  /** The label value in the volume. */
  label: number;
  /** Slices the label is on, in order. */
  slices: number[];
  first: number;
  last: number;
  /** How many slices it is on (`slices.length`). */
  count: number;
  /** Runs of slices without the label between its first and last, each as [from, to], both included. */
  gaps: Array<[number, number]>;
}

/** How many gaps a label has. */
export function gapCount(p: Pick<LabelSliceProfile, 'gaps'>): number {
  return p.gaps.length;
}

/** "no gaps", "1 gap", "3 gaps". */
export function gapText(n: number): string {
  return n === 0 ? 'no gaps' : `${n} ${n === 1 ? 'gap' : 'gaps'}`;
}

/** A 32-bit view of a byte or 16-bit typed array that lines up on whole words, else null. */
function wordsOf(a: ArrayLike<number>): Uint32Array | null {
  if (!(a instanceof Uint8Array || a instanceof Uint16Array)) return null;
  if (a.byteOffset % 4 !== 0 || a.byteLength % 4 !== 0) return null;
  return new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4);
}

/** The slices of a presence list, with first, last, count and gaps. */
function profileOf(label: number, on: Uint8Array): LabelSliceProfile | null {
  const slices: number[] = [];
  const gaps: Array<[number, number]> = [];
  for (let i = 0; i < on.length; i++) {
    if (!on[i]) continue;
    const prev = slices.at(-1);
    if (prev !== undefined && i > prev + 1) gaps.push([prev + 1, i - 1]);
    slices.push(i);
  }
  if (!slices.length) return null;
  return { label, slices, first: slices[0]!, last: slices.at(-1)!, count: slices.length, gaps };
}

/**
 * Builds the profiles a slice of the series (axis 2) at a time, so a caller
 * can read the slices one by one and hand control back between them, and
 * gives the profile along any of the axes it was asked to follow.
 */
export class SliceProfileSweep {
  private readonly on = new Map<number, Uint8Array[]>();
  private readonly axes: readonly VoxelAxis[];

  constructor(
    readonly dims: Grid,
    axes: readonly VoxelAxis[] = [0, 1, 2]
  ) {
    this.axes = axes;
  }

  private presence(label: number): Uint8Array[] {
    let p = this.on.get(label);
    if (!p) {
      p = [0, 1, 2].map((a) => new Uint8Array(this.axes.includes(a as VoxelAxis) ? this.dims[a]! : 0));
      this.on.set(label, p);
    }
    return p;
  }

  /** Add slice `z` of the series: its labels row by row (x fastest), `dims[0] × dims[1]` of them. */
  addSlice(z: number, plane: ArrayLike<number>): void {
    const [nx, ny] = this.dims;
    if (plane.length !== nx * ny) throw new Error('The slice does not match the grid');
    const wantX = this.axes.includes(0);
    const wantY = this.axes.includes(1);
    const wantZ = this.axes.includes(2);
    let last = 0;
    let p: Uint8Array[] = [];
    const mark = (i: number, v: number) => {
      if (v !== last) {
        last = v;
        p = this.presence(v);
      }
      if (wantZ) p[2]![z] = 1;
      if (wantX || wantY) {
        const y = (i / nx) | 0;
        if (wantX) p[0]![i - y * nx] = 1;
        if (wantY) p[1]![y] = 1;
      }
    };
    // Most of a slice is background: look at four bytes at once and skip the words that are all zero.
    const words = wordsOf(plane);
    if (words) {
      const step = 4 / (plane as Uint8Array).BYTES_PER_ELEMENT;
      for (let w = 0; w < words.length; w++) {
        if (words[w] === 0) continue;
        for (let i = w * step, end = i + step; i < end; i++) {
          const v = plane[i]!;
          if (v !== 0) mark(i, v);
        }
      }
      return;
    }
    for (let i = 0; i < plane.length; i++) {
      const v = plane[i]!;
      if (v !== 0) mark(i, v);
    }
  }

  /** Each label found, in label order, along `axis`. */
  profile(axis: VoxelAxis): LabelSliceProfile[] {
    if (!this.axes.includes(axis)) throw new Error('This sweep did not follow that axis');
    return [...this.on.keys()]
      .sort((a, b) => a - b)
      .flatMap((label) => profileOf(label, this.on.get(label)![axis]!) ?? []);
  }
}

/**
 * Per label of `labels` (0 is background): the slices along `axis` it is
 * on, its first and last, how many, and its gaps. Labels without a voxel are
 * left out; an empty volume gives an empty list.
 */
export function sliceProfile(labels: ArrayLike<number>, dims: Grid, axis: VoxelAxis): LabelSliceProfile[] {
  const per = dims[0] * dims[1];
  if (labels.length !== per * dims[2]) throw new Error('The labels do not match the grid');
  const sweep = new SliceProfileSweep(dims, [axis]);
  const view = labels as Uint8Array;
  for (let z = 0; z < dims[2]; z++) {
    sweep.addSlice(z, typeof view.subarray === 'function' ? view.subarray(z * per, (z + 1) * per) : Array.prototype.slice.call(labels, z * per, (z + 1) * per));
  }
  return sweep.profile(axis);
}
