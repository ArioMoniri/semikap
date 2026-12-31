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
 * 7. Gives a drawn viewport whose orientation letters are missing a camera
 *    event (the camera set to itself), so OHIF draws them: OHIF only draws
 *    them on a camera event, the MPR views get none when they open, and
 *    under load all of a new viewport's camera events can come before its
 *    marker overlay listens. Looks again on a schedule for two minutes, until
 *    the letters show.
 * 8. Says, once per series, that the window keys 1 to 5 are for CT when the
 *    series on screen has no window presets (an MR).
 * 9. Names the toolbar buttons OHIF leaves without one (split-button arrows,
 *    Undo, Redo, the settings menu).
 * 10. Asks again for a part of the viewer (a script or stylesheet chunk
 *    that OHIF's loader adds) whose load failed, a few times, before the
 *    loader hears of it (#255). The browser may stop the service worker at
 *    any time; every request the worker was answering then ends as
 *    net::ERR_ABORTED, though the file is in the cache. The loader gave up
 *    on the first failure ("Loading chunk N failed") and the viewer document
 *    was left broken. The worker starts again on the next request, so the
 *    same address is asked again (no query: the worker's routes cache only
 *    plain addresses). A part that still fails is recorded (6) and reported
 *    to the loader as before.
 */
(function () {
  // 6. This script ran; viewer files that fail to load.
  window.__tamiasBoot = true;
  var assetFailures = [];
  window.__tamiasAssetFailures = assetFailures;
  function recordAssetFailure(url) {
    assetFailures.push({ url: url, at: Date.now() });
    if (assetFailures.length > 50) assetFailures.shift();
  }
  // 10. Delays before each new request for a part whose load failed.
  var RETRY_DELAYS_MS = [200, 600, 1500, 3000];
  function retryLoad(el, url, event) {
    var onload = el.onload;
    var onerror = el.onerror;
    var tries = el.__tamiasTries || 0;
    if (tries >= RETRY_DELAYS_MS.length || typeof onload !== 'function' || typeof onerror !== 'function') return false;
    el.__tamiasTries = tries + 1;
    setTimeout(function () {
      // The loader gave up meanwhile (its own timeout): nothing waits for this part any more.
      if (el.onload !== onload) return;
      var again = document.createElement(el.tagName.toLowerCase());
      again.__tamiasRetryOf = el;
      if (el.tagName === 'SCRIPT') {
        if (el.charset) again.charset = el.charset;
        if (el.nonce) again.nonce = el.nonce;
        again.src = url;
      } else {
        again.rel = 'stylesheet';
        if (el.type) again.type = el.type;
        if (el.nonce) again.nonce = el.nonce;
        again.href = url;
      }
      again.onload = function (e) {
        again.onload = again.__tamiasFailed = null;
        if (el.tagName === 'SCRIPT') {
          if (again.parentNode) again.parentNode.removeChild(again);
        } else if (el.parentNode) {
          // The stylesheet that loaded takes the place of the one that failed.
          el.parentNode.removeChild(el);
        }
        onload.call(el, e || { type: 'load', target: el });
      };
      // Called by the listener below, which keeps this error from everyone else.
      again.__tamiasFailed = function (e) {
        again.onload = again.__tamiasFailed = null;
        if (again.parentNode) again.parentNode.removeChild(again);
        if (!retryLoad(el, url, e)) {
          recordAssetFailure(url);
          onerror.call(el, e || event);
        }
      };
      var parent = el.parentNode || document.head;
      if (el.parentNode && el.nextSibling) parent.insertBefore(again, el.nextSibling);
      else parent.appendChild(again);
    }, RETRY_DELAYS_MS[tries]);
    return true;
  }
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
        // 10. A part asked for again: its own handlers say what came of it, and only its last failure counts.
        if (el.__tamiasRetryOf) {
          e.stopImmediatePropagation();
          if (typeof el.__tamiasFailed === 'function') el.__tamiasFailed(e);
          return;
        }
        // 10. One the loader waits for: asked again before the loader hears of it.
        if (retryLoad(el, url, e)) {
          e.stopImmediatePropagation();
          return;
        }
        recordAssetFailure(url);
      },
      true
    );
    // A WebGL context the document lost (a canvas in it): recorded for the
    // shell's "did not start" diagnostics (#190), nothing else.
    window.addEventListener(
      'webglcontextlost',
      function () {
        window.__tamiasWebglLost = true;
      },
      true
    );
  }

  window.PUBLIC_URL = '/ohif/';
  window.browserImportFunction = function (n) {
    return import(n);
  };

  // 11. A worker of the viewer (a script under /ohif/) starts only once its
  //     script has been fetched, asked again as in 10 if that fails (#255). A
  //     worker whose script load was cancelled by a stopped service worker
  //     never starts and never says so: the viewer waited for it forever (a
  //     study that never drew). Until the real worker exists, messages wait
  //     here in order. Only in a document a service worker controls: without
  //     one (the desktop app) nothing cancels these loads.
  var NativeWorker = typeof window.Worker === 'function' ? window.Worker : null;
  function isViewerScript(href) {
    return href.indexOf(window.location.origin + '/ohif/') === 0 && href.indexOf(PREFIX) < 0 && /\.js$/.test(href.split(/[?#]/)[0]);
  }
  function controlled() {
    var sw = window.navigator && window.navigator.serviceWorker;
    return !!(sw && sw.controller);
  }
  function fetchWithRetry(href, tries) {
    return window.fetch(href, { credentials: 'same-origin' }).then(
      function (res) {
        if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(function () {});
        return res.ok;
      },
      function () {
        if (tries >= RETRY_DELAYS_MS.length) return false;
        return new Promise(function (resolve) {
          setTimeout(resolve, RETRY_DELAYS_MS[tries]);
        }).then(function () {
          return fetchWithRetry(href, tries + 1);
        });
      }
    );
  }
  function steadyWorker(href, options) {
    var facade = new EventTarget();
    // Still a Worker to `instanceof`; its own methods below take the place of the Worker's.
    if (NativeWorker.prototype) Object.setPrototypeOf(facade, NativeWorker.prototype);
    var real = null;
    var ended = false;
    var queue = [];
    var props = {};
    ['message', 'messageerror', 'error'].forEach(function (type) {
      Object.defineProperty(facade, 'on' + type, {
        get: function () {
          return props[type] || null;
        },
        set: function (fn) {
          if (props[type]) facade.removeEventListener(type, props[type]);
          props[type] = typeof fn === 'function' ? fn : null;
          if (props[type]) facade.addEventListener(type, props[type]);
        },
      });
    });
    // Sent to the real worker before it said anything: sent again to a new one if its script
    // load was cut off after all (a stop between the fetch above and the worker's own request).
    // Not when a message moved something (a transfer list): that cannot be sent twice.
    var sent = [];
    var replayable = true;
    var heard = false;
    var restarts = 0;
    facade.postMessage = function () {
      if (ended) return;
      if (!real) {
        queue.push(arguments);
        return;
      }
      if (!heard) {
        if (arguments.length > 1 && arguments[1] && (Array.isArray(arguments[1]) ? arguments[1].length : arguments[1].transfer && arguments[1].transfer.length)) replayable = false;
        else if (sent.length < 100) sent.push(arguments);
        else {
          replayable = false;
          sent = [];
        }
      }
      real.postMessage.apply(real, arguments);
    };
    facade.terminate = function () {
      ended = true;
      queue = [];
      sent = [];
      if (real) real.terminate();
    };
    function relay(e) {
      var copy;
      if (e.type === 'error') {
        var loadFailed = !(typeof ErrorEvent === 'function' && e instanceof ErrorEvent);
        // A worker whose script did not load says only "error", with nothing in it, and never
        // starts: start a new one (as 10 asks again for a part) while nothing it was sent is lost.
        if (loadFailed && !heard && replayable && !ended && restarts < RETRY_DELAYS_MS.length) {
          if (e.cancelable) e.preventDefault();
          var delay = RETRY_DELAYS_MS[restarts++];
          var again = sent;
          sent = [];
          real.terminate();
          real = null;
          queue = again.concat(queue);
          setTimeout(start, delay);
          return;
        }
        copy = loadFailed
          ? new Event('error', { cancelable: true })
          : new ErrorEvent('error', { message: e.message, filename: e.filename, lineno: e.lineno, colno: e.colno, error: e.error, cancelable: true });
      } else {
        if (e.type === 'message' && !heard) {
          heard = true;
          sent = [];
        }
        copy = new MessageEvent(e.type, { data: e.data, ports: e.ports ? Array.prototype.slice.call(e.ports) : [] });
      }
      if (!facade.dispatchEvent(copy) && e.cancelable) e.preventDefault();
    }
    fetchWithRetry(href, 0).then(
      function () {
        start();
      },
      function () {
        start();
      }
    );
    function start() {
      if (ended) return;
      real = new NativeWorker(href, options);
      real.addEventListener('message', relay);
      real.addEventListener('messageerror', relay);
      real.addEventListener('error', relay);
      var waiting = queue;
      queue = [];
      waiting.forEach(function (args) {
        facade.postMessage.apply(facade, args);
      });
    }
    return facade;
  }
  if (NativeWorker && typeof EventTarget === 'function' && typeof MessageEvent === 'function') {
    var SteadyWorker = function Worker(url, options) {
      var href = String(url && url.href ? url.href : url);
      if (!controlled() || !isViewerScript(href)) return new NativeWorker(url, options);
      return steadyWorker(href, options);
    };
    SteadyWorker.prototype = NativeWorker.prototype;
    window.Worker = SteadyWorker;
  }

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
  //    the overlay listens (a drop-open, a DICOM-SEG shown on its series, the
  //    three MPR views, which get none when they open), the letters stay away
  //    until the person scrolls or zooms. Once a series has drawn in a
  //    viewport, this looks at the viewport's marker box on a schedule
  //    (MARKER_CHECKS_MS after the first draw, then every MARKER_EVERY_MS,
  //    for MARKER_WINDOW_MS) and, while the box is there but empty, gives the
  //    viewport one camera event: the camera set to itself, so nothing moves.
  //    It looks again later because the overlay can appear, or start
  //    listening, after any one look. It stops once the letters show, the
  //    viewport goes away or shows another series, or the window ends. With
  //    no box (markers turned off) it sends nothing. A box OHIF leaves empty
  //    on purpose (an image without orientation) gets one event per
  //    MARKER_EVERY_MS for two minutes at most; nothing on screen changes.
  //    The first look waits 300 ms after the first draw: an open draws in a
  //    burst while OHIF mounts the overlay, which then usually hears OHIF's
  //    own camera events; looking at once would spend an event on nearly
  //    every normal open, waiting longer only delays the letters when they
  //    are missing.
  var MARKER_CHECKS_MS = [300, 1000, 2000, 4000];
  var MARKER_EVERY_MS = 5000;
  var MARKER_WINDOW_MS = 120000;
  var markerWatch = typeof WeakMap === 'function' ? new WeakMap() : null;
  // The marker box in the viewport's own pane: climb from its element while no other viewport is inside.
  function markerBox(el) {
    var node = el;
    for (var i = 0; node && i < 8; i++, node = node.parentElement) {
      if (typeof node.querySelector !== 'function') return null;
      if (node !== el && typeof node.querySelectorAll === 'function' && node.querySelectorAll('[data-viewport-uid]').length > 1) return null;
      var box = node.querySelector('.ViewportOrientationMarkers');
      if (box) return box;
    }
    return null;
  }
  function viewportOf(el) {
    var cs = window.cornerstone;
    if (!cs || typeof cs.getEnabledElement !== 'function') return null;
    var enabled = cs.getEnabledElement(el);
    var vp = enabled && enabled.viewport;
    return vp && typeof vp.getCamera === 'function' && typeof vp.setCamera === 'function' ? vp : null;
  }
  function viewportKey(vp) {
    if (typeof vp.getImageIds === 'function') {
      var ids = vp.getImageIds();
      if (ids && ids.length) return 'stack:' + ids[0];
    }
    if (typeof vp.getActors === 'function') {
      var actors = vp.getActors();
      if (actors && actors.length) return 'actors:' + actors.map(function (a) { return a.uid; }).join(',');
    }
    return '';
  }
  function scheduleMarkerCheck(el, watch, delay) {
    setTimeout(function () {
      try {
        checkMarkers(el, watch);
      } catch (err) {
        /* a viewport being torn down: never let this break the viewer */
      }
    }, delay);
  }
  // One scheduled look at the marker box of `el`; schedules the next.
  function checkMarkers(el, watch) {
    if (markerWatch.get(el) !== watch) return; // another series took over this viewport
    var vp = el.isConnected ? viewportOf(el) : null;
    if (!vp || viewportKey(vp) !== watch.key) {
      markerWatch.delete(el);
      return;
    }
    var box = markerBox(el);
    if (box && box.querySelector('.orientation-marker')) {
      watch.done = true; // letters shown: done for this series
      return;
    }
    if (box) vp.setCamera(vp.getCamera());
    var next = watch.step < MARKER_CHECKS_MS.length ? MARKER_CHECKS_MS[watch.step] - MARKER_CHECKS_MS[watch.step - 1] : MARKER_EVERY_MS;
    watch.step++;
    if (Date.now() - watch.start + next <= MARKER_WINDOW_MS) scheduleMarkerCheck(el, watch, next);
  }
  if (markerWatch && typeof window.addEventListener === 'function') {
    window.addEventListener(
      'CORNERSTONE_IMAGE_RENDERED',
      function (e) {
        try {
          var el = e && e.target;
          if (!el || el.nodeType !== 1) return;
          var vp = viewportOf(el);
          var key = vp ? viewportKey(vp) : '';
          if (!key) return;
          var watch = markerWatch.get(el);
          if (watch && watch.key === key) {
            // Watched already, or its window is over. Done, but the letters went away
            // since (OHIF mounted a new overlay): watch again.
            if (!watch.done) return;
            var box = markerBox(el);
            if (!box || box.querySelector('.orientation-marker')) return;
          }
          watch = { key: key, start: Date.now(), step: 1 };
          markerWatch.set(el, watch);
          scheduleMarkerCheck(el, watch, MARKER_CHECKS_MS[0]);
        } catch (err) {
          /* never let this break a render */
        }
      },
      true
    );
  }

  // 8. The window keys on a series with no presets (#157, F-28): keys 1 to 5
  //    set the CT windows (ohif/app-config.js); on an MR they did nothing and
  //    said nothing. Now the viewer says why, once per series.
  var presetHintShown = {};
  if (typeof window.addEventListener === 'function') window.addEventListener(
    'keydown',
    function (e) {
      try {
        if (e.ctrlKey || e.metaKey || e.altKey || !/^[1-5]$/.test(e.key)) return;
        var t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
        var s = window.services;
        if (!s || !s.viewportGridService || !s.cornerstoneViewportService || !s.uiNotificationService) return;
        var vp = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
        var data = vp && typeof vp.getImageData === 'function' ? vp.getImageData() : null;
        var modality = data && data.metadata && data.metadata.Modality;
        if (!modality) return;
        var presets = s.customizationService && s.customizationService.getCustomization('cornerstone.windowLevelPresets');
        if (presets && presets[modality]) return;
        var key = viewportKey(vp) || modality;
        if (presetHintShown[key]) return;
        presetHintShown[key] = true;
        s.uiNotificationService.show({
          title: 'Window presets',
          message: 'Keys 1 to 5 set CT windows. On this ' + modality + ' series, use the Window/Level tool to change the window.',
          type: 'info',
        });
      } catch (err) {
        /* never let this break the viewer's own keys */
      }
    },
    true
  );

  // 9. Names for the toolbar buttons OHIF leaves unnamed (#158): a split
  //    button's arrow, Undo, Redo and the settings menu. A screen reader
  //    read them as "button".
  var SPLIT_NAMES = { MeasurementTools: 'More measurement tools', MoreTools: 'More tools' };
  var OWN_NAMES = { 'undo-btn': 'Undo', 'redo-btn': 'Redo' };
  function nameToolbarButtons() {
    var bar = document.querySelector('[data-cy="return-to-work-list"]');
    bar = bar && bar.closest('.relative');
    if (!bar) return;
    var buttons = bar.querySelectorAll('button');
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      if (b.getAttribute('aria-label') || b.title || (b.textContent || '').trim()) continue;
      var name = OWN_NAMES[b.getAttribute('data-cy')];
      var split = b.closest('[data-cy$="-split-button-secondary"]');
      if (!name && split) name = SPLIT_NAMES[split.getAttribute('data-cy').replace(/-split-button-secondary$/, '')] || 'More tools';
      if (!name && b.closest('.absolute.right-0')) name = 'Viewer settings';
      if (name) b.setAttribute('aria-label', name);
    }
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
    var naming = false;
    new MutationObserver(function () {
      if (naming) return;
      naming = true;
      setTimeout(function () {
        naming = false;
        try {
          nameToolbarButtons();
        } catch (err) {
          /* never let this break the viewer */
        }
      }, 100);
    }).observe(document.documentElement, { childList: true, subtree: true });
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
