/**
 * ONNX Runtime engine for foundation models that TAMIAS drives directly: image
 * encoders (`embedding`, runtime "ort") and JEPA encoder + predictor pairs
 * (`world-model`). Runs inside the foundation worker; also runs in Node for tests.
 *
 * Sessions come from the app's one backend selector (src/lib/inference/ort.ts createSession):
 * native ONNX Runtime in the desktop app when the model is self-contained, then WebGPU, then
 * WASM (WebNN only if a manifest asks). Files are checked against the manifest's SHA-256
 * before a session is created.
 */

import { ort } from '../../inference/ort-runtime';
import type { ImageItem } from '../image-source';
import type { ModelFile, OrtEmbeddingManifest, WorldModelManifest } from '../manifest';
import { batchTensor, clipTensor, repeatedFrameBatch } from '../preprocess';
import { sha256OfBytes } from '../sha256';
import type { Device } from './device';
import { createSession, type Provider } from '../../inference/ort';
import type { BackendReport } from '../../inference/backend-plan';
import {
  causalFutureMask,
  gatherTokens,
  latentPredictionError,
  meanContextBaseline,
  randomTubeMask,
  type MaskSpec,
  type TokenGrid,
} from '../eval/worldmodel';

export type { Device };
export type FileBytes = Uint8Array | Blob;

export interface OrtModel<M extends OrtEmbeddingManifest | WorldModelManifest = OrtEmbeddingManifest | WorldModelManifest> {
  manifest: M;
  sessions: Record<string, ort.InferenceSession>;
  /** Provider that served the sessions (the first file's, when they differ). */
  provider: Provider;
  /** What the first session runs on and why (Settings › Compute). */
  report?: BackendReport;
  /** Providers tried, in order. */
  attempted: string[];
  /** SHA-256 of each loaded file, by manifest path. */
  hashes: Record<string, string>;
  loadMs: number;
  release(): Promise<void>;
}

async function toBytes(f: FileBytes): Promise<Uint8Array> {
  return f instanceof Uint8Array ? f : new Uint8Array(await f.arrayBuffer());
}



async function fileBytes(
  f: ModelFile,
  files: Readonly<Record<string, FileBytes>>,
  hashes: Record<string, string>,
): Promise<Uint8Array> {
  const src = files[f.path];
  if (!src) throw new Error(`Model file "${f.path}" (${f.role}) was not provided.`);
  const bytes = await toBytes(src);
  const h = sha256OfBytes(bytes); // incremental: no second copy of the model
  if (f.sha256 && h !== f.sha256) {
    throw new Error(`"${f.path}" does not match the manifest SHA-256 (expected ${f.sha256.slice(0, 12)}…, got ${h.slice(0, 12)}…).`);
  }
  hashes[f.path] = h;
  return bytes;
}

export async function createOrtModel<M extends OrtEmbeddingManifest | WorldModelManifest>(
  manifest: M,
  files: Readonly<Record<string, FileBytes>>,
  device: Device = 'auto',
): Promise<OrtModel<M>> {
  const t0 = performance.now();
  const hashes: Record<string, string> = {};
  const prepared: { role: string; bytes: Uint8Array; external: { path: string; data: Uint8Array }[] }[] = [];
  for (const f of manifest.files) {
    const bytes = await fileBytes(f, files, hashes);
    const external: { path: string; data: Uint8Array }[] = [];
    for (const e of f.externalData ?? []) {
      const data = await fileBytes({ role: `${f.role} data`, ...e }, files, hashes);
      // The graph references sidecars by file name relative to the .onnx file.
      external.push({ path: e.path.split('/').pop()!, data });
    }
    prepared.push({ role: f.role, bytes, external });
  }
  const preferred: Device = device === 'auto' && manifest.preferredEP === 'wasm' ? 'wasm' : device;
  const sessions: Record<string, ort.InferenceSession> = {};
  const attempted: string[] = [];
  let provider: Provider | null = null;
  let report: BackendReport | undefined;
  try {
    for (const p of prepared) {
      // The first file picks the backend; the others ask for the same one first (a JEPA
      // encoder and its predictor then run side by side), and fall back on their own.
      const c = await createSession(p.bytes, provider ?? preferred, {
        kind: 'foundation',
        native: false,
        ...(p.external.length ? { externalData: p.external } : {}),
      });
      sessions[p.role] = c.session;
      for (const a of c.attempted) if (!attempted.includes(a)) attempted.push(a);
      provider ??= c.provider;
      report ??= c.report;
    }
  } catch (err) {
    for (const s of Object.values(sessions)) await s.release().catch(() => undefined);
    throw err;
  }
  return {
    manifest,
    sessions,
    provider: provider ?? 'wasm',
    ...(report ? { report } : {}),
    attempted,
    hashes,
    loadMs: performance.now() - t0,
    async release() {
      for (const s of Object.values(sessions)) await s.release();
    },
  };
}

function l2normalize(data: Float32Array, n: number, d: number): void {
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < d; j++) s += data[i * d + j]! ** 2;
    const inv = s > 0 ? 1 / Math.sqrt(s) : 0;
    for (let j = 0; j < d; j++) data[i * d + j]! *= inv;
  }
}

export interface EmbedResult {
  data: Float32Array;
  n: number;
  d: number;
  inferMs: number;
  /** Pooling actually applied (Transformers.js may fall back from "pooler" to "cls"). */
  pooling?: string;
}

/** Embeddings of `items`, [n × d], pooled as the manifest says. */
export async function embedItems(
  model: OrtModel<OrtEmbeddingManifest>,
  items: readonly ImageItem[],
  opts: { batchSize?: number; onProgress?: (done: number, total: number) => void; cancelled?: () => boolean } = {},
): Promise<EmbedResult> {
  const m = model.manifest;
  const session = model.sessions['encoder']!;
  // Dynamically quantised graphs compute activation scales over the whole batch, so an
  // item's embedding would depend on its batch neighbours; run those one image at a time.
  const dynamicQuant = m.files.some((f) => f.dtype === 'int8' || f.dtype === 'uint8' || f.dtype === 'quantized');
  const batch = Math.max(1, Math.min(m.maxBatch ?? Infinity, opts.batchSize ?? (dynamicQuant ? 1 : 8)));
  const d = m.output.dim;
  const out = new Float32Array(items.length * d);
  let inferMs = 0;
  for (let start = 0; start < items.length; start += batch) {
    if (opts.cancelled?.()) throw new Error('Cancelled.');
    const chunk = items.slice(start, start + batch);
    const t = m.input.kind === 'image-sequence' ? repeatedFrameBatch(chunk, m.input) : batchTensor(chunk, m.input);
    const t0 = performance.now();
    const res = await session.run({ [m.input.name]: new ort.Tensor('float32', t.data, t.dims) });
    inferMs += performance.now() - t0;
    const y = res[m.output.name];
    if (!y) throw new Error(`The model has no output "${m.output.name}" (outputs: ${session.outputNames.join(', ')}).`);
    const v = y.data as Float32Array;
    const dims = y.dims;
    if (m.output.pool === 'none') {
      if (dims.length !== 2 || dims[1] !== d) throw new Error(`Expected output [N, ${d}], got [${dims.join(', ')}].`);
      out.set(v, start * d);
    } else {
      if (dims.length !== 3 || dims[2] !== d) throw new Error(`Expected token output [N, T, ${d}], got [${dims.join(', ')}].`);
      const T = dims[1]!;
      for (let i = 0; i < chunk.length; i++) {
        for (let j = 0; j < d; j++) {
          if (m.output.pool === 'cls') out[(start + i) * d + j] = v[i * T * d + j]!;
          else {
            let s = 0;
            for (let k = 0; k < T; k++) s += v[(i * T + k) * d + j]!;
            out[(start + i) * d + j] = s / T;
          }
        }
      }
    }
    opts.onProgress?.(Math.min(items.length, start + batch), items.length);
  }
  if (m.output.normalize) l2normalize(out, items.length, d);
  return { data: out, n: items.length, d, inferMs, pooling: m.output.pool };
}

// --- world models ------------------------------------------------------------

export interface WorldModelOptions {
  protocol: 'causal-future' | 'tube';
  /** causal-future: frames given as context (multiple of the tubelet size). */
  contextFrames?: number;
  /** tube: hidden fractions of spatial positions. */
  ratios?: number[];
  /** tube: one mask per seed and ratio; errors are averaged over seeds. */
  seeds?: number[];
}

export interface CausalResult {
  contextFrames: number;
  targets: number;
  l1: number;
  cosine: number;
  baselineMeanL1: number;
  baselineCopyLastL1: number;
  /** E_L1 / E_L1(mean-context baseline); < 1 means the predictor uses its context. */
  relativeToMean: number;
  perTargetFrameL1: number[];
}

export interface CurvePoint {
  ratio: number;
  targets: number;
  l1: number;
  cosine: number;
  baselineMeanL1: number;
  relativeToMean: number;
}

export interface WorldModelReport {
  protocol: WorldModelOptions['protocol'];
  /** Context tokens could have attended to target content inside the encoder. */
  leaky: boolean;
  contextEncoding: 'context-only' | 'full-clip';
  tokenGrid: TokenGrid;
  dim: number;
  causal?: CausalResult;
  curve?: CurvePoint[];
  encoderMs: number;
  predictorMs: number;
}

async function encode(model: OrtModel<WorldModelManifest>, frames: readonly ImageItem[]): Promise<{ tokens: Float32Array; ms: number }> {
  const m = model.manifest;
  const t = clipTensor(frames, m.input);
  const t0 = performance.now();
  const res = await model.sessions['encoder']!.run({ [m.input.name]: new ort.Tensor('float32', t.data, t.dims) });
  const y = res[m.tokens.output];
  if (!y) throw new Error(`The encoder has no output "${m.tokens.output}".`);
  const perFrame = m.tokens.grid[1] * m.tokens.grid[2];
  const expected = (frames.length / m.input.tubeletSize) * perFrame * m.tokens.dim;
  if ((y.data as Float32Array).length !== expected) {
    throw new Error(`Encoder returned [${y.dims.join(', ')}], expected ${expected / m.tokens.dim} tokens of width ${m.tokens.dim}.`);
  }
  return { tokens: y.data as Float32Array, ms: performance.now() - t0 };
}

async function predict(
  model: OrtModel<WorldModelManifest>,
  tokens: Float32Array,
  mask: MaskSpec,
): Promise<{ pred: Float32Array; ms: number }> {
  const m = model.manifest;
  const d = m.tokens.dim;
  const idx = (a: number[]) => new ort.Tensor('int64', BigInt64Array.from(a.map((x) => BigInt(x))), [1, a.length]);
  const t0 = performance.now();
  const res = await model.sessions['predictor']!.run({
    [m.predictor.tokens]: new ort.Tensor('float32', tokens, [1, tokens.length / d, d]),
    [m.predictor.contextIdx]: idx(mask.context),
    [m.predictor.targetIdx]: idx(mask.target),
  });
  const y = res[m.predictor.output];
  if (!y) throw new Error(`The predictor has no output "${m.predictor.output}".`);
  const pred = y.data as Float32Array;
  if (pred.length !== mask.target.length * d) {
    throw new Error(`Predictor returned [${y.dims.join(', ')}] for ${mask.target.length} targets of width ${d}.`);
  }
  return { pred, ms: performance.now() - t0 };
}

/** Copy of `tokens` with the rows listed in `rows` set to zero (the predictor must not read targets). */
function zeroRows(tokens: Float32Array, d: number, rows: readonly number[]): Float32Array {
  const out = Float32Array.from(tokens);
  for (const r of rows) out.fill(0, r * d, (r + 1) * d);
  return out;
}

/**
 * Latent prediction error of a JEPA predictor on one clip.
 *
 * causal-future: targets are the encoder tokens of the last frames (full-clip encoding).
 * When the encoder takes a variable number of frames, the predictor's input is the
 * encoding of the context frames alone, zero-padded at the target positions, so no
 * target content leaks into the context. Otherwise the full-clip encoding is used and the
 * result is flagged leaky.
 *
 * tube: V-JEPA style spatial tubes hidden in every frame, for each mask ratio. Target rows
 * are zeroed in the predictor input, but the encoder saw the whole clip, so the result is
 * leaky whenever the manifest says the encoder attends across the clip.
 */
export async function evaluateWorldModel(
  model: OrtModel<WorldModelManifest>,
  frames: readonly ImageItem[],
  opts: WorldModelOptions,
): Promise<WorldModelReport> {
  const m = model.manifest;
  const d = m.tokens.dim;
  const tub = m.input.tubeletSize;
  if (!m.tokens.dynamicFrames && frames.length !== m.input.frames) {
    throw new Error(`This encoder takes exactly ${m.input.frames} frames; got ${frames.length}.`);
  }
  const full = await encode(model, frames);
  const grid: TokenGrid = { t: frames.length / tub, h: m.tokens.grid[1], w: m.tokens.grid[2] };
  const per = grid.h * grid.w;
  let encoderMs = full.ms;
  let predictorMs = 0;
  const normOpt = { norm: m.targetNorm } as const;
  // Baselines are encoder tokens, not predictor outputs: with a target-only norm they are
  // layer-normed too, so they live in the target space the predictor was trained for.
  const baseNorm = { norm: m.targetNorm === 'target' ? 'layernorm' : m.targetNorm } as const;

  if (opts.protocol === 'causal-future') {
    const cf = opts.contextFrames ?? frames.length - tub;
    if (cf % tub !== 0) throw new Error(`Context frames (${cf}) must be a multiple of the tubelet size (${tub}).`);
    const mask = causalFutureMask(grid, cf / tub);
    let tokensIn: Float32Array;
    let contextEncoding: WorldModelReport['contextEncoding'];
    if (m.tokens.dynamicFrames) {
      const ctx = await encode(model, frames.slice(0, cf));
      encoderMs += ctx.ms;
      tokensIn = new Float32Array(full.tokens.length);
      tokensIn.set(ctx.tokens);
      contextEncoding = 'context-only';
    } else {
      tokensIn = zeroRows(full.tokens, d, mask.target);
      contextEncoding = 'full-clip';
    }
    const { pred, ms } = await predict(model, tokensIn, mask);
    predictorMs += ms;
    const target = gatherTokens(full.tokens, d, mask.target);
    const err = latentPredictionError(pred, target, d, normOpt);
    const ctxTokens = gatherTokens(tokensIn, d, mask.context);
    const baseMean = latentPredictionError(meanContextBaseline(ctxTokens, d, mask.target.length), target, d, baseNorm);
    const lastFrame = mask.context.slice(-per);
    const copyIdx = mask.target.map((_, i) => lastFrame[i % per]!);
    const baseCopy = latentPredictionError(gatherTokens(tokensIn, d, copyIdx), target, d, baseNorm);
    const perTargetFrameL1: number[] = [];
    for (let f = 0; f < mask.target.length / per; f++) {
      const slice = err.perTokenL1.slice(f * per, (f + 1) * per);
      perTargetFrameL1.push(slice.reduce((a, b) => a + b, 0) / slice.length);
    }
    return {
      protocol: 'causal-future',
      leaky: contextEncoding === 'full-clip' && m.predictor.contextLeak,
      contextEncoding,
      tokenGrid: grid,
      dim: d,
      causal: {
        contextFrames: cf,
        targets: mask.target.length,
        l1: err.l1,
        cosine: err.cosine,
        baselineMeanL1: baseMean.l1,
        baselineCopyLastL1: baseCopy.l1,
        relativeToMean: err.l1 / baseMean.l1,
        perTargetFrameL1,
      },
      encoderMs,
      predictorMs,
    };
  }

  const ratios = opts.ratios ?? [0.25, 0.5, 0.75];
  const seeds = opts.seeds ?? [1, 2, 3];
  const curve: CurvePoint[] = [];
  for (const ratio of ratios) {
    let l1 = 0;
    let cos = 0;
    let base = 0;
    let targets = 0;
    for (const seed of seeds) {
      const mask = randomTubeMask(grid, ratio, seed);
      const tokensIn = zeroRows(full.tokens, d, mask.target);
      const { pred, ms } = await predict(model, tokensIn, mask);
      predictorMs += ms;
      const target = gatherTokens(full.tokens, d, mask.target);
      const e = latentPredictionError(pred, target, d, normOpt);
      const b = latentPredictionError(
        meanContextBaseline(gatherTokens(tokensIn, d, mask.context), d, mask.target.length),
        target,
        d,
        baseNorm,
      );
      l1 += e.l1 / seeds.length;
      cos += e.cosine / seeds.length;
      base += b.l1 / seeds.length;
      targets = mask.target.length;
    }
    curve.push({ ratio, targets, l1, cosine: cos, baselineMeanL1: base, relativeToMean: l1 / base });
  }
  return {
    protocol: 'tube',
    leaky: m.predictor.contextLeak,
    contextEncoding: 'full-clip',
    tokenGrid: grid,
    dim: d,
    curve,
    encoderMs,
    predictorMs,
  };
}
