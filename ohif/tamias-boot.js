/**
 * TAMIAS boot shim for the embedded OHIF viewer (copied to
 * /ohif/tamias-boot.js by scripts/vendor-ohif.mjs and loaded before
 * app-config.js).
 *
 * 1. Replaces OHIF's two inline <script> blocks (PUBLIC_URL and
 *    browserImportFunction) so the viewer runs under a CSP without
 *    'unsafe-inline'.
 * 2. Serves local-study manifests to OHIF's `dicomjson` data source. The
 *    TAMIAS shell (the parent window, same origin) keeps DICOM-JSON manifests
 *    in memory under `window.__TAMIAS_OHIF__.manifests`; OHIF fetches them at
 *    /ohif/__tamias__/<id>.json and this wrapper answers from that map. The
 *    request never reaches the network, and it survives viewer reloads.
 * 3. Answers OHIF AI-tool model requests (/ohif/__tamias__/ai/…) that missed
 *    Cache Storage with a 404 that says what to do. The models are installed
 *    into Cache Storage by the shell (src/lib/ohif/ai-models.ts); OHIF reads
 *    them from there and only falls back to fetch when they are missing.
 */
(function () {
  window.PUBLIC_URL = '/ohif/';
  window.browserImportFunction = function (n) {
    return import(n);
  };

  var PREFIX = '/ohif/__tamias__/';
  var originalFetch = window.fetch;
  if (typeof originalFetch !== 'function') return;

  function registry() {
    try {
      var host = window.parent && window.parent !== window ? window.parent : window;
      return host.__TAMIAS_OHIF__ || null;
    } catch (e) {
      return null;
    }
  }

  window.fetch = function (input, init) {
    var raw = typeof input === 'string' ? input : input && input.url;
    if (raw) {
      var url;
      try {
        url = new URL(raw, window.location.href);
      } catch (e) {
        url = null;
      }
      if (url && url.origin === window.location.origin && url.pathname.indexOf(PREFIX) === 0) {
        if (url.pathname.indexOf(PREFIX + 'ai/') === 0) {
          return Promise.resolve(
            new Response(
              'OHIF AI model not installed. Load the SAM ViT-B files in TAMIAS Settings, OHIF AI tools.',
              { status: 404 }
            )
          );
        }
        var id = url.pathname.slice(PREFIX.length).replace(/\.json$/, '');
        var reg = registry();
        var body = reg && reg.manifests && reg.manifests.get(id);
        if (typeof body === 'string') {
          return Promise.resolve(
            new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
          );
        }
        return Promise.resolve(new Response('Unknown local study', { status: 404 }));
      }
    }
    return originalFetch.call(window, input, init);
  };
})();
