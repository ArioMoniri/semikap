// Strict validator for pathology manifests. Mirrors the conventions of
// `src/lib/inference/manifest.ts` (radiology) — every required field is
// checked and the first malformed value fails loudly with a clear message.
// A pathology manifest drives MPP rescaling, patch geometry, and output
// kind, all of which are clinically load-bearing.

import type { PathologyManifest, PathologyNormalization } from '../../types';
import { isHexColor } from './overlay';
import { isBoxDetectorOutput, parseDetectionOutput } from '../boxes/manifest';
import { parseInstanceOutput } from '../instances/manifest';

export function parsePathologyManifest(raw: unknown): PathologyManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Pathology manifest must be a JSON object.');
  }
  const m = raw as Record<string, unknown>;

  const name = expectString(m, 'name');
  const version = expectString(m, 'version');
  const license = expectString(m, 'license');

  const mpp = expectPositiveNumber(m, 'mpp');
  const patch = expectPair(m, 'patch');
  const stride = expectPair(m, 'stride');
  if (![...patch, ...stride].every(Number.isInteger)) {
    throw new Error('Manifest "patch" and "stride" must be whole numbers of pixels.');
  }
  if (patch[0] <= 0 || patch[1] <= 0) {
    throw new Error('Manifest "patch" must be positive.');
  }
  if (stride[0] <= 0 || stride[1] <= 0) {
    throw new Error('Manifest "stride" must be positive.');
  }
  if (stride[0] > patch[0] || stride[1] > patch[1]) {
    throw new Error('Manifest "stride" must not exceed "patch".');
  }

  const channelOrder = expectEnum(m, 'channelOrder', ['rgb', 'bgr'] as const);
  const normalization = parseNormalization(m.normalization);
  const activation =
    m.activation === undefined
      ? undefined
      : expectEnum(m, 'activation', ['softmax', 'sigmoid', 'none'] as const);
  if (m.padColor !== undefined && !(typeof m.padColor === 'string' && isHexColor(m.padColor))) {
    throw new Error('Manifest "padColor" must be a #rrggbb colour.');
  }
  const padColor = typeof m.padColor === 'string' ? m.padColor : undefined;
  const stainNormalization = parseStainNormalization(m.stainNormalization);

  const out = m.output;
  if (typeof out !== 'object' || out === null) {
    throw new Error('Manifest "output" must be an object.');
  }
  const outObj = out as Record<string, unknown>;
  const outType = outObj.type;
  let output: PathologyManifest['output'];
  if (
    outObj.transparentLabel !== undefined &&
    outType !== 'segmentation' &&
    outType !== 'classification'
  ) {
    throw new Error(
      'Manifest "output.transparentLabel" applies to segmentation or classification outputs only.'
    );
  }
  switch (outType) {
    case 'segmentation':
    case 'classification': {
      const labels = parseLabels(outObj.labels, 'output.labels');
      const t = outObj.transparentLabel;
      if (t !== undefined && t !== null && !(typeof t === 'number' && t in labels)) {
        throw new Error(
          'Manifest "output.transparentLabel" must be a declared label index or null.'
        );
      }
      output = {
        type: outType,
        labels,
        ...(outObj.colors ? { colors: parseColors(outObj.colors, 'output.colors') } : {}),
        ...(t !== undefined ? { transparentLabel: t as number | null } : {}),
      };
      break;
    }
    case 'detection': {
      const labels = parseLabels(outObj.labels, 'output.labels');
      const colors = outObj.colors ? parseColors(outObj.colors, 'output.colors') : undefined;
      if (isBoxDetectorOutput(outObj)) {
        // A box detector (RF-DETR): each patch is one model input, boxes merged where patches overlap.
        const merge = outObj.mergeOverlap ?? 0.5;
        if (typeof merge !== 'number' || !(merge > 0 && merge <= 1)) {
          throw new Error('Manifest "output.mergeOverlap" must be a number above 0 and up to 1.');
        }
        if (m.activation !== undefined) {
          throw new Error('A box detector takes no "activation": its "output.decoder" says how scores are read.');
        }
        output = { ...parseDetectionOutput(outObj, labels, colors), mergeOverlap: merge };
        break;
      }
      output = { type: outType, labels, ...(colors ? { colors } : {}) };
      break;
    }
    case 'instance-segmentation': {
      // A SOLO-family model: each patch is one model input, instances merged where patches overlap.
      const merge = outObj.mergeOverlap ?? 0.5;
      if (typeof merge !== 'number' || !(merge > 0 && merge <= 1)) throw new Error('Manifest "output.mergeOverlap" must be a number above 0 and up to 1.');
      if (m.activation !== undefined) throw new Error('An instance segmenter takes no "activation": its "output.decoder" says how scores are read.');
      const labels = parseLabels(outObj.labels, 'output.labels');
      const colors = outObj.colors ? parseColors(outObj.colors, 'output.colors') : undefined;
      output = { ...parseInstanceOutput(outObj, labels, colors), mergeOverlap: merge };
      break;
    }
    case 'heatmap':
      if (
        outObj.color !== undefined &&
        !(typeof outObj.color === 'string' && isHexColor(outObj.color))
      ) {
        throw new Error('Manifest "output.color" must be a #rrggbb colour.');
      }
      output = {
        type: 'heatmap',
        label: expectString(outObj, 'label'),
        ...(typeof outObj.color === 'string' ? { color: outObj.color } : {}),
      };
      break;
    default:
      throw new Error(
        'Manifest "output.type" must be segmentation|classification|detection|heatmap|instance-segmentation.'
      );
  }

  const preferredEPRaw = m.preferredEP;
  let preferredEP: PathologyManifest['preferredEP'];
  if (preferredEPRaw === undefined) {
    preferredEP = 'auto';
  } else if (
    preferredEPRaw === 'auto' ||
    preferredEPRaw === 'webgpu' ||
    preferredEPRaw === 'webnn' ||
    preferredEPRaw === 'wasm'
  ) {
    preferredEP = preferredEPRaw;
  } else {
    throw new Error('Manifest "preferredEP" must be auto|webgpu|webnn|wasm.');
  }

  if (
    m.sha256 !== undefined &&
    !(typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(m.sha256))
  ) {
    throw new Error('Manifest "sha256" must be a 64-character hex digest.');
  }
  const sha256 = typeof m.sha256 === 'string' ? m.sha256 : undefined;

  // The channel and focal plane the model takes (#284), for slides with several.
  if (m.inputChannel !== undefined && !(typeof m.inputChannel === 'string' && m.inputChannel.trim())) {
    throw new Error('Manifest "inputChannel" must be a channel name or "all".');
  }
  const inputChannel = typeof m.inputChannel === 'string' ? m.inputChannel.trim() : undefined;
  const plane = m.inputFocalPlane;
  if (plane !== undefined && plane !== 'any' && !(typeof plane === 'number' && Number.isInteger(plane) && plane >= 1)) {
    throw new Error('Manifest "inputFocalPlane" must be a plane number from 1, or "any".');
  }
  const inputFocalPlane = plane as PathologyManifest['inputFocalPlane'];

  return {
    name,
    version,
    license,
    mpp,
    patch,
    stride,
    channelOrder,
    normalization,
    ...(padColor ? { padColor } : {}),
    ...(stainNormalization ? { stainNormalization } : {}),
    ...(activation ? { activation } : {}),
    output,
    preferredEP,
    ...(sha256 ? { sha256 } : {}),
    ...(inputChannel ? { inputChannel } : {}),
    ...(inputFocalPlane !== undefined ? { inputFocalPlane } : {}),
  };
}

// ── helpers ────────────────────────────────────────────────────────────

function expectString(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v.length === 0) {
    throw new Error(`Manifest field "${key}" must be a non-empty string.`);
  }
  return v;
}

function expectPositiveNumber(o: Record<string, unknown>, key: string): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`Manifest field "${key}" must be a positive number.`);
  }
  return v;
}

function expectPair(o: Record<string, unknown>, key: string): [number, number] {
  const v = o[key];
  if (!Array.isArray(v) || v.length !== 2 || v.some((n) => typeof n !== 'number')) {
    throw new Error(`Manifest field "${key}" must be an array of two numbers.`);
  }
  return [v[0] as number, v[1] as number];
}

function expectEnum<T extends readonly string[]>(
  o: Record<string, unknown>,
  key: string,
  allowed: T
): T[number] {
  const v = o[key];
  if (typeof v !== 'string' || !allowed.includes(v as T[number])) {
    throw new Error(`Manifest field "${key}" must be one of ${allowed.join('|')}.`);
  }
  return v as T[number];
}

function parseNormalization(raw: unknown): PathologyNormalization {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Manifest "normalization" must be an object.');
  }
  const n = raw as Record<string, unknown>;
  switch (n.type) {
    case 'none':
      return { type: 'none' };
    case 'imagenet': {
      const mean = parseTriple(n.mean, 'normalization.mean');
      const std = parseTriple(n.std, 'normalization.std');
      if (std.some((s) => s === 0)) {
        throw new Error('Manifest "normalization.std" components must be non-zero.');
      }
      return { type: 'imagenet', mean, std };
    }
    case 'minmax':
      return {
        type: 'minmax',
        min: typeof n.min === 'number' ? n.min : 0,
        max: typeof n.max === 'number' ? n.max : 1,
      };
    default:
      throw new Error('Manifest "normalization.type" must be none|imagenet|minmax.');
  }
}

function parseTriple(v: unknown, key: string): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number')) {
    throw new Error(`Manifest field "${key}" must be an array of three numbers.`);
  }
  return [v[0] as number, v[1] as number, v[2] as number];
}

function parseLabels(raw: unknown, key: string): Record<number, string> {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`Manifest "${key}" must be an object mapping index → label name.`);
  }
  const out: Record<number, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error(`Manifest "${key}" key "${k}" must be a non-negative integer.`);
    }
    if (typeof v !== 'string') {
      throw new Error(`Manifest "${key}.${k}" must be a string.`);
    }
    out[idx] = v;
  }
  if (Object.keys(out).length === 0) {
    throw new Error(`Manifest "${key}" must declare at least one label.`);
  }
  return out;
}

function parseColors(raw: unknown, key: string): Record<number, string> {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`Manifest "${key}" must be an object mapping index → CSS color.`);
  }
  const out: Record<number, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error(`Manifest "${key}" key "${k}" must be a non-negative integer.`);
    }
    if (typeof v !== 'string' || !isHexColor(v)) {
      throw new Error(`Manifest "${key}.${k}" must be a #rrggbb colour.`);
    }
    out[idx] = v;
  }
  return out;
}

/** The optional "stainNormalization": { method: "macenko" | "reinhard", target?: … }. */
function parseStainNormalization(v: unknown): PathologyManifest['stainNormalization'] {
  if (v === undefined) return undefined;
  const bad = (why: string): never => {
    throw new Error(`Manifest "stainNormalization" ${why}`);
  };
  if (typeof v !== 'object' || v === null || Array.isArray(v)) bad('must be an object with a "method".');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'method' && k !== 'target') bad(`has an unknown key "${k}".`);
  if (o.method !== 'macenko' && o.method !== 'reinhard') bad('"method" must be "macenko" or "reinhard".');
  const method = o.method as 'macenko' | 'reinhard';
  if (o.target === undefined) return { method };
  const t = o.target as Record<string, unknown>;
  const triple = (x: unknown) => Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === 'number' && Number.isFinite(n));
  const pair = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
  if (typeof t !== 'object' || t === null) bad('"target" must be an object.');
  if (method === 'macenko') {
    const vs = t.vectors as unknown[];
    if (!(Array.isArray(vs) && vs.length === 2 && vs.every(triple) && pair(t.maxC))) bad('"target" for Macenko needs "vectors" (two [r, g, b] optical density vectors) and "maxC" (two numbers above 0).');
    const unit = (x: number[]) => {
      const n = Math.hypot(x[0]!, x[1]!, x[2]!);
      if (!(n > 0)) bad('"target.vectors" must not be zero.');
      return x.map((y) => y / n) as [number, number, number];
    };
    return { method, target: { vectors: [unit(vs[0] as number[]), unit(vs[1] as number[])], maxC: [...(t.maxC as [number, number])] } };
  }
  if (!(triple(t.mean) && triple(t.std) && (t.std as number[]).every((n) => n > 0))) bad('"target" for Reinhard needs "mean" and "std" (three numbers each, std above 0).');
  return { method, target: { mean: [...(t.mean as [number, number, number])], std: [...(t.std as [number, number, number])] } };
}
