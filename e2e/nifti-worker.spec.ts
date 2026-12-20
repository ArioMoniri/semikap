import { appendFileSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { dropFiles, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Issue #164: a NIfTI is converted to DICOM in a worker. While the largest
 * example (examples/CT_AVM.nii.gz, 256 × 242 × 154, 9.5 M voxels) opens, the
 * page itself (not the viewer frame, which draws the images) has no task
 * longer than 100 ms, the top bar says what is being done, and the viewer
 * shows the same study as before: the same orientation markers, and every
 * pixel of the slice on screen holds the file's own value at that position
 * (ground truth from the file header, parsed here).
 *
 * E2E_MEASURE_OUT=<file> appends the numbers (long tasks, time to first
 * image) as one JSON line, for before / after comparisons.
 */

declare global {
  interface Window {
    __longTasks?: { start: number; duration: number; name: string }[];
  }
}

const FILE = 'examples/CT_AVM.nii.gz';

function header(path: string) {
  const raw = gunzipSync(readFileSync(path));
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)];
  const off = v.getFloat32(108, true);
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  expect(v.getInt16(70, true)).toBe(2); // uint8, with a scale (scl_slope, scl_inter)
  const slope = v.getFloat32(112, true) || 1;
  const inter = v.getFloat32(116, true);
  return { dims, srow, value: (i: number) => v.getUint8(off + i) * slope + inter };
}

async function shownSlice(frame: Frame) {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const s = w.services;
    const id = s.viewportGridService.getActiveViewportId();
    const vp = s.cornerstoneViewportService.getCornerstoneViewport(id);
    const imageId = vp.getCurrentImageId();
    const img = w.cornerstone.cache.getImage(imageId);
    const p = w.cornerstone.metaData.get('imagePlaneModule', imageId);
    const m = w.cornerstone.metaData.get('modalityLutModule', imageId) ?? {};
    const px: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
    let el: Element | null = vp.element;
    while (el && !el.querySelector('.top-mid.orientation-marker')) el = el.parentElement;
    const text = (sel: string) => (el?.querySelector(`${sel}.orientation-marker .orientation-marker-value`)?.textContent ?? '').trim();
    return {
      top: text('.top-mid'),
      left: text('.left-mid'),
      ipp: p.imagePositionPatient as number[],
      row: p.rowCosines as number[],
      col: p.columnCosines as number[],
      rowSpacing: p.rowPixelSpacing as number,
      colSpacing: p.columnPixelSpacing as number,
      rows: p.rows as number,
      columns: p.columns as number,
      // The viewer's pixel data are modality values already (rescale
      // applied); the stored integers step by the rescale slope.
      step: Number(m.rescaleSlope ?? 1),
      pixels: Array.from(px),
    };
  });
}

async function startWatchingLongTasks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__longTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__longTasks!.push({ start: e.startTime, duration: e.duration, name: e.name });
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // no long-task timing in this browser
    }
  });
}

test('CT_AVM opens without long tasks on the page, the same way round, with the file’s values', async ({ page }) => {
  await startWatchingLongTasks(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const file = { name: 'CT_AVM.nii.gz', base64: readFileSync(FILE).toString('base64') };
  const study = page.getByRole('status', { name: 'Study' });
  const progress: string[] = [];
  const watch = setInterval(() => {
    page
      .locator('[data-study-progress]')
      .textContent({ timeout: 50 })
      .then((t) => t && progress.at(-1) !== t && progress.push(t))
      .catch(() => undefined);
  }, 40);

  const t0 = await page.evaluate(() => performance.now());
  await dropFiles(page.getByTestId('image-dropzone'), [file]);
  await expect(study).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
  const tStudy = await page.evaluate(() => performance.now());
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000, intervals: [50] }).toBeGreaterThan(2000);
  const tImage = await page.evaluate(() => performance.now());
  clearInterval(watch);

  const tasks = (await page.evaluate(() => window.__longTasks ?? [])).filter((t) => t.start >= t0 && t.start <= tStudy);
  const own = tasks.filter((t) => t.name === 'self');
  const longestOwn = Math.max(0, ...own.map((t) => t.duration));
  const measure = {
    build: process.env.E2E_BUILD_LABEL ?? '',
    timeToStudyMs: Math.round(tStudy - t0),
    timeToFirstImageMs: Math.round(tImage - t0),
    pageLongTasks: own.map((t) => Math.round(t.duration)),
    pageLongestMs: Math.round(longestOwn),
    pageBlockedMs: Math.round(own.reduce((s, t) => s + Math.max(0, t.duration - 50), 0)),
    viewerFrameLongTasks: tasks.filter((t) => t.name !== 'self').map((t) => Math.round(t.duration)),
    progress,
  };

  const slice = await shownSlice(frame);
  const f = header(FILE);
  // Every pixel of the slice on screen: the file voxel at the same patient position.
  const [m0, m1, m2] = f.srow.map((r) => r.slice(0, 3));
  const det = m0![0]! * (m1![1]! * m2![2]! - m1![2]! * m2![1]!) - m0![1]! * (m1![0]! * m2![2]! - m1![2]! * m2![0]!) + m0![2]! * (m1![0]! * m2![1]! - m1![1]! * m2![0]!);
  // CT_AVM's affine is diagonal (RAS): ijk = (ras - t) / diag.
  expect(Math.abs(det - f.srow[0]![0]! * f.srow[1]![1]! * f.srow[2]![2]!)).toBeLessThan(1e-9);
  let mismatched = 0;
  let offGrid = 0;
  let checked = 0;
  for (let r = 0; r < slice.rows; r++)
    for (let c = 0; c < slice.columns; c++) {
      const lps = [0, 1, 2].map((a) => slice.ipp[a]! + c * slice.colSpacing * slice.row[a]! + r * slice.rowSpacing * slice.col[a]!);
      const ras = [-lps[0]!, -lps[1]!, lps[2]!];
      const ijk = [0, 1, 2].map((a) => (ras[a]! - f.srow[a]![3]!) / f.srow[a]![a]!);
      const n = ijk.map(Math.round);
      if (!ijk.every((x, a) => Math.abs(x - n[a]!) < 0.01)) offGrid++;
      const want = f.value(n[0]! + f.dims[0]! * (n[1]! + f.dims[1]! * n[2]!));
      if (Math.abs(slice.pixels[r * slice.columns + c]! - want) > slice.step / 2 + 1e-3) mismatched++;
      checked++;
    }
  if (process.env.E2E_MEASURE_OUT) {
    appendFileSync(process.env.E2E_MEASURE_OUT, `${JSON.stringify({ ...measure, markers: { top: slice.top, left: slice.left }, checked, offGrid, mismatched })}\n`);
  }

  expect({ top: slice.top, left: slice.left }).toEqual({ top: 'A', left: 'R' });
  expect(checked).toBe(256 * 242);
  expect(offGrid).toBe(0);
  expect(mismatched).toBe(0);
  // What the page is doing is on screen while the file converts.
  expect(progress.some((t) => /^Converting CT_AVM\.nii\.gz: slice \d+ of 154$/.test(t))).toBe(true);
  // The conversion no longer holds the page: no task of the page above 100 ms.
  expect(measure.pageLongestMs).toBeLessThan(100);
});
