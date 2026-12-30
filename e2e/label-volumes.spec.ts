import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Frame, type Locator, type Page } from '@playwright/test';
import { addModelInReview, captureSaves, dropFiles, example, ohifFrame, openCtAvm, savedFile, viewportInk, waitForViewer, type DropFile } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';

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
 * write it, so it has no record of how its labels were made: "not recorded".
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
 * SHA-256 of the uncompressed NIfTI mask saved for SEGMENTS and BOXES on
 * CT_AVM. It pins the header bytes as well; the voxels themselves are checked
 * against `boxesOnFile` (worked out from the viewer's slice geometry and the
 * file's own sform, not by the app's export code) before the hash is.
 *
 * Changed by #150: CT_AVM is RAS, and its slices are now stored and shown
 * with A at the top and R on the left, so viewer column x is file i = 255 - x
 * and viewer row y is file j = 241 - y (before #150: i = x, j = y). The slice
 * axis did not change: viewer slice v (0-based, OHIF lists head first) is file
 * k = 153 - v, as before. Before #150 the hash was 2a5e8a59...aa04 (commit
 * f3c6e6b, build before #131).
 */
const NIFTI_SHA256 = '0f699b9a64224edcb84af502c382123d0520943c1554a9033729f7c30647591f';

/** Voxel → RAS rows of a NIfTI-1 file's sform (gzipped or not). */
function niftiSrow(file: Buffer): number[][] {
  const raw = file[0] === 0x1f ? gunzipSync(file) : file;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  expect(v.getInt16(254, true)).toBeGreaterThan(0); // sform_code
  return [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
}

/** The 8-bit label array of a saved NIfTI-1 mask, in the file's own voxel order. */
function niftiLabels(file: Buffer): { dims: [number, number, number]; data: Uint8Array } {
  const raw = file[0] === 0x1f ? gunzipSync(file) : file;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims: [number, number, number] = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)];
  const offset = v.getFloat32(108, true);
  return { dims, data: raw.subarray(offset, offset + dims[0] * dims[1] * dims[2]) };
}

/**
 * Where boxes drawn on viewer slices land in a NIfTI source file, worked out
 * here, not by the app's export code: each box pixel's patient position comes
 * from the geometry the viewer itself draws that slice with (image position,
 * row and column directions and pixel spacing, from cornerstone's metadata),
 * and goes back to a file voxel through the inverse of the file's sform
 * (LPS → RAS, then voxel = S⁻¹ (ras − t)). Every pixel must land on a voxel
 * centre (within 0.01 voxel). Returns the label array on the file grid.
 */
async function boxesOnFile(frame: Frame, source: Buffer, dims: [number, number, number], boxes: Box[]): Promise<Uint8Array> {
  const planes = await frame.evaluate((slices: number[]) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const s = w.services;
    const vpId = s.viewportGridService.getActiveViewportId();
    const ds = s.displaySetService.getDisplaySetByUID(s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)[0]);
    return slices.map((k) => {
      const p = w.cornerstone.metaData.get('imagePlaneModule', ds.imageIds[k]);
      return { k, ipp: p.imagePositionPatient, row: p.rowCosines, col: p.columnCosines, dx: p.columnPixelSpacing, dy: p.rowPixelSpacing };
    });
  }, [...new Set(boxes.flatMap((b) => b.slices))]);
  const srow = niftiSrow(source);
  const m = srow.map((r) => r.slice(0, 3));
  const det =
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
    m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
    m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
  const inv = [0, 1, 2].map((r) =>
    [0, 1, 2].map((c) => {
      const [r1, r2] = [0, 1, 2].filter((x) => x !== c);
      const [c1, c2] = [0, 1, 2].filter((x) => x !== r);
      return ((r + c) % 2 ? -1 : 1) * (m[r1!]![c1!]! * m[r2!]![c2!]! - m[r1!]![c2!]! * m[r2!]![c1!]!) / det;
    })
  );
  const out = new Uint8Array(dims[0] * dims[1] * dims[2]);
  let offCentre = 0;
  for (const b of boxes) {
    for (const k of b.slices) {
      const p = planes.find((q) => q.k === k)!;
      for (let y = b.y[0]; y <= b.y[1]; y++) {
        for (let x = b.x[0]; x <= b.x[1]; x++) {
          const lps = [0, 1, 2].map((a) => p.ipp[a] + x * p.dx * p.row[a] + y * p.dy * p.col[a]);
          const d = [-lps[0]! - srow[0]![3]!, -lps[1]! - srow[1]![3]!, lps[2]! - srow[2]![3]!];
          const ijk = inv.map((r) => r[0]! * d[0]! + r[1]! * d[1]! + r[2]! * d[2]!);
          const n = ijk.map(Math.round);
          if (ijk.some((v, a) => Math.abs(v - n[a]!) > 0.01)) offCentre++;
          out[n[0]! + dims[0] * (n[1]! + dims[1] * n[2]!)] = b.index;
        }
      }
    }
  }
  expect(offCentre, 'box pixels that do not land on a file voxel centre').toBe(0);
  return out;
}

/** Voxels where two label arrays differ. */
function mismatches(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length);
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

/** The viewer overlay's "I:<InstanceNumber> (<position>/<count>)" for viewer slice `k` (0-based) of the active viewport. */
async function overlayAt(frame: Frame, k: number): Promise<string> {
  await frame.evaluate(async (k) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    await s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).setImageIdIndex(k);
  }, k);
  let text = '';
  await expect
    .poll(async () => {
      text = await frame.evaluate(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const s = (window as any).services;
        let el: Element | null = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).element;
        while (el && !/I:\d+ \(/.test(el.textContent ?? '')) el = el.parentElement;
        return (el?.textContent ?? '').match(/I:\d+ \(\d+\/\d+\)/)?.[0] ?? '';
      });
      return text;
    })
    .toMatch(new RegExp(`\\(${k + 1}/`));
  return text;
}

/** Set `value` on a box of voxels on viewer slices `slices` of an existing segmentation, as a brush stroke does. */
async function paintMore(frame: Frame, value: number, slices: number[], x: [number, number], y: [number, number]): Promise<void> {
  await frame.evaluate(
    ({ value, slices, x, y }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const s = w.services;
      const seg = s.segmentationService.getSegmentations()[0];
      const lm = seg.representationData.Labelmap;
      const vpId = s.viewportGridService.getActiveViewportId();
      const ds = s.displaySetService.getDisplaySetByUID(s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)[0]);
      const refIndex = new Map<string, number>(ds.imageIds.map((imageId: string, k: number) => [imageId, k]));
      lm.imageIds.forEach((segImageId: string, idx: number) => {
        const ref = lm.referencedImageIds?.[idx];
        const k = ref !== undefined ? refIndex.get(ref) ?? -1 : idx;
        if (!slices.includes(k)) return;
        const img = w.cornerstone.cache.getImage(segImageId);
        const px = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
        const cols: number = img.columns ?? img.width;
        for (let yy = y[0]; yy <= y[1]; yy++) for (let xx = x[0]; xx <= x[1]; xx++) px[yy * cols + xx] = value;
      });
      w.cornerstoneTools.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(seg.segmentationId);
    },
    { value, slices, x, y }
  );
}

/**
 * Where each label is in a saved NIfTI-1 mask (8-bit): its voxels and the
 * slices along the array's third axis that hold it, numbered from 1.
 */
function niftiLabelSlices(file: Buffer): Map<number, { voxels: number; slices: number[] }> {
  const raw = file[0] === 0x1f ? gunzipSync(file) : file;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const [nx, ny, nz] = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)];
  expect(v.getInt16(70, true)).toBe(2); // DT_UINT8
  const offset = v.getFloat32(108, true);
  const out = new Map<number, { voxels: number; slices: Set<number> }>();
  for (let k = 0; k < nz; k++) {
    const slice = raw.subarray(offset + k * nx * ny, offset + (k + 1) * nx * ny);
    for (const value of slice) {
      if (!value) continue;
      const e = out.get(value) ?? { voxels: 0, slices: new Set<number>() };
      e.voxels++;
      e.slices.add(k + 1);
      out.set(value, e);
    }
  }
  return new Map([...out].map(([k, e]) => [k, { voxels: e.voxels, slices: [...e.slices].sort((a, b) => a - b) }]));
}

/** The labels file and the NIfTI mask beside it agree on the voxels and on the mask slices that hold each label. */
function expectFileMatchesMask(file: { labels: { value: number; voxels: number; mask: { firstSlice: number | null; lastSlice: number | null; sliceCount: number } }[] }, nifti: Buffer) {
  const onMask = niftiLabelSlices(nifti);
  for (const l of file.labels) {
    const m = onMask.get(l.value);
    expect(l.voxels, `label ${l.value} voxels`).toBe(m?.voxels ?? 0);
    expect(l.mask, `label ${l.value} slices on the mask`).toEqual(
      m ? { firstSlice: m.slices[0], lastSlice: m.slices[m.slices.length - 1], sliceCount: m.slices.length } : { firstSlice: null, lastSlice: null, sliceCount: 0 }
    );
  }
}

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
    // TAMIAS did not see these drawn, so their origin is not recorded (never "hand").
    // Lined up on the point: "2.08" is padded with a figure space to the three places of "0.078".
    expect(await tableRows(page)).toEqual([
      ['Lesion', '2.08', '41–50', 'not recorded'],
      ['Vessel', '0.078', '61–64 (3 slices)', 'not recorded'],
    ]);
    // Screen readers get the range and the slice count in words, and the voxels with the volume.
    await expect(table.locator('tbody tr').nth(1).locator('td').nth(2)).toContainText('slices 61 to 64, on 3 slices');
    await expect(table.locator('tbody tr').nth(1).locator('td').nth(1)).toContainText('150 voxels');
    const volumes = await table.locator('tbody tr td:nth-child(2) [data-cell]').allTextContents();
    expect(volumes).toEqual(['2.08\u2007', '0.078']);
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
      '1\tLesion\t4000\t2.0761\t41\t50\t10\tnot recorded',
      '2\tVessel\t150\t0.0779\t61\t64\t3\tnot recorded',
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
      origin: 'not-recorded',
    });
    expect(file.labels[0].algorithm).toBeUndefined();
    // Exactly the file's own voxel size: not the six decimals of the converted series the viewer shows.
    expect(file.labels[0].volumeMl).toBeCloseTo((LESION_VOXELS * voxMm3) / 1000, 10);
    expect(file.grid.voxelVolumeMm3).toBeCloseTo(voxMm3, 10);
    expect(file.labels[1]).toMatchObject({ value: 2, name: 'Vessel', voxels: VESSEL_VOXELS, firstSlice: 61, lastSlice: 64, sliceCount: 3 });
    expect(text).not.toMatch(PATIENT_FIELDS);
    expect(text).not.toContain('CT_AVM');

    // The NIfTI mask holds exactly the file voxels the boxes cover, worked out
    // from the viewer's geometry and the file's sform (see boxesOnFile); the
    // hash then pins the header too.
    await panel.getByRole('button', { name: /Save NIfTI/ }).click();
    const nifti = gunzipSync(await savedFile(page, /^CT_AVM_Reader_1_seg\.nii\.gz$/));
    const source = readFileSync('examples/CT_AVM.nii.gz');
    expect(niftiSrow(nifti)).toEqual(niftiSrow(source));
    const saved = niftiLabels(nifti);
    expect(saved.dims).toEqual([256, 242, 154]);
    const expected = await boxesOnFile(frame, source, saved.dims, BOXES);
    // Hand-computed corner: viewer slice 40, column 100, row 80 is file voxel (255 − 100, 241 − 80, 153 − 40).
    expect(expected[155 + 256 * (161 + 242 * 113)]).toBe(1);
    expect(mismatches(saved.data, expected)).toBe(0);
    writeFileSync(test.info().outputPath('CT_AVM_Reader_1_seg.nii'), nifti);
    expect(createHash('sha256').update(nifti).digest('hex')).toBe(NIFTI_SHA256);
    // The file says where each label is in that mask: the CT's file runs feet to head, the viewer head to feet,
    // so viewer slices 41 to 50 are mask slices 154 − 50 + 1 = 105 to 114, and the overlay's instance numbers.
    expect(file.mask.size).toEqual([256, 242, 154]);
    expect(file.labels[0].mask).toEqual({ firstSlice: 105, lastSlice: 114, sliceCount: 10 });
    expectFileMatchesMask(file, nifti);
    // The table's slice numbers are the overlay's position "(n/154)"; its instance number I: is the mask slice.
    expect(await overlayAt(frame, 40)).toBe('I:114 (41/154)');
    expect(await overlayAt(frame, 49)).toBe('I:105 (50/154)');
    expect(await overlayAt(frame, 63)).toBe('I:91 (64/154)');
  });

  test('chest CT: table, copied rows, labels file and NIfTI mask name the slices the viewer shows', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await captureSaves(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const source = readFileSync('examples/real/chest_ct.nii.gz');
    await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct.nii.gz', base64: source.toString('base64') }]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41', { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    // The chest CT is LPS, already in display order: viewer column x is file i, row y is file j. Its k runs
    // feet to head (sform z step +5 mm) and the viewer lists head first, so viewer slice v (0-based) is k = 40 − v.
    const boxes: Box[] = [{ index: 1, slices: [5, 6, 7], x: [60, 79], y: [100, 109] }];
    await drawByHand(frame, 'Chest', [{ index: 1, label: 'Mass' }], boxes);

    const panel = await openExport(page);
    const table = panel.getByRole('table', { name: 'Label volumes' });
    await expect(table.locator('tbody tr')).toHaveCount(1, { timeout: 30_000 });
    await expect.poll(async () => (await tableRows(page))[0]?.[2]).toBe('6–8');
    expect((await tableRows(page))[0]?.[0]).toBe('Mass');
    await panel.getByRole('button', { name: 'Copy' }).click();
    const copied = (await page.evaluate(() => navigator.clipboard.readText())).split('\n');
    expect(copied[1]!.split('\t').slice(0, 3)).toEqual(['1', 'Mass', '600']);
    expect(copied[1]!.split('\t').slice(4, 7)).toEqual(['6', '8', '3']);

    await panel.getByRole('button', { name: /labels file/i }).click();
    const file = JSON.parse((await savedFile(page, /_Chest_seg\.labels\.json$/)).toString('utf8'));
    expect(file.labels[0]).toMatchObject({ voxels: 600, firstSlice: 6, lastSlice: 8, sliceCount: 3 });
    // Viewer slices 6 to 8 are k = 35, 34, 33: mask slices 34 to 36 (numbered from 1).
    expect(file.labels[0].mask).toEqual({ firstSlice: 34, lastSlice: 36, sliceCount: 3 });
    await panel.getByRole('button', { name: /Save NIfTI/ }).click();
    const nifti = gunzipSync(await savedFile(page, /_Chest_seg\.nii\.gz$/));
    expect(niftiSrow(nifti)).toEqual(niftiSrow(source));
    const saved = niftiLabels(nifti);
    expect(saved.dims).toEqual([256, 196, 41]);
    const expected = await boxesOnFile(frame, source, saved.dims, boxes);
    // Hand-computed corner: viewer slice 5, column 60, row 100 is file voxel (60, 100, 35).
    expect(expected[60 + 256 * (100 + 196 * 35)]).toBe(1);
    expect(mismatches(saved.data, expected)).toBe(0);
    writeFileSync(test.info().outputPath('chest_ct_Chest_seg.nii'), nifti);
    expectFileMatchesMask(file, nifti);
    // The overlay: position "(n/41)" is the table's number, the instance number I: the mask slice.
    expect(await overlayAt(frame, 5)).toBe('I:36 (6/41)');
    expect(await overlayAt(frame, 7)).toBe('I:34 (8/41)');
  });

  test('a label on slices 1, 6 and 154 shows its slice count; the file agrees with the mask; an edit shows the table updating', async ({ page }) => {
    await captureSaves(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await drawByHand(frame, 'Gaps', [{ index: 1, label: 'Nodule' }], [{ index: 1, slices: [0, 5, 153], x: [100, 104], y: [100, 103] }]);

    const panel = await openExport(page);
    const table = panel.getByRole('table', { name: 'Label volumes' });
    await expect(table.locator('tbody tr')).toHaveCount(1, { timeout: 30_000 });
    // The range alone would read as 154 slices: the count is on screen, not only in a tooltip.
    await expect.poll(async () => (await tableRows(page))[0]?.[2]).toBe('1–154 (3 slices)');
    const cell = table.locator('tbody tr').first().locator('td').nth(2);
    await expect(cell).toBeVisible();
    await expect(cell.getByText('1–154 (3 slices)')).toBeVisible();
    await expect(cell).toContainText('slices 1 to 154, on 3 slices');
    await expect(table).toHaveAttribute('aria-busy', 'false');

    // The labels file and the NIfTI mask saved beside it name the same slices.
    await panel.getByRole('button', { name: /labels file/i }).click();
    const file = JSON.parse((await savedFile(page, /^CT_AVM_Gaps_seg\.labels\.json$/)).toString('utf8'));
    expect(file.labels[0]).toMatchObject({ voxels: 60, firstSlice: 1, lastSlice: 154, sliceCount: 3 });
    await panel.getByRole('button', { name: /Save NIfTI/ }).click();
    const nifti = await savedFile(page, /^CT_AVM_Gaps_seg\.nii\.gz$/);
    // Viewer slices 1, 6 and 154 are slices 154, 149 and 1 of the mask.
    expect(niftiLabelSlices(nifti).get(1)?.slices).toEqual([1, 149, 154]);
    expect(file.labels[0].mask).toEqual({ firstSlice: 1, lastSlice: 154, sliceCount: 3 });
    expectFileMatchesMask(file, nifti);

    // An edit: from the change until the re-read lands, the table says it is updating.
    await paintMore(frame, 1, [76], [100, 104], [100, 103]);
    await expect(table).toHaveAttribute('aria-busy', 'true');
    await expect(panel.getByText(/Updating: the viewer changed/)).toBeVisible();
    await expect(table).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
    await expect(panel.getByText(/Read from the viewer, so your edits are included/)).toBeVisible();
    expect((await tableRows(page))[0]?.[2]).toBe('1–154 (4 slices)');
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
    // The threshold model leaves slices out: the range shows the slice count.
    expect(before[2]).toMatch(/^\d+–154 \(\d+ slices\)$/);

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

  test('a model result saved as DICOM-SEG and opened again reads "not recorded", not "hand"', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await captureSaves(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    let frame = await openCtAvm(page);
    const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
    manifest.spacing = [0.72, 0.721, 1];
    await page.getByRole('tab', { name: 'Run' }).click();
    await addModelInReview(page, [
      example('threshold_seg.onnx'),
      { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 60_000 });
    await run.click();
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 180_000 });
    let panel = await openExport(page);
    await expect(panel.getByRole('table', { name: 'Label volumes' }).locator('tbody tr')).toHaveCount(1, { timeout: 60_000 });
    await expect.poll(async () => (await tableRows(page))[0]?.[3]).toBe('tool');
    const before = (await tableRows(page))[0]!;

    // Save the result as DICOM-SEG with the series it refers to, and open both again.
    await panel.getByRole('button', { name: /DICOM-SEG/ }).click();
    const seg = await savedFile(page, /_seg\.dcm$/);
    await panel.getByRole('button', { name: /Converted DICOM series/ }).click();
    const series = unzipStored(await savedFile(page, /__dicom_series\.zip$/));
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [...series, { name: 'model_seg.dcm', base64: seg.toString('base64') }]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('series 1', { timeout: 180_000 });
    frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 180_000 });

    panel = await openExport(page);
    await expect(panel.getByRole('table', { name: 'Label volumes' }).locator('tbody tr')).toHaveCount(1, { timeout: 60_000 });
    // The same voxels as the run; TAMIAS did not write this segmentation, so it does not claim to know who made it.
    await expect.poll(async () => (await tableRows(page))[0]?.[3], { timeout: 30_000 }).toBe('not recorded');
    const after = (await tableRows(page))[0]!;
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    await panel.getByRole('button', { name: /labels file/i }).click();
    const file = JSON.parse((await savedFile(page, /\.labels\.json$/)).toString('utf8'));
    expect(file.labels[0]).toMatchObject({ name: 'bright_voxels', origin: 'not-recorded' });
    expect(file.labels[0].origin).not.toBe('manual');
  });

  test('a series with uneven slice spacing shows voxels instead of mL, with the spacing warning', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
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
      ['Lesion', LESION_VOXELS.toLocaleString('en'), '41–50', 'not recorded'],
      ['Vessel', VESSEL_VOXELS.toLocaleString('en'), '61–64 (3 slices)', 'not recorded'],
    ]);
    await expect(panel.getByRole('note').filter({ hasText: /Slice spacing in this series is not uniform/ })).toBeVisible();
    await expect(panel.getByText(/Volumes are left out/)).toBeVisible();
  });
});
