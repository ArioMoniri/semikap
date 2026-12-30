import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Reload and close with work on screen (issue #152). The browser asks first
 * only while there is something a reload would lose: brush strokes or a model
 * result not exported yet. With nothing drawn, or once it is exported, it
 * does not ask. A recent file of one's own says why it has to be chosen again.
 *
 * Real images only: the example H&E section (CPTAC-COAD, IDC, CC BY 4.0) and
 * the example CT that comes with the app.
 */

test.use({ serviceWorkers: 'block' });

const SLIDE = 'colon_he_cptac_coad.jpg';
const OWN = 'my-section.jpg';
/** How Recent files lists that slide (#262): its format and size, not its name. */
const OWN_RECENT = 'JPEG slide (2,560 × 1,024 px)';

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

/**
 * Answers the browser's "Leave site?" question: `stay` keeps the page.
 * Returns the questions asked so far.
 */
function answerLeave(page: Page): { asked: string[]; stay: boolean } {
  const state = { asked: [] as string[], stay: false };
  page.on('dialog', (d) => {
    state.asked.push(d.type());
    void (state.stay ? d.dismiss() : d.accept());
  });
  return state;
}

/** Ask the page to reload, as F5 would, and give it a moment to answer or go. */
async function pressReload(page: Page): Promise<void> {
  await page.evaluate(() => setTimeout(() => window.location.reload(), 0));
  await page.waitForTimeout(1500);
}

async function noFilePickerApi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
}

async function openOwnSlide(page: Page): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (
    await chooser
  ).setFiles({
    name: OWN,
    buffer: readFileSync(`examples/pathology/${SLIDE}`),
    mimeType: 'image/jpeg',
  });
  await expect(slideMeta(page)).toContainText(OWN);
}

async function paintedPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! !== 0) n++;
    return n;
  });
}

async function paintStroke(page: Page): Promise<void> {
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.getByRole('button', { name: 'Brush', exact: true }).click();
  await page.mouse.move(cx - 40, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 40, cy, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();
  await expect.poll(() => paintedPixels(page)).toBeGreaterThan(100);
}

test('a slide: no question with nothing drawn; asked with strokes; not once they are exported', async ({
  page,
}) => {
  await noFilePickerApi(page);
  const leave = answerLeave(page);
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();

  // Nothing drawn: the reload goes ahead with no question.
  await openOwnSlide(page);
  await pressReload(page);
  expect(leave.asked).toEqual([]);
  await expect(slideMeta(page)).toHaveCount(0);

  // Strokes not exported: the browser asks; staying keeps the slide and the strokes.
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await openOwnSlide(page);
  await paintStroke(page);
  leave.stay = true;
  await pressReload(page);
  expect(leave.asked).toEqual(['beforeunload']);
  await expect(slideMeta(page)).toContainText(OWN);
  expect(await paintedPixels(page)).toBeGreaterThan(100);

  // Exported: no question again until something changes.
  await panel(page).getByRole('tab', { name: 'Export' }).click();
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByRole('button', { name: /Brush mask and measurement/ }).click();
  await expect.poll(() => downloads).toBe(2);
  leave.stay = false;
  await pressReload(page);
  expect(leave.asked).toEqual(['beforeunload']);
  await expect(slideMeta(page)).toHaveCount(0);
});

test('a CT with a model result: asked until its mask is saved', async ({ page }) => {
  test.setTimeout(240_000);
  await noFilePickerApi(page);
  const leave = answerLeave(page);
  await page.goto('/');
  const home = page.getByRole('main', { name: 'Home' });
  await home.getByTestId('home-example-ct').click();
  const run = page.getByRole('button', { name: 'Run the example model' });
  await expect(run).toBeFocused({ timeout: 60_000 });
  await run.click();
  await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({
    timeout: 60_000,
  });
  const exportPanel = page.getByRole('tabpanel', { name: 'Export' });
  await expect(exportPanel.getByRole('table').locator('tbody tr')).not.toHaveCount(0, {
    timeout: 60_000,
  });

  leave.stay = true;
  await pressReload(page);
  expect(leave.asked).toEqual(['beforeunload']);
  await expect(exportPanel).toBeVisible();

  const download = page.waitForEvent('download');
  await exportPanel.getByRole('button', { name: 'Save NIfTI (.nii.gz)' }).click();
  await download;
  leave.stay = false;
  await pressReload(page);
  expect(leave.asked).toEqual(['beforeunload']);
});

test("Home: a recent file of one's own says it has to be chosen again, and opens its picker", async ({
  page,
}) => {
  await noFilePickerApi(page);
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await openOwnSlide(page);
  await page.goto('/#/home');
  await page.reload();
  const recent = page
    .getByRole('main', { name: 'Home' })
    .getByRole('region', { name: 'Continue where you left off' });
  // Listed by format and size: a slide's file name is kept on screen only while it is open (#262).
  await expect(recent).not.toContainText(OWN);
  await recent.getByRole('button', { name: OWN_RECENT, exact: true }).click();
  await expect(
    page.getByText(`The browser no longer has access to this ${OWN_RECENT}. Choose it again to open it.`)
  ).toBeVisible();
  await expect(page.getByText(OWN)).toHaveCount(0);
  await expect(page.locator('[data-reopen="pathology-slide"]')).toBeFocused();
});
