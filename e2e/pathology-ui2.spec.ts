import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Pathology viewer findings of UI test round 2 (findings 6, 8, 10), on the
 * real example H&E section (CPTAC-COAD, IDC, CC BY 4.0, 2560 × 1024 px),
 * opened as a file of one's own so that its µm per pixel is not known.
 * Every reading of the view waits for the viewer's settled state (data-view).
 */

test.use({ serviceWorkers: 'block' });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const settled = (page: Page) => expect(viewer(page)).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });

async function openOwnSlide(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name: 'section.jpg', mimeType: 'image/jpeg', buffer: readFileSync('examples/pathology/colon_he_cptac_coad.jpg') });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('resolution unknown');
  await settled(page);
}

async function openOverlay(page: Page, button: 'Open reference' | 'Add product', name: string, buffer: Buffer): Promise<void> {
  await panel(page).getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: 'Pixels' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: button }).click();
  await (await chooser).setFiles({ name, mimeType: 'application/geo+json', buffer });
  await expect(page.getByTestId('pathology-overlay-legend')).not.toContainText('reading');
}

/** A reference outline along the slide's own edges, so the slide's extent on screen can be read off the overlay. */
const SLIDE_EDGE = Buffer.from(
  JSON.stringify({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[1, 1], [2559, 1], [2559, 1023], [1, 1023], [1, 1]]] }, properties: {} }],
  })
);

/** The box around the reference colour (#F0E442) on the vector canvas, in canvas pixels, and the canvas size. */
async function referenceExtent(page: Page) {
  return page.evaluate(`(() => {
    const c = document.querySelector('[data-testid="pathology-vector-canvas"]');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      if (d[i + 3] > 200 && Math.hypot(d[i] - 240, d[i + 1] - 228, d[i + 2] - 66) < 40) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
    return { x0, y0, x1, y1, w: c.width, h: c.height };
  })()
//# sourceURL=e2e-reference-extent.js`) as Promise<{ x0: number; y0: number; x1: number; y1: number; w: number; h: number }>;
}

async function readout(page: Page, x: number, y: number): Promise<[number, number]> {
  await page.mouse.move(x, y);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  // Another move to the same point, so the text is from this position.
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

test('overlays in pixels on a slide whose µm per pixel is not known: no resolution warning', async ({ page }) => {
  await openOwnSlide(page);
  await openOverlay(page, 'Open reference', 'reference.geojson', readFileSync('tests/fixtures/geometry/geojson-colon.geojson'));
  await openOverlay(page, 'Add product', 'cells.geojson', readFileSync('tests/fixtures/pathology/overlay-points-px.geojson'));
  const cards = panel(page).getByRole('list', { name: 'Overlay files' });
  await expect(cards.getByTestId('overlay-layer')).toHaveCount(2);
  await expect(cards).not.toContainText(/µm|resolution|mpp|slide list/i);
});

test('a turn fits the slide again when all of it was in view, and keeps the centre and zoom when zoomed in', async ({ page }) => {
  await openOwnSlide(page);
  await openOverlay(page, 'Open reference', 'edge.geojson', SLIDE_EDGE);
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await settled(page);
  // The slide's outline on screen is 2560 : 1024 = 2.5 : 1 only if none of it is cut off.
  const aspect = (e: { x0: number; y0: number; x1: number; y1: number }) => (e.x1 - e.x0 + 1) / (e.y1 - e.y0 + 1);
  const before = await referenceExtent(page);
  expect(aspect(before), 'upright, fitted: the whole slide is in view').toBeCloseTo(2.5, 1);

  await page.getByRole('img', { name: 'Slide' }).focus();
  await page.keyboard.press(']');
  await settled(page);
  const turned = await referenceExtent(page);
  // Turned, the section is 1024 wide and 2560 high on screen: still all in view.
  expect(1 / aspect(turned), 'turned: the whole slide is in view').toBeCloseTo(2.5, 1);
  expect(turned.y1 - turned.y0).toBeLessThan(turned.h);

  // Zoomed in: the turn keeps the point under the centre and the zoom.
  await page.keyboard.press('[');
  await settled(page);
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await settled(page);
  const box = (await viewer(page).boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const c0 = await readout(page, cx, cy);
  const r0 = await readout(page, cx + 100, cy);
  const span0 = Math.hypot(r0[0] - c0[0], r0[1] - c0[1]);
  await page.getByRole('img', { name: 'Slide' }).focus();
  await page.keyboard.press(']');
  await settled(page);
  const c1 = await readout(page, cx, cy);
  const r1 = await readout(page, cx + 100, cy);
  const span1 = Math.hypot(r1[0] - c1[0], r1[1] - c1[1]);
  // One screen pixel is span0 / 100 level-0 pixels; the readout rounds.
  expect(Math.hypot(c1[0] - c0[0], c1[1] - c0[1])).toBeLessThanOrEqual(span0 / 100 + 1);
  expect(span1 / span0).toBeCloseTo(1, 1);
});

test('the display sliders, the colour-profile row and the overlay key rows are at least 24 px tall', async ({ page }) => {
  await openOwnSlide(page);
  await openOverlay(page, 'Add product', 'cells.geojson', readFileSync('tests/fixtures/pathology/overlay-points-px.geojson'));
  for (const name of ['Brightness', 'Contrast', 'Gamma']) {
    const slider = panel(page).getByRole('slider', { name });
    await slider.scrollIntoViewIfNeeded();
    expect((await slider.boundingBox())!.height, name).toBeGreaterThanOrEqual(24);
  }
  const profile = panel(page).getByText("Apply the slide's colour profile");
  await profile.scrollIntoViewIfNeeded();
  const row = profile.locator('xpath=ancestor::label[1]');
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  const key = page.getByTestId('pathology-overlay-legend').getByRole('checkbox', { name: 'Product 1' }).locator('xpath=ancestor::label[1]');
  expect((await key.boundingBox())!.height).toBeGreaterThanOrEqual(24);
});
