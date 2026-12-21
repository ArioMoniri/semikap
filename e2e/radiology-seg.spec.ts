import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { addModelInReview, captureSaves, dropFiles, example, ohifFrame, openCtAvm, savedFile, viewportInk, waitForViewer, type DropFile } from './fixtures/ohif';
import { shownError } from './fixtures/notices';
import { checkDicomSeg } from '../scripts/check-dicom-seg.mjs';
import { answerQuestions } from './fixtures/ask';

/**
 * DICOM-SEG round trip in OHIF: a model result on CT_AVM is exported as a
 * DICOM-SEG, then loaded back together with the series it references (the
 * converted DICOM series TAMIAS exports). OHIF must hydrate it (the OHIF CSP
 * forbids eval; the SEG loader used to die on ndarray's `new Function`) and
 * show the segment with the voxel count it was exported with.
 */

/** A file size as the app's "Saved" line writes it (src/lib/ui/format.ts formatBytes). */
const formatBytes = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/** Entries of a ZIP written with stored (uncompressed) entries, as TAMIAS writes them. */
function unzipStored(zip: Buffer): DropFile[] {
  const out: DropFile[] = [];
  let off = 0;
  while (zip.readUInt32LE(off) === 0x04034b50) {
    const size = zip.readUInt32LE(off + 18);
    const nameLen = zip.readUInt16LE(off + 26);
    const extra = zip.readUInt16LE(off + 28);
    const name = zip.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const start = off + 30 + nameLen + extra;
    out.push({ name: name.split('/').pop()!, base64: zip.subarray(start, start + size).toString('base64') });
    off = start + size;
  }
  return out;
}

/** Labelled voxels per segmentation OHIF holds, by segmentation label (null while OHIF starts). */
async function segmentationVoxels(frame: Frame): Promise<Record<string, number> | null> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    if (!w.services || !w.cornerstone) return null;
    const out: Record<string, number> = {};
    for (const seg of w.services.segmentationService.getSegmentations()) {
      const lm = seg.representationData.Labelmap;
      let n = 0;
      for (const id of lm?.imageIds ?? []) {
        const img = w.cornerstone.cache.getImage(id);
        if (!img) continue;
        const px: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
        for (let i = 0; i < px.length; i++) if (px[i]) n++;
      }
      out[seg.label] = n;
    }
    return out;
  }).catch(() => null); // the frame is navigating (the viewer restarts)
}

/**
 * Where the labelled voxels are, per segmentation label: a sum over every
 * labelled voxel of its position in the stack (slice by slice as the viewer
 * orders the labelmap) times its value, so the same count in other places,
 * or under another value, differs.
 */
async function segmentationPlaces(frame: Frame): Promise<Record<string, string> | null> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    if (!w.services || !w.cornerstone) return null;
    const out: Record<string, string> = {};
    for (const seg of w.services.segmentationService.getSegmentations()) {
      const lm = seg.representationData.Labelmap;
      let sum = 0n;
      let k = 0;
      for (const id of lm?.imageIds ?? []) {
        const img = w.cornerstone.cache.getImage(id);
        const px: ArrayLike<number> = img ? (img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData()) : [];
        const base = BigInt(k++) * BigInt(px.length);
        for (let i = 0; i < px.length; i++) if (px[i]) sum += (base + BigInt(i)) * BigInt(px[i]!);
      }
      out[seg.label] = sum.toString();
    }
    return out;
  }).catch(() => null);
}

/** The bytes of the file last saved under `name` (captureSaves), cleared first so a second save is not read as the first. */
async function saveAndRead(page: Page, click: () => Promise<void>, pattern: RegExp): Promise<{ name: string; bytes: Buffer }> {
  await page.evaluate(() => {
    (window as unknown as { __tamiasSaved: object }).__tamiasSaved = {};
  });
  await click();
  const bytes = await savedFile(page, pattern);
  const name = await page.evaluate(() => (window as unknown as { __tamiasLastSaved?: string }).__tamiasLastSaved ?? '');
  return { name, bytes };
}

async function runThresholdModel(page: Page, frame: Frame): Promise<void> {
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  manifest.spacing = [0.72, 0.721, 1];
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [
    example('threshold_seg.onnx'),
    { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
}

test.describe('DICOM-SEG in OHIF', () => {
  test.setTimeout(300_000);

  test('a DICOM-SEG exported for CT_AVM loads back with its series', async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && /EvalError|unsafe-eval|Content Security Policy/i.test(m.text())) errors.push(m.text());
    });
    // Opening the series again replaces the study with the model result.
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await captureSaves(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    let frame = await openCtAvm(page);
    await runThresholdModel(page, frame);
    const exported = (await segmentationVoxels(frame))?.['Intensity-Threshold-Test output'];
    expect(exported).toBeGreaterThan(1000);
    const places = (await segmentationPlaces(frame))?.['Intensity-Threshold-Test output'];

    // Export: the SEG and the converted series it references. The classic binary type is the default (#156).
    const exportHeader = page.getByRole('tab', { name: 'Export' });
    const segButton = page.getByRole('button', { name: /DICOM-SEG/ });
    if (!(await segButton.isVisible())) await exportHeader.click();
    await expect(page.getByRole('radio', { name: /Classic binary/ })).toBeChecked();
    const { bytes: seg, name: segName } = await saveAndRead(page, () => segButton.click(), /_seg\.dcm$/);
    expect(segName).toBe('CT_AVM_Intensity-Threshold-Test_seg.dcm');
    expect(seg.subarray(128, 132).toString('latin1')).toBe('DICM');
    // Kept with the test's output, for a second reader (scripts/check_dicom_seg.py, highdicom).
    writeFileSync(testInfo.outputPath('binary_seg.dcm'), seg);
    // The file is a valid classic binary SEG, read by a checker that does not share the app's reader or the viewer's writer.
    const check = checkDicomSeg(new Uint8Array(seg));
    expect(check.problems).toEqual([]);
    expect(check.type).toBe('binary');
    expect(Object.values(check.segments).map((x) => x.voxels)).toEqual([exported]);
    await expect(page.getByRole('status', { name: 'Last saved file' })).toHaveText(
      `Saved CT_AVM_Intensity-Threshold-Test_seg.dcm (${formatBytes(seg.length)}). Classic binary DICOM-SEG.`
    );
    await page.getByRole('button', { name: /Converted DICOM series/ }).click();
    const series = unzipStored(await savedFile(page, /__dicom_series\.zip$/));
    expect(series).toHaveLength(154);

    // Load the series and the SEG together.
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [
      ...series,
      { name: segName, base64: seg.toString('base64') },
    ]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz (CT, series 1)', {
      timeout: 120_000,
    });
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 242 × 154');
    frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

    // The SEG opened with its series is shown at once (no double-click on its
    // thumbnail), under the name TAMIAS wrote: the model's output, not
    // dcmjs's "Research Derived series".
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
    await expect
      .poll(async () => (await segmentationVoxels(frame)) ?? {}, { timeout: 60_000 })
      .toEqual({ 'Intensity-Threshold-Test output': exported });
    // The same voxels, not only as many.
    expect(await segmentationPlaces(frame)).toEqual({ 'Intensity-Threshold-Test output': places });
    await expect(frame.getByText('Research Derived series')).toHaveCount(0);
    await expect(page.getByText(/segmentation could not be shown/)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('the label map type is offered too: a valid SEG, said in the Saved line, and it loads back (#156)', async ({ page }, testInfo) => {
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await captureSaves(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await runThresholdModel(page, frame);
    const exported = (await segmentationVoxels(frame))?.['Intensity-Threshold-Test output'];
    const exportHeader = page.getByRole('tab', { name: 'Export' });
    const segButton = page.getByRole('button', { name: /DICOM-SEG/ });
    if (!(await segButton.isVisible())) await exportHeader.click();
    // One line on when to use each.
    await expect(page.getByText('Read by most PACS and DICOM tools.', { exact: false })).toBeVisible();
    await expect(page.getByText('only recent viewers and tools read it', { exact: false })).toBeVisible();
    // The type is chosen before the button that saves it: the field sits above it.
    const typeBox = (await page.getByRole('group', { name: 'DICOM-SEG type' }).boundingBox())!;
    expect(typeBox.y + typeBox.height).toBeLessThanOrEqual((await segButton.boundingBox())!.y);
    await page.getByRole('radio', { name: /Label map/ }).check();
    const { bytes, name } = await saveAndRead(page, () => segButton.click(), /_seg\.dcm$/);
    writeFileSync(testInfo.outputPath('labelmap_seg.dcm'), bytes);
    const check = checkDicomSeg(new Uint8Array(bytes));
    expect(check.problems).toEqual([]);
    expect(check.type).toBe('labelmap');
    await expect(page.getByRole('status', { name: 'Last saved file' })).toHaveText(`Saved ${name} (${formatBytes(bytes.length)}). Label map DICOM-SEG.`);
    // A NIfTI save says so too, with its own name.
    const nifti = await saveAndRead(page, () => page.getByRole('button', { name: /Save NIfTI/ }).click(), /\.nii\.gz$/);
    await expect(page.getByRole('status', { name: 'Last saved file' })).toHaveText(`Saved CT_AVM_Intensity-Threshold-Test_seg.nii.gz (${formatBytes(nifti.bytes.length)}).`);

    // It loads back on the open CT with the same voxel count.
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'labelmap_seg.dcm', base64: bytes.toString('base64') }]);
    await expect
      .poll(async () => Object.values((await segmentationVoxels(frame)) ?? {}).includes(exported!), { timeout: 120_000 })
      .toBe(true);

    // The Saved line is about the segmentation it was saved from: the one loaded from the file is
    // another segmentation, so the line is cleared rather than naming a file saved from the old one.
    await page.getByRole('tab', { name: 'Export' }).click();
    await expect(page.getByRole('button', { name: /DICOM-SEG/ })).toBeEnabled();
    await expect(page.getByRole('status', { name: 'Last saved file' })).toHaveText('');
  });

  test('a DICOM-SEG opened on its own joins the study it labels, or says what is missing', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await captureSaves(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await runThresholdModel(page, frame);
    const exportHeader = page.getByRole('tab', { name: 'Export' });
    const segButton = page.getByRole('button', { name: /DICOM-SEG/ });
    if (!(await segButton.isVisible())) await exportHeader.click();
    await segButton.click();
    const seg = { name: 'only_seg.dcm', base64: (await savedFile(page, /_seg\.dcm$/)).toString('base64') };

    // CT_AVM is open and the SEG labels it: the study is reopened with it.
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [seg]);
    const modalities = () =>
      frame
        .evaluate(() =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ((window as any).services?.displaySetService.getActiveDisplaySets() ?? []).map((d: { Modality: string }) => d.Modality).sort()
        )
        .catch(() => []);
    await expect.poll(modalities, { timeout: 120_000 }).toEqual(['CT', 'SEG']);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

    // Nothing open: the SEG alone is refused with the reason.
    await page.reload();
    await waitForViewer(page);
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [seg]);
    await expect(shownError(page, /only_seg\.dcm is a DICOM-SEG and the image series it labels is not loaded/)).toBeVisible();
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open');

    // The next open that works clears that error.
    await openCtAvm(page);
    await expect(page.getByText(/only_seg\.dcm/)).toHaveCount(0);
  });

  test('a local DICOM series opened again after its NIfTI shows its middle slice', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await captureSaves(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    let frame = await openCtAvm(page);
    await runThresholdModel(page, frame);
    const exportHeader = page.getByRole('tab', { name: 'Export' });
    const zipButton = page.getByRole('button', { name: /Converted DICOM series/ });
    if (!(await zipButton.isVisible())) await exportHeader.click();
    await zipButton.click();
    const series = unzipStored(await savedFile(page, /__dicom_series\.zip$/));
    // Same UIDs as the NIfTI conversion on screen (OHIF has cached them).
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), series);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz (CT, series 1)', { timeout: 120_000 });
    frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    const slice = await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      return s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).getCurrentImageIdIndex();
    });
    expect(slice).toBe(77);
  });

  test('an IDC DICOM-SEG opens on its CT with its segment (LIDC-IDRI-0001)', async ({ page }) => {
    const errors: string[] = [];
    // e.g. "The stack viewport has been destroyed" when the SEG replaced the
    // viewport while it was still scrolling.
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && /EvalError|Content Security Policy/.test(m.text())) errors.push(m.text());
    });
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
    // The collection list is fetched only when asked for.
    await page.getByRole('button', { name: 'List collections' }).click();
    await page.getByLabel('Collection').selectOption('lidc_idri');
    await page.getByLabel('Modality').selectOption('SEG');
    await page.getByPlaceholder('e.g. TCGA-CC-A8KK').fill('LIDC-IDRI-0001');
    await page.getByRole('button', { name: /^Search$/ }).click();
    // Only the CT study has a SEG; the row has the real counts.
    const study = page.getByRole('button', { name: /LIDC-IDRI-0001/ });
    await expect(study).toHaveCount(1, { timeout: 60_000 });
    await expect(study).toContainText('CT, SEG, SR');
    await expect(study).toContainText('9 series · 141 images');
    await study.click();
    const segRow = page
      .locator('li li') // series rows sit inside the study row
      .filter({ has: page.getByRole('button', { name: 'Open' }) })
      .filter({ hasText: 'Segmentation of Nodule 1 - Annotation Nodule 001' });
    // The four SEG rows differ only at the end of their description: the
    // whole description is on screen (it wraps, #154), never cut.
    const desc = segRow.getByText('Segmentation of Nodule 1 - Annotation Nodule 001', { exact: true });
    await expect(desc).toBeVisible({ timeout: 60_000 });
    const [descBox, rowBox] = [await desc.boundingBox(), await segRow.boundingBox()];
    expect(descBox!.x + descBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width);
    expect(await desc.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(study).toContainText('9 series · 141 images');
    await segRow.getByRole('button', { name: 'Open' }).click({ timeout: 60_000 });
    await expect(page.getByRole('status', { name: 'Study' })).toContainText(/512 × 512/, { timeout: 180_000 });
    const frame = await ohifFrame(page);
    await expect.poll(async () => Object.keys((await segmentationVoxels(frame)) ?? {}), { timeout: 120_000 }).toEqual([
      'Segmentation of Nodule 1 - Annotation Nodule 001',
    ]);
    const voxels = Object.values((await segmentationVoxels(frame))!)[0]!;
    expect(voxels).toBeGreaterThan(0);
    await expect(page.getByText(/Could not open the IDC series/)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
