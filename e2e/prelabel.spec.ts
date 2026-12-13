import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { addFolder, allowReads, fakeFolders, pick, readFolder } from './fixtures/prelabel-folders';
import { countOnes, cutSlices, readNodeNifti, thresholdLabels, voxelMm3, type ThresholdModel } from './fixtures/prelabel';

/**
 * "Label a folder" (#133) in the browser: Library › the example threshold
 * model › Label a folder, run over a folder of real CTs plus one broken file.
 *
 * The folder: examples/real/chest_ct.nii.gz (a real chest CT from the public
 * archive IDC, CC BY 4.0, stored LPS), examples/CT_AVM.nii.gz (a real head
 * and neck CT angiogram, stored RAS), the chest CT's upper 20 slices cut here
 * with the affine that keeps them in place, and broken.nii.gz (the first
 * 4,000 bytes of the chest CT). Folders are stand-ins for the File System
 * Access directory handles (Chromium's picker cannot be driven by a test):
 * the app reads and writes them through the same calls.
 *
 * The model is the example model that comes with the app (threshold_seg.onnx
 * with examples/offline/threshold_demo.json: the file's own voxel order,
 * 3.5 × 3.5 × 4.5 mm, window 150 / 100). Each written mask must be the
 * labels worked out here from the voxels (e2e/fixtures/prelabel.ts), on the
 * image's own grid and affine.
 */

const DEMO = JSON.parse(readFileSync('examples/offline/threshold_demo.json', 'utf8')) as {
  name: string;
  spacing: [number, number, number];
  normalization: { level: number; width: number };
  output: { labels: Record<string, string> };
};
const MODEL: ThresholdModel = { orientation: 'native', spacing: DEMO.spacing, window: { level: DEMO.normalization.level, width: DEMO.normalization.width } };

const chest = readFileSync('examples/real/chest_ct.nii.gz');
const FILES: Record<string, Buffer> = {
  'chest_ct.nii.gz': chest,
  'CT_AVM.nii.gz': readFileSync('examples/CT_AVM.nii.gz'),
  'chest_upper20.nii.gz': cutSlices(chest, 21, 20),
  'broken.nii.gz': chest.subarray(0, 4000),
};
const IMAGES = ['chest_ct.nii.gz', 'CT_AVM.nii.gz', 'chest_upper20.nii.gz'];

const library = (page: Page) => page.getByRole('main', { name: 'Library' });
const details = (page: Page) => page.getByRole('complementary', { name: 'Details' });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Label a folder with/ });

/** Library with the example models added; the threshold demo's details open. */
async function openDemoDetails(page: Page): Promise<void> {
  await page.goto('/#/library/models');
  await library(page).getByRole('button', { name: 'Add the example models' }).click();
  const row = library(page).getByTestId('library-row').filter({ hasText: DEMO.name });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: DEMO.name }).click();
  await expect(details(page).getByTestId('model-details')).toContainText(DEMO.name);
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** The labels a written mask must hold, worked out here. */
const expected = Object.fromEntries(IMAGES.map((n) => [n, thresholdLabels(readNodeNifti(FILES[n]!), MODEL)]));

function checkMask(name: string, mask: Buffer): void {
  const img = readNodeNifti(FILES[name]!);
  const m = readNodeNifti(mask);
  expect(m.dims, name).toEqual(img.dims);
  expect(m.srow, name).toEqual(img.srow);
  const want = expected[name]!;
  let differ = 0;
  for (let i = 0; i < want.length; i++) if (m.values[i] !== want[i]) differ++;
  expect(differ, name).toBe(0);
}

interface Record_ {
  model: { name: string; sha256: string };
  counts: { done: number; failed: number; notStarted: number };
  cancelled: boolean;
  cases: Array<{ image: string; status: string; reason?: string; mask?: string; labels?: Array<{ value: number; name: string; voxels: number; volumeMl: number }> }>;
}

test.describe('Label a folder', () => {
  test.setTimeout(300_000);

  test('offered for a radiology segmentation model only (criterion 1)', async ({ page }) => {
    const errors = watchErrors(page);
    await openDemoDetails(page);
    await expect(details(page).getByRole('button', { name: 'Label a folder' })).toBeVisible();
    for (const other of ['Toy encoder A (toy demo)', 'Tissue']) {
      const row = library(page).getByTestId('library-row').filter({ hasText: other }).first();
      await row.getByRole('button').first().click();
      await expect(details(page).getByTestId('model-details')).toBeVisible();
      await expect(details(page).getByTestId('model-details')).not.toContainText(DEMO.name);
      await expect(details(page).getByRole('button', { name: 'Label a folder' })).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });

  test('three real CTs and a broken file: three masks with their labels files and prelabel.json in the chosen folder (criteria 2 to 4, 6)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await openDemoDetails(page);
    await addFolder(page, 'scans', FILES);
    await addFolder(page, 'masks', {});

    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByTestId('prelabel-run')).toBeDisabled();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await expect(sheet(page).getByTestId('prelabel-images')).toHaveText('4 NIfTI images in scans.');
    await pick(page, 'masks');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await expect(sheet(page).getByTestId('prelabel-output')).toHaveText('Into masks.');
    await expect(sheet(page).getByTestId('prelabel-mapping')).toHaveText('The model’s own labels: over_150_HU.');
    await sheet(page).getByTestId('prelabel-run').click();

    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('3 done, 1 failed, 0 not started.', { timeout: 240_000 });
    await expect(sheet(page).getByTestId('prelabel-failed')).toContainText('broken.nii.gz');
    await expect(sheet(page).getByTestId('prelabel-failed')).toContainText('The file could not be read as a NIfTI image: it is damaged or cut short.');

    const out = await readFolder(page, 'masks');
    expect(Object.keys(out).sort()).toEqual([
      'CT_AVM.seg.labels.json',
      'CT_AVM.seg.nii.gz',
      'chest_ct.seg.labels.json',
      'chest_ct.seg.nii.gz',
      'chest_upper20.seg.labels.json',
      'chest_upper20.seg.nii.gz',
      'prelabel.json',
    ]);
    for (const name of IMAGES) checkMask(name, out[name.replace('.nii.gz', '.seg.nii.gz')]!);
    // Nothing was written into the images' folder.
    expect(Object.keys(await readFolder(page, 'scans')).sort()).toEqual(Object.keys(FILES).sort());

    const rec = JSON.parse(out['prelabel.json']!.toString('utf8')) as Record_;
    expect(rec.model.name).toBe(DEMO.name);
    expect(rec.model.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.counts).toEqual({ done: 3, failed: 1, notStarted: 0 });
    for (const name of IMAGES) {
      const c = rec.cases.find((x) => x.image === name)!;
      const voxels = countOnes(expected[name]!);
      expect(c.labels![0]!.voxels, name).toBe(voxels);
      expect(c.labels![0]!.volumeMl, name).toBeCloseTo((voxels * voxelMm3(readNodeNifti(FILES[name]!).srow)) / 1000, 6);
    }
    expect(rec.cases.find((x) => x.image === 'broken.nii.gz')).toMatchObject({ status: 'failed', reason: expect.stringContaining('could not be read') });
    expect(JSON.stringify(rec)).not.toMatch(/[\\/](home|tmp|Users)[\\/]|PatientName|PatientID/);
    const side = JSON.parse(out['chest_ct.seg.labels.json']!.toString('utf8')) as { schema: string; labels: Array<{ voxels: number }> };
    expect(side.schema).toBe('tamias.labels.v1');
    expect(side.labels[0]!.voxels).toBe(countOnes(expected['chest_ct.nii.gz']!));
    expect(errors).toEqual([]);
  });

  test('time left after the first image; Stop finishes the image under way and keeps what was written (criteria 5, 7)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await openDemoDetails(page);
    await addFolder(page, 'scans', FILES);
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    // The masks go into the images' folder this time; a second run there must not read them as images.
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    // broken, chest_ct: the first mask is written, then the run waits for the third image.
    await allowReads(page, 2);
    await sheet(page).getByTestId('prelabel-run').click();
    const progress = sheet(page).getByTestId('prelabel-progress');
    await expect(progress).toContainText('Image 3 of 4', { timeout: 120_000 });
    await expect(sheet(page).getByTestId('prelabel-time-left')).toHaveText(/^(under a minute left|about \d+ min left)$/);
    await sheet(page).getByTestId('prelabel-stop').click();
    await expect(sheet(page).getByTestId('prelabel-stop')).toHaveText(/Stopping after this image/);
    await allowReads(page, Infinity);
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('2 done, 1 failed, 1 not started.', { timeout: 120_000 });
    await expect(sheet(page).getByTestId('prelabel-cases').locator('[data-status="not started"]')).toContainText('CT_AVM.nii.gz');

    const out = await readFolder(page, 'scans');
    expect(Object.keys(out).filter((n) => n.includes('.seg.')).sort()).toEqual([
      'chest_ct.seg.labels.json',
      'chest_ct.seg.nii.gz',
      'chest_upper20.seg.labels.json',
      'chest_upper20.seg.nii.gz',
    ]);
    checkMask('chest_ct.nii.gz', out['chest_ct.seg.nii.gz']!);
    const rec = JSON.parse(out['prelabel.json']!.toString('utf8')) as Record_;
    expect(rec.cancelled).toBe(true);
    expect(rec.cases.map((c) => [c.image, c.status])).toEqual([
      ['broken.nii.gz', 'failed'],
      ['chest_ct.nii.gz', 'done'],
      ['chest_upper20.nii.gz', 'done'],
      ['CT_AVM.nii.gz', 'not started'],
    ]);

    // Open it again on the same folder: the masks of the run are not images.
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await expect(sheet(page).getByTestId('prelabel-images')).toHaveText('4 NIfTI images in scans.');
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await expect(sheet(page).getByRole('note')).toContainText('5 files of an earlier run there will be replaced.');
    expect(errors).toEqual([]);
  });

  test('a browser that cannot write to folders gets one zip (criterion 2)', async ({ page }, testInfo) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: false });
    await openDemoDetails(page);
    const dir = testInfo.outputPath('scans');
    mkdirSync(dir, { recursive: true });
    for (const n of ['chest_upper20.nii.gz', 'broken.nii.gz']) writeFileSync(join(dir, n), FILES[n]!);

    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await expect(sheet(page).getByTestId('prelabel-output')).toContainText('cannot write to a folder, so the masks come as one zip file');
    await sheet(page).getByTestId('prelabel-folder-input').setInputFiles(dir);
    await expect(sheet(page).getByTestId('prelabel-images')).toHaveText('2 NIfTI images in scans.');
    const download = page.waitForEvent('download');
    await sheet(page).getByTestId('prelabel-run').click();
    const zipFile = await download;
    expect(zipFile.suggestedFilename()).toBe('prelabel_Example_model_threshold_demo.zip');
    const entries = unzip(readFileSync(await zipFile.path()));
    expect([...entries.keys()]).toEqual(['chest_upper20.seg.nii.gz', 'chest_upper20.seg.labels.json', 'prelabel.json']);
    checkMask('chest_upper20.nii.gz', entries.get('chest_upper20.seg.nii.gz')!);
    const rec = JSON.parse(entries.get('prelabel.json')!.toString('utf8')) as Record_;
    expect(rec.counts).toEqual({ done: 1, failed: 1, notStarted: 0 });
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('1 done, 1 failed, 0 not started.');
    expect(errors).toEqual([]);
  });
});

/** Entries of a zip, read by hand from its central directory. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extra = zip.readUInt16LE(p + 30);
    const comment = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    out.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    p += 46 + nameLen + extra + comment;
  }
  return out;
}
