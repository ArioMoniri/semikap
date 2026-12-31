import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Serial-section registration (issue #375), end to end on the real example
 * slide (CPTAC-COAD, IDC, CC BY 4.0, 4 µm/px). The "other section" is the same
 * real image turned by 15°, shifted and given another stain contrast in the
 * page (no image library, nothing drawn), saved as PNG: a known placement to
 * find. Checked: the rotation found is within 1°; the match is reported good;
 * the checkerboard preview and the other section's view are drawn; the region
 * on screen and the example model's tissue result are carried across and saved
 * as JSON with the registration; nothing is sent over the network.
 */

test.use({ serviceWorkers: 'block' });

const SLIDE = 'colon_he_cptac_coad.jpg';
const ANGLE = 15;
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });

/** The example turned by ANGLE degrees on a larger canvas, with another contrast, as PNG bytes. */
async function otherSection(page: Page): Promise<Buffer> {
  const jpeg = readFileSync(`examples/pathology/${SLIDE}`).toString('base64');
  const b64 = await page.evaluate(
    async ({ jpeg, angle }) => {
      const blob = await (await fetch(`data:image/jpeg;base64,${jpeg}`)).blob();
      const img = await createImageBitmap(blob);
      const c = new OffscreenCanvas(2900, 1500);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.translate(c.width / 2 + 40, c.height / 2 - 25);
      ctx.rotate((angle * Math.PI) / 180);
      ctx.filter = 'contrast(0.8) hue-rotate(160deg) saturate(0.7)';
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      const png = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let s = '';
      for (let i = 0; i < png.length; i += 0x8000) s += String.fromCharCode(...png.subarray(i, i + 0x8000));
      return btoa(s);
    },
    { jpeg, angle: ANGLE }
  );
  return Buffer.from(b64, 'base64');
}

async function painted(page: Page, testId: string): Promise<number> {
  return page.evaluate((id) => {
    const c = document.querySelector<HTMLCanvasElement>(`[data-testid="${id}"]`);
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! < 230 || d[i + 1]! < 230 || d[i + 2]! < 230) n++;
    return n;
  }, testId);
}

test('register a turned section onto the example and carry the region and the tissue result across', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const external: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && u.hostname !== '127.0.0.1') external.push(r.url());
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask');
  await panel(page).getByRole('button', { name: 'Run on whole slide' }).first().click();
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  await panel(page).getByRole('tab', { name: 'Run' }).click();

  const box = panel(page).getByTestId('pathology-registration');
  await box.getByTestId('registration-other').setInputFiles({ name: 'other-section.png', mimeType: 'image/png', buffer: await otherSection(page) });
  await box.getByTestId('registration-other-mpp').fill('4');
  await box.getByTestId('registration-go').click();
  const summary = box.getByTestId('registration-summary');
  await expect(summary).toContainText('Rotation', { timeout: 90_000 });
  const deg = Number((await summary.innerText()).match(/Rotation (-?\d+\.\d)°/)![1]);
  expect(Math.abs(deg - ANGLE)).toBeLessThan(1);
  await expect(summary).not.toContainText('mirrored');
  await expect(box.getByRole('status')).toHaveText('The sections match well.');
  expect(await painted(page, 'registration-checker')).toBeGreaterThan(1000);

  await box.getByTestId('registration-carry-view').click();
  await box.getByTestId('registration-carry-result').click();
  await expect.poll(() => painted(page, 'registration-other-view')).toBeGreaterThan(1000);
  const dl = page.waitForEvent('download');
  await box.getByTestId('registration-save').click();
  const json = JSON.parse(readFileSync(await (await dl).path()).toString('utf8'));
  expect(json.schema).toBe('tamias.pathology.serial-section.v1');
  expect(Math.abs(json.registration.rotationDeg - ANGLE)).toBeLessThan(1);
  expect(json.registration.slideB).toEqual({ width: 2900, height: 1500, mpp: { x: 4, y: 4 } });
  expect(json.regionOnB.length).toBeGreaterThan(8);
  expect(json.resultOnB.from).toContain('Tissue mask');
  expect(json.resultOnB.kind).toBe('segmentation');
  expect(JSON.stringify(json)).not.toContain('other-section.png');
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});
