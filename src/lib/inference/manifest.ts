import type { EnsembleMember, EnsembleSpec, ModelManifest, PaddingSpec } from '../../types';
import { isModelOrientation } from './orientation';
import { isBoxDetectorOutput, parseDetectionOutput } from '../boxes/manifest';
import { parseInstanceOutput } from '../instances/manifest';
import { IMAGENET_MEAN, IMAGENET_STD } from '../boxes/preprocess';

/**
 * Things in a radiology manifest that are accepted but do nothing, said as
 * plain warning lines when the model is added. `zscore_volume` takes each
 * study's own mean and standard deviation, so a `mean` or `std` beside it is
 * ignored.
 */
export function manifestWarnings(raw: unknown): string[] {
  const norm = (raw as { normalization?: unknown } | null)?.normalization;
  if (typeof norm !== 'object' || norm === null) return [];
  const n = norm as Record<string, unknown>;
  if (n.type === 'zscore_volume' && ('mean' in n || 'std' in n)) {
    return ["zscore_volume uses each study's own mean and standard deviation: the manifest's mean and std are ignored."];
  }
  return [];
}

/**
 * Validate a parsed JSON object as a ModelManifest. Throws with a precise
 * error message on the first malformed field. This is intentionally strict;
 * the manifest drives every preprocessing decision and a silent default
 * could produce clinically wrong masks.
 */
export function parseManifest(raw: unknown): ModelManifest {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Manifest must be a JSON object.');
  }
  const m = raw as Record<string, unknown>;

  const name = expectString(m, 'name');
  const version = expectString(m, 'version');
  const license = expectString(m, 'license');
  const modality = expectEnum(m, 'modality', ['CT', 'MR', 'PT', 'XR', 'US', 'Other'] as const);
  const outRaw = m.output;
  // A box detector runs on each 2D slice as shown, at its own input size: no resampling.
  const boxes = typeof outRaw === 'object' && outRaw !== null && isBoxDetectorOutput(outRaw as Record<string, unknown>);
  const instances = typeof outRaw === 'object' && outRaw !== null && (outRaw as Record<string, unknown>).type === 'instance-segmentation';
  // A 2D image model: a box detector or an instance segmenter.
  const detector = boxes || instances;
  if (typeof outRaw === 'object' && outRaw !== null && (outRaw as Record<string, unknown>).type === 'detection' && !detector) {
    throw new Error('Manifest "output.decoder" is missing: a radiology detector must name its decoder (rf-detr, deformable-detr or detr).');
  }
  const spacing: [number, number, number] = detector && m.spacing === undefined ? [1, 1, 1] : expectTriple(m, 'spacing');
  // Voxel order the network expects: "native" (default) or a three-letter
  // axis code such as RAS / LPS (see src/lib/inference/orientation.ts).
  const orientation = m.orientation === undefined ? 'native' : m.orientation;
  if (!isModelOrientation(orientation)) {
    throw new Error(
      'Manifest "orientation" must be "native" or a three-letter axis code such as RAS or LPS (one of R/L, A/P, S/I each).'
    );
  }

  const norm = m.normalization;
  if (typeof norm !== 'object' || norm === null) {
    throw new Error('Manifest field "normalization" must be an object.');
  }
  const normType = (norm as Record<string, unknown>).type;
  let normalization: ModelManifest['normalization'];
  switch (normType) {
    case 'window':
      normalization = {
        type: 'window',
        level: expectNumber(norm as Record<string, unknown>, 'level'),
        width: expectNumber(norm as Record<string, unknown>, 'width'),
      };
      break;
    case 'zscore':
      normalization = {
        type: 'zscore',
        mean: expectNumber(norm as Record<string, unknown>, 'mean'),
        std: expectNumber(norm as Record<string, unknown>, 'std'),
      };
      break;
    case 'minmax':
      normalization = {
        type: 'minmax',
        min: expectNumber(norm as Record<string, unknown>, 'min'),
        max: expectNumber(norm as Record<string, unknown>, 'max'),
      };
      break;
    case 'zscore_volume': {
      const clip = (norm as Record<string, unknown>).clip;
      if (clip === undefined) normalization = { type: 'zscore_volume' };
      else if (
        Array.isArray(clip) &&
        clip.length === 2 &&
        clip.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
        (clip[0] as number) < (clip[1] as number)
      ) {
        normalization = { type: 'zscore_volume', clip: [clip[0] as number, clip[1] as number] };
      } else throw new Error('Manifest "normalization.clip" must be [low, high] with low < high.');
      break;
    }
    case 'none':
      normalization = { type: 'none' };
      break;
    default:
      throw new Error(`Manifest "normalization.type" must be window|zscore|zscore_volume|minmax|none.`);
  }

  const inf = m.inference;
  if (typeof inf !== 'object' || inf === null) {
    throw new Error('Manifest field "inference" must be an object.');
  }
  const infObj = inf as Record<string, unknown>;
  let inference: ModelManifest['inference'];
  if (infObj.type === 'whole') {
    if (infObj.padding !== undefined) {
      throw new Error('Manifest "inference.padding" is for "sliding_window" models only; a whole-volume model is not padded.');
    }
    inference = { type: 'whole' };
  } else if (infObj.type === 'sliding_window') {
    inference = {
      type: 'sliding_window',
      patch: expectTriple(infObj, 'patch'),
      overlap: expectNumber(infObj, 'overlap'),
    };
    if (infObj.padding !== undefined) inference.padding = parsePadding(infObj.padding);
  } else if (infObj.type === 'slice') {
    if (!detector) {
      throw new Error('Manifest "inference.type": "slice" is for 2D image models: box detectors ("output.type" "detection" with a "decoder") and "instance-segmentation".');
    }
    inference = parseSliceInference(infObj, instances ? 'fit' : 'stretch');
  } else {
    throw new Error(`Manifest "inference.type" must be whole|sliding_window${detector ? '|slice' : ''}.`);
  }
  if (detector) {
    const what = instances ? 'An instance segmenter' : 'A box detector';
    if (inference.type !== 'slice') throw new Error(`${what} needs "inference": {"type": "slice", "inputSize": [width, height], ...}.`);
    if (normalization.type !== 'window' && normalization.type !== 'minmax') {
      throw new Error(`${what} needs "normalization" window or minmax: it turns the slice into 0..1 grey before the RGB normalisation.`);
    }
    if (orientation !== 'native') throw new Error(`${what} runs on the slices as shown: leave "orientation" out (or "native").`);
    if (m.tta !== undefined || m.ensemble !== undefined) throw new Error(`${what} takes no "tta" or "ensemble".`);
  }

  const out = m.output;
  if (typeof out !== 'object' || out === null) {
    throw new Error('Manifest field "output" must be an object.');
  }
  const outObj = out as Record<string, unknown>;
  if (outObj.type !== 'segmentation' && !detector) {
    throw new Error('Manifest "output.type" must be "segmentation", "detection" or "instance-segmentation".');
  }
  const labels = outObj.labels;
  if (typeof labels !== 'object' || labels === null) {
    throw new Error('Manifest "output.labels" must be an object {index: name}.');
  }
  const labelMap: Record<number, string> = {};
  for (const [k, v] of Object.entries(labels)) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error(`Manifest label index "${k}" must be a non-negative integer.`);
    }
    if (typeof v !== 'string') throw new Error(`Manifest label "${k}" name must be a string.`);
    labelMap[idx] = v;
  }
  const colors = outObj.colors;
  let colorMap: Record<number, string> | undefined;
  if (colors !== undefined) {
    if (typeof colors !== 'object' || colors === null) {
      throw new Error('Manifest "output.colors" must be an object {index: hex}.');
    }
    colorMap = {};
    for (const [k, v] of Object.entries(colors)) {
      colorMap[Number(k)] = String(v);
    }
  }

  const manifest: ModelManifest = {
    name,
    version,
    license,
    modality,
    spacing,
    orientation,
    normalization,
    inference,
    output: boxes
      ? parseDetectionOutput(outObj, labelMap, colorMap)
      : instances
        ? parseInstanceOutput(outObj, labelMap, colorMap)
        : {
          type: 'segmentation',
          labels: labelMap,
          ...(colorMap ? { colors: colorMap } : {}),
        },
  };
  if (typeof m.sha256 === 'string') manifest.sha256 = m.sha256;
  if (typeof m.preferredEP === 'string') {
    const ep = m.preferredEP;
    if (!['auto', 'webgpu', 'webnn', 'wasm'].includes(ep)) {
      throw new Error('Manifest "preferredEP" must be one of auto|webgpu|webnn|wasm.');
    }
    manifest.preferredEP = ep as ModelManifest['preferredEP'];
  }
  if (m.tta !== undefined) {
    if (typeof m.tta !== 'object' || m.tta === null) {
      throw new Error('Manifest "tta" must be an object {flips: {x?, y?, z?}}.');
    }
    const flipsRaw = (m.tta as Record<string, unknown>).flips;
    if (typeof flipsRaw !== 'object' || flipsRaw === null) {
      throw new Error('Manifest "tta.flips" must be an object.');
    }
    const flips: { x?: boolean; y?: boolean; z?: boolean } = {};
    for (const axis of ['x', 'y', 'z'] as const) {
      const v = (flipsRaw as Record<string, unknown>)[axis];
      if (v === undefined) continue;
      if (typeof v !== 'boolean') {
        throw new Error(`Manifest "tta.flips.${axis}" must be a boolean.`);
      }
      flips[axis] = v;
    }
    manifest.tta = { flips };
  }
  if (m.ensemble !== undefined) {
    if (manifest.inference.type !== 'sliding_window') throw new Error('An ensemble manifest needs "inference.type": "sliding_window".');
    manifest.ensemble = parseEnsemble(m.ensemble);
  }
  return manifest;
}

/** Largest model input side a box detector may ask for. */
const MAX_INPUT_SIDE = 4096;

function parseSliceInference(o: Record<string, unknown>, defaultResize: 'stretch' | 'fit'): Extract<ModelManifest['inference'], { type: 'slice' }> {
  const size = o.inputSize;
  if (!Array.isArray(size) || size.length !== 2 || !size.every((v) => Number.isInteger(v) && v >= 1 && v <= MAX_INPUT_SIDE)) {
    throw new Error(`Manifest "inference.inputSize" must be [width, height], whole numbers of pixels from 1 to ${MAX_INPUT_SIDE} (RF-DETR Nano: [384, 384]).`);
  }
  const resize = o.resize ?? defaultResize;
  if (resize !== 'stretch' && resize !== 'letterbox' && resize !== 'fit') {
    throw new Error('Manifest "inference.resize" must be "stretch" (RF-DETR), "letterbox" or "fit" (keep the shape, pad right and below: SOLO).');
  }
  const triple = (key: 'mean' | 'std', fallback: readonly number[]): [number, number, number] => {
    const v = o[key];
    if (v === undefined) return [...fallback] as [number, number, number];
    if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === 'number' && Number.isFinite(n)) || (key === 'std' && v.some((n) => n <= 0))) {
      throw new Error(`Manifest "inference.${key}" must be three ${key === 'std' ? 'positive ' : ''}numbers (R, G, B, on the 0..1 scale).`);
    }
    return [v[0], v[1], v[2]] as [number, number, number];
  };
  return { type: 'slice', inputSize: [size[0] as number, size[1] as number], resize, mean: triple('mean', IMAGENET_MEAN), std: triple('std', IMAGENET_STD) };
}

/** Member ids and file names are plain names, resolved next to the manifest: no paths. */
const MEMBER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function parseEnsemble(raw: unknown): EnsembleSpec {
  if (typeof raw !== 'object' || raw === null) throw new Error('Manifest "ensemble" must be an object.');
  const e = raw as Record<string, unknown>;
  if (!Array.isArray(e.members) || e.members.length === 0) {
    throw new Error('Manifest "ensemble.members" must be a non-empty array.');
  }
  const members = e.members.map((x: unknown, i): EnsembleMember => {
    if (typeof x !== 'object' || x === null) throw new Error(`Manifest "ensemble.members[${i}]" must be an object.`);
    const mm = x as Record<string, unknown>;
    if (typeof mm.id !== 'string' || !MEMBER_ID_RE.test(mm.id)) {
      throw new Error(`Manifest "ensemble.members[${i}].id" must be a plain model id.`);
    }
    if (typeof mm.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(mm.sha256)) {
      throw new Error(`Manifest "ensemble.members[${i}].sha256" must be 64 hex characters.`);
    }
    const out: EnsembleMember = { id: mm.id, sha256: mm.sha256.toLowerCase() };
    if (mm.file !== undefined) {
      if (typeof mm.file !== 'string' || !MEMBER_ID_RE.test(mm.file) || !mm.file.endsWith('.onnx')) {
        throw new Error(`Manifest "ensemble.members[${i}].file" must be a plain *.onnx file name.`);
      }
      out.file = mm.file;
    }
    return out;
  });
  if (new Set(members.map((x) => x.id)).size !== members.length) {
    throw new Error('Manifest "ensemble.members" ids must be unique.');
  }
  if (e.aggregation !== 'softmax-mean' && e.aggregation !== 'logit-mean') {
    throw new Error('Manifest "ensemble.aggregation" must be softmax-mean|logit-mean.');
  }
  const spec: EnsembleSpec = { members, aggregation: e.aggregation };
  if (e.tta !== undefined && e.tta !== null) {
    if (e.tta !== 'mirror') throw new Error('Manifest "ensemble.tta" must be "mirror" when present.');
    spec.tta = 'mirror';
  }
  return spec;
}

/**
 * Text whose SHA-256 identifies an ensemble run (results store it as the model's sha256):
 * the member SHA-256 values (lower-case hex, member order) joined by '\n', then
 * '\ntta=mirror' when mirror TTA is on, so a run with TTA and one without never count as the
 * same model. The same rule as the exporter's ensemble_sha256() on the v0.16.2 line.
 */
export function ensembleDigestInput(spec: EnsembleSpec, tta: boolean = spec.tta === 'mirror'): string {
  return spec.members.map((m) => m.sha256.toLowerCase()).join('\n') + (tta ? '\ntta=mirror' : '');
}

/** The name of an ensemble run: the manifest's name, with ' (+mirror TTA)' when TTA is on. */
export function ensembleRunName(manifest: Pick<ModelManifest, 'name'>, tta: boolean): string {
  return tta ? `${manifest.name} (+mirror TTA)` : manifest.name;
}

/** ONNX file name of an ensemble member. */
export function ensembleMemberFile(member: EnsembleMember): string {
  return member.file ?? `${member.id}.onnx`;
}

/**
 * "constant" (the value 0), {"mode": "constant", "value": <number>} or "edge"
 * ({"mode": "edge"}, the form the app stores, is read too).
 */
function parsePadding(v: unknown): PaddingSpec {
  if (v === 'constant') return { mode: 'constant', value: 0 };
  if (v === 'edge') return { mode: 'edge' };
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).sort().join(',');
    if (o.mode === 'edge' && keys === 'mode') return { mode: 'edge' };
    if (o.mode === 'constant' && (keys === 'mode' || keys === 'mode,value')) {
      if (typeof o.value !== 'number' || !Number.isFinite(o.value)) {
        throw new Error('Manifest "inference.padding.value" must be a finite number.');
      }
      return { mode: 'constant', value: o.value };
    }
  }
  throw new Error('Manifest "inference.padding" must be "constant", "edge" or {"mode": "constant", "value": <number>}.');
}

function expectString(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v.length === 0) throw new Error(`Manifest "${key}" must be a non-empty string.`);
  return v;
}

function expectNumber(o: Record<string, unknown>, key: string): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Manifest "${key}" must be a finite number.`);
  return v;
}

function expectTriple(o: Record<string, unknown>, key: string): [number, number, number] {
  const v = o[key];
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error(`Manifest "${key}" must be a 3-tuple of finite numbers.`);
  }
  return [v[0] as number, v[1] as number, v[2] as number];
}

function expectEnum<T extends string>(o: Record<string, unknown>, key: string, allowed: readonly T[]): T {
  const v = o[key];
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    throw new Error(`Manifest "${key}" must be one of ${allowed.join('|')}.`);
  }
  return v as T;
}
