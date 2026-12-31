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
import type { FlorenceRequest, FlorenceResult, GenerateRequest, GenerateResult } from './engines/tjs-engine';
import type { ImageItem, ImageSource } from './image-source';
import type { FoundationManifest } from './manifest';
import { describeFetchFailure, hfApiUrl, hfResolveUrl, isHfHost, matchLocalFiles, requiredFiles, selectTransformersFiles } from './hub';
import { cacheKey, deleteCachedFile, openCachedFile, readCachedFile } from './cache';
import { Sha256 } from './sha256';
import { hubAuthHeaders } from './hf-token';
import { watchWorker } from '../diagnostics/crash-log';
import { looksLikeAssetFailure } from '../offline/assets';
import { FOUNDATION_RUNTIME_LOST } from './store';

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
    const missing = r.missing.map((p) => (r.ambiguous.includes(p) ? `${p} (several picked files have this name; pick the model folder instead)` : p));
    return { files: Object.fromEntries(r.matched), missing };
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

/**
 * The one network request of the foundation code (no cookies). It turns the browser's
 * bare "Failed to fetch" into a message naming the host
 * when the Content-Security-Policy blocked a redirect.
 */
async function hubFetch(url: string, file: string, signal?: AbortSignal, token?: string | null): Promise<Response> {
  const blocked: string[] = [];
  const onViolation = (e: SecurityPolicyViolationEvent) => blocked.push(e.blockedURI);
  const doc = typeof document !== 'undefined' ? document : null;
  doc?.addEventListener('securitypolicyviolation', onViolation);
  try {
    const headers = hubAuthHeaders(url, token);
    return await fetch(url, { signal, credentials: 'omit', ...(Object.keys(headers).length ? { headers } : {}) });
  } catch (e) {
    await new Promise((r) => setTimeout(r, 0)); // violation events are queued as separate tasks
    throw new Error(describeFetchFailure(e, file, blocked));
  } finally {
    doc?.removeEventListener('securitypolicyviolation', onViolation);
  }
}

async function listRepo(repo: string, revision: string, signal?: AbortSignal, token?: string | null): Promise<string[]> {
  const res = await hubFetch(hfApiUrl(repo, revision), 'the file list', signal, token);
  if (!res.ok) {
    throw new Error(
      res.status === 401 || res.status === 403
        ? token
          ? `Hugging Face refused the access token for ${repo}. Check that you accepted its terms with that account.`
          : `${repo} is gated or private. Accept its licence on huggingface.co and enter an access token, or download the files there and load them as a local folder.`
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
async function hubFileList(m: FoundationManifest, signal?: AbortSignal, token?: string | null): Promise<string[]> {
  if (!m.source) throw new Error('The manifest has no Hugging Face source (source.hfRepo).');
  const listed = requiredFiles(m);
  if (listed.length > 0 && m.runtime === 'ort') return listed;
  const siblings = await listRepo(m.source.hfRepo, m.source.revision ?? 'main', signal, token);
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
  opts: {
    onProgress?: (p: DownloadProgress) => void;
    signal?: AbortSignal;
    /** The user's Hugging Face token for a gated or private repo; sent to huggingface.co only (./hf-token.ts). */
    token?: string | null;
  } = {},
): Promise<Record<string, Blob>> {
  const paths = await hubFileList(m, opts.signal, opts.token);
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
    const res = await hubFetch(url, path, opts.signal, opts.token);
    if (!res.ok || !res.body) throw new Error(`Download of ${path} failed (HTTP ${res.status}).`);
    const host = new URL(res.url || url).host;
    if (!isHfHost(host)) throw new Error(`Download of ${path} was redirected to ${host}, which is not a Hugging Face host.`);
    const total = Number(res.headers.get('content-length')) || undefined;
    // Stream straight into OPFS while hashing, so the model is never held in memory twice.
    const writer = await openCachedFile(key, path);
    const memory: Uint8Array[] = [];
    const hash = new Sha256();
    const reader = res.body.getReader();
    let loaded = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        if (writer) await writer.write(value);
        else memory.push(value);
        loaded += value.length;
        opts.onProgress?.({ file: path, index: i, count: paths.length, loaded, total });
      }
    } catch (e) {
      await writer?.abort();
      await deleteCachedFile(key, path); // no empty or partial file may look like a cached copy
      throw new Error(describeFetchFailure(e, path, []));
    }
    const digest = hash.digestHex();
    if (sha && digest !== sha) {
      await writer?.abort();
      await deleteCachedFile(key, path);
      throw new Error(`${path} does not match the manifest SHA-256 (expected ${sha.slice(0, 12)}…, got ${digest.slice(0, 12)}…).`);
    }
    if (writer) {
      await writer.close();
      const stored = await readCachedFile(key, path);
      if (!stored) throw new Error(`Could not read ${path} back from browser storage.`);
      out[path] = stored;
    } else {
      out[path] = new Blob(memory as BlobPart[]);
    }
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

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Cancelled.');
}

/**
 * Said when the worker script could not start (offline before it was ever
 * downloaded, or a crash) or did not answer. lib/offline/assets.ts turns it
 * into "Connect once…" when the device is offline.
 */
export const RUNTIME_START_FAILED = 'The model runtime could not start. Reload the page and try again.';

/** Said when a model was loaded in a runtime that has since been replaced. */
export const MODEL_GONE = 'The model runtime restarted, so this model is no longer loaded. Load it again.';


export interface RuntimeOptions {
  /** Tests pass a fake worker. */
  makeWorker?: () => Worker;
  /** How long the worker may take to answer its first ping (default 20 s). */
  startTimeoutMs?: number;
}

const newFoundationWorker = () =>
  new Worker(new URL('../../workers/foundation.worker.ts', import.meta.url), { type: 'module' });

export class FoundationRuntime {
  private readonly worker: Worker;
  private readonly api: Comlink.Remote<FoundationWorkerApi>;
  /** Rejects when the worker fails; every call races it, so none waits forever. */
  private readonly broken: Promise<never>;
  private breakNow!: (e: Error) => void;
  private started: Promise<void> | null = null;
  private readonly startTimeoutMs: number;
  /** Models loaded in this worker. */
  private readonly loaded = new Set<string>();
  failed = false;

  constructor(opts: RuntimeOptions = {}) {
    this.startTimeoutMs = opts.startTimeoutMs ?? 20_000;
    this.broken = new Promise<never>((_, reject) => {
      this.breakNow = reject;
    });
    this.broken.catch(() => undefined);
    this.worker = watchWorker((opts.makeWorker ?? newFoundationWorker)(), 'foundation');
    // A module worker whose script cannot be fetched fires "error" and never runs:
    // Comlink would wait for its answers forever.
    this.worker.addEventListener('error', () => this.fail());
    this.api = Comlink.wrap<FoundationWorkerApi>(this.worker);
  }

  /** Stop this worker for good; the next foundationRuntime() call starts a fresh one. */
  fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.breakNow(new Error(RUNTIME_START_FAILED));
    this.worker.terminate();
    if (shared === this) shared = null;
    const ids = [...this.loaded];
    this.loaded.clear();
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(FOUNDATION_RUNTIME_LOST, { detail: ids }));
  }

  /** `p`, or the worker's failure, whichever comes first. */
  private guard<T>(p: Promise<T>): Promise<T> {
    return Promise.race([p, this.broken]);
  }

  /** Resolves once the worker answers; fails after `startTimeoutMs` without an answer. */
  private ready(): Promise<void> {
    this.started ??= new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), this.startTimeoutMs);
      this.guard(this.api.ping()).then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        (e: unknown) => {
          clearTimeout(timer);
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
    });
    return this.guard(this.started);
  }

  /** A worker call that waits for the worker to start and never outlives its failure. */
  private async call<T>(f: () => Promise<T>): Promise<T> {
    await this.ready();
    try {
      return await this.guard(f());
    } catch (e) {
      // A model id from a runtime that was replaced: say so instead of "unknown model".
      if (e instanceof Error && /^Model ".*" is not loaded\.$/.test(e.message)) throw new Error(MODEL_GONE);
      throw e;
    }
  }

  load(
    id: string,
    manifest: FoundationManifest,
    files: Record<string, Blob>,
    device: Device,
    onProgress?: (p: LoadProgress) => void,
  ): Promise<LoadedModel> {
    const baseUrl = new URL(import.meta.env.BASE_URL, globalThis.location?.href ?? 'http://localhost/').href;
    return this.call(() => this.api.load({ id, manifest, files, device, baseUrl }, onProgress ? Comlink.proxy(onProgress) : undefined)).then(
      (info) => {
        this.loaded.add(id);
        return info;
      },
      (e: unknown) => {
        // ONNX Runtime keeps a failed fetch of its wasm binary for the life of the
        // worker. With nothing else loaded, start over with a fresh worker, so a
        // load offline is not stuck failing once the network is back.
        if (this.loaded.size === 0 && looksLikeAssetFailure(e)) this.fail();
        throw e;
      },
    );
  }

  private jobCounter = 0;

  /** A worker job key wired to `signal`: aborting it tells the worker to stop. */
  private job(signal?: AbortSignal): { key: string; done: () => void } {
    const key = `job-${++this.jobCounter}`;
    const onAbort = () => void this.call(() => this.api.cancel(key)).catch(() => undefined);
    signal?.addEventListener('abort', onAbort);
    return { key, done: () => signal?.removeEventListener('abort', onAbort) };
  }

  /** Embed every image of a source; returns one row per image, in source order. */
  async embedSource(
    id: string,
    source: ImageSource,
    opts: { onProgress?: (p: RunProgress) => void; signal?: AbortSignal; chunk?: number } = {},
  ): Promise<EmbedResult & { ids: string[]; names: string[] }> {
    const chunk = opts.chunk ?? 16;
    const ids: string[] = [];
    const names: string[] = [];
    const parts: Float32Array[] = [];
    let d = 0;
    let inferMs = 0;
    let pooling: string | undefined;
    for (let start = 0; start < source.count; start += chunk) {
      throwIfCancelled(opts.signal);
      const items: ImageItem[] = [];
      for (let i = start; i < Math.min(source.count, start + chunk); i++) {
        opts.onProgress?.({ stage: 'reading', done: i, total: source.count });
        items.push(await source.get(i));
      }
      opts.onProgress?.({ stage: 'running', done: start, total: source.count });
      const job = this.job(opts.signal);
      let r: EmbedResult;
      try {
        r = await this.call(() => this.api.embed(id, items, job.key));
      } finally {
        job.done();
      }
      d = r.d;
      inferMs += r.inferMs;
      pooling = r.pooling;
      parts.push(r.data);
      for (const it of items) {
        ids.push(it.id);
        names.push(it.name);
      }
    }
    opts.onProgress?.({ stage: 'running', done: source.count, total: source.count });
    const data = new Float32Array(ids.length * d);
    let o = 0;
    for (const p of parts) {
      data.set(p, o);
      o += p.length;
    }
    return { data, n: ids.length, d, inferMs, pooling, ids, names };
  }

  async worldModel(id: string, source: ImageSource, opts: WorldModelOptions, signal?: AbortSignal): Promise<WorldModelReport> {
    const frames: ImageItem[] = [];
    for (let i = 0; i < source.count; i++) {
      throwIfCancelled(signal);
      frames.push(await source.get(i));
    }
    return this.call(() => this.api.worldModel(id, frames, opts));
  }

  /** Generation stops at the next token when `signal` aborts; the partial answer is returned with `cancelled: true`. */
  async generate(id: string, req: GenerateRequest, onText?: (piece: string) => void, signal?: AbortSignal): Promise<GenerateResult> {
    throwIfCancelled(signal);
    const job = this.job(signal);
    try {
      return await this.call(() => this.api.generate(id, req, onText ? Comlink.proxy(onText) : undefined, job.key));
    } finally {
      job.done();
    }
  }

  /** A Florence-2 task; generation stops at the next token when `signal` aborts. */
  async florence(id: string, req: FlorenceRequest, signal?: AbortSignal): Promise<FlorenceResult> {
    throwIfCancelled(signal);
    const job = this.job(signal);
    try {
      return await this.call(() => this.api.florence(id, req, job.key));
    } finally {
      job.done();
    }
  }

  unload(id: string): Promise<void> {
    this.loaded.delete(id);
    return this.call(() => this.api.unload(id));
  }
}

let shared: FoundationRuntime | null = null;

/** One worker for the whole app; models are keyed by id inside it. */
export function foundationRuntime(): FoundationRuntime {
  shared ??= new FoundationRuntime();
  return shared;
}

/** The worker if it was started (models can only be loaded once it is); never starts one. */
export function startedFoundationRuntime(): FoundationRuntime | null {
  return shared;
}
