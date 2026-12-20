// What a person sees when a release fails before the app mounts (#185).
//
// A release that fails while its modules load (a missing chunk, or a module
// that throws at the top level) never runs src/main.tsx: no React, no error
// screen, no update checks. Without this the page stayed blank, and a newer,
// fixed release waited until every tab was closed.
//
// This classic script runs before the app's module and watches #root:
//  - the app's module script fails to load, a script error happens before
//    the app mounted, or the app has not mounted after BOOT_WAIT_MS: the
//    start failed;
//  - then, once per tab (sessionStorage), a newer version the service worker
//    has (waiting, or found by its own update check) takes over and the page
//    reloads. No loop: a second failure only shows the message;
//  - otherwise the static message in index.html (#boot-fallback) is shown,
//    with "Reload app", which does what the error screen's "Reload app" does
//    (src/lib/offline/sw-update.ts, recover): a waiting version takes over
//    first, the server is asked once for a fixed one, else a plain reload.
//
// No network calls beyond the service worker's own update check, and
// nothing stored but the one flag.
//
// External, not inline: the CSP is `script-src 'self'` (no inline scripts).
(function () {
  var KEY = 'tamias.bootAutoReload';
  var BOOT_WAIT_MS = 30000;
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

  function session(op) {
    try {
      return op(window.sessionStorage);
    } catch (e) {
      return null;
    }
  }

  var observer = new MutationObserver(function () {
    if (mounted || !root.firstChild) return;
    mounted = true;
    observer.disconnect();
    clearTimeout(timer);
    panel.hidden = true;
    // The app runs: a later broken release gets its own automatic reload.
    session(function (s) {
      s.removeItem(KEY);
    });
  });
  observer.observe(root, { childList: true });

  function reloadOnce() {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  }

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
    observer.disconnect();
    clearTimeout(timer);
    var tried = session(function (s) {
      return s.getItem(KEY);
    });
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

  // The app's module (or one it imports) could not be fetched. The error
  // event of a script element does not bubble: listen while it travels down.
  window.addEventListener(
    'error',
    function (e) {
      var el = e.target;
      if (el && el.tagName === 'SCRIPT' && el.type === 'module') fail();
    },
    true
  );
  // A module threw before the app mounted. Give the app a moment: an error
  // that does not stop it from mounting is not a failed start.
  window.addEventListener('error', function (e) {
    if (mounted || !(e instanceof ErrorEvent)) return;
    setTimeout(function () {
      if (!root.firstChild) fail();
    }, 1000);
  });
  timer = setTimeout(function () {
    if (!root.firstChild) fail();
  }, BOOT_WAIT_MS);

  button.addEventListener('click', function () {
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
    setTimeout(function () {
      button.disabled = false;
      button.textContent = 'Reload app';
      if (status) status.textContent = 'The app did not reload. Close this tab and open TAMIAS again.';
    }, GIVE_UP_MS);
  });
})();
