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

  test('a viewer still downloading on a slow link is not reloaded, however long the download takes', async ({ page }) => {
    test.setTimeout(180_000);
    // The viewer's 18 MB bundle arrives slowly: far longer than the bound.
    let arrive: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    await page.route(/\/ohif\/app\.bundle\.[\w]+\.js$/, async (route) => {
      await arrived;
      await route.continue();
    });
    const v = await radiology(page, (route) => route.continue());
    await expect.poll(v.documents).toBe(1);
    await page.waitForTimeout(4 * BOUND_MS);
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

