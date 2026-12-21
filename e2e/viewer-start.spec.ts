import { expect, test, type Page, type Route } from '@playwright/test';
import { dropFiles, example, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Issue #190: when the viewer document does not start, Review › Radiology
 * showed "Starting viewer…" for good. Now the start has a bound: the frame is
 * reloaded once on its own, and when that start fails too the viewer says it
 * did not start, with "Try again" (focused). A study asked for meanwhile is
 * not lost: it opens once a retry starts the viewer.
 *
 * The condition is forced, not waited for: the viewer document is held back
 * by the test. The bound (45 s, src/lib/ohif/viewer-start.ts) is shortened to
 * BOUND_MS through the page's test hook (OhifViewer, testStartBound). The
 * page's clock is not faked: under a fake clock the viewer's own document
 * left the CT on its last slice now and then (image ink 322 instead of
 * thousands), with 2 workers.
 */

const BOUND_MS = 4_000;
const isViewerDocument = (url: URL) => url.pathname === '/ohif/' || url.pathname === '/ohif/index.html';

const topBar = (page: Page) => page.getByRole('status', { name: 'Study' });
const didNotStart = (page: Page) => page.getByText('The viewer did not start');

async function radiology(
  page: Page,
  onDocument: (route: Route, n: number) => Promise<void> | void,
  path = '/#/radiology'
) {
  let n = 0;
  await page.route(
    (url) => isViewerDocument(url),
    (route) => {
      if (route.request().resourceType() !== 'document') return route.continue();
      return onDocument(route, ++n);
    }
  );
  await page.addInitScript((ms) => {
    (window as unknown as { __tamiasViewerStartMs: number }).__tamiasViewerStartMs = ms;
  }, BOUND_MS);
  await page.goto(path);
  return { documents: () => n };
}

test.describe('viewer start (#190)', () => {
  test.use({ serviceWorkers: 'block' });

  test('a viewer that never loads: one automatic reload, then "did not start" and Try again; the study asked for opens after the retry', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    let hold = true;
    const held: Route[] = [];
    const v = await radiology(page, (route) => {
      if (hold) held.push(route); // never answered: the document never loads
      else return route.continue();
    });
    await expect(topBar(page)).toContainText('Starting viewer…');
    await expect.poll(v.documents).toBe(1);

    // A study is asked for while the viewer starts.
    await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);

    // The bound passes: the frame is reloaded once, on its own, and the message is not there yet.
    await expect.poll(v.documents, { timeout: 30_000 }).toBe(2);
    await expect(didNotStart(page)).toHaveCount(0);

    // The second start fails too: the viewer says so, and the top bar stops saying "Starting viewer…".
    await expect(didNotStart(page)).toBeVisible({ timeout: 30_000 });
    await expect(topBar(page)).toContainText('Viewer did not start');
    await expect(topBar(page)).not.toContainText('Starting viewer…');
    const tryAgain = page.getByRole('button', { name: 'Try again' });
    await expect(tryAgain).toBeFocused();

    // No loop: nothing restarts on its own any more.
    await page.waitForTimeout(3 * BOUND_MS);
    expect(v.documents()).toBe(2);
    await expect(tryAgain).toBeVisible();

    // The person tries again (keyboard) and the viewer starts: the study asked for opens.
    hold = false;
    await page.keyboard.press('Enter');
    await expect.poll(v.documents).toBe(3);
    await expect(topBar(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(topBar(page)).toContainText('256 × 242 × 154');
    await expect(didNotStart(page)).toHaveCount(0);
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    for (const r of held) await r.abort().catch(() => undefined);
  });

  test('a viewer document that loads but never reports, and starts after the automatic reload: no message', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const v = await radiology(page, (route, n) => {
      // The first document loads, but its boot script and the viewer never run.
      if (n === 1) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>held</title>' });
      return route.continue();
    });
    await expect(topBar(page)).toContainText('Starting viewer…');
    await expect.poll(v.documents, { timeout: 30_000 }).toBe(2);
    await waitForViewer(page);
    await expect(didNotStart(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  });

  test('a viewer document still downloading its bundle on a slow link is not reloaded, even past the window for a stalled part', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    // A part loaded on demand that brings nothing for PART_QUIET_MS counts as stalled (#237); the
    // document's own bundle (2.7 MB, one file) gets its own 5 minutes. Hold it well past both the
    // no-progress bound and the part's window.
    const PART_QUIET_MS = 2 * BOUND_MS;
    await page.addInitScript((partQuietMs) => {
      (window as unknown as { __tamiasViewerStartBounds: unknown }).__tamiasViewerStartBounds = { partQuietMs };
    }, PART_QUIET_MS);
    let arrive: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    let asked = false;
    await page.route(/\/ohif\/app\.bundle\.[\w]+\.js$/, async (route) => {
      asked = true;
      await arrived;
      await route.continue();
    });
    const v = await radiology(page, (route) => route.continue());
    await expect.poll(v.documents).toBe(1);
    await expect.poll(() => asked).toBe(true);
    await page.waitForTimeout(3 * PART_QUIET_MS);
    expect(v.documents()).toBe(1);
    await expect(didNotStart(page)).toHaveCount(0);
    await expect(topBar(page)).toContainText('Starting viewer…');
    arrive();
    await waitForViewer(page);
    expect(v.documents()).toBe(1);
  });

  test('a start that fails while another view is open does not take the focus', async ({ page }) => {
    test.setTimeout(180_000);
    const v = await radiology(page, () => undefined /* never answered */, '/#/settings/storage');
    const field = page.getByRole('button', { name: 'Search or run a command' });
    await field.focus();
    await expect.poll(v.documents, { timeout: 30_000 }).toBe(2);
    // Past the second bound: the viewer did not start, in the background.
    await page.waitForTimeout(2 * BOUND_MS);
    await expect(field).toBeFocused();
    // Back in Radiology the viewer says so.
    await page.goto('/#/radiology');
    await expect(didNotStart(page)).toBeVisible();
  });

  test('on a narrow screen the message and Try again are on screen, focused and can be pressed', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const v = await radiology(page, () => undefined /* never answered */);
    await expect.poll(v.documents, { timeout: 30_000 }).toBe(2);
    // The side panel opens over the viewer in a narrow window; it gives way to the message.
    const title = didNotStart(page);
    const tryAgain = page.getByRole('button', { name: 'Try again' });
    await expect(title).toBeInViewport({ ratio: 1, timeout: 30_000 });
    await expect(tryAgain).toBeInViewport({ ratio: 1 });
    await expect(tryAgain).toBeFocused();
    // Nothing lies over the button: a real click reaches it.
    await tryAgain.click({ trial: true, timeout: 5_000 });
  });

  test('a part of the viewer loaded on demand that is still arriving is not reloaded either', async ({ page }) => {
    test.setTimeout(180_000);
    // The parts OHIF loads once its document has loaded (webpack chunks), held far past the bound.
    let arrive: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    let held = 0;
    await page.route(/\/ohif\/(?!app\.bundle\.)[\w-]+\.bundle\.\w+\.js$/, async (route) => {
      held++;
      await arrived;
      await route.continue();
    });
    const v = await radiology(page, (route) => route.continue());
    await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(4 * BOUND_MS);
    expect(v.documents()).toBe(1);
    await expect(didNotStart(page)).toHaveCount(0);
    arrive();
    await waitForViewer(page);
    expect(v.documents()).toBe(1);
  });

  test('Try again does not take the focus from a field the person is typing in', async ({ page }) => {
    test.setTimeout(180_000);
    const v = await radiology(page, () => undefined /* never answered */);
    await expect(topBar(page)).toContainText('Starting viewer…');
    // The command palette is open, its field has the focus, when the start fails.
    await page.getByRole('button', { name: 'Search or run a command' }).click();
    const field = page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first();
    await expect(field).toBeFocused();
    await expect.poll(v.documents, { timeout: 30_000 }).toBe(2);
    await expect(topBar(page)).toContainText('Viewer did not start', { timeout: 30_000 });
    await page.waitForTimeout(500);
    await expect(field).toBeFocused();
  });

  test('on a narrow screen the side panel gives way once; opened again by the reader, it stays open', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const v = await radiology(page, () => undefined /* never answered */);
    await expect.poll(v.documents, { timeout: 30_000 }).toBe(2);
    const panel = page.getByRole('complementary', { name: 'Radiology panel' });
    await expect(didNotStart(page)).toBeInViewport({ ratio: 1, timeout: 30_000 });
    await expect(panel).toBeHidden();
    // The reader opens the panel again (the rail's Review button): it stays open.
    await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Review' }).click();
    await expect(panel).toBeVisible();
    await page.waitForTimeout(2 * BOUND_MS);
    await expect(panel).toBeVisible();
  });
});


/**
 * Issue #237: in CI a page opened fresh in a used browser context (the
 * earlier page closed) stayed on "Starting viewer…" for 90 s, without the
 * message. A part of the viewer whose request never answers was taken as
 * "still downloading" for up to 5 minutes, each time. Here that part is held
 * in such a page, on a slowed CPU, with and without the service worker: the
 * start reloads once and then says it did not start, within the start's
 * deadline (shortened, as the other bounds are). The watchdog's decisions are
 * printed in the test output.
 */
const LATE_BOUNDS = { partQuietMs: 8_000, attemptCapMs: 20_000, deadlineMs: 30_000 };
const isLazyPart = (url: URL) => /^\/ohif\/(?!app\.bundle\.)[\w-]+\.bundle\.\w+\.js$/.test(url.pathname);

for (const serviceWorkers of ['block', 'allow'] as const) {
  test.describe(`viewer start in a fresh page of a used context, service worker ${serviceWorkers === 'allow' ? 'on' : 'off'} (#237)`, () => {
    test.use({ serviceWorkers });

    test('a part of the viewer that never arrives: reloaded once, then "did not start" and Try again within the deadline', async ({
      page,
    }) => {
      test.setTimeout(240_000);
      // A long first page in this context: the viewer starts and is used.
      await page.goto('/#/radiology');
      await waitForViewer(page);
      // With the service worker: it has not kept the parts (as before its first full visit), so it asks the network.
      if (serviceWorkers === 'allow')
        await page.evaluate(async () => {
          for (const name of await caches.keys()) if (name.startsWith('ohif-')) await caches.delete(name);
        });
      const context = page.context();
      await page.close();

      const fresh = await context.newPage();
      const decisions: string[] = [];
      fresh.on('console', (m) => {
        const text = m.text();
        if (!text.startsWith('[TAMIAS] viewer start:')) return;
        decisions.push(text);
        console.log(`fresh page (${serviceWorkers}): ${text}`);
      });
      // A busy machine.
      const cdp = await context.newCDPSession(fresh);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
      // The parts the viewer loads on demand never answer, the service worker's requests included.
      let hold = true;
      const held: Route[] = [];
      await context.route(
        (url) => isLazyPart(url),
        (route) => {
          if (hold) held.push(route);
          else return route.continue();
        }
      );
      await fresh.addInitScript(
        ({ ms, bounds }) => {
          const w = window as unknown as { __tamiasViewerStartMs: number; __tamiasViewerStartBounds: unknown };
          w.__tamiasViewerStartMs = ms;
          w.__tamiasViewerStartBounds = bounds;
        },
        { ms: BOUND_MS, bounds: LATE_BOUNDS }
      );
      const t0 = Date.now();
      await fresh.goto('/#/radiology');
      await expect(topBar(fresh)).toContainText('Starting viewer…');
      await expect.poll(() => held.length, { timeout: 30_000 }).toBeGreaterThan(0);

      // Not "still downloading" for ever: reloaded once, then the message, within the deadline.
      await expect(didNotStart(fresh)).toBeVisible({ timeout: LATE_BOUNDS.deadlineMs + 15_000 });
      const took = Date.now() - t0;
      console.log(`fresh page (${serviceWorkers}): "did not start" after ${(took / 1000).toFixed(1)} s`);
      expect(took).toBeLessThan(LATE_BOUNDS.deadlineMs + 15_000);
      await expect(topBar(fresh)).toContainText('Viewer did not start');
      const tryAgain = fresh.getByRole('button', { name: 'Try again' });
      await expect(tryAgain).toBeFocused();
      const said = decisions.map((d) => d.replace(/^\[TAMIAS\] viewer start: ([a-z ]+) \(.*$/, '$1'));
      expect(said).toContain('download stalled');
      expect(said.filter((d) => d === 'reloaded')).toHaveLength(1);
      expect(said.at(-1)).toBe('did not start');
      expect(decisions.at(-1)).toContain('document 2');

      // The parts arrive again for a new document; the person tries again and the viewer starts.
      hold = false;
      await tryAgain.click();
      for (const r of held) await r.abort().catch(() => undefined);
      await waitForViewer(fresh);
      await expect(didNotStart(fresh)).toHaveCount(0);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    });
  });
}
