import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { startPageProfile, summariseWindows } from './fixtures/page-profile';
import { dataTransferOf, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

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
 * image) as one JSON line, for before / after comparisons. On failure, and
 * in that line, `timeline` gives each long task's start, duration and
 * attribution and the moments of drop, 'started', first progress, 'done' and
 * study shown, all in ms from t0 (issue #240). E2E_CPU_THROTTLE=<n> slows
 * the page's CPU n times; E2E_TRACE_OUT=<file> writes a Chrome performance
 * trace of the open (load it in DevTools › Performance).
 */

interface LongTask {
  start: number;
  duration: number;
  name: string;
  /** PerformanceLongTaskTiming.attribution: the frame the task ran in. */
  attribution: { name: string; containerType: string; containerName: string; containerSrc: string; containerId: string }[];
}

declare global {
  interface Window {
    __longTasks?: LongTask[];
    /** performance.now() of each step while the file opens (issue #240). */
    __openMarks?: Record<string, number>;
    /** Worker message handlers that took a while (page time), by message type. */
    __workerHandlers?: { type: string; start: number; duration: number }[];
    /** Each text the top bar's progress line showed, in order. */
    __progress?: string[];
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

/**
 * Before the app loads: record every long task with its attribution, and the
 * moments the file is dropped, the worker says 'started', the first
 * progress, 'done' arrives, and the study name is shown, so a failure says
 * which work held the page (issue #240). Only observes; the app is unchanged.
 */
async function startWatching(page: Page, fileName: string): Promise<void> {
  await page.addInitScript((name: string) => {
    window.__longTasks = [];
    window.__openMarks = {};
    window.__workerHandlers = [];
    window.__progress = [];
    const mark = (k: string) => {
      window.__openMarks![k] ??= performance.now();
    };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { attribution?: (PerformanceEntry & Record<string, string>)[] })[])
          window.__longTasks!.push({
            start: e.startTime,
            duration: e.duration,
            name: e.name,
            attribution: (e.attribution ?? []).map((a) => ({
              name: a.name,
              containerType: a.containerType ?? '',
              containerName: a.containerName ?? '',
              containerSrc: a.containerSrc ?? '',
              containerId: a.containerId ?? '',
            })),
          });
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // no long-task timing in this browser
    }
    addEventListener('drop', () => mark('drop'), true);
    // The conversion worker's messages: when each kind first arrives, and
    // how long the page spent on it (reading e.data included).
    const add = Worker.prototype.addEventListener;
    Worker.prototype.addEventListener = function (this: Worker, type: string, fn: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) {
      if (type !== 'message' || typeof fn !== 'function') return add.call(this, type, fn, o);
      return add.call(
        this,
        type,
        (e: Event) => {
          const start = performance.now();
          const kind = String(((e as MessageEvent).data as { type?: unknown } | null)?.type ?? '');
          mark(kind === 'progress' ? 'first progress' : kind);
          try {
            fn.call(this, e);
          } finally {
            const duration = performance.now() - start;
            if (duration > 5) window.__workerHandlers!.push({ type: kind, start, duration });
          }
        },
        o,
      );
    } as typeof Worker.prototype.addEventListener;
    // The study name in the top bar, and each text of its progress line.
    const shown = new MutationObserver(() => {
      const line = document.querySelector('[data-study-progress]')?.textContent;
      if (line && window.__progress!.at(-1) !== line) window.__progress!.push(line);
      if (!document.querySelector('[role="status"][aria-label="Study"]')?.textContent?.includes(name)) return;
      mark('study shown');
      shown.disconnect();
    });
    shown.observe(document, { subtree: true, childList: true, characterData: true });
  }, fileName);
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

test('CT_AVM opens without long tasks on the page, the same way round, with the file’s values', async ({ page, browser, request, baseURL }, testInfo) => {
  await startWatching(page, 'CT_AVM.nii.gz');
  const throttle = Number(process.env.E2E_CPU_THROTTLE ?? 1);
  if (throttle > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  }
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const file = { name: 'CT_AVM.nii.gz', base64: readFileSync(FILE).toString('base64') };
  // The file is decoded into a DataTransfer before t0: the decode is the
  // test's own work, not the app's (issue #240).
  const dataTransfer = await dataTransferOf(page, [file]);
  const study = page.getByRole('status', { name: 'Study' });
  // Found before t0, and the drop dispatched in one call: Playwright's own
  // selector and event work on the page is the test's, not the app's (#240).
  const dropzone = await page.getByTestId('image-dropzone').elementHandle();

  if (process.env.E2E_TRACE_OUT) {
    await browser.startTracing(page, {
      path: process.env.E2E_TRACE_OUT,
      categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'disabled-by-default-v8.cpu_profiler', 'blink.user_timing'],
    });
  }
  // On CI (or with E2E_PROFILE=1) a CPU profile of the page: a failure then
  // says which functions each long task ran, mapped to the sources (#240).
  const profiling = !!(process.env.CI || process.env.E2E_PROFILE);
  const profiler = profiling ? await startPageProfile(page) : null;
  // In a trace, the user-timing mark 'e2e-t0' is t0.
  const t0 = await page.evaluate((trace) => {
    if (trace) performance.mark('e2e-t0');
    return performance.now();
  }, !!process.env.E2E_TRACE_OUT);
  await page.evaluate(
    ([el, dt]) => {
      for (const type of ['dragover', 'drop']) el!.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    [dropzone, dataTransfer] as const
  );
  await expect(study).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
  const tStudy = await page.evaluate(() => performance.now());
  const cpu = profiler ? await profiler.stop() : null;
  if (process.env.E2E_TRACE_OUT) await browser.stopTracing();
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000, intervals: [50] }).toBeGreaterThan(2000);
  const tImage = await page.evaluate(() => performance.now());

  const seen = await page.evaluate(() => ({
    tasks: window.__longTasks ?? [],
    marks: window.__openMarks ?? {},
    handlers: window.__workerHandlers ?? [],
    progress: window.__progress ?? [],
    // The app's draw check times its steps (src/lib/ohif/bridge.ts, canvasPixels): which one a long task was in (#240).
    drawCheck: performance
      .getEntriesByType('measure')
      .filter((e) => e.name.startsWith('tamias:draw-check:'))
      .map((e) => ({ step: e.name.slice('tamias:draw-check:'.length), start: e.startTime, duration: e.duration })),
  }));
  const progress = seen.progress;
  const tasks = seen.tasks.filter((t) => t.start >= t0 && t.start <= tStudy);
  const own = tasks.filter((t) => t.name === 'self');
  const longestOwn = Math.max(0, ...own.map((t) => t.duration));
  // Times from t0, for reading on failure.
  const at = (ms: number) => round(ms - t0);
  const timeline = {
    t0: round(t0),
    marks: Object.fromEntries(Object.entries(seen.marks).map(([k, v]) => [k, at(v)])),
    longTasks: tasks.map((t) => ({ start: at(t.start), duration: round(t.duration), name: t.name, attribution: t.attribution })),
    workerHandlers: seen.handlers.filter((h) => h.start >= t0).map((h) => ({ type: h.type, start: at(h.start), duration: round(h.duration) })),
    drawCheckSteps: seen.drawCheck.filter((m) => m.start >= t0 && m.start <= tStudy).map((m) => ({ step: m.step, start: at(m.start), duration: round(m.duration) })),
  };
  const measure = {
    throttle,
    build: process.env.E2E_BUILD_LABEL ?? '',
    timeToStudyMs: Math.round(tStudy - t0),
    timeToFirstImageMs: Math.round(tImage - t0),
    pageLongTasks: own.map((t) => Math.round(t.duration)),
    pageLongestMs: Math.round(longestOwn),
    pageBlockedMs: Math.round(own.reduce((s, t) => s + Math.max(0, t.duration - 50), 0)),
    viewerFrameLongTasks: tasks.filter((t) => t.name !== 'self').map((t) => Math.round(t.duration)),
    progress,
    timeline,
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
  let ran = '';
  if (cpu && (measure.pageLongestMs >= 100 || process.env.E2E_MEASURE_OUT)) {
    // What each page long task ran, and the 100 ms before the study name
    // showed; the profile itself is kept with the test's results (CI uploads
    // them on failure).
    const shownAt = seen.marks['study shown'];
    const windows = [...own, ...(shownAt ? [{ start: shownAt - 100, duration: 100, name: 'the 100 ms before study shown' }] : [])];
    const summary = await summariseWindows(request, baseURL!, cpu, windows);
    const out = summary.map((w, i) => ({ what: windows[i]!.name, ...w, start: round(w.start - t0), duration: round(w.duration) }));
    writeFileSync(testInfo.outputPath('page.cpuprofile'), JSON.stringify(cpu.profile));
    writeFileSync(testInfo.outputPath('page-long-tasks.json'), JSON.stringify(out, null, 2));
    if (process.env.E2E_MEASURE_OUT) appendFileSync(process.env.E2E_MEASURE_OUT, `${JSON.stringify({ ranInLongTasks: out })}\n`);
    const list = (xs: [string, number][], n: number) => xs.slice(0, n).map(([f, c]) => `${f} ×${c}`).join('; ');
    ran =
      '\nwhat each page long task ran (CPU samples of ~1 ms; few samples for a long task: the page was waiting, not running;' +
      ' self = top of the stack; app = any frame of the app\'s code):\n' +
      out.map((w) => `- ${w.what} at ${w.start} ms, ${w.duration} ms, ${w.samples} samples\n    self: ${list(w.self, 8)}\n    app: ${list(w.app, 10)}\n    viewer: ${list(w.viewer, 5)}`).join('\n') +
      `\n(full: ${testInfo.outputPath('page-long-tasks.json')}; profile: page.cpuprofile)`;
  }
  expect(measure.pageLongestMs, `page long tasks while CT_AVM opened (ms from t0):\n${JSON.stringify(timeline, null, 2)}${ran}`).toBeLessThan(100);
});
