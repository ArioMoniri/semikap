import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { addModelInReview, example, ohifFrame, openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * Readers vs AI, step 2 > Reader masks: three readers' masks (synthetic NIfTI files on the
 * CT_AVM grid, written by the test) are compared, fused with STAPLE, used as
 * the reference for a model, and the Leaderboard sets the model against the
 * readers on the same case. File names never show up in the results or in
 * IndexedDB.
 */

/** Every value in the profile data store, as one string. */
async function profileDataDump(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('tamias-profile-data');
        // Never create the database here: the app must create it with its store.
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('kv')) return resolve('');
          const tx = db.transaction('kv', 'readonly');
          const all = tx.objectStore('kv').getAll();
          const keys = tx.objectStore('kv').getAllKeys();
          tx.oncomplete = () => resolve(JSON.stringify({ keys: keys.result, values: all.result }));
          tx.onerror = () => reject(tx.error);
        };
      })
  );
}

/** A uint8 label mask with CT_AVM's header (grid and orientation): a box of label 1. */
function readerMask(box: { x: [number, number]; y: [number, number]; z: [number, number] }): Buffer {
  const ct = gunzipSync(readFileSync('examples/CT_AVM.nii.gz'));
  const header = Buffer.from(ct.subarray(0, 352));
  const [nx, ny, nz] = [header.readInt16LE(42), header.readInt16LE(44), header.readInt16LE(46)];
  header.writeInt16LE(2, 70); // uint8
  header.writeInt16LE(8, 72);
  header.writeFloatLE(1, 112); // scl_slope
  header.writeFloatLE(0, 116); // scl_inter
  const data = Buffer.alloc(nx * ny * nz);
  for (let z = box.z[0]; z < box.z[1]; z++)
    for (let y = box.y[0]; y < box.y[1]; y++) for (let x = box.x[0]; x < box.x[1]; x++) data[x + nx * (y + ny * z)] = 1;
  return gzipSync(Buffer.concat([header, data]));
}

const FILES = [
  { name: 'MRN123456_smith.nii.gz', box: { x: [100, 150], y: [100, 150], z: [60, 90] } },
  { name: 'MRN123456_jones.nii.gz', box: { x: [103, 153], y: [100, 150], z: [60, 90] } },
  { name: 'MRN123456_lee.nii.gz', box: { x: [100, 148], y: [104, 150], z: [62, 90] } },
] as const;

test('readers are compared, fused with STAPLE and set against a model', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);

  // A model result to score against the consensus later.
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect((await ohifFrame(page)).getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });

  // Reader masks are part of Readers vs AI's step 2 (#98); the open study stays open.
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await page.evaluate(() => (location.hash = '#/evaluate/new/cases?kind=readers'));
  await page.getByRole('button', { name: 'Reader masks on the open study' }).click();
  const readers = page.getByRole('region', { name: 'Readers of this case' });
  await readers.locator('input[type=file]').setInputFiles(
    FILES.map((f) => ({ name: f.name, mimeType: 'application/gzip', buffer: readerMask(f.box as never) })),
  );
  const chosen = readers.getByRole('list', { name: 'Chosen readers' });
  await expect(chosen.getByRole('listitem')).toHaveCount(3, { timeout: 60_000 });
  await expect(chosen.getByLabel('Name of reader 1')).toHaveAttribute('placeholder', 'Reader 1');
  await chosen.getByLabel('Name of reader 3').fill('Senior reader');
  await expect(readers).toContainText("Use a role, e.g. Senior reader, not a person's name.");

  await readers.getByRole('button', { name: 'Compare readers' }).click();
  await expect(readers.getByRole('status').filter({ hasText: 'mean pairwise Dice' })).toContainText('3 readers', { timeout: 60_000 });
  const agreement = page.getByRole('table', { name: 'Agreement between readers per label' });
  await expect(agreement).toContainText('Label 1');
  await expect(agreement.getByRole('row')).toHaveCount(2);
  await expect(readers.getByRole('status').filter({ hasText: 'mean pairwise Dice' })).toContainText('Added to the reader range for this case.');
  await expect(page.getByText(/^Reader range: 1 case, 3 reader pairs/)).toBeVisible();
  // The case is kept under an HMAC pseudonym, never the file name.
  await expect.poll(() => profileDataDump(page), { timeout: 10_000 }).toMatch(/case-[0-9a-f]{16}/);
  expect(await profileDataDump(page)).not.toContain('MRN123456');

  await readers.getByLabel('Consensus method').selectOption('staple');
  await readers.getByRole('button', { name: 'Build consensus' }).click();
  const consensus = page.getByRole('region', { name: 'Consensus', exact: true });
  await expect(consensus).toContainText('STAPLE of 3 readers', { timeout: 60_000 });
  await expect(consensus).toContainText(/fingerprint [0-9a-f]{12}/);
  const staple = consensus.getByRole('table', { name: 'STAPLE estimates per reader' });
  await expect(staple).toContainText('Reader 1');
  await expect(staple).toContainText('Reader 2');
  await expect(staple).toContainText('Senior reader');
  await expect(consensus).not.toContainText(/MRN|smith|jones|lee\b/i);

  await consensus.getByRole('button', { name: 'Use as reference' }).click();
  await expect(page.getByText(/^Consensus \(staple\) [0-9a-f]{12}$/)).toBeVisible();

  await page.getByLabel('Compute surface distances (HD95, ASSD). Slower on large volumes.').uncheck();
  await page.getByRole('button', { name: 'Score against reference' }).click();
  await expect(page.getByRole('table', { name: 'Scores per label' })).toBeVisible({ timeout: 60_000 });

  await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: /^Leaderboard/ }).click();
  const band = page.getByRole('region', { name: 'Against reader variability' });
  await expect(band).toContainText('Intensity-Threshold-Test 1.0.0');
  await expect(band).toContainText(/on the same case: mean Dice \d\.\d{3}/);
  await expect(band).toContainText(/range of reader-pair means \(\d\.\d{3} to \d\.\d{3}, mean \d\.\d{3}\)/);
  await expect(band).toContainText(/minus the readers' mean agreement is [+−-]?\d\.\d{3} \(one case: no interval\)/);
  await expect(band).toContainText('agreeing with it is easier than agreeing with one other reader');
  expect(await profileDataDump(page)).not.toContain('MRN123456');
});
