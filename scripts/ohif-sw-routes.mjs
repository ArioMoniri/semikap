/**
 * Service-worker runtime caching for the vendored OHIF viewer under /ohif/.
 *
 * Workbox serialises these functions into the generated service worker with
 * Function.prototype.toString, so each must be self-contained: no references
 * to imports or to variables outside the function body.
 *
 *  - Navigations (the iframe loading /ohif/ or a route such as
 *    /ohif/segmentation/dicomjson?url=…): network first; the response is
 *    kept as /ohif/index.html only, so route URLs (which carry per-study
 *    query strings) are never cached, and offline navigations get the cached
 *    shell page.
 *  - OHIF entry files (app-config.js, tamias-boot.js): network first.
 *  - Content-hashed bundles and codecs (`*.bundle.<16 hex>.js`, `<16 hex>.wasm`):
 *    cache first; a new OHIF build has new names.
 *  - Everything else under /ohif/ (app.bundle.css, NNNN.css, polyfills,
 *    onnxruntime files, assets): stale-while-revalidate, so an OHIF update
 *    is picked up on the next load instead of after 90 days.
 *  - /ohif/__tamias__/ (in-memory manifests, AI model slots) is never cached.
 */

/** @returns {import('workbox-build').RuntimeCaching[]} */
export function ohifRuntimeCaching() {
  return [
    {
      urlPattern: ({ request, url }) =>
        request.mode === 'navigate' && (url.pathname === '/ohif' || url.pathname.startsWith('/ohif/')),
      handler: async ({ request }) => {
        const shellKey = '/ohif/index.html';
        try {
          const res = await fetch(request);
          if (res.ok) {
            const copy = res.clone();
            caches.open('ohif-shell').then((c) => c.put(shellKey, copy)).catch(() => undefined);
          }
          return res;
        } catch (e) {
          const cached = await caches.match(shellKey, { cacheName: 'ohif-shell' });
          if (cached) return cached;
          throw e;
        }
      },
    },
    {
      urlPattern: ({ request, url }) =>
        request.mode !== 'navigate' && /^\/ohif\/(index\.html|app-config\.js|tamias-boot\.js)$/.test(url.pathname),
      handler: 'NetworkFirst',
      options: {
        cacheName: 'ohif-shell',
        networkTimeoutSeconds: 3,
        cacheableResponse: { statuses: [0, 200] },
      },
    },
    {
      urlPattern: ({ request, url }) =>
        request.mode !== 'navigate' &&
        url.pathname.startsWith('/ohif/') &&
        !url.pathname.startsWith('/ohif/__tamias__/') &&
        url.search === '' &&
        (/\.[0-9a-f]{16}\.js$/.test(url.pathname) || /\/[0-9a-f]{16}\.wasm$/.test(url.pathname)),
      handler: 'CacheFirst',
      options: {
        cacheName: 'ohif-assets',
        expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 90 },
        cacheableResponse: { statuses: [0, 200] },
      },
    },
    {
      urlPattern: ({ request, url }) =>
        request.mode !== 'navigate' &&
        url.pathname.startsWith('/ohif/') &&
        !url.pathname.startsWith('/ohif/__tamias__/') &&
        url.search === '' &&
        !/^\/ohif\/(index\.html|app-config\.js|tamias-boot\.js)?$/.test(url.pathname),
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'ohif-static',
        expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 90 },
        cacheableResponse: { statuses: [0, 200] },
      },
    },
  ];
}
