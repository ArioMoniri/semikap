import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { openShippedExample } from './fixtures/ohif';

/**
 * Review (UX spec §3.2, §13 PR 12): Radiology and Pathology are one rail
 * item with a viewer switch in the top-bar breadcrumb, and both viewers show
 * the same four steps. Switching keeps the open study and slide, old links
 * land on the right step without adding history, Alt+Shift+1 and +2 still
 * open the two viewers (also from inside OHIF), and the slide tools are a
 * floating bar that works from the keyboard.
 *
 * With REVIEW_SHOTS=<dir>, the last test saves both viewers on every step,
 * light and dark, at 1024 and 1440 px wide.
 */

const STEPS = ['Open', 'Run', 'Segment', 'Export'];

test.use({ serviceWorkers: 'block' });

const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const steps = (page: Page, viewer: 'Radiology' | 'Pathology') =>
  page.getByRole('tablist', { name: `${viewer} steps` });
const switcher = (page: Page) => page.getByRole('button', { name: /^Viewer: / });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

async function waitForOhif(page: Page): Promise<void> {
  await expect(study(page)).toContainText(new RegExp(`No study open|${EXAMPLE_CT.fileName.replace(/\./g, '\\.')}`), { timeout: 90_000 });
}

/** The example that comes with the app: a real CT (e2e/fixtures/example-ct.ts). */
async function openExampleStudy(page: Page): Promise<void> {
  await steps(page, 'Radiology').getByRole('tab', { name: 'Open' }).click();
  await openShippedExample(page);
}

async function openExampleSlide(page: Page): Promise<void> {
  await steps(page, 'Pathology').getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(slideMeta(page)).toContainText('colon_he_cptac_coad.jpg');
}

/** Switch viewer with the breadcrumb menu. */
async function switchTo(page: Page, viewer: 'Radiology' | 'Pathology'): Promise<void> {
  await switcher(page).click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${viewer}`) }).click();
  await expect(steps(page, viewer)).toBeVisible();
}

test('one Review item; both viewers show the same four steps', async ({ page }) => {
  await page.goto('/#/review/radiology/open');
  const review = rail(page).getByRole('button', { name: 'Review', exact: true });
  await expect(review).toHaveAttribute('aria-current', 'page');
  await expect(review).toHaveAttribute('aria-keyshortcuts', 'Alt+Shift+1 Alt+Shift+2');
  await expect(rail(page).getByRole('button', { name: 'Radiology', exact: true })).toHaveCount(0);
  await expect(rail(page).getByRole('button', { name: 'Pathology', exact: true })).toHaveCount(0);
  // Five jobs and Settings (UX spec §3.1).
  await expect(rail(page).getByRole('button')).toHaveCount(6);

  await expect(steps(page, 'Radiology').getByRole('tab')).toHaveText(STEPS);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText(/Review\s*›\s*Radiology/);
  await switchTo(page, 'Pathology');
  await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
  await expect(steps(page, 'Pathology').getByRole('tab')).toHaveText(STEPS);
  await expect(review).toHaveAttribute('aria-current', 'page');

  // Each viewer keeps its own step.
  await steps(page, 'Pathology').getByRole('tab', { name: 'Run' }).click();
  await expect(page).toHaveURL(/#\/review\/pathology\/run$/);
  await switchTo(page, 'Radiology');
  await expect(steps(page, 'Radiology').getByRole('tab', { selected: true })).toHaveText('Open');
  await switchTo(page, 'Pathology');
  await expect(steps(page, 'Pathology').getByRole('tab', { selected: true })).toHaveText('Run');

  // The rail item toggles the one left panel both viewers share.
  await review.click();
  await expect(steps(page, 'Pathology')).toBeHidden();
  await expect(review).toHaveAttribute('aria-expanded', 'false');
  // Switching viewer keeps it collapsed: the layout does not move.
  await switcher(page).click();
  await page.getByRole('menuitemradio', { name: /^Radiology/ }).click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(steps(page, 'Radiology')).toBeHidden();
  await review.click();
  await expect(steps(page, 'Radiology')).toBeVisible();
});

test('the breadcrumb switch is a menu button', async ({ page }) => {
  await page.goto('/#/review/radiology/run');
  const button = switcher(page);
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.focus();
  // The focus ring shows on the button.
  expect(await button.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');

  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const menu = page.getByRole('menu', { name: 'Review viewer' });
  const rad = menu.getByRole('menuitemradio', { name: /^Radiology/ });
  const path = menu.getByRole('menuitemradio', { name: /^Pathology/ });
  await expect(rad).toBeFocused();
  await expect(rad).toHaveAttribute('aria-checked', 'true');
  await expect(path).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('ArrowDown');
  await expect(path).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  // Down opens it too; Enter switches.
  await page.keyboard.press('ArrowDown');
  await expect(rad).toBeFocused();
  await page.keyboard.press('End');
  await expect(path).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
  await expect(page.getByRole('main', { name: 'Pathology' })).toBeFocused();
  await expect(menu).toBeHidden();

  // Space on the menu switches back; a click outside closes without switching.
  await switcher(page).focus();
  await page.keyboard.press('Space');
  await expect(menu.getByRole('menuitemradio', { name: /^Pathology/ })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/#\/review\/radiology\/run$/);
  await switcher(page).click();
  await expect(menu).toBeVisible();
  await page.mouse.click(700, 500);
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(/#\/review\/radiology\/run$/);

  // A switch by shortcut closes it, and so does focus leaving it.
  await switcher(page).click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Alt+Shift+2');
  await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
  await expect(menu).toBeHidden();
  await switcher(page).click();
  await expect(menu.getByRole('menuitemradio', { name: /^Pathology/ })).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
});

test('switching between Radiology and Pathology keeps the open study and slide, and the layout', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/review/radiology/open');
  await waitForOhif(page);
  await openExampleStudy(page);
  const frame = page.locator('iframe[title="OHIF viewer"]');
  await frame.evaluate((el: HTMLIFrameElement) => {
    (el.contentWindow as Window & { __probe?: string }).__probe = 'kept';
  });
  const radPanel = await page.getByRole('complementary', { name: 'Radiology panel' }).boundingBox();

  await switchTo(page, 'Pathology');
  await openExampleSlide(page);
  const pathPanel = await page.getByRole('complementary', { name: 'Pathology panel' }).boundingBox();
  // Same left-panel anatomy: same place, same width.
  expect(pathPanel).toEqual(radPanel);

  await page.keyboard.press('Alt+Shift+1');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName);
  expect(
    await frame.evaluate((el: HTMLIFrameElement) => (el.contentWindow as Window & { __probe?: string }).__probe)
  ).toBe('kept');

  // Leave Review altogether and come back to the viewer used last.
  await rail(page).getByRole('button', { name: 'Evaluate', exact: true }).click();
  await page.keyboard.press('Alt+Shift+2');
  await expect(slideMeta(page)).toContainText('colon_he_cptac_coad.jpg');
  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  await rail(page).getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page).toHaveURL(/#\/review\/pathology\//);
  await expect(slideMeta(page)).toContainText('colon_he_cptac_coad.jpg');
  await switchTo(page, 'Radiology');
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName);
  expect(errors).toEqual([]);
});

test('old Radiology and Pathology links land on the right step, without a history entry', async ({ page }) => {
  for (const [hash, url, viewer, step] of [
    ['/#/radiology', /#\/review\/radiology\/open$/, 'Radiology', 'Open'],
    ['/#/radiology/data', /#\/review\/radiology\/open$/, 'Radiology', 'Open'],
    ['/#/radiology/model', /#\/review\/radiology\/run$/, 'Radiology', 'Run'],
    ['/#/radiology/sam', /#\/review\/radiology\/segment$/, 'Radiology', 'Segment'],
    ['/#/radiology/export', /#\/review\/radiology\/export$/, 'Radiology', 'Export'],
    ['/#/pathology', /#\/review\/pathology\/open$/, 'Pathology', 'Open'],
  ] as const) {
    await page.goto(hash);
    await expect(page).toHaveURL(url);
    await expect(steps(page, viewer).getByRole('tab', { selected: true })).toHaveText(step);
  }

  // A link followed inside the app replaces its own entry: Back skips it.
  await page.goto('/#/evaluate/import');
  await expect(page.getByRole('heading', { level: 1, name: 'Import results' })).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = '#/radiology/model';
  });
  await expect(page).toHaveURL(/#\/review\/radiology\/run$/);
  await page.goBack();
  await expect(page).toHaveURL(/#\/evaluate\/import$/);
});

test('Alt+Shift+1 and +2 open the two viewers, also with focus in OHIF', async ({ page }) => {
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await page.keyboard.press('Alt+Shift+2');
  await expect(page.getByRole('main', { name: 'Pathology' })).toBeFocused();
  await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
  await page.keyboard.press('Alt+Shift+1');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeFocused();
  await expect(page).toHaveURL(/#\/review\/radiology\/open$/);
  await waitForOhif(page);
  const frame = page.locator('iframe[title="OHIF viewer"]');
  await frame.evaluate((el: HTMLIFrameElement) => {
    el.focus();
    el.contentWindow?.focus();
  });
  await expect(frame).toBeFocused();
  await page.waitForTimeout(100);
  await page.frameLocator('iframe[title="OHIF viewer"]').locator('body').press('Alt+Shift+2');
  await expect(page.getByRole('main', { name: 'Pathology' })).toBeVisible();
  await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
});

test('the slide tools are a floating bar that works from the keyboard', async ({ page }) => {
  await page.goto('/#/review/pathology/open');
  // No slide, no tools.
  await expect(page.getByRole('toolbar', { name: 'Slide tools' })).toHaveCount(0);
  await openExampleSlide(page);
  const bar = page.getByRole('toolbar', { name: 'Slide tools' });
  await expect(bar).toBeVisible();
  // Over the slide, not in the left panel.
  const viewer = page.getByRole('region', { name: 'Whole-slide viewer' });
  await expect(viewer.getByRole('toolbar', { name: 'Slide tools' })).toBeVisible();

  const tool = (name: string) => bar.getByRole('button', { name, exact: true });
  // One Tab stop: Tab from the step tabs' panel reaches Pan, the next Tab leaves the bar.
  await tool('Pan').focus();
  await expect(tool('Pan')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(tool('Measure')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tool('Measure')).toHaveAttribute('aria-pressed', 'true');
  await expect(tool('Pan')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Drag across the slide to measure.')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(tool('Eraser')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('group', { name: 'Eraser settings' })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(tool('Brush')).toBeFocused();
  await page.keyboard.press('Enter');
  const settings = page.getByRole('group', { name: 'Brush settings' });
  await expect(settings).toBeVisible();
  await page.keyboard.press('End');
  await expect(tool('Reset')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(tool('Pan')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(tool('Reset')).toBeFocused();
  // Every tool is in the bar's one Tab stop; Tab moves on to the brush settings under it.
  expect(await bar.locator('button[tabindex="0"]').count()).toBe(1);
  await page.keyboard.press('Tab');
  await expect(settings.getByRole('button').first()).toBeFocused();
  await tool('Pan').click();
  await expect(settings).toBeHidden();

  // The slide itself takes focus (arrow keys pan) and has a name.
  const slide = viewer.getByRole('img', { name: 'Slide' });
  await slide.focus();
  await expect(slide).toBeFocused();
});

test('Segment offers one recommended SAM model in both viewers', async ({ page }) => {
  for (const viewer of ['Radiology', 'Pathology'] as const) {
    await page.goto(`/#/review/${viewer.toLowerCase()}/segment`);
    const panel = page.getByRole('tabpanel', { name: 'Segment' });
    const rec = panel.getByRole('group', { name: 'Recommended SAM model' });
    await expect(rec).toContainText('SAM 2.1 Tiny');
    await expect(rec.getByRole('button', { name: /^Download SAM 2\.1 Tiny \(\d+ MB, licence: Apache-2\.0\)$/ })).toBeVisible();
    // The others are under a closed disclosure, with their full licence in the button's name.
    const others = panel.getByText(/^Other SAM models \(\d+\)$/);
    await expect(others).toBeVisible();
    const sam3 = panel.getByRole('button', { name: /SAM 3 \(q4f16\).*licence: sam3-research-license/ });
    await expect(sam3).toBeHidden();
    await others.click();
    await expect(sam3).toBeVisible();
    await expect(panel.getByText(/sam3-research-license/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Choose model files' })).toBeVisible();
  }
});

test('slide information is in Details', async ({ page }) => {
  await page.goto('/#/review/pathology/open');
  await openExampleSlide(page);
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details).toHaveCount(0);
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(details).toContainText('Pyramid levels');
  await expect(details).toContainText('4.0000 µm/px (≈ 2.5× objective), from the sidecar file');
  await expect(details).toContainText('Tissue mask');
  // The toggle is shared with Radiology.
  await switchTo(page, 'Radiology');
  await expect(page.getByRole('complementary', { name: 'Details' })).toBeVisible();
  await page.getByRole('button', { name: 'Hide details' }).click();
  await expect(page.getByRole('complementary', { name: 'Details' })).toHaveCount(0);
});

test('collapsing the panel keeps the Pathology steps, and a run in progress cannot be started twice', async ({ page }) => {
  test.setTimeout(240_000);
  // Count the inference workers that are alive.
  await page.addInitScript(() => {
    const W = window.Worker;
    let live = 0;
    (window as unknown as { __live: () => number }).__live = () => live;
    class Tracked extends W {
      private counted: boolean;
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        this.counted = String(url).includes('pathology-inference');
        if (this.counted) live++;
      }
      override terminate() {
        if (this.counted) live--;
        this.counted = false;
        super.terminate();
      }
    }
    window.Worker = Tracked as typeof Worker;
  });
  // Hold the worker script back so the run stays in progress while we collapse.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.context().route(/pathology-inference\.worker-[^/]*\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  const live = () => page.evaluate(() => (window as unknown as { __live: () => number }).__live());

  await page.goto('/#/review/pathology/open');
  await openExampleSlide(page);
  await steps(page, 'Pathology').getByRole('tab', { name: 'Run' }).click();
  const runBtn = page.getByRole('button', { name: 'Run on whole slide' });
  await runBtn.click();
  await expect(page.getByRole('status', { name: 'Inference progress' })).toBeVisible();
  await expect(runBtn).toBeDisabled();

  const review = rail(page).getByRole('button', { name: 'Review', exact: true });
  await review.click(); // collapse
  await expect(steps(page, 'Pathology')).toBeHidden();
  await review.click(); // expand
  await expect(steps(page, 'Pathology').getByRole('tab', { name: 'Run' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('status', { name: 'Inference progress' })).toBeVisible();
  await expect(runBtn).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Run on visible area' })).toBeDisabled();
  expect(await live()).toBe(1);

  release();
  await expect(page.getByRole('status', { name: 'Inference progress' })).toBeHidden({ timeout: 90_000 });
  // A finished run opens Export; its summary stays on Run.
  await expect(steps(page, 'Pathology').getByRole('tab', { name: 'Export' })).toHaveAttribute('aria-selected', 'true');
  await steps(page, 'Pathology').getByRole('tab', { name: 'Run' }).click();
  const lastRun = page.getByRole('region', { name: 'Last run' });
  await expect(lastRun).toBeVisible();
  expect(await live()).toBe(0);

  // The result survives another collapse and expand.
  await review.click();
  await expect(steps(page, 'Pathology')).toBeHidden();
  await review.click();
  await expect(lastRun).toBeVisible();
  await expect(runBtn).toBeEnabled();
});

test('screenshots: both viewers on every step, light and dark, 1024 and 1440', async ({ browser }) => {
  const dir = process.env.REVIEW_SHOTS;
  test.skip(!dir, 'Set REVIEW_SHOTS=<dir> to save the screenshots');
  test.setTimeout(900_000);
  mkdirSync(dir!, { recursive: true });
  for (const width of [1024, 1440]) {
    for (const theme of ['light', 'dark'] as const) {
      const context = await browser.newContext({
        viewport: { width, height: width === 1024 ? 768 : 900 },
        deviceScaleFactor: 2,
        colorScheme: theme,
        serviceWorkers: 'block',
      });
      await context.addInitScript((t) => localStorage.setItem('tamias-theme', t), theme);
      const page = await context.newPage();
      await page.goto('/#/review/radiology/open');
      await waitForOhif(page);
      await openExampleStudy(page);
      await switchTo(page, 'Pathology');
      await openExampleSlide(page);
      for (const viewer of ['Radiology', 'Pathology'] as const) {
        await switchTo(page, viewer);
        for (const step of STEPS) {
          await steps(page, viewer).getByRole('tab', { name: step }).click();
          await page.mouse.move(width - 1, 10);
          await page.waitForTimeout(400);
          await page.screenshot({
            path: join(dir!, `${viewer.toLowerCase()}-${step.toLowerCase()}-${theme}-${width}.png`),
            animations: 'disabled',
            caret: 'hide',
          });
        }
      }
      // The breadcrumb menu open, Details open, and the brush popover.
      await switcher(page).click();
      await page.screenshot({ path: join(dir!, `switch-menu-${theme}-${width}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Show details' }).click();
      await page.getByRole('toolbar', { name: 'Slide tools' }).getByRole('button', { name: 'Brush', exact: true }).click();
      await page.screenshot({ path: join(dir!, `pathology-details-brush-${theme}-${width}.png`), animations: 'disabled' });
      await context.close();
    }
  }
});
