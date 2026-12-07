import { afterEach, describe, expect, it, vi } from 'vitest';
import { ohifRuntimeCaching } from '../scripts/ohif-sw-routes.mjs';

type Route = ReturnType<typeof ohifRuntimeCaching>[number];

const routes = ohifRuntimeCaching();

/** The first route a request matches (Workbox order), or null. */
function routeFor(path: string, mode: RequestMode = 'no-cors'): Route | null {
  const url = new URL(path, 'http://app.test');
  return (
    routes.find((r) => (r.urlPattern as (o: { url: URL; request: { mode: RequestMode } }) => boolean)({ url, request: { mode } })) ??
    null
  );
}

const strategy = (path: string, mode?: RequestMode) => {
  const r = routeFor(path, mode);
  if (!r) return null;
  return typeof r.handler === 'string' ? `${r.handler}:${r.options?.cacheName}` : 'navigation';
};

describe('OHIF service-worker routes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('never caches OHIF route URLs: navigations go to the network and keep only the shell page', () => {
    expect(strategy('/ohif/segmentation/dicomjson?url=http%3A%2F%2Fapp.test%2Fohif%2F__tamias__%2Fs.json', 'navigate')).toBe('navigation');
    expect(strategy('/ohif/', 'navigate')).toBe('navigation');
    // The same path fetched as a subresource is not cached either.
    expect(strategy('/ohif/segmentation/dicomjson?url=x')).toBeNull();
  });

  it('serves content-hashed bundles cache-first', () => {
    expect(strategy('/ohif/app.bundle.4e6f0d9a1c2b3d4e.js')).toBe('CacheFirst:ohif-assets');
    expect(strategy('/ohif/2169.bundle.86edb6746bb9155a.js')).toBe('CacheFirst:ohif-assets');
    expect(strategy('/ohif/0ddf166f7a343eda.wasm')).toBe('CacheFirst:ohif-assets');
  });

  it('revalidates unhashed OHIF files so an update is picked up', () => {
    for (const p of ['/ohif/app.bundle.css', '/ohif/1602.css', '/ohif/polyfill.min.js', '/ohif/es6-shim.min.js', '/ohif/ort/ort-wasm-simd-threaded.jsep.wasm']) {
      expect(strategy(p)).toBe('StaleWhileRevalidate:ohif-static');
    }
  });

  it('keeps entry files network-first and never touches /ohif/__tamias__/', () => {
    expect(strategy('/ohif/app-config.js')).toBe('NetworkFirst:ohif-shell');
    expect(strategy('/ohif/tamias-boot.js')).toBe('NetworkFirst:ohif-shell');
    expect(strategy('/ohif/__tamias__/study-1.json')).toBeNull();
    expect(strategy('/ohif/__tamias__/ai/sam-b/sam_vit_b_01ec64.decoder.onnx')).toBeNull();
    expect(strategy('/assets/index-abc.js')).toBeNull();
  });

  it('the navigation handler is self-contained (it is serialised into the service worker)', async () => {
    const nav = routeFor('/ohif/', 'navigate')!;
    const src = String(nav.handler);
    // Only globals of the service worker scope.
    const handler = new Function(`return (${src})`)() as (o: { request: Request }) => Promise<Response>;
    const stored = new Map<string, Response>();
    vi.stubGlobal('caches', {
      open: async () => ({ put: async (k: string, r: Response) => void stored.set(k, r) }),
      match: async (k: string) => stored.get(k),
    });
    vi.stubGlobal('fetch', async () => new Response('<html>ohif</html>', { status: 200 }));
    const online = await handler({ request: new Request('http://app.test/ohif/segmentation/dicomjson?url=x') });
    expect(await online.text()).toBe('<html>ohif</html>');
    await new Promise((r) => setTimeout(r, 0));
    expect([...stored.keys()]).toEqual(['/ohif/index.html']);
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    const offline = await handler({ request: new Request('http://app.test/ohif/segmentation/dicomjson?url=y') });
    expect(await offline.text()).toBe('<html>ohif</html>');
  });
});
