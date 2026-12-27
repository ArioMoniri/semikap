import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { openShippedExample, waitForViewer } from './fixtures/ohif';

/**
 * UI test round 1 (#270): the findings fixed here, each checked the way the
 * tester found it. Real images only: the chest CT that comes with the app and
 * the colon H&E slide (examples/pathology). The example comparison is the
 * app's own 24-case example table.
 */

const SLIDE = 'examples/pathology/colon_he_cptac_coad.jpg';
const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const palette = (page: Page) => page.getByRole('dialog', { name: 'Command palette' });

/** File pickers through an <input type=file>, so Playwright sees the chooser (as e2e/pathology.spec.ts does). */
async function plainFilePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showDirectoryPicker;
  });
}

/** The 24 px hit-size floor (WCAG 2.5.8) for a stand-alone control. */
async function expectHitHeight(l: Locator, name: string) {
  const h = await l.evaluate((el) => el.getBoundingClientRect().height);
  expect(h, `${name}: hit height`).toBeGreaterThanOrEqual(24);
}

/** Line boxes of a block's text, from its height and line height. */
const textLines = (l: Locator) =>
  l.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top)));
    return tops.size;
  });

async function openPalette(page: Page) {
  const field = palette(page).getByRole('combobox', { name: 'Search or run a command' });
  await expect(async () => {
    if (!(await palette(page).isVisible())) await page.keyboard.press('Control+K');
    await expect(field).toBeFocused({ timeout: 1000 });
  }).toPass();
  return field;
}

/** Runs the 24-case example at Review and run; returns the result page's URL. */
async function runExample(page: Page): Promise<string> {
  await expect(setup(page).getByText('Step 4 of 4')).toBeVisible({ timeout: 60_000 });
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/, { timeout: 120_000 });
  return page.url();
}

test.describe('the example comparison gives a verdict (#270 finding 1)', () => {
  test('Home: "Try the example comparison" builds the 24-case comparison, and Summary has a verdict', async ({ page }) => {
    await page.goto('/#/home');
    const link = page.getByTestId('home-example-compare');
    await expectHitHeight(link, 'Try the example comparison');
    await link.click();
    await runExample(page);
    const answer = page.getByTestId('comparison-answer');
    await expect(answer.getByTestId('verdict-sentence')).toBeVisible();
    await expect(answer).toContainText('24 cases');
    await expect(answer).not.toContainText('Too few cases');
  });

  test('the palette: "Compare the two example models" opens the same example', async ({ page }) => {
    await page.goto('/#/home');
    const field = await openPalette(page);
    await field.fill('Compare the two example models');
    await page.keyboard.press('Enter');
    await expect(setup(page).getByText('Step 4 of 4')).toBeVisible({ timeout: 60_000 });
    await expect(setup(page)).toContainText('nnUNet-3d');
    await expect(setup(page)).toContainText('UNet-baseline');
    await expect(setup(page)).toContainText('24');
  });
});

test.describe('Radiology top bar at 1024 px (#270 finding 2)', () => {
  test.setTimeout(240_000);

  test('the series size and spacing stay on screen, and the note shows the whole text by keyboard and click', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    await openShippedExample(page);
    const status = study(page);
    await expect(status).toContainText(EXAMPLE_CT.dimsText);
    // The details are drawn inside the bar, whole: not clipped away to a hover tooltip.
    const shown = await status.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const d = el.querySelector<HTMLElement>('[data-study-details]')!.getBoundingClientRect();
      const bar = document.querySelector('header')!.getBoundingClientRect();
      return d.width > 0 && d.top >= box.top - 0.5 && d.bottom <= box.bottom + 0.5 && d.right <= box.right + 0.5 && d.bottom <= bar.bottom;
    });
    expect(shown).toBe(true);

    // Keyboard: the note takes focus and shows the patient text and the series with its size and spacing.
    const note = page.getByRole('note', { name: 'Patient and study' });
    const pop = note.locator('[data-study-popover]');
    await note.focus();
    await expect(pop).toBeVisible();
    await expect(pop.locator('[data-study-full]')).toHaveText('Patient ID not in the file · Study and series not in the file');
    await expect(pop.locator('[data-study-series]')).toContainText(EXAMPLE_CT.fileName);
    await expect(pop.locator('[data-study-series]')).toContainText(EXAMPLE_CT.dimsText);
    // Enter puts it away and brings it back; Escape puts it away.
    await page.keyboard.press('Enter');
    await expect(pop).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(pop).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
    // A click (or a tap) opens it with no hover, and a click elsewhere closes it.
    await page.locator('main').first().focus();
    await page.mouse.move(5, 600);
    await note.click();
    await page.mouse.move(5, 600);
    await expect(pop).toBeVisible();
    await page.mouse.click(5, 600);
    await expect(pop).toBeHidden();
  });

  test('on a touch screen a tap opens the note', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 700 }, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    await openShippedExample(page);
    const note = page.getByRole('note', { name: 'Patient and study' });
    await note.tap();
    await expect(note.locator('[data-study-series]')).toBeVisible();
    await expect(note.locator('[data-study-series]')).toContainText(EXAMPLE_CT.dimsText);
    await ctx.close();
  });
});

test('Pathology: "Choose a slide" opens the file picker, and the chosen slide opens (#270 finding 4)', async ({ page }) => {
  test.setTimeout(180_000);
  await plainFilePickers(page);
  await page.goto('/#/review/pathology/open');
  const empty = page.getByRole('main', { name: 'Pathology' });
  const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
  await empty.getByRole('button', { name: 'Choose a slide' }).click();
  await (await chooser).setFiles({ name: 'colon_he_cptac_coad.jpg', mimeType: 'image/jpeg', buffer: readFileSync(SLIDE) });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg', { timeout: 60_000 });
  await expect(page.getByRole('radio', { name: 'Local' })).toBeChecked();
});

test('Profiles: the only, active profile cannot be deleted and says why; Create profile says why it is off (#270 findings 5, 8)', async ({ page }) => {
  await page.goto('/#/home');
  const picker = page.locator('[data-profile-picker]');
  await picker.click();
  const menu = page.getByRole('dialog', { name: 'Profiles' });
  const trash = menu.getByRole('button', { name: /^Delete profile / });
  await expect(trash).toHaveCount(1);
  await expect(trash).toBeDisabled();
  const reason = 'The only profile can’t be deleted. Create another one first.';
  await expect(trash).toHaveAttribute('title', reason);
  await expect(trash).toHaveAccessibleDescription(reason);
  await expect(menu.getByText(reason)).toBeVisible();

  const create = menu.getByRole('button', { name: 'Create profile' });
  await expect(create).toBeDisabled();
  await expect(create).toHaveAccessibleDescription('Type a name for the new profile first.');
  await expect(menu.getByText('Type a name for the new profile first.')).toBeVisible();

  // With a second profile, each one can be deleted, and the icon says what it does.
  await menu.getByRole('textbox', { name: 'New profile name' }).fill('Second');
  await expect(create).toBeEnabled();
  await create.click();
  await expect(picker).toHaveAccessibleName('Profile: Second');
  if (!(await menu.isVisible())) await picker.click();
  const both = menu.getByRole('button', { name: /^Delete profile / });
  await expect(both).toHaveCount(2);
  for (const b of await both.all()) {
    await expect(b).toBeEnabled();
    await expect(b).toHaveAttribute('title', /^Delete profile /);
  }
  await expect(menu.getByText(reason)).toHaveCount(0);
});

test('stand-alone text links are at least 24 px high (#270 finding 6)', async ({ page }) => {
  await page.goto('/#/home');
  const home = page.getByRole('main', { name: 'Home' });
  await expectHitHeight(home.getByRole('button', { name: 'More tasks' }), 'More tasks');
  await expectHitHeight(home.getByRole('button', { name: 'Hide this list' }), 'Hide this list');

  await page.goto('/#/evaluate/new/review?example=segmentation');
  const result = await runExample(page);
  const answer = page.getByTestId('comparison-answer');
  await expectHitHeight(answer.getByRole('button', { name: 'Details' }), 'Details');
  await expectHitHeight(page.getByRole('button', { name: 'Check subgroups' }), 'Check subgroups');

  await page.goto(result.replace(/summary$/, 'cases'));
  const cases = page.locator('button[data-case]');
  await expect(cases.first()).toBeVisible();
  for (const c of (await cases.all()).slice(0, 5)) await expectHitHeight(c, `case ${await c.textContent()}`);
});

test('disabled Run on visible area and Score against reference say why (#270 finding 8)', async ({ page }) => {
  await page.goto('/#/review/pathology/run');
  const visible = page.getByRole('button', { name: 'Run on visible area' });
  await expect(visible).toBeDisabled();
  await expect(visible).toHaveAttribute('title', 'Open a slide first.');
  await expect(visible).toHaveAccessibleDescription('Open a slide first.');

  await page.goto('/#/evaluate/score');
  const score = page.getByRole('button', { name: 'Score against reference' });
  await expect(score).toBeDisabled();
  await expect(score).toHaveAccessibleDescription('Run a model or choose a viewer segmentation first.');
  await expect(page.getByText('Run a model or choose a viewer segmentation first.')).toBeVisible();
});

for (const width of [1024, 1440, 1920]) {
  test(`comparison tables at ${width} px: the Difference header on two lines at most, names never split at a hyphen (#270 finding 9)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/#/evaluate/new/review?example=segmentation');
    await runExample(page);
    const nav = page.getByRole('complementary', { name: 'Evaluate navigation' });
    const navWidth = await nav.evaluate((el) => el.getBoundingClientRect().width);
    // The page list gives the tables room below 1280 px.
    if (width < 1280) expect(navWidth).toBeLessThan(240);
    else expect(navWidth).toBe(240);

    for (const tab of ['Summary', 'Statistics'] as const) {
      await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
      const table = page.getByRole('table', { name: 'Headline measures' });
      await expect(table).toBeVisible();
      const diff = table.getByTestId('difference-header');
      expect(await textLines(diff), `${tab}: Difference header lines`).toBeLessThanOrEqual(2);
      // Each hyphenated name is on one line wherever it appears in the header.
      for (const name of await table.locator('thead [data-model-name] span').all()) {
        expect(await name.evaluate((el) => el.getClientRects().length), `${tab}: ${await name.textContent()}`).toBe(1);
      }
      // Names are whole, not cut short to a hover tooltip.
      for (const th of await table.locator('thead th').all()) {
        expect(await th.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await expect(table.locator('thead')).toContainText('UNet-baseline');
      // The table fits beside the page list.
      expect(await table.evaluate((el) => el.getBoundingClientRect().right <= document.documentElement.clientWidth)).toBe(true);
    }
  });
}

test('icon-only Close and Dismiss buttons have tooltips (#270 finding 10)', async ({ page }) => {
  await plainFilePickers(page);
  await page.goto('/#/home');
  const field = await openPalette(page);
  await field.fill('Show keyboard shortcuts');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: /shortcuts/i });
  await expect(dialog.getByRole('button', { name: 'Close' })).toHaveAttribute('title', 'Close');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();

  // A slide that cannot be read: the message under Open has a Dismiss with its tooltip.
  await page.goto('/#/review/pathology/open');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name: 'not-a-slide.svs', mimeType: 'application/octet-stream', buffer: Buffer.from('not a slide') });
  const dismiss = page.getByRole('complementary', { name: 'Pathology panel' }).getByRole('button', { name: 'Dismiss' });
  await expect(dismiss).toBeVisible({ timeout: 30_000 });
  await expect(dismiss).toHaveAttribute('title', 'Dismiss');
});

test('"More examples" is not offered while the examples list is already beside the viewer (#270 finding 11)', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const viewer = page.getByRole('region', { name: 'Image viewer' });
  await page.getByRole('radio', { name: 'Local' }).click();
  await expect(viewer.getByRole('button', { name: 'More examples' })).toBeVisible();
  await viewer.getByRole('button', { name: 'More examples' }).click();
  await expect(page.getByRole('radio', { name: 'Examples' })).toBeChecked();
  await expect(viewer.getByRole('button', { name: 'More examples' })).toHaveCount(0);
  await expect(viewer.getByRole('button')).toHaveText(['Choose files', 'Open the example']);
});

test('after the CT example, the tissue slide example is still one click from Home (#270 finding 12)', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/#/home');
  const start = page.getByRole('region', { name: 'Get started' });
  await start.getByTestId('home-example-ct').click();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  await page.goto('/#/home');
  await expect(start.getByTestId('home-example-ct')).toHaveCount(0);
  const again = start.getByTestId('home-example-slide-again');
  await expect(again).toHaveText('Open the tissue slide example');
  await expectHitHeight(again, 'Open the tissue slide example');
  await again.click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad', { timeout: 60_000 });
});

test('"Forget records", "Choose model files" and "List collections" are drawn as buttons (#270 finding 13)', async ({ page }) => {
  test.setTimeout(180_000);
  const look = (l: Locator) =>
    l.evaluate((el) => {
      const s = getComputedStyle(el);
      return { border: parseFloat(s.borderTopWidth), underline: s.textDecorationLine.includes('underline'), color: s.color };
    });
  await page.goto('/#/monitor/overview');
  await page.getByTestId('monitoring-panel').getByRole('button', { name: 'Use the sample records' }).click();
  await expect(page.getByTestId('monitoring-panel')).toContainText('200 exams');
  // The records line, with Forget records, is on Agreement.
  await page.getByRole('navigation', { name: 'Monitor' }).getByRole('button', { name: /^Agreement/ }).click();
  const forget = page.getByRole('button', { name: 'Forget records' });
  await expect(forget).toBeVisible();
  const f = await look(forget);
  expect(f.border).toBeGreaterThan(0);
  // Destructive: drawn in the danger colour, as Delete is.
  const dangerHere = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.className = 'text-danger';
    document.body.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  expect(f.color).toBe(dangerHere);

  await page.goto('/#/review/radiology/segment');
  await waitForViewer(page);
  const choose = page.getByRole('button', { name: 'Choose model files' });
  await expect(choose).toBeVisible();
  expect(await look(choose)).toMatchObject({ underline: false });
  expect((await look(choose)).border).toBeGreaterThan(0);

  await page.goto('/#/review/radiology/open');
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  const list = page.getByRole('button', { name: 'List collections' });
  await expect(list).toBeVisible();
  expect((await look(list)).border).toBeGreaterThan(0);
});
