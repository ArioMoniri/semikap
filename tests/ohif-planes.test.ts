import { describe, expect, it } from 'vitest';
import {
  extractPlane,
  insertPlane,
  neighbourPlanes,
  planeFromCamera,
  samPromptsForPlane,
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
