/**
 * Settings › Storage › "Make available offline" and the one plain message shown
 * when the viewer or model runtime was never downloaded (lib/offline/assets.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  CONNECT_ONCE,
  OfflineAssetsError,
  formatMegabytes,
  looksLikeAssetFailure,
  offlineExplanation,
  packSize,
  packStatus,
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

  it('stops with a plain message when a file cannot be downloaded', async () => {
    const fetcher = async () => new Response('no', { status: 404 });
    await expect(warmOfflinePack(PACK, { fetcher, lookup: memoryCache(), base: '/' })).rejects.toThrow(
      /Could not download .*HTTP 404/,
    );
  });
});

describe('offlineExplanation', () => {
  const env = (o: Partial<{ tauri: boolean; online: boolean; runtime: boolean | null }> = {}) => ({
    tauri: o.tauri ?? false,
    online: o.online ?? true,
    runtimeCached: async () => (o.runtime === undefined ? false : o.runtime),
  });
  const session = new Error('Failed to create inference session on any provider (tried: webgpu, webnn, wasm).');

  it('recognises viewer, worker and session failures', () => {
    expect(looksLikeAssetFailure(session)).toBe(true);
    expect(looksLikeAssetFailure(new Error('Could not create a session on any provider (tried wasm).'))).toBe(true);
    expect(looksLikeAssetFailure(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'))).toBe(true);
    expect(looksLikeAssetFailure(new Error("Failed to read a named property 'services' from 'Window'"))).toBe(true);
    expect(looksLikeAssetFailure(new Error('Input tensor has the wrong shape'))).toBe(false);
  });

  it('gives the plain message offline, or when the runtime was never downloaded', async () => {
    expect(await offlineExplanation(session, env({ online: false, runtime: true }))).toBe(CONNECT_ONCE);
    expect(await offlineExplanation(session, env({ online: true, runtime: false }))).toBe(CONNECT_ONCE);
    expect(await offlineExplanation(new OfflineAssetsError(), env({ runtime: true }))).toBe(CONNECT_ONCE);
  });

  it('keeps the real error when the runtime is there and the network is up', async () => {
    expect(await offlineExplanation(session, env({ online: true, runtime: true }))).toBeNull();
    expect(await offlineExplanation(new Error('Input tensor has the wrong shape'), env({ online: false }))).toBeNull();
  });

  it('never says "connect once" in the desktop app, which ships every file', async () => {
    expect(await offlineExplanation(session, env({ tauri: true, online: false }))).toBeNull();
  });

  it('keeps the message under 120 characters', () => {
    expect(CONNECT_ONCE.length).toBeLessThanOrEqual(120);
  });
});
