import { expect, test, type Page } from '@playwright/test';

/**
 * Stain normalisation as a view option (#391) on the real example section
 * (colon, CPTAC-COAD via NCI IDC, CC BY 4.0): Macenko and Reinhard fit the
 * slide and change what is on screen; Off brings the stored colours back.
 * The fit is shown. The slide is the target's own source, so the change is
 * small but measurable.
 */

test.use({ serviceWorkers: 'block' });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });

async function settled(page: Page) {
  const viewer = page.getByTestId('pathology-viewer');
  await page.waitForTimeout(400);
  await expect.poll(async () => `${await viewer.getAttribute('data-tiles-reading')} ${await viewer.getAttribute('data-view-loaded')}`, { timeout: 60_000 }).toBe('0 true');
  await page.waitForTimeout(400);
}

async function viewMean(page: Page): Promise<number[]> {
  const png = await page.getByTestId('pathology-viewer').screenshot();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const s = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < d.length; i += 4 * 13) {
      s[0] += d[i]!;
      s[1] += d[i + 1]!;
      s[2] += d[i + 2]!;
      n++;
    }
    return s.map((v) => v / n);
  }, png.toString('base64'));
}

test('normalises the stains on screen and turns it off again', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/review/pathology/open');
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg');
  await settled(page);
  const before = await viewMean(page);

  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  const tools = panel(page).getByTestId('pathology-builtin-tools');
  await tools.getByRole('button', { name: 'Stain normalisation' }).click();
  const stain = tools.getByTestId('baseline-stain');
  for (const method of ['reinhard', 'macenko'] as const) {
    await stain.getByRole('combobox', { name: 'Stain normalisation' }).selectOption(method);
    await expect(stain.getByTestId('stain-fit')).toContainText(method === 'macenko' ? 'Haematoxylin vector' : 'lαβ mean');
    await settled(page);
    const after = await viewMean(page);
    const diff = Math.max(...after.map((v, i) => Math.abs(v - before[i]!)));
    expect(diff, method).toBeGreaterThan(0.3);
  }
  await stain.getByRole('combobox', { name: 'Stain normalisation' }).selectOption('off');
  await expect(stain.getByTestId('stain-fit')).toHaveCount(0);
  await settled(page);
  const back = await viewMean(page);
  expect(Math.max(...back.map((v, i) => Math.abs(v - before[i]!)))).toBeLessThan(0.3);
  expect(errors).toEqual([]);
});
