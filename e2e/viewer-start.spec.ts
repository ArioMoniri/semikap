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
 * by the test, and the page's clock is moved on instead of waiting out the
 * bound (src/lib/ohif/viewer-start.ts, VIEWER_START_ATTEMPT_MS: 45 s).
 */

const ATTEMPT_MS = 45_000;
const isViewerDocument = (url: URL) => url.pathname === '/ohif/' || url.pathname === '/ohif/index.html';

const topBar = (page: Page) => page.getByRole('status', { name: 'Study' });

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
  await page.clock.install();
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

    // The bound passes: the frame is reloaded once, on its own.
    await page.clock.runFor(ATTEMPT_MS + 1_000);
    await expect.poll(v.documents, { timeout: 10_000 }).toBe(2);
    await expect(page.getByText('The viewer did not start')).toHaveCount(0);

    // The second start fails too: the viewer says so, and the top bar stops saying "Starting viewer…".
    await page.clock.runFor(ATTEMPT_MS + 1_000);
    await expect(page.getByText('The viewer did not start')).toBeVisible({ timeout: 10_000 });
    await expect(topBar(page)).toContainText('Viewer did not start');
    await expect(topBar(page)).not.toContainText('Starting viewer…');
    const tryAgain = page.getByRole('button', { name: 'Try again' });
    await expect(tryAgain).toBeFocused();

    // No loop: nothing restarts on its own any more.
    await page.clock.runFor(5 * 60_000);
    await page.waitForTimeout(1_000);
    expect(v.documents()).toBe(2);
    await expect(tryAgain).toBeVisible();

    // The person tries again (keyboard) and the viewer starts: the study asked for opens.
    hold = false;
    await page.keyboard.press('Enter');
    await expect.poll(v.documents).toBe(3);
    await expect(topBar(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(topBar(page)).toContainText('256 × 242 × 154');
    await expect(page.getByText('The viewer did not start')).toHaveCount(0);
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
    await page.clock.runFor(ATTEMPT_MS + 1_000);
    await expect.poll(v.documents, { timeout: 10_000 }).toBe(2);
    await waitForViewer(page);
    await expect(page.getByText('The viewer did not start')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  });

  test('a viewer still downloading on a slow link is not reloaded, however long the download takes', async ({ page }) => {
    test.setTimeout(180_000);
    // The viewer's 18 MB bundle arrives slowly.
    let arrive: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    await page.route(/\/ohif\/app\.bundle\.[\w]+\.js$/, async (route) => {
      await arrived;
      await route.continue();
    });
    const v = await radiology(page, (route) => route.continue());
    await expect.poll(v.documents).toBe(1);
    await page.clock.runFor(3 * 60_000);
    expect(v.documents()).toBe(1);
    await expect(page.getByText('The viewer did not start')).toHaveCount(0);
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
    await page.clock.runFor(ATTEMPT_MS + 1_000);
    await expect.poll(v.documents, { timeout: 10_000 }).toBe(2);
    await page.clock.runFor(ATTEMPT_MS + 1_000);
    // The viewer did not start, in the background: the person's focus stays where it was.
    await expect(topBar(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(field).toBeFocused();
    // Back in Radiology the viewer says so.
    await page.goto('/#/radiology');
    await expect(page.getByText('The viewer did not start')).toBeVisible();
  });

  test('on a narrow screen the message and Try again are on screen and can be pressed', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const v = await radiology(page, () => undefined /* never answered */);
    await page.clock.runFor(ATTEMPT_MS + 1_000);
    await expect.poll(v.documents, { timeout: 10_000 }).toBe(2);
    await page.clock.runFor(ATTEMPT_MS + 1_000);
    const title = page.getByText('The viewer did not start');
    const tryAgain = page.getByRole('button', { name: 'Try again' });
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(tryAgain).toBeInViewport({ ratio: 1 });
    // Nothing lies over the button: a real click reaches it.
    await tryAgain.click({ trial: true, timeout: 5_000 });
  });
});

