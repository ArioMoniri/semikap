/// <reference lib="webworker" />
/**
 * Foundation-model worker: image encoders, JEPA world models and vision-language
 * models, run off the main thread. ONNX models that TAMIAS drives directly go through
 * onnxruntime-web (./lib/foundation/engines/ort-engine); Hugging Face model folders go
 * through Transformers.js (./lib/foundation/engines/tjs-engine), loaded on first use.
 *
 * The worker never touches the network for model files: it receives blobs the user
 * picked from disk, or downloaded on purpose through the main-thread runtime.
 */
import * as Comlink from 'comlink';
import type { FoundationManifest, OrtEmbeddingManifest, WorldModelManifest } from '../lib/foundation/manifest';
import type { ImageItem } from '../lib/foundation/image-source';
import {
  createOrtModel,
  embedItems,
  evaluateWorldModel,
  type Device,
  type EmbedResult,
  type OrtModel,
  type WorldModelOptions,
  type WorldModelReport,
} from '../lib/foundation/engines/ort-engine';
import type {
  FlorenceRequest,
  FlorenceResult,
  GenerateRequest,
  GenerateResult,
  Interrupt,
  TjsModel,
} from '../lib/foundation/engines/tjs-engine';
import { Sha256 } from '../lib/foundation/sha256';

export interface LoadRequest {
  id: string;
  manifest: FoundationManifest;
  /** Model files by path relative to the model folder. */
  files: Record<string, Blob>;
  device: Device;
  /** Absolute URL of the app base, for the self-hosted runtime files. */
  baseUrl: string;
}

export interface LoadedModel {
  id: string;
  runtime: 'ort' | 'transformers.js';
  provider: string;
  attempted: string[];
  loadMs: number;
  /**
   * Model identity for benchmark records (64 hex digits either way); `hashKind` says
   * which. "sha256": SHA-256 of the main ONNX file. "fingerprint": SHA-256 over file
   * names, sizes and the first and last MiB of each file of a Transformers.js folder
   * (not a hash of the weights; reading multi-GB folders in full is too slow).
   */
  sha256: string;
  hashKind: 'sha256' | 'fingerprint';
}

export interface LoadProgress {
  file: string;
  fraction: number;
}

export interface FoundationWorkerApi {
  /** Answers once the worker script has started (lib/foundation/runtime.ts waits for it). */
  ping(): 'ok';
  load(req: LoadRequest, onProgress?: (p: LoadProgress) => void): Promise<LoadedModel>;
  /** `job`: a key the caller can pass to `cancel`. */
  embed(id: string, items: ImageItem[], job?: string): Promise<EmbedResult>;
  worldModel(id: string, frames: ImageItem[], opts: WorldModelOptions): Promise<WorldModelReport>;
  generate(id: string, req: GenerateRequest, onText?: (piece: string) => void, job?: string): Promise<GenerateResult>;
  /** One Florence-2 task (caption, detection, grounding) on one image. */
  florence(id: string, req: FlorenceRequest, job?: string): Promise<FlorenceResult>;
  /** Stop a running embed (before its next image or batch) or generation (at its next token). */
  cancel(job: string): void;
  unload(id: string): Promise<void>;
}

interface JobState {
  cancelled: boolean;
  stop?: () => void;
}
const jobs = new Map<string, JobState>();

function interruptFor(job: string | undefined): Interrupt | undefined {
  if (!job) return undefined;
  const st: JobState = jobs.get(job) ?? { cancelled: false };
  jobs.set(job, st);
  return {
    cancelled: () => st.cancelled,
    onInterrupt: (stop) => {
      st.stop = stop;
      if (st.cancelled) stop();
    },
  };
}

type Entry = { kind: 'ort'; model: OrtModel } | { kind: 'tjs'; model: TjsModel };
const models = new Map<string, Entry>();

async function fingerprint(files: Record<string, Blob>): Promise<string> {
  const MiB = 1 << 20;
  const h = new Sha256();
  const enc = new TextEncoder();
  for (const path of Object.keys(files).sort()) {
    const b = files[path]!;
    h.update(enc.encode(`${path}:${b.size};`));
    h.update(new Uint8Array(await b.slice(0, MiB).arrayBuffer()));
    if (b.size > MiB) h.update(new Uint8Array(await b.slice(Math.max(MiB, b.size - MiB)).arrayBuffer()));
  }
  return h.digestHex();
}

function get(id: string): Entry {
  const e = models.get(id);
  if (!e) throw new Error(`Model "${id}" is not loaded.`);
  return e;
}

const api: FoundationWorkerApi = {
  ping() {
    return 'ok';
  },
  async load(req, onProgress) {
    const old = models.get(req.id);
    if (old) await api.unload(req.id);
    const m = req.manifest;
    if (m.runtime === 'ort') {
      const model = await createOrtModel(m as OrtEmbeddingManifest | WorldModelManifest, req.files, req.device);
      models.set(req.id, { kind: 'ort', model });
      const main = m.files.find((f) => f.role === 'encoder') ?? m.files[0]!;
      return {
        id: req.id,
        runtime: 'ort',
        provider: model.provider,
        attempted: model.attempted,
        loadMs: model.loadMs,
        sha256: model.hashes[main.path]!,
        hashKind: 'sha256',
      };
    }
    const { createTjsModel } = await import('../lib/foundation/engines/tjs-engine');
    const model = await createTjsModel(
      req.id,
      m,
      new Map(Object.entries(req.files)),
      req.device,
      req.baseUrl,
      (file, fraction) => onProgress?.({ file, fraction }),
    );
    models.set(req.id, { kind: 'tjs', model });
    return {
      id: req.id,
      runtime: 'transformers.js',
      provider: model.device,
      attempted: model.attempted,
      loadMs: model.loadMs,
      sha256: await fingerprint(req.files),
      hashKind: 'fingerprint',
    };
  },

  async embed(id, items, job) {
    const e = get(id);
    const interrupt = interruptFor(job);
    try {
      if (e.kind === 'ort') {
        if (e.model.manifest.task !== 'embedding') throw new Error('This model is not an image encoder.');
        return await embedItems(e.model as OrtModel<OrtEmbeddingManifest>, items, { cancelled: interrupt?.cancelled });
      }
      const { tjsEmbed } = await import('../lib/foundation/engines/tjs-engine');
      return await tjsEmbed(e.model, items, interrupt);
    } finally {
      if (job) jobs.delete(job);
    }
  },

  async worldModel(id, frames, opts) {
    const e = get(id);
    if (e.kind !== 'ort' || e.model.manifest.task !== 'world-model') throw new Error('This model is not a world model.');
    return evaluateWorldModel(e.model as OrtModel<WorldModelManifest>, frames, opts);
  },

  async generate(id, req, onText, job) {
    const e = get(id);
    if (e.kind !== 'tjs') throw new Error('This model is not a vision-language model.');
    const { tjsGenerate } = await import('../lib/foundation/engines/tjs-engine');
    try {
      return await tjsGenerate(e.model, req, onText, interruptFor(job));
    } finally {
      if (job) jobs.delete(job);
    }
  },

  async florence(id, req, job) {
    const e = get(id);
    if (e.kind !== 'tjs') throw new Error('This model is not a Florence-2 model.');
    const { tjsFlorence } = await import('../lib/foundation/engines/tjs-engine');
    try {
      return await tjsFlorence(e.model, req, interruptFor(job));
    } finally {
      if (job) jobs.delete(job);
    }
  },

  cancel(job) {
    const st = jobs.get(job) ?? { cancelled: false };
    st.cancelled = true;
    st.stop?.();
    jobs.set(job, st);
  },

  async unload(id) {
    const e = models.get(id);
    if (!e) return;
    models.delete(id);
    if (e.kind === 'ort') await e.model.release();
    else {
      const { releaseTjsModel } = await import('../lib/foundation/engines/tjs-engine');
      await releaseTjsModel(e.model);
    }
  },
};

Comlink.expose(api);
