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
  sha256Hex,
  type Device,
  type EmbedResult,
  type OrtModel,
  type WorldModelOptions,
  type WorldModelReport,
} from '../lib/foundation/engines/ort-engine';
import type { GenerateRequest, GenerateResult, TjsModel } from '../lib/foundation/engines/tjs-engine';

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
   * Model identity for benchmark records: SHA-256 of the main file for ONNX Runtime
   * models; for Transformers.js folders a fingerprint over file names, sizes and the
   * first and last MiB of each file (hashing multi-GB weights in full costs too much
   * memory in a browser).
   */
  sha256: string;
}

export interface LoadProgress {
  file: string;
  fraction: number;
}

export interface FoundationWorkerApi {
  load(req: LoadRequest, onProgress?: (p: LoadProgress) => void): Promise<LoadedModel>;
  embed(id: string, items: ImageItem[]): Promise<EmbedResult>;
  worldModel(id: string, frames: ImageItem[], opts: WorldModelOptions): Promise<WorldModelReport>;
  generate(id: string, req: GenerateRequest, onText?: (piece: string) => void): Promise<GenerateResult>;
  unload(id: string): Promise<void>;
}

type Entry = { kind: 'ort'; model: OrtModel } | { kind: 'tjs'; model: TjsModel };
const models = new Map<string, Entry>();

async function fingerprint(files: Record<string, Blob>): Promise<string> {
  const MiB = 1 << 20;
  const parts: Uint8Array[] = [];
  const enc = new TextEncoder();
  for (const path of Object.keys(files).sort()) {
    const b = files[path]!;
    parts.push(enc.encode(`${path}:${b.size};`));
    parts.push(new Uint8Array(await b.slice(0, MiB).arrayBuffer()));
    if (b.size > MiB) parts.push(new Uint8Array(await b.slice(Math.max(MiB, b.size - MiB)).arrayBuffer()));
  }
  const total = parts.reduce((s, p) => s + p.length, 0);
  const all = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return sha256Hex(all);
}

function get(id: string): Entry {
  const e = models.get(id);
  if (!e) throw new Error(`Model "${id}" is not loaded.`);
  return e;
}

const api: FoundationWorkerApi = {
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
      attempted: [model.device],
      loadMs: model.loadMs,
      sha256: await fingerprint(req.files),
    };
  },

  async embed(id, items) {
    const e = get(id);
    if (e.kind === 'ort') {
      if (e.model.manifest.task !== 'embedding') throw new Error('This model is not an image encoder.');
      return embedItems(e.model as OrtModel<OrtEmbeddingManifest>, items);
    }
    const { tjsEmbed } = await import('../lib/foundation/engines/tjs-engine');
    return tjsEmbed(e.model, items);
  },

  async worldModel(id, frames, opts) {
    const e = get(id);
    if (e.kind !== 'ort' || e.model.manifest.task !== 'world-model') throw new Error('This model is not a world model.');
    return evaluateWorldModel(e.model as OrtModel<WorldModelManifest>, frames, opts);
  },

  async generate(id, req, onText) {
    const e = get(id);
    if (e.kind !== 'tjs') throw new Error('This model is not a vision-language model.');
    const { tjsGenerate } = await import('../lib/foundation/engines/tjs-engine');
    return tjsGenerate(e.model, req, onText);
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
