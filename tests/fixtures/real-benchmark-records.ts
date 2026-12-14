/**
 * Benchmark records scored on a real CT, as TAMIAS 0.16.2 wrote them, for
 * Evaluate › Many models. tests/real-benchmark-records.test.ts writes them
 * into e2e/fixtures/many-models/ (the end-to-end tests cannot import the
 * app's scorer) and checks the files there match what the scorer gives.
 *
 * Nothing here is drawn or made up: the image is examples/real/chest_ct.nii.gz
 * (Lung-PET-CT-Dx via IDC, CC BY 4.0; see examples/real/README.md), in
 * Hounsfield units. Each "case" is one slab of axial slices; the first half
 * of the slabs is one dataset and the second half another. The reference
 * mask of a slab marks soft tissue (20 to 80 HU) as label 1 and bone (400 to
 * 1200 HU) as label 2; each "model" marks the same bands moved by a fixed
 * number of HU. The app's own scorer (src/lib/metrics/segmentation) measures
 * every model against the reference, surface distances included, so the
 * Dice, HD95 and volumes are real measurements of the same image.
 *
 * The case ids name slabs ("slab-07"), the datasets are named after the
 * image's halves, and no record carries a patient id. Run times are not
 * measured: `inferMs` is a fixed number per model.
 */
import { createHash } from 'node:crypto';
import { multiLabelMetrics } from '../../src/lib/metrics/segmentation';
import type { BenchmarkRecord } from '../../src/lib/benchmark/types';
import { readChestCt, type Ct } from '../../e2e/real-label-volumes';

const LABELS: { value: number; name: string; low: number; high: number }[] = [
  { value: 1, name: 'Soft tissue', low: 20, high: 80 },
  { value: 2, name: 'Bone', low: 400, high: 1200 },
];

/** The four "models": the bands moved by this many HU. */
const SHIFTS: { name: string; shift: number; inferMs: number }[] = [
  { name: 'Band shift +5 HU', shift: 5, inferMs: 820 },
  { name: 'Band shift -10 HU', shift: -10, inferMs: 910 },
  { name: 'Band shift +20 HU', shift: 20, inferMs: 1040 },
  { name: 'Band shift -30 HU', shift: -30, inferMs: 1310 },
];

export const DATASETS = ['chest-ct-upper', 'chest-ct-lower'] as const;

/** Slices per slab. */
const SLICES = 2;

let cached: Ct | null = null;
const ct = () => (cached ??= readChestCt());

function slabMask(c: Ct, z0: number, shift: number): Uint8Array {
  const [nx, ny] = c.dims;
  const plane = nx * ny;
  const out = new Uint8Array(plane * SLICES);
  for (let i = 0; i < out.length; i++) {
    const v = c.hu[z0 * plane + i]!;
    for (const b of LABELS) if (v >= b.low + shift && v < b.high + shift) out[i] = b.value;
  }
  return out;
}

/**
 * One record per model and slab, in the shape 0.16.2 stored (one
 * `tamias.benchmark.v1` object per line). Slabs alternate between the two
 * datasets' halves of the image: the first half of the slabs is
 * `chest-ct-upper`, the second `chest-ct-lower`.
 */
export function realRecords(): BenchmarkRecord[] {
  const c = ct();
  const [nx, ny, nz] = c.dims;
  const slabs = Math.floor(nz / SLICES);
  const out: BenchmarkRecord[] = [];
  for (let s = 0; s < slabs; s++) {
    const z0 = s * SLICES;
    const ref = slabMask(c, z0, 0);
    const dataset = s < slabs / 2 ? DATASETS[0] : DATASETS[1];
    const caseId = `slab-${String(s + 1).padStart(2, '0')}`;
    for (const m of SHIFTS) {
      const pred = slabMask(c, z0, m.shift);
      const metrics = multiLabelMetrics(ref, pred, [nx, ny, SLICES], c.spacing, LABELS.map((l) => l.value));
      out.push({
        schema: 'tamias.benchmark.v1',
        id: `run:${m.name}:${dataset}:${caseId}`,
        profileId: 'default',
        datasetName: dataset,
        task: 'segmentation',
        model: { name: m.name, version: '1', sha256: createHash('sha256').update(m.name).digest('hex') },
        case: { caseId, imageName: 'chest_ct.nii.gz', meta: { sliceThicknessMm: c.spacing[2] } },
        runtime: { provider: 'wasm', inferMs: m.inferMs, totalMs: m.inferMs + 150 },
        segmentation: metrics.perLabel,
        labelNames: Object.fromEntries(LABELS.map((l) => [l.value, l.name])),
        createdAt: '2026-09-20T10:00:00.000Z',
        appVersion: '0.16.2',
      });
    }
  }
  return out;
}

/** NDJSON as the 0.16.2 store wrote it: one record per line, no newline at the end (NaN written as null). */
export function ndjson(records: readonly BenchmarkRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n');
}
