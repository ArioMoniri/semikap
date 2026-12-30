import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import {
  addModelInReview,
  captureSaves,
  dropFiles,
  example,
  ohifFrame,
  savedFile,
  viewportInk,
  waitForViewer,
  type DropFile,
} from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';
import { watchViewerRequests } from './fixtures/offline-diagnostics';

/**
 * Issue #174: a DICOM-SEG as the reference in Evaluate (Score cases), on the
 * two real CTs in examples/:
 *
 *  - the DICOM-SEG TAMIAS exports from Review, used as the reference for the
 *    same model result, scores Dice 1.000, on the NIfTI file and on the same
 *    CT opened as a DICOM series (the "Converted DICOM series" zip);
 *  - a SEG written here with dcmjs, as another tool would write it (BINARY,
 *    1 bit, frames out of order, empty slices left out, placed only by the
 *    file's own affine), scores 1.000 unmirrored and, mirrored left-right,
 *    exactly the Dice computed here from the file's voxels.
 *
 * Ground truth comes from the NIfTI file itself (header and voxels parsed
 * here), never from the app: the test kit's threshold model labels the
 * voxels over a level, so the model result is known voxel for voxel.
 */

interface Nifti {
  dims: [number, number, number];
  /** Voxel → RAS, rows of the sform. */
  srow: number[][];
  pixdim: [number, number, number];
  values: Float64Array;
}

function readNiftiFile(path: string): Nifti {
  const raw = gunzipSync(readFileSync(path));
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)] as [number, number, number];
  const datatype = v.getInt16(70, true);
  const off = v.getFloat32(108, true);
  const slope = v.getFloat32(112, true) || 1;
  const inter = v.getFloat32(116, true);
  expect(v.getInt16(254, true)).toBe(1); // sform present: it is the affine
  const n = dims[0] * dims[1] * dims[2];
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = datatype === 2 ? v.getUint8(off + i) : v.getInt16(off + 2 * i, true);
    values[i] = x * slope + inter;
  }
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  const pixdim = [v.getFloat32(80, true), v.getFloat32(84, true), v.getFloat32(88, true)] as [number, number, number];
  return { dims, srow, pixdim, values };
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

interface Dcmjs {
  data: {
    DicomMessage: { readFile(b: ArrayBuffer): { dict: Record<string, unknown>; meta: Record<string, unknown> } };
    DicomDict: new (meta: unknown) => { dict: unknown; write(): ArrayBuffer };
    DicomMetaDictionary: {
      denaturalizeDataset(d: Record<string, unknown>): unknown;
      naturalizeDataset(d: Record<string, unknown>): Record<string, unknown>;
    };
  };
}

async function dcmjsLib(): Promise<Dcmjs> {
  return (await import('dcmjs')) as unknown as Dcmjs;
}

/** The fields of a SEG this test needs (no patient text). */
async function segFields(seg: Buffer) {
  const dcmjs = await dcmjsLib();
  const parsed = dcmjs.data.DicomMessage.readFile(seg.buffer.slice(seg.byteOffset, seg.byteOffset + seg.byteLength) as ArrayBuffer);
  const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.dict);
  const meta = dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.meta);
  const refs = ds.ReferencedSeriesSequence as Array<{ SeriesInstanceUID: string }> | { SeriesInstanceUID: string };
  return {
    study: String(ds.StudyInstanceUID),
    series: (Array.isArray(refs) ? refs[0]! : refs).SeriesInstanceUID,
    frameOfReference: String(ds.FrameOfReferenceUID),
    kind: { type: ds.SegmentationType, bits: ds.BitsAllocated, frames: ds.NumberOfFrames, transferSyntax: meta.TransferSyntaxUID },
  };
}

/**
 * A BINARY 1-bit DICOM-SEG of `labelled` (file voxel indices, x fastest)
 * written with dcmjs from the NIfTI's own affine: one frame per slice that
 * has a labelled voxel, empty slices left out, frames in a shuffled order.
 */
async function externalSeg(
  file: Nifti,
  labelled: Set<number>,
  ref: { study: string; series: string; frameOfReference: string },
  uids = true
): Promise<Buffer> {
  const dcmjs = await dcmjsLib();
  const [nx, ny, nz] = file.dims;
  const lps = (ijk: number[]) => {
    const ras = file.srow.map((r) => r[0]! * ijk[0]! + r[1]! * ijk[1]! + r[2]! * ijk[2]! + r[3]!);
    return [-ras[0]!, -ras[1]!, ras[2]!];
  };
  const col = (c: number) => [-file.srow[0]![c]!, -file.srow[1]![c]!, file.srow[2]![c]!];
  const len = (a: number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
  const iDir = col(0);
  const jDir = col(1);
  const slices: number[] = [];
  for (let k = 0; k < nz; k++) {
    let any = false;
    for (let p = 0; p < nx * ny && !any; p++) any = labelled.has(k * nx * ny + p);
    if (any) slices.push(k);
  }
  // Shuffled, deterministically: every third slice first, then the rest backwards.
  const order = [...slices.filter((_, n) => n % 3 === 0), ...slices.filter((_, n) => n % 3 !== 0).reverse()];
  const bits = new Uint8Array(Math.ceil((order.length * nx * ny) / 8));
  order.forEach((k, f) => {
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!labelled.has(i + nx * (j + ny * k))) continue;
        const bit = f * nx * ny + j * nx + i;
        bits[bit >> 3]! |= 1 << (bit & 7);
      }
  });
  const sop = '1.2.840.10008.5.1.4.1.1.66.4';
  const uid = `${ref.series}.174`;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: sop,
    MediaStorageSOPInstanceUID: uid,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
    _vrMap: { PixelData: 'OB' },
    SOPClassUID: sop,
    SOPInstanceUID: uid,
    StudyInstanceUID: ref.study,
    SeriesInstanceUID: `${uid}.1`,
    // Without `uids`: no source series and an empty frame of reference, so neither can be checked.
    FrameOfReferenceUID: uids ? ref.frameOfReference : '',
    Modality: 'SEG',
    SeriesNumber: 300,
    Rows: ny,
    Columns: nx,
    NumberOfFrames: order.length,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    PixelRepresentation: 0,
    BitsAllocated: 1,
    BitsStored: 1,
    HighBit: 0,
    SegmentationType: 'BINARY',
    ...(uids ? { ReferencedSeriesSequence: [{ SeriesInstanceUID: ref.series, ReferencedInstanceSequence: [] }] } : {}),
    SegmentSequence: [{ SegmentNumber: 1, SegmentLabel: 'bright_voxels', SegmentAlgorithmType: 'MANUAL' }],
    SharedFunctionalGroupsSequence: [
      {
        PlaneOrientationSequence: [{ ImageOrientationPatient: [...iDir.map((v) => v / len(iDir)), ...jDir.map((v) => v / len(jDir))] }],
        PixelMeasuresSequence: [{ PixelSpacing: [len(jDir), len(iDir)], SliceThickness: len(col(2)) }],
      },
    ],
    PerFrameFunctionalGroupsSequence: order.map((k, f) => ({
      SegmentIdentificationSequence: [{ ReferencedSegmentNumber: 1 }],
      // Frame order, not slice order: a reader that trusts these is wrong.
      FrameContentSequence: [{ DimensionIndexValues: [1, f + 1] }],
      PlanePositionSequence: [{ ImagePositionPatient: lps([0, 0, k]) }],
    })),
    PixelData: bits.buffer,
  });
  return Buffer.from(dict.write());
}

const UNCHECKED = 'This file does not say which series it belongs to; it was placed by its positions. Check it is for this study.';

/** Dice of two voxel sets, computed here. */
function dice(a: Set<number>, b: Set<number>): number {
  let both = 0;
  for (const v of a) if (b.has(v)) both++;
  return (2 * both) / (a.size + b.size);
}

/** The set mirrored left-right in the file (i → nx - 1 - i). */
function mirrored(file: Nifti, s: Set<number>): Set<number> {
  const [nx] = file.dims;
  const out = new Set<number>();
  for (const v of s) {
    const i = v % nx;
    out.add(v - i + (nx - 1 - i));
  }
  return out;
}

interface Ct {
  path: string;
  name: string;
  dims: string;
  /** The threshold model's manifest for this CT. */
  manifest: (m: Record<string, unknown>, f: Nifti) => void;
  /** Voxels the model labels, from the file's values. */
  labelled: (f: Nifti) => Set<number>;
  expectedCount: number;
}

const CTS: Ct[] = [
  {
    // A real chest CT from the public archive IDC (CC BY 4.0), stored left, posterior, superior.
    path: 'examples/real/chest_ct.nii.gz',
    name: 'chest_ct.nii.gz',
    dims: '256 × 196 × 41',
    manifest: (m, f) => {
      m.spacing = f.pixdim;
      // A 150 HU window: the model labels the voxels over 150 HU (e2e/sliding-window-thin-slab.spec.ts).
      m.normalization = { type: 'window', level: 150, width: 100 };
    },
    labelled: (f) => new Set([...f.values.keys()].filter((i) => f.values[i]! > 150)),
    expectedCount: 89_644,
  },
  {
    // The head and neck CT angiogram (interim test image, see examples/README.md), stored RAS: shown reordered.
    path: 'examples/CT_AVM.nii.gz',
    name: 'CT_AVM.nii.gz',
    dims: '256 × 242 × 154',
    manifest: (m) => {
      m.spacing = [0.72, 0.721, 1];
    },
    labelled: (f) => new Set([...f.values.keys()].filter((i) => f.values[i]! / 255 > 0.5)),
    expectedCount: -1,
  },
];

async function runThreshold(page: Page, ct: Ct, file: Nifti): Promise<void> {
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  ct.manifest(manifest, file);
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [
    example('threshold_seg.onnx'),
    { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 60_000 });
  await run.click();
  await expect((await ohifFrame(page)).getByText('bright_voxels').first()).toBeVisible({ timeout: 240_000 });
}

async function openExport(page: Page): Promise<void> {
  const save = page.getByRole('button', { name: /DICOM-SEG/ });
  if (!(await save.isVisible())) await page.getByRole('tab', { name: 'Export' }).click();
  await expect(save).toBeVisible();
}

async function toScoreCases(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: /^Score cases/ }).click();
  await expect(page.getByRole('heading', { name: 'Score cases', level: 1 })).toBeVisible();
  const surface = page.getByLabel('Compute surface distances (HD95, ASSD). Slower on large volumes.');
  if (await surface.isVisible()) await surface.uncheck();
}

/** Load `seg` as the reference (its load message containing `note`, if given) and score the latest model result: the mean Dice shown. */
async function scoreWithSegReference(page: Page, name: string, seg: Buffer, note?: string): Promise<string> {
  await page.getByLabel('Ground-truth mask file').setInputFiles({ name, mimeType: 'application/dicom', buffer: seg });
  const loaded = page.getByText(`Loaded DICOM reference "${name}"`, { exact: false });
  await expect(loaded).toBeVisible({ timeout: 60_000 });
  if (note) await expect(loaded).toContainText(note);
  const surface = page.getByLabel('Compute surface distances (HD95, ASSD). Slower on large volumes.');
  if (await surface.isChecked()) await surface.uncheck();
  await page.getByRole('button', { name: 'Score against reference' }).click();
  const notice = page.getByText(/^Scored \d+ labels?: mean Dice \d\.\d{3}\. Saved to the leaderboard\.$/);
  await expect(notice).toBeVisible({ timeout: 120_000 });
  const text = (await notice.textContent()) ?? '';
  return text.match(/mean Dice (\d\.\d{3})/)![1]!;
}

for (const ct of CTS) {
  test.describe(`DICOM-SEG reference in Evaluate on ${ct.name} (issue #174)`, () => {
    test.setTimeout(900_000);

    test(`${ct.name}: own DICOM-SEG export scores Dice 1.000 on the NIfTI and on the DICOM series; an outside SEG scores the computed Dice`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('dialog', (d) => void d.accept());
      // The app's own question (Close the open study?) is answered yes too (#234).
      await answerQuestions(page);
      await captureSaves(page);
      const file = readNiftiFile(ct.path);
      const labelled = ct.labelled(file);
      if (ct.expectedCount > 0) expect(labelled.size).toBe(ct.expectedCount);
      expect(labelled.size).toBeGreaterThan(1000);
      const mirror = mirrored(file, labelled);
      const mirrorDice = dice(labelled, mirror).toFixed(3);
      console.log(`${ct.name}: ${labelled.size} labelled voxels; mirrored Dice computed here ${dice(labelled, mirror).toFixed(6)}`);

      // 1) NIfTI study: run the model, save its DICOM-SEG and the converted series.
      // A viewer part that fails to load (#255: on CI, chunks 6489 and 2169 in the fresh page) says what
      // the page and the viewer documents did then, and how the worker answered.
      const viewer = await watchViewerRequests(page.context());
      const why = () =>
        JSON.stringify({ assetFailures: viewer.assetFailures(), viewerRequests: viewer.notes(), timeline: viewer.timeline() }, null, 1);
      viewer.start('NIfTI study');
      await page.goto('/#/radiology');
      await waitForViewer(page);
      await dropFiles(page.getByTestId('image-dropzone'), [{ name: ct.name, base64: readFileSync(ct.path).toString('base64') }]);
      await expect(page.getByRole('status', { name: 'Study' })).toContainText(ct.name, { timeout: 180_000 });
      await expect(page.getByRole('status', { name: 'Study' })).toContainText(ct.dims);
      await expect.poll(async () => viewportInk(await ohifFrame(page)), { timeout: 90_000 }).toBeGreaterThan(2000);
      await runThreshold(page, ct, file);
      await openExport(page);
      await page.getByRole('button', { name: /DICOM-SEG/ }).click();
      const seg = await savedFile(page, /_seg\.dcm$/);
      await page.getByRole('button', { name: /Converted DICOM series/ }).click();
      const series = unzipStored(await savedFile(page, /__dicom_series\.zip$/));
      const fields = await segFields(seg);
      console.log(`${ct.name}: exported SEG ${JSON.stringify(fields.kind)}`);

      await toScoreCases(page);
      expect(await scoreWithSegReference(page, 'own_seg.dcm', seg)).toBe('1.000');
      const outside = await externalSeg(file, labelled, fields);
      expect(await scoreWithSegReference(page, 'outside_seg.dcm', outside)).toBe('1.000');
      const outsideMirror = await externalSeg(file, mirror, fields);
      expect(await scoreWithSegReference(page, 'mirrored_seg.dcm', outsideMirror)).toBe(mirrorDice);
      // A SEG that names no series and no frame of reference: placed by its positions, and the load message says so.
      const noUids = await externalSeg(file, labelled, fields, false);
      expect(await scoreWithSegReference(page, 'no_uid_seg.dcm', noUids, UNCHECKED)).toBe('1.000');
      await page.screenshot({ path: test.info().outputPath('nifti-study-scored.png') });
      expect(errors, why()).toEqual([]);

      // 2) The same CT as a DICOM series, in a fresh page: run the model again.
      const context = page.context();
      await page.close();
      viewer.at('fresh page');
      const fresh = await context.newPage();
      fresh.on('pageerror', (e) => errors.push(e.message));
      fresh.on('dialog', (d) => void d.accept());
      // The app's own question (Close the open study?) is answered yes too (#234).
      await answerQuestions(fresh);
      await captureSaves(fresh);
      await fresh.goto('/#/radiology');
      await waitForViewer(fresh);
      await dropFiles(fresh.getByTestId('image-dropzone'), series);
      await expect(fresh.getByRole('status', { name: 'Study' })).toContainText('series 1', { timeout: 180_000 });
      await expect(fresh.getByRole('status', { name: 'Study' })).toContainText(ct.dims);
      await expect.poll(async () => viewportInk(await ohifFrame(fresh)), { timeout: 90_000 }).toBeGreaterThan(2000);
      await runThreshold(fresh, ct, file);
      await openExport(fresh);
      await fresh.getByRole('button', { name: /DICOM-SEG/ }).click();
      const dicomSeg = await savedFile(fresh, /_seg\.dcm$/);

      await toScoreCases(fresh);
      expect(await scoreWithSegReference(fresh, 'dicom_study_seg.dcm', dicomSeg)).toBe('1.000');
      expect(await scoreWithSegReference(fresh, 'own_seg.dcm', seg)).toBe('1.000');
      expect(await scoreWithSegReference(fresh, 'mirrored_seg.dcm', outsideMirror)).toBe(mirrorDice);
      await fresh.screenshot({ path: test.info().outputPath('dicom-study-scored.png') });
      expect(errors, why()).toEqual([]);
    });
  });
}
