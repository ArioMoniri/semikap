/**
 * Reader agreement by slice (#132). The masks here are made up and tiny on
 * purpose: every expected Dice is worked out by hand in the comment beside
 * it. The Playwright spec (e2e/benchmark-readers.spec.ts) runs the same
 * feature on masks drawn from a real CT.
 */
import { describe, expect, it } from 'vitest';
import { tableToCsv } from '../src/lib/plots/export';
import {
  pairMacro,
  segmentationAgreement,
  type ReaderMask,
} from '../src/lib/agreement/segmentation';
import {
  GRID_READERS,
  lowestRange,
  pairGridTable,
  pairView,
  readerMeans,
  sliceAgreement,
  sliceAgreementAll,
  sliceTable,
  trackSummary,
  type SliceTrack,
} from '../src/lib/agreement/slice-agreement';

const m = (reader: string, mask: number[]): ReaderMask => ({ reader, mask: Uint8Array.from(mask) });
// 2 × 2 × 3 grid, x fastest: slice z holds indexes 4z to 4z + 3.
const D: [number, number, number] = [2, 2, 3];

describe('sliceAgreement', () => {
  it('identical masks give 1 on every drawn slice, and a slice nobody drew is absent', () => {
    const mask = [1, 1, 0, 0, /* z1 empty */ 0, 0, 0, 0, /* z2 */ 1, 0, 0, 0];
    const rows = sliceAgreement([m('A', mask), m('B', mask)], D, 2);
    expect(rows.map((r) => r.slice)).toEqual([0, 2]);
    for (const r of rows) {
      expect(r.lowest).toBe(1);
      expect(r.drew).toEqual(['A', 'B']);
      expect(r.oneReader).toBe(false);
      expect(r.pair).toEqual(['A', 'B']);
    }
  });

  it('disjoint masks give 0', () => {
    // z0: A has voxel 0, B voxel 1: no overlap, Dice 2·0 / (1 + 1) = 0.
    const rows = sliceAgreement(
      [m('A', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), m('B', [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
      D,
      2
    );
    expect(rows).toEqual([
      { slice: 0, drew: ['A', 'B'], lowest: 0, pair: ['A', 'B'], oneReader: false },
    ]);
  });

  it('a slice one reader drew is flagged, with Dice 0 against the other reader', () => {
    const rows = sliceAgreement(
      [m('A', [0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0]), m('B', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
      D,
      2
    );
    expect(rows).toEqual([{ slice: 1, drew: ['A'], lowest: 0, pair: ['A', 'B'], oneReader: true }]);
  });

  it('with three readers gives the lowest pair, the first pair on a tie, and 0 for a reader who drew nothing there', () => {
    const rows = sliceAgreement(
      [
        // z0: A {0,1}, B {0,1}, C {0}. AB = 1; AC = BC = 2·1 / (2 + 1) = 2/3; lowest AC (first of the tie).
        // z1: A {4}, B {4}, C nothing. AB = 1; AC = BC = 0; lowest AC, and two readers drew.
        m('A', [1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
        m('B', [1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
        m('C', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ],
      D,
      2
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.lowest).toBeCloseTo(2 / 3, 12);
    expect(rows[0]!.pair).toEqual(['A', 'C']);
    expect(rows[0]!.drew).toEqual(['A', 'B', 'C']);
    expect(rows[1]).toEqual({
      slice: 1,
      drew: ['A', 'B'],
      lowest: 0,
      pair: ['A', 'C'],
      oneReader: false,
    });
  });

  it('cuts the grid across the axis it is given', () => {
    // 3 × 2 × 2 grid; both readers mark voxel (x 2, y 0, z 1) = 2 + 3·(0 + 2·1) = 8.
    const dims: [number, number, number] = [3, 2, 2];
    const a = new Array(12).fill(0);
    a[8] = 1;
    // B also marks (x 0, y 1, z 0) = 0 + 3·(1 + 0) = 3.
    const b = [...a];
    b[3] = 1;
    const readers = [m('A', a), m('B', b)];
    // Across x: slice 2 has the shared voxel (Dice 1), slice 0 has B's alone.
    expect(sliceAgreement(readers, dims, 0).map((r) => [r.slice, r.lowest, r.oneReader])).toEqual([
      [0, 0, true],
      [2, 1, false],
    ]);
    // Across y: slice 0 has the shared voxel, slice 1 has B's alone.
    expect(sliceAgreement(readers, dims, 1).map((r) => [r.slice, r.lowest, r.oneReader])).toEqual([
      [0, 1, false],
      [1, 0, true],
    ]);
    // Across z: slice 0 has B's alone; slice 1 the shared voxel.
    expect(sliceAgreement(readers, dims, 2).map((r) => [r.slice, r.lowest, r.oneReader])).toEqual([
      [0, 0, true],
      [1, 1, false],
    ]);
  });

  it('one label at a time, or all labels as the mean over the labels either reader drew', () => {
    // z0: A [1, 2, 0, 0], B [1, 1, 0, 0].
    const readers = [
      m('A', [1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      m('B', [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ];
    // Label 1: A {0}, B {0,1}: 2·1 / (1 + 2) = 2/3.
    expect(sliceAgreement(readers, D, 2, 1)[0]!.lowest).toBeCloseTo(2 / 3, 12);
    // Label 2: only A drew it.
    expect(sliceAgreement(readers, D, 2, 2)[0]).toMatchObject({
      drew: ['A'],
      lowest: 0,
      oneReader: true,
    });
    // All labels: the mean over labels 1 and 2 of the pair's Dice, (2/3 + 0) / 2 = 1/3
    // (pooling the voxels into one Dice would give 2·1 / 4 = 0.5).
    expect(sliceAgreement(readers, D, 2)[0]!.lowest).toBeCloseTo(1 / 3, 12);
    // A label nobody drew has no slices.
    expect(sliceAgreement(readers, D, 2, 7)).toEqual([]);
  });

  it('the whole-volume mean of a label is the mean segmentationAgreement reports for it', () => {
    // Label 1. A: z0 {0,1}, z2 {8}. B: z0 {0}, z2 {8,9}. C: z0 {0,1}.
    const readers = [
      m('A', [1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]),
      m('B', [1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0]),
      m('C', [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ];
    // AB: |A| 3, |B| 3, shared {0, 8} → 4/6. AC: 3, 2, shared {0,1} → 4/5. BC: 3, 2, shared {0} → 2/5.
    const hand = (4 / 6 + 4 / 5 + 2 / 5) / 3;
    const r = sliceAgreementAll(readers, D, 2);
    expect(r.byLabel[1]!.mean).toBeCloseTo(hand, 12);
    expect(r.all.mean).toBeCloseTo(hand, 12);
    const whole = segmentationAgreement(readers, { dims: D, spacing: [1, 1, 1] });
    expect(r.byLabel[1]!.mean).toBeCloseTo(whole.labels[0]!.summary.dice!.mean, 12);
    expect(r.labels).toEqual([1]);
    expect(r.slices).toBe(3);
  });

  it('the all-labels mean is the mean pairwise Dice of the notice (mean of pairMacro), not a pooled Dice', () => {
    // A: label 1 on {0,1,2}, label 2 on {4}. B: label 1 on {0,1,2}, label 2 on {5}.
    // Label 1: 1. Label 2: disjoint, 0. pairMacro AB = (1 + 0) / 2 = 0.5;
    // pooled over labels it would be 2·3 / (4 + 4) = 0.75.
    const readers = [
      m('A', [1, 1, 1, 0, 2, 0, 0, 0, 0, 0, 0, 0]),
      m('B', [1, 1, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0]),
    ];
    const r = sliceAgreementAll(readers, D, 2);
    expect(r.all.mean).toBeCloseTo(0.5, 12);
    const pairs = pairMacro(segmentationAgreement(readers, { dims: D, spacing: [1, 1, 1] }));
    expect(r.all.mean).toBeCloseTo(pairs.reduce((s, p) => s + p.value, 0) / pairs.length, 12);
    // Slice 0 has label 1 only (Dice 1); slice 1 label 2 only (Dice 0).
    expect(r.all.rows.map((x) => x.lowest)).toEqual([1, 0]);
  });

  it('a label one reader left out: pairs where neither drew it are not counted in its mean', () => {
    // Label 2 is drawn by A only. AB 0, AC 0, BC neither drew: left out. Mean 0 (counting BC as 1 would give 1/3).
    const readers = [
      m('A', [1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      m('B', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      m('C', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ];
    const r = sliceAgreementAll(readers, D, 2);
    expect(r.byLabel[2]!.mean).toBe(0);
    const whole = segmentationAgreement(readers, { dims: D, spacing: [1, 1, 1] });
    expect(r.byLabel[2]!.mean).toBe(whole.labels.find((l) => l.label === 2)!.summary.dice!.mean);
    // Label 1: everyone drew voxel 0 only: 1.
    expect(r.byLabel[1]!.mean).toBe(1);
  });

  it('refuses fewer than two readers, masks off the grid and label values over 255', () => {
    expect(() => sliceAgreement([m('A', new Array(12).fill(0))], D, 2)).toThrow(/two readers/);
    expect(() => sliceAgreement([m('A', [0]), m('B', new Array(12).fill(0))], D, 2)).toThrow(
      /not on the shared grid/
    );
    const big = { reader: 'A', mask: Uint16Array.from([300, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) };
    expect(() => sliceAgreement([big, m('B', new Array(12).fill(0))], D, 2)).toThrow(
      /label value 300/
    );
  });
});

const row = (slice: number, lowest: number, oneReader = false) => ({
  slice,
  lowest,
  oneReader,
  drew: oneReader ? ['A'] : ['A', 'B'],
  pair: ['A', 'B'] as [string, string],
});

describe('lowestRange and the collapsed row', () => {
  it('widens the worst slice over neighbours under the whole-volume mean; a gap or a one-reader slice ends it', () => {
    const track: SliceTrack = {
      mean: 0.8,
      rows: [
        row(3, 0.9),
        row(4, 0.7),
        row(5, 0.5),
        row(6, 0.6),
        row(7, 0.95),
        row(9, 0.7),
        row(10, 0, true),
      ],
    };
    // Worst 0.5 on index 5; 4 and 6 are under 0.8; 3 and 7 are not.
    expect(lowestRange(track)).toEqual({ from: 4, to: 6, value: 0.5, pair: ['A', 'B'] });
    expect(trackSummary(track)).toBe(
      'lowest on slices 5 to 7 (Dice 0.50, A and B); 1 slice drawn by one reader only'
    );
  });

  it('with nothing under the mean, the run is the worst value and its equal neighbours', () => {
    const track: SliceTrack = { mean: 0.5, rows: [row(0, 1), row(1, 0.9), row(2, 0.9), row(3, 1)] };
    expect(lowestRange(track)).toMatchObject({ from: 1, to: 2, value: 0.9 });
    expect(trackSummary({ mean: 1, rows: [row(4, 1)] })).toBe(
      'lowest on slice 5 (Dice 1.00, A and B)'
    );
  });

  it('has no range when no slice was drawn by two readers', () => {
    const track: SliceTrack = { mean: 0, rows: [row(2, 0, true), row(3, 0, true)] };
    expect(lowestRange(track)).toBeNull();
    expect(trackSummary(track)).toBe(
      'no slice drawn by two readers; 2 slices drawn by one reader only'
    );
    expect(trackSummary({ mean: NaN, rows: [] })).toBe('nothing drawn');
  });
});

describe('the table behind the strip', () => {
  it('lists slice (from 1), readers who drew, lowest Dice, pair and the one-reader note', () => {
    const t = sliceTable({
      mean: 0.5,
      rows: [row(0, 0.25), { ...row(4, 0, true), pair: ['A', 'C'] }],
    });
    expect(t.columns.map((c) => c.label)).toEqual([
      'Slice',
      'Readers who drew',
      'Lowest Dice',
      'Pair',
      'Note',
    ]);
    expect(t.rows).toEqual([
      [1, 'A; B', 0.25, 'A and B', ''],
      [5, 'A', 0, 'A and C', 'one reader only'],
    ]);
  });
});

describe('the pair grid', () => {
  // Two labels. A: label 1 on {0,1}, label 2 on {4}. B: label 1 on {0}, label 2 on {4}. C: label 1 on {0,1}.
  const readers = [
    m('A', [1, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]),
    m('B', [1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]),
    m('C', [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  ];
  const agreement = segmentationAgreement(readers, { dims: D, spacing: [1, 1, 1] });

  it('holds pairMacro for the same data, symmetric, by hand: AB (2/3 + 1)/2, AC (1 + 0)/2, BC (2/3 + 0)/2', () => {
    const pairs = pairMacro(agreement);
    const view = pairView(agreement.readers, pairs);
    expect(view.kind).toBe('grid');
    if (view.kind !== 'grid') return;
    const v = view.data.values;
    for (const p of pairs) {
      const [i, j] = [agreement.readers.indexOf(p.a), agreement.readers.indexOf(p.b)];
      expect(v[i]![j]).toBe(p.value);
      expect(v[j]![i]).toBe(p.value);
    }
    // Label 1: AB 2·1/(2+1) = 2/3, AC 1, BC 2/3. Label 2: AB 1, AC 0, BC 0.
    expect(v[0]![1]).toBeCloseTo((2 / 3 + 1) / 2, 12);
    expect(v[0]![2]).toBeCloseTo(0.5, 12);
    expect(v[1]![2]).toBeCloseTo(1 / 3, 12);
    expect(view.data.plain?.map((p) => [p.row, p.column])).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
    // C agrees least: mean of AC and BC = (0.5 + 1/3) / 2.
    const means = readerMeans(agreement.readers, pairs);
    expect(means[0]!.reader).toBe('C');
    expect(means[0]!.mean).toBeCloseTo((0.5 + 1 / 3) / 2, 12);
  });

  it('its table leaves the diagonal empty, not a dash in a number column', () => {
    const view = pairView(agreement.readers, pairMacro(agreement));
    if (view.kind !== 'grid') throw new Error('grid expected');
    const t = pairGridTable(view.data);
    expect(t.rows.filter((r) => r[0] === r[1]).map((r) => r[2])).toEqual([null, null, null]);
    expect(t.rows.find((r) => r[0] === 'A' && r[1] === 'C')![2]).toBeCloseTo(0.5, 12);
    expect(tableToCsv(t)).not.toContain('–');
  });

  it(`above ${GRID_READERS} readers is a table of pairs ranked from the lowest`, () => {
    const names = Array.from({ length: GRID_READERS + 1 }, (_, i) => `R${i + 1}`);
    const pairs = [
      { a: 'R1', b: 'R2', value: 0.9 },
      { a: 'R2', b: 'R9', value: 0.2 },
      { a: 'R1', b: 'R3', value: 0.5 },
    ];
    const view = pairView(names, pairs);
    expect(view.kind).toBe('ranked');
    if (view.kind !== 'ranked') return;
    expect(view.pairs.map((p) => p.value)).toEqual([0.2, 0.5, 0.9]);
    expect(pairView(names.slice(0, GRID_READERS), pairs).kind).toBe('grid');
  });
});

describe('speed', () => {
  // The volume alone is 236 MB to fill: give the test room on a loaded machine.
  it('reads 512 × 512 × 300 with three readers in one pass per slice', { timeout: 60_000 }, () => {
    const dims: [number, number, number] = [512, 512, 300];
    const n = dims[0] * dims[1] * dims[2];
    const boxes = [
      [100, 300, 40, 260],
      [110, 310, 50, 250],
      [90, 290, 45, 255],
    ];
    const masks = boxes.map(([lo, hi, z0, z1], r) => {
      const mask = new Uint8Array(n);
      for (let z = z0!; z < z1!; z++)
        for (let y = lo!; y < hi!; y++)
          mask.fill(1 + (z % 2), lo! + 512 * (y + 512 * z), hi! + 512 * (y + 512 * z));
      return { reader: `R${r + 1}`, mask };
    });
    const t0 = performance.now();
    const r = sliceAgreementAll(masks, dims, 2);
    const ms = performance.now() - t0;
    console.info(`slice agreement, 512×512×300, 3 readers: ${ms.toFixed(0)} ms`);
    // Box edges per slice: from z 40 to 259 someone drew.
    expect(r.all.rows[0]!.slice).toBe(40);
    expect(r.all.rows.at(-1)!.slice).toBe(259);
    // A loose bound: the panel runs this in the metrics worker, so a slow machine does not block the page.
    expect(ms).toBeLessThan(20_000);
  });
});
