/**
 * `tamias.foundation.v1` model manifests for foundation models:
 *
 *  - `embedding`   image encoders (DINOv2, RAD-DINO, I-JEPA, CLIP/SigLIP vision towers …)
 *  - `world-model` JEPA-style encoder + predictor pairs (V-JEPA 2 and similar)
 *  - `vlm`         vision-language models (SmolVLM, Florence-2, Qwen-VL, MedGemma …);
 *                  Florence-2 is marked `architecture: "florence-2"` (task tokens)
 *
 * Runtimes: `ort` runs the ONNX files directly with onnxruntime-web (full control over
 * inputs, used for encoders and world models); `transformers.js` hands a Hugging Face
 * style model folder to Transformers.js (processors, tokenizers, generation loop).
 *
 * The parser is strict: unknown fields, wrong types and inconsistent values are
 * rejected with the JSON path of the offending field, because the manifest drives
 * preprocessing and a silent default could produce wrong embeddings.
 *
 * Segmentation manifests keep their own parser (src/lib/inference/manifest.ts);
 * `parseAnyManifest` routes between the two on the `task` field.
 */

import { parseManifest } from '../inference/manifest';
import type { ModelManifest } from '../../types';

const FOUNDATION_SCHEMA = 'tamias.foundation.v1';

export type Dtype = 'fp32' | 'fp16' | 'int8' | 'uint8' | 'q8' | 'q4' | 'q4f16' | 'bnb4' | 'quantized';
const DTYPES: readonly Dtype[] = ['fp32', 'fp16', 'int8', 'uint8', 'q8', 'q4', 'q4f16', 'bnb4', 'quantized'];

export interface LicenseInfo {
  /** SPDX identifier when one exists. */
  spdx?: string;
  /** Licence name as shown to the user. */
  name: string;
  url?: string;
  nonCommercial: boolean;
  /** No derivatives: converted or quantised copies must not be redistributed. */
  noDerivatives?: boolean;
  /** Access requires accepting terms on the model hub. */
  gated: boolean;
  clinicalUse: 'research-only' | 'prohibited' | 'unspecified';
  /** Attribution or notice text the licence requires. */
  notice?: string;
}

export interface ModelFile {
  role: string;
  /** Path relative to the model folder, e.g. "onnx/model_fp16.onnx". */
  path: string;
  sha256?: string;
  dtype?: Dtype;
  /** External-data sidecars (`.onnx_data`) referenced by the graph. */
  externalData?: { path: string; sha256?: string }[];
}

export interface ImagePreprocess {
  /** ONNX input name. */
  name: string;
  /**
   * Model input size [height, width]; images are resized (bilinear) to it, or, with
   * `resize`, centre-cropped to it after a shortest-edge resize.
   */
  size: [number, number];
  /**
   * Resize so the shorter side equals `shortestEdge` (keeping the aspect ratio), then
   * centre-crop `size`, like Hugging Face processors with `size.shortest_edge` and
   * `crop_size` (V-JEPA 2: 292 then 256).
   */
  resize?: { shortestEdge: number };
  channels: 1 | 3;
  /** Multiplier applied to 8-bit values before normalisation (usually 1/255). */
  rescale: number;
  mean: number[];
  std: number[];
  /** Optional CT/MR window applied to scalar slices before 8-bit conversion. */
  window?: { level: number; width: number };
}

export interface ImageInputSpec extends ImagePreprocess {
  kind: 'image';
  layout: 'NCHW' | 'NHWC';
}

export interface ImageSequenceInputSpec extends ImagePreprocess {
  kind: 'image-sequence';
  layout: 'NTCHW';
  /** Frames per clip at export time. */
  frames: number;
  /** Frames folded into one token row (V-JEPA 2 uses 2). */
  tubeletSize: number;
}

/** Transformers.js models take preprocessing from the model folder's processor config. */
export interface ProcessorInputSpec {
  kind: 'image';
  maxImages?: number;
}

interface Common {
  schema: typeof FOUNDATION_SCHEMA;
  name: string;
  version: string;
  description?: string;
  family?: 'jepa' | 'dino' | 'clip' | 'siglip' | 'mae' | 'vlm' | 'other';
  license: LicenseInfo;
  /** Where the weights come from; drives the explicit "Download from Hugging Face" action. */
  source?: { hfRepo: string; revision?: string };
  preferredEP?: 'auto' | 'webgpu' | 'wasm';
  /** Microns per pixel of the images the model was trained on (pathology encoders). */
  mpp?: number;
}

export interface OrtEmbeddingManifest extends Common {
  task: 'embedding';
  runtime: 'ort';
  files: ModelFile[];
  /**
   * `image-sequence`: a video encoder used on still images; each image is repeated over
   * `frames` frames (V-JEPA 2 needs at least one tubelet of 2).
   */
  input: ImageInputSpec | ImageSequenceInputSpec;
  /** Largest batch the graph accepts (exports with a fixed batch dimension need 1). */
  maxBatch?: number;
  output: { name: string; pool: 'none' | 'cls' | 'mean'; dim: number; normalize: boolean };
}

export interface TjsEmbeddingManifest extends Common {
  task: 'embedding';
  runtime: 'transformers.js';
  files?: ModelFile[];
  dtype?: Dtype | Record<string, Dtype>;
  input?: ProcessorInputSpec;
  output: { pool: 'pooler' | 'cls' | 'mean'; dim?: number; normalize: boolean };
}

export type EmbeddingManifest = OrtEmbeddingManifest | TjsEmbeddingManifest;

export interface WorldModelManifest extends Common {
  task: 'world-model';
  runtime: 'ort';
  files: ModelFile[];
  input: ImageSequenceInputSpec;
  tokens: {
    /** Encoder output name. */
    output: string;
    /** Token grid [t, h, w] at `input.frames`. */
    grid: [number, number, number];
    dim: number;
    /** The encoder accepts any (tubelet-aligned) number of frames. */
    dynamicFrames: boolean;
  };
  predictor: {
    tokens: string;
    contextIdx: string;
    targetIdx: string;
    output: string;
    /**
     * True when the encoder sees the whole clip before masking (Hugging Face V-JEPA 2
     * export), so context tokens have attended to the targets. Masked-block errors are
     * then optimistic; the causal-future protocol avoids this by encoding context frames
     * only.
     */
    contextLeak: boolean;
  };
  /** 'target': LN on the target only (V-JEPA loss); 'layernorm': on both; 'none'. */
  targetNorm: 'layernorm' | 'target' | 'none';
}

export type VlmCapability = 'vqa' | 'caption' | 'report' | 'reasoning-trace' | 'grounding' | 'detection';
const VLM_CAPABILITIES: readonly VlmCapability[] = ['vqa', 'caption', 'report', 'reasoning-trace', 'grounding', 'detection'];

export interface VlmManifest extends Common {
  task: 'vlm';
  runtime: 'transformers.js';
  /**
   * "chat" (default): image-text-to-text models with a chat template (SmolVLM, Qwen-VL,
   * Gemma 3). "florence-2": task-token encoder-decoder (captions, detection, grounding;
   * no free-form questions).
   */
  architecture?: 'chat' | 'florence-2';
  files?: ModelFile[];
  dtype?: Dtype | Record<string, Dtype>;
  input: ProcessorInputSpec;
  prompt?: { system?: string; closedSuffix?: string; openSuffix?: string; reasoningSuffix?: string };
  generation: { maxNewTokens: number; doSample: boolean; temperature?: number; topK?: number };
  capabilities: VlmCapability[];
}

export type FoundationManifest = EmbeddingManifest | WorldModelManifest | VlmManifest;

export type AnyManifest = { task: 'segmentation'; manifest: ModelManifest } | FoundationManifest;

// --- parsing helpers ---------------------------------------------------------

type Obj = Record<string, unknown>;

class FoundationManifestError extends Error {
  constructor(
    readonly path: string,
    detail: string,
  ) {
    super(`${path}: ${detail}`);
    this.name = 'FoundationManifestError';
  }
}

function fail(path: string, detail: string): never {
  throw new FoundationManifestError(path, detail);
}

function show(v: unknown): string {
  if (v === undefined) return 'nothing';
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

function obj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, `expected an object, got ${show(v)}`);
  return v as Obj;
}

function allowOnly(o: Obj, path: string, keys: readonly string[]): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) fail(path, `unknown field "${k}" (allowed: ${keys.join(', ')})`);
}

function str(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.trim() === '') fail(path, `expected a non-empty string, got ${show(v)}`);
  return v;
}

function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') fail(path, `expected true or false, got ${show(v)}`);
  return v;
}

function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, `expected a finite number, got ${show(v)}`);
  return v;
}

function posInt(v: unknown, path: string): number {
  const n = num(v, path);
  if (!Number.isInteger(n) || n < 1) fail(path, `expected a positive integer, got ${n}`);
  return n;
}

function oneOf<T extends string>(v: unknown, path: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    fail(path, `expected one of ${allowed.join(', ')}, got ${show(v)}`);
  }
  return v as T;
}

function numList(v: unknown, path: string, len: number): number[] {
  if (!Array.isArray(v) || v.length !== len) fail(path, `expected ${len} numbers, got ${show(v)}`);
  return v.map((x, i) => num(x, `${path}[${i}]`));
}

const HF_REPO_RE = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/;
const SHA_RE = /^[0-9a-f]{64}$/;

function relPath(v: unknown, path: string): string {
  const p = str(v, path);
  if (p.startsWith('/') || p.includes('\\') || p.split('/').some((s) => s === '..' || s === '')) {
    fail(path, `expected a relative path inside the model folder, got ${show(p)}`);
  }
  return p;
}

function parseLicense(v: unknown, path: string): LicenseInfo {
  const o = obj(v, path);
  allowOnly(o, path, ['spdx', 'name', 'url', 'nonCommercial', 'noDerivatives', 'gated', 'clinicalUse', 'notice']);
  const lic: LicenseInfo = {
    name: str(o.name, `${path}.name`),
    nonCommercial: bool(o.nonCommercial, `${path}.nonCommercial`),
    gated: bool(o.gated, `${path}.gated`),
    clinicalUse: oneOf(o.clinicalUse, `${path}.clinicalUse`, ['research-only', 'prohibited', 'unspecified'] as const),
  };
  if (o.spdx !== undefined) lic.spdx = str(o.spdx, `${path}.spdx`);
  if (o.url !== undefined) {
    lic.url = str(o.url, `${path}.url`);
    if (!/^https:\/\//.test(lic.url)) fail(`${path}.url`, 'expected an https:// link');
  }
  if (o.noDerivatives !== undefined) lic.noDerivatives = bool(o.noDerivatives, `${path}.noDerivatives`);
  if (o.notice !== undefined) lic.notice = str(o.notice, `${path}.notice`);
  const label = `${lic.spdx ?? ''} ${lic.name}`;
  if (/(-NC\b|-NC-|non-?commercial)/i.test(label) && !lic.nonCommercial) {
    fail(`${path}.nonCommercial`, `"${lic.name}" is a non-commercial licence; set nonCommercial to true`);
  }
  if (/(-ND\b|-ND-|no-?derivatives)/i.test(label) && lic.noDerivatives !== true) {
    fail(`${path}.noDerivatives`, `"${lic.name}" is a no-derivatives licence; set noDerivatives to true`);
  }
  return lic;
}

function parseDtype(v: unknown, path: string): Dtype | Record<string, Dtype> {
  if (typeof v === 'string') return oneOf(v, path, DTYPES);
  const o = obj(v, path);
  const out: Record<string, Dtype> = {};
  for (const [k, x] of Object.entries(o)) out[k] = oneOf(x, `${path}.${k}`, DTYPES);
  if (Object.keys(out).length === 0) fail(path, 'expected at least one component');
  return out;
}

function parseFiles(v: unknown, path: string): ModelFile[] {
  if (!Array.isArray(v)) fail(path, `expected an array, got ${show(v)}`);
  const files = v.map((x, i) => {
    const p = `${path}[${i}]`;
    const o = obj(x, p);
    allowOnly(o, p, ['role', 'path', 'sha256', 'dtype', 'externalData']);
    const f: ModelFile = { role: str(o.role, `${p}.role`), path: relPath(o.path, `${p}.path`) };
    if (o.sha256 !== undefined) {
      const h = str(o.sha256, `${p}.sha256`);
      if (!SHA_RE.test(h)) fail(`${p}.sha256`, 'expected 64 lowercase hex characters');
      f.sha256 = h;
    }
    if (o.dtype !== undefined) f.dtype = oneOf(o.dtype, `${p}.dtype`, DTYPES);
    if (o.externalData !== undefined) {
      if (!Array.isArray(o.externalData)) fail(`${p}.externalData`, 'expected an array');
      f.externalData = o.externalData.map((e, j) => {
        const ep = `${p}.externalData[${j}]`;
        const eo = obj(e, ep);
        allowOnly(eo, ep, ['path', 'sha256']);
        const ed: { path: string; sha256?: string } = { path: relPath(eo.path, `${ep}.path`) };
        if (eo.sha256 !== undefined) {
          const h = str(eo.sha256, `${ep}.sha256`);
          if (!SHA_RE.test(h)) fail(`${ep}.sha256`, 'expected 64 lowercase hex characters');
          ed.sha256 = h;
        }
        return ed;
      });
    }
    return f;
  });
  const roles = files.map((f) => f.role);
  roles.forEach((r, i) => {
    if (roles.indexOf(r) !== i) fail(`${path}[${i}].role`, `duplicate role "${r}"`);
  });
  return files;
}

function requireRoles(files: ModelFile[], path: string, roles: readonly string[]): void {
  for (const r of roles) if (!files.some((f) => f.role === r)) fail(path, `needs a file with role "${r}"`);
}

const PRE_KEYS = ['kind', 'name', 'size', 'resize', 'channels', 'rescale', 'mean', 'std', 'window', 'layout'] as const;

function parsePreprocess(o: Obj, path: string): ImagePreprocess {
  const channels = num(o.channels, `${path}.channels`);
  if (channels !== 1 && channels !== 3) fail(`${path}.channels`, `expected 1 or 3, got ${channels}`);
  const size = numList(o.size, `${path}.size`, 2);
  size.forEach((s, i) => posInt(s, `${path}.size[${i}]`));
  const rescale = num(o.rescale, `${path}.rescale`);
  if (!(rescale > 0)) fail(`${path}.rescale`, 'expected a positive number');
  const mean = numList(o.mean, `${path}.mean`, channels);
  const std = numList(o.std, `${path}.std`, channels);
  std.forEach((s, i) => {
    if (!(s > 0)) fail(`${path}.std[${i}]`, `expected a positive standard deviation, got ${s}`);
  });
  const pre: ImagePreprocess = {
    name: str(o.name, `${path}.name`),
    size: [size[0]!, size[1]!],
    channels,
    rescale,
    mean,
    std,
  };
  if (o.window !== undefined) {
    const w = obj(o.window, `${path}.window`);
    allowOnly(w, `${path}.window`, ['level', 'width']);
    const width = num(w.width, `${path}.window.width`);
    if (!(width > 0)) fail(`${path}.window.width`, 'expected a positive width');
    pre.window = { level: num(w.level, `${path}.window.level`), width };
  }
  if (o.resize !== undefined) {
    const r = obj(o.resize, `${path}.resize`);
    allowOnly(r, `${path}.resize`, ['shortestEdge']);
    const edge = posInt(r.shortestEdge, `${path}.resize.shortestEdge`);
    if (edge < Math.max(pre.size[0], pre.size[1])) {
      fail(`${path}.resize.shortestEdge`, `${edge} is smaller than the crop size ${pre.size.join(' × ')}`);
    }
    pre.resize = { shortestEdge: edge };
  }
  return pre;
}

function parseImageInput(v: unknown, path: string): ImageInputSpec {
  const o = obj(v, path);
  allowOnly(o, path, PRE_KEYS);
  if (o.kind !== 'image') fail(`${path}.kind`, `expected "image", got ${show(o.kind)}`);
  return { kind: 'image', ...parsePreprocess(o, path), layout: oneOf(o.layout, `${path}.layout`, ['NCHW', 'NHWC'] as const) };
}

function parseSequenceInput(v: unknown, path: string): ImageSequenceInputSpec {
  const o = obj(v, path);
  allowOnly(o, path, [...PRE_KEYS, 'frames', 'tubeletSize']);
  if (o.kind !== 'image-sequence') fail(`${path}.kind`, `expected "image-sequence", got ${show(o.kind)}`);
  const frames = posInt(o.frames, `${path}.frames`);
  const tubeletSize = posInt(o.tubeletSize, `${path}.tubeletSize`);
  if (frames % tubeletSize !== 0) fail(`${path}.frames`, `${frames} frames are not a multiple of the tubelet size ${tubeletSize}`);
  return {
    kind: 'image-sequence',
    ...parsePreprocess(o, path),
    layout: oneOf(o.layout, `${path}.layout`, ['NTCHW'] as const),
    frames,
    tubeletSize,
  };
}

function parseProcessorInput(v: unknown, path: string): ProcessorInputSpec {
  const o = obj(v, path);
  allowOnly(o, path, ['kind', 'maxImages']);
  if (o.kind !== 'image') fail(`${path}.kind`, `expected "image", got ${show(o.kind)}`);
  const spec: ProcessorInputSpec = { kind: 'image' };
  if (o.maxImages !== undefined) spec.maxImages = posInt(o.maxImages, `${path}.maxImages`);
  return spec;
}

function parseCommon(o: Obj): Common {
  if (o.schema !== FOUNDATION_SCHEMA) fail('schema', `expected "${FOUNDATION_SCHEMA}", got ${show(o.schema)}`);
  const c: Common = {
    schema: FOUNDATION_SCHEMA,
    name: str(o.name, 'name'),
    version: str(o.version, 'version'),
    license: parseLicense(o.license, 'license'),
  };
  if (o.description !== undefined) c.description = str(o.description, 'description');
  if (o.family !== undefined) c.family = oneOf(o.family, 'family', ['jepa', 'dino', 'clip', 'siglip', 'mae', 'vlm', 'other'] as const);
  if (o.source !== undefined) {
    const s = obj(o.source, 'source');
    allowOnly(s, 'source', ['hfRepo', 'revision']);
    const repo = str(s.hfRepo, 'source.hfRepo');
    if (!HF_REPO_RE.test(repo)) fail('source.hfRepo', `expected "owner/name", got ${show(repo)}`);
    c.source = { hfRepo: repo };
    if (s.revision !== undefined) {
      const rev = str(s.revision, 'source.revision');
      if (!/^[\w.-]+$/.test(rev)) fail('source.revision', `expected a branch, tag or commit id, got ${show(rev)}`);
      c.source.revision = rev;
    }
  }
  if (o.preferredEP !== undefined) c.preferredEP = oneOf(o.preferredEP, 'preferredEP', ['auto', 'webgpu', 'wasm'] as const);
  if (o.mpp !== undefined) {
    const mpp = num(o.mpp, 'mpp');
    if (!(mpp > 0 && mpp <= 100)) fail('mpp', `expected microns per pixel above 0 and at most 100, got ${show(o.mpp)}`);
    c.mpp = mpp;
  }
  return c;
}

const COMMON_KEYS = ['schema', 'task', 'runtime', 'name', 'version', 'description', 'family', 'license', 'source', 'preferredEP', 'mpp'];

function needSourceOrFiles(c: Common, files: ModelFile[] | undefined): void {
  if (!c.source && (!files || files.length === 0)) {
    fail('source.hfRepo', 'a transformers.js model needs a Hugging Face repo id or a files list');
  }
}

function parseEmbedding(o: Obj, c: Common): EmbeddingManifest {
  const runtime = oneOf(o.runtime, 'runtime', ['ort', 'transformers.js'] as const);
  const out = obj(o.output, 'output');
  if (runtime === 'ort') {
    allowOnly(o, '(root)', [...COMMON_KEYS, 'files', 'input', 'output', 'maxBatch']);
    const files = parseFiles(o.files, 'files');
    requireRoles(files, 'files', ['encoder']);
    allowOnly(out, 'output', ['name', 'pool', 'dim', 'normalize']);
    const kind = (o.input as Obj | undefined)?.kind;
    const m: OrtEmbeddingManifest = {
      ...c,
      task: 'embedding',
      runtime,
      files,
      input: kind === 'image-sequence' ? parseSequenceInput(o.input, 'input') : parseImageInput(o.input, 'input'),
      output: {
        name: str(out.name, 'output.name'),
        pool: oneOf(out.pool, 'output.pool', ['none', 'cls', 'mean'] as const),
        dim: posInt(out.dim, 'output.dim'),
        normalize: bool(out.normalize, 'output.normalize'),
      },
    };
    if (o.maxBatch !== undefined) m.maxBatch = posInt(o.maxBatch, 'maxBatch');
    return m;
  }
  allowOnly(o, '(root)', [...COMMON_KEYS, 'files', 'dtype', 'input', 'output']);
  const files = o.files === undefined ? undefined : parseFiles(o.files, 'files');
  needSourceOrFiles(c, files);
  allowOnly(out, 'output', ['pool', 'dim', 'normalize']);
  const m: TjsEmbeddingManifest = {
    ...c,
    task: 'embedding',
    runtime,
    output: {
      pool: oneOf(out.pool, 'output.pool', ['pooler', 'cls', 'mean'] as const),
      normalize: bool(out.normalize, 'output.normalize'),
    },
  };
  if (out.dim !== undefined) m.output.dim = posInt(out.dim, 'output.dim');
  if (files) m.files = files;
  if (o.dtype !== undefined) m.dtype = parseDtype(o.dtype, 'dtype');
  if (o.input !== undefined) m.input = parseProcessorInput(o.input, 'input');
  return m;
}

function parseWorldModel(o: Obj, c: Common): WorldModelManifest {
  if (o.runtime !== 'ort') fail('runtime', `a world-model runs on "ort" (Transformers.js has no V-JEPA 2 support), got ${show(o.runtime)}`);
  allowOnly(o, '(root)', [...COMMON_KEYS, 'files', 'input', 'tokens', 'predictor', 'targetNorm']);
  const files = parseFiles(o.files, 'files');
  requireRoles(files, 'files', ['encoder', 'predictor']);
  const input = parseSequenceInput(o.input, 'input');
  const t = obj(o.tokens, 'tokens');
  allowOnly(t, 'tokens', ['output', 'grid', 'dim', 'dynamicFrames']);
  const grid = numList(t.grid, 'tokens.grid', 3).map((g, i) => posInt(g, `tokens.grid[${i}]`)) as [number, number, number];
  if (grid[0] * input.tubeletSize !== input.frames) {
    fail('tokens.grid', `grid[0] (${grid[0]}) × tubeletSize (${input.tubeletSize}) must equal input.frames (${input.frames})`);
  }
  const p = obj(o.predictor, 'predictor');
  allowOnly(p, 'predictor', ['tokens', 'contextIdx', 'targetIdx', 'output', 'contextLeak']);
  return {
    ...c,
    task: 'world-model',
    runtime: 'ort',
    files,
    input,
    tokens: {
      output: str(t.output, 'tokens.output'),
      grid,
      dim: posInt(t.dim, 'tokens.dim'),
      dynamicFrames: bool(t.dynamicFrames, 'tokens.dynamicFrames'),
    },
    predictor: {
      tokens: str(p.tokens, 'predictor.tokens'),
      contextIdx: str(p.contextIdx, 'predictor.contextIdx'),
      targetIdx: str(p.targetIdx, 'predictor.targetIdx'),
      output: str(p.output, 'predictor.output'),
      contextLeak: bool(p.contextLeak, 'predictor.contextLeak'),
    },
    targetNorm: oneOf(o.targetNorm, 'targetNorm', ['layernorm', 'target', 'none'] as const),
  };
}

function parseVlm(o: Obj, c: Common): VlmManifest {
  if (o.runtime !== 'transformers.js') fail('runtime', `a vlm runs on "transformers.js", got ${show(o.runtime)}`);
  allowOnly(o, '(root)', [...COMMON_KEYS, 'architecture', 'files', 'dtype', 'input', 'prompt', 'generation', 'capabilities']);
  const architecture = o.architecture === undefined ? undefined : oneOf(o.architecture, 'architecture', ['chat', 'florence-2'] as const);
  const files = o.files === undefined ? undefined : parseFiles(o.files, 'files');
  needSourceOrFiles(c, files);
  const g = obj(o.generation, 'generation');
  allowOnly(g, 'generation', ['maxNewTokens', 'doSample', 'temperature', 'topK']);
  const maxNewTokens = posInt(g.maxNewTokens, 'generation.maxNewTokens');
  if (maxNewTokens > 4096) fail('generation.maxNewTokens', 'expected at most 4096');
  const generation: VlmManifest['generation'] = { maxNewTokens, doSample: bool(g.doSample, 'generation.doSample') };
  if (!generation.doSample && (g.temperature !== undefined || g.topK !== undefined)) {
    fail('generation', 'temperature and topK only apply when doSample is true (greedy decoding ignores them)');
  }
  if (g.temperature !== undefined) {
    const t = num(g.temperature, 'generation.temperature');
    if (!(t > 0)) fail('generation.temperature', 'expected a positive number');
    generation.temperature = t;
  }
  if (g.topK !== undefined) generation.topK = posInt(g.topK, 'generation.topK');
  if (!Array.isArray(o.capabilities) || o.capabilities.length === 0) fail('capabilities', 'expected a non-empty array');
  const capabilities = o.capabilities.map((x, i) => oneOf(x, `capabilities[${i}]`, VLM_CAPABILITIES));
  if (architecture === 'florence-2') {
    const free = capabilities.filter((c) => c === 'vqa' || c === 'reasoning-trace' || c === 'report');
    if (free.length > 0) {
      fail('capabilities', `Florence-2 answers task prompts (captions, detection, grounding), not free-form questions: remove ${free.join(', ')}`);
    }
  }
  const m: VlmManifest = {
    ...c,
    task: 'vlm',
    runtime: 'transformers.js',
    input: parseProcessorInput(o.input, 'input'),
    generation,
    capabilities,
  };
  if (architecture) m.architecture = architecture;
  if (files) m.files = files;
  if (o.dtype !== undefined) m.dtype = parseDtype(o.dtype, 'dtype');
  if (o.prompt !== undefined) {
    const p = obj(o.prompt, 'prompt');
    allowOnly(p, 'prompt', ['system', 'closedSuffix', 'openSuffix', 'reasoningSuffix']);
    m.prompt = {};
    for (const k of ['system', 'closedSuffix', 'openSuffix', 'reasoningSuffix'] as const) {
      if (p[k] !== undefined) m.prompt[k] = str(p[k], `prompt.${k}`);
    }
  }
  return m;
}

export function parseFoundationManifest(raw: unknown): FoundationManifest {
  const o = obj(raw, '(root)');
  const task = oneOf(o.task, 'task', ['embedding', 'world-model', 'vlm'] as const);
  const c = parseCommon(o);
  if (task === 'embedding') return parseEmbedding(o, c);
  if (task === 'world-model') return parseWorldModel(o, c);
  return parseVlm(o, c);
}

/** Parse any TAMIAS model manifest: foundation tasks here, segmentation via the inference parser. */
export function parseAnyManifest(raw: unknown): AnyManifest {
  const task = typeof raw === 'object' && raw !== null ? (raw as Obj).task : undefined;
  if (task === undefined || task === 'segmentation') {
    const rest = { ...(raw as Obj) };
    delete rest.task;
    return { task: 'segmentation', manifest: parseManifest(rest) };
  }
  return parseFoundationManifest(raw);
}

export interface LicenseWarning {
  kind: 'gated' | 'non-commercial' | 'no-derivatives' | 'research-only' | 'not-for-clinical-use';
  text: string;
}

/** Plain-language warnings for the licence badge. */
export function licenseWarnings(lic: LicenseInfo): LicenseWarning[] {
  const w: LicenseWarning[] = [];
  if (lic.gated) {
    w.push({
      kind: 'gated',
      text: 'Gated model: accept the licence on the model hub with your own account before downloading.',
    });
  }
  if (lic.nonCommercial) {
    w.push({ kind: 'non-commercial', text: 'Non-commercial licence: do not use results in a commercial product or service.' });
  }
  if (lic.noDerivatives) {
    w.push({
      kind: 'no-derivatives',
      text: 'No-derivatives licence: do not share converted or quantised copies of these weights.',
    });
  }
  if (lic.clinicalUse === 'research-only') {
    w.push({ kind: 'research-only', text: 'Research use only: not for clinical decisions.' });
  } else if (lic.clinicalUse === 'prohibited') {
    w.push({ kind: 'not-for-clinical-use', text: 'Not for clinical use.' });
  }
  return w;
}

/**
 * The warnings that change what the user may do with the model or its results (gated
 * access, non-commercial, no derivatives). The clinical-use note applies to every model
 * in this research tool and is shown with the manifest, not as a badge.
 */
export function licenseAttention(lic: LicenseInfo): LicenseWarning[] {
  return licenseWarnings(lic).filter((w) => w.kind === 'gated' || w.kind === 'non-commercial' || w.kind === 'no-derivatives');
}
