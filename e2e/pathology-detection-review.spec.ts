import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Reviewing a product's detections (#370) on the real example H&E section
 * (CPTAC-COAD, IDC, CC BY 4.0), with the four product points of
 * tests/fixtures/pathology/overlay-points-px.geojson (on the section's tissue).
 *
 * The reader's name is entered once; the review goes to each detection in
 * turn; A accepts, X rejects, 2 relabels to class 2, U undoes; each change is
 * listed with the reader and the time; an accepted detection is drawn in
 * class 1's colour, and a new colour for class 1 redraws it; the saved file
 * holds the classes, decisions and changes, and no file or product name; and
 * nothing else the app keeps changes.
 */

test.use({ serviceWorkers: 'block' });

const POINTS = 'tests/fixtures/pathology/overlay-points-px.geojson';
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const review = (page: Page) => page.getByTestId('detection-review');

async function openExample(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 µm/px');
}

/** Pixels of one colour on the vector canvas. */
const inkOf = (page: Page, rgb: [number, number, number]) =>
  page.evaluate((rgb) => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-vector-canvas"]')!;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 200 && Math.hypot(d[i]! - rgb[0], d[i + 1]! - rgb[1], d[i + 2]! - rgb[2]) <= 30) n++;
    return n;
  }, rgb);

test('review a product: accept, reject, relabel and undo by key, each change with the reader and time, the classes drawn, the file saved', async ({ page }) => {
  test.setTimeout(180_000);
  await openExample(page);
  await panel(page).getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: 'Pixels' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Add product' }).click();
  await (await chooser).setFiles({ name: 'Vendor Alpha cells.geojson', mimeType: 'application/geo+json', buffer: readFileSync(POINTS) });
  await expect(page.getByTestId('pathology-overlay-legend')).toContainText('Product 1');
  const kept = await page.evaluate(() => JSON.stringify(Object.entries({ ...localStorage }).filter(([k]) => k !== 'tamias.pathology.reader').sort()));

  // A decision needs the reader's name.
  await review(page).getByRole('button', { name: 'Review Product 1' }).click();
  const current = review(page).getByRole('status', { name: 'Current detection' });
  await expect(current).toHaveText('Detection 1 of 4: Not decided');
  await page.keyboard.press('a');
  await expect(review(page).getByRole('alert').or(review(page).getByText('Enter your name as the reader first'))).toBeVisible();
  await review(page).getByRole('textbox', { name: /Reader/ }).fill('Reader A');

  // A accepts and moves on; X rejects; 2 relabels to class 2; U puts the last back.
  await review(page).getByRole('button', { name: 'Accept (A)' }).focus();
  await page.keyboard.press('a');
  await expect(current).toHaveText('Detection 2 of 4: Not decided');
  await page.keyboard.press('x');
  await page.keyboard.press('2');
  await expect(current).toHaveText('Detection 4 of 4: Not decided');
  const summary = review(page).getByRole('status', { name: 'Review summary' });
  await expect(summary).toHaveText('1 accepted, 1 rejected, 1 relabelled, 1 not decided.');
  await page.keyboard.press('u');
  await expect(current).toHaveText('Detection 3 of 4: Not decided');
  await expect(summary).toHaveText('1 accepted, 1 rejected, 0 relabelled, 2 not decided.');
  const changes = review(page).getByRole('list', { name: 'Changes' });
  await expect(changes.getByRole('listitem').first()).toContainText('Detection 3: Relabelled as Class 2 → Not decided, Reader A');
  await expect(changes.getByRole('listitem')).toHaveCount(4);
  // P goes back; Shift+N goes to the next one not decided.
  await page.keyboard.press('p');
  await expect(current).toHaveText('Detection 2 of 4: Rejected');
  await page.keyboard.press('Shift+N');
  await expect(current).toHaveText('Detection 3 of 4: Not decided');

  // The accepted detection is drawn in class 1's colour; a new colour redraws it.
  const blue: [number, number, number] = [0x00, 0x72, 0xb2];
  await page.mouse.move(1, 1);
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await expect.poll(() => inkOf(page, blue)).toBeGreaterThan(10);
  await review(page).getByRole('textbox', { name: 'Class 1 name' }).fill('Tumour cell');
  await review(page).locator('input[aria-label="Class 1 colour"]').fill('#e69f00');
  await expect.poll(() => inkOf(page, [0xe6, 0x9f, 0x00])).toBeGreaterThan(10);
  await expect.poll(() => inkOf(page, blue)).toBe(0);

  // The file: classes, decisions and every change; the layer by its place only.
  const download = page.waitForEvent('download');
  await review(page).getByRole('button', { name: 'Save the review' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('detection-review-product-1.json');
  const text = readFileSync((await file.path())!, 'utf8');
  expect(text).not.toMatch(/Vendor|Alpha|geojson|colon/i);
  const saved = JSON.parse(text);
  expect(saved).toMatchObject({
    format: 'tamias.detection-review.v1',
    layer: 'Product 1',
    detections: 4,
    summary: { accepted: 1, rejected: 1, relabelled: 0, open: 2 },
    decisions: [
      { item: 0, action: 'accept' },
      { item: 1, action: 'reject' },
    ],
  });
  expect(saved.classes[0]).toEqual({ name: 'Tumour cell', color: '#e69f00', marker: 'circle' });
  expect(saved.changes).toHaveLength(4);
  for (const c of saved.changes) {
    expect(c.author).toBe('Reader A');
    expect(Number.isNaN(Date.parse(c.at))).toBe(false);
  }

  // Nothing else the app keeps changed; the reader's name is kept on this device.
  expect(await page.evaluate(() => JSON.stringify(Object.entries({ ...localStorage }).filter(([k]) => k !== 'tamias.pathology.reader').sort()))).toBe(kept);
  expect(await page.evaluate(() => localStorage.getItem('tamias.pathology.reader'))).toBe('Reader A');
});

test('a class list saves and loads as a file, and a wrong one is refused with the reason', async ({ page }, info) => {
  await openExample(page);
  await review(page).getByRole('button', { name: 'Add class' }).click();
  await review(page).getByRole('textbox', { name: 'Class 3 name' }).fill('Lymphocyte');
  const download = page.waitForEvent('download');
  await review(page).getByRole('button', { name: 'Save list' }).click();
  const list = JSON.parse(readFileSync((await (await download).path())!, 'utf8'));
  expect(list.classes.map((c: { name: string }) => c.name)).toEqual(['Class 1', 'Class 2', 'Lymphocyte']);
  // Load a list of two.
  const two = info.outputPath('two.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(two, JSON.stringify({ format: 'tamias.class-list.v1', classes: [{ name: 'Positive', color: '#D55E00', marker: 'square' }, { name: 'Negative', color: '#0072b2' }] }));
  let chooser = page.waitForEvent('filechooser');
  await review(page).getByRole('button', { name: 'Load list' }).click();
  await (await chooser).setFiles(two);
  await expect(review(page).getByRole('textbox', { name: 'Class 1 name' })).toHaveValue('Positive');
  await expect(review(page).getByRole('textbox', { name: 'Class 3 name' })).toHaveCount(0);
  const bad = info.outputPath('bad.json');
  writeFileSync(bad, JSON.stringify({ format: 'tamias.class-list.v1', classes: [{ name: 'A', color: 'red' }] }));
  chooser = page.waitForEvent('filechooser');
  await review(page).getByRole('button', { name: 'Load list' }).click();
  await (await chooser).setFiles(bad);
  await expect(review(page)).toContainText('Class 1 ("A") needs a colour as #rrggbb.');
  await expect(review(page).getByRole('textbox', { name: 'Class 1 name' })).toHaveValue('Positive');
});
