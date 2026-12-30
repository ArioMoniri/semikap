/**
 * Per-label size of a label map, for the Export step's table, its copy
 * button and the labels file: voxel count, volume, the slices the label is
 * on, and who made it.
 *
 * Volume is the voxel count times the volume of one voxel of the grid the
 * mask lies on. One voxel is the parallelepiped spanned by the grid's three
 * steps, so its volume is |det| of the voxel-to-world matrix: the product of
 * the spacings when the axes are perpendicular (rotated or not), and less
 * than that when the slice step is not perpendicular to the slice plane
 * (a CT gantry tilt).
 *
 * Slices are counted along the grid's own slice axis (k, the stack the
 * viewer scrolls through), whatever its direction in the patient. They are
 * 0-based here and shown from 1, as the viewer numbers them.
 *
 * Pure: no OHIF or DOM access.
 */
import type { Vec3, VolumeGeometry } from '../ohif/geometry';
import type { SegmentOrigin } from '../ohif/seg-provenance';
import { maxOf } from '../stats/extent';

/** The voxel grid a label map lies on. */
export interface LabelGrid {
  /** Voxels along i (columns), j (rows) and k (slices, in the order the viewer shows them). */
  dims: Vec3;
  /** Step along i, j and k in mm; null when it is not known (then there are no volumes). */
  spacing: Vec3 | null;
  /** Row-major 3×3: the i, j and k directions as unit vectors. Without it the axes count as perpendicular. */
  direction?: readonly number[];
}

export interface LabelStat {
  index: number;
  label: string;
  voxels: number;
  /** Volume in millilitres; null when the grid's spacing is not known. */
  ml: number | null;
  /** First slice the label is on (0-based, along k); null for an empty label. */
  firstSlice: number | null;
  /** Last slice the label is on (0-based, along k); null for an empty label. */
  lastSlice: number | null;
  /** Slices the label is on; fewer than last − first + 1 when slices in between are empty. */
  sliceCount: number;
}

/**
 * Volume of one voxel in mm³, or null when the spacing is not known: missing,
 * zero, negative or not a number, or directions that span no volume.
 */
export function voxelVolumeMm3(grid: Pick<LabelGrid, 'spacing' | 'direction'>): number | null {
  const s = grid.spacing;
  if (!s || s.length !== 3 || !s.every((v) => Number.isFinite(v) && v > 0)) return null;
  const d = grid.direction;
  if (!d) return s[0] * s[1] * s[2];
  if (d.length !== 9 || !d.every((v) => Number.isFinite(v))) return null;
  // i · (j × k): 1 for perpendicular axes, cos(tilt) for a sheared stack.
  // DICOM writes direction cosines with a few decimals, so they are not
  // exactly unit length; dividing by the lengths keeps that out of the volume.
  const lengths = Math.hypot(d[0]!, d[1]!, d[2]!) * Math.hypot(d[3]!, d[4]!, d[5]!) * Math.hypot(d[6]!, d[7]!, d[8]!);
  if (!(lengths > 1e-9)) return null;
  const triple =
    d[0]! * (d[4]! * d[8]! - d[5]! * d[7]!) - d[1]! * (d[3]! * d[8]! - d[5]! * d[6]!) + d[2]! * (d[3]! * d[7]! - d[4]! * d[6]!);
  const volume = (s[0] * s[1] * s[2] * Math.abs(triple)) / lengths;
  return volume > 1e-9 ? volume : null;
}

/**
 * The grid of a viewer geometry, with the spacing dropped when the slice
 * step cannot be trusted: the series' slices are unevenly spaced or all lie
 * at one position (`spacingWarning`, from `sliceSpacingWarning`, the viewer
 * bridge's own check), or there is one slice only, so the step to the next
 * slice was never measured.
 */
export function measuredGrid(geometry: Pick<VolumeGeometry, 'dims' | 'spacing' | 'direction'>, spacingWarning: string | null): LabelGrid {
  const known = !spacingWarning && geometry.dims[2] > 1;
  return { dims: geometry.dims, spacing: known ? geometry.spacing : null, direction: geometry.direction };
}

/**
 * The same grid with the exact steps of the file it came from.
 *
 * A local NIfTI or NRRD file is shown as a DICOM series TAMIAS converted,
 * and DICOM keeps spacing and direction to six decimals. The viewer's grid
 * is the file's voxel lattice with axes swapped or flipped, so each viewer
 * axis is one column of the file's affine: this takes the step and the
 * direction of that column. Returns `grid` unchanged when the spacing is not
 * known, or when the file's lattice is not the viewer's (so a wrong file can
 * never change the numbers).
 */
export function gridOnSource(grid: LabelGrid, source: { dims: Vec3; affineRas: readonly (readonly number[])[] } | null): LabelGrid {
  const d = grid.direction;
  if (!source || !grid.spacing || !d || d.length !== 9) return grid;
  // Columns of the affine in LPS (RAS with x and y negated), and their lengths.
  const cols = [0, 1, 2].map((c) => [-(source.affineRas[0]?.[c] ?? NaN), -(source.affineRas[1]?.[c] ?? NaN), source.affineRas[2]?.[c] ?? NaN]);
  const lens = cols.map((c) => Math.hypot(c[0]!, c[1]!, c[2]!));
  if (!lens.every((l) => Number.isFinite(l) && l > 0)) return grid;
  const used = new Set<number>();
  const spacing: Vec3 = [0, 0, 0];
  const direction: number[] = [];
  for (let a = 0; a < 3; a++) {
    const axis = [d[a * 3]!, d[a * 3 + 1]!, d[a * 3 + 2]!];
    const axisLen = Math.hypot(axis[0]!, axis[1]!, axis[2]!);
    let best = -1;
    let bestCos = 0;
    for (let c = 0; c < 3; c++) {
      if (used.has(c)) continue;
      const cos = (axis[0]! * cols[c]![0]! + axis[1]! * cols[c]![1]! + axis[2]! * cols[c]![2]!) / (axisLen * lens[c]!);
      if (Math.abs(cos) > Math.abs(bestCos)) {
        best = c;
        bestCos = cos;
      }
    }
    // Same lattice: the column runs along the viewer axis, with its length and its voxel count.
    const same =
      best >= 0 &&
      Math.abs(bestCos) > 0.9999 &&
      Math.abs(lens[best]! - grid.spacing[a]) <= 1e-4 * lens[best]! + 1e-5 &&
      source.dims[best] === grid.dims[a];
    if (!same) return grid;
    used.add(best);
    spacing[a] = lens[best]!;
    const sign = bestCos < 0 ? -1 : 1;
    direction.push(...cols[best]!.map((v) => (sign * v) / lens[best]! || 0));
  }
  return { dims: grid.dims, spacing, direction };
}

/* --------------------------------- count --------------------------------- */

/** Running per-label counts; one entry per possible label value. */
interface Tally {
  voxels: Float64Array;
  first: Int32Array;
  last: Int32Array;
  slices: Int32Array;
}

function newTally(size: number): Tally {
  return { voxels: new Float64Array(size), first: new Int32Array(size).fill(-1), last: new Int32Array(size).fill(-1), slices: new Int32Array(size) };
}

/** Count the voxels of slices `k0` (inclusive) to `k1` (exclusive) into `t`. */
function tallySlices(labels: ArrayLike<number>, per: number, k0: number, k1: number, t: Tally): void {
  const { voxels, first, last, slices } = t;
  const size = voxels.length;
  // Label maps are mostly background. For 8- and 16-bit maps, four bytes are
  // read at once and skipped when they are all zero.
  const typed = labels instanceof Uint8Array || labels instanceof Uint16Array ? labels : null;
  const bytes = typed ? typed.BYTES_PER_ELEMENT : 0;
  const perWord = typed ? 4 / bytes : 0;
  // The word view starts at the first 4-byte boundary at or after the array's start.
  const lead = typed ? ((4 - (typed.byteOffset % 4)) % 4) / bytes : 0;
  const words =
    typed && Number.isInteger(lead) && typed.length >= lead + perWord
      ? new Uint32Array(typed.buffer, typed.byteOffset + lead * bytes, Math.floor((typed.length - lead) / perWord))
      : null;

  for (let k = k0; k < k1; k++) {
    const hit = (v: number) => {
      if (v >= size || v < 0 || v !== (v | 0)) return;
      voxels[v] = voxels[v]! + 1;
      if (last[v] !== k) {
        if (first[v]! < 0) first[v] = k;
        last[v] = k;
        slices[v] = slices[v]! + 1;
      }
    };
    let p = k * per;
    const end = p + per;
    if (words) {
      // Up to the next word boundary one voxel at a time, then word by word.
      while (p < end && (p - lead) % perWord !== 0) {
        const v = labels[p++]!;
        if (v !== 0) hit(v);
      }
      for (let w = (p - lead) / perWord; p + perWord <= end; w++, p += perWord) {
        if (words[w] === 0) continue;
        for (let q = p; q < p + perWord; q++) {
          const v = labels[q]!;
          if (v !== 0) hit(v);
        }
      }
    }
    for (; p < end; p++) {
      const v = labels[p]!;
      if (v !== 0) hit(v);
    }
  }
}

function checkGrid(labels: ArrayLike<number>, grid: LabelGrid): number {
  const [nx, ny, nz] = grid.dims;
  if (labels.length !== nx * ny * nz) {
    throw new Error(`Label map of ${labels.length} voxels does not match its grid (${nx} × ${ny} × ${nz})`);
  }
  return nx * ny;
}

const tallySize = (labels: ArrayLike<number>) => (labels instanceof Uint8Array ? 256 : 65536);

function rowsOf(t: Tally, grid: LabelGrid, segments: readonly { index: number; label: string }[]): LabelStat[] {
  const voxMm3 = voxelVolumeMm3(grid);
  const names = new Map(segments.map((s) => [s.index, s.label]));
  const present = new Set<number>(names.keys());
  for (let v = 1; v < t.voxels.length; v++) if (t.voxels[v]! > 0) present.add(v);
  return [...present]
    .sort((a, b) => a - b)
    .map((index) => {
      const voxels = t.voxels[index] ?? 0;
      return {
        index,
        // A segment with a blank name is called after its value, as one with no segment is.
        label: names.get(index)?.trim() || `Label ${index}`,
        voxels,
        ml: voxMm3 === null ? null : Number(((voxels * voxMm3) / 1000).toPrecision(12)),
        firstSlice: voxels > 0 ? t.first[index]! : null,
        lastSlice: voxels > 0 ? t.last[index]! : null,
        sliceCount: t.slices[index] ?? 0,
      };
    });
}

/**
 * One row per label value in the map or named in `segments` (a segment that
 * was erased keeps its row, with zero voxels), sorted by value.
 */
export function labelStats(labels: ArrayLike<number>, grid: LabelGrid, segments: readonly { index: number; label: string }[]): LabelStat[] {
  const per = checkGrid(labels, grid);
  const t = newTally(tallySize(labels));
  tallySlices(labels, per, 0, grid.dims[2], t);
  return rowsOf(t, grid, segments);
}

export interface ChunkOptions {
  /** Longest stretch of counting before control goes back to the page (default 8 ms). */
  budgetMs?: number;
  /** Stops the count: the promise rejects with an AbortError. */
  signal?: AbortSignal;
  /** Clock and pause, replaceable in tests. */
  now?: () => number;
  pause?: () => Promise<void>;
}

/** A macrotask, so input and painting get a turn. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * {@link labelStats} for the page's main thread: the same rows, counted a
 * few slices at a time, handing control back whenever `budgetMs` has passed
 * so a large volume never holds up typing, scrolling or painting.
 */
export async function labelStatsChunked(
  labels: ArrayLike<number>,
  grid: LabelGrid,
  segments: readonly { index: number; label: string }[],
  opts: ChunkOptions = {}
): Promise<LabelStat[]> {
  const { budgetMs = 8, signal, now = () => performance.now(), pause = nextTask } = opts;
  const per = checkGrid(labels, grid);
  const nz = grid.dims[2];
  const t = newTally(tallySize(labels));
  // About 64 KiB of voxels between looks at the clock.
  const step = Math.max(1, Math.floor(65536 / Math.max(1, per)));
  let started = now();
  for (let k = 0; k < nz; k += step) {
    tallySlices(labels, per, k, Math.min(nz, k + step), t);
    if (k + step < nz && now() - started >= budgetMs) {
      await pause();
      if (signal?.aborted) throw new DOMException('The label count was cancelled', 'AbortError');
      started = now();
    }
  }
  return rowsOf(t, grid, segments);
}

/* ------------------------------ table text ------------------------------ */

/** Who made a label, as the table says it. */
export type OriginWord = 'hand' | 'tool' | 'tool, edited' | 'assisted' | 'not recorded';

/**
 * A label's origin in plain words, from the record TAMIAS keeps of what it
 * wrote (`segmentOrigins`):
 *
 *  - "hand": recorded as drawn by a person (a segment added by hand to a
 *    segmentation TAMIAS wrote);
 *  - "tool": a model's output, as it was written;
 *  - "tool, edited": a model's output a person has changed since;
 *  - "assisted": the output of a tool a person steered (a click model). Hand
 *    edits after it are not told apart, so it stays "assisted";
 *  - "not recorded": no record. TAMIAS did not write the label: it was drawn
 *    with the viewer's own brush or tools, or opened from a file (a DICOM-SEG
 *    a model wrote too). It is never counted as "hand".
 */
export function originWord(origin: SegmentOrigin | undefined): OriginWord {
  if (!origin) return 'not recorded';
  if (origin.type === 'MANUAL') return 'hand';
  if (origin.algorithm?.type === 'SEMIAUTOMATIC') return 'assisted';
  return origin.type === 'AUTOMATIC' ? 'tool' : 'tool, edited';
}

/** First and last slice as the viewer numbers them (from 1): "41–97", "8", or a dash for an empty label. */
export function sliceRangeText(s: Pick<LabelStat, 'firstSlice' | 'lastSlice'>): string {
  if (s.firstSlice === null || s.lastSlice === null) return '—';
  return s.firstSlice === s.lastSlice ? String(s.firstSlice + 1) : `${s.firstSlice + 1}–${s.lastSlice + 1}`;
}

/**
 * The slice count, for a label that skips slices between its first and last
 * ("(3 slices)"): the range alone ("1–154") would read as every slice in it.
 * Empty when there is no gap.
 */
export function sliceGapText(s: Pick<LabelStat, 'firstSlice' | 'lastSlice' | 'sliceCount'>): string {
  if (s.firstSlice === null || s.lastSlice === null || s.sliceCount >= s.lastSlice - s.firstSlice + 1) return '';
  return `(${s.sliceCount} ${s.sliceCount === 1 ? 'slice' : 'slices'})`;
}

/** Decimals a volume needs: three under 1 mL, two under 100 mL, one above. */
function decimalsFor(ml: number): number {
  return ml < 1 ? 3 : ml < 100 ? 2 : 1;
}

/** At most this many digits in a volume cell, so the column stays narrow enough for the side panel. */
const MAX_DIGITS = 6;

/**
 * Decimals for a whole column of volumes: as many as its smallest non-empty
 * volume needs, but no more than leave {@link MAX_DIGITS} digits for the
 * largest ("1523.44" and "0.08", not "1523.440" and "0.078"). Every cell is
 * then padded to this many places (see {@link formatMl}), so the numbers line
 * up on the point. Empty labels and unknown volumes do not count; 2 when
 * none is left.
 */
export function mlDecimals(volumes: readonly (number | null)[]): number {
  const known = volumes.filter((v): v is number => v !== null && v > 0);
  if (!known.length) return 2;
  const intDigits = String(Math.floor(maxOf(known))).length;
  return Math.max(1, Math.min(maxOf(known.map(decimalsFor)), MAX_DIGITS - intDigits));
}

/** U+2007 FIGURE SPACE: as wide as a digit in tabular figures, so padding keeps the points aligned. */
const FIGURE_SPACE = '\u2007';

/**
 * Millilitres for the table: the digits the value needs (three under 1 mL,
 * two under 100 mL, one above), no more than `decimals`, then padded with
 * figure spaces to `decimals` places so a column lines up on the point
 * without showing digits that mean nothing ("1523.4" beside "2.08"). A label
 * that has voxels never reads as zero: below the last place it reads "<0.001".
 */
export function formatMl(ml: number, decimals = ml > 0 ? decimalsFor(ml) : 2): string {
  const own = ml > 0 ? Math.min(decimalsFor(ml), decimals) : decimals;
  let text = ml.toFixed(own);
  if (ml > 0 && Number(text) === 0) text = `<${(10 ** -own).toFixed(own)}`;
  return text + FIGURE_SPACE.repeat(decimals - own);
}

/** A table row: the label's size and who made it. */
export type LabelRow = LabelStat & { origin: OriginWord };

/** Text that stays in its cell when pasted: no tabs or line breaks, and never the start of a formula. */
export function cell(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return /^[=+\-@]/.test(flat) ? `'${flat}` : flat;
}

/**
 * The table as tab-separated text, for pasting into a spreadsheet: a header
 * line, then a row per label. It carries more than the table shows: the
 * label value, the voxel count, and first slice, last slice and slice count
 * in their own columns. Volumes have four decimals; the cell is empty when
 * the spacing is not known.
 */
export function labelTableTsv(rows: readonly LabelRow[]): string {
  const header = ['Value', 'Label', 'Voxels', 'Volume (mL)', 'First slice', 'Last slice', 'Slices', 'Origin'];
  const lines = rows.map((r) =>
    [
      r.index,
      cell(r.label),
      r.voxels,
      r.ml === null ? '' : Number(r.ml.toFixed(4)),
      r.firstSlice === null ? '' : r.firstSlice + 1,
      r.lastSlice === null ? '' : r.lastSlice + 1,
      r.sliceCount,
      r.origin,
    ].join('\t')
  );
  return [header.join('\t'), ...lines].join('\n');
}
