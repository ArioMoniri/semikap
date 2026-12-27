import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { addModelInReview, captureSaves, dataTransferOf, dropFiles, example, ohifFrame, savedFile, viewportInk, waitForViewer } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';
import { segFile, type SegFrameSpec } from '../tests/fixtures/dicom-seg-file';

/**
 * Issue #188, on the real chest CT (examples/real/chest_ct.nii.gz, IDC,
 * CC BY 4.0):
 *
 *  - Score cases against the DICOM-SEG TAMIAS exports from Review: the new
 *    record carries the reference-reader stamp and the Leaderboard shows no
 *    line; the same record without the stamp (an older result file, added in
 *    Many models) brings the line.
 *  - A 512 × 512 × 300 RLE LABELMAP SEG of the same voxels, on a finer grid
 *    over the CT's extent (labels sampled from the CT's own voxels, never
 *    drawn), is read without a page task over 200 ms and still scores
 *    Dice 1.000.
 *
 * The labelled voxels come from the NIfTI file itself (header and voxels
 * parsed here): the test kit's threshold model labels the voxels over 150 HU.
 */

const CT = 'examples/real/chest_ct.nii.gz';
const LINE = 'Scored against a DICOM file before the DICOM-SEG fix (#174); if it was a DICOM-SEG, score it again.';

interface Nifti {
  dims: [number, number, number];
  srow: number[][];
  pixdim: [number, number, number];
  values: Float64Array;
}

function readNifti(path: string): Nifti {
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
  for (let i = 0; i < n; i++) values[i] = (datatype === 2 ? v.getUint8(off + i) : v.getInt16(off + 2 * i, true)) * slope + inter;
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  const pixdim = [v.getFloat32(80, true), v.getFloat32(84, true), v.getFloat32(88, true)] as [number, number, number];
  return { dims, srow, pixdim, values };
}

/**
 * The CT's labelled voxels as a LABELMAP SEG on a grid of `fine` voxels over
 * the same extent (same directions), each fine voxel holding the label of the
 * CT voxel its centre lies in. RLE Lossless, as OHIF and TAMIAS write it.
 */
function fineLabelmapSeg(file: Nifti, labelled: Uint8Array, fine: [number, number, number], ref: { series: string; frameOfReference: string }): Uint8Array {
  const [nx, ny, nz] = file.dims;
  const col = (c: number) => [-file.srow[0]![c]!, -file.srow[1]![c]!, file.srow[2]![c]!];
  const len = (a: number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
  const lps = (ijk: number[]) => {
    const ras = file.srow.map((r) => r[0]! * ijk[0]! + r[1]! * ijk[1]! + r[2]! * ijk[2]! + r[3]!);
    return [-ras[0]!, -ras[1]!, ras[2]!];
  };
  const step = [nx / fine[0], ny / fine[1], nz / fine[2]];
  // Centre of fine voxel 0 in CT voxel units.
  const u0 = step.map((s) => -0.5 + s / 2);
  const src = (a: number, f: number, n: number) => Math.min(n - 1, Math.max(0, Math.round(u0[a]! + f * step[a]!)));
  const iOf = Array.from({ length: fine[0] }, (_, f) => src(0, f, nx));
  const jOf = Array.from({ length: fine[1] }, (_, f) => src(1, f, ny));
  const frames: SegFrameSpec[] = [];
  for (let kf = 0; kf < fine[2]; kf++) {
    const k = src(2, kf, nz);
    const pixels = new Uint8Array(fine[0] * fine[1]);
    for (let jf = 0; jf < fine[1]; jf++) {
      const row = nx * (jOf[jf]! + ny * k);
      for (let if_ = 0; if_ < fine[0]; if_++) pixels[jf * fine[0] + if_] = labelled[iOf[if_]! + row]!;
    }
    frames.push({ position: lps([u0[0]!, u0[1]!, u0[2]! + kf * step[2]!]), pixels });
  }
  const iDir = col(0);
  const jDir = col(1);
  return segFile({
    type: 'LABELMAP',
    bits: 8,
    rle: true,
    rows: fine[1],
    columns: fine[0],
    frames,
    segments: [{ number: 1, label: 'bright_voxels' }],
    pixelSpacing: [(len(jDir) * ny) / fine[1], (len(iDir) * nx) / fine[0]],
    spacingBetweenSlices: (len(col(2)) * nz) / fine[2],
    sliceThickness: (len(col(2)) * nz) / fine[2],
    sharedOrientation: [...iDir.map((v) => v / len(iDir)), ...jDir.map((v) => v / len(jDir))],
    referencedSeries: ref.series,
    frameOfReference: ref.frameOfReference,
  });
}

async function segRefs(seg: Buffer): Promise<{ series: string; frameOfReference: string }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dcmjs = (await import('dcmjs')) as any;
  const parsed = dcmjs.data.DicomMessage.readFile(seg.buffer.slice(seg.byteOffset, seg.byteOffset + seg.byteLength));
  const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(parsed.dict);
  const refs = ds.ReferencedSeriesSequence;
  return { series: (Array.isArray(refs) ? refs[0] : refs).SeriesInstanceUID, frameOfReference: String(ds.FrameOfReferenceUID) };
}

async function runThreshold(page: Page, file: Nifti): Promise<void> {
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  manifest.spacing = file.pixdim;
  manifest.normalization = { type: 'window', level: 150, width: 100 };
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') }]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 60_000 });
  await run.click();
  await expect((await ohifFrame(page)).getByText('bright_voxels').first()).toBeVisible({ timeout: 240_000 });
}

const evaluateNav = (page: Page) => page.getByRole('navigation', { name: 'Evaluate' });

async function toScoreCases(page: Page): Promise<void> {
  // The Evaluate button opens its pages; pressed while they are open it may fold them away.
  if (!(await evaluateNav(page).isVisible())) await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await evaluateNav(page).getByRole('button', { name: /^Score cases/ }).click();
  await expect(page.getByRole('heading', { name: 'Score cases', level: 1 })).toBeVisible();
}

/**
 * Load `seg` as the reference; with `watch`, the page's own long tasks while
 * it loads (ms). The file is made in the page before the watch starts and
 * then picked in one call, so Playwright's own work of putting the file in
 * the page is not counted as the app's (as e2e/nifti-worker.spec.ts does, #240).
 */
async function loadSegReference(page: Page, name: string, seg: Uint8Array | Buffer, watch = false): Promise<number[]> {
  const input = page.getByLabel('Ground-truth mask file');
  const files = await dataTransferOf(page, [{ name, base64: Buffer.from(seg).toString('base64') }]);
  const el = await input.elementHandle();
  if (watch) {
    await page.evaluate(() => {
      const w = window as unknown as { __segTasks: number[]; __segObs?: PerformanceObserver };
      w.__segTasks = [];
      w.__segObs = new PerformanceObserver((list) => {
        // Tasks of this page only ('self'), not of the viewer frame.
        for (const e of list.getEntries()) if (e.name === 'self') w.__segTasks.push(e.duration);
      });
      w.__segObs.observe({ type: 'longtask' });
    });
  }
  await page.evaluate(
    ([i, dt]) => {
      (i as HTMLInputElement).files = dt.files;
      i!.dispatchEvent(new Event('change', { bubbles: true }));
    },
    [el, files] as const
  );
  await expect(page.getByText(`Loaded DICOM reference "${name}"`, { exact: false })).toBeVisible({ timeout: 120_000 });
  if (!watch) return [];
  // Long-task entries arrive after the task; give the observer a moment.
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const w = window as unknown as { __segTasks: number[]; __segObs?: PerformanceObserver };
    w.__segObs?.disconnect();
    return w.__segTasks.map(Math.round);
  });
}

async function score(page: Page): Promise<string> {
  const surface = page.getByLabel('Compute surface distances (HD95, ASSD). Slower on large volumes.');
  if (await surface.isChecked()) await surface.uncheck();
  await page.getByRole('button', { name: 'Score against reference' }).click();
  const notice = page.getByText(/^Scored \d+ labels?: mean Dice \d\.\d{3}\. Saved to the leaderboard\.$/);
  await expect(notice).toBeVisible({ timeout: 120_000 });
  return ((await notice.textContent()) ?? '').match(/mean Dice (\d\.\d{3})/)![1]!;
}

async function toLeaderboard(page: Page): Promise<void> {
  await evaluateNav(page).getByRole('button', { name: /^Leaderboard/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
}

/** The records the Leaderboard's JSON export holds. */
interface ExportedRecord {
  id: string;
  case: Record<string, unknown>;
  [k: string]: unknown;
}
async function exportedRecords(page: Page): Promise<ExportedRecord[]> {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'JSON', exact: true }).first().click();
  const d = await download;
  return JSON.parse(readFileSync((await d.path())!, 'utf8'));
}

test.describe('DICOM-SEG reference: reader stamp and worker (issue #188)', () => {
  test.setTimeout(900_000);

  test('chest CT: a new record is stamped, an old one is flagged; a 512 × 512 × 300 RLE LABELMAP loads without long tasks', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => void d.accept());
    await answerQuestions(page);
    await captureSaves(page);
    const file = readNifti(CT);
    const labelled = new Uint8Array(file.values.length);
    let count = 0;
    for (let i = 0; i < labelled.length; i++)
      if (file.values[i]! > 150) {
        labelled[i] = 1;
        count++;
      }
    expect(count).toBe(89_644);

    await page.goto('/#/radiology');
    await waitForViewer(page);
    await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct.nii.gz', base64: readFileSync(CT).toString('base64') }]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', { timeout: 180_000 });
    await expect.poll(async () => viewportInk(await ohifFrame(page)), { timeout: 90_000 }).toBeGreaterThan(2000);
    await runThreshold(page, file);
    const save = page.getByRole('button', { name: /DICOM-SEG/ });
    if (!(await save.isVisible())) await page.getByRole('tab', { name: 'Export' }).click();
    await save.click();
    const own = await savedFile(page, /_seg\.dcm$/);
    const refs = await segRefs(own);

    // 1) Score against the exported DICOM-SEG: the record is stamped, no line.
    await toScoreCases(page);
    await loadSegReference(page, 'own_seg.dcm', own);
    expect(await score(page)).toBe('1.000');
    await toLeaderboard(page);
    const records = await exportedRecords(page);
    expect(records).toHaveLength(1);
    const rec = records[0]!;
    expect(rec.case.referenceName).toBe('own_seg.dcm');
    expect(rec.case.referenceReader).toBe(2);
    // Nothing else about the file was added: the case holds what it held before.
    const allowed = ['caseId', 'caseKey', 'imageName', 'meta', 'referenceName', 'referenceReader'];
    expect(Object.keys(rec.case).filter((k) => !allowed.includes(k))).toEqual([]);
    expect(JSON.stringify(rec)).not.toContain(refs.series);
    expect(JSON.stringify(rec)).not.toContain(refs.frameOfReference);
    await expect(page.getByText(LINE)).toHaveCount(0);

    // 2) The same result as an older version stored it (no stamp), added from a file: the line shows, once.
    const { referenceReader: _drop, ...oldCase } = rec.case;
    const old = { ...rec, id: `${rec.id}-old`, case: oldCase, createdAt: '2026-11-01T10:00:00.000Z', appVersion: '0.20.0' };
    delete (old as Record<string, unknown>).importId;
    await evaluateNav(page).getByRole('button', { name: /^Many models/ }).click();
    await page.getByTestId('many-models-files').setInputFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([old])) });
    await expect(page.getByTestId('many-models-notice')).toContainText('Added 1 result');
    await toLeaderboard(page);
    await expect(page.getByText(LINE)).toHaveCount(1);
    await page.screenshot({ path: test.info().outputPath('leaderboard-old-dicom-line.png') });

    // 3) A 512 × 512 × 300 RLE LABELMAP SEG of the same voxels: no page task over 200 ms while it loads.
    const big = fineLabelmapSeg(file, labelled, [512, 512, 300], refs);
    console.log(`512 × 512 × 300 RLE LABELMAP SEG: ${(big.length / 1e6).toFixed(1)} MB`);
    await toScoreCases(page);
    const tasks = await loadSegReference(page, 'fine_labelmap_seg.dcm', big, true);
    console.log(`page long tasks while the SEG loaded (ms): ${JSON.stringify(tasks)}`);
    expect(Math.max(0, ...tasks), `page long tasks (ms): ${JSON.stringify(tasks)}`).toBeLessThan(200);
    expect(await score(page)).toBe('1.000');
    expect(errors).toEqual([]);
  });
});
