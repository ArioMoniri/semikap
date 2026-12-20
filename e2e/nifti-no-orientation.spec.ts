import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { dropFiles, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Issue #176: a NIfTI file whose header has no orientation (sform_code and
 * qform_code both 0). The file is the real example chest CT with only those
 * two header fields set to 0. The study says so, in plain words, for as
 * long as it is open, and keeps saying so after another look at the panels.
 */
const NOTE = 'This file does not say how it is oriented. Left and right may be swapped.';

function withoutOrientation(): string {
  const raw = gunzipSync(readFileSync('examples/real/chest_ct.nii.gz'));
  raw.writeInt16LE(0, 252);
  raw.writeInt16LE(0, 254);
  return gzipSync(raw).toString('base64');
}

test('a NIfTI with no orientation in its header opens with a lasting note', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'no_orientation.nii.gz', base64: withoutOrientation() }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('no_orientation.nii.gz', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

  const topBar = page.getByRole('note', { name: NOTE });
  await expect(topBar).toBeVisible();
  await expect(topBar).toHaveText('Orientation not in file');
  await expect(topBar).toHaveAttribute('title', NOTE);
  // The Open panel says it in full.
  await expect(page.getByRole('note').filter({ hasText: NOTE })).toBeVisible();

  // Still there after the viewer has been in use for a while.
  await page.waitForTimeout(3000);
  await expect(topBar).toBeVisible();

  // The original file says how it is oriented: no note.
  await dropFiles(page.getByTestId('image-dropzone'), [
    { name: 'chest_ct.nii.gz', base64: readFileSync('examples/real/chest_ct.nii.gz').toString('base64') },
  ]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', { timeout: 120_000 });
  await expect(page.getByRole('note', { name: NOTE })).toHaveCount(0);
});
