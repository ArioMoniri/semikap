import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import { ohifFrame, openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * The slice map under the viewer (#129), on a real head and neck CT
 * (examples/CT_AVM.nii.gz, 256 × 242 × 154). A label is drawn on two slices
 * that are not next to each other with the bridge's plane write, as a tool
 * would; the map has to find it there, show the gap, follow the viewer and
 * move it.
 *
 * The write goes through a bridge made in the page on the app's own viewer
 * iframe (as e2e/bridge-slices.spec.ts does): no screen writes planes yet.
 */

const NX = 256;
const NY = 242;
const SLICES = [40, 44];

let bridgeBundle = '';

test.beforeAll(async () => {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    build: { write: false, minify: false, lib: { entry: 'src/lib/ohif/bridge.ts', formats: ['iife'], name: '__tamiasBridgeModule' } },
  });
  const chunk = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : [])).find((c) => c.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The bridge module did not bundle');
  bridgeBundle = chunk.code;
});

/* eslint-disable @typescript-eslint/no-explicit-any */

async function openCt(page: Page): Promise<void> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);
  // The app keeps a freshly opened study on its middle slice for a moment (jumpToMiddleSlice).
  await page.waitForTimeout(3_000);
  await page.evaluate(bridgeBundle);
  await page.evaluate(() => {
    const w = window as any;
    const viewer = () => (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement | null)?.contentWindow ?? null;
    w.__bridge = new w.__tamiasBridgeModule.OhifBridge(viewer, w.__TAMIAS_OHIF__, location.origin);
  });
}

/** A segmentation with one label, "Lesion", drawn with two plane writes on slices 41 and 45 (indexes 40 and 44). */
async function drawOnTwoSlices(page: Page): Promise<string> {
  return page.evaluate(
    async ({ nx, ny, nz, slices }) => {
      const b = (window as any).__bridge;
      const id: string = await b.writeLabelmap({
        labels: new Uint8Array(nx * ny * nz),
        dims: [nx, ny, nz],
        name: 'Reader',
        segments: [{ index: 1, label: 'Lesion', color: '#e0a040' }],
      });
      for (const index of slices) {
        const mask = new Uint8Array(nx * ny);
        for (let y = 100; y < 130; y++) for (let x = 90; x < 120; x++) mask[x + nx * y] = 1;
        await b.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index }, mask, mode: 'fill-empty-and-same' });
      }
      return id;
    },
    { nx: NX, ny: NY, nz: 154, slices: SLICES }
  );
}

const map = (page: Page) => page.getByTestId('slice-map');
const currentIndex = (page: Page) => page.evaluate(() => (window as any).__bridge.getCurrentSliceIndex() as number);

test('the slice map shows where a label is drawn, its gap and the slice on screen, and moves the viewer', async ({ page }) => {
  test.setTimeout(240_000);
  await openCt(page);

  // No segmentation: one line that says what to do, and nothing to open.
  const empty = page.getByTestId('slice-map-empty');
  await expect(empty).toHaveText('Slice map: Draw a label to see on which slices it is.');
  await expect(empty.getByRole('button')).toHaveCount(0);
  await expect(map(page)).toHaveCount(0);

  const id = await drawOnTwoSlices(page);

  // Closed by default: one row.
  const trigger = map(page).getByRole('button', { name: /Slice map/ });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  const strip = map(page).locator('svg[data-chart]');
  await expect(strip.locator('[data-kind="solid"]')).toHaveCount(2, { timeout: 15_000 });
  await expect(strip).toContainText('1 gap');
  await expect(strip.locator('[data-kind="solid"]').first()).toHaveAttribute('aria-label', /Slice 41/);
  await expect(strip.locator('[data-kind="solid"]').last()).toHaveAttribute('aria-label', /Slice 45/);

  // No step of the work held the page for 100 ms or more.
  const longest = Number(await map(page).getAttribute('data-longest-step-ms'));
  console.log(`slice map: longest step ${longest} ms`);
  expect(longest).toBeLessThan(100);

  // How long one readSegmentation (a copy of the whole label volume) takes here, and one plane read, for the record.
  const cost = await page.evaluate(async (segId) => {
    const b = (window as any).__bridge;
    let t = performance.now();
    await b.readSegmentation(segId);
    const whole = performance.now() - t;
    t = performance.now();
    for (let z = 0; z < 154; z++) b.readSegmentationPlane({ segmentationId: segId, plane: { axis: 2, index: z } });
    return { whole, planes: performance.now() - t };
  }, id);
  console.log(`readSegmentation on 256 x 242 x 154: ${cost.whole.toFixed(1)} ms; 154 plane reads: ${cost.planes.toFixed(1)} ms`);

  // The current-slice line follows the viewer when it scrolls.
  const playhead = strip.getByTestId('slice-playhead');
  const readerNumber = () =>
    page.evaluate(async () => (await (window as any).__bridge.getSliceInfo()).reader.position as number);
  await expect.poll(async () => (await playhead.textContent())?.trim()).toBe(String(await readerNumber()));
  const before = await currentIndex(page);
  const frame = await ohifFrame(page);
  const vp = (await frame.locator('[data-viewport-uid]').first().boundingBox())!;
  await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 120);
  await expect.poll(() => currentIndex(page)).not.toBe(before);
  await expect.poll(async () => (await playhead.textContent())?.trim()).toBe(String(await readerNumber()));

  // A click on a cell goes to that slice; so does Enter on a focused cell.
  // The pointer lands on the row (its target is over the cells), at the cell's place.
  await strip.locator('[data-kind="solid"]').last().click({ force: true });
  await expect.poll(() => currentIndex(page)).toBe(44);
  await strip.locator('[data-kind="solid"]').first().focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => currentIndex(page)).toBe(40);
  await expect.poll(async () => (await playhead.textContent())?.trim()).toBe(String(await readerNumber()));

  // Show as table: first, last, count, gaps and origin. The label was written by the spec's own bridge, not the
  // app's, so the app holds no record of how it was made: "not recorded", as for a label drawn with a viewer tool.
  await map(page).getByRole('button', { name: 'More for Where each label is drawn' }).click();
  await page.getByRole('menuitem', { name: 'Show as table' }).click();
  const table = map(page).getByRole('region', { name: 'Where each label is drawn, as a table' });
  await expect(table.getByRole('row').nth(1).getByRole('cell')).toHaveText(['Lesion', '41', '45', '2', '1 (42–44)', 'not recorded']);

  // Open stays open across a reload, for this profile.
  await page.reload();
  await openCt(page);
  await drawOnTwoSlices(page);
  await expect(map(page).getByRole('button', { name: /Slice map/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(map(page).locator('svg[data-chart] [data-kind="solid"]')).toHaveCount(2, { timeout: 15_000 });
  // And closed stays closed.
  await map(page).getByRole('button', { name: /Slice map/ }).click();
  await page.reload();
  await openCt(page);
  await drawOnTwoSlices(page);
  await expect(map(page).getByRole('button', { name: /Slice map/ })).toHaveAttribute('aria-expanded', 'false');
});

test('the slice map stays one row on a short screen until opened, and its open part scrolls in its own box', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1024, height: 600 });
  await openCt(page);
  await drawOnTwoSlices(page);
  const box = (await map(page).boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(40);
  await map(page).getByRole('button', { name: /Slice map/ }).click();
  await expect(map(page).locator('svg[data-chart] [data-kind="solid"]')).toHaveCount(2, { timeout: 15_000 });
  const open = (await map(page).boundingBox())!;
  // At most 30 % of the window's height for the open part, plus its 32 px row.
  expect(open.height).toBeLessThanOrEqual(600 * 0.3 + 40);
  const viewer = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
  expect(viewer.height).toBeGreaterThan(250);
});
