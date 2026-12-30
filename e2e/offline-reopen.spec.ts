import { expect, test, type Page } from '@playwright/test';
import { dropFiles, example, openCtAvm, waitForViewer } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';

/**
 * Issue 124: a study opened again offline, after the viewer was used online,
 * restarts the viewer. Under load the new viewer document can take well over
 * 8 s to start, and the shell said "Connect once to download the viewer…"
 * though every file it used was cached. Only real evidence (a viewer file that
 * failed to load, the browser's error page) may say the viewer cannot start;
 * a viewer whose files really are gone must still be reported quickly.
 *
 * Real image: examples/CT_AVM.nii.gz. The CPU is slowed through CDP, as on a
 * busy CI runner; E2E_REOPENS and E2E_REOPEN_THROTTLE change the load.
 */

const CONNECT_ONCE = 'Connect once to download the viewer and model runtime, then this works offline.';
const REOPENS = Number(process.env.E2E_REOPENS ?? 4);
const THROTTLE = Number(process.env.E2E_REOPEN_THROTTLE ?? 6);

const viewerFrame = 'iframe[title="OHIF viewer"]';

/** The service worker has installed (precache done) and controls the page. */
async function serviceWorkerInControl(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), {
      timeout: 60_000,
    })
    .toBe(true);
}

/** Online, with the service worker in control: open the CT once, so the viewer files it uses are cached. */
async function useViewerOnline(page: Page): Promise<void> {
  page.on('dialog', (d) => void d.accept().catch(() => undefined));
  // The app's own question (Close the open study?) is answered yes too (#234).
  await answerQuestions(page);
  await page.goto('/#/review/radiology/open');
  await serviceWorkerInControl(page);
  // A return visit: the viewer loads with the service worker in control.
  await page.reload();
  await waitForViewer(page);
  await openCtAvm(page);
}

/** Mark the viewer document on screen, so the next one is not taken for it. */
async function markDocument(page: Page): Promise<void> {
  await page.evaluate((sel) => {
    const w = document.querySelector<HTMLIFrameElement>(sel)!.contentWindow as unknown as Record<string, unknown>;
    w.__before = true;
  }, viewerFrame);
}

/** What the reopen came to: the CT shown in a new viewer document, or "connect once". */
async function outcome(page: Page, timeoutMs: number): Promise<'shown' | 'connect-once' | 'timeout'> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const state = await page.evaluate(
      ({ sel, msg }) => {
        let shown = false;
        try {
          const w = document.querySelector<HTMLIFrameElement>(sel)!.contentWindow as unknown as {
            __before?: boolean;
            services?: { displaySetService: { getActiveDisplaySets(): Array<{ Modality?: string }> } };
          };
          shown = !w.__before && !!w.services?.displaySetService.getActiveDisplaySets().some((d) => d.Modality === 'CT');
        } catch {
          /* the browser's error page */
        }
        const text = document.body.innerText;
        return { shown, connectOnce: text.includes(msg) || text.includes('Viewer not available offline yet') };
      },
      { sel: viewerFrame, msg: CONNECT_ONCE },
    );
    if (state.connectOnce) return 'connect-once';
    if (state.shown) return 'shown';
    await page.waitForTimeout(100);
  }
  return 'timeout';
}

test.describe('offline, after the viewer was used online', () => {
  test.setTimeout(600_000);

  test('a study opened again and again offline, on a slow CPU, opens every time', async ({ page, context }) => {
    await useViewerOnline(page);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    await context.setOffline(true);
    const results: string[] = [];
    try {
      for (let i = 1; i <= REOPENS; i++) {
        await markDocument(page);
        const t0 = Date.now();
        await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
        const got = await outcome(page, 180_000);
        console.log(`reopen ${i}: ${got} after ${Date.now() - t0} ms`);
        results.push(got);
        if (got !== 'shown') break;
      }
    } finally {
      await context.setOffline(false);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => undefined);
    }
    expect(results).toEqual(Array(REOPENS).fill('shown'));
  });

  test('a viewer whose files are gone from the cache says "connect once" within seconds', async ({ page, context }) => {
    await useViewerOnline(page);
    await context.setOffline(true);
    try {
      // The viewer's scripts are gone: its next document cannot start.
      const deleted = await page.evaluate(async () => {
        let n = 0;
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const req of await cache.keys()) {
            const path = new URL(req.url).pathname;
            if (path.startsWith('/ohif/') && path.endsWith('.js') && (await cache.delete(req))) n++;
          }
        }
        return n;
      });
      expect(deleted).toBeGreaterThan(0);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.clearBrowserCache');
      await page.evaluate((sel) => {
        const w = window as unknown as { __loads: number[] };
        w.__loads = [];
        document.querySelector<HTMLIFrameElement>(sel)!.addEventListener('load', () => w.__loads.push(Date.now()));
      }, viewerFrame);
      await markDocument(page);
      await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
      expect(await outcome(page, 60_000)).toBe('connect-once');
      const said = Date.now();
      // Counted from the new viewer document's load: the CT's conversion before it is not the viewer's start.
      const loads = await page.evaluate(() => (window as unknown as { __loads: number[] }).__loads);
      expect(loads.length).toBeGreaterThan(0);
      console.log(`connect once ${said - loads[0]!} ms after the new viewer document loaded`);
      expect(said - loads[0]!).toBeLessThan(10_000);
      await expect(page.getByText(CONNECT_ONCE).first()).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });
});
