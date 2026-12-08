/**
 * What works offline, and what does not yet.
 *
 * The service worker precaches the small app shell (and the bundled examples).
 * Three larger parts are cached only on first use: the OHIF viewer (~50 MB),
 * the ONNX Runtime WebAssembly binary every model run needs (~27 MB) and
 * Transformers.js (~0.5 MB). The build lists their files in offline-pack.json
 * (scripts/offline-pack.mjs); Settings › Storage › "Make available offline"
 * fetches them from the app's own origin, and the service worker stores them.
 *
 * When one of them is missing and the network is down, the viewer and model
 * runs show one plain message (CONNECT_ONCE) instead of a browser error.
 * The desktop app ships every file, so it never shows that message.
 */
import { isTauri } from '../desktop/updater';

export interface PackFile {
  /** Relative to the app base. */
  url: string;
  size: number;
}

export interface OfflinePack {
  viewer: PackFile[];
  runtime: PackFile[];
  foundation: PackFile[];
}

export type PackPart = keyof OfflinePack;
export const PACK_PARTS: readonly PackPart[] = ['viewer', 'runtime', 'foundation'];
export type PackStatus = Record<PackPart, boolean>;

export const CONNECT_ONCE = 'Connect once to download the viewer and model runtime, then this works offline.';

/** A viewer or model runtime file is missing offline. Its message is CONNECT_ONCE. */
export class OfflineAssetsError extends Error {
  constructor() {
    super(CONNECT_ONCE);
    this.name = 'OfflineAssetsError';
  }
}

export interface CacheLookup {
  match(url: string): Promise<Response | undefined>;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const appBase = (): string => (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';

/** Cache Storage, across every cache the service worker keeps. Null without it. */
export function cacheStorageLookup(): CacheLookup | null {
  if (typeof caches === 'undefined') return null;
  return { match: (url) => caches.match(url) };
}

/** The build's offline-pack.json (precached), or null in a dev server or a test. */
export async function loadOfflinePack(fetcher: Fetcher = (u, i) => fetch(u, i), base = appBase()): Promise<OfflinePack | null> {
  try {
    const res = await fetcher(`${base}offline-pack.json`, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const pack = (await res.json()) as Partial<OfflinePack>;
    if (!Array.isArray(pack.viewer) || !Array.isArray(pack.runtime) || !Array.isArray(pack.foundation)) return null;
    return pack as OfflinePack;
  } catch {
    return null;
  }
}

export function packSize(pack: OfflinePack, parts: readonly PackPart[] = PACK_PARTS): number {
  return parts.reduce((sum, p) => sum + pack[p].reduce((s, f) => s + f.size, 0), 0);
}

/** "57 MB", "0.5 MB". */
export function formatMegabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return mb >= 10 ? `${Math.round(mb)} MB` : `${Number(mb.toFixed(1))} MB`;
}

async function cachedFiles(pack: OfflinePack, lookup: CacheLookup, base: string): Promise<Set<string>> {
  const urls = PACK_PARTS.flatMap((p) => pack[p].map((f) => `${base}${f.url}`));
  const hits = await Promise.all(urls.map(async (u) => ((await lookup.match(u).catch(() => undefined)) ? u : null)));
  return new Set(hits.filter((u): u is string => u !== null));
}

/** For each part: is every one of its files in Cache Storage? */
export async function packStatus(pack: OfflinePack, lookup: CacheLookup, base = appBase()): Promise<PackStatus> {
  const have = await cachedFiles(pack, lookup, base);
  const done = (p: PackPart) => pack[p].every((f) => have.has(`${base}${f.url}`));
  return { viewer: done('viewer'), runtime: done('runtime'), foundation: done('foundation') };
}

export interface WarmProgress {
  /** Bytes downloaded so far, of `total`. */
  done: number;
  total: number;
}

/**
 * Fetch every file of the pack that is not cached yet. Each request goes to the
 * app's own origin through the service worker, which keeps the response (its
 * runtime caching rules in vite.config.ts). Resolves with the status afterwards.
 */
export async function warmOfflinePack(
  pack: OfflinePack,
  opts: { fetcher?: Fetcher; lookup: CacheLookup; onProgress?: (p: WarmProgress) => void; signal?: AbortSignal; base?: string },
): Promise<PackStatus> {
  const base = opts.base ?? appBase();
  const fetcher = opts.fetcher ?? ((u, i) => fetch(u, i));
  const have = await cachedFiles(pack, opts.lookup, base);
  const todo = PACK_PARTS.flatMap((p) => pack[p]).filter((f) => !have.has(`${base}${f.url}`));
  const total = todo.reduce((s, f) => s + f.size, 0);
  let done = 0;
  opts.onProgress?.({ done, total });
  const fetchOne = async (f: PackFile) => {
    const url = `${base}${f.url}`;
    const res = await fetcher(url, { credentials: 'same-origin', ...(opts.signal ? { signal: opts.signal } : {}) });
    if (!res.ok) throw new Error(`Could not download ${f.url} (HTTP ${res.status}).`);
    // Read to the end so the service worker has the whole file to store.
    const reader = res.body?.getReader();
    if (!reader) {
      done += (await res.arrayBuffer()).byteLength;
    } else {
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        done += value.byteLength;
        opts.onProgress?.({ done, total });
      }
    }
    opts.onProgress?.({ done, total });
  };
  // A few at a time: the viewer is ~180 small files.
  const queue = [...todo];
  const lanes = Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      if (opts.signal?.aborted) throw new Error('Cancelled.');
      await fetchOne(f);
    }
  });
  await Promise.all(lanes);
  // The service worker stores each response just after handing it over.
  let status = await packStatus(pack, opts.lookup, base);
  for (let i = 0; i < 25 && !PACK_PARTS.every((p) => status[p]); i++) {
    await new Promise((r) => setTimeout(r, 200));
    status = await packStatus(pack, opts.lookup, base);
  }
  return status;
}

const ASSET_FAILURE = [
  /create (an )?inference session/i,
  /create a session on any provider/i,
  /no available backend/i,
  /failed to fetch/i,
  /dynamically imported module/i,
  /importing a module script failed/i,
  /networkerror/i,
  /named property '\w+' from 'Window'/i,
  /viewer is not available offline/i,
  /model runtime could not start/i,
  /wasm/i,
];

/** Does this error look like a viewer or runtime file that could not be fetched? */
export function looksLikeAssetFailure(e: unknown): boolean {
  if (e instanceof OfflineAssetsError) return true;
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e ?? '');
  return ASSET_FAILURE.some((re) => re.test(msg));
}

export interface OfflineEnv {
  tauri: boolean;
  online: boolean;
  /** Is the ONNX Runtime binary cached? Null when unknown (no pack, no Cache Storage). */
  runtimeCached(): Promise<boolean | null>;
}

/** Is the ONNX Runtime binary in Cache Storage? Null when that cannot be known. */
async function runtimeCached(): Promise<boolean | null> {
  const lookup = cacheStorageLookup();
  if (!lookup) return null;
  const pack = await loadOfflinePack();
  if (!pack || pack.runtime.length === 0) return null;
  return (await packStatus(pack, lookup)).runtime;
}

function browserOfflineEnv(): OfflineEnv {
  return {
    tauri: isTauri(),
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    runtimeCached,
  };
}

/**
 * CONNECT_ONCE when `e` is a viewer or model-runtime file that could not be
 * fetched because the device is offline or the file was never downloaded;
 * null otherwise (show the real error).
 */
export async function offlineExplanation(e: unknown, env: OfflineEnv = browserOfflineEnv()): Promise<string | null> {
  if (env.tauri) return null;
  if (e instanceof OfflineAssetsError) return CONNECT_ONCE;
  if (!looksLikeAssetFailure(e)) return null;
  if (!env.online) return CONNECT_ONCE;
  return (await env.runtimeCached()) === false ? CONNECT_ONCE : null;
}
