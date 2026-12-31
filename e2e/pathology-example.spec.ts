import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * The pathology example and the slide picker (issue #141, and the pathology
 * part of #143):
 *
 *  - one click on Home (or the palette's command) opens the real example slide and
 *    its model, with "Run on whole slide" as the one primary next step and
 *    focus on it; one more press shows a result (uxtest criterion 4);
 *  - "Open the example" in the empty viewer does the same in one click, and
 *    the example's row says where the image is from and its licence;
 *  - Get started counts the tissue slide and its run as steps 1 and 2 (a slide
 *    of one's own, and a run on it, count as neither);
 *  - the slide picker's buttons stay inside their box (finding L-03);
 *  - a slide that cannot be opened is said once, with the file name once and
 *    a dismiss button of at least 24 x 24 px (finding E-03); a name with
 *    markup or direction controls is shown as text and cannot turn the
 *    sentence around;
 *  - the licence is a link to its text;
 *  - asking for the example while another slide has drawing on it asks first;
 *  - the example needs no network: it opens with the browser offline.
 *
 * The example is a real H&E section (colon, CPTAC-COAD collection of the
 * public archive IDC, CC BY 4.0), 2560 x 1024 px. See examples/pathology/README.md.
 */

const SLIDE = 'colon_he_cptac_coad.jpg';

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });
const exampleRow = (page: Page) => panel(page).getByTestId('example-row');
const runButton = (page: Page) => exampleRow(page).getByRole('button', { name: 'Run on whole slide' });
const checklist = (page: Page) => page.getByRole('region', { name: 'Get started' });
const palette = (page: Page) => page.getByRole('dialog', { name: 'Command palette' });
const paletteField = (page: Page) => palette(page).getByRole('combobox', { name: 'Search or run a command' });

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

async function openPathology(page: Page): Promise<void> {
  // Force the <input type=file> picker so Playwright can drive file choosers.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
}

async function pickSlide(page: Page, name: string, text = 'not an image'): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name, buffer: Buffer.from(text), mimeType: 'application/octet-stream' });
}

/** Green (model colour) pixels on the overlay canvas. */
async function greenPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! !== 0 && d[i + 1]! > d[i]! && d[i + 1]! > d[i + 2]!) green++;
    }
    return green;
  });
}

/** `inner` lies inside `outer` (half a pixel of rounding allowed). */
async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  const [a, b] = [await inner.boundingBox(), await outer.boundingBox()];
  if (!a || !b) throw new Error('element not laid out');
  expect(a.x).toBeGreaterThanOrEqual(b.x - 0.5);
  expect(a.y).toBeGreaterThanOrEqual(b.y - 0.5);
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width + 0.5);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 0.5);
}

const LICENCE_URL = 'https://creativecommons.org/licenses/by/4.0/';

/** A link to the licence text that opens in a new tab and sends no referrer. */
async function expectLicenceLink(link: Locator): Promise<void> {
  await expect(link).toHaveAttribute('href', LICENCE_URL);
  await expect(link).toHaveAttribute('target', '_blank');
  const rel = ((await link.getAttribute('rel')) ?? '').split(/\s+/);
  expect(rel).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
}

/**
 * The characters of `el`'s text, in the order they are stored, are laid out
 * left to right (a new line may start further left). False when part of the
 * text is drawn reversed.
 */
async function readsLeftToRight(el: Locator): Promise<boolean> {
  return el.evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const rects: DOMRect[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? '';
      for (let i = 0; i < text.length; i++) {
        if (/\s/.test(text[i]!)) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + 1);
        const box = r.getBoundingClientRect();
        if (box.width > 0) rects.push(box);
      }
    }
    if (rects.length < 10) return false;
    return rects.every((b, i) => i === 0 || b.top > rects[i - 1]!.top + 2 || b.left >= rects[i - 1]!.left - 0.5);
  });
}

/** A slide of the user's own: the real example image, chosen from disk under another name. */
async function openOwnSlide(page: Page, name: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({
    name,
    buffer: readFileSync(`examples/pathology/${SLIDE}`),
    mimeType: 'image/jpeg',
  });
  await expect(slideMeta(page)).toContainText(name);
}

/** Overlay canvas pixels that are not transparent (brush strokes, results). */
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

/** One brush stroke across the middle of the viewer, then back to Pan. */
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

async function runPaletteCommand(page: Page, query: string): Promise<void> {
  await expect(async () => {
    if (!(await palette(page).isVisible())) await page.keyboard.press('Control+K');
    await expect(paletteField(page)).toBeFocused({ timeout: 1000 });
  }).toPass();
  await paletteField(page).fill(query);
  await expect(palette(page).getByRole('option').first()).toContainText('Open the example tissue slide');
  await page.keyboard.press('Enter');
}

/** Buttons with the filled (primary) look that are shown in the pathology panel. */
async function primaryButtons(page: Page): Promise<string[]> {
  return panel(page).evaluate((el) =>
    Array.from(el.querySelectorAll<HTMLElement>('button'))
      .filter((b) => b.classList.contains('bg-accent-fill') && b.getClientRects().length > 0)
      .map((b) => b.innerText.trim())
  );
}

test.describe('the example in one request', () => {
  // Requests made by a service worker are not seen by the page's listeners.
  test.use({ serviceWorkers: 'block' });

  test('criterion 4: from Home on a cold profile, one request opens the slide with the next step focused, one press runs it', async ({
    page,
    baseURL,
  }) => {
    const errors = watchErrors(page);
    // Nothing is fetched from another host: the slide and the model come with the app.
    const origin = new URL(baseURL!).origin;
    const external: string[] = [];
    page.on('request', (r) => {
      if (/^(https?|wss?):/.test(r.url()) && new URL(r.url()).origin !== origin) external.push(r.url());
    });
    await page.goto('/');
    await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
    await expect(checklist(page)).toContainText('0 of 5');

    // One click on Home: "Tissue slide", in Get started's first step (#140). It makes the request
    // { kind: 'reopen', to: Review › Pathology › Open, picker: 'pathology-example' }; the pathology
    // viewer does the rest.
    const homeButton = page.getByRole('main', { name: 'Home' }).getByTestId('home-example-slide');
    await expect(homeButton).toHaveCount(1);
    await expect(checklist(page).getByTestId('home-example-slide')).toHaveText('Tissue slide');
    await expect(homeButton).toHaveAccessibleDescription(/real H&E section that comes with the app/);
    const started = Date.now();
    await homeButton.click();

    // Within 10 s: the slide is drawn and named, and focus is on the next step.
    await expect(slideMeta(page)).toBeVisible({ timeout: 10_000 });
    await expect(runButton(page)).toBeFocused({ timeout: Math.max(1, 10_000 - (Date.now() - started)) });
    await expect(slideMeta(page)).toContainText(SLIDE);
    await expect(slideMeta(page)).toContainText('2,560 × 1,024 px · 1 level · 4.000 µm/px');
    await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
    // One primary button in the panel: the next step.
    expect(await primaryButtons(page)).toEqual(['Run on whole slide']);
    const next = exampleRow(page).getByRole('region', { name: 'Next step' });
    await expect(next).toContainText('Not a clinical model.');
    // Named by its heading, not by a second copy of the words.
    expect(await next.getAttribute('aria-label')).toBeNull();
    const heading = await next.getAttribute('aria-labelledby');
    expect(heading).toBeTruthy();
    await expect(page.locator(`[id="${heading}"]`)).toHaveText('Next step');
    // Focus stays there (nothing takes it back once the slide has drawn).
    await page.waitForTimeout(1500);
    await expect(runButton(page)).toBeFocused();

    // One press: the tissue mask is drawn and Export is shown, with focus on its tab.
    await page.keyboard.press('Enter');
    await expect.poll(() => greenPixels(page), { timeout: 60_000 }).toBeGreaterThan(1000);
    const exportTab = panel(page).getByRole('tab', { name: 'Export', selected: true });
    await expect(exportTab).toBeVisible();
    await expect(exportTab).toBeFocused();
    await expect(panel(page).getByRole('button', { name: /Overlay PNG/ })).toBeVisible();

    // Back on Open, the row leads to the result instead of asking to run again.
    await panel(page).getByRole('tab', { name: 'Open' }).click();
    await expect(exampleRow(page)).toContainText('The tissue mask is drawn on the slide in green.');
    await exampleRow(page).getByRole('button', { name: 'Show the result' }).click();
    await expect(exportTab).toBeVisible();

    // Get started counts the tissue slide and its run: steps 1 and 2.
    await page.goto('/#/home');
    await expect(checklist(page)).toContainText('2 of 5');
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('the palette makes the same request: "Open the example tissue slide"', async ({ page }) => {
    await page.goto('/#/evaluate');
    await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
    await expect(async () => {
      if (!(await palette(page).isVisible())) await page.keyboard.press('Control+K');
      await expect(paletteField(page)).toBeFocused({ timeout: 1000 });
    }).toPass();
    await paletteField(page).fill('example tissue slide');
    await expect(palette(page).getByRole('option').first()).toContainText('Open the example tissue slide');
    await page.keyboard.press('Enter');
    await expect(slideMeta(page)).toContainText(SLIDE, { timeout: 10_000 });
    await expect(runButton(page)).toBeFocused();
    await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
  });

  test('the empty viewer: "Open the example" is one click, and the row says source and licence', async ({ page }) => {
    const errors = watchErrors(page);
    await openPathology(page);
    const viewer = page.getByRole('region', { name: 'Whole-slide viewer' });
    await expect(viewer).toContainText('a real tissue section that comes with the app');
    await viewer.getByRole('button', { name: 'Open the example' }).click();

    await expect(slideMeta(page)).toContainText(SLIDE);
    await expect(runButton(page)).toBeFocused();
    await expect(panel(page).getByRole('radio', { name: 'Examples' })).toBeChecked();
    await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask');

    // Where the image is from and what its licence allows, in the row itself.
    const row = exampleRow(page);
    await expect(row.getByRole('heading', { name: 'Colon tissue slide' })).toBeVisible();
    await expect(row.getByTestId('example-size')).toHaveText('Comes with the app');
    await expect(row.getByTestId('example-source')).toHaveText(
      'Source: CPTAC-COAD, NCI Imaging Data Commons (IDC). Licence: CC BY 4.0.'
    );
    // CC BY 4.0 asks for the licence text or its address: the licence name is a link to it.
    await expectLicenceLink(row.getByTestId('example-source').getByRole('link', { name: 'CC BY 4.0', exact: true }));
    await row.getByText('Credit', { exact: true }).click();
    await expect(row).toContainText('Clunie');
    await expect(row).toContainText('10.5281/zenodo.12666784');
    await expect(row).toContainText('Licensed under CC BY 4.0. Changed:');
    await expect(row).toContainText('A public research image with no patient details. Not for diagnosis.');
    // Nothing in the row runs out of the panel.
    expect(await panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    // Details repeats source and licence with the slide's numbers.
    await page.getByRole('button', { name: 'Show details' }).click();
    const details = page.getByRole('complementary', { name: 'Details' });
    await expect(details).toContainText('Source: CPTAC-COAD, NCI Imaging Data Commons (IDC)');
    await expect(details).toContainText('Licence: CC BY 4.0');
    await expectLicenceLink(details.getByRole('link', { name: 'CC BY 4.0', exact: true }));
    await expect(details).toContainText('4.0000 µm/px (≈ 2.5× objective, from the sidecar file)');
    expect(errors).toEqual([]);
  });

  test('the example in Recent opens again from Home with no file picker', async ({ page }) => {
    await openPathology(page);
    await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
    await expect(slideMeta(page)).toContainText(SLIDE);

    // A new visit: nothing is open; Home lists the slide under Continue.
    await page.goto('/#/home');
    await page.reload();
    const recent = page.getByRole('main', { name: 'Home' }).getByRole('region', { name: 'Continue where you left off' });
    let chooser = false;
    page.on('filechooser', () => (chooser = true));
    await recent.getByRole('button', { name: SLIDE, exact: true }).click();
    await expect(slideMeta(page)).toContainText(SLIDE, { timeout: 10_000 });
    await expect(runButton(page)).toBeFocused();
    expect(chooser).toBe(false);
  });

  test('focus is on "Run on whole slide" in the same frame the button appears', async ({ page }) => {
    // For each time the button is put in the page: did it already have focus when
    // the page next noticed the change? A focus set later (after other work) is a gap.
    await page.addInitScript(() => {
      const w = window as unknown as { __runFocus: boolean[] };
      w.__runFocus = [];
      let seen: Element | null = null;
      new MutationObserver(() => {
        const b = Array.from(document.querySelectorAll('[data-reopen="pathology-example"]')).find(
          (el) => el.textContent?.includes('Run on whole slide')
        );
        if (b && b !== seen) w.__runFocus.push(document.activeElement === b);
        seen = b ?? null;
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await openPathology(page);
    await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
    await expect(runButton(page)).toBeFocused({ timeout: 10_000 });
    expect(await page.evaluate(() => (window as unknown as { __runFocus: boolean[] }).__runFocus)).toEqual([true]);
  });
});

test.describe('asking for the example over a slide with work on it', () => {
  test.use({ serviceWorkers: 'block' });
  const OWN = 'my_section.jpg';

  test('a drawn-on slide: the palette asks first; Cancel keeps the slide, the drawing and focus', async ({ page }) => {
    const errors = watchErrors(page);
    await openPathology(page);
    await openOwnSlide(page, OWN);
    await paintStroke(page);
    const painted = await paintedPixels(page);
    // Where focus was before the request.
    const pan = page.getByRole('button', { name: 'Pan', exact: true });
    await pan.focus();

    await runPaletteCommand(page, 'example tissue slide');
    const ask = page.getByRole('alertdialog', { name: 'Replace the open slide?' });
    await expect(ask).toBeVisible();
    await expect(ask).toContainText(`Your drawing on ${OWN} is not saved.`);
    await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(ask.getByRole('button', { name: 'Replace' })).toBeVisible();
    // Nothing is replaced while it asks.
    await expect(slideMeta(page)).toContainText(OWN);

    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    await expect(slideMeta(page)).toContainText(OWN);
    await expect(slideMeta(page)).not.toContainText(SLIDE);
    expect(await paintedPixels(page)).toBe(painted);
    await expect(pan).toBeFocused();
    // Esc is Cancel too.
    await runPaletteCommand(page, 'example tissue slide');
    await expect(ask).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(slideMeta(page)).toContainText(OWN);
    expect(errors).toEqual([]);
  });

  test('a drawn-on slide: Replace opens the example with focus on the next step', async ({ page }) => {
    await openPathology(page);
    await openOwnSlide(page, OWN);
    await paintStroke(page);
    await runPaletteCommand(page, 'example tissue slide');
    const ask = page.getByRole('alertdialog', { name: 'Replace the open slide?' });
    await ask.getByRole('button', { name: 'Replace' }).click();
    await expect(ask).toHaveCount(0);
    await expect(slideMeta(page)).toContainText(SLIDE, { timeout: 10_000 });
    await expect(runButton(page)).toBeFocused();
  });

  test('a drawn-on slide: Home\'s "Tissue slide" button asks too, and a slide of one\'s own is not step 1', async ({
    page,
  }) => {
    const errors = watchErrors(page);
    await openPathology(page);
    await openOwnSlide(page, OWN);
    await paintStroke(page);
    const painted = await paintedPixels(page);
    const home = page.getByRole('main', { name: 'Home' });
    const goHome = () => page.evaluate(() => void (window.location.hash = '#/home'));

    // Home, with the slide still open behind it. A slide of one's own is not the example:
    // "Open an example" is still the step to do, so its two buttons are there.
    await goHome();
    await expect(home).toBeVisible();
    await expect(checklist(page)).toContainText('0 of 5');
    const homeButton = home.getByTestId('home-example-slide');
    await expect(homeButton).toHaveCount(1);
    await expect(homeButton).toHaveText('Tissue slide');

    // The button makes the palette's request, so it asks before the drawing is lost.
    await homeButton.click();
    const ask = page.getByRole('alertdialog', { name: 'Replace the open slide?' });
    await expect(ask).toBeVisible();
    await expect(ask).toContainText(`Your drawing on ${OWN} is not saved.`);
    await expect(page).toHaveURL(/#\/review\/pathology\/open$/);
    await expect(slideMeta(page)).toContainText(OWN);
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    await expect(slideMeta(page)).toContainText(OWN);
    await expect(slideMeta(page)).not.toContainText(SLIDE);
    expect(await paintedPixels(page)).toBe(painted);

    // Asked again from Home, Replace opens the example with focus on the next step.
    await goHome();
    await expect(checklist(page)).toContainText('0 of 5');
    await homeButton.click();
    await ask.getByRole('button', { name: 'Replace' }).click();
    await expect(ask).toHaveCount(0);
    await expect(slideMeta(page)).toContainText(SLIDE, { timeout: 10_000 });
    await expect(runButton(page)).toBeFocused();
    // Now the example is open: step 1.
    await goHome();
    await expect(checklist(page)).toContainText('1 of 5');
    expect(errors).toEqual([]);
  });

  test('a model run on a slide of one\'s own is not Get started step 2', async ({ page }) => {
    await openPathology(page);
    // The example first: step 1, and its model is loaded.
    await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
    await expect(runButton(page)).toBeFocused({ timeout: 10_000 });
    // Then a slide of one's own, and the same model run on it.
    await panel(page).getByRole('radio', { name: 'Local' }).click();
    await openOwnSlide(page, OWN);
    await panel(page).getByRole('tab', { name: 'Run' }).click();
    // A plain JPEG says nothing about its scale: enter it, as the Run panel asks.
    await panel(page).getByLabel('Resolution').fill('4');
    await panel(page).getByRole('button', { name: 'Apply' }).click();
    await expect(slideMeta(page)).toContainText('4.000 µm/px');
    await panel(page).getByRole('button', { name: 'Run on whole slide' }).click();
    await expect.poll(() => greenPixels(page), { timeout: 60_000 }).toBeGreaterThan(1000);
    await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible();

    await page.evaluate(() => void (window.location.hash = '#/home'));
    const list = checklist(page);
    await expect(list).toContainText('1 of 5');
    // "Run a model on it" is the step to do next: it has the Start button.
    await expect(list.getByRole('button', { name: 'Start' })).toHaveAccessibleDescription('Run a model on it');
  });

  test('a slide with nothing drawn on it is replaced with no question', async ({ page }) => {
    await openPathology(page);
    await openOwnSlide(page, OWN);
    await runPaletteCommand(page, 'example tissue slide');
    await expect(slideMeta(page)).toContainText(SLIDE, { timeout: 10_000 });
    await expect(runButton(page)).toBeFocused();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });
});

test.describe('slide picker and errors', () => {
  test.use({ serviceWorkers: 'block' });

  for (const size of [
    { name: 'the default 300 px panel', viewport: { width: 1440, height: 900 }, narrow: false },
    { name: 'the narrowest panel (260 px)', viewport: { width: 1366, height: 768 }, narrow: true },
  ]) {
    test(`L-03: the picker's buttons stay inside its box at ${size.name}`, async ({ page }) => {
      await page.setViewportSize(size.viewport);
      await openPathology(page);
      if (size.narrow) {
        const handle = page.getByRole('separator', { name: 'Resize pathology panel' });
        await handle.focus();
        for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
        for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
      }
      const width = (await panel(page).boundingBox())!.width;
      expect(width).toBe(size.narrow ? 260 : 300);

      const open = panel(page).getByRole('button', { name: 'Open slide' });
      const folder = panel(page).getByRole('button', { name: 'Open folder' });
      const formats = panel(page).getByTestId('pathology-slide-formats');
      // The dashed drop box is the buttons' and the formats' common container.
      const box = panel(page).locator('div.border-dashed').filter({ has: page.getByRole('button', { name: 'Open slide' }) });
      await expect(box).toHaveCount(1);
      await expectInside(open, box);
      await expectInside(folder, box);
      await expectInside(formats, box);
      // The formats read as one paragraph, under the buttons.
      expect(await formats.evaluate((el) => el.tagName)).toBe('P');
      await expect(formats).toHaveText('OME-TIFF, TIFF, SVS, NDPI, SCN, BIF, MRXS, CZI, DICOM, OME-Zarr (folder), JPEG 2000, PNG, JPEG');
      const [o, f] = [(await open.boundingBox())!, (await formats.boundingBox())!];
      expect(f.y).toBeGreaterThanOrEqual(o.y + o.height);
      // Neither button's label is cut.
      for (const b of [open, folder]) {
        expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      expect(await panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  }

  test('E-03: a slide that cannot be opened is said once, names the file once, and has a 24 px dismiss', async ({ page }) => {
    await openPathology(page);
    await pickSlide(page, 'notes.txt');

    const problem = panel(page).getByTestId('pathology-error');
    await expect(problem).toHaveCount(1);
    const alert = problem.getByRole('alert');
    await expect(alert).toHaveText('notes.txt is not a supported slide.');
    // Once on the whole page: no second copy in a banner or a toast.
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(page.getByText('not a supported slide')).toHaveCount(1);
    const body = await page.locator('body').innerText();
    expect(body.split('notes.txt').length - 1).toBe(1);
    // The same inline message Radiology's panels use, under the picker.
    await expect(alert).toHaveClass(/text-body-sm/);
    await expect(alert).toHaveClass(/text-danger/);
    const open = panel(page).getByRole('button', { name: 'Open slide' });
    expect((await problem.boundingBox())!.y).toBeGreaterThan((await open.boundingBox())!.y);
    await expectInside(problem, panel(page));

    // The long explanation is one press away, and still does not repeat the name.
    const more = problem.getByRole('button', { name: 'Supported formats' });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(problem).not.toContainText('TAMIAS opens');
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(problem).toContainText('TAMIAS opens OME-TIFF, pyramidal TIFF, Aperio SVS');
    expect((await page.locator('body').innerText()).split('notes.txt').length - 1).toBe(1);

    // Dismiss: at least 24 x 24 px, by keyboard, and focus goes back to the picker.
    const dismiss = problem.getByRole('button', { name: 'Dismiss', exact: true });
    const size = (await dismiss.boundingBox())!;
    expect(size.width).toBeGreaterThanOrEqual(24);
    expect(size.height).toBeGreaterThanOrEqual(24);
    expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await dismiss.focus();
    await page.keyboard.press('Enter');
    await expect(problem).toHaveCount(0);
    await expect(open).toBeFocused();
  });

  test('E-03: a long file name is cut in the middle, whole on request, and stays inside the panel', async ({ page }) => {
    await openPathology(page);
    const name = `scan_${'left_lower_lobe_'.repeat(7)}level_3_recut_final.txt`;
    expect(name.length).toBeGreaterThan(120);
    await pickSlide(page, name);

    const problem = panel(page).getByTestId('pathology-error');
    const shown = `${name.slice(0, 24)}…${name.slice(-28)}`;
    await expect(problem.getByRole('alert')).toHaveText(`${shown} is not a supported slide.`);
    await expect(problem.getByTitle(name)).toHaveText(shown);
    await expectInside(problem, panel(page));
    expect(await panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    // Opening the disclosure gives the whole name, wrapped, still inside the panel.
    await problem.getByRole('button', { name: 'Supported formats' }).click();
    await expect(problem.getByRole('alert')).toHaveText(`${name} is not a supported slide.`);
    await expectInside(problem, panel(page));
    expect(await panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test('E-03: a file name with markup is shown as text; nothing is made from it', async ({ page }) => {
    await openPathology(page);
    const name = '<img src=x onerror=window.__fromName=1>.txt';
    await pickSlide(page, name);
    const problem = panel(page).getByTestId('pathology-error');
    const alert = problem.getByRole('alert');
    await expect(alert).toHaveText(`${name} is not a supported slide.`);
    // The name is one text node in its own isolate; no element came from it.
    await expect(alert.locator('bdi')).toHaveText(name);
    expect(await alert.evaluate((el) => el.querySelectorAll('img, [onerror]').length)).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __fromName?: number }).__fromName)).toBeUndefined();
    expect(await page.locator('img[src="x"]').count()).toBe(0);
    expect(await readsLeftToRight(alert)).toBe(true);
  });

  test('E-03: a direction override in a file name cannot turn the sentence around, now or for the next file', async ({ page }) => {
    await openPathology(page);
    // Looks like "a…exe.jpg" when the override is obeyed.
    await pickSlide(page, 'a\u202egpj.exe.txt');
    const problem = panel(page).getByTestId('pathology-error');
    const alert = problem.getByRole('alert');
    // The control shows as a placeholder; the name sits in its own isolate.
    await expect(alert).toHaveText('a\ufffdgpj.exe.txt is not a supported slide.');
    await expect(alert.locator('bdi')).toHaveText('a\ufffdgpj.exe.txt');
    expect(await readsLeftToRight(alert)).toBe(true);

    // The next problem reads in order too.
    await pickSlide(page, 'notes.txt');
    await expect(alert).toHaveText('notes.txt is not a supported slide.');
    expect(await readsLeftToRight(alert)).toBe(true);
  });

  test('E-03: a damaged slide keeps its reason in the sentence and the advice behind "What to try"', async ({ page }) => {
    await openPathology(page);
    const chooser = page.waitForEvent('filechooser');
    await panel(page).getByRole('button', { name: 'Open slide' }).click();
    await (await chooser).setFiles({
      name: 'broken.svs',
      buffer: Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00, 0xff, 0xff, 0xff, 0x7f]), Buffer.alloc(64)]),
      mimeType: 'application/octet-stream',
    });
    const problem = panel(page).getByTestId('pathology-error');
    await expect(problem.getByRole('alert')).toHaveText(/^Aperio SVS file broken\.svs could not be opened: \S[^\n]*$/);
    await expect(problem).not.toContainText('Common causes');
    await expect(problem).not.toContainText('bioformats2raw');
    await problem.getByRole('button', { name: 'What to try' }).click();
    await expect(problem).toContainText('bioformats2raw');
    // A problem shown while Examples is selected sits under the example row instead.
    await panel(page).getByRole('radio', { name: 'Examples' }).click();
    await expectInside(problem, panel(page));
    expect((await problem.boundingBox())!.y).toBeGreaterThan((await exampleRow(page).boundingBox())!.y);
  });
});

test.describe('offline', () => {
  test('the example slide comes with the app: it is precached and opens with no network', async ({ page, context }) => {
    test.setTimeout(180_000);
    // The built service worker lists the image, so it is on the device after the first visit.
    expect(readFileSync('dist/sw.js', 'utf8')).toMatch(/assets\/colon_he_cptac_coad-[\w-]+\.jpg/);

    await page.goto('/#/review/pathology/open');
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), {
        timeout: 90_000,
      })
      .toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId('pathology-viewer')).toBeVisible();
    await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
    await expect(slideMeta(page)).toContainText(SLIDE, { timeout: 30_000 });
    await expect(slideMeta(page)).toContainText('2,560 × 1,024 px');
    await expect(runButton(page)).toBeFocused();
  });
});
