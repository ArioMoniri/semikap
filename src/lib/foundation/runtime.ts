/**
 * Main-thread side of the foundation-model runtime.
 *
 *  - Local files: the user picks the model files or a model folder; `collectLocalFiles`
 *    maps them to the manifest's paths.
 *  - Hugging Face: `downloadFromHub` runs only from an explicit button press. It fetches
 *    the files the manifest needs from huggingface.co (and the storage hosts it
 *    redirects to, all in the CSP allow-list), stores them in OPFS and returns them.
 *    Later loads read the OPFS copy (`loadFromCache`) without any network access.
 *  - Inference: `FoundationRuntime` wraps foundation.worker.ts; images are read from an
 *    `ImageSource` in small chunks so a large folder never sits in memory twice.
 */

import * as Comlink from 'comlink';
import type {
  FoundationWorkerApi,
  LoadedModel,
  LoadProgress,
} from '../../workers/foundation.worker';
import type { EmbedResult, Device, WorldModelOptions, WorldModelReport } from './engines/ort-engine';
import type { GenerateRequest, GenerateResult } from './engines/tjs-engine';
import type { ImageItem, ImageSource } from './image-source';
import type { FoundationManifest } from './manifest';
import { HF_HOSTS, hfApiUrl, hfResolveUrl, matchLocalFiles, requiredFiles, selectTransformersFiles } from './hub';
import { cacheKey, readCachedFile, writeCachedFile } from './cache';

export type { LoadedModel, Device };

export interface LocalFiles {
  files: Record<string, Blob>;
  missing: string[];
}

/** Map picked files (single files or a folder) to the paths the manifest needs. */
export function collectLocalFiles(manifest: FoundationManifest, picked: readonly File[]): LocalFiles {
  const needed = requiredFiles(manifest);
  if (needed.length > 0) {
    const r = matchLocalFiles(picked, needed);
    return { files: Object.fromEntries(r.matched), missing: r.missing };
  }
  // Transformers.js folder without a file list: take every file under its folder path.
  const files: Record<string, Blob> = {};
  for (const f of picked) {
    const rel = f.webkitRelativePath.includes('/') ? f.webkitRelativePath.slice(f.webkitRelativePath.indexOf('/') + 1) : f.name;
    files[rel] = f;
  }
  const missing = 'config.json' in files ? [] : ['config.json'];
  return { files, missing };
}

export interface DownloadProgress {
  file: string;
  index: number;
  count: number;
  loaded: number;
  total?: number;
}

async function listRepo(repo: string, revision: string, signal?: AbortSignal): Promise<string[]> {
  const res = await fetch(hfApiUrl(repo, revision), { signal, credentials: 'omit' });
  if (!res.ok) {
    throw new Error(
      res.status === 401 || res.status === 403
        ? `${repo} is gated or private. Accept its licence on huggingface.co, download the files there and load them as a local folder.`
        : `Could not list ${repo} (HTTP ${res.status}).`,
    );
  }
  const info = (await res.json()) as { siblings?: { rfilename: string }[] };
  return (info.siblings ?? []).map((s) => s.rfilename);
}

function shaFor(m: FoundationManifest, path: string): string | undefined {
  for (const f of m.files ?? []) {
    if (f.path === path) return f.sha256;
    const e = f.externalData?.find((x) => x.path === path);
    if (e) return e.sha256;
  }
  return undefined;
}

/** Files of this manifest, by path, as they should come from the hub. */
async function hubFileList(m: FoundationManifest, signal?: AbortSignal): Promise<string[]> {
  if (!m.source) throw new Error('The manifest has no Hugging Face source (source.hfRepo).');
  const listed = requiredFiles(m);
  if (listed.length > 0 && m.runtime === 'ort') return listed;
  const siblings = await listRepo(m.source.hfRepo, m.source.revision ?? 'main', signal);
  const dtype = 'dtype' in m && m.dtype ? m.dtype : 'fp32';
  const selected = selectTransformersFiles(siblings, dtype);
  return [...new Set([...listed, ...selected])];
}

/**
 * Download a model folder from Hugging Face into OPFS. Call only from a user action:
 * this is the one place foundation models touch the network.
 */
export async function downloadFromHub(
  m: FoundationManifest,
  opts: { onProgress?: (p: DownloadProgress) => void; signal?: AbortSignal } = {},
): Promise<Record<string, Blob>> {
  const paths = await hubFileList(m, opts.signal);
  const key = cacheKey(m);
  const out: Record<string, Blob> = {};
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]!;
    const sha = shaFor(m, path);
    const cached = await readCachedFile(key, path, sha);
    if (cached) {
      out[path] = cached;
      opts.onProgress?.({ file: path, index: i, count: paths.length, loaded: cached.size, total: cached.size });
      continue;
    }
    const url = hfResolveUrl(m.source!.hfRepo, path, m.source!.revision ?? 'main');
    const res = await fetch(url, { signal: opts.signal, credentials: 'omit' });
    if (!res.ok || !res.body) throw new Error(`Download of ${path} failed (HTTP ${res.status}).`);
    if (!HF_HOSTS.includes(new URL(res.url || url).host)) throw new Error(`Unexpected download host for ${path}.`);
    const total = Number(res.headers.get('content-length')) || undefined;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      opts.onProgress?.({ file: path, index: i, count: paths.length, loaded, total });
    }
    const blob = new Blob(chunks as BlobPart[]);
    await writeCachedFile(key, path, blob);
    const verified = sha ? await readCachedFile(key, path, sha) : blob;
    if (!verified) throw new Error(`${path} does not match the manifest SHA-256.`);
    out[path] = verified;
  }
  return out;
}

/** The OPFS copy of a previously downloaded model, or null when any file is missing. */
export async function loadFromCache(m: FoundationManifest): Promise<Record<string, Blob> | null> {
  const listed = requiredFiles(m);
  if (listed.length === 0) return null; // Transformers.js folders need the repo listing; use downloadFromHub (it reads the cache first).
  const key = cacheKey(m);
  const out: Record<string, Blob> = {};
  for (const p of listed) {
    const f = await readCachedFile(key, p, shaFor(m, p));
    if (!f) return null;
    out[p] = f;
  }
  return out;
}

export interface RunProgress {
  stage: 'reading' | 'running';
  done: number;
  total: number;
}

export class FoundationRuntime {
  private readonly worker: Worker;
  private readonly api: Comlink.Remote<FoundationWorkerApi>;

  constructor() {
    this.worker = new Worker(new URL('../../workers/foundation.worker.ts', import.meta.url), { type: 'module' });
    this.api = Comlink.wrap<FoundationWorkerApi>(this.worker);
  }

  load(
    id: string,
    manifest: FoundationManifest,
    files: Record<string, Blob>,
    device: Device,
    onProgress?: (p: LoadProgress) => void,
  ): Promise<LoadedModel> {
    const baseUrl = new URL(import.meta.env.BASE_URL, window.location.href).href;
    return this.api.load({ id, manifest, files, device, baseUrl }, onProgress ? Comlink.proxy(onProgress) : undefined);
  }

  /** Embed every image of a source; returns one row per image, in source order. */
  async embedSource(id: string, source: ImageSource, onProgress?: (p: RunProgress) => void, chunk = 16): Promise<EmbedResult & { ids: string[]; names: string[] }> {
    const ids: string[] = [];
    const names: string[] = [];
    const parts: Float32Array[] = [];
    let d = 0;
    let inferMs = 0;
    for (let start = 0; start < source.count; start += chunk) {
      const items: ImageItem[] = [];
      for (let i = start; i < Math.min(source.count, start + chunk); i++) {
        onProgress?.({ stage: 'reading', done: i, total: source.count });
        items.push(await source.get(i));
      }
      onProgress?.({ stage: 'running', done: start, total: source.count });
      const r = await this.api.embed(id, items);
      d = r.d;
      inferMs += r.inferMs;
      parts.push(r.data);
      for (const it of items) {
        ids.push(it.id);
        names.push(it.name);
      }
    }
    onProgress?.({ stage: 'running', done: source.count, total: source.count });
    const data = new Float32Array(ids.length * d);
    let o = 0;
    for (const p of parts) {
      data.set(p, o);
      o += p.length;
    }
    return { data, n: ids.length, d, inferMs, ids, names };
  }

  async worldModel(id: string, source: ImageSource, opts: WorldModelOptions): Promise<WorldModelReport> {
    const frames: ImageItem[] = [];
    for (let i = 0; i < source.count; i++) frames.push(await source.get(i));
    return this.api.worldModel(id, frames, opts);
  }

  generate(id: string, req: GenerateRequest, onText?: (piece: string) => void): Promise<GenerateResult> {
    return this.api.generate(id, req, onText ? Comlink.proxy(onText) : undefined);
  }

  unload(id: string): Promise<void> {
    return this.api.unload(id);
  }
}

let shared: FoundationRuntime | null = null;

/** One worker for the whole app; models are keyed by id inside it. */
export function foundationRuntime(): FoundationRuntime {
  shared ??= new FoundationRuntime();
  return shared;
}
