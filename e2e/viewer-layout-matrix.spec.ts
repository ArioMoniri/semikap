import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Frame, type Page } from '@playwright/test';
import { dropFiles, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';
import { settledPanels } from './fixtures/layout';

/**
 * Issue #139, acceptance criterion 17 (L-02): at each window of the first-use
 * test matrix, with a study open, the image area is at least 480 CSS px wide
 * whatever combination of side panel and Details the user chooses.
 *
 * The matrix is five windows at 100, 125 and 150 % zoom. Zoom is emulated
 * the way the first-use test did it: a CSS viewport of window / zoom at a
 * device scale factor of zoom, which is how a browser lays a zoomed page out.
 * One viewer per zoom level (the scale factor belongs to the browser
 * context); the window sizes are then set one after another on that page.
 *
 * "Image area" is what the first-use test measured: the viewer's own image
 * column inside its frame, between its Studies strip and its segmentation
 * panel. The study is the real head and neck CT, examples/CT_AVM.nii.gz.
 */

test.use({ serviceWorkers: 'block' });

const WINDOWS = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const ZOOMS = [1, 1.25, 1.5];
const MIN_IMAGE = 480;

const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const sidePanel = (page: Page) => page.getByRole('complementary', { name: 'Radiology panel' });
const details = (page: Page) => page.getByRole('complementary', { name: 'Details' });
const detailsButton = (page: Page) => page.getByRole('button', { name: /^(Show|Hide) details$/ });
const reviewButton = (page: Page) =>
  rail(page).getByRole('button', { name: 'Review', exact: true });
const note = (page: Page) => page.getByTestId('layout-note');
const scrim = (page: Page) => page.getByTestId('drawer-scrim');

interface Shown {
  panel: boolean;
  details: boolean;
}

async function shown(page: Page): Promise<Shown> {
  return { panel: await sidePanel(page).isVisible(), details: await details(page).isVisible() };
}

/** The image column's width once the layout has settled, and what is open beside it. */
async function measure(page: Page, frame: Frame) {
  const panels = await settledPanels(frame);
  return { ...(await shown(page)), image: panels.image, frame: panels.frame };
}

/**
 * After a resize: the shell has re-rendered for the new width (data-layout
 * says which layout it chose) and what it closed to make room has closed. The
 * attribute is read only once it is the expected one: straight after
 * setViewportSize it can still be the old one.
 */
async function resized(
  page: Page,
  css: { width: number; height: number },
  layout: 'drawer' | 'docked',
  where = ''
) {
  await page.setViewportSize(css);
  await expect(page.locator('main[data-view="radiology"]'), where).toHaveAttribute(
    'data-layout',
    layout
  );
  // Effects of that render (a panel the shell closes) have run by the second frame.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  );
}

/** Open the real chest CT (examples/real, CC BY 4.0) and wait until the viewport shows it. */
async function openChestCt(page: Page): Promise<Frame> {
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
  return frame;
}

async function newPage(browser: Browser, zoom: number): Promise<Page> {
  const first = WINDOWS[0]!;
  const context = await browser.newContext({
    viewport: { width: Math.round(first.width / zoom), height: Math.round(first.height / zoom) },
    deviceScaleFactor: zoom,
    serviceWorkers: 'block',
  });
  return context.newPage();
}

for (const zoom of ZOOMS) {
  test(`criterion 17: the image keeps ${MIN_IMAGE} px at ${zoom * 100} % zoom, in every window and with every combination of side panel and Details`, async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const page = await newPage(browser, zoom);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    const seen = new Set<string>();

    for (const win of WINDOWS) {
      const css = { width: Math.round(win.width / zoom), height: Math.round(win.height / zoom) };
      const where = `${win.width}x${win.height} at ${zoom * 100} % (CSS ${css.width} px)`;
      // Below about 950 CSS px the panels are drawers; from there up they dock.
      const drawer = css.width < 953;
      await resized(page, css, drawer ? 'drawer' : 'docked', where);

      // Start from the side panel alone.
      if (await details(page).isVisible()) await detailsButton(page).click();
      if (!(await sidePanel(page).isVisible())) await reviewButton(page).click();
      await expect(sidePanel(page)).toBeVisible();
      await expect(details(page)).toBeHidden();

      // Every way to get to every combination: Details on and off with the
      // side panel open and closed, and the side panel on and off with
      // Details open and closed.
      const steps: Array<['details' | 'panel', () => Promise<void>]> = [
        ['details', () => detailsButton(page).click()],
        ['panel', () => reviewButton(page).click()],
        ['details', () => detailsButton(page).click()],
        ['panel', () => reviewButton(page).click()],
        ['details', () => detailsButton(page).click()],
        ['panel', () => reviewButton(page).click()],
        ['panel', () => reviewButton(page).click()],
        ['details', () => detailsButton(page).click()],
      ];
      let before = await measure(page, frame);
      expect(before.image, `${where}: side panel`).toBeGreaterThanOrEqual(MIN_IMAGE);
      seen.add(`${before.panel}/${before.details}`);
      for (const [i, [what, toggle]] of steps.entries()) {
        await toggle();
        const now = await measure(page, frame);
        // Details asked for with the side panel open: both stay where they fit beside 55 % of
        // the Review width for the image (#158): a window of 1533 CSS px or more.
        if (i === 0)
          expect(now.panel && now.details, `${where}: both together`).toBe(css.width >= 1533);
        const state = `${where}: ${now.panel ? 'side panel' : ''}${now.panel && now.details ? ' + ' : ''}${now.details ? 'Details' : ''}${!now.panel && !now.details ? 'neither' : ''}`;
        expect(now.image, state).toBeGreaterThanOrEqual(MIN_IMAGE);
        seen.add(`${now.panel}/${now.details}`);
        // The control did what it says: the thing asked for is open (or closed).
        expect(now[what], `${state}: ${what} toggled`).toBe(!before[what]);
        // When the shell closed the other one to make room, it says so, and that is the only reason one closes.
        const other = what === 'details' ? 'panel' : 'details';
        if (before[other] && !now[other]) {
          expect(now[what]).toBe(true);
          await expect(note(page), state).toHaveText(
            what === 'details'
              ? 'Side panel closed to make room for Details. Review in the rail opens it again.'
              : 'Details closed to make room for the side panel. The Details button opens it again.'
          );
        } else expect(now[other], `${state}: ${other} left alone`).toBe(before[other]);
        // A drawer covers the viewer under a scrim; docked panels never do.
        await expect(scrim(page)).toHaveCount(drawer && (now.panel || now.details) ? 1 : 0);
        if (drawer)
          expect(now.image, `${state}: a drawer takes no room`).toBeGreaterThanOrEqual(
            css.width - 64 - 80
          );
        before = now;
      }
      // Nothing open: the whole image is in view and the picture is still there.
      if ((await shown(page)).details) await detailsButton(page).click();
      if ((await shown(page)).panel) await reviewButton(page).click();
      await expect(scrim(page)).toHaveCount(0);
      const bare = await measure(page, frame);
      expect(bare.image, `${where}: neither`).toBeGreaterThanOrEqual(MIN_IMAGE);
      await expect.poll(() => viewportInk(frame), { message: where }).toBeGreaterThan(2000);
    }
    // Every combination that fits was on screen at this zoom: both together in the 1920 px window up to
    // 125 % (1536 CSS px); at 150 % the widest window is 1280 CSS px, where they never fit together.
    expect([...seen].sort()).toEqual([
      'false/false',
      'false/true',
      'true/false',
      ...(1920 / zoom >= 1533 ? ['true/true'] : []),
    ]);
    expect(errors).toEqual([]);
    await page.context().close();
  });
}

test('in a narrow window the side panel is a drawer: a study that opens closes it, the scrim and Escape close it', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  // 1024x768 at 150 %: the smallest window of the matrix, where "Open the example" seemed to do nothing.
  const page = await newPage(browser, 1.5);
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const main = page.locator('main[data-view="radiology"]');
  await expect(main).toHaveAttribute('data-layout', 'drawer');
  // The panel is open over the viewer, which keeps its full width under the scrim.
  await expect(sidePanel(page)).toBeVisible();
  await expect(scrim(page)).toHaveCount(1);
  const column = await page.getByTestId('viewer-column').boundingBox();
  expect(column!.width).toBe(683 - 64);
  await expect(page.getByTestId('viewer-column')).toHaveAttribute('inert', '');
  // No resize handle on a drawer.
  await expect(page.getByRole('separator', { name: 'Resize radiology panel' })).toHaveCount(0);

  // Opening a study shows it: the drawer closes, says so, and focus goes to the workspace.
  const frame = await openCtAvm(page);
  await expect(sidePanel(page)).toBeHidden();
  await expect(scrim(page)).toHaveCount(0);
  await expect(note(page)).toHaveText(
    'Study opened. Side panel closed to show it. Review in the rail opens it again.'
  );
  await expect(page.getByTestId('viewer-column')).not.toHaveAttribute('inert', '');
  expect((await settledPanels(frame)).image).toBeGreaterThanOrEqual(MIN_IMAGE);
  await expect(reviewButton(page)).toHaveAttribute('aria-expanded', 'false');

  // Review in the rail opens it again, as it was (the Open step, the series named).
  await reviewButton(page).click();
  await expect(sidePanel(page)).toBeVisible();
  await expect(reviewButton(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(sidePanel(page).getByText('CT_AVM.nii.gz')).toBeVisible();
  // Escape closes it and focus goes back to what opened it, not lost.
  await sidePanel(page).getByRole('tab', { name: 'Open' }).focus();
  await page.keyboard.press('Escape');
  await expect(sidePanel(page)).toBeHidden();
  await expect(reviewButton(page)).toBeFocused();
  await expect(main).toHaveAttribute('data-layout', 'drawer');

  // Details is a drawer too, on the right; a click on the scrim closes it.
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  const box = (await details(page).boundingBox())!;
  expect(box.x + box.width).toBe(683);
  await scrim(page).click({ position: { x: 20, y: 200 } });
  await expect(details(page)).toBeHidden();
  await expect(detailsButton(page)).toHaveAttribute('aria-pressed', 'false');

  // One drawer at a time.
  await reviewButton(page).click();
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  await expect(sidePanel(page)).toBeHidden();
  await expect(scrim(page)).toHaveCount(1);
  await page.context().close();
});

test('where they do not fit together the side panel narrows first, then one gives way, and the choice is kept through a resize', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const page = await newPage(browser, 1);
  await page.addInitScript(() => localStorage.setItem('tamias.sidebarWidth', '480'));
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const frame = await openCtAvm(page);
  const panelWidth = async () => Math.round((await sidePanel(page).boundingBox())!.width);

  // 1920 px: both fit once the 480 px side panel is drawn at 434 (the image keeps 55 %, #158).
  await resized(page, { width: 1920, height: 1080 }, 'docked');
  await expect.poll(panelWidth).toBe(480);
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  await expect.poll(panelWidth).toBe(434);
  expect((await settledPanels(frame)).image).toBeGreaterThanOrEqual(MIN_IMAGE);
  // Details closed: the chosen width is back.
  await detailsButton(page).click();
  await expect.poll(panelWidth).toBe(480);

  // The resize handle stops where the image would lose its room (1024 px: 351 px), and says so.
  await resized(page, { width: 1024, height: 768 }, 'docked');
  await expect.poll(panelWidth).toBe(351);
  const handle = page.getByRole('separator', { name: 'Resize radiology panel' });
  await expect(handle).toHaveAttribute('aria-valuemax', '351');
  await expect(handle).toHaveAttribute('aria-valuenow', '351');
  await handle.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  );
  expect(await panelWidth()).toBe(351);
  // Wider, the handle can go to the widest a side panel is (480 px).
  await resized(page, { width: 1440, height: 900 }, 'docked');
  await expect(handle).toHaveAttribute('aria-valuemax', '480');
  expect((await settledPanels(frame)).image).toBeGreaterThanOrEqual(MIN_IMAGE);

  // 1920 px with both open, then the window is made smaller: Details gives way, and says so.
  await resized(page, { width: 1920, height: 1080 }, 'docked');
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  await expect(sidePanel(page)).toBeVisible();
  await resized(page, { width: 1024, height: 768 }, 'docked');
  await expect(details(page)).toBeHidden();
  await expect(sidePanel(page)).toBeVisible();
  await expect(note(page)).toHaveText(
    'Details closed to make room for the side panel. The Details button opens it again.'
  );
  expect((await settledPanels(frame)).image).toBeGreaterThanOrEqual(MIN_IMAGE);
  await page.context().close();
});

test('narrowing the window into drawers with a study open closes the side panel instead of covering the study', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const page = await newPage(browser, 1);
  await page.setViewportSize({ width: 1100, height: 750 });
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const frame = await openChestCt(page);
  // Docked beside the study, as it was opened.
  await expect(sidePanel(page)).toBeVisible();
  await expect(scrim(page)).toHaveCount(0);

  await resized(page, { width: 900, height: 700 }, 'drawer');
  await expect(sidePanel(page)).toBeHidden();
  await expect(scrim(page)).toHaveCount(0);
  await expect(page.getByTestId('viewer-column')).not.toHaveAttribute('inert', '');
  await expect(note(page)).toHaveText(
    'Window narrowed. Side panel closed to show the study. Review in the rail opens it again.'
  );
  await expect(reviewButton(page)).toHaveAttribute('aria-expanded', 'false');
  expect((await settledPanels(frame)).image).toBeGreaterThanOrEqual(MIN_IMAGE);
  await expect.poll(() => viewportInk(frame)).toBeGreaterThan(2000);

  // Details docked beside the study goes the same way.
  await resized(page, { width: 1100, height: 750 }, 'docked');
  await detailsButton(page).click();
  await expect(details(page)).toBeVisible();
  await resized(page, { width: 900, height: 700 }, 'drawer');
  await expect(details(page)).toBeHidden();
  await expect(scrim(page)).toHaveCount(0);
  await expect(note(page)).toHaveText(
    'Window narrowed. Details closed to show the study. The Details button opens it again.'
  );

  // Asked for again, each opens over the study as a drawer.
  await reviewButton(page).click();
  await expect(sidePanel(page)).toBeVisible();
  await expect(scrim(page)).toHaveCount(1);
  await page.context().close();
});

test('a drawer opened from the keyboard takes focus, Escape closes it from anywhere, and focus goes back', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const page = await newPage(browser, 1);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await openChestCt(page);
  // The study opened: the drawer closed to show it.
  await expect(sidePanel(page)).toBeHidden();

  // Review in the rail, from the keyboard: the drawer opens and focus is in it.
  await reviewButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(sidePanel(page)).toBeVisible();
  await expect(sidePanel(page).getByRole('tab', { name: 'Open' })).toBeFocused();
  // Escape closes it, and focus is back on the button that opened it.
  await page.keyboard.press('Escape');
  await expect(sidePanel(page)).toBeHidden();
  await expect(scrim(page)).toHaveCount(0);
  await expect(reviewButton(page)).toBeFocused();

  // Escape also closes it with focus left on the rail.
  await page.keyboard.press('Enter');
  await expect(sidePanel(page)).toBeVisible();
  await reviewButton(page).focus();
  await page.keyboard.press('Escape');
  await expect(sidePanel(page)).toBeHidden();
  await expect(reviewButton(page)).toBeFocused();

  // Details from the top bar: focus goes in, and back to the Details button.
  await detailsButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(details(page)).toBeVisible();
  await expect
    .poll(() => details(page).evaluate((el) => el.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(details(page)).toBeHidden();
  await expect(detailsButton(page)).toBeFocused();

  // An Escape that a dialog over the page takes is not the drawer's.
  await reviewButton(page).click();
  await expect(sidePanel(page)).toBeVisible();
  await page.keyboard.press('Control+K');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expect(sidePanel(page)).toBeVisible();
  await page.context().close();
});
