/**
 * The `output` of a SOLO-family manifest, shared by the radiology and the
 * pathology manifests:
 *
 *   { "type": "instance-segmentation", "decoder": "solov2", "export": "raw-heads",
 *     "labels": {"0": "nucleus"}, "scoreThreshold": 0.1, "maskThreshold": 0.5,
 *     "maxInstances": 100, "nms": {"type": "matrix", "kernel": "gaussian", "sigma": 2} }
 *
 * Strict: the first bad field fails with what to write instead. Defaults are
 * mmdetection 3.3.0's SOLO test settings. docs/MODEL_LOADING.md §15.
 */
import type { InstanceSegmentationOutputSpec } from '../../types';

const DECODERS = ['solo', 'decoupled-solo', 'solov2'] as const;
const EXPORTS = ['raw-heads', 'post-processed'] as const;
/** mmdetection's SOLO grids and strides (ResNet-50 FPN configs). */
const GRIDS = [40, 36, 24, 16, 12];
const STRIDES = [8, 8, 16, 32, 32];

function fraction(o: Record<string, unknown>, key: string, fallback: number | undefined, where = 'output'): number {
  const v = o[key] ?? fallback;
  if (typeof v !== 'number' || !(v >= 0 && v < 1)) throw new Error(`Manifest "${where}.${key}" must be a number from 0 up to (not including) 1.`);
  return v;
}

function whole(o: Record<string, unknown>, key: string, fallback: number, max: number, where = 'output'): number {
  const v = o[key] ?? fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw new Error(`Manifest "${where}.${key}" must be a whole number from 1 to ${max}.`);
  return v;
}

function levels(o: Record<string, unknown>, key: string, fallback: number[]): number[] {
  const v = o[key] ?? fallback;
  if (!Array.isArray(v) || v.length === 0 || v.length > 8 || !v.every((n) => Number.isInteger(n) && n >= 1 && n <= 256)) {
    throw new Error(`Manifest "output.${key}" must be one whole number per level, as [${fallback.join(', ')}].`);
  }
  return v as number[];
}

export function parseInstanceOutput(o: Record<string, unknown>, labels: Record<number, string>, colors?: Record<number, string>): InstanceSegmentationOutputSpec {
  const decoder = o.decoder;
  if (typeof decoder !== 'string' || !(DECODERS as readonly string[]).includes(decoder)) {
    throw new Error(`Manifest "output.decoder" must be one of ${DECODERS.join('|')}.`);
  }
  const exp = o.export;
  if (typeof exp !== 'string' || !(EXPORTS as readonly string[]).includes(exp)) {
    throw new Error(
      'Manifest "output.export" must be "raw-heads" (the outputs of mmdetection 3.3.0\'s SOLO heads) or "post-processed" (masks, scores and labels). Other ONNX layouts are not read.'
    );
  }
  if (Object.keys(labels).length === 0) throw new Error('Manifest "output.labels" must name at least one class.');
  const nmsRaw = (o.nms ?? { type: 'matrix' }) as Record<string, unknown>;
  if (typeof nmsRaw !== 'object' || nmsRaw === null) throw new Error('Manifest "output.nms" must be an object.');
  let nms: InstanceSegmentationOutputSpec['nms'];
  if (nmsRaw.type === 'matrix') {
    const kernel = nmsRaw.kernel ?? 'gaussian';
    if (kernel !== 'gaussian' && kernel !== 'linear') throw new Error('Manifest "output.nms.kernel" must be "gaussian" or "linear".');
    const sigma = nmsRaw.sigma ?? 2;
    if (typeof sigma !== 'number' || !(sigma > 0)) throw new Error('Manifest "output.nms.sigma" must be a positive number.');
    nms = { type: 'matrix', kernel, sigma, preTopK: whole(nmsRaw, 'preTopK', 500, 10000, 'output.nms'), filterThreshold: fraction(nmsRaw, 'filterThreshold', 0.05, 'output.nms') };
  } else if (nmsRaw.type === 'mask') {
    const iou = nmsRaw.iou ?? 0.5;
    if (typeof iou !== 'number' || !(iou > 0 && iou <= 1)) throw new Error('Manifest "output.nms.iou" must be a number above 0 and up to 1.');
    nms = { type: 'mask', iou, preTopK: whole(nmsRaw, 'preTopK', 500, 10000, 'output.nms') };
  } else throw new Error('Manifest "output.nms.type" must be "matrix" (SOLOv2\'s Matrix NMS) or "mask" (the original SOLO NMS).');
  const grids = levels(o, 'grids', GRIDS);
  const strides = levels(o, 'strides', STRIDES);
  if (grids.length !== strides.length) throw new Error('Manifest "output.grids" and "output.strides" must have one entry per level each.');
  return {
    type: 'instance-segmentation',
    decoder: decoder as InstanceSegmentationOutputSpec['decoder'],
    export: exp as InstanceSegmentationOutputSpec['export'],
    labels,
    ...(colors ? { colors } : {}),
    scoreThreshold: fraction(o, 'scoreThreshold', 0.1),
    maskThreshold: fraction(o, 'maskThreshold', 0.5),
    maxInstances: whole(o, 'maxInstances', 100, 1000),
    nms,
    grids,
    strides,
  };
}
