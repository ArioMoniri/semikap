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

/**
 * Delay before reloading the viewer again when a reload made because the
 * connection came back still failed (null: stop and say so). The browser
 * fires "online" before every request can get through: the first reload often
 * reached the service worker while it was still offline. 1, 2, 4, 8 s.
 */
export function viewerReloadDelayMs(failedAttempts: number): number | null {
  return failedAttempts >= 1 && failedAttempts <= 4 ? 1_000 * 2 ** (failedAttempts - 1) : null;
}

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
async function loadOfflinePack(fetcher: Fetcher = (u, i) => fetch(u, i), base = appBase()): Promise<OfflinePack | null> {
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

let packOnce: Promise<OfflinePack | null> | null = null;

/**
 * The build's pack list, read once per session (it does not change while the
 * page runs); asked again only if it could not be read. Every reader uses
 * this: the status bar's "Offline use" check, the startup tidy and the
 * runtime check each fetched it again, so the page still made requests
 * seconds after it had loaded (on Home, the status bar's check read it twice
 * when the service worker took control, and the tidy once more at 5 s).
 */
export function sessionPack(): Promise<OfflinePack | null> {
  packOnce ??= loadOfflinePack().then((pack) => {
    if (!pack) packOnce = null;
    return pack;
  });
  return packOnce;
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
  // A Cache Storage failure rejects: callers decide whether that means "unknown".
  const hits = await Promise.all(urls.map(async (u) => ((await lookup.match(u)) ? u : null)));
  return new Set(hits.filter((u): u is string => u !== null));
}

/** For each part: is every one of its files in Cache Storage? */
export async function packStatus(pack: OfflinePack, lookup: CacheLookup, base = appBase()): Promise<PackStatus> {
  const have = await cachedFiles(pack, lookup, base);
  const done = (p: PackPart) => pack[p].every((f) => have.has(`${base}${f.url}`));
  return { viewer: done('viewer'), runtime: done('runtime'), foundation: done('foundation') };
}

/** Bytes of one part kept in this browser, and its size. */
export interface PartBytes {
  kept: number;
  total: number;
}

/** For each part: how many of its bytes are kept, of how many. */
export async function packParts(pack: OfflinePack, lookup: CacheLookup, base = appBase()): Promise<Record<PackPart, PartBytes>> {
  const have = await cachedFiles(pack, lookup, base);
  const part = (p: PackPart): PartBytes => ({
    kept: pack[p].filter((f) => have.has(`${base}${f.url}`)).reduce((s, f) => s + f.size, 0),
    total: pack[p].reduce((s, f) => s + f.size, 0),
  });
  return { viewer: part('viewer'), runtime: part('runtime'), foundation: part('foundation') };
}

const PART_NAME: Record<PackPart, string> = { viewer: 'viewer', runtime: 'model runtime', foundation: 'foundation model runtime' };

/** "yes", "partly" (some of its files are kept) or "not yet". */
function partWord(b: PartBytes): string {
  return b.kept >= b.total ? 'yes' : b.kept > 0 ? 'partly' : 'not yet';
}

/** "Available offline: viewer yes, model runtime partly, foundation model runtime not yet". */
export function offlineStatusLine(parts: Record<PackPart, PartBytes>): string {
  return `Available offline: ${PACK_PARTS.map((p) => `${PART_NAME[p]} ${partWord(parts[p])}`).join(', ')}`;
}

/**
 * What "Make available offline" will download: all of it once, or, after a
 * download that stopped part way, what is still missing.
 */
export function downloadLine(parts: Record<PackPart, PartBytes>): string {
  const total = PACK_PARTS.reduce((s, p) => s + parts[p].total, 0);
  const kept = PACK_PARTS.reduce((s, p) => s + Math.min(parts[p].kept, parts[p].total), 0);
  if (kept <= 0) return `Downloads ${formatMegabytes(total)} once from this app's own site, then keeps it in this browser.`;
  return `${formatMegabytes(kept)} of ${formatMegabytes(total)} already kept. Downloads the remaining ${formatMegabytes(total - kept)} from this app's own site.`;
}

/** Bytes of the pack not yet kept in this browser. */
export async function remainingSize(pack: OfflinePack, lookup: CacheLookup, base = appBase()): Promise<number> {
  const have = await cachedFiles(pack, lookup, base);
  return PACK_PARTS.flatMap((p) => pack[p])
    .filter((f) => !have.has(`${base}${f.url}`))
    .reduce((s, f) => s + f.size, 0);
}

interface StorageLike {
  estimate?: () => Promise<{ quota?: number; usage?: number }>;
}

/** Bytes this site may still store, or null when the browser does not say. */
export async function freeStorage(
  storage: StorageLike | undefined = typeof navigator !== 'undefined' ? navigator.storage : undefined,
): Promise<number | null> {
  try {
    const est = await storage?.estimate?.();
    if (!est || typeof est.quota !== 'number') return null;
    return Math.max(0, est.quota - (est.usage ?? 0));
  } catch {
    return null;
  }
}

/** Said when a download is stopped part way ("Make available offline", "Save everything for a demo"). */
export const DOWNLOAD_STOPPED = 'Stopped. What was downloaded is kept.';

export const STORAGE_FULL = 'Some files could not be kept. Storage may be full.';

/** A warning when the browser says there is less room than the download needs. */
export function storageWarning(free: number | null, needed: number): string | null {
  if (free === null || needed <= 0 || free >= needed) return null;
  return `This browser has about ${formatMegabytes(free)} free for this site, and the download needs ${formatMegabytes(needed)}. It may not finish.`;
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
  opts: {
    fetcher?: Fetcher;
    lookup: CacheLookup;
    onProgress?: (p: WarmProgress) => void;
    signal?: AbortSignal;
    base?: string;
    /** Only these parts (all of them by default): "Save everything for a demo" gives each its own bar. */
    parts?: readonly PackPart[];
  },
): Promise<PackStatus> {
  const base = opts.base ?? appBase();
  const fetcher = opts.fetcher ?? ((u, i) => fetch(u, i));
  const parts = opts.parts ?? PACK_PARTS;
  const have = await cachedFiles(pack, opts.lookup, base);
  const todo = parts.flatMap((p) => pack[p]).filter((f) => !have.has(`${base}${f.url}`));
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
  for (let i = 0; i < 25 && !parts.every((p) => status[p]); i++) {
    await new Promise((r) => setTimeout(r, 200));
    status = await packStatus(pack, opts.lookup, base);
  }
  return status;
}

// --- Old copies --------------------------------------------------------------

/** What a cache entry is: the cache it is in and its URL. */
export interface CacheEntry {
  cache: string;
  url: string;
}

/** Which files of each runtime cache the pack manages (vite.config.ts runtimeCaching). */
const MANAGED: Record<string, { part: PackPart; path: RegExp }> = {
  'ohif-assets': { part: 'viewer', path: /^ohif\// },
  'ohif-static': { part: 'viewer', path: /^ohif\/(?!ort\/|dicom-microscopy-viewer\/)/ },
  'wasm-cache': { part: 'runtime', path: /^assets\/ort-wasm[\w.-]*\.wasm$/ },
  'foundation-chunks': {
    part: 'foundation',
    path: /^assets\/(transformers\.web|tjs-engine|foundation\.worker|foundation-eval\.worker)-[\w-]+\.js$/,
  },
};

/**
 * Entries left by an earlier build: in a runtime cache the pack manages, on
 * this origin, of a kind the pack lists, and not in the current pack. A part
 * the build did not list (no viewer in a dev build) is left alone.
 */
export function staleCacheEntries(pack: OfflinePack, entries: readonly CacheEntry[], base: string, origin: string): CacheEntry[] {
  const current = new Set(PACK_PARTS.flatMap((p) => pack[p].map((f) => f.url)));
  const prefix = `${origin}${base}`;
  return entries.filter((e) => {
    const rule = MANAGED[e.cache];
    if (!rule || !e.url.startsWith(prefix) || pack[rule.part].length === 0) return false;
    const rel = e.url.slice(prefix.length).split('?')[0]!;
    return rule.path.test(rel) && !current.has(rel);
  });
}

interface CachesLike {
  keys(): Promise<string[]>;
  open(name: string): Promise<{ keys(): Promise<readonly Request[]>; delete(r: Request): Promise<boolean> }>;
}

/** Delete the copies an earlier build left behind; resolves with how many. Best effort. */
export async function pruneStaleCaches(
  pack: OfflinePack,
  store: CachesLike | null = typeof caches === 'undefined' ? null : caches,
  base = appBase(),
  origin = typeof location !== 'undefined' ? location.origin : '',
): Promise<number> {
  if (!store) return 0;
  let removed = 0;
  try {
    for (const name of (await store.keys()).filter((n) => n in MANAGED)) {
      const cache = await store.open(name);
      const requests = await cache.keys();
      const stale = new Set(staleCacheEntries(pack, requests.map((r) => ({ cache: name, url: r.url })), base, origin).map((e) => e.url));
      for (const r of requests) if (stale.has(r.url) && (await cache.delete(r))) removed++;
    }
  } catch {
    /* Cache Storage unavailable or blocked: nothing to tidy */
  }
  return removed;
}

/** At startup: tidy what an earlier build left, if this build lists its files. */
export async function pruneStaleCachesAtStartup(): Promise<void> {
  if (isTauri() || typeof caches === 'undefined') return;
  const pack = await sessionPack();
  if (pack) await pruneStaleCaches(pack);
}

/**
 * Offline, and not every viewer file is cached, so OHIF cannot finish starting
 * or cannot load the parts a study needs. False online and in the desktop app,
 * which ships the viewer.
 */
export async function viewerMissingOffline(): Promise<boolean> {
  if (isTauri() || typeof navigator === 'undefined' || navigator.onLine !== false) return false;
  const pack = await sessionPack();
  const lookup = cacheStorageLookup();
  if (!pack || !lookup) return true;
  return !(await packStatus(pack, lookup).catch(() => ({ viewer: false }))).viewer;
}

/**
 * The check a viewer document gets when it loads: offline, a document that
 * has not started after `delayMs`, with viewer files missing, cannot start
 * (`onCannotStart`). Returns a function that drops the check.
 *
 * The check ends once the document has started. Opening a study offline
 * restarts the viewer; a check still running from the earlier document
 * would otherwise fire while the new one starts and say "Connect once…",
 * though every file the viewer used is cached (#124). The new document's
 * load sets its own check. The check also belongs to the document on screen
 * when it was set (`document`): a restart before `started` settles, or the
 * viewer emptied while it starts, puts another document there, and the
 * check says nothing.
 */
export function watchViewerStart(opts: {
  delayMs: number;
  /** Settles when this document has started (or failed to). */
  started: Promise<unknown>;
  isReady(): boolean;
  missing(): Promise<boolean>;
  /** The viewer document on screen now (compared by identity). */
  document(): unknown;
  onCannotStart(): void;
}): () => void {
  let stopped = false;
  const armed = opts.document();
  const current = () => !stopped && opts.document() === armed;
  const timer = setTimeout(() => {
    if (!current()) return;
    opts
      .missing()
      .then((missing) => {
        if (missing && current() && !opts.isReady()) opts.onCannotStart();
      })
      .catch(() => undefined);
  }, opts.delayMs);
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  opts.started.then(stop, () => undefined);
  return stop;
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
  /** The app's origin: only failed fetches of its own files are translated. */
  origin: string;
  /**
   * Is the ONNX Runtime binary cached? Null when that cannot be known (no
   * service worker controls the page, no pack, Cache Storage fails): unknown
   * never triggers the offline message.
   */
  runtimeCached(): Promise<boolean | null>;
}

/** The runtime's cache state from its parts; null when it cannot be known. */
export async function runtimeCacheState(o: {
  controlled: boolean;
  lookup: CacheLookup | null;
  pack: OfflinePack | null;
}): Promise<boolean | null> {
  if (!o.controlled || !o.lookup || !o.pack || o.pack.runtime.length === 0) return null;
  try {
    return (await packStatus(o.pack, o.lookup)).runtime;
  } catch {
    return null;
  }
}

async function runtimeCached(): Promise<boolean | null> {
  const controlled = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
  const lookup = cacheStorageLookup();
  const pack = controlled && lookup ? await sessionPack() : null;
  return runtimeCacheState({ controlled, lookup, pack });
}

function browserOfflineEnv(): OfflineEnv {
  return {
    tauri: isTauri(),
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    origin: typeof location !== 'undefined' ? location.origin : '',
    runtimeCached,
  };
}

/**
 * A fetch of one of the app's own files failed: the browser's bare "Failed to
 * fetch", or a message naming a URL on `origin` ("Failed to load '…'", "Failed
 * to fetch dynamically imported module: …"). Never a model error: an invalid
 * ONNX file, a session that could not be created, a wasm compile error.
 */
export function ownFileFetchFailure(e: unknown, origin: string): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  if (/^Failed to fetch\.?$/.test(msg.trim())) return true;
  const url =
    msg.match(/Failed to load '([^']+)'/)?.[1] ??
    msg.match(/(?:dynamically imported module|Importing a module script failed)[:\s]+(\S+)/)?.[1];
  return !!url && !!origin && url.startsWith(`${origin}/`);
}

/**
 * CONNECT_ONCE when `e` is a viewer or model-runtime file that could not be
 * fetched; null otherwise (show the real error). Offline, any failure that
 * looks like a missing viewer or runtime file. Online, only a failed fetch of
 * the app's own files that are known not to be cached: a real model error is
 * never hidden.
 */
export async function offlineExplanation(e: unknown, env: OfflineEnv = browserOfflineEnv()): Promise<string | null> {
  if (env.tauri) return null;
  if (e instanceof OfflineAssetsError) return CONNECT_ONCE;
  if (!env.online) return looksLikeAssetFailure(e) ? CONNECT_ONCE : null;
  if (!ownFileFetchFailure(e, env.origin)) return null;
  return (await env.runtimeCached()) === false ? CONNECT_ONCE : null;
}
