import { test, type BrowserContext, type Frame, type Page, type Request } from '@playwright/test';

/**
 * What a test that waited for the viewer to start can say when it never did
 * (#255: on CI "Starting viewer…" stayed on for 90 s in a fresh page of a
 * used context, and the test's report had none of the start watchdog's lines).
 * Recorded from the first wait for the viewer on a page (waitForViewer,
 * e2e/fixtures/ohif.ts), and on every page opened later in its context from
 * the moment it opens; given to the test's report as an attachment, and to
 * its output, only when the wait fails:
 *  - the start watchdog's decisions (`__tamiasViewerStartLog`), or why they
 *    could not be read;
 *  - the page's state: is the viewer frame there, which document it holds and
 *    how far that document got, the page's visibility and focus, and its
 *    service worker;
 *  - the console lines and page errors of the page and of the viewer frame,
 *    each frame's navigations, and every request that failed or never
 *    finished, with the frame that made it;
 *  - the files each document had finished loading before the recording began
 *    (resource timing), so a start that stalled early still shows.
 * Paths only: addresses lose their query and hash, long numeric identifiers
 * are replaced, and console text is cut short. Nothing about a study is kept.
 */

const MAX_EVENTS = 200;

/** An address as a path of this origin, or a scheme / host for anything else; identifiers replaced. */
export function safePath(u: string | undefined): string {
  if (!u) return '?';
  if (/^(blob|data|about):/.test(u)) return u.split(':')[0]! + ':';
  try {
    const url = new URL(u);
    const path = url.pathname.replace(/\d+(?:\.\d+){3,}/g, '<uid>').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>');
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? path : `${url.protocol}//${url.hostname}${path}`;
  } catch {
    return u.split(/[?#]/)[0] ?? '?';
  }
}

const cut = (s: string, n = 240) => (s.length > n ? `${s.slice(0, n)}…` : s);

function frameName(f: Frame | null | undefined): string {
  if (!f) return 'no frame';
  if (!f.parentFrame()) return 'page';
  const p = safePath(f.url());
  return p.startsWith('/ohif') ? 'viewer' : `frame ${p}`;
}

interface Recorder {
  t0: number;
  events: string[];
  dropped: number;
  pending: Map<Request, { at: number; frame: string; path: string; type: string; worker: boolean }>;
  finished: Record<string, number>;
}

const recorders = new WeakMap<Page, Recorder>();

const watchedContexts = new WeakSet<BrowserContext>();

/**
 * Start recording on `page` (once), and on every page opened later in its
 * context from the moment it opens (a test's fresh page, #255).
 */
export function recordViewerStart(page: Page): void {
  const context = page.context();
  if (!watchedContexts.has(context)) {
    watchedContexts.add(context);
    context.on('page', (p) => recordViewerStart(p));
  }
  if (recorders.has(page)) return;
  const r: Recorder = { t0: Date.now(), events: [], dropped: 0, pending: new Map(), finished: {} };
  recorders.set(page, r);
  const since = () => `+${((Date.now() - r.t0) / 1000).toFixed(1)} s`;
  const add = (line: string) => {
    if (r.events.length >= MAX_EVENTS) {
      r.events.shift();
      r.dropped++;
    }
    r.events.push(`${since()} ${line}`);
  };
  const frameOf = (req: Request) => {
    try {
      return frameName(req.frame());
    } catch {
      return req.serviceWorker() ? 'service worker' : 'no frame';
    }
  };
  page.on('console', (m) => {
    // Whose script said it: the viewer's files are under /ohif/.
    const from = safePath(m.location().url);
    add(`console ${m.type()} (${from.startsWith('/ohif') ? 'viewer' : 'page'}): ${cut(m.text())}`);
  });
  page.on('pageerror', (e) => add(`page error: ${cut(e.message.split('\n')[0] ?? '')}`));
  page.on('crash', () => add('the page crashed'));
  page.on('close', () => add('the page closed'));
  page.on('framenavigated', (f) => add(`${frameName(f)} navigated to ${safePath(f.url())}`));
  page.on('frameattached', (f) => add(`frame attached (${safePath(f.url()) || 'no address yet'})`));
  page.on('framedetached', (f) => add(`${frameName(f)} detached`));
  page.on('load', () => add('page load event'));
  page.on('request', (req) => {
    r.pending.set(req, { at: Date.now(), frame: frameOf(req), path: safePath(req.url()), type: req.resourceType(), worker: false });
  });
  page.on('requestfinished', async (req) => {
    const p = r.pending.get(req);
    r.pending.delete(req);
    const res = await req.response().catch(() => null);
    const key = `${p?.frame ?? frameOf(req)} ${res?.fromServiceWorker() ? 'from the service worker' : 'from the network or cache'}${res && res.status() >= 400 ? `, HTTP ${res.status()}` : ''}`;
    r.finished[key] = (r.finished[key] ?? 0) + 1;
    if (res && res.status() >= 400) add(`HTTP ${res.status()} ${req.resourceType()} ${safePath(req.url())} (${p?.frame ?? frameOf(req)})`);
  });
  page.on('requestfailed', (req) => {
    const p = r.pending.get(req);
    r.pending.delete(req);
    add(`request failed (${req.failure()?.errorText ?? '?'}): ${req.resourceType()} ${safePath(req.url())} (${p?.frame ?? frameOf(req)})`);
  });
  // The service worker's own requests (a page request it answers from the network shows here too).
  const swRequest = (req: Request) => {
    if (!req.serviceWorker() || page.isClosed()) return;
    r.pending.set(req, { at: Date.now(), frame: 'service worker', path: safePath(req.url()), type: req.resourceType(), worker: true });
  };
  const swDone = (req: Request) => {
    if (r.pending.get(req)?.worker) r.pending.delete(req);
  };
  const swFailed = (req: Request) => {
    if (!r.pending.get(req)?.worker) return;
    r.pending.delete(req);
    add(`service worker request failed (${req.failure()?.errorText ?? '?'}): ${safePath(req.url())}`);
  };
  context.on('request', swRequest);
  context.on('requestfinished', swDone);
  context.on('requestfailed', swFailed);
  page.on('close', () => {
    context.off('request', swRequest);
    context.off('requestfinished', swDone);
    context.off('requestfailed', swFailed);
  });
}

/** Everything recorded on `page`, and its state now, as text for a report. */
export async function viewerStartReport(page: Page): Promise<string> {
  const r = recorders.get(page);
  const out: string[] = [];
  const log = await page
    .evaluate(() => (window as { __tamiasViewerStartLog?: string[] }).__tamiasViewerStartLog ?? null)
    .then((l) => (l === null ? ['(the page has no start log: no viewer start began in this document)'] : l.length ? l : ['(empty)']))
    .catch((e: Error) => [`(could not be read: ${cut(e.message.split('\n')[0] ?? '')})`]);
  out.push('The start watchdog:', ...log.map((l) => `  ${l}`));

  const state = await page
    .evaluate(async () => {
      const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="OHIF viewer"]');
      let doc: Document | null = null;
      try {
        doc = iframe?.contentDocument ?? null;
      } catch {
        doc = null;
      }
      const w = iframe?.contentWindow as (Window & Record<string, unknown>) | null | undefined;
      const has = (k: string) => {
        try {
          return Boolean(w && w[k]);
        } catch {
          return false;
        }
      };
      const sw = navigator.serviceWorker;
      const reg = await sw?.getRegistration().catch(() => undefined);
      const st = (x: ServiceWorker | null | undefined) => (x ? x.state : 'none');
      const entries = (d: Document | null) => {
        try {
          const list = (d?.defaultView ?? window).performance.getEntriesByType('resource') as PerformanceResourceTiming[];
          return list.map((e) => ({ name: e.name, ms: Math.round(e.duration), worker: e.workerStart > 0, status: (e as { responseStatus?: number }).responseStatus ?? 0 }));
        } catch {
          return [];
        }
      };
      return {
        pageAgeMs: Math.round(performance.now()),
        visibility: document.visibilityState,
        focus: document.hasFocus(),
        online: navigator.onLine,
        controller: sw?.controller ? sw.controller.state : 'none',
        registration: reg ? `active ${st(reg.active)}, waiting ${st(reg.waiting)}, installing ${st(reg.installing)}` : 'none',
        // The workspace's own boundary (WorkspaceBoundary): still loading its code, or saying it could not.
        workspace: (() => {
          const said = document.querySelector('main [role="alert"]')?.textContent?.trim();
          if (said) return `says: ${said.slice(0, 120)}`;
          const loading = document.querySelector('[data-loading]');
          return loading ? `still loading its code (${loading.getAttribute('data-loading')})` : 'shown';
        })(),
        frame: iframe
          ? {
              src: iframe.getAttribute('src') ?? '',
              address: (() => {
                try {
                  return w?.location.href ?? '';
                } catch {
                  return 'not readable';
                }
              })(),
              readyState: doc ? doc.readyState : 'none',
              scripts: doc ? doc.scripts.length : 0,
              bootRan: has('__tamiasBoot'),
              assetFailures: (() => {
                try {
                  return ((w?.__tamiasAssetFailures as unknown[] | undefined) ?? []).length;
                } catch {
                  return 0;
                }
              })(),
              globals: ['services', 'commandsManager', 'cornerstone', 'cornerstoneTools'].filter(has),
              visible: iframe.getBoundingClientRect().width > 0,
            }
          : null,
        pageFiles: entries(document),
        frameFiles: entries(doc),
      };
    })
    .catch((e: Error) => ({ error: cut(e.message.split('\n')[0] ?? '') }));
  if ('error' in state) out.push(`The page's state could not be read: ${state.error}`);
  else {
    out.push(
      `The page: ${(state.pageAgeMs / 1000).toFixed(1)} s old, ${state.visibility}, ${state.focus ? 'focused' : 'not focused'}, ${state.online ? 'online' : 'offline'}; ` +
        `service worker: controller ${state.controller}, registration ${state.registration}; workspace ${state.workspace}`
    );
    const f = state.frame;
    out.push(
      f
        ? `The viewer frame: src ${safePath(new URL(f.src || 'about:blank', 'http://127.0.0.1').href)}, at ${safePath(f.address)}, document ${f.readyState}, ${f.scripts} scripts, ` +
            `boot script ${f.bootRan ? 'ran' : 'did not run'}, ${f.assetFailures} of its files failed, globals ${f.globals.join(', ') || 'none'}, ${f.visible ? 'laid out' : 'not laid out'}`
        : 'The viewer frame: not in the page'
    );
    const files = (label: string, list: { name: string; ms: number; worker: boolean; status: number }[]) => {
      const slow = [...list].sort((a, b) => b.ms - a.ms).slice(0, 8);
      out.push(
        `${label}: ${list.length} files loaded, ${list.filter((e) => e.worker).length} through the service worker; the slowest: ` +
          (slow.map((e) => `${safePath(e.name)} ${e.ms} ms${e.status && e.status !== 200 ? ` (HTTP ${e.status})` : ''}`).join(', ') || 'none')
      );
    };
    files("The page's files", state.pageFiles);
    files("The viewer document's files", state.frameFiles);
  }
  if (!r) {
    out.push('(no recording: recordViewerStart was not called on this page)');
    return out.join('\n');
  }
  const now = Date.now();
  out.push(`Since the recording began (${((now - r.t0) / 1000).toFixed(1)} s ago):`);
  out.push(
    `  finished requests: ${
      Object.entries(r.finished)
        .map(([k, n]) => `${n} ${k}`)
        .join('; ') || 'none'
    }`
  );
  const pending = [...r.pending.values()].sort((a, b) => a.at - b.at);
  out.push(`  requests never finished: ${pending.length}`);
  for (const p of pending.slice(0, 30)) out.push(`    ${((now - p.at) / 1000).toFixed(1)} s: ${p.type} ${p.path} (${p.frame})`);
  if (r.dropped) out.push(`  (${r.dropped} earlier events dropped)`);
  out.push(...r.events.map((e) => `  ${e}`));
  return out.join('\n');
}

/** Attach the report to the running test, and print it, as "viewer start". */
export async function attachViewerStartReport(page: Page, why: string): Promise<void> {
  const report = `${why}\n${await viewerStartReport(page)}`;
  console.log(report);
  try {
    await test.info().attach('viewer start', { body: report, contentType: 'text/plain' });
  } catch {
    /* not inside a test */
  }
}
