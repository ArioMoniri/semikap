import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * The built-in slide quality check (#C1) on the real example section
 * (colon, CPTAC-COAD via NCI IDC, CC BY 4.0, 2560 × 1024 px at 4 µm/px):
 * it runs in a worker, says the slide is evaluable and why, lays its mask
 * over the slide, takes it away again, and saves a QC flags file in the
 * layout the slide-QC evaluation reads (one row per tile on the chosen grid).
 */

test.use({ serviceWorkers: 'block' });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });

/** Painted pixels of the overlay canvas. */
async function overlayPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]! !== 0) n++;
    return n;
  });
}

test('checks the example slide, shows its mask and saves the QC flags file', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg');

  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  const tools = panel(page).getByTestId('pathology-builtin-tools');
  await tools.getByRole('button', { name: 'Slide quality' }).click();
  const qc = tools.getByTestId('baseline-qc');
  await qc.getByRole('button', { name: 'Check slide quality' }).click();

  await expect(qc.getByTestId('qc-evaluable')).toHaveText('Evaluable by these rules.');
  const summary = qc.getByTestId('qc-summary');
  const tissue = Number((await summary.getByText(/mm²$/).textContent())!.replace(/[^\d.]/g, ''));
  // The section is 2560 × 1024 px at 4 µm/px (41.9 mm² of picture); most of it is tissue.
  expect(tissue).toBeGreaterThan(15);
  expect(tissue).toBeLessThan(38);
  await expect(summary).toContainText('Flags');

  await expect.poll(() => overlayPixels(page)).toBeGreaterThan(1000);
  await qc.getByRole('checkbox', { name: 'Show the QC mask on the slide' }).uncheck();
  await expect.poll(() => overlayPixels(page)).toBe(0);
  await qc.getByRole('checkbox', { name: 'Show the QC mask on the slide' }).check();
  await expect.poll(() => overlayPixels(page)).toBeGreaterThan(1000);

  await qc.getByRole('textbox', { name: 'Slide id for the QC flags file' }).fill('SL-0001');
  const download = page.waitForEvent('download');
  await qc.getByRole('button', { name: 'Save QC flags (CSV)' }).click();
  const d = await download;
  expect(d.suggestedFilename()).toBe('qc-flags-builtin.csv');
  const csv = readFileSync((await d.path())!, 'utf8').trim().split('\n');
  expect(csv[0]).toBe('slide_id,x,y,flag');
  // 512-pixel tiles: 5 across and 2 down, at least one row each.
  const tiles = new Set(csv.slice(1).map((l) => l.split(',').slice(0, 3).join(',')));
  expect(tiles.size).toBe(10);
  expect(csv.slice(1).every((l) => l.startsWith('SL-0001,'))).toBe(true);
  expect(errors).toEqual([]);
});
