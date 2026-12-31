import { expect, test, type Page } from '@playwright/test';

/**
 * The slide viewer's own R (rotate), F (flip), J and K (page) keys are off
 * (issue #281). They turned or mirrored the tiles only: the model mask, the
 * cursor readout and the ruler stayed where they were, so the mask sat over
 * the wrong tissue. With the slide focused, pressing them changes nothing;
 * the arrow keys still pan and + still zooms.
 *
 * Real tissue: the example H&E section (CPTAC-COAD, IDC, CC BY 4.0,
 * 2560 x 1024 px, 4 µm/px from its sidecar), with the example model's mask.
 */

test.use({ serviceWorkers: 'block' });

const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const slide = (page: Page) => viewer(page).getByRole('img', { name: 'Slide' });

async function openExample(page: Page) {
  // No File System Access pickers: the example opens the same way in every browser.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 µm/px');
}

/** Drawn pixels on the overlay canvas (model mask and ruler). */
async function overlayPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
    return n;
  });
}

/** Slide pixel under a screen point, as the cursor readout shows it. */
async function readoutAt(page: Page, x: number, y: number): Promise<string> {
  await page.mouse.move(x, y);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  return (await status.innerText()).trim();
}

/** Drag the ruler between two screen points; returns the reading. */
async function measure(page: Page, from: [number, number], to: [number, number]): Promise<string> {
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 12 });
  await page.mouse.up();
  const reading = page.getByRole('status', { name: 'Distance measurement' });
  await expect(reading).toContainText(/\d/);
  const text = (await reading.innerText()).trim();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();
  return text;
}

/** Wait until the overlay stops changing (OSD animates for a moment after a key). */
async function settled(page: Page): Promise<number> {
  let last = -1;
  await expect
    .poll(async () => {
      const now = await overlayPixels(page);
      const same = now === last;
      last = now;
      return same;
    }, { intervals: [400] })
    .toBe(true);
  return last;
}

/**
 * The middle of the slide as drawn on screen (tissue, mask and ruler), once
 * two shots in a row agree. A flip mirrors only the tiles under the layers,
 * so the tissue itself is compared too.
 */
async function picture(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  let last: Buffer | null = null;
  let shot: Buffer | null = null;
  await expect
    .poll(async () => {
      last = shot;
      shot = await page.screenshot({ clip, animations: 'disabled' });
      return last !== null && shot.equals(last);
    }, { intervals: [400] })
    .toBe(true);
  return shot!;
}

test('R, F, J and K leave the tissue, the mask, the cursor readout and the ruler as they were', async ({ page }) => {
  await openExample(page);

  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  await page.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect.poll(() => overlayPixels(page), { timeout: 60_000 }).toBeGreaterThan(10_000);

  const box = (await viewer(page).boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // Off-centre and on a diagonal, so a turn or a mirror moves them.
  const probe: [number, number] = [cx + 160, cy - 60];
  const a: [number, number] = [cx - 200, cy - 80];
  const b: [number, number] = [cx + 120, cy + 90];

  const ruler = await measure(page, a, b);
  await page.mouse.move(box.x + 4, box.y + 4);
  const pixels = await settled(page);
  const readout = await readoutAt(page, ...probe);
  const rulerStart = await readoutAt(page, ...a);
  // The tissue around the ruler, above the readouts at the bottom left: with the
  // scale bar there (#287 PV4) the layer key reaches up to about 120 px under the
  // centre, and its see-through panel may differ by one level between two frames.
  const clip = { x: cx - 300, y: cy - 150, width: 600, height: 260 };
  await page.mouse.move(box.x + 4, box.y + 4);
  const view = await picture(page, clip);

  // One key at a time, checked after each: R then Shift+R, or F twice,
  // would cancel out.
  for (const key of ['r', 'f', 'j', 'k']) {
    await slide(page).focus();
    await page.keyboard.press(key);
    await page.mouse.move(box.x + 4, box.y + 4);
    expect(await settled(page), `overlay after ${key}`).toBe(pixels);
    expect((await picture(page, clip)).equals(view), `tissue on screen after ${key}`).toBe(true);
    expect(await readoutAt(page, ...probe), `cursor after ${key}`).toBe(readout);
    // A new ruler over the same screen points reads the same, from the same
    // slide pixel.
    expect(await readoutAt(page, ...a), `ruler start after ${key}`).toBe(rulerStart);
    expect(await measure(page, a, b), `ruler after ${key}`).toBe(ruler);
  }
});

test('the arrow keys still pan the slide and + zooms it', async ({ page }) => {
  await openExample(page);
  const box = (await viewer(page).boundingBox())!;
  const at: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  // Zoom in first so there is room to pan.
  await page.getByRole('button', { name: 'Slide pixels' }).click();
  await page.waitForTimeout(1500);
  const before = await readoutAt(page, ...at);
  await slide(page).focus();
  await page.keyboard.down('ArrowRight');
  await page.waitForTimeout(600);
  await page.keyboard.up('ArrowRight');
  await expect.poll(() => readoutAt(page, ...at), { timeout: 10_000 }).not.toBe(before);

  // + zooms in about the centre: a point off-centre moves.
  const off: [number, number] = [at[0] + 200, at[1]];
  const unzoomed = await readoutAt(page, ...off);
  await slide(page).focus();
  await page.keyboard.press('Equal');
  await expect.poll(() => readoutAt(page, ...off), { timeout: 10_000 }).not.toBe(unzoomed);
});
