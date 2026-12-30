import { expect, test, type Frame, type Page } from '@playwright/test';
import { build } from 'vite';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { openChestCt, waitForViewer } from './fixtures/ohif';
import { loadSamStub } from './fixtures/sam-stub';

/**
 * Click segmentation you can see (#127), on the real chest CT that ships with
 * the app (examples/real/chest_ct.nii.gz), with the stand-in SAM pair of
 * examples/sam-stub/ (scripts/build_sam_stub_onnx.py): its decoder draws a
 * disc around an include point, less a disc around an exclude point, and
 * fills a box. Loaded through "Choose model files", so nothing is
 * downloaded. The real SAM 2.1 Tiny runs in e2e/radiology-sam.spec.ts
 * (E2E_SAM=1).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const PREVIEW = 'Preview (not saved)';
const WORKING = 'SAM annotation';
/** Preview updates are asked to show within this (#127 items 2 and 3). */
const LIVE_MS = 3_000;
/**
 * Longest main-thread task allowed while the preview follows the prompts, and
 * while the first preview makes its layer in the viewer. Measured alone on a
 * 4-core test machine with software WebGL: at most about 240 ms and 650 ms,
 * most of it the viewer drawing; the decode itself runs in the SAM worker.
 * The bounds leave room for a loaded machine and still fail on a page that
 * freezes.
 */
const LIVE_TASK_MS = 500;
const FIRST_TASK_MS = 1_500;

/** src/lib/ohif/bridge.ts, bundled once: a second bridge on the app's viewer reads the app's own segmentation list. */
let bridgeBundle = '';
test.beforeAll(async () => {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    build: { write: false, minify: false, lib: { entry: 'src/lib/ohif/bridge.ts', formats: ['iife'], name: '__tamiasBridgeModule' } },
  });
  const chunk = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : [])).find((c) => c.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The bridge module did not bundle');
  bridgeBundle = chunk.code;
});

/** Make that second bridge as `window.__bridge`, as src/lib/ohif/instance.ts makes the app's (before any timing: it is a long task). */
async function installBridge(page: Page): Promise<void> {
  await page.evaluate(bridgeBundle);
  await page.evaluate(() => {
    const w = window as any;
    const viewer = () => (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement | null)?.contentWindow ?? null;
    w.__bridge = new w.__tamiasBridgeModule.OhifBridge(viewer, w.__TAMIAS_OHIF__, location.origin);
  });
}

/** The app's list of segmentations, as listSegmentations() gives it, without and with the tools' working layers. */
async function listed(page: Page): Promise<{ results: string[]; all: Array<{ label: string; scratch: boolean }> }> {
  return page.evaluate(() => {
    const b = (window as any).__bridge;
    return {
      results: (b.listSegmentations() as Array<{ label: string }>).map((x) => x.label),
      all: (b.listSegmentations({ includeScratch: true }) as Array<{ label: string; scratch?: boolean }>).map((x) => ({ label: x.label, scratch: !!x.scratch })),
    };
  });
}

async function start(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: /^Start on (this slice|the slice shown)$/ });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByText(/^Axial slice \d+\./)).toBeVisible({ timeout: 60_000 });
}

/** Index and size of the image the active viewport shows. */
async function shown(frame: Frame): Promise<{ index: number; cols: number; rows: number }> {
  return frame.evaluate(() => {
    const w = window as any;
    const vp = w.cornerstone.getEnabledElementByViewportId(w.services.viewportGridService.getActiveViewportId()).viewport;
    const img = w.cornerstone.cache.getImage(vp.getCurrentImageId());
    return { index: vp.getCurrentImageIdIndex() as number, cols: img.columns as number, rows: img.rows as number };
  });
}

/** Pixel (col, row) of the image shown, in page CSS px. */
async function at(page: Page, frame: Frame, pixel: [number, number]): Promise<[number, number]> {
  const xy = await frame.evaluate((pixel) => {
    const w = window as any;
    const cs = w.cornerstone;
    const vp = cs.getEnabledElementByViewportId(w.services.viewportGridService.getActiveViewportId()).viewport;
    const c: [number, number] = vp.worldToCanvas(cs.utilities.imageToWorldCoords(vp.getCurrentImageId(), pixel));
    const rect = (vp.canvas as HTMLCanvasElement).getBoundingClientRect();
    return [rect.left + c[0], rect.top + c[1]] as [number, number];
  }, pixel);
  const iframe = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
  return [iframe.x + xy[0], iframe.y + xy[1]];
}

async function tool(frame: Frame, toolName: string): Promise<void> {
  await frame.evaluate((toolName) => (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName }), toolName);
}

/** Place a Probe on a pixel of the image shown; returns its annotation id. */
async function probe(page: Page, frame: Frame, pixel: [number, number]): Promise<string> {
  const before = await annotations(frame, 'Probe');
  await tool(frame, 'Probe');
  const [x, y] = await at(page, frame, pixel);
  await page.mouse.click(x, y);
  await expect.poll(async () => (await annotations(frame, 'Probe')).length).toBe(before.length + 1);
  return (await annotations(frame, 'Probe')).find((u) => !before.includes(u))!;
}

/** Drag a Rectangle ROI from one pixel to another. */
async function box(page: Page, frame: Frame, from: [number, number], to: [number, number]): Promise<void> {
  await tool(frame, 'RectangleROI');
  const [x0, y0] = await at(page, frame, from);
  const [x1, y1] = await at(page, frame, to);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
}

/** Name a measurement as the viewer's own rename does ("exclude" makes a probe an exclude point). */
async function rename(frame: Frame, uid: string, label: string): Promise<void> {
  await frame.evaluate(
    ({ uid, label }) => {
      const m = (window as any).services.measurementService;
      m.update(uid, { ...m.getMeasurement(uid), label }, true);
    },
    { uid, label }
  );
}

async function annotations(frame: Frame, toolName: string): Promise<string[]> {
  return frame.evaluate((toolName) => {
    const all = (window as any).cornerstoneTools.annotation.state.getAllAnnotations() as Array<{ annotationUID: string; metadata: { toolName: string } }>;
    return all.filter((a) => a.metadata.toolName === toolName).map((a) => a.annotationUID);
  }, toolName);
}

/** The segmentations the viewer holds (the preview included), with their segments. */
async function segmentations(frame: Frame): Promise<Array<{ id: string; label: string; segments: Record<string, string> }>> {
  return frame.evaluate(() =>
    ((window as any).services.segmentationService.getSegmentations() as any[]).map((s) => ({
      id: s.segmentationId,
      label: s.label ?? '',
      segments: Object.fromEntries(Object.entries(s.segments ?? {}).filter(([, v]) => !!v).map(([k, v]) => [k, (v as any).label ?? ''])),
    }))
  );
}

/** The pixels of a segmentation (by name) that hold a value, by slice index, as row-major pixel indices per value. */
async function voxels(frame: Frame, label: string): Promise<Record<number, Record<number, number[]>>> {
  return frame.evaluate((label) => {
    const w = window as any;
    const seg = w.services.segmentationService.getSegmentations().find((s: any) => s.label === label);
    const out: Record<number, Record<number, number[]>> = {};
    if (!seg) return out;
    seg.representationData.Labelmap.imageIds.forEach((id: string, k: number) => {
      const img = w.cornerstone.cache.getImage(id);
      if (!img) return;
      const d: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
      for (let i = 0; i < d.length; i++) {
        const v = d[i]!;
        if (!v) continue;
        ((out[k] ??= {})[v] ??= []).push(i);
      }
    });
    return out;
  }, label);
}

const count = (m: Record<number, Record<number, number[]>>, value?: number) =>
  Object.values(m).reduce((n, per) => n + Object.entries(per).reduce((t, [v, px]) => t + (value === undefined || Number(v) === value ? px.length : 0), 0), 0);

/** Long tasks (over 50 ms) of the app page and of the viewer frame, from a PerformanceObserver installed before load. */
async function installLongTasks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any;
    w.__longTasks = [] as Array<{ start: number; duration: number }>;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.__longTasks.push({ start: e.startTime + performance.timeOrigin, duration: e.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      /* no long-task timing */
    }
  });
}

/**
 * Long tasks that started at or after `since` (epoch ms). The viewer frame is
 * on the app's origin, so it runs on the page's main thread: the page's
 * observer sees its tasks too.
 */
async function longTasksSince(page: Page, since: number): Promise<number[]> {
  return page.evaluate((since) => ((window as any).__longTasks as Array<{ start: number; duration: number }>).filter((t) => t.start >= since).map((t) => Math.round(t.duration)), since);
}

/** Wait until no long task has started for half a second (at most 15 s). */
async function quiet(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const tasks = (window as any).__longTasks as Array<{ start: number; duration: number }>;
          const end = Math.max(0, ...tasks.map((t) => t.start + t.duration));
          return Date.now() - end > 500;
        }),
      { timeout: 15_000, intervals: [100] }
    )
    .toBe(true);
}

/** Wait until the preview differs from `before` (another set of pixels, or there at all); returns how long it took. */
async function previewChange(frame: Frame, before: string, t0: number): Promise<number> {
  await expect
    .poll(async () => JSON.stringify(await voxels(frame, PREVIEW)), { timeout: LIVE_MS, intervals: [50] })
    .not.toBe(before);
  return Date.now() - t0;
}

async function addExampleList(page: Page, name: string): Promise<void> {
  await page.goto('/#/library/labels');
  const region = page.getByRole('region', { name: 'Label lists' });
  await expect(region.getByText('No label lists yet')).toBeVisible();
  await region.getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('table', { name: 'Label lists' }).getByRole('button', { name, exact: true })).toBeVisible();
}

async function keep(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Keep', exact: true });
  await expect(button).toBeEnabled({ timeout: 10_000 });
  await button.click();
}

test.describe('Segment with SAM: live preview and Keep, with the stand-in model (#127)', () => {
  test.beforeEach(async ({ page }) => {
    await installLongTasks(page);
  });

  test('one include point shows a preview on the slice at once; an exclude point and a box update the same preview; Keep, Undo, Redo, Discard', async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openChestCt(page);
    await installBridge(page);
    await loadSamStub(page);
    await start(page);
    const panel = page.locator('#rad-panel-segment');
    const slice = await shown(frame);
    expect([slice.cols, slice.rows]).toEqual([EXAMPLE_CT.dims[0], EXAMPLE_CT.dims[1]]);
    await expect(page.getByText(`Axial slice ${slice.index + 1}.`, { exact: false })).toBeVisible();

    // Item 2: one include point, and a preview is on the image within 3 s, on this slice only. No button.
    const centre: [number, number] = [128, 98];
    let t0 = Date.now();
    const live0 = t0;
    await probe(page, frame, centre);
    const first = await previewChange(frame, '{}', t0);
    // The first preview makes the preview layer in the viewer and draws it there for the first time: its
    // tasks are those until the page is quiet again (no long task for half a second).
    await quiet(page);
    const live1 = Date.now();
    const firstTasks = await longTasksSince(page, live0);
    const preview = (await segmentations(frame)).filter((s) => s.label === PREVIEW);
    expect(preview).toHaveLength(1);
    // In the app's list only with the tools' working layers: Export and the warnings never see it.
    expect(await listed(page)).toEqual({ results: [], all: [{ label: PREVIEW, scratch: true }] });
    const previewId = preview[0]!.id;
    let px = await voxels(frame, PREVIEW);
    expect(Object.keys(px).map(Number)).toEqual([slice.index]);
    const disc = px[slice.index]![1]!;
    expect(disc).toContain(centre[1] * slice.cols + centre[0]);
    expect(disc.length).toBeGreaterThan(1000);
    expect(disc.length).toBeLessThan(2000);
    await expect(panel.getByText('Prompts (1)')).toBeVisible();

    // Item 3: an exclude point beside it updates the same preview (same id) within 3 s.
    // (A new probe is an include point until it is named "exclude": two discs first.)
    const side: [number, number] = [centre[0] + 18, centre[1]];
    t0 = Date.now();
    const exclude = await probe(page, frame, side);
    await previewChange(frame, JSON.stringify(px), t0);
    px = await voxels(frame, PREVIEW);
    expect(px[slice.index]![1]!.length).toBeGreaterThan(disc.length);
    t0 = Date.now();
    await rename(frame, exclude, 'exclude');
    const second = await previewChange(frame, JSON.stringify(px), t0);
    expect((await segmentations(frame)).filter((s) => s.label === PREVIEW).map((s) => s.id)).toEqual([previewId]);
    px = await voxels(frame, PREVIEW);
    const lessExclude = px[slice.index]![1]!;
    expect(lessExclude.length).toBeLessThan(disc.length);
    expect(lessExclude).not.toContain(side[1] * slice.cols + side[0]);
    expect(lessExclude).toContain(centre[1] * slice.cols + centre[0] - 15);

    // Item 3: and a box away from them.
    t0 = Date.now();
    await box(page, frame, [30, 30], [70, 60]);
    const third = await previewChange(frame, JSON.stringify(px), t0);
    expect((await segmentations(frame)).filter((s) => s.label === PREVIEW).map((s) => s.id)).toEqual([previewId]);
    px = await voxels(frame, PREVIEW);
    const withBox = px[slice.index]![1]!;
    expect(withBox).toContain(45 * slice.cols + 50);
    expect(withBox.length).toBeGreaterThan(lessExclude.length + 35 * 25);
    expect(Object.keys(px).map(Number)).toEqual([slice.index]);
    // The page stayed responsive: the decode runs in the SAM worker, and an update rewrites one plane of the layer.
    const liveTasks = await longTasksSince(page, live1);
    console.log(
      `#127 preview on the chest CT: first after ${first} ms (long tasks ${JSON.stringify(firstTasks)} ms), ` +
        `exclude point ${second} ms, box ${third} ms (long tasks meanwhile ${JSON.stringify(liveTasks)} ms)`
    );
    expect(Math.max(0, ...liveTasks), 'longest task while the preview follows the prompts (ms)').toBeLessThan(LIVE_TASK_MS);
    expect(Math.max(0, ...firstTasks), 'longest task while the first preview is made (ms)').toBeLessThan(FIRST_TASK_MS);

    // The preview is not a result: the app's lists (Export, warnings) do not have it.
    await page.getByRole('tab', { name: 'Export' }).click();
    await expect(page.locator('#rad-panel-export').getByText('Nothing to export yet')).toBeVisible();
    await page.getByRole('tab', { name: 'Segment' }).click();

    // Item 4: Keep writes it into the chosen label of the working segmentation; the preview goes.
    await keep(page);
    await expect(panel.getByText(new RegExp(`^Kept in Structure 1 on axial slice ${slice.index + 1}\\.`))).toBeVisible();
    await expect.poll(async () => (await segmentations(frame)).map((s) => s.label)).toEqual([WORKING]);
    expect(await listed(page)).toEqual({ results: [WORKING], all: [{ label: WORKING, scratch: false }] });
    const kept = await voxels(frame, WORKING);
    expect(kept[slice.index]![1]!).toEqual(withBox);
    expect(await annotations(frame, 'Probe')).toEqual([]);
    expect(await annotations(frame, 'RectangleROI')).toEqual([]);

    // Undo takes the Keep back, Redo makes it again.
    await panel.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => count(await voxels(frame, WORKING))).toBe(0);
    await panel.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(async () => (await voxels(frame, WORKING))[slice.index]?.[1]).toEqual(withBox);

    // Item 6: Discard removes the preview and changes no label voxel.
    t0 = Date.now();
    await probe(page, frame, [180, 120]);
    await previewChange(frame, '{}', t0);
    await panel.getByRole('button', { name: 'Discard' }).click();
    await expect.poll(async () => (await segmentations(frame)).map((s) => s.label)).toEqual([WORKING]);
    expect(await voxels(frame, WORKING)).toEqual(kept);
    await panel.getByRole('button', { name: 'Clear' }).click();
    await expect(panel.getByText('Prompts (0)')).toBeVisible();

    // Item 4: a second Keep on another slice goes into the same segmentation.
    await frame.evaluate(async (index) => {
      const w = window as any;
      const vp = w.cornerstone.getEnabledElementByViewportId(w.services.viewportGridService.getActiveViewportId()).viewport;
      await w.cornerstone.utilities.jumpToSlice(vp.element, { imageIndex: index });
    }, slice.index + 3);
    await start(page);
    const other = await shown(frame);
    expect(other.index).toBe(slice.index + 3);
    const before = (await segmentations(frame)).filter((s) => s.label !== PREVIEW).length;
    t0 = Date.now();
    await probe(page, frame, centre);
    await previewChange(frame, '{}', t0);
    await keep(page);
    await expect(panel.getByText(new RegExp(`^Kept in Structure 1 on axial slice ${other.index + 1}\\.`))).toBeVisible();
    const segs = await segmentations(frame);
    expect(segs.filter((s) => s.label !== PREVIEW).length).toBe(before);
    expect(segs.some((s) => s.label === PREVIEW)).toBe(false);
    expect(Object.keys(await voxels(frame, WORKING)).map(Number).sort((a, b) => a - b)).toEqual([slice.index, other.index]);

    // Nothing left the device: every request went to the app's own origin.
    const origin = new URL(page.url()).origin;
    expect(requests.filter((u) => !u.startsWith(origin) && !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('with a two-label list: keys 1 to 9 choose the label and say which; Keep leaves the other label as it is (items 5 and 7)', async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await addExampleList(page, 'Abdominal organs (CT)');
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openChestCt(page);
    await loadSamStub(page);
    await start(page);
    const panel = page.locator('#rad-panel-segment');
    const slice = await shown(frame);
    const label = panel.getByLabel('Label', { exact: true });

    // Item 7: keys choose the label while the Segment step has focus, and the choice is read out.
    await panel.getByText('Keys 1 to 9 choose a label.').click();
    await page.keyboard.press('2');
    await expect(label).toHaveValue('2');
    await expect(panel.locator('[aria-live="polite"]')).toHaveText('Label: Spleen');
    await page.keyboard.press('1');
    await expect(label).toHaveValue('1');
    await expect(panel.locator('[aria-live="polite"]')).toHaveText('Label: Liver');

    // A disc kept in Liver.
    let t0 = Date.now();
    await probe(page, frame, [120, 98]);
    await previewChange(frame, '{}', t0);
    await keep(page);
    await expect(panel.getByText(/^Kept in Liver on axial slice/)).toBeVisible();
    const liver = (await voxels(frame, WORKING))[slice.index]![1]!;

    // Item 5: a disc kept in Spleen over part of it leaves Liver's voxels as they are.
    await panel.getByText('Keys 1 to 9 choose a label.').click();
    await page.keyboard.press('2');
    await expect(panel.locator('[aria-live="polite"]')).toHaveText('Label: Spleen');
    t0 = Date.now();
    await probe(page, frame, [140, 98]);
    await previewChange(frame, '{}', t0);
    const spleenPreview = (await voxels(frame, PREVIEW))[slice.index]![1]!;
    const overlap = spleenPreview.filter((i) => liver.includes(i)).length;
    expect(overlap).toBeGreaterThan(100);
    await keep(page);
    await expect(panel.getByText(new RegExp(`^Kept in Spleen on axial slice \\d+\\. ${overlap} voxels of another label were left as they are\\.`))).toBeVisible();
    const after = (await voxels(frame, WORKING))[slice.index]!;
    expect(after[1]).toEqual(liver);
    expect(after[2]).toEqual(spleenPreview.filter((i) => !liver.includes(i)));
    const segs = await segmentations(frame);
    expect(segs.map((s) => [s.label, s.segments])).toEqual([[WORKING, { 1: 'Liver', 2: 'Spleen' }]]);

    // Ctrl+Z in the step takes back the Spleen Keep (Liver stays); Ctrl+Shift+Z makes it again.
    await panel.getByText('Keys 1 to 9 choose a label.').click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await voxels(frame, WORKING))[slice.index]?.[2] ?? []).toEqual([]);
    expect((await voxels(frame, WORKING))[slice.index]![1]).toEqual(liver);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(async () => (await voxels(frame, WORKING))[slice.index]?.[2]).toEqual(after[2]);
    expect((await voxels(frame, WORKING))[slice.index]![1]).toEqual(liver);
    expect(errors).toEqual([]);
  });
});

/* ----------------------------- propagation you can trust (#130) ----------------------------- */

/** Voxels of label 1 of the working segmentation on axial plane `index` (bridge numbering). */
async function onSlice(page: Page, index: number): Promise<number> {
  return page.evaluate(
    ({ index, name }) => {
      const b = (window as any).__bridge;
      const seg = (b.listSegmentations() as Array<{ segmentationId: string; label: string }>).find((s) => s.label === name);
      if (!seg) return 0;
      const plane = b.readSegmentationPlane({ segmentationId: seg.segmentationId, segmentValue: 1, plane: { axis: 2, index, orientation: 'axial' } }) as ArrayLike<number>;
      let n = 0;
      for (let i = 0; i < plane.length; i++) n += plane[i]!;
      return n;
    },
    { index, name: WORKING }
  );
}

/** The axial plane shown, in bridge numbering. */
const viewIndex = (page: Page) => page.evaluate(async () => ((await (window as any).__bridge.getViewPlane()) as { index: number }).index);
/** Show axial plane `index` (bridge numbering), as scrolling there would. */
const goTo = (page: Page, index: number) => page.evaluate((index) => (window as any).__bridge.goToSlice(index), index);

/** The slice map, opened; its hatched ("to check") cells. */
async function hatched(page: Page) {
  const map = page.getByTestId('slice-map');
  const trigger = map.getByRole('button', { name: /Slice map/ });
  if ((await trigger.getAttribute('aria-expanded')) === 'false') await trigger.click();
  return map.locator('svg[data-chart] [data-kind="hatch"]');
}

/** Open the chest CT, load the stub, start on the slice shown and keep a disc in its middle; returns that slice (bridge numbering). */
async function keptDisc(page: Page): Promise<{ frame: Frame; origin: number }> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openChestCt(page);
  await installBridge(page);
  await loadSamStub(page);
  await start(page);
  const s = await shown(frame);
  const t0 = Date.now();
  await probe(page, frame, [Math.round(s.cols / 2), Math.round(s.rows / 2)]);
  await previewChange(frame, '{}', t0);
  await keep(page);
  await expect(page.locator('#rad-panel-segment').getByText(/^Kept in /)).toBeVisible();
  return { frame, origin: await viewIndex(page) };
}

test.describe('Propagation you can trust, with the stand-in model on the chest CT (#130)', () => {
  test('both ways stop and say why; the slices written are marked to check, leave the list once looked at, and can be removed from a slice on or all accepted', async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const { origin } = await keptDisc(page);
    const panel = page.locator('#rad-panel-segment');
    const N = EXAMPLE_CT.dims[2];
    expect(origin).toBeGreaterThanOrEqual(5);
    expect(origin).toBeLessThan(N - 5);
    const before = (await listed(page)).results;

    await panel.getByRole('button', { name: '±5 slices' }).click();
    // Item 3: where and why each way stopped, in slice numbers as the panel shows them (from 1).
    const note = panel.getByText(/^10 slices kept in /);
    await expect(note).toBeVisible({ timeout: 60_000 });
    await expect(note).toContainText(`Towards slice ${N}: stopped at slice ${origin + 6}, 5 slices out.`);
    await expect(note).toContainText(`Towards slice 1: stopped at slice ${origin - 4}, 5 slices out.`);
    // Item 6: into the same label of the working segmentation; no segmentation added.
    expect((await listed(page)).results).toEqual(before);
    for (let k = origin - 5; k <= origin + 5; k++) expect(await onSlice(page, k), `slice ${k}`).toBeGreaterThan(0);
    expect(await onSlice(page, origin + 6)).toBe(0);

    // Item 7: the ten slices are marked to check on the slice map, and the panel offers Accept all and Remove from this slice on.
    const marks = await hatched(page);
    await expect(marks).toHaveCount(10, { timeout: 30_000 });
    await expect(panel.getByText('10 slices to check')).toBeVisible();
    await expect(panel.getByRole('button', { name: '±5 slices' })).toHaveCount(0);

    // A slice shown for a second leaves the list.
    await goTo(page, origin + 2);
    await expect(panel.getByText('9 slices to check')).toBeVisible({ timeout: 5_000 });
    await expect(marks).toHaveCount(9);

    // From there on, that way: the label leaves the three slices still to check beyond it (the one looked at stays).
    await panel.getByRole('button', { name: 'Remove from this slice on' }).click();
    await expect(panel.getByText(`Removed from 3 slices (slices ${origin + 4} to ${origin + 6}).`)).toBeVisible();
    for (const k of [origin + 3, origin + 4, origin + 5]) expect(await onSlice(page, k), `slice ${k}`).toBe(0);
    for (const k of [origin - 5, origin, origin + 1, origin + 2]) expect(await onSlice(page, k), `slice ${k}`).toBeGreaterThan(0);
    await expect(marks).toHaveCount(6);
    await expect(panel.getByText('6 slices to check')).toBeVisible();

    // Accept all: the list is gone, and Propagate is offered again.
    await panel.getByRole('button', { name: 'Accept all' }).click();
    await expect(marks).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '±5 slices' })).toBeVisible();
    expect((await listed(page)).results).toEqual(before);
    expect(errors).toEqual([]);
  });

  test("undoing the propagation in the viewer takes its slices off the slice map's to-check list", async ({ page }) => {
    test.setTimeout(240_000);
    const { origin } = await keptDisc(page);
    const panel = page.locator('#rad-panel-segment');
    await panel.getByRole('button', { name: '±5 slices' }).click();
    await expect(panel.getByText(/^10 slices kept in /)).toBeVisible({ timeout: 60_000 });
    const marks = await hatched(page);
    await expect(marks).toHaveCount(10, { timeout: 30_000 });
    // The viewer's own undo (what its Undo button and Ctrl+Z do): the run was one step.
    expect(await page.evaluate(() => (window as any).__bridge.undo() as boolean)).toBe(true);
    await expect(marks).toHaveCount(0, { timeout: 10_000 });
    await expect(panel.getByText(/slices? to check/)).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '±5 slices' })).toBeVisible();
    for (const k of [origin - 5, origin - 1, origin + 1, origin + 5]) expect(await onSlice(page, k), `slice ${k}`).toBe(0);
    expect(await onSlice(page, origin)).toBeGreaterThan(0);
  });

  test('Cancel stops within a slice; the slices written stay, and the panel says how many', async ({ page }) => {
    test.setTimeout(240_000);
    const { origin } = await keptDisc(page);
    const panel = page.locator('#rad-panel-segment');
    await panel.getByRole('button', { name: 'Whole volume' }).click();
    await expect(page.getByText(/[1-9]\d* of \d+ slices done/)).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Cancel' }).click();
    const note = panel.getByText(/^Stopped after \d+ of \d+ slices\. \d+ slices? kept in /);
    await expect(note).toBeVisible({ timeout: 10_000 });
    const n = Number(/slices\. (\d+) slices? kept in/.exec((await note.textContent())!)![1]);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(EXAMPLE_CT.dims[2] - 1);
    let filled = 0;
    for (let k = 0; k < EXAMPLE_CT.dims[2]; k++) if ((await onSlice(page, k)) > 0) filled++;
    expect(filled).toBe(n + 1);
    expect(await onSlice(page, origin)).toBeGreaterThan(0);
  });

  test('a slice that already holds the label is left as drawn and prompts the slices after it', async ({ page }) => {
    test.setTimeout(240_000);
    const { frame, origin } = await keptDisc(page);
    const panel = page.locator('#rad-panel-segment');
    const drawn = await onSlice(page, origin);
    // A second Keep, in the same label, three slices on, in another place: Propagate now carries that one.
    await goTo(page, origin + 3);
    await expect.poll(() => viewIndex(page)).toBe(origin + 3);
    await start(page);
    const s = await shown(frame);
    const t0 = Date.now();
    await probe(page, frame, [Math.round(s.cols / 4), Math.round(s.rows / 4)]);
    await previewChange(frame, '{}', t0);
    await keep(page);
    await expect(panel.getByText(/^Kept in /)).toBeVisible();

    await panel.getByRole('button', { name: '±5 slices' }).click();
    const note = panel.getByText(/slices? kept in .*Towards/);
    await expect(note).toBeVisible({ timeout: 60_000 });
    await expect(note).toContainText('1 slice that already held');
    await expect(note).toContainText('was left as drawn.');
    // The first disc is as it was: not overwritten by the second one carried down.
    expect(await onSlice(page, origin)).toBe(drawn);
    // Below it, the slices are prompted from that first disc, so they are filled too.
    expect(await onSlice(page, origin - 1)).toBeGreaterThan(0);
    await expect(await hatched(page)).toHaveCount(9, { timeout: 30_000 });
  });
});
