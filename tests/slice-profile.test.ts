import { describe, expect, it } from 'vitest';
import { SliceProfileSweep, gapCount, sliceProfile } from '../src/lib/review/slice-profile';

/**
 * sliceProfile on tiny hand-made label volumes (x fastest, then y, then z),
 * with the answers worked out by hand, and a timing on a full-size grid.
 */

type Dims = [number, number, number];

function volume(dims: Dims, voxels: Array<[number, number, number, number]>): Uint8Array {
  const out = new Uint8Array(dims[0] * dims[1] * dims[2]);
  for (const [x, y, z, v] of voxels) out[x + dims[0] * (y + dims[1] * z)] = v;
  return out;
}

describe('sliceProfile', () => {
  it('finds nothing in an empty volume', () => {
    const dims: Dims = [4, 3, 5];
    for (const axis of [0, 1, 2] as const) expect(sliceProfile(new Uint8Array(60), dims, axis)).toEqual([]);
  });

  it('reports a label on one slice', () => {
    const dims: Dims = [4, 3, 5];
    const labels = volume(dims, [
      [1, 1, 2, 3],
      [2, 1, 2, 3],
    ]);
    expect(sliceProfile(labels, dims, 2)).toEqual([{ label: 3, slices: [2], first: 2, last: 2, count: 1, gaps: [] }]);
  });

  it('reports a gap as the run of slices between two drawn ones', () => {
    const dims: Dims = [2, 2, 8];
    // Label 1 on slices 1, 2 and 6: one gap, slices 3 to 5. Label 2 on 0 and 7, with slices 1 to 6 empty.
    const labels = volume(dims, [
      [0, 0, 1, 1],
      [1, 1, 2, 1],
      [0, 1, 6, 1],
      [1, 0, 0, 2],
      [1, 0, 7, 2],
    ]);
    const [one, two] = sliceProfile(labels, dims, 2);
    expect(one).toEqual({ label: 1, slices: [1, 2, 6], first: 1, last: 6, count: 3, gaps: [[3, 5]] });
    expect(two).toEqual({ label: 2, slices: [0, 7], first: 0, last: 7, count: 2, gaps: [[1, 6]] });
    expect(gapCount(one!)).toBe(1);
  });

  it('counts two gaps apart', () => {
    const dims: Dims = [1, 1, 7];
    const labels = volume(dims, [
      [0, 0, 0, 5],
      [0, 0, 2, 5],
      [0, 0, 5, 5],
    ]);
    expect(sliceProfile(labels, dims, 2)[0]!.gaps).toEqual([
      [1, 1],
      [3, 4],
    ]);
  });

  it('profiles along each axis', () => {
    const dims: Dims = [5, 4, 3];
    // Label 1 at x 0 and 3 (y 1, z 0 and 2); label 2 at x 4, y 3, z 1.
    const labels = volume(dims, [
      [0, 1, 0, 1],
      [3, 1, 2, 1],
      [4, 3, 1, 2],
    ]);
    expect(sliceProfile(labels, dims, 0)).toEqual([
      { label: 1, slices: [0, 3], first: 0, last: 3, count: 2, gaps: [[1, 2]] },
      { label: 2, slices: [4], first: 4, last: 4, count: 1, gaps: [] },
    ]);
    expect(sliceProfile(labels, dims, 1)).toEqual([
      { label: 1, slices: [1], first: 1, last: 1, count: 1, gaps: [] },
      { label: 2, slices: [3], first: 3, last: 3, count: 1, gaps: [] },
    ]);
    expect(sliceProfile(labels, dims, 2)).toEqual([
      { label: 1, slices: [0, 2], first: 0, last: 2, count: 2, gaps: [[1, 1]] },
      { label: 2, slices: [1], first: 1, last: 1, count: 1, gaps: [] },
    ]);
  });

  it('reads 16-bit labels', () => {
    const dims: Dims = [2, 1, 3];
    const labels = new Uint16Array(6);
    labels[0 + 2 * 2] = 300;
    expect(sliceProfile(labels, dims, 2)).toEqual([{ label: 300, slices: [2], first: 2, last: 2, count: 1, gaps: [] }]);
  });

  it('refuses a label array that does not match the grid', () => {
    expect(() => sliceProfile(new Uint8Array(5), [2, 2, 2], 2)).toThrow(/grid/);
  });

  it('gives the same answer a slab at a time as in one go', () => {
    const dims: Dims = [3, 2, 6];
    const labels = volume(dims, [
      [0, 0, 0, 1],
      [2, 1, 3, 1],
      [1, 0, 5, 2],
      [2, 0, 5, 1],
    ]);
    const sweep = new SliceProfileSweep(dims);
    const per = dims[0] * dims[1];
    for (let z = 0; z < dims[2]; z++) sweep.addSlice(z, labels.subarray(z * per, (z + 1) * per));
    for (const axis of [0, 1, 2] as const) expect(sweep.profile(axis)).toEqual(sliceProfile(labels, dims, axis));
  });

  it('works out a 512 × 512 × 300 volume in under 300 ms', () => {
    const dims: Dims = [512, 512, 300];
    const per = dims[0] * dims[1];
    const labels = new Uint8Array(per * dims[2]);
    // Two labels: a 120 × 120 block on slices 40 to 199 with slices 90 to 99 empty, and a small one on 250 to 260.
    for (let z = 40; z < 200; z++) {
      if (z >= 90 && z < 100) continue;
      for (let y = 200; y < 320; y++) labels.fill(1, z * per + y * 512 + 150, z * per + y * 512 + 270);
    }
    for (let z = 250; z <= 260; z++) for (let y = 10; y < 30; y++) labels.fill(2, z * per + y * 512 + 10, z * per + y * 512 + 30);
    sliceProfile(labels, dims, 2); // warm up
    let best = Infinity;
    // The best of five: a busy machine (other test files run alongside) slows one run, not the code.
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now();
      const out = sliceProfile(labels, dims, 2);
      best = Math.min(best, performance.now() - t0);
      expect(out.map((p) => [p.label, p.first, p.last, p.count, p.gaps])).toEqual([
        [1, 40, 199, 150, [[90, 99]]],
        [2, 250, 260, 11, []],
      ]);
    }
    console.info(`sliceProfile 512 x 512 x 300: ${best.toFixed(0)} ms`);
    expect(best).toBeLessThan(300);
  });
});

describe('SliceProfileSweep at full size', () => {
  it('follows all three axes of a 512 × 512 × 300 volume, a slice at a time, in under 300 ms', () => {
    const dims: Dims = [512, 512, 300];
    const per = dims[0] * dims[1];
    const slice = new Uint8Array(per);
    const drawn = new Uint8Array(per);
    for (let y = 200; y < 320; y++) drawn.fill(1, y * 512 + 150, y * 512 + 270);
    const run = () => {
      const sweep = new SliceProfileSweep(dims);
      let longest = 0;
      for (let z = 0; z < dims[2]; z++) {
        const t = performance.now();
        sweep.addSlice(z, z >= 40 && z < 200 && (z < 90 || z >= 100) ? drawn : slice);
        longest = Math.max(longest, performance.now() - t);
      }
      return { sweep, longest };
    };
    run();
    // The best of five, as above.
    let ms = Infinity;
    let best = run();
    for (let n = 0; n < 5; n++) {
      const t0 = performance.now();
      const r = run();
      const took = performance.now() - t0;
      if (took < ms) [ms, best] = [took, r];
    }
    const { sweep, longest } = best;
    expect(sweep.profile(2).map((p) => [p.first, p.last, p.count, p.gaps])).toEqual([[40, 199, 150, [[90, 99]]]]);
    expect(sweep.profile(0)[0]).toMatchObject({ first: 150, last: 269, count: 120, gaps: [] });
    console.info(`SliceProfileSweep 512 x 512 x 300, three axes: ${ms.toFixed(0)} ms, longest slice ${longest.toFixed(1)} ms`);
    expect(ms).toBeLessThan(300);
  });
});
