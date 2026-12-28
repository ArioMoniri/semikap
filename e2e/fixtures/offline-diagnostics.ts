import type { BrowserContext, Page, Request } from '@playwright/test';
import { ohifRuntimeCaching } from '../../scripts/ohif-sw-routes.mjs';

/**
 * What the offline part of a test can say when it fails (#255: on CI a viewer
 * chunk once failed to load offline after the pack said it was saved, and
 * never here). Two things are recorded, only for the failure message:
 *  - pack files missing from the cache their service-worker route serves them
 *    from (scripts/ohif-sw-routes.mjs): `caches.match` over every cache, as
 *    the app's own check reads, can find a file the route never looks at, and
 *    offline the browser's HTTP cache can still answer a route that misses;
 *  - viewer requests (under /ohif/) the page answered without the service
 *    worker, or that failed, with the frame that made them and the step.
 * File paths and step names only: frame addresses lose their query (a viewer
 * route carries a manifest address), and nothing about a study is kept.
 */

/** The cache the service worker's route keeps a non-navigation request for `path` in, or null (not cached). */
function routeCacheFor(path: string, origin = 'http://127.0.0.1'): string | null {
  const url = new URL(path, origin);
  const request = { mode: 'no-cors' } as globalThis.Request;
  for (const route of ohifRuntimeCaching()) {
    const match = route.urlPattern as (o: { request: globalThis.Request; url: URL }) => boolean;
    if (
      typeof match !== 'function' ||
      !match({ request, url, sameOrigin: true, event: undefined } as never)
    )
      continue;
    return (route.options as { cacheName?: string } | undefined)?.cacheName ?? null;
  }
  return null;
}

/** "<cache>: <path>" for every viewer file of the build's pack that is not in the cache its route serves it from. */
export async function routeCacheGaps(page: Page): Promise<string[]> {
  const pack = (await (await page.request.get('/offline-pack.json')).json()) as {
    viewer: { url: string }[];
  };
  const wanted = pack.viewer.map((f) => ({ path: `/${f.url}`, cache: routeCacheFor(`/${f.url}`) }));
  return page.evaluate(async (files) => {
    const out: string[] = [];
    for (const f of files) {
      if (!f.cache) continue;
      const inRoute = await (await caches.open(f.cache)).match(f.path);
      if (inRoute) continue;
      out.push(`${f.cache}: ${f.path}${(await caches.match(f.path)) ? ' (in another cache)' : ''}`);
    }
    return out;
  }, wanted);
}

const pathOnly = (u: string | undefined): string => {
  if (!u) return '?';
  try {
    return new URL(u).pathname;
  } catch {
    return u.split(/[?#]/)[0] ?? '?';
  }
};

const isViewerFile = (u: string): boolean => {
  const p = pathOnly(u);
  return p.startsWith('/ohif/') && !p.startsWith('/ohif/__tamias__/');
};

/** What a viewer document saw when one of its own files failed to load (#255); see {@link frameRecorder}. */
interface AssetFailure {
  /** Path of the file. */
  path: string;
  tag: string;
  /** Milliseconds since the viewer document began. */
  docAgeMs: number;
  /** Date.now() of the failure. */
  at: number;
  doc: { readyState: string; visibility: string; unloading: boolean; servedByWorker: boolean | null; navType: string | null; build: string };
  online: boolean;
  /** The document's controller: none, or its state and whether it is the registration's active worker. */
  controller: string;
  /** The registration's workers: active, waiting, installing (state or "none"). */
  registration: string;
  /** The file's resource timing: did the service worker answer (workerStart), status, duration. */
  timing: string;
  /** Each cache that holds the file, with the stored response's status and type, or "none". */
  caches: string;
}

const MARK = '[tamias-e2e-asset-failure]';
const EVENT = '[tamias-e2e-viewer-event]';

/**
 * Runs in every document of the context and acts only in viewer documents
 * (/ohif/): for each of the viewer's scripts or stylesheets that fails to
 * load, says on the console (as `MARK` + JSON) whether the document was
 * controlled by the service worker, by which of the registration's workers,
 * whether the worker answered the request, and what the caches hold for the
 * file at that moment. It also says (as `EVENT`) each window.stop(),
 * document.open() and navigation of a viewer document. Paths only: the
 * viewer's own files carry no study, and stacks lose their query strings.
 */
function frameRecorder(marks: { failure: string; event: string }): void {
  const mark = marks.failure;
  // Not only in /ohif/: the viewer's first document replaces the frame's initial about:blank and keeps
  // its window, so this script ran there, and its listeners are the ones the viewer document has.
  const inViewer = () => location.pathname.startsWith('/ohif');
  let unloading = false;
  addEventListener('pagehide', () => (unloading = inViewer()));
  addEventListener('beforeunload', () => (unloading = inViewer()));
  // What stops a document's loads the way the failed requests were stopped (net::ERR_ABORTED in a
  // document that lives on): window.stop() and document.open(), with where they were called from, and
  // the viewer frame's navigations, said as they start (one that never commits shows nowhere else).
  // The page's own document too (a top frame), for what stops every load in it and its frames: a
  // window.stop() there, or a navigation of the page that starts, cancels the viewer frame's loads
  // while the viewer document keeps running (checked: the same page errors, #255).
  const inPage = () => window.top === window && !inViewer();
  const event = (what: string) => {
    if (inViewer()) console.debug(`${marks.event}${JSON.stringify({ at: Date.now(), what })}`);
    else if (inPage()) console.debug(`${marks.event}${JSON.stringify({ at: Date.now(), what: `page: ${what}` })}`);
  };
  const caller = () => (new Error().stack ?? '').split('\n').slice(2, 8).map((l) => l.trim().replace(/\?[^\s)]*/g, '')).join(' < ');
  const stop = window.stop;
  window.stop = function (this: Window) {
    event(`window.stop() from ${caller()}`);
    return stop.call(this);
  };
  const open = Document.prototype.open;
  Document.prototype.open = function (this: Document, ...args: unknown[]) {
    event(`document.open() from ${caller()}`);
    return (open as (...a: unknown[]) => Document).apply(this, args);
  } as typeof Document.prototype.open;
  const nav = (window as { navigation?: EventTarget }).navigation;
  nav?.addEventListener('navigate', (e) => {
    const n = e as Event & { destination?: { url: string; sameDocument?: boolean }; navigationType?: string };
    // The viewer's own router (history.replaceState) is a same-document navigation: no new document, no load stopped.
    const kind = `${n.navigationType ?? '?'}${n.destination?.sameDocument ? ', same document' : ', new document'}`;
    // The page's own hash moves are same-document and stop nothing: only its new documents are said.
    if (inPage() && n.destination?.sameDocument) return;
    // Said while the navigation starts, so a script that started it (the shell restarting the viewer) is in the stack.
    event(`navigation starts (${kind}) to ${n.destination ? new URL(n.destination.url).pathname : '?'} from ${caller()}`);
  });
  const workerState = (w: ServiceWorker | null | undefined) => (w ? w.state : 'none');
  addEventListener(
    'error',
    (e) => {
      const el = e.target as (HTMLScriptElement & HTMLLinkElement) | null;
      if (!inViewer() || !el || (el.tagName !== 'SCRIPT' && el.tagName !== 'LINK')) return;
      const url = String(el.src || el.href || '');
      if (!url.startsWith(`${location.origin}/ohif/`)) return;
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const base = {
        path: new URL(url).pathname,
        tag: el.tagName,
        // The frame's first document keeps the window of the initial about:blank: this counts from there.
        docAgeMs: Math.round(performance.now()),
        at: Date.now(),
        doc: {
          readyState: document.readyState,
          visibility: document.visibilityState,
          unloading,
          servedByWorker: nav ? nav.workerStart > 0 : null,
          navType: nav ? nav.type : null,
          // Which build the document runs: its app bundle's content hash (another build means an old worker or cache answered).
          build: (Array.from(document.scripts).find((x) => /\/app\.bundle\.\w+\.js$/.test(x.src))?.src.match(/app\.bundle\.(\w+)\.js$/) ?? [])[1] ?? 'none',
        },
        online: navigator.onLine,
      };
      void (async () => {
        const sw = navigator.serviceWorker;
        const reg = await sw?.getRegistration().catch(() => undefined);
        const ctl = sw?.controller ?? null;
        const controller = ctl ? `${ctl.state}${reg ? (ctl === reg.active ? ', the active worker' : ', NOT the active worker') : ', no registration'}` : 'none';
        const registration = reg ? `active ${workerState(reg.active)}, waiting ${workerState(reg.waiting)}, installing ${workerState(reg.installing)}` : 'none';
        const t = performance.getEntriesByName(url).at(-1) as PerformanceResourceTiming | undefined;
        const timing = t
          ? `workerStart ${t.workerStart > 0 ? 'yes' : 'no'}, status ${(t as { responseStatus?: number }).responseStatus ?? '?'}, ${Math.round(t.duration)} ms, ${t.transferSize} B transferred`
          : 'no entry';
        let held = 'none';
        try {
          const found: string[] = [];
          for (const name of await caches.keys()) {
            const r = await (await caches.open(name)).match(url);
            if (r) found.push(`${name} (${r.status} ${r.type}${r.headers.get('content-length') ? `, ${r.headers.get('content-length')} B` : ''})`);
          }
          if (found.length) held = found.join(', ');
        } catch (err) {
          held = `could not be read (${String(err).slice(0, 80)})`;
        }
        console.debug(`${mark}${JSON.stringify({ ...base, controller, registration, timing, caches: held })}`);
      })();
    },
    true,
  );
}

/**
 * Watches the page's viewer requests while `on()`; `at(step)` names the step
 * the next requests belong to. Requests the service worker itself makes are
 * not counted: offline its revalidations fail by design. Also kept, for the
 * failure message: what each viewer document saw when one of its files
 * failed ({@link frameRecorder}), and a timeline of the viewer frame's
 * documents and of service workers starting, so a failed request can be put
 * next to a reload or a worker restart.
 */
export async function watchViewerRequests(context: BrowserContext) {
  let step = '';
  let on = false;
  let t0 = Date.now();
  const notes: string[] = [];
  const failures: string[] = [];
  const timeline: string[] = [];
  const since = (at = Date.now()) => `+${((at - t0) / 1000).toFixed(1)} s`;
  // The latest entries are kept: in a long test the failure comes late.
  const keep = (list: string[], line: string, max: number) => {
    list.push(line);
    if (list.length > max) list.shift();
  };
  const mark = (line: string) => {
    if (on) keep(timeline, `${since()} [${step}] ${line}`, 120);
  };
  const frameOf = (r: Request): string => {
    try {
      const f = r.frame();
      return `${f.parentFrame() ? 'frame' : 'page'} ${pathOnly(f.url())}`;
    } catch {
      return 'no frame';
    }
  };
  const note = (r: Request, what: string) => {
    if (!on || r.serviceWorker() || !isViewerFile(r.url())) return;
    keep(notes, `[${step}] ${since()} ${what} ${r.resourceType()} ${pathOnly(r.url())} (${frameOf(r)})`, 60);
  };
  await context.addInitScript(frameRecorder, { failure: MARK, event: EVENT });
  context.on('console', (m) => {
    const text = m.text();
    if (on && text.startsWith(EVENT)) {
      try {
        const e = JSON.parse(text.slice(EVENT.length)) as { at: number; what: string };
        keep(timeline, `${since(e.at)} [${step}] ${e.what.startsWith('page: ') ? e.what : `viewer document: ${e.what}`}`, 120);
      } catch {
        /* not one of ours */
      }
      return;
    }
    if (!on || !text.startsWith(MARK) || failures.length >= 30) return;
    try {
      const f = JSON.parse(text.slice(MARK.length)) as AssetFailure;
      failures.push(
        `[${step}] ${since(f.at)} ${f.tag} ${f.path}: window ${f.docAgeMs} ms old (${f.doc.readyState}, ${f.doc.visibility}${f.doc.unloading ? ', unloading' : ''}, ` +
          `${f.doc.servedByWorker === null ? 'no navigation entry' : f.doc.servedByWorker ? 'served by the worker' : 'NOT served by the worker'}, ${f.doc.navType ?? '?'}, app bundle ${f.doc.build}), ` +
          `${f.online ? 'online' : 'offline'}; controller: ${f.controller}; registration: ${f.registration}; request: ${f.timing}; caches: ${f.caches}`,
      );
    } catch {
      failures.push(`[${step}] unreadable report`);
    }
  });
  context.on('serviceworker', (w) => {
    mark(`service worker started (${pathOnly(w.url())})`);
    w.on('close', () => mark(`service worker closed (${pathOnly(w.url())})`));
  });
  const watchPage = (p: Page) => {
    p.on('framenavigated', (f) => {
      const path = pathOnly(f.url());
      if (f.parentFrame() ? path.startsWith('/ohif') : true) mark(`${f.parentFrame() ? 'viewer frame' : 'page'} at ${path}`);
    });
    p.on('framedetached', (f) => {
      if (pathOnly(f.url()).startsWith('/ohif')) mark('viewer frame removed');
    });
  };
  context.pages().forEach(watchPage);
  context.on('page', watchPage);
  context.on('requestfailed', (r) => note(r, `failed (${r.failure()?.errorText ?? '?'})`));
  context.on('requestfinished', async (r) => {
    const res = await r.response().catch(() => null);
    if (res && !res.fromServiceWorker())
      note(r, `not from the service worker (HTTP ${res.status()})`);
  });
  return {
    start(name: string) {
      on = true;
      step = name;
      t0 = Date.now();
      mark('step');
    },
    at(name: string) {
      step = name;
      mark('step');
    },
    stop() {
      on = false;
    },
    notes: () => [...notes],
    /** What each viewer document saw when one of its files failed. */
    assetFailures: () => [...failures],
    timeline: () => [...timeline],
  };
}
