import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Download, type Page } from '@playwright/test';
import type * as Dcmjs from 'dcmjs';

// A4: DICOM exports of the slide's work. The example slide (a real H&E
// section, CPTAC-COAD, CC BY 4.0) and its example tissue model: the model's
// tissue mask is saved as a DICOM SEG and its area in a TID 1500 SR, both
// read back with dcmjs here. The slide is not DICOM, so the objects refer to
// no image and keep the patient module empty.

test.use({ serviceWorkers: 'block' });

const require = createRequire(import.meta.url);
const dcmjs = require('dcmjs') as typeof Dcmjs;
type Ds = Record<string, unknown>;
const arr = (v: unknown): Ds[] => (Array.isArray(v) ? (v as Ds[]) : v ? [v as Ds] : []);

function read(bytes: Buffer): Ds {
  const msg = dcmjs.data.DicomMessage.readFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return dcmjs.data.DicomMetaDictionary.naturalizeDataset(msg.dict) as Ds;
}

async function download(page: Page, name: string | RegExp): Promise<Buffer> {
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name }).click();
  const d: Download = await wait;
  return readFileSync((await d.path())!);
}

test('the example model result as DICOM SEG and SR', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask (example model)');
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  await page.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });

  const seg = read(await download(page, 'DICOM SEG'));
  expect([seg.Modality, seg.SegmentationType, seg.DimensionOrganizationType]).toEqual(['SEG', 'BINARY', 'TILED_SPARSE']);
  expect([seg.TotalPixelMatrixColumns, seg.TotalPixelMatrixRows]).toEqual([2560, 1024]);
  const labels = arr(seg.SegmentSequence).map((s) => s.SegmentLabel);
  expect(labels).toContain('tissue');
  expect(String(seg.PatientName ?? '')).toBe('');
  // Count the tissue pixels in the frames.
  const tile = seg.Columns as number;
  const bits = new Uint8Array((seg.PixelData as ArrayBuffer[])[0]!);
  const tissueSeg = arr(seg.SegmentSequence).find((s) => s.SegmentLabel === 'tissue')!.SegmentNumber as number;
  let tissuePx = 0;
  arr(seg.PerFrameFunctionalGroupsSequence).forEach((f, k) => {
    if (arr(f.SegmentIdentificationSequence)[0]!.ReferencedSegmentNumber !== tissueSeg) return;
    for (let i = k * tile * tile; i < (k + 1) * tile * tile; i++) tissuePx += (bits[i >> 3]! >> (i & 7)) & 1;
  });
  // The example model marks 35.8 to 36.0 % of the slide as tissue (e2e/pathology.spec.ts).
  expect(tissuePx / (2560 * 1024)).toBeGreaterThan(0.3581);
  expect(tissuePx / (2560 * 1024)).toBeLessThan(0.3602);

  const sr = read(await download(page, 'DICOM SR measurement report'));
  expect(arr(sr.ContentTemplateSequence)[0]!.TemplateIdentifier).toBe('1500');
  const groups = arr(arr(sr.ContentSequence).find((c) => arr(c.ConceptNameCodeSequence)[0]!.CodeValue === '126010')!.ContentSequence);
  const tissueGroup = groups.find((g) => arr(g.ContentSequence).some((c) => c.TextValue === 'tissue'))!;
  const area = Number(arr(arr(tissueGroup.ContentSequence).find((c) => c.ValueType === 'NUM')!.MeasuredValueSequence)[0]!.NumericValue);
  // 4 µm/px: 16 µm² per pixel.
  expect(area).toBeCloseTo(tissuePx * 16, 0);

  // No detections and no ruler: the annotations button says so.
  await page.getByRole('button', { name: 'DICOM annotations (detections, ruler)' }).click();
  await expect(page.getByTestId('dicom-exports').getByRole('status')).toHaveText('No detections or ruler measurement to export.');
  expect(errors).toEqual([]);
});
