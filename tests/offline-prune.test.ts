/**
 * After an update, the copies of the previous viewer, model runtime and
 * Transformers.js stay in Cache Storage (up to ~150 MB). They are dropped once
 * at startup and after "Make available offline": every entry of the runtime
 * caches whose file is not in the current offline-pack.json.
 */
import { describe, expect, it } from 'vitest';
import { pruneStaleCaches, staleCacheEntries, type OfflinePack } from '../src/lib/offline/assets';

const O = 'http://app.test';
const PACK: OfflinePack = {
  viewer: [
    { url: 'ohif/index.html', size: 1 },
    { url: 'ohif/app.bundle.1111111111111111.js', size: 1 },
    { url: 'ohif/app.bundle.css', size: 1 },
  ],
  runtime: [{ url: 'assets/ort-wasm-simd-threaded.asyncify-NEW.wasm', size: 1 }],
  foundation: [{ url: 'assets/transformers.web-NEW.js', size: 1 }],
};

const entries = [
  // current: kept
  { cache: 'ohif-assets', url: `${O}/ohif/app.bundle.1111111111111111.js` },
  { cache: 'ohif-static', url: `${O}/ohif/app.bundle.css` },
  { cache: 'wasm-cache', url: `${O}/assets/ort-wasm-simd-threaded.asyncify-NEW.wasm` },
  { cache: 'foundation-chunks', url: `${O}/assets/transformers.web-NEW.js` },
  // the previous build: dropped
  { cache: 'ohif-assets', url: `${O}/ohif/app.bundle.0000000000000000.js` },
  { cache: 'ohif-static', url: `${O}/ohif/old-chunk.css` },
  { cache: 'wasm-cache', url: `${O}/assets/ort-wasm-simd-threaded.asyncify-OLD.wasm` },
  { cache: 'foundation-chunks', url: `${O}/assets/transformers.web-OLD.js` },
  { cache: 'foundation-chunks', url: `${O}/assets/foundation.worker-OLD.js` },
  // not the pack's business: kept
  { cache: 'ohif-static', url: `${O}/ohif/ort/ort-wasm-simd.jsep.wasm` },
  { cache: 'ohif-static', url: `${O}/ohif/dicom-microscopy-viewer/x.js` },
  { cache: 'ohif-shell', url: `${O}/ohif/index.html` },
  { cache: 'workbox-precache-v2-x', url: `${O}/assets/index-A.js` },
  { cache: 'wasm-cache', url: `${O}/assets/openjpegwasm_decode-A.wasm` },
];

describe('staleCacheEntries', () => {
  it('selects only files of an earlier build', () => {
    expect(staleCacheEntries(PACK, entries, '/', O).map((e) => e.url)).toEqual([
      `${O}/ohif/app.bundle.0000000000000000.js`,
      `${O}/ohif/old-chunk.css`,
      `${O}/assets/ort-wasm-simd-threaded.asyncify-OLD.wasm`,
      `${O}/assets/transformers.web-OLD.js`,
      `${O}/assets/foundation.worker-OLD.js`,
    ]);
  });

  it('leaves the viewer alone when the build has no viewer list', () => {
    const urls = staleCacheEntries({ ...PACK, viewer: [] }, entries, '/', O).map((e) => e.url);
    expect(urls.some((u) => u.includes('/ohif/'))).toBe(false);
  });

  it('never touches another origin', () => {
    expect(staleCacheEntries(PACK, [{ cache: 'wasm-cache', url: 'https://cdn.test/assets/ort-wasm-OLD.wasm' }], '/', O)).toEqual([]);
  });
});

describe('pruneStaleCaches', () => {
  it('deletes the stale entries and reports how many', async () => {
    const store = new Map<string, Set<string>>();
    for (const e of entries) (store.get(e.cache) ?? store.set(e.cache, new Set()).get(e.cache)!).add(e.url);
    const fake = {
      keys: async () => [...store.keys()],
      open: async (name: string) => ({
        keys: async () => [...(store.get(name) ?? [])].map((url) => new Request(url)),
        delete: async (r: Request) => store.get(name)!.delete(r.url),
      }),
    };
    expect(await pruneStaleCaches(PACK, fake, '/', O)).toBe(5);
    expect(store.get('wasm-cache')!.has(`${O}/assets/ort-wasm-simd-threaded.asyncify-NEW.wasm`)).toBe(true);
    expect(store.get('wasm-cache')!.has(`${O}/assets/ort-wasm-simd-threaded.asyncify-OLD.wasm`)).toBe(false);
  });
});
