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
 *    When the page is not on http(s) (the desktop app's tauri://localhost
 *    fallback) the shell uses LOCAL_ORIGIN instead, since OHIF only accepts
 *    http(s) manifest URLs (src/lib/ohif/bridge-core.ts, manifestUrlFor).
 * 3. Answers OHIF AI-tool model requests (/ohif/__tamias__/ai/…) that missed
 *    Cache Storage with a 404 that says what to do. The models are installed
 *    into Cache Storage by the shell (src/lib/ohif/ai-models.ts); OHIF reads
 *    them from there and only falls back to fetch when they are missing.
 * 4. Records failed requests to the IDC image proxy (fetch and XHR) on
 *    `window.__tamiasHttpErrors`, so the shell can stop an IDC open at once
 *    with the reason (HTTP 403 quota, 5xx, network down).
 * 5. Makes a slice change on a destroyed cornerstone stack viewport a no-op.
 *    OHIF scrolls with a 40 ms debounce; when the viewport is replaced inside
 *    that window (a DICOM-SEG shown on its series, a resize during the swap)
 *    the late call threw "The stack viewport has been destroyed" as an
 *    uncaught page error. There is nothing left to render, so it is dropped.
 * 6. Says it ran (`window.__tamiasBoot`), and records the viewer's own
 *    scripts and stylesheets that fail to load (`window.__tamiasAssetFailures`),
 *    from the start of the document, before the shell's bridge can watch it.
 *    Offline, that is the evidence that the viewer cannot start; a document
 *    that finished loading without this script having run cannot start
 *    either (#124).
 * 7. Gives a drawn viewport whose orientation letters are missing one
 *    camera event (the camera set to itself), so OHIF draws them: OHIF only
 *    draws them on a camera event, and under load all of a new viewport's
 *    camera events can come before its marker overlay listens.
 */
(function () {
  // 6. This script ran; viewer files that fail to load.
  window.__tamiasBoot = true;
  var assetFailures = [];
  window.__tamiasAssetFailures = assetFailures;
  if (typeof window.addEventListener === 'function') {
    // A script or stylesheet's error event does not bubble: listen while it travels down.
    window.addEventListener(
      'error',
      function (e) {
        var el = e && e.target;
        if (!el || (el.tagName !== 'SCRIPT' && el.tagName !== 'LINK')) return;
        if (el.tagName === 'LINK' && !/stylesheet/i.test(String(el.rel || ''))) return;
        var url = String(el.src || el.href || '');
        if (url.indexOf(window.location.origin + '/ohif/') !== 0) return;
        assetFailures.push({ url: url, at: Date.now() });
        if (assetFailures.length > 50) assetFailures.shift();
      },
      true
    );
  }

  window.PUBLIC_URL = '/ohif/';
  window.browserImportFunction = function (n) {
    return import(n);
  };

  var PREFIX = '/ohif/__tamias__/';
  var LOCAL_ORIGIN = 'http://tamias-local.invalid';
  var IDC_PROXY = 'https://proxy.imaging.datacommons.cancer.gov/';

  // 4. Failed requests to the IDC image proxy (HTTP >= 400, or a network
  //    error: status 0), newest last, for the shell's bridge: a refused or
  //    unreachable proxy then fails the open at once with the reason instead
  //    of the viewer waiting for images that never come. Aborted requests
  //    (OHIF cancels prefetches) are not failures.
  var httpErrors = [];
  window.__tamiasHttpErrors = httpErrors;
  function recordFailure(url, status) {
    if (String(url).indexOf(IDC_PROXY) !== 0) return;
    httpErrors.push({ status: status, at: Date.now() });
    if (httpErrors.length > 50) httpErrors.shift();
  }
  var Xhr = window.XMLHttpRequest || (typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : null);
  if (Xhr && Xhr.prototype) {
    var originalOpen = Xhr.prototype.open;
    var originalSend = Xhr.prototype.send;
    Xhr.prototype.open = function (method, url) {
      this.__tamiasUrl = url;
      return originalOpen.apply(this, arguments);
    };
    Xhr.prototype.send = function () {
      var xhr = this;
      var url = xhr.__tamiasUrl;
      if (url && String(url).indexOf(IDC_PROXY) === 0) {
        xhr.addEventListener('load', function () {
          if (xhr.status >= 400) recordFailure(url, xhr.status);
        });
        xhr.addEventListener('error', function () {
          recordFailure(url, 0);
        });
      }
      return originalSend.apply(this, arguments);
    };
  }

  // 5. Late slice changes on destroyed stack viewports. cornerstone is set
  //    on window by OHIF's bundles after this script; poll for it a while.
  function guardDestroyedStack() {
    var cs = window.cornerstone;
    var P = cs && cs.StackViewport && cs.StackViewport.prototype;
    if (!P || typeof P.setImageIdIndex !== 'function') return false;
    if (!P.setImageIdIndex.__tamiasGuard) {
      var originalSetIndex = P.setImageIdIndex;
      P.setImageIdIndex = function () {
        if (this.isDisabled) return Promise.resolve(undefined);
        return originalSetIndex.apply(this, arguments);
      };
      P.setImageIdIndex.__tamiasGuard = true;
    }
    return true;
  }
  if (!guardDestroyedStack() && typeof setInterval === 'function') {
    var guardTries = 0;
    var guardTimer = setInterval(function () {
      if (guardDestroyedStack() || ++guardTries > 1200) clearInterval(guardTimer);
    }, 50);
  }

  // 7. Orientation markers that missed their camera event. OHIF draws a
  //    viewport's letters (A, R, …) only when a camera-modified event reaches
  //    its marker overlay; when the viewport's camera events all come before
  //    the overlay listens (a drop-open, a DICOM-SEG shown on its series),
  //    the letters stay away until the person scrolls or zooms. After a
  //    viewport draws, a marker box left empty gets one camera event: the
  //    camera set to itself, so nothing moves. At most a few per series.
  var MARKER_NUDGES = 3;
  var markerState = typeof WeakMap === 'function' ? new WeakMap() : null;
  function markerBox(el) {
    var node = el;
    for (var i = 0; node && i < 8; i++, node = node.parentElement) {
      var box = node.querySelector && node.querySelector('.ViewportOrientationMarkers');
      if (box) return box;
    }
    return null;
  }
  function viewportKey(vp) {
    try {
      if (typeof vp.getImageIds === 'function') {
        var ids = vp.getImageIds();
        if (ids && ids.length) return 'stack:' + ids[0];
      }
      if (typeof vp.getActors === 'function') {
        var actors = vp.getActors();
        if (actors && actors.length) return 'actors:' + actors.map(function (a) { return a.uid; }).join(',');
      }
    } catch (e) {
      /* a viewport being torn down */
    }
    return '';
  }
  function checkMarkers(el) {
    var cs = window.cornerstone;
    if (!markerState || !cs || typeof cs.getEnabledElement !== 'function' || !el.isConnected) return;
    var box = markerBox(el);
    // No overlay (markers turned off) or letters already shown.
    if (!box || box.querySelector('.orientation-marker')) return;
    var enabled = cs.getEnabledElement(el);
    var vp = enabled && enabled.viewport;
    if (!vp || typeof vp.getCamera !== 'function' || typeof vp.setCamera !== 'function') return;
    var key = viewportKey(vp);
    if (!key) return;
    var state = markerState.get(el);
    if (!state || state.key !== key) state = { key: key, count: 0 };
    if (state.count >= MARKER_NUDGES) return;
    state.count++;
    markerState.set(el, state);
    vp.setCamera(vp.getCamera());
  }
  if (markerState && typeof window.addEventListener === 'function') {
    var markerTimers = new WeakMap();
    window.addEventListener(
      'CORNERSTONE_IMAGE_RENDERED',
      function (e) {
        var el = e && e.target;
        if (!el || el.nodeType !== 1) return;
        clearTimeout(markerTimers.get(el));
        // After the burst of renders that opens a viewport, once React has mounted the overlay.
        markerTimers.set(
          el,
          setTimeout(function () {
            try {
              checkMarkers(el);
            } catch (err) {
              /* never let this break a render */
            }
          }, 300)
        );
      },
      true
    );
  }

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
      var ours = url && (url.origin === window.location.origin || url.origin === LOCAL_ORIGIN);
      if (ours && url.pathname.indexOf(PREFIX) === 0) {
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
      if (url && url.href.indexOf(IDC_PROXY) === 0) {
        return originalFetch.call(window, input, init).then(
          function (res) {
            if (res.status >= 400) recordFailure(url.href, res.status);
            return res;
          },
          function (err) {
            if (!err || err.name !== 'AbortError') recordFailure(url.href, 0);
            throw err;
          }
        );
      }
    }
    return originalFetch.call(window, input, init);
  };
})();
