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

/**
 * Watches the page's viewer requests while `on()`; `at(step)` names the step
 * the next requests belong to. Requests the service worker itself makes are
 * not counted: offline its revalidations fail by design.
 */
export function watchViewerRequests(context: BrowserContext) {
  let step = '';
  let on = false;
  const notes: string[] = [];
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
    if (notes.length < 60)
      notes.push(`[${step}] ${what} ${r.resourceType()} ${pathOnly(r.url())} (${frameOf(r)})`);
  };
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
    },
    at(name: string) {
      step = name;
    },
    stop() {
      on = false;
    },
    notes: () => [...notes],
  };
}
