// What a person sees when a release fails before the app mounts (#185).
//
// A release that fails while its modules load (a missing chunk, or a module
// that throws at the top level) never runs src/main.tsx: no React, no error
// screen, no update checks. Without this the page stayed blank, and a newer,
// fixed release waited until every tab was closed.
//
// This classic script runs before the app's module and watches #root:
//  - the start failed when the app's module script cannot be fetched, when
//    one of the app's own scripts throws and the app has not mounted a
//    moment later, or when the app has not mounted BOOT_WAIT_MS after the
//    page's modules ran (DOMContentLoaded: a slow download is not a failure),
//    or HARD_CAP_MS after this script started (a download that hangs);
//  - then, once per tab (sessionStorage), a newer version the service worker
//    has (waiting, or found by its own update check) takes over and the page
//    reloads. No loop: a second failure only shows the message;
//  - otherwise the static message in index.html (#boot-fallback) is shown,
//    with "Reload app", which does what the error screen's "Reload app" does
//    (src/lib/offline/sw-update.ts, recover): a waiting version takes over
//    first, the server is asked once for a fixed one, else a plain reload.
//  - The app mounting at any time (also after the message was shown) hides
//    the message, gives the focus back, clears the flag and cancels a reload
//    still pending: a slow but healthy start is never replaced.
//
// No network calls beyond the service worker's own update check, and
// nothing stored but the one flag.
//
// External, not inline: the CSP is `script-src 'self'` (no inline scripts).
(function () {
  var KEY = 'tamias.bootAutoReload';
  var BOOT_WAIT_MS = 15000;
  // From this script's start, whatever else: an entry download that hangs has an end too.
  var HARD_CAP_MS = 180000;
  var ERROR_GRACE_MS = 1000;
  var TAKE_OVER_MS = 2000;
  var FIND_MS = 2000;
  var INSTALL_MS = 10000;
  var GIVE_UP_MS = 12000;

  var root = document.getElementById('root');
  var panel = document.getElementById('boot-fallback');
  var button = document.getElementById('boot-fallback-reload');
  var status = document.getElementById('boot-fallback-status');
  if (!root || !panel || !button) return;

  var mounted = false;
  var failed = false;
  var reloaded = false;
  var timer = 0;
  var giveUp = 0;

  function session(op) {
    try {
      return op(window.sessionStorage);
    } catch (e) {
      return null;
    }
  }

  function reloadOnce() {
    if (reloaded || mounted) return;
    reloaded = true;
    window.location.reload();
  }

  // Kept for the page's life: a mount after the message was shown still counts.
  var observer = new MutationObserver(function () {
    if (mounted || !root.firstChild) return;
    mounted = true;
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(giveUp);
    if (navigator.serviceWorker) navigator.serviceWorker.removeEventListener('controllerchange', reloadOnce);
    var focused = document.activeElement === button;
    panel.hidden = true;
    if (focused) button.blur();
    // The app runs: a later broken release gets its own automatic reload.
    session(function (s) {
      s.removeItem(KEY);
    });
  });
  observer.observe(root, { childList: true });

  function within(p, ms, fallback) {
    return new Promise(function (resolve) {
      var t = setTimeout(function () {
        resolve(fallback);
      }, ms);
      p.then(
        function (v) {
          clearTimeout(t);
          resolve(v);
        },
        function () {
          clearTimeout(t);
          resolve(fallback);
        }
      );
    });
  }

  function installed(worker) {
    if (worker.state === 'installed') return Promise.resolve(worker);
    if (worker.state === 'redundant') return Promise.resolve(null);
    return new Promise(function (resolve) {
      worker.addEventListener('statechange', function look() {
        if (worker.state !== 'installed' && worker.state !== 'redundant') return;
        worker.removeEventListener('statechange', look);
        resolve(worker.state === 'installed' ? worker : null);
      });
    });
  }

  // A newer version of the app the service worker has, or null: one waiting
  // already, or one found by asking the server once and installed in time.
  function newerVersion() {
    var sw = navigator.serviceWorker;
    if (!sw || typeof sw.getRegistration !== 'function') return Promise.resolve(null);
    return within(sw.getRegistration('/'), FIND_MS, null).then(function (reg) {
      if (!reg) return null;
      if (reg.waiting) return reg.waiting;
      return within(reg.update(), FIND_MS, null).then(function () {
        var found = reg.waiting || reg.installing;
        return found ? within(installed(found), INSTALL_MS, null) : null;
      });
    });
  }

  function takeOver(worker) {
    if (mounted) return;
    navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
    worker.postMessage({ type: 'SKIP_WAITING' });
    setTimeout(reloadOnce, TAKE_OVER_MS);
  }

  function show() {
    if (mounted) return;
    panel.hidden = false;
    button.focus();
  }

  function fail() {
    if (failed || mounted) return;
    failed = true;
    clearTimeout(timer);
    var tried = session(function (s) {
      return s.getItem(KEY);
    });
    // Once per tab: the release this reload brought failed too.
    if (tried !== null) return show();
    session(function (s) {
      s.setItem(KEY, '1');
    });
    newerVersion().then(
      function (next) {
        if (next) takeOver(next);
        else show();
      },
      show
    );
  }

  // One of the app's own files (not a browser extension's, not the viewer's).
  function ownScript(url) {
    var here = window.location.origin + '/';
    return typeof url === 'string' && (url.indexOf(here + 'assets/') === 0 || url.indexOf(here + 'src/') === 0);
  }

  // The app's module (or one it imports) could not be fetched. The error
  // event of a script element does not bubble: listen while it travels down.
  window.addEventListener(
    'error',
    function (e) {
      var el = e.target;
      if (el && el.tagName === 'SCRIPT' && el.type === 'module' && ownScript(el.src)) fail();
    },
    true
  );
  // One of the app's scripts threw before the app mounted. Give it a moment:
  // an error that does not stop it from mounting is not a failed start.
  window.addEventListener('error', function (e) {
    if (mounted || !(e instanceof ErrorEvent) || !ownScript(e.filename)) return;
    setTimeout(function () {
      if (!root.firstChild) fail();
    }, ERROR_GRACE_MS);
  });
  // The page's module scripts have run by DOMContentLoaded; the bound starts then,
  // not while they are still downloading.
  function arm() {
    timer = setTimeout(function () {
      if (!root.firstChild) fail();
    }, BOOT_WAIT_MS);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arm, { once: true });
  else arm();
  setTimeout(function () {
    if (!root.firstChild) fail();
  }, HARD_CAP_MS);

  button.addEventListener('click', function () {
    reloaded = false;
    clearTimeout(giveUp);
    button.disabled = true;
    button.textContent = 'Reloading…';
    if (status) status.textContent = 'Looking for a fixed version, then reloading.';
    newerVersion().then(
      function (next) {
        if (next) takeOver(next);
        else reloadOnce();
      },
      reloadOnce
    );
    giveUp = setTimeout(function () {
      button.disabled = false;
      button.textContent = 'Reload app';
      if (status) status.textContent = 'The app did not reload. Close this tab and open TAMIAS again.';
    }, GIVE_UP_MS);
  });
})();
