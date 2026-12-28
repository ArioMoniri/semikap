import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { addFolder, allowReads, fakeFolders, pick, readFolder, readOnly, touchFile } from './fixtures/prelabel-folders';
import { addModelInReview, addModelInSheet, captureSaves, dropFiles, example, ohifFrame, savedFile, viewportInk, waitForViewer } from './fixtures/ohif';
import { countOnes, cutSlices, readNodeNifti, thresholdLabels, thresholdMargins, voxelMm3, type ThresholdModel } from './fixtures/prelabel';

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
 * with examples/offline/threshold_demo_chest.json, the manifest Library's
 * example models use: the file's own voxel order, the chest CT's 1.32 × 1.32
 * × 5 mm, window 150 / 100). Each written mask must be the
 * labels worked out here from the voxels (e2e/fixtures/prelabel.ts), on the
 * image's own grid and affine.
 */

const DEMO_MANIFEST = 'examples/offline/threshold_demo_chest.json';
const DEMO = JSON.parse(readFileSync(DEMO_MANIFEST, 'utf8')) as {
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
    // M6: Run gives way to Stop, which takes the focus; at the end Close has it.
    await expect(sheet(page).getByTestId('prelabel-stop')).toBeFocused();

    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('3 done, 1 failed, 0 not started.', { timeout: 240_000 });
    await expect(sheet(page).getByRole('button', { name: 'Close', exact: true }).last()).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BUTTON');
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('Masks and labels files and prelabel.json are in masks.');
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

  test('with Scores on: each row says its margin and least sure slice, the list sorts least sure first, and prelabel.json has the scores (#135)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await openDemoDetails(page);
    await addFolder(page, 'scans', FILES);
    await addFolder(page, 'masks', {});
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'masks');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    const scores = sheet(page).getByTestId('prelabel-margins');
    await expect(scores).not.toBeChecked();
    await expect(sheet(page).getByTestId('prelabel-margins-note')).toContainText('it ranks cases of this one model only');
    await scores.check();
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('3 done, 1 failed, 0 not started.', { timeout: 240_000 });

    const out = await readFolder(page, 'masks');
    // The masks are those of the run without scores: worked out here, voxel for voxel.
    for (const name of IMAGES) checkMask(name, out[name.replace('.nii.gz', '.seg.nii.gz')]!);
    type Margin = { available: true; mean: number; voxels: number; leastSureSlice: number; slices: Array<{ slice: number; mean: number; voxels: number }> };
    const rec = JSON.parse(out['prelabel.json']!.toString('utf8')) as Omit<Record_, 'cases'> & { margins: { description: string }; cases: Array<{ image: string; margin?: Margin }> };
    expect(rec.margins.description).toMatch(/^Mean margin between the top two class scores/);
    const means = new Map<string, number>();
    for (const name of IMAGES) {
      const want = thresholdMargins(readNodeNifti(FILES[name]!), MODEL);
      const got = rec.cases.find((c) => c.image === name)!.margin!;
      expect(got.available, name).toBe(true);
      expect(got.voxels, name).toBe(want.voxels);
      expect(got.mean, name).toBeCloseTo(want.mean, 4);
      const lowest = got.slices.reduce((a, b) => (b.mean < a.mean ? b : a));
      expect(got.leastSureSlice, name).toBe(lowest.slice);
      means.set(name, got.mean);
    }
    expect(rec.cases.find((c) => c.image === 'broken.nii.gz')!.margin).toBeUndefined();

    // Each row says its score and least sure slice in words.
    const rows = sheet(page).getByTestId('prelabel-cases').locator('li');
    const rowText = (name: string) => rows.filter({ hasText: name }).getByTestId('prelabel-case-margin');
    for (const name of IMAGES) {
      const got = rec.cases.find((c) => c.image === name)!.margin!;
      const v = got.mean < 0.1 ? got.mean.toFixed(3) : got.mean.toFixed(2);
      await expect(rowText(name)).toHaveText(`margin ${v}, least sure on slice ${got.leastSureSlice}`);
    }
    // Least sure first: lowest mean first, the failed image last.
    const order = async () => (await rows.locator('span.truncate').allTextContents()).map((t) => t.trim());
    expect(await order()).toEqual(['broken.nii.gz', 'chest_ct.nii.gz', 'chest_upper20.nii.gz', 'CT_AVM.nii.gz']);
    const sort = sheet(page).getByTestId('prelabel-least-sure-first');
    await expect(sort).toBeEnabled();
    await sort.check();
    const byMean = [...IMAGES].sort((a, b) => means.get(a)! - means.get(b)!);
    expect(await order()).toEqual([...byMean, 'broken.nii.gz']);
    console.log(`prelabel margins: ${byMean.map((n) => `${n} ${means.get(n)!.toFixed(4)}`).join(', ')}`);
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
    // M5: while it runs, closing or reloading the tab asks first.
    expect(await page.evaluate(() => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    })).toBe(true);
    await sheet(page).getByTestId('prelabel-stop').click();
    await expect(sheet(page).getByTestId('prelabel-stop')).toHaveText(/Stopping after this image/);
    await allowReads(page, Infinity);
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('2 done, 1 failed, 1 not started.', { timeout: 120_000 });
    // Not running any more: nothing to ask on leaving.
    expect(await page.evaluate(() => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    })).toBe(false);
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
    await expect(sheet(page).getByTestId('prelabel-images')).toHaveText('4 NIfTI images in scans. 4 masks or labels files left out.');
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    // M7: the files this tool wrote there are named; nothing of anyone else's is touched.
    await expect(sheet(page).getByTestId('prelabel-replaces')).toHaveText(
      'Replaces 5 files an earlier run of Label a folder wrote there: chest_ct.seg.nii.gz, chest_ct.seg.labels.json, chest_upper20.seg.nii.gz and 2 more.'
    );
    await expect(sheet(page).getByTestId('prelabel-kept')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a person’s own chest_ct.seg.nii.gz is kept byte for byte; the run writes chest_ct-2 and says so (H1)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await openDemoDetails(page);
    // The person's reference mask for the chest CT: a real mask on its grid (the run's own result, made earlier elsewhere).
    const theirs = gzipMask('chest_ct.nii.gz');
    await addFolder(page, 'case', { 'chest_ct.nii.gz': FILES['chest_ct.nii.gz']!, 'chest_ct.seg.nii.gz': theirs });
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'case');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await expect(sheet(page).getByTestId('prelabel-images')).toHaveText('1 NIfTI image in case. 1 mask or labels file left out.');
    await pick(page, 'case');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await expect(sheet(page).getByTestId('prelabel-kept')).toHaveText(
      'Kept: chest_ct.seg.nii.gz, not written by this tool or changed since. This run writes chest_ct-2.seg.nii.gz instead.'
    );
    await expect(sheet(page).getByTestId('prelabel-replaces')).toHaveCount(0);
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('1 done, 0 failed, 0 not started.', { timeout: 240_000 });
    const out = await readFolder(page, 'case');
    expect(out['chest_ct.seg.nii.gz']!.equals(theirs)).toBe(true);
    checkMask('chest_ct.nii.gz', out['chest_ct-2.seg.nii.gz']!);
    const rec = JSON.parse(out['prelabel.json']!.toString('utf8')) as Record_;
    expect(rec.cases[0]).toMatchObject({ image: 'chest_ct.nii.gz', mask: 'chest_ct-2.seg.nii.gz' });

    // Again: its own files are replaced and named; the person then corrects the run's mask, which makes it theirs.
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'case');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'case');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await expect(sheet(page).getByTestId('prelabel-replaces')).toHaveText(
      'Replaces 3 files an earlier run of Label a folder wrote there: chest_ct-2.seg.nii.gz, chest_ct-2.seg.labels.json and prelabel.json.'
    );
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await touchFile(page, 'case', 'chest_ct-2.seg.nii.gz', theirs);
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'case');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'case');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await expect(sheet(page).getByTestId('prelabel-kept')).toContainText('This run writes chest_ct-3.seg.nii.gz instead.');
    expect(errors).toEqual([]);
  });

  test('a correction saved while the run is still going is kept by the next run (H1, by hash)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await openDemoDetails(page);
    const theirs = gzipMask('chest_ct.nii.gz');
    await addFolder(page, 'scans', { 'chest_ct.nii.gz': FILES['chest_ct.nii.gz']!, 'chest_upper20.nii.gz': FILES['chest_upper20.nii.gz']! });
    await addFolder(page, 'out', {});
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'out');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    // chest_ct is written, then the run waits for the second image.
    await allowReads(page, 1);
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-progress')).toContainText('Image 2 of 2', { timeout: 120_000 });
    expect(Object.keys(await readFolder(page, 'out'))).toContain('chest_ct.seg.nii.gz');
    // The person saves their correction over chest_ct's mask now; the run then rewrites prelabel.json after it.
    await touchFile(page, 'out', 'chest_ct.seg.nii.gz', theirs);
    await allowReads(page, Infinity);
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('2 done, 0 failed, 0 not started.', { timeout: 240_000 });
    const times = await page.evaluate(() => Object.fromEntries((window as unknown as { __fs: { state: { times: Record<string, Map<string, number>> } } }).__fs.state.times.out!));
    expect(times['prelabel.json']).toBeGreaterThanOrEqual(times['chest_ct.seg.nii.gz']!);

    // Run again into the same folder: their mask (and the labels file of the run's mask beside it) is kept.
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'out');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await expect(sheet(page).getByTestId('prelabel-kept')).toHaveText(
      'Kept: chest_ct.seg.nii.gz and chest_ct.seg.labels.json, not written by this tool or changed since. This run writes chest_ct-2.seg.nii.gz instead.'
    );
    await expect(sheet(page).getByTestId('prelabel-replaces')).toHaveText(
      'Replaces 3 files an earlier run of Label a folder wrote there: chest_upper20.seg.nii.gz, chest_upper20.seg.labels.json and prelabel.json.'
    );
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('2 done, 0 failed, 0 not started.', { timeout: 240_000 });
    const out = await readFolder(page, 'out');
    expect(out['chest_ct.seg.nii.gz']!.equals(theirs)).toBe(true);
    checkMask('chest_ct.nii.gz', out['chest_ct-2.seg.nii.gz']!);
    const rec = JSON.parse(out['prelabel.json']!.toString('utf8')) as Record_ & { files: Array<{ name: string; sha256: string; bytes: number }> };
    expect(rec.files.map((f) => f.name).sort()).toEqual(['chest_ct-2.seg.labels.json', 'chest_ct-2.seg.nii.gz', 'chest_upper20.seg.labels.json', 'chest_upper20.seg.nii.gz']);
    expect(rec.files.find((f) => f.name === 'chest_ct-2.seg.nii.gz')!.bytes).toBe(out['chest_ct-2.seg.nii.gz']!.length);
    expect(errors).toEqual([]);
  });

  test('a folder that will not take files: found before the model runs, and nothing is said to be there (M2)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await openDemoDetails(page);
    await addFolder(page, 'scans', { 'a.nii.gz': FILES['chest_ct.nii.gz']!, 'b.nii.gz': FILES['chest_ct.nii.gz']! });
    await addFolder(page, 'ro', {});
    await readOnly(page, 'ro');
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'ro');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-summary')).toHaveText('0 done, 0 failed, 2 not started. Nothing was written to ro.', { timeout: 60_000 });
    await expect(sheet(page).getByTestId('prelabel-output-problem')).toHaveText('ro stopped taking files: the folder or the file is read-only. Choose another folder and run again.');
    // No image was read: the model never ran.
    expect(await page.evaluate(() => (window as unknown as { __fs: { state: { reads: number } } }).__fs.state.reads)).toBe(0);
    await expect(sheet(page).getByText(/The run stopped/)).toHaveCount(0);
    expect(Object.keys(await readFolder(page, 'ro'))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('another view during a run: the sheet steps aside, the run goes on, and it is there on coming back (M5)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await openDemoDetails(page);
    await addFolder(page, 'scans', { 'a.nii.gz': FILES['chest_upper20.nii.gz']!, 'b.nii.gz': FILES['chest_upper20.nii.gz']!, 'c.nii.gz': FILES['chest_upper20.nii.gz']! });
    await addFolder(page, 'out', {});
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'out');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    await allowReads(page, 2);
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-progress')).toContainText('Image 3 of 3', { timeout: 120_000 });
    // Evaluate, while the third image waits to be read: no sheet over it, and the tab still asks before closing.
    await page.evaluate(() => (location.hash = '#/evaluate'));
    await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    expect(await page.evaluate(() => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    })).toBe(true);
    await allowReads(page, Infinity);
    await expect
      .poll(async () => JSON.parse((await readFolder(page, 'out'))['prelabel.json']!.toString('utf8')).endedAt, { timeout: 120_000 })
      .not.toBeNull();
    await page.evaluate(() => (location.hash = '#/library/models'));
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('3 done, 0 failed, 0 not started.');
    const rec = JSON.parse((await readFolder(page, 'out'))['prelabel.json']!.toString('utf8')) as Record_;
    expect(rec.cancelled).toBe(false);
    expect(rec.cases.map((c) => c.status)).toEqual(['done', 'done', 'done']);
    expect(errors).toEqual([]);
  });

  test('a model of five labels under a label list: the mapping step, then the mapped masks and what was left out (M7, L1)', async ({ page }) => {
    const errors = watchErrors(page);
    await fakeFolders(page, { picker: true });
    await page.goto('/#/library/labels');
    await page.getByRole('region', { name: 'Label lists' }).getByRole('button', { name: 'Brain AVM (CT angiography)' }).click();
    await page.goto('/#/library/models');
    await library(page).getByTestId('library-add').click();
    await addModelInSheet(page, [example('label-mapping/vessel_bands.onnx'), example('label-mapping/vessel_bands.json')]);
    const row = library(page).getByTestId('library-row').filter({ hasText: 'Vessel bands' });
    await row.getByRole('button', { name: /Vessel bands/ }).first().click();
    await addFolder(page, 'scans', { 'CT_AVM.nii.gz': FILES['CT_AVM.nii.gz']! });
    await addFolder(page, 'out', {});
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'out');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    // No mapping saved for this model and list: the run waits for the check.
    await expect(sheet(page).getByTestId('prelabel-mapping')).toContainText('Not checked yet for Brain AVM (CT angiography).');
    await expect(sheet(page).getByTestId('prelabel-run')).toBeDisabled();
    await sheet(page).getByTestId('prelabel-check-mapping').click();
    const match = page.getByRole('dialog', { name: 'Match labels' });
    await expect(match).toBeVisible();
    await match.getByLabel('Model label for Vessels').selectOption({ label: 'arteries' });
    await match.getByRole('button', { name: 'Save' }).click();
    await expect(sheet(page).getByTestId('prelabel-mapping')).toContainText('Saved mapping to Brain AVM (CT angiography):');
    await expect(sheet(page).getByTestId('prelabel-run')).toBeEnabled();
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('1 done, 0 failed, 0 not started.', { timeout: 240_000 });
    await expect(sheet(page).getByTestId('prelabel-left-out')).toHaveText('Left out, as mapped: small_vessels, veins.');
    const out = await readFolder(page, 'out');
    const rec = JSON.parse(out['prelabel.json']!.toString('utf8')) as Record_ & { labelList: { name: string }; cases: Array<{ leftOut?: Array<{ name: string; voxels: number }> }> };
    expect(rec.labelList.name).toBe('Brain AVM (CT angiography)');
    expect(rec.cases[0]!.leftOut!.map((l) => l.name)).toEqual(['small_vessels', 'veins']);
    // The vessel bands' own counts for this scan (e2e/label-mapping.spec.ts).
    expect(rec.cases[0]!.leftOut!.map((l) => l.voxels)).toEqual([81236, 65054]);
    expect(rec.cases[0]!.labels!.map((l) => [l.name, l.voxels])).toEqual([
      ['Vessels', 39576],
      ['AVM nidus', 10830],
      ['Haemorrhage', 37768],
    ]);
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

test.describe('Label a folder next to Review', () => {
  test.setTimeout(600_000);

  for (const name of ['chest_ct.nii.gz', 'CT_AVM.nii.gz']) {
    test(`${name}: the labels file is the one Review › Export writes for the same model (M4)`, async ({ page }) => {
      const errors = watchErrors(page);
      await captureSaves(page);
      await fakeFolders(page, { picker: true });
      await page.goto('/#/radiology');
      await waitForViewer(page);
      await dropFiles(page.getByTestId('image-dropzone'), [{ name, base64: FILES[name]!.toString('base64') }]);
      await expect(page.getByRole('status', { name: 'Study' })).toContainText(name, { timeout: 180_000 });
      const frame = await ohifFrame(page);
      await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
      await page.getByRole('tab', { name: 'Run' }).click();
      await addModelInReview(page, [example('threshold_seg.onnx'), { name: 'threshold_demo.json', base64: readFileSync(DEMO_MANIFEST).toString('base64') }]);
      const run = page.getByRole('button', { name: 'Run model on this series' });
      await expect(run).toBeEnabled({ timeout: 30_000 });
      await run.click();
      await expect(frame.getByText('over_150_HU').first()).toBeVisible({ timeout: 240_000 });
      await page.getByRole('tab', { name: 'Export' }).click();
      const panel = page.getByRole('tabpanel', { name: 'Export' });
      await expect(panel.getByRole('table', { name: 'Label volumes' }).locator('tbody tr')).toHaveCount(1, { timeout: 60_000 });
      await panel.getByRole('button', { name: /labels file/i }).click();
      const review = JSON.parse((await savedFile(page, /\.labels\.json$/)).toString('utf8')) as Record<string, unknown> & { labels: object[] };

      // The same model, from Library, over a folder holding the same file.
      await addFolder(page, 'scans', { [name]: FILES[name]! });
      await addFolder(page, 'out', {});
      await page.evaluate(() => (location.hash = '#/library/models'));
      const row = library(page).getByTestId('library-row').filter({ hasText: DEMO.name });
      await row.getByRole('button', { name: DEMO.name }).first().click();
      await details(page).getByRole('button', { name: 'Label a folder' }).click();
      await pick(page, 'scans');
      await sheet(page).getByTestId('prelabel-choose-images').click();
      await pick(page, 'out');
      await sheet(page).getByTestId('prelabel-choose-output').click();
      await sheet(page).getByTestId('prelabel-run').click();
      await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('1 done', { timeout: 240_000 });
      const out = await readFolder(page, 'out');
      const ours = JSON.parse(out[name.replace('.nii.gz', '.seg.labels.json')]!.toString('utf8')) as typeof review;
      for (const key of Object.keys(review)) expect(ours[key], key).toEqual(review[key]);
      expect(ours).toEqual(review);
      checkMask(name, out[name.replace('.nii.gz', '.seg.nii.gz')]!);
      expect(errors).toEqual([]);
    });
  }

  test('after a Review run on the chest CT in the same tab, Label a folder on the same file and model finishes (M3)', async ({ page }) => {
    const errors = watchErrors(page);
    let crashed = false;
    page.on('crash', () => (crashed = true));
    await fakeFolders(page, { picker: true });
    await page.goto('/#/library/labels');
    await page.getByRole('region', { name: 'Label lists' }).getByRole('button', { name: 'Brain AVM (CT angiography)' }).click();
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct.nii.gz', base64: FILES['chest_ct.nii.gz']!.toString('base64') }]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', { timeout: 180_000 });
    await page.getByRole('tab', { name: 'Run' }).click();
    await addModelInReview(page, [example('label-mapping/vessel_bands.onnx'), example('label-mapping/vessel_bands.json')]);
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    const match = page.getByRole('dialog', { name: 'Match labels' });
    await match.getByLabel('Model label for Vessels').selectOption({ label: 'arteries' });
    await match.getByRole('button', { name: 'Run' }).click();
    // The result is in the viewer, and the app has moved on to Export.
    const frame = await ohifFrame(page);
    await expect(frame.getByText('AVM nidus').first()).toBeVisible({ timeout: 480_000 });
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(page.getByText(/Left out, as mapped/)).toBeVisible();

    await addFolder(page, 'scans', { 'chest_ct.nii.gz': FILES['chest_ct.nii.gz']! });
    await addFolder(page, 'out', {});
    await page.evaluate(() => (location.hash = '#/library/models'));
    const row = library(page).getByTestId('library-row').filter({ hasText: 'Vessel bands' });
    await row.getByRole('button', { name: /Vessel bands/ }).first().click();
    await details(page).getByRole('button', { name: 'Label a folder' }).click();
    await pick(page, 'scans');
    await sheet(page).getByTestId('prelabel-choose-images').click();
    await pick(page, 'out');
    await sheet(page).getByTestId('prelabel-choose-output').click();
    // The mapping confirmed in Review is the one the folder run uses.
    await expect(sheet(page).getByTestId('prelabel-mapping')).toContainText('Saved mapping to Brain AVM (CT angiography):');
    await sheet(page).getByTestId('prelabel-run').click();
    await expect(sheet(page).getByTestId('prelabel-summary')).toContainText('1 done, 0 failed, 0 not started.', { timeout: 480_000 });
    expect(crashed).toBe(false);
    const rec = JSON.parse((await readFolder(page, 'out'))['prelabel.json']!.toString('utf8')) as Record_;
    expect(rec.counts).toEqual({ done: 1, failed: 0, notStarted: 0 });
    expect(errors).toEqual([]);
  });
});

/** A one-byte mask on a file's grid (its header, as uint8), gzipped: the person's own reference mask in the H1 test. */
function gzipMask(name: string): Buffer {
  const raw = gunzipSync(FILES[name]!);
  const head = Buffer.from(raw.subarray(0, raw.readFloatLE(108)));
  head.writeInt16LE(2, 70);
  head.writeInt16LE(8, 72);
  head.writeFloatLE(1, 112);
  head.writeFloatLE(0, 116);
  return gzipSync(Buffer.concat([head, Buffer.from(expected[name]!)]));
}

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
