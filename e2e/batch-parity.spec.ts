import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { addModelInReview, dropFiles, example, ohifFrame, openCtAvm, viewportInk, waitForViewer, type DropFile } from './fixtures/ohif';

/**
 * Evaluate's batch runs give what a single run in Review gives (#167), and
 * Evaluate scores a model under the label mapping saved for it in Review
 * (#170). Both on real CTs; every expected number is worked out here from
 * the image file itself, never from the app.
 *
 *  - #167, examples/real/chest_ct.nii.gz (IDC, CC BY 4.0), stored LPS: the
 *    stand-in tests/fixtures/onnx/rising_x.onnx asks for RAS input and marks
 *    the voxels whose value rises by more than 100.5 HU from the previous
 *    voxel along x. In RAS order x runs to the patient's right, so in the
 *    file's own order (i to the left) a voxel is marked when it is over
 *    100.5 HU above the next voxel along i (the voxel past the last counts
 *    as 0). That mask is the reference. Review's run and the Batch tool's run
 *    must both score Dice 1 against it.
 *  - #170, examples/CT_AVM.nii.gz (interim test image, see examples/README.md)
 *    under the example list "Brain AVM (CT angiography)": the five-label
 *    examples/label-mapping/vessel_bands.onnx with arteries and veins mapped
 *    to Vessels, nidus to AVM nidus, Haemorrhage left empty. Its bands are in
 *    the file's stored numbers (scripts/build_vessel_bands_onnx.py): veins
 *    80 to 139, arteries 140 to 199, nidus 200 and above. The reference drawn
 *    here is Vessels 100 to 199 and AVM nidus 220 and above, so the expected
 *    Dice of each list label is counted from the file.
 */

interface Nifti {
  header: Buffer;
  dims: [number, number, number];
  values: Float64Array;
}

function readNiftiFile(path: string): Nifti {
  const raw = gunzipSync(readFileSync(path));
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)] as [number, number, number];
  const datatype = v.getInt16(70, true);
  const off = v.getFloat32(108, true);
  const n = dims[0] * dims[1] * dims[2];
  const values = new Float64Array(n);
  // Stored numbers (the scale is applied by the app; the rules below are written in stored numbers).
  for (let i = 0; i < n; i++) values[i] = datatype === 2 ? v.getUint8(off + i) : v.getInt16(off + 2 * i, true);
  return { header: Buffer.from(raw.subarray(0, 348)), dims, values };
}

/** A uint8 mask with the image's own header (dims and affine), as a .nii file. */
function maskFile(name: string, image: Nifti, mask: Uint8Array): DropFile & { buffer: Buffer } {
  const header = Buffer.from(image.header);
  header.writeInt16LE(2, 70); // datatype uint8
  header.writeInt16LE(8, 72); // bitpix
  header.writeFloatLE(352, 108); // vox_offset
  header.writeFloatLE(1, 112); // scl_slope
  header.writeFloatLE(0, 116); // scl_inter
  const buffer = Buffer.concat([header, Buffer.alloc(4), Buffer.from(mask)]);
  return { name, base64: buffer.toString('base64'), buffer };
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Segmentations in the viewer (one appears when a run is written back). */
async function segmentationCount(frame: Frame): Promise<number> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      return w.services ? w.services.segmentationService.getSegmentations().length : 0;
    })
    .catch(() => 0);
}

const runButton = (page: Page) => page.getByRole('button', { name: 'Run model on this series' });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Match labels' });

/** Review › Radiology with a study open from `files`, the Run step shown. */
async function openStudy(page: Page, open: () => Promise<Frame>): Promise<Frame> {
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const frame = await open();
  await page.getByRole('tab', { name: 'Run' }).click();
  return frame;
}

/** Evaluate › Score cases, without reloading (the study and the result stay). */
async function scoreCases(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: /^Score cases/ }).click();
  await expect(page.getByRole('heading', { name: 'Score cases', level: 1 })).toBeVisible();
}

/** Score the latest model result against a reference file; returns the table's rows as "name: Dice". */
async function scoreAgainst(page: Page, reference: { name: string; buffer: Buffer }): Promise<string[]> {
  await page.getByLabel('Ground-truth mask file').setInputFiles({ name: reference.name, mimeType: 'application/octet-stream', buffer: reference.buffer });
  await expect(page.getByText(`Loaded reference mask "${reference.name}" on the viewer grid`)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('checkbox', { name: /^Compute surface distances \(HD95, ASSD\)\. Slower on large/ }).uncheck();
  await page.getByRole('button', { name: 'Score against reference' }).click();
  const table = page.getByRole('table', { name: 'Scores per label' });
  await expect(table).toBeVisible({ timeout: 120_000 });
  return table.locator('tbody tr').evaluateAll((rows) => rows.map((r) => `${r.children[0]!.textContent}: ${r.children[1]!.textContent}`));
}

/** The Batch tool on Score cases: one image, its reference, two models; returns "model: mean Dice". */
async function runBatch(page: Page, image: { name: string; buffer: Buffer }, reference: { name: string; buffer: Buffer }, modelA: string, modelB: string): Promise<{ dice: string[]; notice: string }> {
  const batch = page.getByRole('region', { name: 'Batch', exact: true });
  await batch.getByLabel('Images', { exact: true }).setInputFiles({ ...image, mimeType: 'application/octet-stream' });
  await batch.getByLabel('Ground-truth masks (optional)').setInputFiles({ ...reference, mimeType: 'application/octet-stream' });
  await expect(batch).toContainText('1 case, 1 with ground truth');
  for (const [field, name] of [['Model A', modelA], ['Model B', modelB]] as const) {
    const select = batch.getByRole('combobox', { name: field, exact: true });
    const value = await select.evaluate((el, n) => Array.from((el as HTMLSelectElement).options).find((o) => o.text.startsWith(n))?.value ?? '', name);
    expect(value).not.toBe('');
    await select.selectOption(value);
  }
  await batch.getByRole('button', { name: 'Run batch' }).click();
  const notice = batch.getByText(/^Done: 1 of 1 case ran/);
  await expect(notice).toBeVisible({ timeout: 300_000 });
  const table = batch.getByRole('table', { name: 'Dice against ground truth per model' });
  const dice = await table.locator('tbody tr').evaluateAll((rows) => rows.map((r) => `${r.children[0]!.textContent}: ${r.children[2]!.textContent}`));
  return { dice, notice: (await notice.textContent()) ?? '' };
}

test.describe('Evaluate batch runs and Review agree', () => {
  test.setTimeout(600_000);

  test('#167: on the LPS chest CT a model asking for RAS input gives the same mask in Review and in a batch run', async ({ page }) => {
    const errors = watchErrors(page);
    const ct = readNiftiFile('examples/real/chest_ct.nii.gz');
    const [nx, ny, nz] = ct.dims;
    // The stand-in's rule in the file's own order (see the comment at the top).
    const expected = new Uint8Array(nx * ny * nz);
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const at = i + nx * (j + ny * k);
          const next = i + 1 < nx ? ct.values[at + 1]! : 0;
          if (ct.values[at]! - next > 100.5) expected[at] = 1;
        }
    const marked = expected.reduce((s, v) => s + v, 0);
    expect(marked).toBeGreaterThan(10_000);
    const reference = maskFile('chest_ct_seg.nii', ct, expected);

    const manifest = {
      name: 'Rising along x (stand-in)',
      version: '1.0.0',
      license: 'CC0-1.0',
      modality: 'CT',
      // The chest CT's own voxel size, so the model sees the file's grid.
      spacing: [1.316406011581421, 1.316406011581421, 5],
      orientation: 'RAS',
      normalization: { type: 'none' },
      inference: { type: 'whole' },
      output: { type: 'segmentation', labels: { 0: 'background', 1: 'rising' } },
    };
    const standIn: DropFile[] = [
      { name: 'rising_x.onnx', base64: readFileSync('tests/fixtures/onnx/rising_x.onnx').toString('base64') },
      { name: 'rising_x.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ];

    const frame = await openStudy(page, async () => {
      await dropFiles(page.getByTestId('image-dropzone'), [example('real/chest_ct.nii.gz')]);
      await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41', { timeout: 120_000 });
      const f = await ohifFrame(page);
      await expect.poll(() => viewportInk(f), { timeout: 60_000 }).toBeGreaterThan(2000);
      return f;
    });
    // A second model for the batch's pair: the threshold example.
    await addModelInReview(page, [example('threshold_seg.onnx'), example('offline/threshold_demo.json')]);
    await addModelInReview(page, standIn);
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await runButton(page).click();
    await expect.poll(() => segmentationCount(frame), { timeout: 180_000 }).toBe(1);

    // Review's run against the reference: the same mask.
    await scoreCases(page);
    expect(await scoreAgainst(page, reference)).toEqual(['rising(1): 1.000']);

    // The batch run of the same model on the same file: the same mask.
    const image = { name: 'chest_ct.nii.gz', buffer: readFileSync('examples/real/chest_ct.nii.gz') };
    const out = await runBatch(page, image, reference, manifest.name, 'Example model: threshold demo');
    expect(out.dice).toContain(`${manifest.name} 1.0.0: 1.000`);
    expect(errors).toEqual([]);
  });

  test('#170: under a saved label mapping Score cases and a batch run score the list’s labels, with the Dice counted from the file', async ({ page }) => {
    const errors = watchErrors(page);
    const LIST = 'Brain AVM (CT angiography)';
    const MODEL = 'Vessel bands (label mapping test)';
    const ct = readNiftiFile('examples/CT_AVM.nii.gz');
    const n = ct.values.length;
    // Reference, in the list's values: Vessels (1) 100 to 199, AVM nidus (2) 220 and above.
    const ref = new Uint8Array(n);
    // What the mapped model gives: Vessels from veins and arteries (80 to 199), AVM nidus from the nidus (200 and above).
    const pred = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const s = ct.values[i]!;
      ref[i] = s >= 220 ? 2 : s >= 100 && s < 200 ? 1 : 0;
      pred[i] = s >= 200 ? 2 : s >= 80 ? 1 : 0;
    }
    const dice = (label: number) => {
      let tp = 0;
      let p = 0;
      let r = 0;
      for (let i = 0; i < n; i++) {
        if (pred[i] === label) p++;
        if (ref[i] === label) r++;
        if (pred[i] === label && ref[i] === label) tp++;
      }
      return (2 * tp) / (p + r);
    };
    const vessels = dice(1);
    const nidus = dice(2);
    expect(vessels).toBeGreaterThan(0.5);
    expect(vessels).toBeLessThan(0.99);
    expect(nidus).toBeGreaterThan(0.3);
    expect(nidus).toBeLessThan(0.99);
    const reference = maskFile('CT_AVM_seg.nii', ct, ref);

    // The example list, then the model run in Review through the mapping sheet.
    await page.goto('/#/library/labels');
    await page.getByRole('region', { name: 'Label lists' }).getByRole('button', { name: LIST }).click();
    await expect(page.getByRole('table', { name: 'Label lists' }).getByRole('row', { name: /Brain AVM \(CT angiography\)/ })).toContainText('Review and Evaluate');
    const frame = await openStudy(page, () => openCtAvm(page));
    await addModelInReview(page, [example('threshold_seg.onnx'), example('offline/threshold_demo.json')]);
    await addModelInReview(page, [example('label-mapping/vessel_bands.onnx'), example('label-mapping/vessel_bands.json')]);
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await runButton(page).click();
    await sheet(page).getByLabel('Model label for Vessels').selectOption({ label: 'arteries' });
    await sheet(page).getByRole('button', { name: 'Add another model label to Vessels' }).click();
    await sheet(page).getByLabel('Model label 2 for Vessels').selectOption({ label: 'veins' });
    await sheet(page).getByLabel('Model label for Haemorrhage').selectOption({ label: 'Leave empty' });
    await sheet(page).getByRole('button', { name: 'Run' }).click();
    await expect(sheet(page)).toBeHidden();
    await expect.poll(() => segmentationCount(frame), { timeout: 180_000 }).toBe(1);

    // Score cases: the list's names, and each label's Dice as counted above.
    await scoreCases(page);
    const rows = await scoreAgainst(page, reference);
    expect(rows).toEqual([`Vessels(1): ${vessels.toFixed(3)}`, `AVM nidus(2): ${nidus.toFixed(3)}`, `Mean: ${((vessels + nidus) / 2).toFixed(3)}`]);
    await expect(page.getByText('Scored as Brain AVM (CT angiography) labels, with the saved label mapping.', { exact: false })).toBeVisible();

    // The Batch tool: the same mapping, the same per-case mean over the list's labels.
    const image = { name: 'CT_AVM.nii.gz', buffer: readFileSync('examples/CT_AVM.nii.gz') };
    const out = await runBatch(page, image, reference, MODEL, 'Example model: threshold demo');
    expect(out.dice).toContain(`${MODEL} 1.0.0: ${((vessels + nidus) / 2).toFixed(3)}`);
    expect(out.notice).toContain(`${MODEL} 1.0.0 was scored with its label mapping for ${LIST}.`);

    // New comparison › Run on images says so before it runs.
    await page.evaluate(() => void (window.location.hash = '#/evaluate/new/cases?kind=segmentation&source=images'));
    const setup = page.getByRole('region', { name: 'New comparison' });
    await setup.getByRole('button', { name: 'Images', exact: true }).setInputFiles({ name: image.name, mimeType: 'application/gzip', buffer: image.buffer });
    await setup.getByRole('button', { name: 'Reference masks', exact: true }).setInputFiles({ name: 'CT_AVM.nii.gz', mimeType: 'application/octet-stream', buffer: reference.buffer });
    await setup.getByRole('button', { name: /^Next: choose the models/ }).click();
    await setup.getByRole('checkbox', { name: new RegExp(`^${MODEL.replace(/[()]/g, '\\$&')}`) }).check();
    await setup.getByRole('checkbox', { name: /^Example model: threshold demo/ }).check();
    await setup.getByRole('button', { name: /^Next: review and run/ }).click();
    await expect(setup.getByTestId('mapping-note')).toHaveCount(1);
    await expect(setup.getByTestId('mapping-note')).toContainText(`${MODEL} 1.0.0 runs with the label mapping saved for ${LIST}.`);
    expect(errors).toEqual([]);
  });
});
