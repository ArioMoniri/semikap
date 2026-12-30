import { describe, expect, it } from 'vitest';
import {
  extractPlane,
  insertPlane,
  neighbourPlanes,
  netChangedVoxels,
  planeFromCamera,
  readPlaneFromSlices,
  replayChanges,
  samPromptsForPlane,
  VoxelChangeLog,
  writePlaneIntoSlices,
} from '../src/lib/ohif/planes';
import { annotationsToPrompts } from '../src/lib/ohif/bridge-core';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';

// Axial DICOM-like series: rows along +x (L), columns along +y (P), slices
// stacked along -z (OHIF order: superior first). 4 × 3 × 2 voxels.
const AXIAL: VolumeGeometry = {
  dims: [4, 3, 2],
  spacing: [1, 2, 3],
  origin: [10, 20, 30],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, -1],
};

// voxel value = i + 10 j + 100 k
function volume(g: VolumeGeometry) {
  const [nx, ny, nz] = g.dims;
  const v = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[i + nx * (j + ny * k)] = i + 10 * j + 100 * k;
  return { voxels: v, dims: g.dims };
}

/** World (LPS) position of voxel (i, j, k). */
function world(g: VolumeGeometry, i: number, j: number, k: number) {
  const d = g.direction;
  const s = g.spacing;
  return [0, 1, 2].map((r) => g.origin[r]! + d[r]! * i * s[0] + d[3 + r]! * j * s[1] + d[6 + r]! * k * s[2]);
}

describe('planeFromCamera', () => {
  it('maps the camera normal to the volume axis and the focal point to a slice index', () => {
    expect(planeFromCamera(AXIAL, [0, 0, 1], world(AXIAL, 1.2, 0.7, 1))).toEqual({ axis: 2, index: 1, orientation: 'axial' });
    expect(planeFromCamera(AXIAL, [0, -1, 0], world(AXIAL, 0, 2, 0))).toEqual({ axis: 1, index: 2, orientation: 'coronal' });
    expect(planeFromCamera(AXIAL, [1, 0, 0], world(AXIAL, 3, 1, 1))).toEqual({ axis: 0, index: 3, orientation: 'sagittal' });
  });

  it('names the plane from patient space, not from the voxel axis (sagittal acquisition)', () => {
    // Slices stacked along x: voxel axis 2 is the sagittal plane normal.
    const sag: VolumeGeometry = { dims: [5, 5, 4], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [0, 1, 0, 0, 0, -1, 1, 0, 0] };
    expect(planeFromCamera(sag, [1, 0, 0], world(sag, 2, 2, 3))).toEqual({ axis: 2, index: 3, orientation: 'sagittal' });
    expect(planeFromCamera(sag, [0, 0, 1], world(sag, 2, 4, 1))).toEqual({ axis: 1, index: 4, orientation: 'axial' });
  });

  it('refuses oblique planes and points outside the volume', () => {
    const s = Math.SQRT1_2;
    expect(planeFromCamera(AXIAL, [s, 0, s], world(AXIAL, 1, 1, 1))).toBeNull();
    expect(planeFromCamera(AXIAL, [0, 0, 1], world(AXIAL, 1, 1, 5))).toBeNull();
  });
});

describe('extractPlane / insertPlane', () => {
  const vol = volume(AXIAL);

  it('cuts axial, coronal and sagittal planes with in-plane axes in volume order', () => {
    const ax = extractPlane(vol, { axis: 2, index: 1 });
    expect([ax.width, ax.height]).toEqual([4, 3]);
    expect(ax.pixels[0]).toBe(100);
    expect(ax.pixels[4 * 2 + 3]).toBe(123);
    const co = extractPlane(vol, { axis: 1, index: 2 });
    expect([co.width, co.height]).toEqual([4, 2]);
    expect(Array.from(co.pixels)).toEqual([20, 21, 22, 23, 120, 121, 122, 123]);
    const sa = extractPlane(vol, { axis: 0, index: 3 });
    expect([sa.width, sa.height]).toEqual([3, 2]);
    expect(Array.from(sa.pixels)).toEqual([3, 13, 23, 103, 113, 123]);
  });

  it('inserts a 2D mask back exactly where it was cut', () => {
    for (const axis of [0, 1, 2] as const) {
      const index = 1;
      const plane = extractPlane(vol, { axis, index });
      const mask = Uint8Array.from(plane.pixels, (_, n) => (n % 2 ? 1 : 0));
      const labels = new Uint8Array(vol.voxels.length);
      insertPlane(labels, vol.dims, { axis, index }, mask);
      // Every voxel set is on the plane, and reading the plane back gives the mask.
      const back = extractPlane({ voxels: labels, dims: vol.dims }, { axis, index });
      expect(Array.from(back.pixels)).toEqual(Array.from(mask));
      const total = labels.reduce((s, v) => s + v, 0);
      expect(total).toBe(mask.reduce((s, v) => s + v, 0));
    }
  });
});

describe('samPromptsForPlane', () => {
  const probe = (i: number, j: number, k: number, label?: string) => ({
    annotationUID: `p${i}${j}${k}`,
    metadata: { toolName: 'Probe' },
    data: { handles: { points: [world(AXIAL, i, j, k)] }, ...(label ? { label } : {}) },
  });
  const rect = (corners: number[][]) => ({
    annotationUID: 'r',
    metadata: { toolName: 'RectangleROI' },
    data: { handles: { points: corners.map(([i, j, k]) => world(AXIAL, i!, j!, k!)) } },
  });

  it('keeps axial behaviour (points and boxes on the slice)', () => {
    const prompts = annotationsToPrompts([probe(2, 1, 1), probe(0, 0, 0), rect([[0, 0, 1], [3, 2, 1]])], AXIAL);
    expect(samPromptsForPlane(prompts, { axis: 2, index: 1, orientation: 'axial' })).toEqual([
      { kind: 'point', xy: [2, 1], label: 1, axis: 'axial' },
      { kind: 'box', xyxy: [0, 0, 3, 2], axis: 'axial' },
    ]);
  });

  it('projects prompts placed on a sagittal or coronal plane into that plane', () => {
    const prompts = annotationsToPrompts(
      [probe(3, 2, 1), probe(3, 0, 0, 'exclude'), rect([[1, 0, 0], [1, 2, 1]]), probe(1, 1, 1)],
      AXIAL
    );
    expect(samPromptsForPlane(prompts, { axis: 0, index: 3, orientation: 'sagittal' })).toEqual([
      { kind: 'point', xy: [2, 1], label: 1, axis: 'sagittal' },
      { kind: 'point', xy: [0, 0], label: 0, axis: 'sagittal' },
    ]);
    expect(samPromptsForPlane(prompts, { axis: 0, index: 1, orientation: 'sagittal' })).toEqual([
      { kind: 'box', xyxy: [0, 0, 2, 1], axis: 'sagittal' },
      { kind: 'point', xy: [1, 1], label: 1, axis: 'sagittal' },
    ]);
    expect(samPromptsForPlane(prompts, { axis: 1, index: 2, orientation: 'coronal' })).toEqual([
      { kind: 'point', xy: [3, 1], label: 1, axis: 'coronal' },
    ]);
  });
});

describe('neighbourPlanes', () => {
  it('walks outwards along the plane axis and stays inside the volume', () => {
    expect(neighbourPlanes(AXIAL.dims, { axis: 0, index: 1 }, 5)).toEqual([2, 0, 3]);
    expect(neighbourPlanes(AXIAL.dims, { axis: 2, index: 0 }, 1)).toEqual([1]);
  });
});

describe('writePlaneIntoSlices', () => {
  const DIMS: [number, number, number] = [4, 4, 3];
  /** A 4 × 4 × 3 label volume kept as one array per slice, the way OHIF keeps a labelmap. */
  function grid(): Uint8Array[] {
    const slices = [0, 1, 2].map(() => new Uint8Array(16));
    // Slice 0: label 2 in the first row. Slice 2: label 1 in the last row.
    slices[0]!.set([2, 2, 2, 2]);
    slices[2]!.set([1, 1, 1, 1], 12);
    // Slice 1: label 1 top left (2 × 2), label 2 top right (2 × 2).
    slices[1]!.set([1, 1, 2, 2, 1, 1, 2, 2]);
    return slices;
  }
  // Rows 1 and 2 of the plane, all four columns.
  const MASK = [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0];
  const copy = (slices: Uint8Array[]) => slices.map((x) => Array.from(x));

  it('fill-empty-and-same fills empty voxels under the mask and leaves every other label alone', () => {
    const slices = grid();
    const before = copy(slices);
    const changed = writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, MASK, 1, 'fill-empty-and-same');
    // Row 1: label 1 stays, label 2 is not erased. Row 2 was empty: filled.
    expect(Array.from(slices[1]!)).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0]);
    expect(changed).toBe(4);
    expect(Array.from(slices[0]!)).toEqual(before[0]);
    expect(Array.from(slices[2]!)).toEqual(before[2]);
  });

  it('replace makes the label on the plane exactly the mask, overwriting other labels under it', () => {
    const slices = grid();
    const before = copy(slices);
    const changed = writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, MASK, 1, 'replace');
    // Row 0: label 1 outside the mask is cleared, label 2 outside it stays.
    // Rows 1 and 2: label 1 everywhere, also where label 2 was.
    expect(Array.from(slices[1]!)).toEqual([0, 0, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
    expect(changed).toBe(8);
    expect(Array.from(slices[0]!)).toEqual(before[0]);
    expect(Array.from(slices[2]!)).toEqual(before[2]);
  });

  it('replace with an empty mask clears the label on that plane only', () => {
    const slices = grid();
    expect(writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, new Uint8Array(16), 1, 'replace')).toBe(4);
    expect(Array.from(slices[1]!)).toEqual([0, 0, 2, 2, 0, 0, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(slices[2]!.slice(12))).toEqual([1, 1, 1, 1]);
  });

  it('writes sagittal and coronal planes into the same voxels as insertPlane does on one array', () => {
    for (const plane of [{ axis: 0, index: 3 }, { axis: 1, index: 2 }] as const) {
      const slices = [0, 1, 2].map(() => new Uint8Array(16));
      // 4 wide (the in-plane voxel axis), 3 high (slices).
      const mask = [1, 0, 0, 1, 0, 1, 1, 0, 1, 1, 0, 0];
      expect(writePlaneIntoSlices(slices, DIMS, plane, mask, 3, 'replace')).toBe(6);
      const flat = new Uint8Array(48);
      insertPlane(flat, DIMS, plane, mask, 3);
      expect(slices.flatMap((x) => Array.from(x))).toEqual(Array.from(flat));
    }
  });

  it('refuses a mask of the wrong size, a plane outside the volume or a missing slice, and changes nothing', () => {
    const slices = grid();
    const before = copy(slices);
    expect(() => writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, [1, 1, 1], 1, 'replace')).toThrow(/Mask is 3 pixels/);
    expect(() => writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 3 }, MASK, 1, 'replace')).toThrow(/outside the volume/);
    expect(() => writePlaneIntoSlices(slices, DIMS, { axis: 0, index: 4 }, new Uint8Array(12), 1, 'replace')).toThrow(/outside the volume/);
    const holed = [slices[0], undefined, slices[2]];
    expect(() => writePlaneIntoSlices(holed, DIMS, { axis: 2, index: 1 }, MASK, 1, 'replace')).toThrow(/slice 2/i);
    // A sagittal plane needs every slice.
    expect(() => writePlaneIntoSlices(holed, DIMS, { axis: 0, index: 0 }, new Uint8Array(12).fill(1), 1, 'replace')).toThrow(/slice 2/i);
    expect(copy(slices)).toEqual(before);
  });

  it('refuses a plane that is not a whole plane of the grid, before writing anything (#149 review, H3)', () => {
    const slices = grid();
    const before = copy(slices);
    const bad: Array<[unknown, RegExp]> = [
      [{ axis: 1, index: 1.5 }, /whole number, not 1.5/],
      [{ axis: 0, index: 1.5 }, /whole number, not 1.5/],
      [{ axis: 2, index: Number.NaN }, /whole number, not NaN/],
      // Text is quoted, so "5" does not read as the number 5 (#149 review, L-b).
      [{ axis: 2, index: '1' }, /whole number, not "1"$/],
      [{ axis: 3, index: 0 }, /axis must be 0, 1 or 2 \(columns, rows or slices\), not 3$/],
      [{ axis: '2', index: 0 }, /axis must be 0, 1 or 2 \(columns, rows or slices\), not "2"$/],
      [{ axis: 2, index: -1 }, /outside the volume \(0 to 2/],
      [undefined, /No plane/],
    ];
    for (const [plane, msg] of bad) {
      expect(() => writePlaneIntoSlices(slices, DIMS, plane as never, MASK, 1, 'replace'), JSON.stringify(plane)).toThrow(msg);
    }
    expect(copy(slices)).toEqual(before);
  });

  it('refuses a mask that is missing, not a list, or holds anything but 0 and 1 (#149 review, L2)', () => {
    const slices = grid();
    const before = copy(slices);
    for (const mask of [undefined, null, 'x'.repeat(16), 7, { length: 'sixteen' }]) {
      expect(() => writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, mask as never, 1, 'replace'), String(mask)).toThrow(/must be a list of numbers/);
    }
    for (const v of [-1, 0.5, 1e-9, 2, 255, Number.NaN]) {
      const mask = new Float32Array(16);
      mask[5] = v;
      expect(() => writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, mask, 1, 'fill-empty-and-same'), String(v)).toThrow(/only 0 \(outside\) and 1 \(inside\)/);
    }
    expect(() => writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, [true, ...new Array(15).fill(0)] as never, 1, 'replace')).toThrow(/holds true at pixel 0/);
    expect(() => writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, ['1', ...new Array(15).fill(0)] as never, 1, 'replace')).toThrow(/holds "1" at pixel 0/);
    expect(copy(slices)).toEqual(before);
    // A typed array of 0 and 1 is fine.
    expect(writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, Uint8Array.from(MASK), 1, 'fill-empty-and-same')).toBe(4);
  });

  it('logs every change, and replaying the log takes the write back or makes it again, also where planes cross', () => {
    const slices = grid();
    const before = copy(slices);
    const log = new VoxelChangeLog(1, 2);
    // An axial and a sagittal plane that cross at column 0 of slice 1; the log grows past its first size.
    writePlaneIntoSlices(slices, DIMS, { axis: 2, index: 1 }, MASK, 3, 'replace', log);
    writePlaneIntoSlices(slices, DIMS, { axis: 0, index: 0 }, new Uint8Array(12).fill(1), 1, 'replace', log);
    const after = copy(slices);
    // Axial: rows 1 and 2 of slice 1 become 3 (8). Sagittal: column 0 of every slice becomes 1 where it was not (4 + 3 + 3).
    expect(log.length).toBe(8 + 10);
    expect(Array.from(log.offsets.slice(0, 3))).toEqual([20, 21, 22]);
    expect(Array.from(log.before.slice(0, 3))).toEqual([1, 1, 2]);
    expect(Array.from(log.after.slice(0, 3))).toEqual([3, 3, 3]);
    // Column 0 of row 1 in slice 1 was written twice: 1 → 3 by the axial plane, 3 → 1 by the sagittal one.
    expect([...log.offsets.slice(0, log.length)].filter((o) => o === 20)).toHaveLength(2);
    expect(replayChanges(slices, DIMS, log, true)).toEqual(new Set([0, 1, 2]));
    expect(copy(slices)).toEqual(before);
    replayChanges(slices, DIMS, log, false);
    expect(copy(slices)).toEqual(after);
  });
});

describe('readPlaneFromSlices', () => {
  const DIMS: [number, number, number] = [4, 4, 3];

  it('reads back exactly what a replace wrote, in all three axes', () => {
    for (const plane of [{ axis: 0, index: 2 }, { axis: 1, index: 3 }, { axis: 2, index: 1 }] as const) {
      const slices = [0, 1, 2].map(() => new Uint8Array(16).fill(2));
      const size = plane.axis === 2 ? 16 : 12;
      const mask = Uint8Array.from({ length: size }, (_, i) => (i * 7) % 3 === 0 ? 1 : 0);
      writePlaneIntoSlices(slices, DIMS, plane, mask, 5, 'replace');
      expect(Array.from(readPlaneFromSlices(slices, DIMS, plane, 5)), JSON.stringify(plane)).toEqual(Array.from(mask));
      // Label values, with values that are not a segment left out.
      const values = readPlaneFromSlices(slices, DIMS, plane, undefined, (v) => v === 5);
      expect(Array.from(values)).toEqual(Array.from(mask, (m) => (m ? 5 : 0)));
    }
  });

  it('refuses a plane that is not a whole plane of the grid', () => {
    const slices = [0, 1, 2].map(() => new Uint8Array(16));
    expect(() => readPlaneFromSlices(slices, DIMS, { axis: 2, index: 0.5 })).toThrow(/whole number/);
    expect(() => readPlaneFromSlices([slices[0], undefined, slices[2]], DIMS, { axis: 1, index: 0 })).toThrow(/Slice 2/);
  });
});

describe('netChangedVoxels', () => {
  it('counts a voxel two planes changed once, and one changed back not at all', () => {
    const log = new VoxelChangeLog(1, 1);
    log.push(5, 0, 3);
    log.push(6, 1, 3);
    log.push(5, 3, 1); // changed again: still differs from 0
    log.push(6, 3, 1); // back to 1
    expect(netChangedVoxels(log)).toBe(1);
    expect(netChangedVoxels(new VoxelChangeLog())).toBe(0);
  });
});

describe('promptsOnPlane (#153: the prompts a Clear takes out of the viewer)', () => {
  it('keeps the viewer id of each prompt on the plane, in the order of samPromptsForPlane', async () => {
    const { promptsOnPlane, samPromptsForPlane } = await import('../src/lib/ohif/planes');
    const prompts = [
      { uid: 'a', toolName: 'Probe', kind: 'point' as const, points: [[2, 3, 1]] as [number, number, number][] },
      { uid: 'b', toolName: 'Probe', kind: 'point' as const, points: [[2, 3, 2]] as [number, number, number][] },
      { uid: 'c', toolName: 'RectangleROI', kind: 'box' as const, points: [[0, 0, 1], [3, 2, 1]] as [number, number, number][] },
    ];
    const plane = { axis: 2 as const, index: 1, orientation: 'axial' as const };
    const on = promptsOnPlane(prompts, plane);
    expect(on.map((p) => p.uid)).toEqual(['a', 'c']);
    expect(on.map((p) => p.kind)).toEqual(['point', 'box']);
    expect(on.map((p) => p.prompt)).toEqual(samPromptsForPlane(prompts, plane));
  });
});
