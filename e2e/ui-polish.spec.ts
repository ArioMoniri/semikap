import { expect, test, type Locator, type Page } from '@playwright/test';
import { addModelSheet, dropFiles, example } from './fixtures/ohif';

/**
 * UI polish after Phase 3 (#119), at the default 1440 × 900: a licence id on
 * one line, one Settings group that looks current, the Readers vs AI header
 * and chip line, Monitor's plain names, the Decision-aware buttons on one
 * line and the Overview's date range on one line.
 */

/** Line boxes of an inline element's text: 1 when it does not wrap. */
const lines = (l: Locator) => l.evaluate((el) => el.getClientRects().length);

/** Library › Models with the three example models, the first open in Details (the table at its narrowest). */
async function libraryWithModels(page: Page): Promise<Locator> {
  await page.goto('/#/library/models');
  const library = page.getByRole('main', { name: 'Library' });
  for (const f of ['liver_vessel_band', 'avm_vessel_bandpass', 'threshold_seg']) {
    await page.getByTestId('library-add').first().click();
    const sheet = addModelSheet(page);
    await dropFiles(sheet.getByTestId('model-dropzone'), [example(`${f}.onnx`), example(`${f}.json`)]);
    await expect(sheet.getByTestId('add-model-save')).toHaveText('Add to Library', { timeout: 30_000 });
    await sheet.getByTestId('add-model-save').click();
    await expect(sheet).toBeHidden();
  }
  await library.getByTestId('library-row').first().getByRole('button').first().click();
  await expect(page.getByRole('complementary', { name: 'Details' }).getByTestId('model-details')).toBeVisible();
  return library;
}

test('Library: a licence id stays on one line in the table', async ({ page }) => {
  const library = await libraryWithModels(page);
  const licences = library.getByTestId('library-licence');
  await expect(licences).toHaveCount(3);
  for (const l of await licences.all()) {
    await expect(l).toHaveText('CC0-1.0');
    expect(await lines(l)).toBe(1);
  }
});

test('Settings: only the current page looks current, also while another is under the pointer', async ({ page }) => {
  await page.goto('/#/settings');
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const current = nav.getByRole('link', { name: 'Appearance', exact: true });
  const other = nav.getByRole('link', { name: 'Labels', exact: true });
  await expect(current).toHaveAttribute('aria-current', 'page');
  await other.hover();
  const style = (l: Locator) => l.evaluate((el) => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
  const [cur, hov] = [await style(current), await style(other)];
  // The current page is the only one in the accent colour; a hovered page is not.
  const accent = await page.locator('[data-rail-item="settings"]').evaluate((el) => getComputedStyle(el).color);
  expect(cur.color).toBe(accent);
  expect(hov.color).not.toBe(accent);
  expect(hov.background).not.toBe(cur.background);
});

async function runExampleReads(page: Page): Promise<Locator> {
  const setup = page.getByRole('region', { name: 'New comparison', exact: true });
  await page.goto('/#/evaluate/new/type');
  await setup.getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup.getByRole('button', { name: /^Next: choose the cases/ }).click();
  await setup.getByRole('button', { name: 'Use the example reads' }).click();
  await setup.getByRole('button', { name: /^Next: choose the models/ }).click();
  await setup.getByRole('checkbox', { name: /^Example AI/ }).check();
  await setup.getByRole('button', { name: /^Next: review and run/ }).click();
  await setup.getByRole('button', { name: /^Run comparison/ }).click();
  const result = page.getByRole('region', { name: 'Readers vs Example AI', exact: true });
  await expect(result.getByTestId('readers-sentence')).toBeVisible();
  return result;
}

test('Readers vs AI: a short header line and a separator before each part of the chip line', async ({ page }) => {
  const result = await runExampleReads(page);
  await expect(page.locator('[data-testid="page-description"]:visible')).toHaveText(/^Readers vs AI · 4 readers · 40 cases · Example reads · saved \d{4}-\d{2}-\d{2}$/);
  const meta = result.getByTestId('readers-meta');
  await expect(meta).toHaveText('Not clearly different from the readers · 4 readers, 40 cases the AI is judged on · Example: made-up reads');
});

test('Monitor › Agreement: the running-total limit and gradual shift check by their plain names', async ({ page }) => {
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel).toContainText('200 exams');
  const options = panel.getByRole('button', { name: /^Options/ });
  await expect(options).toContainText('running-total limit 4');
  await expect(options).not.toContainText('CUSUM');
  const drift = panel.getByTestId('monitoring-alarms-output');
  // innerText leaves out the closed glossary tips, so this is the text on screen.
  await expect.poll(() => drift.innerText()).toContain('running-total limit passed on');
  await expect.poll(() => drift.innerText()).toContain('gradual shift check fired on');
  expect(await panel.innerText()).not.toMatch(/CUSUM limit|Bernoulli CUSUM|Page-Hinkley/);
  // The technical name is one step away, in the Term.
  await expect(drift.getByRole('button', { name: /running-total limit/i }).first()).toBeVisible();
  await options.click();
  await expect(panel.getByLabel('Alarm limit: Running-total limit (CUSUM h)')).toHaveValue('4');
});

test('Leaderboard › Decision-aware scoring: Load example sits beside Choose file…', async ({ page }) => {
  await page.goto('/#/evaluate/leaderboard');
  await page.getByRole('button', { name: 'Try with example data' }).click();
  const paired = page.locator('section[aria-label="Paired model comparison"]');
  const choose = paired.getByRole('button', { name: 'Choose file…' });
  const load = paired.getByRole('button', { name: 'Load example' });
  await load.scrollIntoViewIfNeeded();
  const [a, b] = [(await choose.boundingBox())!, (await load.boundingBox())!];
  expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThanOrEqual(2);
});

test('Monitor › Overview: the latest 30 days fit on one line', async ({ page }) => {
  await page.goto('/#/monitor/overview');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByRole('button', { name: 'Use the sample records' }).click();
  const range = page.getByTestId('monitor-last30');
  await expect(range).toHaveText('28 May to 26 Jun 2024');
  expect(await lines(range)).toBe(1);
});

test('Monitor › Alerts: the running-total limit and gradual shift by their plain names, as in Agreement', async ({ page }) => {
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel).toContainText('200 exams');
  await panel.getByRole('button', { name: /Review in Alerts/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  const stop = panel.getByTestId('monitoring-stop-rules');
  for (const g of await stop.getByTestId('stop-rule-group').all()) {
    const closed = g.getByRole('button', { expanded: false }).first();
    if (await closed.count()) await closed.click();
  }
  const methods = stop.getByTestId('firing-evidence');
  await expect(methods.first()).toBeVisible();
  // innerText leaves out the closed glossary tips, which keep the technical names.
  const shown = await page.locator('body').innerText();
  expect(shown).toContain('running-total limit 4');
  expect(shown).toContain('or a gradual shift');
  expect(shown).toMatch(/Method\s+Running-total limit/);
  expect(shown).toMatch(/Method\s+Gradual shift check/);
  expect(shown).not.toMatch(/CUSUM|Page-Hinkley|\(PSI\)/);
  await expect(stop.getByRole('button', { name: 'Running-total limit', exact: true }).first()).toHaveAccessibleDescription(/CUSUM/);
});

test.describe('at 1024 px', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('Readers vs AI: the reference line wraps as left-aligned text, its Term on a short phrase', async ({ page }) => {
    const result = await runExampleReads(page);
    const line = result.getByTestId('readers-reference');
    const term = line.getByRole('button', { name: 'the other readers’ majority', exact: true });
    await expect(term).toBeVisible();
    const box = await term.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      align: getComputedStyle(el).textAlign,
    }));
    expect(box.height).toBeLessThan(box.lineHeight * 1.5);
    expect(box.align).toBe('left');
    expect(await line.innerText()).toMatch(/^Each reader is scored against the other readers’ majority, and the AI against that same majority/);
  });

  test('Monitor › Alerts: no Term in the rules table wraps onto a line of its own', async ({ page }) => {
    await page.goto('/#/monitor/alerts');
    await page.getByTestId('monitoring-panel').getByRole('button', { name: '4 built-in rules are ready' }).click();
    const list = page.getByTestId('stop-rule-list');
    for (const name of ['running-total limit 4', 'gradual shift', 'mix shift of 0.25 or more']) {
      const t = list.getByRole('button', { name, exact: true }).first();
      const h = await t.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      expect(h, name).toBeLessThan(1.5);
    }
  });

  test('Library: the models table fits; columns left out say where they are', async ({ page }) => {
    const library = await libraryWithModels(page);
    const table = library.getByRole('table', { name: 'Models' });
    const fits = await table.evaluate((t) => t.parentElement!.scrollWidth <= t.parentElement!.clientWidth);
    expect(fits).toBe(true);
    for (const name of ['Name', 'Kind', 'Licence', 'Check']) await expect(table.getByRole('columnheader', { name })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Source' })).toBeHidden();
    await expect(table.getByRole('columnheader', { name: 'Added' })).toBeHidden();
    await expect(library.getByTestId('library-hidden-columns')).toHaveText('Source and date added are in Details.');
  });
});

test('Library at 1440 px: all six columns fit, with no note', async ({ page }) => {
  const library = await libraryWithModels(page);
  const table = library.getByRole('table', { name: 'Models' });
  expect(await table.evaluate((t) => t.parentElement!.scrollWidth <= t.parentElement!.clientWidth)).toBe(true);
  for (const name of ['Name', 'Kind', 'Licence', 'Source', 'Added', 'Check']) await expect(table.getByRole('columnheader', { name })).toBeVisible();
  await expect(library.getByTestId('library-hidden-columns')).toBeHidden();
});
