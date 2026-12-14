/**
 * Settings › Storage › "Make available offline" and the one plain message shown
 * when the viewer or model runtime was never downloaded (lib/offline/assets.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  CONNECT_ONCE,
  OfflineAssetsError,
  STORAGE_FULL,
  formatMegabytes,
  freeStorage,
  looksLikeAssetFailure,
  offlineExplanation,
  ownFileFetchFailure,
  viewerReloadDelayMs,
  packSize,
  runtimeCacheState,
  packStatus,
  packParts,
  offlineStatusLine,
  downloadLine,
  remainingSize,
  storageWarning,
  warmOfflinePack,
  type CacheLookup,
  type OfflinePack,
} from '../src/lib/offline/assets';

const PACK: OfflinePack = {
  viewer: [
    { url: 'ohif/index.html', size: 1_000 },
    { url: 'ohif/app.bundle.0123456789abcdef.js', size: 9_000 },
  ],
  runtime: [{ url: 'assets/ort-wasm-simd-threaded.asyncify-A.wasm', size: 20_000 }],
  foundation: [{ url: 'assets/transformers.web-B.js', size: 3_000 }],
};

function memoryCache(initial: string[] = []): CacheLookup & { urls: Set<string> } {
  const urls = new Set(initial);
  return { urls, match: async (u: string) => (urls.has(u) ? new Response('x') : undefined) };
}

describe('offline pack', () => {
  it('adds up sizes and formats them', () => {
    expect(packSize(PACK)).toBe(33_000);
    expect(packSize(PACK, ['runtime'])).toBe(20_000);
    expect(formatMegabytes(57_400_000)).toBe('57 MB');
    expect(formatMegabytes(480_000)).toBe('0.5 MB');
  });

  it('says which parts are cached', async () => {
    const cache = memoryCache(['/ohif/index.html', '/assets/ort-wasm-simd-threaded.asyncify-A.wasm']);
    expect(await packStatus(PACK, cache)).toEqual({ viewer: false, runtime: true, foundation: false });
  });

  it('fetches only what is missing, from the app origin, and reports progress in bytes', async () => {
    const cache = memoryCache(['/ohif/index.html']);
    const asked: string[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(url);
      expect(init?.credentials).toBe('same-origin');
      cache.urls.add(url); // the service worker stores what passes through it
      const size = Object.values(PACK).flat().find((f) => `/${f.url}` === url)!.size;
      return new Response(new Uint8Array(size));
    });
    const seen: number[] = [];
    const status = await warmOfflinePack(PACK, { fetcher, lookup: cache, onProgress: (p) => seen.push(p.done), base: '/' });
    expect(asked.sort()).toEqual(['/assets/ort-wasm-simd-threaded.asyncify-A.wasm', '/assets/transformers.web-B.js', '/ohif/app.bundle.0123456789abcdef.js']);
    expect(asked.every((u) => u.startsWith('/'))).toBe(true);
    expect(seen.at(-1)).toBe(32_000);
    expect(status).toEqual({ viewer: true, runtime: true, foundation: true });
  });

  it('can fetch only some parts (the demo saves the viewer, then the runtimes, each with its own bar)', async () => {
    const cache = memoryCache();
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      cache.urls.add(url);
      return new Response(new Uint8Array(Object.values(PACK).flat().find((f) => `/${f.url}` === url)!.size));
    };
    const seen: number[] = [];
    const status = await warmOfflinePack(PACK, { fetcher, lookup: cache, parts: ['viewer'], onProgress: (p) => seen.push(p.total), base: '/' });
    expect(asked.sort()).toEqual(['/ohif/app.bundle.0123456789abcdef.js', '/ohif/index.html']);
    expect(seen.at(-1)).toBe(10_000);
    expect(status).toEqual({ viewer: true, runtime: false, foundation: false });
  });

  it('stops with a plain message when a file cannot be downloaded', async () => {
    const fetcher = async () => new Response('no', { status: 404 });
    await expect(warmOfflinePack(PACK, { fetcher, lookup: memoryCache(), base: '/' })).rejects.toThrow(
      /Could not download .*HTTP 404/,
    );
  });
});

describe('status after a partial download (issue 77)', () => {
  it('names all three parts, and says "partly" when some of a part is kept', async () => {
    const lookup = memoryCache(['/ohif/index.html', '/assets/ort-wasm-simd-threaded.asyncify-A.wasm']);
    const parts = await packParts(PACK, lookup, '/');
    expect(parts).toEqual({
      viewer: { kept: 1_000, total: 10_000 },
      runtime: { kept: 20_000, total: 20_000 },
      foundation: { kept: 0, total: 3_000 },
    });
    expect(offlineStatusLine(parts)).toBe('Available offline: viewer partly, model runtime yes, foundation model runtime not yet');
  });

  it('The foundation model runtime missing alone is said, not hidden behind "viewer yes, model runtime yes"', async () => {
    const lookup = memoryCache(['/ohif/index.html', '/ohif/app.bundle.0123456789abcdef.js', '/assets/ort-wasm-simd-threaded.asyncify-A.wasm']);
    expect(offlineStatusLine(await packParts(PACK, lookup, '/'))).toBe(
      'Available offline: viewer yes, model runtime yes, foundation model runtime not yet',
    );
  });

  it('says what is already kept and what is left to download', async () => {
    const big: OfflinePack = {
      viewer: [{ url: 'ohif/a.js', size: 24_000_000 }, { url: 'ohif/b.js', size: 21_000_000 }],
      runtime: [{ url: 'assets/ort-wasm-x.wasm', size: 23_500_000 }],
      foundation: [{ url: 'assets/transformers.web-x.js', size: 500_000 }],
    };
    expect(downloadLine(await packParts(big, memoryCache(), '/'))).toBe(
      "Downloads 69 MB once from this app's own site, then keeps it in this browser.",
    );
    expect(downloadLine(await packParts(big, memoryCache(['/ohif/a.js']), '/'))).toBe(
      "24 MB of 69 MB already kept. Downloads the remaining 45 MB from this app's own site.",
    );
  });
});

describe('remaining size and storage', () => {
  it('counts only the files not yet kept', async () => {
    const lookup = memoryCache(['/assets/ort-wasm-simd-threaded.asyncify-A.wasm']);
    expect(await remainingSize(PACK, lookup, '/')).toBe(13_000);
    expect(await remainingSize(PACK, memoryCache(), '/')).toBe(33_000);
  });

  it('reads free space from the browser, or null when it does not say', async () => {
    expect(await freeStorage({ estimate: async () => ({ quota: 100_000_000, usage: 30_000_000 }) })).toBe(70_000_000);
    expect(await freeStorage({ estimate: async () => ({}) })).toBeNull();
    expect(await freeStorage({ estimate: () => Promise.reject(new Error('blocked')) })).toBeNull();
    expect(await freeStorage({})).toBeNull();
    expect(await freeStorage(undefined)).toBeNull();
  });

  it('warns only when the free space is below what is left to download', () => {
    expect(storageWarning(null, 77_000_000)).toBeNull();
    expect(storageWarning(100_000_000, 77_000_000)).toBeNull();
    expect(storageWarning(40_000_000, 0)).toBeNull();
    const w = storageWarning(40_000_000, 77_000_000);
    expect(w).toContain('40 MB');
    expect(w).toContain('77 MB');
    expect(w!.length).toBeLessThanOrEqual(120);
    expect(STORAGE_FULL.length).toBeLessThanOrEqual(120);
  });
});

describe('offlineExplanation', () => {
  const ORIGIN = 'http://app.test';
  const env = (o: Partial<{ tauri: boolean; online: boolean; runtime: boolean | null }> = {}) => ({
    tauri: o.tauri ?? false,
    online: o.online ?? true,
    origin: ORIGIN,
    runtimeCached: async () => (o.runtime === undefined ? false : o.runtime),
  });
  const session = new Error('Failed to create inference session on any provider (tried: webgpu, webnn, wasm).');
  const fetchFailed = new TypeError('Failed to fetch');
  const ownWasm = new Error(
    `NetworkError: Failed to execute 'send' on 'XMLHttpRequest': Failed to load '${ORIGIN}/assets/ort-wasm-simd-threaded.asyncify-A.wasm'.`,
  );

  it('recognises viewer, worker and session failures', () => {
    expect(looksLikeAssetFailure(session)).toBe(true);
    expect(looksLikeAssetFailure(new Error('Could not create a session on any provider (tried wasm).'))).toBe(true);
    expect(looksLikeAssetFailure(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'))).toBe(true);
    expect(looksLikeAssetFailure(new Error("Failed to read a named property 'services' from 'Window'"))).toBe(true);
    expect(looksLikeAssetFailure(new Error('Input tensor has the wrong shape'))).toBe(false);
  });

  it('tells fetch failures of the app\'s own files from every other error', () => {
    expect(ownFileFetchFailure(fetchFailed, ORIGIN)).toBe(true);
    expect(ownFileFetchFailure(ownWasm, ORIGIN)).toBe(true);
    expect(ownFileFetchFailure(new TypeError(`Failed to fetch dynamically imported module: ${ORIGIN}/assets/toy-demo-data-X.js`), ORIGIN)).toBe(true);
    expect(ownFileFetchFailure(new TypeError('Failed to fetch dynamically imported module: https://cdn.example/x.js'), ORIGIN)).toBe(false);
    expect(ownFileFetchFailure(session, ORIGIN)).toBe(false);
    expect(ownFileFetchFailure(new Error('WebAssembly.instantiate(): expected magic word 00 61 73 6d'), ORIGIN)).toBe(false);
  });

  it('offline, gives the plain message for viewer, runtime and session failures', async () => {
    expect(await offlineExplanation(session, env({ online: false, runtime: true }))).toBe(CONNECT_ONCE);
    expect(await offlineExplanation(new OfflineAssetsError(), env({ runtime: true }))).toBe(CONNECT_ONCE);
  });

  it('online, translates only a failed fetch of the app\'s own files that are not cached', async () => {
    expect(await offlineExplanation(fetchFailed, env({ online: true, runtime: false }))).toBe(CONNECT_ONCE);
    expect(await offlineExplanation(ownWasm, env({ online: true, runtime: false }))).toBe(CONNECT_ONCE);
    expect(await offlineExplanation(fetchFailed, env({ online: true, runtime: true }))).toBeNull();
  });

  it('online, never hides a real model error (a broken ONNX file, a wasm compile error)', async () => {
    expect(await offlineExplanation(session, env({ online: true, runtime: false }))).toBeNull();
    expect(await offlineExplanation(new Error('Could not create a session on any provider (tried wasm).'), env({ runtime: false }))).toBeNull();
    expect(await offlineExplanation(new Error('WebAssembly.instantiate(): expected magic word'), env({ runtime: false }))).toBeNull();
  });

  it('online, unknown cache state (no service worker) never triggers the message', async () => {
    expect(await offlineExplanation(fetchFailed, env({ online: true, runtime: null }))).toBeNull();
    expect(await offlineExplanation(session, env({ online: true, runtime: null }))).toBeNull();
  });

  it('keeps the real error for other errors, even offline', async () => {
    expect(await offlineExplanation(new Error('Input tensor has the wrong shape'), env({ online: false }))).toBeNull();
  });

  it('never says "connect once" in the desktop app, which ships every file', async () => {
    expect(await offlineExplanation(session, env({ tauri: true, online: false }))).toBeNull();
  });

  it('keeps the message under 120 characters', () => {
    expect(CONNECT_ONCE.length).toBeLessThanOrEqual(120);
  });
});

describe('runtimeCacheState', () => {
  it('is unknown when no service worker controls the page or Cache Storage throws', async () => {
    const lookup = { match: async () => undefined };
    expect(await runtimeCacheState({ controlled: false, lookup, pack: PACK })).toBeNull();
    expect(await runtimeCacheState({ controlled: true, lookup: null, pack: PACK })).toBeNull();
    expect(await runtimeCacheState({ controlled: true, lookup, pack: null })).toBeNull();
    const broken = { match: async () => { throw new Error('SecurityError'); } };
    expect(await runtimeCacheState({ controlled: true, lookup: broken, pack: PACK })).toBeNull();
    expect(await runtimeCacheState({ controlled: true, lookup, pack: PACK })).toBe(false);
    const has = { match: async (u: string) => (u.includes('ort-wasm') ? new Response('x') : undefined) };
    expect(await runtimeCacheState({ controlled: true, lookup: has, pack: PACK })).toBe(true);
  });
});

describe('viewerReloadDelayMs', () => {
  it('backs off over four more reloads after a reload made on "online" failed, then gives up', () => {
    expect([0, 1, 2, 3, 4, 5].map(viewerReloadDelayMs)).toEqual([null, 1_000, 2_000, 4_000, 8_000, null]);
  });
});
