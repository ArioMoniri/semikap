/**
 * Transformers.js engine: image feature extraction for encoders it supports (DINOv2/v3,
 * I-JEPA, SigLIP, CLIP vision towers …) and generation for vision-language models
 * (SmolVLM / Idefics3, Qwen-VL, Gemma 3 / MedGemma, LLaVA-style models).
 *
 * The package is imported lazily, the first time a Transformers.js model is loaded, so
 * the 450 KB library is only fetched when needed. It runs with remote models disabled and
 * a local-only `env.fetch` (./tjs-local.ts). It shares the app's ONNX Runtime
 * (../../inference/ort-runtime.ts): same onnxruntime-web build, same self-hosted WASM
 * binary, instead of the library's public-CDN default.
 *
 * Florence-2 (encoder-decoder with task tokens, `architecture: "florence-2"`) goes
 * through the same model class (AutoModelForImageTextToText maps it to
 * Florence2ForConditionalGeneration) but has its own entry point, `tjsFlorence`: the
 * processor expands a task token into the prompt, and the output is parsed into text or
 * boxes by ../florence.ts.
 */

import type { ImageItem } from '../image-source';
import type { Dtype, TjsEmbeddingManifest, VlmManifest } from '../manifest';
import { toRgb8 } from '../preprocess';
import { florencePrompt, parseFlorenceOutput, type FlorenceOutput, type FlorenceTask } from '../florence';
import { buildChatMessages, createLocalFetch, LOCAL_MODEL_PREFIX, localModelId, poolOutputs, type TensorOut } from './tjs-local';
import type { EmbedResult } from './ort-engine';
import { browserGpu, devicePlan, type Device } from './device';
import { GPU_OFF, publishBackendReport, type BackendFallback } from '../../inference/backend-plan';
import { gpuPref } from '../../inference/compute-pref';
import { inDesktopOrigin } from '../../inference/native-backend';
import { ORT_WASM_PATHS } from '../../inference/ort-runtime';
import type * as TjsModule from '@huggingface/transformers';

type Tjs = typeof TjsModule;

const registry = new Map<string, Map<string, Blob>>();
let tjsPromise: Promise<Tjs> | null = null;

function loadTjs(baseUrl: string): Promise<Tjs> {
  tjsPromise ??= import('@huggingface/transformers').then((t) => {
    const env = t.env;
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = LOCAL_MODEL_PREFIX;
    env.useBrowserCache = false;
    env.useFSCache = false;
    env.useCustomCache = false;
    // The WASM cache path turns the runtime's .mjs into a blob: script, which the CSP blocks.
    env.useWasmCache = false;
    env.fetch = createLocalFetch(registry, {
      origin: new URL(baseUrl).origin,
      passthroughPrefixes: [],
      fetch: (u, init) => fetch(u, init),
    });
    const wasm = env.backends.onnx.wasm;
    if (wasm) {
      // Transformers.js points wasmPaths at a public CDN when it is unset. Its runtime is
      // the app's (onnxruntime-web/webgpu, deduplicated by package.json overrides), so use
      // the app's self-hosted binary: one WASM file for every model in the app.
      wasm.wasmPaths = { ...ORT_WASM_PATHS };
      const g = globalThis as unknown as { crossOriginIsolated?: boolean; navigator?: { hardwareConcurrency?: number } };
      wasm.numThreads = g.crossOriginIsolated ? Math.min(g.navigator?.hardwareConcurrency ?? 1, 4) : 1;
    }
    return t;
  });
  // A failed import (network error, missing chunk) must not stick: allow a retry.
  tjsPromise.catch(() => {
    tjsPromise = null;
  });
  return tjsPromise;
}

interface TensorLike {
  dims: number[];
  data: Float32Array | ArrayLike<number>;
  slice(...args: unknown[]): TensorLike;
}

type Callable = (...args: unknown[]) => Promise<Record<string, TensorLike>>;

interface ProcessorLike {
  (...args: unknown[]): Promise<Record<string, TensorLike>>;
  apply_chat_template(messages: unknown, opts: Record<string, unknown>): string;
  batch_decode(t: TensorLike, opts: Record<string, unknown>): string[];
  /** Florence-2 processors: task token (+ text) to the model's prompt. */
  construct_prompts?(text: string): string[];
  tokenizer: unknown;
}

interface GenerativeLike {
  generate(opts: Record<string, unknown>): Promise<TensorLike>;
  dispose(): Promise<unknown>;
}

export interface TjsModel {
  id: string;
  /** Model id under the local model prefix ("local/…"). */
  hubId: string;
  kind: 'embedding' | 'vlm';
  device: 'webgpu' | 'wasm';
  attempted: ('webgpu' | 'wasm')[];
  loadMs: number;
  processor: ProcessorLike;
  model: Callable & GenerativeLike;
  manifest: TjsEmbeddingManifest | VlmManifest;
}

export interface Interrupt {
  /** True once the caller has cancelled; checked between images. */
  cancelled(): boolean;
  /** Called with a function that stops a running generation at the next token. */
  onInterrupt?(stop: () => void): void;
}

export async function createTjsModel(
  id: string,
  manifest: TjsEmbeddingManifest | VlmManifest,
  files: ReadonlyMap<string, Blob>,
  device: Device,
  baseUrl: string,
  onProgress?: (file: string, fraction: number) => void,
): Promise<TjsModel> {
  const t0 = performance.now();
  const t = await loadTjs(baseUrl);
  // Transformers.js resolves "owner/name" ids under env.localModelPath; the fetch shim serves them from the registry.
  const hubId = localModelId('tamias', id);
  registry.set(hubId, new Map(files));
  const progress_callback = (p: { status?: string; file?: string; progress?: number }) => {
    if (p.status === 'progress' && p.file) onProgress?.(p.file, (p.progress ?? 0) / 100);
  };
  try {
    const processor = (await t.AutoProcessor.from_pretrained(hubId, { local_files_only: true })) as unknown as ProcessorLike;
    const Auto = manifest.task === 'vlm' ? t.AutoModelForImageTextToText : t.AutoModel;
    const gpuOff = (await gpuPref()) === 'off';
    const { chain, skipped } = gpuOff
      ? { chain: ['wasm' as const], skipped: [{ backend: 'webgpu' as const, reason: GPU_OFF }] }
      : await devicePlan(manifest.preferredEP === 'wasm' ? 'wasm' : device, browserGpu());
    const fallbacks: BackendFallback[] = [...skipped];
    // Transformers.js makes its own sessions in the web view; the desktop app's native runtime cannot take them.
    if (inDesktopOrigin()) fallbacks.unshift({ backend: 'native', reason: 'Transformers.js models run in the web view' });
    const attempted: ('webgpu' | 'wasm')[] = [];
    let lastError: unknown = null;
    for (const dev of chain) {
      attempted.push(dev);
      const opts: Record<string, unknown> = { device: dev, local_files_only: true, progress_callback };
      if (manifest.dtype) opts.dtype = manifest.dtype as Dtype | Record<string, Dtype>;
      try {
        const model = (await Auto.from_pretrained(hubId, opts)) as unknown as Callable & GenerativeLike;
        publishBackendReport({
          kind: manifest.task === 'vlm' ? 'vlm' : 'foundation',
          provider: dev,
          gpu: dev === 'webgpu',
          fallbacks,
          at: Date.now(),
        });
        return { id, hubId, kind: manifest.task, device: dev, attempted, loadMs: performance.now() - t0, processor, model, manifest };
      } catch (e) {
        lastError = e; // WebGPU init or an unsupported operator: try the next device
        if (dev === 'webgpu') fallbacks.push({ backend: 'webgpu', reason: 'WebGPU could not run this model', detail: String((e as Error)?.message ?? e).slice(0, 200) });
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`Could not load the model on ${attempted.join(' or ')}.`);
  } catch (e) {
    registry.delete(hubId);
    throw e;
  }
}

export async function releaseTjsModel(m: TjsModel): Promise<void> {
  await m.model.dispose().catch(() => undefined);
  registry.delete(m.hubId);
}

async function rawImage(item: ImageItem): Promise<unknown> {
  const t = await tjsPromise!;
  return new t.RawImage(toRgb8(item), item.width, item.height, 3);
}

export async function tjsEmbed(m: TjsModel, items: readonly ImageItem[], interrupt?: Interrupt): Promise<EmbedResult> {
  if (m.manifest.task !== 'embedding') throw new Error('This model is not an image encoder.');
  const rows: Float32Array[] = [];
  let inferMs = 0;
  let pooling = '';
  for (let i = 0; i < items.length; i++) {
    if (interrupt?.cancelled()) throw new Error('Cancelled.');
    const inputs = await m.processor(await rawImage(items[i]!));
    const t0 = performance.now();
    const out = (await m.model(inputs)) as unknown as Record<string, TensorOut>;
    inferMs += performance.now() - t0;
    const r = poolOutputs(out, m.manifest.output.pool);
    pooling = r.pooling;
    const v = r.vector;
    if (m.manifest.output.normalize) {
      const n = Math.hypot(...v);
      if (n > 0) for (let j = 0; j < v.length; j++) v[j]! /= n;
    }
    rows.push(v);
  }
  const d = rows[0]?.length ?? 0;
  const data = new Float32Array(rows.length * d);
  rows.forEach((r, i) => {
    if (r.length !== d) throw new Error('Embedding width changed between images.');
    data.set(r, i * d);
  });
  return { data, n: rows.length, d, inferMs, pooling };
}

export interface GenerateRequest {
  images: ImageItem[];
  prompt: string;
  system?: string;
  maxNewTokens?: number;
}

export interface GenerateResult {
  text: string;
  /** Generated token count (prompt excluded). */
  tokens: number;
  /** Wall time for the whole request: preprocessing + generation. */
  ms: number;
  /** Image decoding, chat template and processor (resize, tiling, tokenisation). */
  preprocessMs: number;
  /** Prefill and decoding. */
  generateMs: number;
  /** Stopped early by the user. */
  cancelled: boolean;
  decoding: { maxNewTokens: number; doSample: boolean; temperature?: number; topK?: number };
}

export async function tjsGenerate(
  m: TjsModel,
  req: GenerateRequest,
  onText?: (piece: string) => void,
  interrupt?: Interrupt,
): Promise<GenerateResult> {
  if (m.manifest.task !== 'vlm') throw new Error('This model is not a vision-language model.');
  if (m.manifest.architecture === 'florence-2') {
    throw new Error('Florence-2 takes task prompts (caption, detection, grounding), not free-form questions.');
  }
  const t = await tjsPromise!;
  const tStart = performance.now();
  const gen = m.manifest.generation;
  const maxNewTokens = Math.min(req.maxNewTokens ?? gen.maxNewTokens, 4096);
  const system = req.system ?? m.manifest.prompt?.system;
  const messages = buildChatMessages(req.prompt, req.images.length, system);
  const text = m.processor.apply_chat_template(messages, { add_generation_prompt: true });
  const images = await Promise.all(req.images.map(rawImage));
  const inputs = await m.processor(text, images.length === 1 ? images[0] : images);
  const preprocessMs = performance.now() - tStart;
  const streamer = new t.TextStreamer(m.processor.tokenizer as never, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (s: string) => onText?.(s),
  });
  const stop = new t.InterruptableStoppingCriteria();
  interrupt?.onInterrupt?.(() => stop.interrupt());
  const decoding: GenerateResult['decoding'] = { maxNewTokens, doSample: gen.doSample };
  const genOpts: Record<string, unknown> = {
    ...inputs,
    max_new_tokens: maxNewTokens,
    do_sample: gen.doSample,
    streamer,
    stopping_criteria: stop,
  };
  if (gen.doSample) {
    if (gen.temperature !== undefined) genOpts.temperature = decoding.temperature = gen.temperature;
    if (gen.topK !== undefined) genOpts.top_k = decoding.topK = gen.topK;
  }
  const t0 = performance.now();
  const out = await m.model.generate(genOpts);
  const generateMs = performance.now() - t0;
  const promptLen = inputs['input_ids']!.dims.at(-1)!;
  const newTokens = out.slice(null, [promptLen, null]);
  const [decoded] = m.processor.batch_decode(newTokens, { skip_special_tokens: true });
  return {
    text: (decoded ?? '').trim(),
    tokens: newTokens.dims.at(-1) ?? 0,
    ms: performance.now() - tStart,
    preprocessMs,
    generateMs,
    cancelled: stop.interrupted,
    decoding,
  };
}

export interface FlorenceRequest {
  image: ImageItem;
  task: FlorenceTask;
  /** Phrase or caption for grounding tasks. */
  text?: string;
  maxNewTokens?: number;
}

export interface FlorenceResult {
  task: FlorenceTask;
  /** Generated text with special and location tokens. */
  raw: string;
  output: FlorenceOutput;
  tokens: number;
  ms: number;
  preprocessMs: number;
  generateMs: number;
  cancelled: boolean;
}

/** One Florence-2 task on one image: greedy decoding, output parsed to text or boxes. */
export async function tjsFlorence(m: TjsModel, req: FlorenceRequest, interrupt?: Interrupt): Promise<FlorenceResult> {
  if (m.manifest.task !== 'vlm' || m.manifest.architecture !== 'florence-2') throw new Error('This model is not a Florence-2 model.');
  const construct = m.processor.construct_prompts?.bind(m.processor);
  if (!construct) throw new Error('The model folder has no Florence-2 processor (preprocessor_config.json).');
  const t = await tjsPromise!;
  const tStart = performance.now();
  const image = await rawImage(req.image);
  const inputs = await m.processor(image, construct(florencePrompt(req.task, req.text)));
  const preprocessMs = performance.now() - tStart;
  const stop = new t.InterruptableStoppingCriteria();
  interrupt?.onInterrupt?.(() => stop.interrupt());
  const t0 = performance.now();
  const out = await m.model.generate({
    ...inputs,
    max_new_tokens: Math.min(req.maxNewTokens ?? m.manifest.generation.maxNewTokens, 4096),
    do_sample: false,
    num_beams: 1,
    stopping_criteria: stop,
  });
  const generateMs = performance.now() - t0;
  const [raw = ''] = m.processor.batch_decode(out, { skip_special_tokens: false });
  return {
    task: req.task,
    raw,
    output: parseFlorenceOutput(req.task, raw, [req.image.width, req.image.height]),
    tokens: out.dims.at(-1) ?? 0,
    ms: performance.now() - tStart,
    preprocessMs,
    generateMs,
    cancelled: stop.interrupted,
  };
}
