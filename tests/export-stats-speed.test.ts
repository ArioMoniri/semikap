import { describe, expect, it } from 'vitest';
import { labelStats, labelStatsChunked, type LabelGrid } from '../src/lib/export/stats';

/**
 * How long the label count takes on a large volume: 512 × 512 × 300 voxels
 * (78.6 million, a thin-slice CT of chest and abdomen). The Export step runs
 * the chunked count on the page's main thread, so what matters there is the
 * longest stretch without a pause, not the total.
 *
 * The times are printed (run with `npx vitest run tests/export-stats-speed.test.ts`)
 * but not asserted: on a loaded machine a clock limit fails for reasons that
 * have nothing to do with the code. What is asserted is the work between two
 * pauses, with a clock that counts its own readings: the chunked count looks
 * at the clock after every slice of this volume (262,144 voxels), so it can
 * never count more than one slice before it hands control back. The numbers
 * measured while writing this are in the pull request of #131.
 *
 * Made-up data on purpose: the label maps are generated here so their voxel
 * counts are known exactly and the size is fixed. No image is involved.
 */

const DIMS: [number, number, number] = [512, 512, 300];
const GRID: LabelGrid = { dims: DIMS, spacing: [0.7, 0.7, 1], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const PER = DIMS[0] * DIMS[1];

/** Four ellipsoid "organs" and a small lesion: about 3% of the volume is labelled. */
function organs(): Uint8Array {
  const out = new Uint8Array(PER * DIMS[2]);
  const blobs: Array<[number, number, number, number, number, number, number]> = [
    [1, 180, 256, 150, 90, 70, 60],
    [2, 360, 240, 140, 40, 45, 50],
    [3, 300, 330, 200, 30, 30, 45],
    [4, 220, 320, 210, 28, 28, 40],
    [5, 190, 250, 150, 6, 6, 5],
  ];
  for (const [v, cx, cy, cz, rx, ry, rz] of blobs) {
    for (let z = Math.max(0, cz - rz); z <= Math.min(DIMS[2] - 1, cz + rz); z++) {
      for (let y = cy - ry; y <= cy + ry; y++) {
        const base = z * PER + y * DIMS[0];
        for (let x = cx - rx; x <= cx + rx; x++) {
          if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2 <= 1) out[base + x] = v;
        }
      }
    }
  }
  return out;
}

/** Every voxel labelled with one of 104 values: the slowest input there is. */
function dense(): Uint8Array {
  const out = new Uint8Array(PER * DIMS[2]);
  for (let i = 0; i < out.length; i++) out[i] = 1 + ((i >> 9) % 104);
  return out;
}

function median(xs: number[]): number {
  return [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
}

/**
 * The chunked count with a clock that moves 1 ms per reading and a budget of
 * 1 ms: every look at the clock ends a chunk. Returns the pauses and the rows.
 */
async function workBetweenPauses(labels: Uint8Array) {
  let t = 0;
  let pauses = 0;
  const rows = await labelStatsChunked(labels, GRID, [], { budgetMs: 1, now: () => (t += 1), pause: async () => void pauses++ });
  return { pauses, rows, expected: labelStats(labels, GRID, []) };
}

/** 300 slices, a pause after each but the last: never more than one slice (262,144 voxels) without handing control back. */
function expectOneSlicePerChunk(r: Awaited<ReturnType<typeof workBetweenPauses>>) {
  expect(r.rows).toEqual(r.expected);
  expect(r.pauses).toBe(DIMS[2] - 1);
}

describe('label count on 512 × 512 × 300', () => {
  it('a typical mask (about 3% labelled)', { timeout: 120_000 }, async () => {
    const labels = organs();
    const expected = labelStats(labels, GRID, []);
    expect(expected.map((r) => r.index)).toEqual([1, 2, 3, 4, 5]);
    // The liver-sized blob: slices 91 to 211 (0-based 90 to 210).
    expect(expected[0]).toMatchObject({ firstSlice: 90, lastSlice: 210, sliceCount: 121 });

    const oneGo = median(
      [0, 1, 2, 3, 4].map(() => {
        const t0 = performance.now();
        labelStats(labels, GRID, []);
        return performance.now() - t0;
      })
    );

    // The chunked count, with a real clock: the longest stretch between pauses.
    let longest = 0;
    let pauses = 0;
    let last = performance.now();
    const t0 = performance.now();
    const rows = await labelStatsChunked(labels, GRID, [], {
      pause: async () => {
        longest = Math.max(longest, performance.now() - last);
        pauses++;
        await new Promise((r) => setTimeout(r, 0));
        last = performance.now();
      },
    });
    const chunked = performance.now() - t0;
    longest = Math.max(longest, performance.now() - last);
    expect(rows).toEqual(expected);

    console.info(
      `[label count, typical] one go: ${oneGo.toFixed(0)} ms; chunked: ${chunked.toFixed(0)} ms in ${pauses + 1} chunks, longest ${longest.toFixed(1)} ms`
    );
    expectOneSlicePerChunk(await workBetweenPauses(labels));
  });

  it('a fully labelled mask (worst case)', { timeout: 120_000 }, async () => {
    const labels = dense();
    const t0 = performance.now();
    const expected = labelStats(labels, GRID, []);
    const oneGo = performance.now() - t0;
    expect(expected).toHaveLength(104);
    expect(expected.reduce((n, r) => n + r.voxels, 0)).toBe(labels.length);

    let longest = 0;
    let pauses = 0;
    let last = performance.now();
    const rows = await labelStatsChunked(labels, GRID, [], {
      pause: async () => {
        longest = Math.max(longest, performance.now() - last);
        pauses++;
        await new Promise((r) => setTimeout(r, 0));
        last = performance.now();
      },
    });
    longest = Math.max(longest, performance.now() - last);
    expect(rows).toEqual(expected);

    console.info(`[label count, worst case] one go: ${oneGo.toFixed(0)} ms; chunked: ${pauses + 1} chunks, longest ${longest.toFixed(1)} ms`);
    // In one go this is far over 100 ms, which is why the page uses the chunked count.
    expectOneSlicePerChunk(await workBetweenPauses(labels));
  });
});
