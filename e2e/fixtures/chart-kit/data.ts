/**
 * Data for the chart-kit test page (e2e/chart-kit.spec.ts), measured from a
 * real image: examples/CT_AVM.nii.gz, the head and neck CT that comes with
 * the app (niivue-demo-images, CC-BY-SA; see examples/README.md). Nothing
 * here is made up. The image is read in Node, when the spec builds the page,
 * and its voxels are sorted into five brightness bands; the charts show
 * where those bands lie.
 *
 * Slices are counted from 0 here, as the image stores them, and the charts
 * print them from 1, as the viewer does: index 77 is "slice 78".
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
/** The number a person reads for a slice index (the kit's `sliceNumber`). */
const shown = (index: number) => index + 1;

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
    caption: 'Slices of the example CT where each brightness band has voxels.',
    summary: `Where each brightness band lies: ${rows.length} bands on slices 1 to ${m.slices}, ${gapsInAll} gaps in all.`,
    empty: 'Open an image to see where each brightness band lies.',
    rows,
    range: [0, m.slices - 1] as [number, number],
    current: Math.floor(m.slices / 2),
    titles: { rowTitle: 'Brightness' },
    // The words for the key under the strip.
    markTitles: { solid: `${FEW} voxels or more`, outline: 'None there', hatch: `Under ${FEW} voxels` },
  };
}

/**
 * The brightest band the way a caller with sparse data passes it: a cell for
 * each slice that has voxels of the band, and nothing for the slices that
 * have none. The slice map above lists those as cells marked hollow; here
 * they are simply absent, and the strip has to show them all the same.
 */
function sparse(state: KitState, m: Measured) {
  const band = BANDS.length - 1;
  const cells: { index: number }[] = [];
  for (let k = 0; k < m.slices && state !== 'empty'; k++) if (m.counts[band]![k]! > 0) cells.push({ index: k });
  const [first, last] = [cells[0]?.index ?? 0, cells.at(-1)?.index ?? 0];
  const without = cells.length ? last - first + 1 - cells.length : 0;
  return {
    title: 'Brightest band, listed slices only',
    caption: 'Only the slices with voxels at 500 or more are listed. A slice between them with none has no cell.',
    summary: `Slices with voxels at 500 or more: ${cells.length} between slice ${shown(first)} and slice ${shown(last)}, ${without} without.`,
    empty: 'Open an image to see which slices hold its brightest band.',
    rows: state === 'empty' ? [] : [{ id: BANDS[band]!.id, label: BANDS[band]!.label, cells }],
    range: [0, m.slices - 1] as [number, number],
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
    summary: `Share of bright voxels at 300 or more, by slice: lowest on slice ${shown(lowest?.index ?? 0)}, mean ${mean.toFixed(2)}.`,
    empty: 'Open an image to see how bright each slice is.',
    rows: state === 'empty' ? [] : [{ id: 'bright', label: 'All bands', cells }],
    range: [0, m.slices - 1] as [number, number],
    // No slice goes above 0.6, so the value axis ends there.
    valueDomain: [0, 0.6] as [number, number],
    reference: { value: round(mean, 2), label: `mean ${mean.toFixed(2)}` },
    titles: { rowTitle: 'Bands', valueTitle: 'Share at 300 or more' },
  };
}

/**
 * One dot for every 7th slice: the volume of each band on that slice. Only
 * the points are worked out here. The page works out each row's median,
 * spread and outliers with the kit's own `quantile`, and the spec checks them
 * against numbers from numpy.
 */
function volumes(state: KitState, m: Measured) {
  const bands = state === 'empty' ? [] : state === 'one' ? [0] : BANDS.map((_, b) => b);
  const rows = bands.map((b) => {
    const points: { id: string; label: string; value: number }[] = [];
    for (let k = 0; k < m.slices; k += STEP) {
      if (state === 'one' && k !== 77) continue;
      // A slice without the band has no place on a log axis; the slice map shows those.
      if (m.counts[b]![k]! > 0) points.push({ id: `s${k}`, label: `Slice ${shown(k)}`, value: round(m.counts[b]![k]! * m.voxel, 1) });
    }
    return { id: BANDS[b]!.id, label: BANDS[b]!.label, points };
  });
  return {
    title: 'Volume by band',
    caption: `One dot for every ${STEP}th slice that has the band. Tick: the median. Bar: the 10th to 90th percentile.`,
    empty: 'Open an image to see how much of it each brightness band takes.',
    rows,
    step: STEP,
    titles: {
      rowTitle: 'Brightness',
      pointTitle: 'Slice',
      valueTitle: 'Volume (mm³)',
      spreadTitle: '10th to 90th percentile',
      outlierTitle: 'Outlier (1.5 × IQR of the log volume)',
    },
  };
}

/**
 * One dot for every slice that has the brightest band: how many of its
 * voxels the slice holds. The counts are small whole numbers, so many slices
 * share a value: this is the chart with tied and crowded dots.
 */
function counts(state: KitState, m: Measured) {
  const band = BANDS.length - 1;
  const points: { id: string; label: string; value: number }[] = [];
  for (let k = 0; k < m.slices && state !== 'empty'; k++) {
    if (state === 'one' && points.length === 1) break;
    if (m.counts[band]![k]! > 0) points.push({ id: `s${k}`, label: `Slice ${shown(k)}`, value: m.counts[band]![k]! });
  }
  return {
    title: 'Voxels of the brightest band',
    caption: 'One dot for every slice that has voxels at 500 or more: how many it has.',
    summary: `Voxels at 500 or more on each of the ${points.length} slices that have any; most slices have only a few.`,
    empty: 'Open an image to count its brightest voxels by slice.',
    rows: state === 'empty' ? [] : [{ id: BANDS[band]!.id, label: BANDS[band]!.label, points }],
    titles: { rowTitle: 'Brightness', pointTitle: 'Slice', valueTitle: 'Voxels' },
  };
}

/** Everything the page draws in one state. */
export function kitData(state: KitState) {
  const m = measure();
  return {
    grid: grid(state, m),
    sliceMap: sliceMap(state, m),
    sparse: sparse(state, m),
    share: share(state, m),
    volumes: volumes(state, m),
    counts: counts(state, m),
  };
}
export type KitData = ReturnType<typeof kitData>;

/** How many values each chart plots: the number of rows its table must have. */
export function plotted(state: KitState) {
  const d = kitData(state);
  const cells = (rows: { cells: unknown[] }[]) => rows.reduce((n, r) => n + r.cells.length, 0);
  return {
    grid: d.grid.data.rows.length * d.grid.data.columns.length,
    sliceMap: cells(d.sliceMap.rows),
    sparse: cells(d.sparse.rows),
    share: cells(d.share.rows),
    volumes: d.volumes.rows.reduce((n, r) => n + r.points.length, 0),
    counts: d.counts.rows.reduce((n, r) => n + r.points.length, 0),
  };
}
