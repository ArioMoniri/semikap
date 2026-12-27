/**
 * The `output` of a box detector manifest, shared by the radiology and the
 * pathology manifests:
 *
 *   { "type": "detection", "decoder": "rf-detr", "boxFormat": "cxcywh-normalized",
 *     "labels": {"1": "nodule"}, "scoreThreshold": 0.3, "topK": 300,
 *     "outputs": {"boxes": "dets", "logits": "labels"} }
 *
 * Strict, like the rest of the manifest: the first bad field fails with what
 * to write instead. docs/MODEL_LOADING.md describes the fields.
 */
import type { DetectionOutputSpec } from '../../types';
import type { DetrActivation } from './detr';

export const DETR_DECODERS = ['rf-detr', 'deformable-detr', 'detr'] as const;

/** sigmoid for RF-DETR and Deformable DETR, softmax with a "no object" class for DETR. */
export function activationOf(decoder: DetectionOutputSpec['decoder']): DetrActivation {
  return decoder === 'detr' ? 'softmax' : 'sigmoid';
}

/** Whether an `output` object is a box detector (it names a decoder), not a point detector. */
export function isBoxDetectorOutput(o: Record<string, unknown>): boolean {
  return o.type === 'detection' && o.decoder !== undefined;
}

export function parseDetectionOutput(o: Record<string, unknown>, labels: Record<number, string>, colors?: Record<number, string>): DetectionOutputSpec {
  const decoder = o.decoder;
  if (typeof decoder !== 'string' || !(DETR_DECODERS as readonly string[]).includes(decoder)) {
    throw new Error(`Manifest "output.decoder" must be one of ${DETR_DECODERS.join('|')}.`);
  }
  if (o.boxFormat !== 'cxcywh-normalized') {
    throw new Error('Manifest "output.boxFormat" must be "cxcywh-normalized" (centre x, centre y, width, height, each 0..1 of the model input).');
  }
  if (Object.keys(labels).length === 0) throw new Error('Manifest "output.labels" must name at least one class.');
  const scoreThreshold = o.scoreThreshold;
  if (typeof scoreThreshold !== 'number' || !(scoreThreshold >= 0 && scoreThreshold < 1)) {
    throw new Error('Manifest "output.scoreThreshold" must be a number from 0 up to (not including) 1.');
  }
  const topK = o.topK;
  if (typeof topK !== 'number' || !Number.isInteger(topK) || topK < 1 || topK > 10000) {
    throw new Error('Manifest "output.topK" must be a whole number from 1 to 10000 (the most boxes kept per image).');
  }
  const spec: DetectionOutputSpec = {
    type: 'detection',
    decoder: decoder as DetectionOutputSpec['decoder'],
    labels,
    ...(colors ? { colors } : {}),
    scoreThreshold,
    topK,
    boxFormat: 'cxcywh-normalized',
  };
  if (o.outputs !== undefined) {
    const n = o.outputs as Record<string, unknown> | null;
    if (typeof n !== 'object' || n === null || typeof n.boxes !== 'string' || !n.boxes || typeof n.logits !== 'string' || !n.logits || n.boxes === n.logits) {
      throw new Error('Manifest "output.outputs" must be {"boxes": "<output name>", "logits": "<output name>"}, two different names.');
    }
    spec.outputs = { boxes: n.boxes, logits: n.logits };
  }
  return spec;
}
