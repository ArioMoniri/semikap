/**
 * Data for the chart-kit test page (e2e/chart-kit.spec.ts), measured from a
 * real image: examples/CT_AVM.nii.gz, the head and neck CT that comes with
 * the app (niivue-demo-images, CC-BY-SA; see examples/README.md). Nothing
 * here is made up. The image is read in Node, when the spec builds the page,
 * and its voxels are sorted into five brightness bands; the four charts show
 * where those bands lie.
 *
 * "Brightness" is the value the file stores (0 to 563 after its own scaling),
 * not Hounsfield units: this demo image was saved with 8 bits per voxel.
 *
 * The spec imports this file too, to know what each chart must show.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export type KitState = 'empty' | 'one' | 'many';

const IMAGE = 'examples/CT_AVM.nii.gz';

/** Brightness bands, lowest first; `to` is not included. */
const BANDS = [
  { id: 'b100', label: '100 to 199', from: 100, to: 200 },
  { id: 'b200', label: '200 to 299', from: 200, to: 300 },
  { id: 'b300', label: '300 to 399', from: 300, to: 400 },
  { id: 'b400', label: '400 to 499', from: 400, to: 500 },
  { id: 'b500', label: '500 or more', from: 500, to: Infinity },
];
/** A band with fewer voxels than this on a slice is drawn hatched. */
const FEW = 10;
/** The dot strip takes one slice in every `STEP`, so a row has about 20 dots. */
const STEP = 7;

interface Measured {
  slices: number;
  /** Volume of one voxel in mm³. */
  voxel: number;
  /** `counts[band][slice]`: voxels of the band on the slice. */
  counts: number[][];
}

let measured: Measured | null = null;

/** Read the NIfTI-1 file and count each band's voxels on every slice. */
function measure(): Measured {
  if (measured) return measured;
  const file = gunzipSync(readFileSync(IMAGE));
  if (file.readInt32LE(0) !== 348) throw new Error(`${IMAGE}: not a little-endian NIfTI-1 file`);
  const [nx, ny, nz] = [file.readInt16LE(42), file.readInt16LE(44), file.readInt16LE(46)];
  if (file.readInt16LE(70) !== 2) throw new Error(`${IMAGE}: expected 8-bit voxels`);
  const voxel = file.readFloatLE(80) * file.readFloatLE(84) * file.readFloatLE(88);
  const start = file.readFloatLE(108);
  const slope = file.readFloatLE(112) || 1;
  const inter = file.readFloatLE(116);
  const counts = BANDS.map(() => new Array<number>(nz).fill(0));
  for (let k = 0; k < nz; k++) {
    const base = start + k * nx * ny;
    for (let i = 0; i < nx * ny; i++) {
      const v = file[base + i]! * slope + inter;
      if (v < BANDS[0]!.from) continue;
      const b = BANDS.findIndex((band) => v < band.to);
      counts[b]![k]!++;
    }
  }
  measured = { slices: nz, voxel, counts };
  return measured;
}

const round = (v: number, digits: number) => Number(v.toFixed(digits));

/** For each pair of bands: of the slices that hold either, the share that hold both. */
function grid(state: KitState, m: Measured) {
  const rows = state === 'empty' ? [] : state === 'one' ? [0] : BANDS.map((_, b) => b);
  const columns = state === 'one' ? [1, 2, 3, 4] : rows;
  const has = (b: number, k: number) => m.counts[b]![k]! > 0;
  const shared = (a: number, b: number) => {
    let both = 0;
    let either = 0;
    for (let k = 0; k < m.slices; k++) {
      if (has(a, k) && has(b, k)) both++;
      if (has(a, k) || has(b, k)) either++;
    }
    return either ? round(both / either, 2) : null;
  };
  const values = rows.map((r) => columns.map((c) => (r === c ? null : shared(r, c))));
  const sums = rows.map((_, r) => values[r]!.reduce<number>((s, v) => s + (v ?? 0), 0));
  const least = rows.length ? BANDS[rows[sums.indexOf(Math.min(...sums))]!]!.label : '';
  return {
    title: 'Slices in common',
    caption: 'Of the slices that hold either band, the share that hold both. Measured on the example CT.',
    summary: `Share of slices each pair of brightness bands has in common. The ${least} band shares least.`,
    empty: 'Open an image to see which slices its brightness bands share.',
    data: {
      rows: rows.map((b) => BANDS[b]!.label),
      columns: columns.map((b) => BANDS[b]!.label),
      values,
      rowTitle: 'Brightness',
      columnTitle: 'Other brightness',
      valueTitle: 'Share of slices in common',
    },
  };
}

/** Where each band has voxels: a hollow cell where it has none between its ends, hatched where it has few. */
function sliceMap(state: KitState, m: Measured) {
  const bands = state === 'empty' ? [] : state === 'one' ? [4] : BANDS.map((_, b) => b);
  let gapsInAll = 0;
  const rows = bands.map((b) => {
    const counts = m.counts[b]!;
    const first = counts.findIndex((n) => n > 0);
    const last = counts.findLastIndex((n) => n > 0);
    const cells: { index: number; mark?: 'outline' | 'hatch'; note?: string }[] = [];
    let gaps = 0;
    for (let k = first; k >= 0 && k <= last; k++) {
      if (counts[k] === 0) {
        cells.push({ index: k, mark: 'outline', note: 'gap' });
        gaps++;
      } else if (counts[k]! < FEW) cells.push({ index: k, mark: 'hatch', note: `under ${FEW} voxels` });
      else cells.push({ index: k });
    }
    gapsInAll += gaps;
    return { id: BANDS[b]!.id, label: BANDS[b]!.label, note: gaps ? `${gaps} gaps` : undefined, cells };
  });
  return {
    title: 'Slice map',
    caption: `Slices of the example CT where each brightness band has voxels. Hollow: none there. Hatched: under ${FEW}.`,
    summary: `Where each brightness band lies: ${rows.length} bands on slices 0 to ${m.slices - 1}, ${gapsInAll} gaps in all.`,
    empty: 'Open an image to see where each brightness band lies.',
    rows,
    range: [0, m.slices - 1] as [number, number],
    current: Math.floor(m.slices / 2),
    titles: { rowTitle: 'Brightness' },
  };
}

/** By slice: of the voxels at 100 or more, the share at 300 or more. */
function share(state: KitState, m: Measured) {
  const cells: { index: number; value?: number; mark?: 'dot'; note?: string }[] = [];
  const [from, to] = state === 'empty' ? [0, -1] : state === 'one' ? [77, 77] : [0, m.slices - 1];
  for (let k = from; k <= to; k++) {
    const bright = m.counts.reduce((s, c) => s + c[k]!, 0);
    const top = m.counts[2]![k]! + m.counts[3]![k]! + m.counts[4]![k]!;
    if (bright === 0) cells.push({ index: k, mark: 'dot', note: 'no bright voxels' });
    else cells.push({ index: k, value: round(top / bright, 2) });
  }
  const values = cells.flatMap((c) => (c.value === undefined ? [] : [c.value]));
  const mean = values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
  const lowest = cells.filter((c) => c.value !== undefined).sort((a, b) => a.value! - b.value!)[0];
  return {
    title: 'Brightest share by slice',
    caption: 'Of the voxels at 100 or more on each slice, the share at 300 or more. A grey bar with a dot: none at 100 or more.',
    summary: `Share of bright voxels at 300 or more, by slice: lowest on slice ${lowest?.index ?? 0}, mean ${mean.toFixed(2)}.`,
    empty: 'Open an image to see how bright each slice is.',
    rows: state === 'empty' ? [] : [{ id: 'bright', label: 'All bands', cells }],
    range: [0, m.slices - 1] as [number, number],
    // No slice goes above 0.6, so the value axis ends there.
    valueDomain: [0, 0.6] as [number, number],
    reference: { value: round(mean, 2), label: `mean ${mean.toFixed(2)}` },
    titles: { rowTitle: 'Bands', valueTitle: 'Share at 300 or more' },
  };
}

/** One dot for every 7th slice: the volume of each band on that slice. */
function volumes(state: KitState, m: Measured) {
  const bands = state === 'empty' ? [] : state === 'one' ? [0] : BANDS.map((_, b) => b);
  let outliers = 0;
  const rows = bands.map((b) => {
    const points: { id: string; label: string; value: number; outlier?: boolean }[] = [];
    for (let k = 0; k < m.slices; k += STEP) {
      if (state === 'one' && k !== 77) continue;
      // A slice without the band has no place on a log axis; the slice map shows those.
      if (m.counts[b]![k]! > 0) points.push({ id: `s${k}`, label: `Slice ${k}`, value: round(m.counts[b]![k]! * m.voxel, 1) });
    }
    if (points.length < 5) return { id: BANDS[b]!.id, label: BANDS[b]!.label, points };
    const sorted = points.map((p) => p.value).sort((x, y) => x - y);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.round(p * (sorted.length - 1)))]!;
    // Outliers by the usual 1.5 times the interquartile range, on the log of the volume.
    const [q1, q3] = [Math.log10(q(0.25)), Math.log10(q(0.75))];
    for (const p of points) {
      const v = Math.log10(p.value);
      if (v < q1 - 1.5 * (q3 - q1) || v > q3 + 1.5 * (q3 - q1)) {
        p.outlier = true;
        outliers++;
      }
    }
    return { id: BANDS[b]!.id, label: BANDS[b]!.label, points, median: q(0.5), spread: [q(0.1), q(0.9)] as [number, number] };
  });
  return {
    title: 'Volume by band',
    caption: `One dot for every ${STEP}th slice that has the band. Tick: the median. Bar: the 10th to 90th percentile.`,
    summary: `Volume of each brightness band on every ${STEP}th slice; ${outliers} slices are outliers.`,
    empty: 'Open an image to see how much of it each brightness band takes.',
    rows,
    titles: { rowTitle: 'Brightness', pointTitle: 'Slice', valueTitle: 'Volume (mm³)', spreadTitle: '10th to 90th percentile' },
  };
}

/** Everything the page draws in one state. */
export function kitData(state: KitState) {
  const m = measure();
  return { grid: grid(state, m), sliceMap: sliceMap(state, m), share: share(state, m), volumes: volumes(state, m) };
}
export type KitData = ReturnType<typeof kitData>;

/** How many values each chart plots: the number of rows its table must have. */
export function plotted(state: KitState) {
  const d = kitData(state);
  const cells = (rows: { cells: unknown[] }[]) => rows.reduce((n, r) => n + r.cells.length, 0);
  return {
    grid: d.grid.data.rows.length * d.grid.data.columns.length,
    sliceMap: cells(d.sliceMap.rows),
    share: cells(d.share.rows),
    volumes: d.volumes.rows.reduce((n, r) => n + r.points.length, 0),
  };
}
