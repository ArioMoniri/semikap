import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * The magnifier lens and the compare layouts (#368), on the real example H&E
 * section (CPTAC-COAD, IDC, CC BY 4.0, 2560 × 1024 px at 4 µm/px) and, as a
 * second slide, the GTEx DICOM fixture (IDC, CC BY 4.0).
 *
 * - Lens: at 1:1 and 2×, the lens's middle matches the slide file's own
 *   pixels around the pointer (the file decoded by the browser apart from the
 *   viewer, sampled through the lens mapping), upright and turned; the
 *   cursor readout gives the pixel under the lens centre.
 * - Four panes: three more of this slide in a 2 × 2 grid; after a zoom and a
 *   pan in the first pane, each pane's centre reads the same slide pixel
 *   (within 1 px), and no task of 100 ms or more runs while it moves.
 * - Swipe: this slide over itself lines up across the handle (registered);
 *   another slide is shown right of the handle only, and the arrow keys move
 *   the handle.
 * - Flicker: at 2 Hz the second slide is shown and hidden in turn; with
 *   reduced motion it is not, and Switch still changes it.
 */

test.use({ serviceWorkers: 'block' });

type Pt = [number, number];
const EXAMPLE = 'examples/pathology/colon_he_cptac_coad.jpg';
const GTEX = ['tests/fixtures/pathology/dicom-wsi/gtex/level-1.dcm', 'tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm'];
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const firstViewer = (page: Page) => page.getByTestId('pathology-viewer');

async function openExample(page: Page, reducedMotion: 'reduce' | 'no-preference' = 'no-preference') {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.emulateMedia({ reducedMotion });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/#/review/pathology/open');
  await expect(firstViewer(page)).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 µm/px');
}

async function settled(page: Page, viewer: Locator = firstViewer(page)) {
  await expect(viewer).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
  await expect(viewer).toHaveAttribute('data-view-loaded', 'true', { timeout: 30_000 });
}

const centre = async (l: Locator): Promise<Pt> => {
  const b = (await l.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
};

async function readout(page: Page, p: Pt, name = 'Cursor position'): Promise<Pt> {
  await page.mouse.move(...p);
  const s = page.getByRole('status', { name });
  await expect(s).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await s.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

async function layout(page: Page, name: 'Side by side' | 'Four panes' | 'Swipe' | 'Flicker') {
  await panel(page).getByRole('radiogroup', { name: 'Compare layout' }).getByRole('radio', { name }).click();
}

async function addOther(page: Page, files: string[]) {
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Another slide…' }).click();
  await (await chooser).setFiles(files);
}

/** RGBA of a page rectangle, from a screenshot. */
async function shot(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<Uint8Array> {
  const png = await page.screenshot({ clip, animations: 'disabled' });
  const b64 = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let s = '';
    for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
    return btoa(s);
  }, png.toString('base64'));
  return Uint8Array.from(Buffer.from(b64, 'base64'));
}

const meanAbs = (a: Uint8Array, b: Uint8Array) => {
  let s = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    s += Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
    n += 3;
  }
  return s / n;
};

/**
 * The lens's middle 100 × 100 px against the slide file decoded by the browser
 * apart from the viewer: each lens pixel is sampled from the file at the level-0
 * point the lens shows there. `turn` is the view's quarter turns clockwise.
 */
async function lensAgainstFile(page: Page, factor: number, scale: number, turn: number): Promise<number> {
  const jpeg = readFileSync(EXAMPLE).toString('base64');
  return page.evaluate(
    async ({ jpeg, factor, scale, turn }) => {
      const lens = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-lens"]')!;
      const [ax, ay] = lens.dataset.lensAt!.split(',').map(Number) as [number, number];
      const bytes = Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      const src = document.createElement('canvas');
      src.width = bmp.width;
      src.height = bmp.height;
      src.getContext('2d')!.drawImage(bmp, 0, 0);
      const file = src.getContext('2d')!.getImageData(0, 0, bmp.width, bmp.height);
      const shown = lens.getContext('2d')!.getImageData(0, 0, lens.width, lens.height);
      const dpr = lens.width / lens.getBoundingClientRect().width;
      const r = lens.width / 2;
      const k = factor * scale * dpr;
      let sum = 0;
      let n = 0;
      for (let qy = -50; qy < 50; qy++) {
        for (let qx = -50; qx < 50; qx++) {
          // Screen offset → level-0 offset: undo the turn (clockwise on screen, y down).
          let [dx, dy] = [(qx + 0.5) / k, (qy + 0.5) / k];
          for (let t = 0; t < turn; t++) [dx, dy] = [dy, -dx];
          const x = ax + dx;
          const y = ay + dy;
          // Bilinear, as the lens draws with smoothing.
          const x0 = Math.floor(x - 0.5);
          const y0 = Math.floor(y - 0.5);
          const tx = x - 0.5 - x0;
          const ty = y - 0.5 - y0;
          const px = (xx: number, yy: number, c: number) => file.data[(yy * file.width + xx) * 4 + c]!;
          const i = ((r + qy) * lens.width + (r + qx)) * 4;
          for (let c = 0; c < 3; c++) {
            const v = px(x0, y0, c) * (1 - tx) * (1 - ty) + px(x0 + 1, y0, c) * tx * (1 - ty) + px(x0, y0 + 1, c) * (1 - tx) * ty + px(x0 + 1, y0 + 1, c) * tx * ty;
            sum += Math.abs(v - shown.data[i + c]!);
            n++;
          }
        }
      }
      return sum / n;
    },
    { jpeg, factor, scale, turn }
  );
}

test('the lens shows the slide file\'s own pixels around the pointer, upright and turned, and the readout reads its centre', async ({ page }) => {
  test.setTimeout(180_000);
  await openExample(page);
  await page.getByRole('button', { name: 'Slide pixels', exact: true }).click();
  await settled(page);
  await page.getByRole('toolbar', { name: 'Slide tools' }).getByRole('button', { name: 'Magnifier lens' }).click();
  await expect(page.getByRole('toolbar', { name: 'Slide tools' }).getByRole('button', { name: 'Magnifier lens' })).toHaveAttribute('aria-pressed', 'true');
  const c = await centre(firstViewer(page));
  const lens = page.getByTestId('pathology-lens');
  for (const [label, turn] of [
    ['upright', 0],
    ['turned right', 1],
  ] as const) {
    if (turn) {
      await page.getByRole('button', { name: 'Turn right', exact: true }).click();
      await settled(page);
    }
    // Move off and back, so the lens reads where the pointer rests.
    await page.mouse.move(c[0] - 40, c[1] - 30);
    const p: Pt = [c[0] + 13, c[1] + 7];
    const at = await readout(page, p);
    await expect(lens).toBeVisible();
    await expect.poll(async () => (await lens.getAttribute('data-lens-at'))?.split(',').map((v) => Math.floor(Number(v))).join(',')).toBe(at.join(','));
    // The lens is centred on the pointer.
    const lb = (await lens.boundingBox())!;
    expect(Math.abs(lb.x + lb.width / 2 - p[0]), `${label}: lens centred on x`).toBeLessThanOrEqual(1);
    expect(Math.abs(lb.y + lb.height / 2 - p[1]), `${label}: lens centred on y`).toBeLessThanOrEqual(1);
    const err = await lensAgainstFile(page, 2, 1, turn);
    console.log(`lens 2× at 1:1, ${label}: mean absolute difference from the file ${err.toFixed(2)} / 255`);
    expect(err, `${label}: lens against the file`).toBeLessThan(6);
    // A wrong turn would not match.
    expect(await lensAgainstFile(page, 2, 1, turn + 1), `${label}: the lens turned another way does not match`).toBeGreaterThan(2 * err + 4);
  }
  // Z on the slide switches it off (L is the Freehand mark tool).
  await page.getByTestId('first-pane').getByRole('img', { name: 'Slide' }).focus();
  await page.keyboard.press('z');
  await expect(lens).toHaveCount(0);
});

test('four panes of this slide move together: each centre reads the same slide pixel after a zoom and a pan', async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript({
    content: `window.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push({ start: e.startTime, duration: e.duration }); }).observe({ type: 'longtask', buffered: true });\n//# sourceURL=e2e-long-task-observer.js`,
  });
  await openExample(page);
  await layout(page, 'Four panes');
  for (let i = 0; i < 3; i++) await panel(page).getByRole('button', { name: 'This slide again' }).click();
  await expect(panel(page).getByText('4 of 4 panes open.')).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'This slide again' })).toBeDisabled();
  const names = ['Second pane', 'Third pane', 'Fourth pane'];
  const viewers = names.map((n) => page.getByRole('region', { name: n }).getByTestId('compare-viewer'));
  const check = async (label: string) => {
    await settled(page);
    for (const v of viewers) await settled(page, v);
    await page.waitForTimeout(400);
    const a = await readout(page, await centre(firstViewer(page)));
    for (const [i, v] of viewers.entries()) {
      const b = await readout(page, await centre(v), `${names[i]} cursor`);
      expect(Math.abs(b[0] - a[0]), `${label}: ${names[i]} x`).toBeLessThanOrEqual(1);
      expect(Math.abs(b[1] - a[1]), `${label}: ${names[i]} y`).toBeLessThanOrEqual(1);
    }
  };
  await check('at open');
  const from = await page.evaluate(() => performance.now());
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByTestId('first-pane').getByRole('img', { name: 'Slide' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await check('after a zoom and a pan in the first pane');
  const long = await page.evaluate((from) => (window as unknown as { __long: { start: number; duration: number }[] }).__long.filter((l) => l.start >= from).map((l) => Math.round(l.duration)), from);
  console.log(`four panes, zoom and pan: long tasks ${JSON.stringify(long)}`);
  expect(long.filter((d) => d >= 100)).toEqual([]);
  // A pane can be closed on its own.
  await page.getByRole('region', { name: 'Fourth pane' }).getByRole('button', { name: 'Close the fourth pane' }).click();
  await expect(panel(page).getByText('3 of 4 panes open.')).toBeVisible();
});

test('swipe: this slide over itself lines up across the handle; another slide shows right of the handle only, which the arrow keys move', async ({ page }) => {
  test.setTimeout(240_000);
  await openExample(page);
  await settled(page);
  const area = (await firstViewer(page).boundingBox())!;
  const clip = { x: Math.round(area.x + 40), y: Math.round(area.y + area.height * 0.3), width: Math.round(area.width - 80), height: Math.round(area.height * 0.4) };
  await page.mouse.move(1, 1);
  const alone = await shot(page, clip);
  await layout(page, 'Swipe');
  // Registered: the slide over itself looks like the slide alone, handle aside.
  await panel(page).getByRole('button', { name: 'This slide again' }).click();
  const overlay = page.getByTestId('compare-overlay-viewer');
  await settled(page, overlay);
  await page.mouse.move(1, 1);
  const handle = page.getByRole('slider', { name: 'Swipe position' });
  await expect(handle).toHaveAttribute('aria-valuenow', '50');
  const cut = (img: Uint8Array, x0: number, x1: number) => {
    const w = clip.width;
    const rows: number[] = [];
    for (let y = 0; y < clip.height; y++) for (let x = Math.round(x0 * w); x < Math.round(x1 * w); x++) rows.push(...img.subarray((y * w + x) * 4, (y * w + x) * 4 + 4));
    return Uint8Array.from(rows);
  };
  const self = await shot(page, clip);
  const selfDiff = meanAbs(cut(self, 0.6, 1), cut(alone, 0.6, 1));
  console.log(`swipe, this slide over itself: right of the handle differs from the slide alone by ${selfDiff.toFixed(2)} / 255`);
  expect(selfDiff).toBeLessThan(4);
  // Another slide: right of the handle is it, left is still the first.
  await panel(page).getByRole('button', { name: 'Close the second slide' }).click();
  await addOther(page, GTEX);
  await settled(page, page.getByTestId('compare-overlay-viewer'));
  await page.mouse.move(1, 1);
  const other = await shot(page, clip);
  const left = meanAbs(cut(other, 0, 0.4), cut(alone, 0, 0.4));
  const right = meanAbs(cut(other, 0.6, 1), cut(alone, 0.6, 1));
  console.log(`swipe, another slide: left of the handle ${left.toFixed(2)}, right ${right.toFixed(2)} from the first slide alone`);
  expect(left).toBeLessThan(4);
  expect(right).toBeGreaterThan(15);
  // The arrow keys move the handle: at 20 %, the band from 20 to 40 % is now the other slide.
  await handle.focus();
  for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '20');
  await page.mouse.move(1, 1);
  const moved = await shot(page, clip);
  const band = (x0: number, x1: number) => meanAbs(cut(moved, x0, x1), cut(alone, x0, x1));
  // The clip starts 40 px in from the left of the area: the handle at 20 % of the area is at about 17 % of the clip.
  expect(band(0.25, 0.4)).toBeGreaterThan(15);
  expect(band(0, 0.12)).toBeLessThan(4);
  await page.keyboard.press('End');
  await expect(handle).toHaveAttribute('aria-valuenow', '100');
});

test('flicker: at 2 Hz the second slide is shown and hidden in turn; Switch changes it', async ({ page }) => {
  test.setTimeout(180_000);
  await openExample(page);
  await layout(page, 'Flicker');
  await addOther(page, GTEX);
  const layer = page.getByTestId('compare-layer');
  await expect(layer).toHaveAttribute('data-shown', 'second');
  const flicker = page.getByRole('group', { name: 'Flicker' });
  await flicker.getByRole('button', { name: 'Switch' }).click();
  await expect(layer).toHaveAttribute('data-shown', 'first');
  await expect(flicker.getByTestId('flicker-showing')).toHaveText('Showing this slide');
  await flicker.getByRole('radiogroup', { name: 'Flicker rate' }).getByRole('radio', { name: '2 Hz' }).click();
  await flicker.getByRole('button', { name: 'Flicker' }).click();
  const seen = await page.evaluate(
    () =>
      new Promise<string[]>((done) => {
        const el = document.querySelector<HTMLElement>('[data-testid="compare-layer"]')!;
        const out: string[] = [el.dataset.shown!];
        const obs = new MutationObserver(() => out.push(el.dataset.shown!));
        obs.observe(el, { attributes: true, attributeFilter: ['data-shown'] });
        setTimeout(() => {
          obs.disconnect();
          done(out);
        }, 2200);
      })
  );
  console.log(`flicker at 2 Hz over 2.2 s: ${seen.join(' ')}`);
  // 2 Hz: four changes a second (shown, hidden, …).
  expect(seen.length).toBeGreaterThanOrEqual(7);
  await flicker.getByRole('button', { name: 'Pause' }).click();
});

test('flicker with reduced motion: nothing changes on its own; Switch still does', async ({ page }) => {
  test.setTimeout(180_000);
  await openExample(page, 'reduce');
  await layout(page, 'Flicker');
  await addOther(page, GTEX);
  const layer = page.getByTestId('compare-layer');
  const flicker = page.getByRole('group', { name: 'Flicker' });
  await expect(flicker).toContainText('Reduced motion is on: press Switch to change slides.');
  await expect(flicker.getByRole('button', { name: 'Flicker' })).toHaveCount(0);
  await expect(layer).toHaveAttribute('data-shown', 'second');
  await page.waitForTimeout(1500);
  await expect(layer).toHaveAttribute('data-shown', 'second');
  await flicker.getByRole('button', { name: 'Switch' }).click();
  await expect(layer).toHaveAttribute('data-shown', 'first');
});
