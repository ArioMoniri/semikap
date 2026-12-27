import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { preprocessSliceForSam } from '../src/lib/sam/preprocess';
import { preprocessRgbPatchForSam } from '../src/lib/sam/preprocess-rgb';
import { upsampleSamMask } from '../src/lib/sam/postprocess';

/*
 * SAM 2.1 resizes the image to 1024² and the 256² mask back to the slice with
 * bilinear interpolation on pixel centres (PyTorch `F.interpolate(...,
 * mode='bilinear', align_corners=False)`, as in sam2's SAM2Transforms and
 * postprocess_masks). The expected values below are that PyTorch output.
 * With corner alignment (source = dst * in / out) the image the encoder sees is
 * shifted by 3/8 of a slice pixel (256 to 1024) against the prompt coordinates.
 * On CT_AVM slice 78 with one point, the official SAM 2.1 Tiny gives 263 px; the
 * same weights with corner alignment 281 px, spilling past the vessel (#236).
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

// 4×4 slice whose sampled pixels (every 4th: column 0) span exactly 0..1, so
// the 1st/99th percentile window leaves the values as they are.
const SRC = [0, 0.2, 0.4, 0.6, 0.1, 0.3, 0.5, 0.7, 0.2, 0.4, 0.6, 0.8, 1, 0.9, 0.8, 0.7];

// torch.nn.functional.interpolate(SRC as 1×1×4×4, size=(8, 8), mode='bilinear', align_corners=False)
const TORCH_8X8 = [
  [0, 0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.6],
  [0.025, 0.075, 0.175, 0.275, 0.375, 0.475, 0.575, 0.625],
  [0.075, 0.125, 0.225, 0.325, 0.425, 0.525, 0.625, 0.675],
  [0.125, 0.175, 0.275, 0.375, 0.475, 0.575, 0.675, 0.725],
  [0.175, 0.225, 0.325, 0.425, 0.525, 0.625, 0.725, 0.775],
  [0.4, 0.43125, 0.49375, 0.55625, 0.61875, 0.68125, 0.74375, 0.775],
  [0.8, 0.79375, 0.78125, 0.76875, 0.75625, 0.74375, 0.73125, 0.725],
  [1, 0.975, 0.925, 0.875, 0.825, 0.775, 0.725, 0.7],
];

describe('SAM resampling matches the SAM 2.1 reference (pixel centres, #236)', () => {
  it('resizes a slice for the encoder like PyTorch bilinear with align_corners=False', () => {
    const { data } = preprocessSliceForSam(Float32Array.from(SRC), 4, 4, 8);
    for (let c = 0; c < 3; c++)
      for (let y = 0; y < 8; y++)
        for (let x = 0; x < 8; x++) {
          const want = (TORCH_8X8[y]![x]! - MEAN[c]!) / STD[c]!;
          expect(data[c * 64 + y * 8 + x]!, `channel ${c} (${x}, ${y})`).toBeCloseTo(want, 5);
        }
  });

  it('resizes a non-square slice the same way along each axis', () => {
    // 2 wide, 4 high; sampled pixels 0 and 4 are 0 and 1, so the window is 0..1.
    // Row 0 [0, 1] to 4 wide: torch gives [0, 0.25, 0.75, 1]; 4 high to 4 keeps row 0.
    const src = Float32Array.from([0, 1, 0, 1, 1, 1, 0, 1]);
    const { data } = preprocessSliceForSam(src, 2, 4, 4);
    const row = Array.from(data.subarray(0, 4), (v) => v * STD[0]! + MEAN[0]!);
    expect(row.map((v) => +v.toFixed(6) + 0)).toEqual([0, 0.25, 0.75, 1]);
  });

  it('resizes an RGB patch the same way', () => {
    // Bytes of SRC; the gray path (pinned to PyTorch above) on the same bytes is the expectation.
    const bytes = SRC.map((v) => Math.round(v * 255));
    const rgba = new Uint8Array(4 * 4 * 4);
    bytes.forEach((b, i) => rgba.set([b, b, b, 255], i * 4));
    const rgb = preprocessRgbPatchForSam(rgba, 4, 4, 8).data;
    const gray = preprocessSliceForSam(Float32Array.from(bytes, (b) => b / 255), 4, 4, 8).data;
    for (let i = 0; i < gray.length; i++) expect(rgb[i]!, `value ${i}`).toBeCloseTo(gray[i]!, 5);
  });

  it('up-samples the mask logits on pixel centres before the threshold at 0', () => {
    // torch: [[-3, 1], [-3, 1]] → 4×4 columns -3, -2, 0, 1: only the last is > 0.
    const { mask } = upsampleSamMask(Float32Array.from([-3, 1, -3, 1]), 2, 2, 4, 4);
    expect(Array.from(mask)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });
});

/*
 * Shrinking (#249): SAM 2.1's transforms resize with torchvision `Resize`, which
 * is `F.interpolate(..., mode='bilinear', align_corners=False, antialias=True)`:
 * each output pixel averages every source pixel under a triangle as wide as the
 * scale, not just the 4 nearest. tests/fixtures/sam-antialias-refs.json holds
 * that PyTorch output for the real pathology example (2560 × 1024 px), decoded
 * with jpeg-js like here; scripts/build_sam_antialias_refs.py made it.
 */
describe('SAM shrinks a large image like the SAM 2.1 reference (antialiased, #249)', () => {
  interface Case {
    size: number;
    block: { x: number; y: number; size: number; values: number[][] };
    grid: { positions: number[]; values: number[][] };
    channelMean: number[];
    channelMeanAbs: number[];
  }
  const refs = JSON.parse(
    readFileSync(join(ROOT, 'tests/fixtures/sam-antialias-refs.json'), 'utf8')
  ) as { source: string; width: number; height: number; rgb: Case; gray: Case };
  const img = jpeg.decode(readFileSync(join(ROOT, refs.source)), { useTArray: true });

  function check(data: Float32Array, ref: Case): void {
    const n = ref.size;
    const at = (c: number, x: number, y: number): number => data[c * n * n + y * n + x]!;
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      const { x: bx, y: by, size, values } = ref.block;
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
          worst = Math.max(worst, Math.abs(at(c, bx + x, by + y) - values[c]![y * size + x]!));
      const p = ref.grid.positions;
      p.forEach((y, j) =>
        p.forEach((x, i) => {
          worst = Math.max(worst, Math.abs(at(c, x, y) - ref.grid.values[c]![j * p.length + i]!));
        })
      );
    }
    expect(worst, 'largest difference from PyTorch').toBeLessThan(1e-5);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      let sumAbs = 0;
      for (let i = c * n * n; i < (c + 1) * n * n; i++) {
        sum += data[i]!;
        sumAbs += Math.abs(data[i]!);
      }
      expect(sum / (n * n), `channel ${c} mean`).toBeCloseTo(ref.channelMean[c]!, 4);
      expect(sumAbs / (n * n), `channel ${c} mean |v|`).toBeCloseTo(ref.channelMeanAbs[c]!, 4);
    }
  }

  it('resizes the RGB slide 2560 × 1024 to 1024 × 1024 like PyTorch', () => {
    expect([img.width, img.height]).toEqual([refs.width, refs.height]);
    check(preprocessRgbPatchForSam(img.data, img.width, img.height, 1024).data, refs.rgb);
  });

  it('resizes a grey slice shrunk along both axes (2560 × 1024 to 1008²) like PyTorch', () => {
    const green = new Float32Array(img.width * img.height);
    for (let i = 0; i < green.length; i++) green[i] = img.data[i * 4 + 1]!;
    check(preprocessSliceForSam(green, img.width, img.height, 1008).data, refs.gray);
  });
});
