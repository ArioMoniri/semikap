import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import {
  addModelInReview,
  dropFiles,
  example,
  ohifFrame,
  viewportInk,
  waitForViewer,
} from './fixtures/ohif';
import { noteOnScreen, recordLayout, settledPanels } from './fixtures/layout';

/**
 * Issue #158: Review at 125 and 150 % display scaling, with a model result
 * on screen. A 1440 px laptop at 125 % is a 1152 x 720 window, at 150 % a
 * 960 x 600 one. Whatever is open, the image keeps at least 480 px: the
 * side panel and Details give way or open over the viewer instead of
 * squeezing it, and the viewer's segmentation panel keeps its width. The viewer's toolbar buttons never lie on top of each other
 * and its layout button can be clicked.
 *
 * Real study: examples/real/chest_ct.nii.gz (examples/real/SOURCES.json);
 * model result: examples/threshold_seg.onnx, which labels its bright voxels.
 */

test.use({ serviceWorkers: 'block' });

const SIZES = [
  { width: 911, height: 512 },
  { width: 960, height: 600 },
  { width: 1152, height: 720 },
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1536, height: 864 },
  { width: 1920, height: 1080 },
];
const SHOTS = process.env.REVIEW_SCALING_SHOTS;

const sidePanel = (page: Page) => page.getByRole('complementary', { name: 'Radiology panel' });
const details = (page: Page) => page.getByRole('complementary', { name: 'Details' });
const detailsButton = (page: Page) => page.getByRole('button', { name: /^(Show|Hide) details$/ });
const reviewButton = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Workspaces' })
    .getByRole('button', { name: 'Review', exact: true });

const frames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

interface Box {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The viewer's toolbar buttons (innermost ones: a split button's halves, not the pair), in frame px. */
async function toolbarButtons(frame: Frame): Promise<{ buttons: Box[]; frameWidth: number }> {
  return frame.evaluate(() => {
    const bar =
      document.querySelector('[data-cy="return-to-work-list"]')?.closest('.relative') ?? null;
    const all = Array.from(
      bar?.querySelectorAll('button, [role="button"], [data-cy$="-btn"]') ?? []
    );
    const buttons = all
      .filter((el) => !all.some((o) => o !== el && el.contains(o)))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          name: el.getAttribute('data-cy') ?? el.getAttribute('aria-label') ?? el.textContent ?? '',
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        };
      })
      .filter((b) => b.width > 0 && b.height > 0);
    return { buttons, frameWidth: window.innerWidth };
  });
}

/** Pairs of buttons that lie on top of each other (more than one px of overlap each way). */
function overlaps(buttons: Box[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < buttons.length; i++)
    for (let j = i + 1; j < buttons.length; j++) {
      const a = buttons[i]!;
      const b = buttons[j]!;
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (w > 1 && h > 1) out.push(`${a.name} / ${b.name}`);
    }
  return out;
}

async function openChestCtWithResult(page: Page): Promise<Frame> {
  const file = {
    name: 'chest_ct.nii.gz',
    base64: readFileSync('examples/real/chest_ct.nii.gz').toString('base64'),
  };
  await dropFiles(page.getByTestId('image-dropzone'), [file]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', {
    timeout: 120_000,
  });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [
    example('threshold_seg.onnx'),
    {
      name: 'threshold_seg.json',
      base64: Buffer.from(JSON.stringify(manifest)).toString('base64'),
    },
  ]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  // The result is listed in the viewer's own segmentation panel, which opens for it.
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
  // A model name cut short in the narrow Run panel is whole in its tooltip (#157, F-26).
  await expect(page.getByTestId('run-picker-model').first()).toHaveAttribute('title', new RegExp(`^${manifest.name} `));
  return frame;
}

for (const theme of ['dark', 'light'] as const) {
  test(`Review at 125-150 % scaling with a model result keeps the image wide and the toolbar apart (${theme})`, async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
    });
    await context.addInitScript((t) => localStorage.setItem('tamias-theme', t), theme);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    const frame = await openChestCtWithResult(page);

    for (const size of SIZES) {
      await page.setViewportSize(size);
      await frames(page);
      const least = 480;
      // Every combination the reader can ask for: side panel and Details each on and off.
      for (const [panel, info] of [
        [true, true],
        [true, false],
        [false, true],
        [false, false],
      ] as const) {
        const where = `${size.width}x${size.height}, ${panel ? 'side panel' : 'no side panel'}, ${info ? 'Details' : 'no Details'} (${theme})`;
        if ((await sidePanel(page).isVisible()) !== panel) await reviewButton(page).click();
        // What the shell closes to make room is closed by the second frame.
        await frames(page);
        if ((await details(page).isVisible()) !== info) await detailsButton(page).click();
        await frames(page);
        // Asked for last, Details is open; the side panel may have given way to it.
        if (info) await expect(details(page), where).toBeVisible();
        else await expect(details(page), where).toBeHidden();
        const cols = await settledPanels(frame);
        expect(cols.image, `${where}: image width`).toBeGreaterThanOrEqual(least);
        // The viewer's segmentation panel keeps the width it opened at, however often the viewer was resized.
        expect(cols.right, `${where}: segmentation panel width`).toBeLessThanOrEqual(290);

        const { buttons, frameWidth } = await toolbarButtons(frame);
        expect(buttons.length, where).toBeGreaterThan(8);
        expect(overlaps(buttons), `${where}: toolbar buttons on top of each other`).toEqual([]);
        for (const b of buttons) {
          expect(b.x, `${where}: ${b.name} inside the viewer`).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width, `${where}: ${b.name} inside the viewer`).toBeLessThanOrEqual(
            frameWidth + 0.5
          );
        }
        // The layout button takes a click whenever no drawer lies over the viewer.
        if ((await page.getByTestId('drawer-scrim').count()) === 0) {
          await frame.locator('[data-cy="Layout"]').click({ trial: true, timeout: 5_000 });
          const hit = await frame.evaluate(() => {
            const b = document.querySelector('[data-cy="Layout"]')!.getBoundingClientRect();
            const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
            return !!at?.closest('[data-cy="Layout"]');
          });
          expect(hit, `${where}: layout button hit`).toBe(true);
        }
        if (SHOTS)
          await page.screenshot({
            path: `${SHOTS}/${theme}-${size.width}x${size.height}-${panel ? 'panel' : 'nopanel'}-${info ? 'details' : 'nodetails'}.png`,
          });
      }
    }
    // The picture is still there.
    await expect.poll(() => viewportInk(frame)).toBeGreaterThan(2000);
    expect(errors).toEqual([]);
    await context.close();
  });
}

/** Toolbar buttons with no name a screen reader can read. */
async function unnamedButtons(frame: Frame): Promise<string[]> {
  return frame.evaluate(() => {
    const bar = document.querySelector('[data-cy="return-to-work-list"]')?.closest('.relative') ?? null;
    return Array.from(bar?.querySelectorAll('button') ?? [])
      .filter((b) => b.getClientRects().length > 0)
      .filter((b) => {
        const by = b.getAttribute('aria-labelledby');
        const labelled = by ? by.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim()) : false;
        return !(b.getAttribute('aria-label')?.trim() || b.title?.trim() || b.textContent?.trim() || labelled);
      })
      .map((b) => {
        // The nearest named place: the button's own data-cy, else its group's.
        const own = b.getAttribute('data-cy');
        const group = b.parentElement?.closest('[data-cy]')?.getAttribute('data-cy');
        return [own, group].filter(Boolean).join(' in ') || b.outerHTML.slice(0, 80);
      });
  });
}

test('with no result and the side panel docked, the toolbar buttons stay apart and all have names', async ({ browser }) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const file = { name: 'chest_ct.nii.gz', base64: readFileSync('examples/real/chest_ct.nii.gz').toString('base64') };
  await dropFiles(page.getByTestId('image-dropzone'), [file]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  // The narrowest docked window (944 px: a 560 px viewer beside the side panel) up to where OHIF centres its bar.
  for (const size of [
    { width: 944, height: 600 },
    { width: 960, height: 600 },
    { width: 980, height: 640 },
    { width: 1000, height: 700 },
    { width: 1100, height: 750 },
    { width: 1200, height: 800 },
  ]) {
    await page.setViewportSize(size);
    await frames(page);
    if (!(await sidePanel(page).isVisible())) await reviewButton(page).click();
    await expect(sidePanel(page)).toBeVisible();
    await expect(page.locator('main[data-view="radiology"]')).toHaveAttribute('data-layout', 'docked');
    const cols = await settledPanels(frame);
    const where = `${size.width}x${size.height}, viewer ${cols.frame} px`;
    const { buttons, frameWidth } = await toolbarButtons(frame);
    expect(overlaps(buttons), `${where}: toolbar buttons on top of each other`).toEqual([]);
    for (const b of buttons) expect(b.x + b.width, `${where}: ${b.name} inside the viewer`).toBeLessThanOrEqual(frameWidth + 0.5);
    expect(await unnamedButtons(frame), `${where}: toolbar buttons without a name`).toEqual([]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/noresult-${size.width}x${size.height}.png` });
  }
  await context.close();
});

test('leaving Review and coming back keeps what was open beside a result (#158 review)', async ({ browser }) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ viewport: { width: 1152, height: 720 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await openChestCtWithResult(page);
  const radiologyShownNow = () => page.locator('main[data-view="radiology"]').evaluate((m) => getComputedStyle(m).visibility === 'visible');
  const away = async () => {
    await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Library', exact: true }).click();
    await expect.poll(radiologyShownNow).toBe(false);
    await page.waitForTimeout(500);
    await page.keyboard.press('Alt+Shift+1');
    await expect.poll(radiologyShownNow).toBe(true);
    await frames(page);
  };
  // 1152 x 720: Details open over the viewer, beside the docked side panel.
  if (!(await details(page).isVisible())) await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  const panelBefore = await sidePanel(page).isVisible();
  await away();
  await expect(details(page)).toBeVisible();
  expect(await sidePanel(page).isVisible()).toBe(panelBefore);
  await expect(page.getByTestId('layout-note')).toHaveText('');
  // 960 x 600: the side panel open as a drawer over the viewer.
  await detailsButton(page).click();
  await page.setViewportSize({ width: 960, height: 600 });
  await frames(page);
  if (!(await sidePanel(page).isVisible())) await reviewButton(page).click();
  await expect(sidePanel(page)).toBeVisible();
  await expect(page.getByTestId('drawer-scrim')).toHaveCount(1);
  await page.waitForTimeout(8500); // the earlier note has gone
  await away();
  await expect(sidePanel(page)).toBeVisible();
  await expect(page.getByTestId('layout-note')).toHaveText('');
  await context.close();
});

test('a result that closes the side panel says so on screen, and the panel comes back once there is room (#158 review)', async ({ browser }) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await expect(page.locator('main[data-view="radiology"]')).toHaveAttribute('data-layout', 'docked');
  // The run happens in the docked side panel; the result's segmentation panel leaves no room for it.
  await openChestCtWithResult(page);
  await expect(sidePanel(page)).toBeHidden();
  const said = 'Side panel closed to keep the image wide enough. Review in the rail opens it again.';
  // On screen, not only in the screen reader's live region (which is one pixel wide).
  const note = await noteOnScreen(page, said, 'aside[aria-label="Radiology panel"]');
  await expect.poll(note.width).toBeGreaterThan(100);
  // Room again: the panel the shell closed comes back by itself, and the note about it goes.
  await note.start();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(sidePanel(page)).toBeVisible();
  // At once, not when the note's own 10 s run out: within 2 s of the panel being back, in the
  // page's own time (a busy CI machine makes the test's calls to the page late, #222).
  await expect.poll(async () => (await note.times()).gone !== null, { timeout: 20_000 }).toBe(true);
  const { back, gone } = await note.times();
  expect(gone! - back!, `the note went ${gone} ms after the window got wider, the panel came back after ${back} ms`).toBeLessThan(2_000);
  await frames(page);
  expect((await note.times()).again).toBeNull();
  expect(await note.width()).toBeLessThan(2);
  await note.stop();

  // Closed by the shell, then the reader opens Details (over the viewer); more room again:
  // the reader's Details stays, the panel is not forced back over it (#158 re-review).
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(sidePanel(page)).toBeHidden();
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  await page.setViewportSize({ width: 1200, height: 800 });
  await frames(page);
  await page.waitForTimeout(500);
  await expect(details(page)).toBeVisible();
  await expect(page.getByTestId('layout-note')).not.toHaveText('Details closed to make room for the side panel. The Details button opens it again.');
  await detailsButton(page).click();
  await expect(details(page)).toBeHidden();

  // Closed by the shell, then opened and closed by the reader: it stays closed.
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(sidePanel(page)).toBeHidden();
  await reviewButton(page).click();
  await expect(sidePanel(page)).toBeVisible();
  await reviewButton(page).click();
  await expect(sidePanel(page)).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await frames(page);
  await page.waitForTimeout(500);
  await expect(sidePanel(page)).toBeHidden();
  await context.close();
});

test('Details closed for a result comes back once there is room, unless the reader touched it (#158 re-review)', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await openChestCtWithResult(page);
  // Details docked beside the result, the side panel closed.
  if (await sidePanel(page).isVisible()) await reviewButton(page).click();
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  await expect(page.getByTestId('drawer-scrim')).toHaveCount(0);
  const said = 'Details closed to keep the image wide enough. The Details button opens it again.';
  // Printed if the note stays (#222): a second close and reopen, or the note's own timer.
  const timeline = await recordLayout(page, said);
  // On screen, not only in the screen reader's live region (which is one pixel wide).
  const note = await noteOnScreen(page, said, 'aside[aria-label="Details"]');
  // 1152 x 720 (1440 at 125 %): docked, Details would squeeze the image beside the segmentation panel.
  await page.setViewportSize({ width: 1152, height: 720 });
  await expect(details(page)).toBeHidden();
  await expect.poll(note.width).toBeGreaterThan(100);
  // Room again: Details comes back, the note goes.
  try {
    await note.start();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(details(page)).toBeVisible();
    // At once, not when the note's own 10 s run out: within 2 s of Details being back, in the
    // page's own time (a busy CI machine makes the test's calls to the page late, #222).
    await expect.poll(async () => (await note.times()).gone !== null, { timeout: 20_000 }).toBe(true);
    const { back, gone } = await note.times();
    expect(gone! - back!, `the note went ${gone} ms after the window got wider, Details came back after ${back} ms`).toBeLessThan(2_000);
    // And it stays gone.
    await frames(page);
    expect((await note.times()).again).toBeNull();
    expect(await note.width()).toBeLessThan(2);
  } catch (e) {
    // A page already closed must not hide the assertion that failed.
    await page.waitForTimeout(11_000).catch(() => undefined);
    const text = await timeline.dump();
    console.log(`[review-scaling] layout timeline after the window got wider again (#222):\n${text}`);
    await testInfo.attach('layout-timeline.txt', { body: text, contentType: 'text/plain' });
    throw e;
  } finally {
    await timeline.stop();
    await note.stop();
  }
  // Closed by the shell again, then opened and closed by the reader: it stays closed.
  await page.setViewportSize({ width: 1152, height: 720 });
  await expect(details(page)).toBeHidden();
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  await detailsButton(page).click();
  await expect(details(page)).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await frames(page);
  await page.waitForTimeout(500);
  await expect(details(page)).toBeHidden();
  await context.close();
});
