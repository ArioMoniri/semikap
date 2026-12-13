import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Frame, type Locator, type Page } from '@playwright/test';
import { addModelInReview, captureSaves, dropFiles, example, ohifFrame, openCtAvm, savedFile, viewportInk, waitForViewer, type DropFile } from './fixtures/ohif';

/**
 * Review › Radiology › Export: the label table (volume, slices, origin) for
 * any segmentation, the labels file and the copy button (#131).
 */

interface Box {
  index: number;
  /** Viewer slices (0-based) the box is drawn on. */
  slices: number[];
  x: [number, number];
  y: [number, number];
}

/**
 * A segmentation made in the viewer itself, as its brush does: OHIF creates
 * the labelmap and the voxels are set in its slice images. TAMIAS did not
 * write it, so its labels count as drawn by hand.
 */
async function drawByHand(frame: Frame, name: string, segments: { index: number; label: string }[], boxes: Box[]): Promise<string> {
  return frame.evaluate(
    async ({ name, segments, boxes }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const s = w.services;
      const vpId = s.viewportGridService.getActiveViewportId();
      const ds = s.displaySetService.getDisplaySetByUID(s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)[0]);
      const spec: Record<number, { label: string; active?: boolean }> = {};
      segments.forEach((x: { index: number; label: string }, i: number) => {
        spec[x.index] = { label: x.label, ...(i === 0 ? { active: true } : {}) };
      });
      const id: string = await s.segmentationService.createLabelmapForDisplaySet(ds, { label: name, segments: spec });
      const lm = s.segmentationService.getSegmentation(id).representationData.Labelmap;
      const refIndex = new Map<string, number>(ds.imageIds.map((imageId: string, k: number) => [imageId, k]));
      lm.imageIds.forEach((segImageId: string, idx: number) => {
        const ref = lm.referencedImageIds?.[idx];
        const k = ref !== undefined ? refIndex.get(ref) ?? -1 : idx;
        const img = w.cornerstone.cache.getImage(segImageId);
        if (!img || k < 0) return;
        const px = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
        const cols: number = img.columns ?? img.width;
        for (const b of boxes) {
          if (!b.slices.includes(k)) continue;
          for (let y = b.y[0]; y <= b.y[1]; y++) for (let x = b.x[0]; x <= b.x[1]; x++) px[y * cols + x] = b.index;
        }
      });
      w.cornerstoneTools.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(id);
      await s.segmentationService.addSegmentationRepresentation(vpId, { segmentationId: id });
      return id;
    },
    { name, segments, boxes }
  );
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** Lesion: 20 × 20 voxels on viewer slices 41 to 50. Vessel: 10 × 5 on slices 61, 62 and 64. */
const SEGMENTS = [
  { index: 1, label: 'Lesion' },
  { index: 2, label: 'Vessel' },
];
const BOXES: Box[] = [
  { index: 1, slices: range(40, 49), x: [100, 119], y: [80, 99] },
  { index: 2, slices: [60, 61, 63], x: [30, 39], y: [30, 34] },
];
const LESION_VOXELS = 20 * 20 * 10;
const VESSEL_VOXELS = 10 * 5 * 3;

/**
 * SHA-256 of the uncompressed NIfTI mask that the build before #131 (commit
 * f3c6e6b) saved for SEGMENTS and BOXES on CT_AVM: the mask export must not
 * change by a byte.
 */
const NIFTI_SHA256 = '2a5e8a593a819525cdd830ab13a680b799d68bb0b30aa9c75dc2f59de0e7aa04';

/** Voxel volume in mm³ of a NIfTI-1 file: |det| of its srow matrix. */
function niftiVoxelMm3(file: Buffer): number {
  const raw = file[0] === 0x1f ? gunzipSync(file) : file;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const m = [0, 1, 2].map((r) => [0, 1, 2].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  const det =
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
    m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
    m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
  return Math.abs(det);
}

async function openExport(page: Page) {
  await page.getByRole('tab', { name: 'Export' }).click();
  return page.getByRole('tabpanel', { name: 'Export' });
}

/** The table's column headers, by accessible name (the Origin header is a term with a popover). */
async function expectHeaders(table: Locator, names: string[]) {
  await expect(table.getByRole('columnheader')).toHaveCount(names.length);
  for (const [i, name] of names.entries()) await expect(table.getByRole('columnheader').nth(i)).toHaveAccessibleName(name);
}

/** Cell texts of the label table's body rows. */
async function tableRows(page: Page): Promise<string[][]> {
  const table = page.getByRole('table', { name: 'Label volumes' });
  return table.locator('tbody tr').evaluateAll((rows) =>
    rows.map((r) => Array.from(r.querySelectorAll('td')).map((td) => (td.querySelector('[data-cell]') ?? td).textContent!.trim()))
  );
}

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

/** DICOM patient and study attributes that must never be in a labels file. */
const PATIENT_FIELDS =
  /patient|studyinstanceuid|seriesinstanceuid|sopinstanceuid|accession|birth|institution|physician|studydate|seriesdate|studyid/i;

test.describe('label volumes in Export', () => {
  test.setTimeout(300_000);

  test('a hand-drawn segmentation, with no model run, gets a row per label', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await captureSaves(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await drawByHand(frame, 'Reader 1', SEGMENTS, BOXES);

    const panel = await openExport(page);
    const table = panel.getByRole('table', { name: 'Label volumes' });
    await expect(table.locator('tbody tr')).toHaveCount(2, { timeout: 30_000 });
    await expectHeaders(table, ['Label', 'Volume (mL)', 'Slices', 'Origin']);

    // Volume: voxel count times the voxel volume of the file's own grid,
    // 0.519016 mm³ (|det| of the file's affine). 4,000 voxels are
    // 2.0760655 mL and 150 voxels are 0.0778525 mL.
    const voxMm3 = niftiVoxelMm3(readFileSync('examples/CT_AVM.nii.gz'));
    expect(voxMm3).toBeCloseTo(0.519016, 5);
    expect(await tableRows(page)).toEqual([
      ['Lesion', '2.08', '41–50', 'hand'],
      ['Vessel', '0.078', '61–64', 'hand'],
    ]);
    // Screen readers get the range and the slice count in words.
    await expect(table.locator('tbody tr').nth(1).locator('td').nth(2)).toContainText('slices 61 to 64, on 3');
    await expect(panel.getByText(/Research use only; not for clinical decisions/)).toBeVisible();

    // The four columns fit the panel at its default width: nothing to scroll sideways.
    const overflow = await table.evaluate((t) => {
      const box = t.parentElement!;
      return box.scrollWidth - box.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
    expect(await panel.evaluate((p) => p.parentElement!.scrollWidth - p.parentElement!.clientWidth)).toBeLessThanOrEqual(0);

    // Copy: tab-separated rows, with a header line, voxels and the slice count.
    await panel.getByRole('button', { name: 'Copy' }).click();
    await expect(panel.getByRole('status').filter({ hasText: 'Copied' })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.split('\n')).toEqual([
      'Value\tLabel\tVoxels\tVolume (mL)\tFirst slice\tLast slice\tSlices\tOrigin',
      '1\tLesion\t4000\t2.0761\t41\t50\t10\thand',
      '2\tVessel\t150\t0.0779\t61\t64\t3\thand',
    ]);

    // Labels file: what each value means, and nothing about the patient.
    await panel.getByRole('button', { name: /labels file/i }).click();
    const text = (await savedFile(page, /^CT_AVM_Reader_1_seg\.labels\.json$/)).toString('utf8');
    const file = JSON.parse(text);
    expect(file.schema).toBe('tamias.labels.v1');
    expect(file.schemaVersion).toBe(1);
    expect(file.grid.size).toEqual([256, 242, 154]);
    expect(file.labels).toHaveLength(2);
    expect(file.labels[0]).toMatchObject({
      value: 1,
      name: 'Lesion',
      voxels: LESION_VOXELS,
      firstSlice: 41,
      lastSlice: 50,
      sliceCount: 10,
      origin: 'manual',
    });
    // Exactly the file's own voxel size: not the six decimals of the converted series the viewer shows.
    expect(file.labels[0].volumeMl).toBeCloseTo((LESION_VOXELS * voxMm3) / 1000, 10);
    expect(file.grid.voxelVolumeMm3).toBeCloseTo(voxMm3, 10);
    expect(file.labels[1]).toMatchObject({ value: 2, name: 'Vessel', voxels: VESSEL_VOXELS, firstSlice: 61, lastSlice: 64, sliceCount: 3 });
    expect(text).not.toMatch(PATIENT_FIELDS);
    expect(text).not.toContain('CT_AVM');

    // The NIfTI mask is the same file as before this table existed: these
    // are the bytes the build before #131 wrote for this drawing.
    await panel.getByRole('button', { name: /Save NIfTI/ }).click();
    const nifti = gunzipSync(await savedFile(page, /^CT_AVM_Reader_1_seg\.nii\.gz$/));
    expect(createHash('sha256').update(nifti).digest('hex')).toBe(NIFTI_SHA256);
  });

  test('a model result reads "tool", and "tool, edited" once a voxel is changed', async ({ page }) => {
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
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

    const panel = await openExport(page);
    const table = panel.getByRole('table', { name: 'Label volumes' });
    await expect(table.locator('tbody tr')).toHaveCount(1, { timeout: 30_000 });
    await expect.poll(async () => (await tableRows(page))[0]?.[3]).toBe('tool');
    const before = (await tableRows(page))[0]!;
    expect(before[0]).toBe('bright_voxels');

    // Erase one labelled voxel, as the eraser does.
    await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const seg = w.services.segmentationService.getSegmentations()[0];
      for (const id of seg.representationData.Labelmap.imageIds) {
        const img = w.cornerstone.cache.getImage(id);
        const px = img?.voxelManager ? img.voxelManager.getScalarData() : img?.getPixelData();
        const i = px ? Array.prototype.findIndex.call(px, (v: number) => v === 1) : -1;
        if (i < 0) continue;
        px[i] = 0;
        break;
      }
      w.cornerstoneTools.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(seg.segmentationId);
    });
    await expect.poll(async () => (await tableRows(page))[0]?.[3], { timeout: 30_000 }).toBe('tool, edited');
  });

  test('a series with uneven slice spacing shows voxels instead of mL, with the spacing warning', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    await captureSaves(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await openCtAvm(page);
    // The series as DICOM, with slices 41 to 60 left out: a gap of 21 mm in a 1 mm stack.
    let panel = await openExport(page);
    await drawByHand(await ohifFrame(page), 'Scratch', [{ index: 1, label: 'Scratch' }], [{ index: 1, slices: [0], x: [0, 1], y: [0, 1] }]);
    await panel.getByRole('button', { name: /Converted DICOM series/ }).click();
    const series = unzipStored(await savedFile(page, /__dicom_series\.zip$/));
    expect(series).toHaveLength(154);
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [...series.slice(0, 40), ...series.slice(60)]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 242 × 134', { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    await drawByHand(frame, 'Reader 1', SEGMENTS, BOXES);

    panel = await openExport(page);
    const table = panel.getByRole('table', { name: 'Label volumes' });
    await expect(table.locator('tbody tr')).toHaveCount(2, { timeout: 30_000 });
    await expectHeaders(table, ['Label', 'Voxels', 'Slices', 'Origin']);
    expect(await tableRows(page)).toEqual([
      ['Lesion', LESION_VOXELS.toLocaleString('en'), '41–50', 'hand'],
      ['Vessel', VESSEL_VOXELS.toLocaleString('en'), '61–64', 'hand'],
    ]);
    await expect(panel.getByRole('note').filter({ hasText: /Slice spacing in this series is not uniform/ })).toBeVisible();
    await expect(panel.getByText(/Volumes are left out/)).toBeVisible();
  });
});
