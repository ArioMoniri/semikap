import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { addModelInReview, captureSaves, dropFiles, example, ohifFrame, savedFile, viewportInk, waitForViewer } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';

/**
 * Issue #176: a NIfTI file whose header has no orientation (sform_code and
 * qform_code both 0). The file is the real example chest CT with only those
 * two header fields set to 0. The study says so, in plain words, for as
 * long as it is open, and keeps saying so after another look at the panels.
 */
const NOTE = 'This file has no orientation. It is shown the way FSL and nibabel read it; left/right or front/back may be wrong.';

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
  // On a wide bar the words are shown.
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(topBar.getByText('Orientation not in file')).toBeVisible();

  // Narrower, the note is a dot (its words in the title and the name) and
  // the rest of the bar keeps its room (#176 review).
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(topBar.getByText('Orientation not in file')).toBeHidden();
  await expect(topBar).toBeVisible();
  const patientWidth = await page.locator('[data-study-patient]').evaluate((el) => el.getBoundingClientRect().width);
  expect(patientWidth).toBeGreaterThan(150);

  await page.setViewportSize({ width: 720, height: 800 });
  await expect(topBar).toBeVisible();
  const select = page.getByRole('combobox', { name: 'Modality of the converted series' });
  await expect(select).toBeVisible();
  // Nothing covers the Open-as selector, and the header does not overflow.
  const onTop = await select.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === el || el.contains(hit);
  });
  expect(onTop).toBe(true);
  const overflow = await page.locator('header').first().evaluate((header) => {
    const box = header.getBoundingClientRect();
    const context = header.children[1]!.getBoundingClientRect();
    const kids = Array.from(header.children[1]!.querySelectorAll('[data-orientation-warning], select, [data-study-name]'));
    return {
      scroll: header.scrollWidth - header.clientWidth,
      outside: kids.filter((k) => {
        const r = k.getBoundingClientRect();
        return r.right > context.right + 0.5 || r.left < context.left - 0.5 || r.right > box.right;
      }).length,
    };
  });
  expect(overflow).toEqual({ scroll: 0, outside: 0 });
  await page.setViewportSize({ width: 1280, height: 720 });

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

test('masks saved from it have no orientation either and carry the note (NIfTI and DICOM-SEG, #176 review)', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  // The app's own question (Close the open study?) is answered yes too (#234).
  await answerQuestions(page);
  await captureSaves(page);
  const source = gunzipSync(Buffer.from(withoutOrientation(), 'base64'));
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'no_orientation.nii.gz', base64: withoutOrientation() }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('no_orientation.nii.gz', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

  // The example threshold model gives a segmentation to save.
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });

  await page.getByRole('tab', { name: 'Export' }).click();
  await page.getByRole('button', { name: /Save NIfTI/ }).click();
  const mask = gunzipSync(await savedFile(page, /_seg\.nii\.gz$/));
  // Codes 0 and the image's size and voxel size: read the same way round as the image by every tool.
  expect([mask.readInt16LE(252), mask.readInt16LE(254)]).toEqual([0, 0]);
  expect([42, 44, 46].map((o) => mask.readInt16LE(o))).toEqual([42, 44, 46].map((o) => source.readInt16LE(o)));
  expect([80, 84, 88].map((o) => mask.readFloatLE(o))).toEqual([80, 84, 88].map((o) => Math.abs(source.readFloatLE(o))));
  expect(mask.subarray(148, 228).toString('latin1').replace(/\0+$/, '')).toBe('TAMIAS label mask; no orientation, read as FSL/nibabel do');

  await page.getByRole('button', { name: /DICOM-SEG/ }).click();
  const seg = await savedFile(page, /_seg\.dcm$/);
  // ImageComments carries the note in full.
  expect(seg.includes(Buffer.from(NOTE, 'latin1'))).toBe(true);
});
