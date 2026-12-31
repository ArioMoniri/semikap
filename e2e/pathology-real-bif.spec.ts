import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

// A real Ventana BIF (Ventana-1.bif, DP 200, CC0 1.0, credit PathAI; 227 MB,
// not committed): opt-in with TAMIAS_REAL_SLIDES (scripts/real-slides/fetch.sh).

const ROOT = process.env.TAMIAS_REAL_SLIDES;
const FILE = ROOT ? join(ROOT, 'hf-erikgabr/ventana_bif/Ventana-1.bif') : '';
test.skip(!ROOT || !existsSync(FILE), 'set TAMIAS_REAL_SLIDES to the folder scripts/real-slides/fetch.sh filled');
test.use({ serviceWorkers: 'block' });

test('a real BIF opens stitched, with its scanner and resolution, and its tiles draw', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => delete (window as unknown as Record<string, unknown>).showOpenFilePicker);
  await page.goto('/#/review/pathology/open');
  await page.getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles(FILE);
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('23,432 × 21,504 px · 8 levels · 0.250 µm/px', { timeout: 60_000 });
  await expect(meta).toContainText('Ventana');
  await expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-view-loaded', 'true', { timeout: 60_000 });
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-view-loaded', 'true', { timeout: 60_000 });
  expect(errors).toEqual([]);
});
