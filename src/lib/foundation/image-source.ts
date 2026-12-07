/**
 * Where foundation-model inputs come from. The panels only see `ImageSource`, so the
 * same code runs on 2D slices of the series in the viewer, on pathology tiles and on a
 * folder of PNG/JPEG files. The viewer integration (OHIF bridge) provides a source by
 * implementing this interface; nothing here depends on the viewer.
 */

export type PixelArray = Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Float32Array;

export interface ImageItem {
  /** Stable id, used as the case id in benchmark records. */
  id: string;
  /** Display / file name. */
  name: string;
  width: number;
  height: number;
  /** 1 = scalar slice (CT, MR, X-ray), 3 = RGB, 4 = RGBA (alpha ignored). */
  channels: 1 | 3 | 4;
  /** Row-major pixels, channels interleaved. */
  data: PixelArray;
  /** Display window for scalar data (overrides the manifest's default window). */
  window?: { level: number; width: number };
}

export interface ImageSource {
  readonly label: string;
  readonly count: number;
  get(index: number): Promise<ImageItem>;
}

export function arraySource(label: string, items: readonly ImageItem[]): ImageSource {
  return {
    label,
    count: items.length,
    async get(i) {
      const it = items[i];
      if (!it) throw new Error(`Image ${i} is out of range (0 … ${items.length - 1}).`);
      return it;
    },
  };
}

export interface VolumeInput {
  label: string;
  /** x fastest, then y, then z. */
  voxels: PixelArray;
  dims: [number, number, number];
  window?: { level: number; width: number };
}

/** Axial slices of a loaded volume, one image per z index. */
export function volumeSliceSource(v: VolumeInput): ImageSource {
  const [nx, ny, nz] = v.dims;
  if (v.voxels.length !== nx * ny * nz) {
    throw new Error(`Volume holds ${v.voxels.length} voxels, expected ${nx}×${ny}×${nz}.`);
  }
  return {
    label: v.label,
    count: nz,
    async get(z) {
      if (!Number.isInteger(z) || z < 0 || z >= nz) throw new Error(`Slice ${z} is out of range (0 … ${nz - 1}).`);
      const item: ImageItem = {
        id: `${v.label}-z${z}`,
        name: `${v.label} slice ${z + 1}/${nz}`,
        width: nx,
        height: ny,
        channels: 1,
        data: v.voxels.subarray(z * nx * ny, (z + 1) * nx * ny),
      };
      if (v.window) item.window = v.window;
      return item;
    },
  };
}
