import { expect, test, type Frame, type Page } from '@playwright/test';
import { build } from 'vite';
import { dropFiles, example, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';

/**
 * The viewer bridge against the real OHIF 3.13 on a real head and neck CT
 * (examples/CT_AVM.nii.gz, 256 × 242 × 154): go to a slice, the slice-changed event,
 * writing a slice mask into a label of a segmentation that exists (in place,
 * with a repaint), adding a segment, removing a segmentation, what happens
 * to an id from before the viewer restarted (#125), and the measurement list.
 *
 * No screen uses these calls yet, so the spec drives the bridge class itself:
 * src/lib/ohif/bridge.ts is bundled once and a bridge is made in the page on
 * the app's own viewer iframe, exactly as src/lib/ohif/instance.ts makes the
 * app's.
 */

const NX = 256;
const NY = 242;
const NZ = 154;
const PER = NX * NY;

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

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Open the CT and make a bridge on the viewer iframe as `window.__bridge`. */
async function openCtWithBridge(page: Page): Promise<Frame> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openCt(page);
  await page.evaluate(bridgeBundle);
  await page.evaluate(() => {
    const w = window as any;
    const viewer = () => (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement | null)?.contentWindow ?? null;
    w.__bridge = new w.__tamiasBridgeModule.OhifBridge(viewer, w.__TAMIAS_OHIF__, location.origin);
  });
  return frame;
}

/** Drag a measurement tool across a viewport; `from` and `to` are fractions of the viewport's width and height. */
async function drawWith(page: Page, frame: Frame, tool: string, viewport: string, from: [number, number], to: [number, number]): Promise<void> {
  await frame.evaluate((toolName) => (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName }), tool);
  const box = (await frame.locator(viewport).first().boundingBox())!;
  const at = (f: [number, number]): [number, number] => [box.x + box.width * f[0], box.y + box.height * f[1]];
  const [x0, y0] = at(from);
  const [x1, y1] = at(to);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
}

/** Drop the CT on the Open step and wait until it is drawn and the app has finished placing it. */
async function openCt(page: Page): Promise<Frame> {
  const frame = await openCtAvm(page);
  // The app keeps a freshly opened study on its middle slice for a moment (jumpToMiddleSlice).
  await page.waitForTimeout(3_000);
  return frame;
}

/** Pixels of the viewport canvas that are coloured: the CT is grey, a labelmap is not. */
async function labelInk(frame: Frame): Promise<number> {
  return frame.evaluate(() => {
    let best = 0;
    for (const c of Array.from(document.querySelectorAll('canvas'))) {
      if (c.width < 64 || c.height < 64) continue;
      const d = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
      if (!d) continue;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (Math.max(d[i]!, d[i + 1]!, d[i + 2]!) - Math.min(d[i]!, d[i + 1]!, d[i + 2]!) > 40) n++;
      }
      best = Math.max(best, n);
    }
    return best;
  });
}

/**
 * The slice number a viewport's overlay shows the reader ("I: 29 (126/154)", "116/256"), without spaces.
 * The overlay is the nearest one found going up from the viewport's element.
 */
async function overlaySliceText(frame: Frame, viewportId?: string): Promise<string> {
  return frame.evaluate((vid) => {
    let el: Element | null = document.querySelector(vid ? `[data-viewport-uid="${vid}"]` : '[data-viewport-uid]');
    for (let up = 0; el && up < 10; up++, el = el.parentElement) {
      const hit = Array.from(el.querySelectorAll('.overlay-item'))
        .map((e) => e.textContent ?? '')
        .find((t) => /\d+\/\d+/.test(t));
      if (hit) return hit.replace(/\s+/g, '');
    }
    return '';
  }, viewportId ?? null);
}

const readerText = (page: Page, viewportId?: string) =>
  page.evaluate(async (vid) => ((await (window as any).__bridge.getSliceInfo(vid ? { viewportId: vid } : {})).reader.text as string).replace(/\s+/g, ''), viewportId ?? null);

/** Collect bridge events of some types on `window.__events`. */
async function collectEvents(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any;
    w.__events = [];
    w.__unsubscribe?.();
    w.__unsubscribe = w.__bridge.subscribe((e: { type: string }) => w.__events.push(e));
  });
}

const eventsOf = (page: Page, type: string) =>
  page.evaluate((t) => ((window as any).__events as Array<{ type: string }>).filter((e) => e.type === t), type) as Promise<Array<Record<string, unknown>>>;

/**
 * A two-label segmentation written through the bridge: on slices 20 to 30,
 * "Liver" (1) in columns 20 to 49 and "Spleen" (2) in columns 60 to 89, rows 30 to 69.
 */
async function writeTwoLabels(page: Page, extra: Record<string, unknown> = {}): Promise<string> {
  return page.evaluate(
    async ({ nx, ny, nz, extra }) => {
      const labels = new Uint8Array(nx * ny * nz);
      for (let k = 20; k <= 30; k++) {
        for (let y = 30; y < 70; y++) {
          for (let x = 20; x < 50; x++) labels[x + nx * (y + ny * k)] = 1;
          for (let x = 60; x < 90; x++) labels[x + nx * (y + ny * k)] = 2;
        }
      }
      return (window as any).__bridge.writeLabelmap({
        labels,
        dims: [nx, ny, nz],
        name: 'Organs',
        segments: [
          { index: 1, label: 'Liver', color: '#ff0000' },
          { index: 2, label: 'Spleen', color: '#0000ff' },
        ],
        ...extra,
      });
    },
    { nx: NX, ny: NY, nz: NZ, extra }
  );
}

/**
 * Write a mask (a rectangle of the plane) through the bridge and compare the
 * segmentation before and after, voxel by voxel, with what the mode promises.
 */
async function writeAndCompare(
  page: Page,
  input: { segmentationId: string; segmentValue: number; index: number; rect: [number, number, number, number]; mode: 'fill-empty-and-same' | 'replace'; more?: Record<string, unknown> }
) {
  return page.evaluate(
    async ({ input, nx, per }) => {
      const b = (window as any).__bridge;
      const before = (await b.readSegmentation(input.segmentationId, { includeScratch: true })).labels as Uint8Array;
      const mask = new Uint8Array(per);
      const [x0, y0, x1, y1] = input.rect;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[x + nx * y] = 1;
      // Told once, by the time the call returns (the viewer may add its own event later, when it has new statistics).
      let told = 0;
      const off = b.subscribe((e: { type: string }) => e.type === 'segmentations-changed' && told++);
      const t0 = performance.now();
      const result = await b.writePlaneIntoSegmentation({
        segmentationId: input.segmentationId,
        segmentValue: input.segmentValue,
        plane: { axis: 2, index: input.index },
        mask,
        mode: input.mode,
        ...(input.more ?? {}),
      });
      const ms = performance.now() - t0;
      off();
      const after = (await b.readSegmentation(input.segmentationId, { includeScratch: true })).labels as Uint8Array;
      const v = input.segmentValue;
      let wrongOnPlane = 0;
      let changedElsewhere = 0;
      let changedOnPlane = 0;
      let otherLabelLost = 0;
      for (let i = 0; i < after.length; i++) {
        const k = Math.floor(i / per);
        if (k !== input.index) {
          if (after[i] !== before[i]) changedElsewhere++;
          continue;
        }
        const was = before[i]!;
        const inside = mask[i - k * per] === 1;
        // The rule, written out again here rather than taken from the app.
        const expected =
          input.mode === 'replace' ? (inside ? v : was === v ? 0 : was) : inside && was === 0 ? v : was;
        if (after[i] !== expected) wrongOnPlane++;
        if (after[i] !== was) changedOnPlane++;
        if (was !== 0 && was !== v && after[i] !== was) otherLabelLost++;
      }
      return { result, ms, told, wrongOnPlane, changedElsewhere, changedOnPlane, otherLabelLost, sameLength: before.length === after.length };
    },
    { input, nx: NX, per: PER }
  );
}

/** Make OHIF's own brush (or another labelmap tool) paint segment `segment` of `segId` in the active viewport. */
async function useBrush(frame: Frame, segId: string, segment: number, tool = 'CircularBrush'): Promise<string | undefined> {
  return frame.evaluate(
    ({ segId, segment, tool }) => {
      const w = window as any;
      const s = w.services;
      const vpId = s.viewportGridService.getActiveViewportId();
      s.segmentationService.setActiveSegmentation?.(vpId, segId);
      s.segmentationService.setActiveSegment(segId, segment);
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(vpId);
      const tg = w.cornerstoneTools.ToolGroupManager.getToolGroupForViewport(vpId, vp.renderingEngineId);
      const name = Object.keys(tg.toolOptions ?? {}).find((t) => new RegExp(tool).test(t));
      w.commandsManager.runCommand('setToolActiveToolbar', { toolName: name });
      return name;
    },
    { segId, segment, tool }
  );
}

/** A mouse stroke across the viewport (points as fractions of its size); `between` runs after the first move, mouse still down. */
async function strokeAcross(page: Page, frame: Frame, pts: Array<[number, number]>, between?: () => Promise<void>): Promise<void> {
  const box = (await frame.locator('.cornerstone-viewport-element').first().boundingBox())!;
  const at = (f: [number, number]): [number, number] => [box.x + box.width * f[0], box.y + box.height * f[1]];
  await page.mouse.move(...at(pts[0]!));
  await page.mouse.down();
  for (let i = 1; i < pts.length; i++) {
    await page.mouse.move(...at(pts[i]!), { steps: 6 });
    if (i === 1 && between) await between();
  }
  await page.mouse.up();
}

/** Keep the whole label volume of a segmentation in the page; returns its number. */
const snapLabels = (page: Page, segId: string) =>
  page.evaluate(async (x) => {
    const w = window as any;
    w.__snaps = w.__snaps ?? [];
    w.__snaps.push((await w.__bridge.readSegmentation(x)).labels);
    return w.__snaps.length - 1;
  }, segId);
/** Voxels that differ between two kept volumes. */
const labelsDiffer = (page: Page, a: number, b: number) =>
  page.evaluate(([x, y]) => {
    const s = (window as any).__snaps;
    let n = 0;
    for (let i = 0; i < s[x].length; i++) if (s[x][i] !== s[y][i]) n++;
    return n;
  }, [a, b]);
/** The segments of a segmentation as OHIF lists them, and as the bridge lists them for the app. */
const segmentsNow = (page: Page, frame: Frame, segId: string) =>
  Promise.all([
    frame.evaluate((x) => Object.keys((window as any).services.segmentationService.getSegmentation(x).segments).filter((k) => (window as any).services.segmentationService.getSegmentation(x).segments[k]).map(Number), segId),
    page.evaluate((x) => ((window as any).__bridge.listSegmentations() as Array<{ segmentationId: string; segments: Array<{ index: number }> }>).find((v) => v.segmentationId === x)?.segments.map((v) => v.index), segId),
  ]).then(([ohif, bridge]) => ({ ohif, bridge }));

/** An empty segmentation with segments A (1) and B (2), on the CT as `window.__bridge` sees it. */
async function emptyHand(page: Page): Promise<string> {
  return page.evaluate(
    ({ dims }) =>
      (window as any).__bridge.writeLabelmap({
        labels: new Uint8Array(dims[0] * dims[1] * dims[2]),
        dims,
        name: 'Hand',
        segments: [
          { index: 1, label: 'A', color: '#ff0000' },
          { index: 2, label: 'B', color: '#0000ff' },
        ],
      }),
    { dims: [NX, NY, NZ] }
  );
}

/** A rectangle written into one axial plane through the bridge. */
const writeRect = (page: Page, input: Record<string, unknown> & { rect: [number, number, number, number] }) =>
  page.evaluate(
    async ({ input, nx, per }) => {
      const { rect, ...rest } = input as any;
      const mask = new Uint8Array(per);
      for (let y = rect[1]; y < rect[3]; y++) for (let x = rect[0]; x < rect[2]; x++) mask[x + nx * y] = 1;
      return (window as any).__bridge.writePlaneIntoSegmentation({ mask, mode: 'fill-empty-and-same', ...rest });
    },
    { input, nx: NX, per: PER }
  );

/*
 * #186: the brush tests below exercise the bundled bridge (src/lib/ohif/bridge.ts as it is), not the app's
 * built one: the bridge that starts following the viewer last acts for the brush (OhifBridge.ownsBrush), and
 * that is the test's, made after the app's. A change to the source alone fails them.
 */

/**
 * The person's segmentations in the viewer, the ones that hold nothing yet included (the app does not list
 * a segmentation made for the brush until something is painted in it, #186).
 */
const ownSegmentations = (page: Page) =>
  page.evaluate(() =>
    ((window as any).__bridge.listSegmentations({ includeScratch: true }) as Array<{ segmentationId: string; scratch?: boolean }>).filter((x) => !x.scratch).map((x) => x.segmentationId)
  );
/** The segmentations the app lists (its lists, Export, the close-study warning). */
const listedSegmentations = (page: Page) => page.evaluate(() => ((window as any).__bridge.listSegmentations() as Array<{ segmentationId: string }>).map((x) => x.segmentationId));

/** A tool's preview (3,600 voxels on slice 77), written by the bridge under test. */
const writePreview = (page: Page) =>
  page.evaluate(
    ({ nx, ny, nz }) => {
      const labels = new Uint8Array(nx * ny * nz);
      for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) labels[x + nx * (y + ny * 77)] = 1;
      return (window as any).__bridge.writeLabelmap({ labels, dims: [nx, ny, nz], name: 'Preview', segments: [{ index: 1, label: 'Mask' }], scratch: true }) as Promise<string>;
    },
    { nx: NX, ny: NY, nz: NZ }
  );
/** Voxels of a segmentation (a preview too) that hold a label. */
const labelledVoxels = (page: Page, id: string) =>
  page.evaluate(async (x) => ((await (window as any).__bridge.readSegmentation(x, { includeScratch: true })).labels as Uint8Array).reduce((n, v) => n + (v ? 1 : 0), 0), id);
/** Make a tool of the active viewport's tool group the mouse tool, as OHIF's toolbar does. */
const pickTool = (frame: Frame, re: string) =>
  frame.evaluate((r) => {
    const w = window as any;
    const s = w.services;
    const vpId = s.viewportGridService.getActiveViewportId();
    const vp = s.cornerstoneViewportService.getCornerstoneViewport(vpId);
    const tg = w.cornerstoneTools.ToolGroupManager.getToolGroupForViewport(vpId, vp.renderingEngineId);
    const name = Object.keys(tg.toolOptions ?? {}).find((t) => new RegExp(r).test(t));
    if (name) w.commandsManager.runCommand('setToolActiveToolbar', { toolName: name });
    return name as string | undefined;
  }, re);
/** The segmentation a viewport paints into. */
const activeSegmentation = (frame: Frame, viewportId?: string) =>
  frame.evaluate((v) => {
    const s = (window as any).services;
    return s.segmentationService.getActiveSegmentation(v ?? s.viewportGridService.getActiveViewportId())?.segmentationId as string | undefined;
  }, viewportId ?? null);

test.describe('Viewer bridge: slices and plane writes', () => {
  test.setTimeout(300_000);

  test('goToSlice shows the slice within 2 s and clamps; slice-changed arrives once per change', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    const b = <T>(fn: string) => page.evaluate(`(async () => { const b = window.__bridge; return ${fn}; })()`) as Promise<T>;

    // Criterion 1: go to a slice.
    const timed = await page.evaluate(async () => {
      const bridge = (window as any).__bridge;
      const t0 = performance.now();
      const target = await bridge.goToSlice(10);
      return { target, ms: performance.now() - t0, shown: bridge.getCurrentSliceIndex() };
    });
    expect(timed.target).toEqual({ index: 10, axis: 2, clamped: false, viewportId: expect.any(String) });
    expect(timed.shown).toBe(10);
    expect(timed.ms).toBeLessThan(2_000);
    expect(await b('b.getViewPlane()')).toMatchObject({ axis: 2, index: 10 });
    // The number the reader sees for that slice is the one the viewport's overlay shows.
    const info = await b<{ axis: number; index: number; count: number; reader: { position: number; text: string } }>('b.getSliceInfo()');
    expect(info).toMatchObject({ axis: 2, index: 10, count: NZ, reader: { position: 11 } });
    await expect.poll(() => overlaySliceText(frame)).toBe(info.reader.text.replace(/\s+/g, ''));
    expect(await b('b.goToSlice(999)')).toMatchObject({ index: NZ - 1, axis: 2, clamped: true });
    expect(await b('b.getCurrentSliceIndex()')).toBe(NZ - 1);
    expect(await b('b.goToSlice(-4)')).toMatchObject({ index: 0, axis: 2, clamped: true });
    expect(await b('b.getCurrentSliceIndex()')).toBe(0);

    // Criterion 2: slice-changed, once per change.
    await b('b.goToSlice(20)');
    await collectEvents(page);
    const box = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => b<number>('b.getCurrentSliceIndex()')).toBe(21);
    await expect.poll(() => eventsOf(page, 'slice-changed')).toEqual([{ type: 'slice-changed', index: 21, axis: 2, viewportId: timed.target.viewportId }]);

    // The same slice drawn again is not a change: a new window level, plain
    // re-renders, and cornerstone announcing the image it already shows.
    const announced = await frame.evaluate(async () => {
      const w = window as any;
      const s = w.services;
      const viewportId = s.viewportGridService.getActiveViewportId();
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      let heard = 0;
      const count = () => heard++;
      w.addEventListener('CORNERSTONE_STACK_NEW_IMAGE', count, true);
      vp.setProperties({ voiRange: { lower: -200, upper: 300 } });
      for (let i = 0; i < 5; i++) {
        vp.render();
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      }
      const imageIdIndex = vp.getCurrentImageIdIndex();
      for (let i = 0; i < 3; i++) w.cornerstone.triggerEvent(vp.element, 'CORNERSTONE_STACK_NEW_IMAGE', { viewportId, imageIdIndex, imageId: vp.getCurrentImageId() });
      w.removeEventListener('CORNERSTONE_STACK_NEW_IMAGE', count, true);
      return heard;
    });
    expect(announced).toBeGreaterThanOrEqual(3);
    await page.waitForTimeout(500);
    expect(await eventsOf(page, 'slice-changed')).toHaveLength(1);

    // Three more notches: three more events, one per slice, in order.
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, 100);
      await expect.poll(() => b<number>('b.getCurrentSliceIndex()')).toBe(22 + i);
    }
    await page.waitForTimeout(500);
    expect((await eventsOf(page, 'slice-changed')).map((e) => e.index)).toEqual([21, 22, 23, 24]);

    // A jump made through the bridge is reported the same way, once.
    await b('b.goToSlice(40)');
    await page.waitForTimeout(500);
    expect((await eventsOf(page, 'slice-changed')).map((e) => e.index)).toEqual([21, 22, 23, 24, 40]);

    // Unsubscribed: nothing more.
    await page.evaluate(() => (window as any).__unsubscribe());
    await page.mouse.wheel(0, 100);
    await expect.poll(() => b<number>('b.getCurrentSliceIndex()')).toBe(41);
    expect(await eventsOf(page, 'slice-changed')).toHaveLength(5);
  });

  test('a slice mask is written into a label in place and repainted; a new label value adds a segment', async ({ page }, testInfo) => {
    const frame = await openCtWithBridge(page);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.evaluate(() => (window as any).__bridge.goToSlice(40));
    const id = await writeTwoLabels(page);
    // Slice 40 has no label yet.
    await expect(frame.getByText('Organs').first()).toBeVisible();
    expect(await labelInk(frame)).toBe(0);

    // Criterion 3, fill-empty-and-same, on the slice shown: the viewport repaints without a new segmentation.
    const shown = await writeAndCompare(page, { segmentationId: id, segmentValue: 1, index: 40, rect: [30, 40, 80, 60], mode: 'fill-empty-and-same' });
    expect(shown.result).toEqual({ segmentationId: id, changedVoxels: 50 * 20, addedSegment: false, token: expect.any(String), undoable: true });
    expect(shown).toMatchObject({ told: 1, wrongOnPlane: 0, changedElsewhere: 0, otherLabelLost: 0, sameLength: true });
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(2_000);
    const inkAfterFirst = await labelInk(frame);

    // On a slice that holds both labels: the liver grows into empty voxels, the spleen keeps every voxel.
    const fill = await writeAndCompare(page, { segmentationId: id, segmentValue: 1, index: 25, rect: [30, 40, 80, 60], mode: 'fill-empty-and-same' });
    // Columns 50 to 59 were empty; 30 to 49 were liver already; 60 to 79 are spleen.
    expect(fill.result.changedVoxels).toBe(10 * 20);
    expect(fill).toMatchObject({ told: 1, wrongOnPlane: 0, changedElsewhere: 0, otherLabelLost: 0, changedOnPlane: 10 * 20 });

    // replace: the liver on the plane becomes exactly the mask, over the spleen under it.
    const replace = await writeAndCompare(page, { segmentationId: id, segmentValue: 1, index: 26, rect: [30, 40, 80, 60], mode: 'replace' });
    expect(replace).toMatchObject({ told: 1, wrongOnPlane: 0, changedElsewhere: 0 });
    // Liver outside the mask cleared (30 × 40 minus the 20 × 20 kept), empty filled (10 × 20), spleen overwritten (20 × 20).
    expect(replace.result.changedVoxels).toBe(30 * 40 - 20 * 20 + 10 * 20 + 20 * 20);
    expect(replace.otherLabelLost).toBe(20 * 20);

    // The same segmentation throughout.
    const list = () => page.evaluate(() => (window as any).__bridge.listSegmentations() as Array<{ segmentationId: string; segments: Array<{ index: number; label: string }> }>);
    expect((await list()).map((x) => x.segmentationId)).toEqual([id]);

    // replace with an empty mask clears the label on the slice shown, and the viewport shows it.
    const clear = await writeAndCompare(page, { segmentationId: id, segmentValue: 1, index: 40, rect: [0, 0, 0, 0], mode: 'replace' });
    expect(clear.result.changedVoxels).toBe(50 * 20);
    expect(clear).toMatchObject({ wrongOnPlane: 0, changedElsewhere: 0 });
    await expect.poll(() => labelInk(frame)).toBe(0);

    // Criterion 4: a label value that is not a segment yet adds it, named and coloured, in the same segmentation.
    const added = await writeAndCompare(page, {
      segmentationId: id,
      segmentValue: 5,
      index: 40,
      rect: [30, 40, 80, 60],
      mode: 'fill-empty-and-same',
      more: { segment: { label: 'Lesion', color: '#00ff80' } },
    });
    expect(added.result).toEqual({ segmentationId: id, changedVoxels: 50 * 20, addedSegment: true, token: expect.any(String), undoable: true });
    expect(added).toMatchObject({ told: 1, wrongOnPlane: 0, changedElsewhere: 0 });
    expect(await list()).toMatchObject([
      {
        segmentationId: id,
        segments: [
          { index: 1, label: 'Liver' },
          { index: 2, label: 'Spleen' },
          { index: 5, label: 'Lesion' },
        ],
      },
    ]);
    await expect(frame.getByText('Lesion').first()).toBeVisible();
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(2_000);
    const inViewer = await frame.evaluate((segId) => {
      const s = (window as any).services;
      const vpId = s.viewportGridService.getActiveViewportId();
      return {
        colour: Array.from(s.segmentationService.getSegmentColor(vpId, segId, 5) as number[]),
        active: s.segmentationService.getActiveSegment(vpId)?.segmentIndex,
        segmentations: s.segmentationService.getSegmentations().length,
      };
    }, id);
    expect(inViewer.colour.slice(0, 3)).toEqual([0, 255, 128]);
    // The segment the person was painting with is still the active one.
    expect(inViewer.active).toBe(1);
    expect(inViewer.segmentations).toBe(1);

    testInfo.annotations.push({
      type: `in-place plane write (${NX} × ${NY} × ${NZ})`,
      description: `shown slice ${shown.ms.toFixed(1)} ms, fill ${fill.ms.toFixed(1)} ms, replace ${replace.ms.toFixed(1)} ms, new segment ${added.ms.toFixed(1)} ms; repaint ink ${inkAfterFirst}`,
    });
    console.log(`[bridge-slices] in-place plane write: ${[shown, fill, replace, clear, added].map((x) => x.ms.toFixed(1)).join(', ')} ms`);
    expect(Math.max(shown.ms, fill.ms, replace.ms, added.ms)).toBeLessThan(1_000);
    expect(errors).toEqual([]);
  });

  test("a tool's segment is SEMIAUTOMATIC until a person edits it, never AUTOMATIC over hand work, and the DICOM-SEG says so", async ({ page }, testInfo) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(25));
    const hand = await writeTwoLabels(page);
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(2_000);
    const origins = (segId: string) =>
      page.evaluate(async (x) => Object.fromEntries(await (window as any).__bridge.segmentOrigins(x)), segId) as Promise<
        Record<string, { type: string; algorithm?: { name: string }; algorithms?: Array<{ name: string }>; edited?: boolean }>
      >;
    expect(await origins(hand)).toEqual({});
    const click = { name: 'Click segmentation', version: '1' };
    const prop = { name: 'Prop', version: '0.3' };

    // A tool fills a new segment in empty voxels: the tool's.
    const lesion = await writeAndCompare(page, {
      segmentationId: hand,
      segmentValue: 3,
      index: 25,
      rect: [120, 120, 160, 150],
      mode: 'fill-empty-and-same',
      more: { origin: 'semiautomatic', algorithm: click, segment: { label: 'Lesion' } },
    });
    expect(lesion).toMatchObject({ wrongOnPlane: 0, changedElsewhere: 0 });
    // Even "automatic", a tool writing into the hand-drawn liver leaves a segment that holds a person's work.
    const intoLiver = await writeAndCompare(page, { segmentationId: hand, segmentValue: 1, index: 25, rect: [30, 40, 80, 60], mode: 'fill-empty-and-same', more: { origin: 'automatic', algorithm: prop } });
    let now = await origins(hand);
    expect(now['3']).toEqual({ type: 'SEMIAUTOMATIC', algorithm: { ...click, type: 'SEMIAUTOMATIC' } });
    expect(now['1']).toEqual({ type: 'SEMIAUTOMATIC', algorithm: { ...prop, type: 'AUTOMATIC' }, edited: true });
    // The spleen was drawn by hand and the tool did not touch it: nothing recorded, the viewer's MANUAL stands.
    expect(now['2']).toBeUndefined();
    // A hand edit of the lesion, as the viewer's brush makes it: voxels change, then the viewer announces it.
    await frame.evaluate(
      ({ segId, nx }) => {
        const w = window as any;
        const lm = w.services.segmentationService.getSegmentation(segId).representationData.Labelmap;
        const data = w.cornerstone.cache.getImage(lm.imageIds[25]).voxelManager.getScalarData();
        for (let x = 120; x < 130; x++) data[x + nx * 155] = 3;
        w.cornerstoneTools.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(segId);
      },
      { segId: hand, nx: NX }
    );
    now = await origins(hand);
    expect(now['3']).toEqual({ type: 'SEMIAUTOMATIC', algorithm: { ...click, type: 'SEMIAUTOMATIC' }, edited: true });

    // A model result a tool then wrote into: the model, then the tool.
    const model = { name: 'OrganNet', version: '2.3.1' };
    const result = await writeTwoLabels(page, { algorithm: model, name: 'Model organs' });
    const intoModel = await writeAndCompare(page, { segmentationId: result, segmentValue: 1, index: 25, rect: [30, 40, 80, 60], mode: 'fill-empty-and-same', more: { origin: 'semiautomatic', algorithm: click } });
    const fromModel = await origins(result);
    expect(fromModel['1']).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model, algorithms: [model, { ...click, type: 'SEMIAUTOMATIC' }] });
    expect(fromModel['2']).toEqual({ type: 'AUTOMATIC', algorithm: model });

    // What the exported DICOM-SEG says, read back with dcmjs.
    const segments = async (segId: string) => {
      const b64 = await page.evaluate(async (x) => {
        const bytes = (await (window as any).__bridge.dicomSegBytes(x)) as Uint8Array;
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(bin);
      }, segId);
      const buf = Buffer.from(b64, 'base64');
      const dcmjs = (await import('dcmjs')) as any;
      const data = (dcmjs.data ?? dcmjs.default.data) as any;
      const ds = data.DicomMetaDictionary.naturalizeDataset(data.DicomMessage.readFile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)).dict);
      return Object.fromEntries(
        [ds.SegmentSequence].flat().map((x: any) => [
          x.SegmentLabel,
          { type: x.SegmentAlgorithmType, name: x.SegmentAlgorithmName, algorithms: [x.SegmentationAlgorithmIdentificationSequence ?? []].flat().map((a: any) => a.AlgorithmName) },
        ])
      );
    };
    expect(await segments(hand)).toMatchObject({
      Liver: { type: 'SEMIAUTOMATIC', name: 'Prop 0.3', algorithms: ['Prop'] },
      Spleen: { type: 'MANUAL' },
      Lesion: { type: 'SEMIAUTOMATIC', name: 'Click segmentation 1', algorithms: ['Click segmentation'] },
    });
    expect(await segments(result)).toMatchObject({
      Liver: { type: 'SEMIAUTOMATIC', name: 'OrganNet 2.3.1, then Click segmentation 1', algorithms: ['OrganNet', 'Click segmentation'] },
      Spleen: { type: 'AUTOMATIC', name: 'OrganNet 2.3.1', algorithms: ['OrganNet'] },
    });

    // The cost of a write that records its origin: a step per changed voxel, no read of the volume.
    const ms = [lesion.ms, intoLiver.ms, intoModel.ms];
    console.log(`[bridge-slices] plane write with origin: ${ms.map((x) => x.toFixed(1)).join(', ')} ms`);
    testInfo.annotations.push({ type: 'plane write with origin', description: `${ms.map((x) => x.toFixed(1)).join(', ')} ms` });
    expect(Math.max(...ms)).toBeLessThan(1_000);
  });

  test("a scratch layer never reaches the app's lists, Export, the close-study warning or a read; removing it tells listeners once", async ({ page }) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(25));
    const id = await writeTwoLabels(page);
    // The Export step offers the person's segmentation; with one, there is no picker.
    await page.getByRole('tab', { name: 'Export' }).click();
    await expect(page.getByRole('button', { name: /DICOM-SEG/ })).toBeVisible();
    const picker = page.getByRole('combobox', { name: 'Segmentation to export' });
    await expect(picker).toHaveCount(0);

    const scratch = await page.evaluate(
      ({ dims }) =>
        (window as any).__bridge.writeLabelmap({ labels: new Uint8Array(dims[0]! * dims[1]! * dims[2]!), dims, name: 'Scratch layer', segments: [{ index: 1, label: 'Scratch mask' }], scratch: true }),
      { dims: [NX, NY, NZ] }
    );
    const preview = await writeAndCompare(page, { segmentationId: scratch, segmentValue: 1, index: 25, rect: [0, 80, NX, NY], mode: 'replace' });
    // A tool's own preview writes are not on the person's undo history.
    expect(preview.result).toMatchObject({ undoable: false });
    expect(preview).toMatchObject({ wrongOnPlane: 0, changedElsewhere: 0 });
    // The viewer draws it, and OHIF's own segmentation panel lists it (OHIF 3.13.18 has no way to filter that panel),
    // under a name that says what it is, whatever the tool called it; its segments are locked. The panel keeps
    // showing the person's segmentation as the one being edited.
    await expect(frame.getByRole('combobox').filter({ hasText: 'Organs' }).first()).toBeVisible();
    const inViewer = () =>
      frame.evaluate(
        ({ segId, person }) => {
          const s = (window as any).services;
          const vp = s.viewportGridService.getActiveViewportId();
          return {
            name: s.segmentationService.getSegmentation(segId).label,
            locked: Object.values(s.segmentationService.getSegmentation(segId).segments).map((x: any) => !!x?.locked),
            painting: s.segmentationService.getActiveSegmentation(vp)?.segmentationId === person ? 'person' : 'other',
          };
        },
        { segId: scratch, person: id }
      );
    // The brush still paints into the person's segmentation, also after a click on the preview in OHIF's panel.
    expect(await inViewer()).toEqual({ name: 'Preview (not saved)', locked: [true], painting: 'person' });
    await frame.evaluate((segId) => {
      const s = (window as any).services;
      s.segmentationService.setActiveSegmentation(s.viewportGridService.getActiveViewportId(), segId);
    }, scratch);
    await expect.poll(inViewer).toEqual({ name: 'Preview (not saved)', locked: [true], painting: 'person' });
    const inkWithScratch = await labelInk(frame);
    await page.waitForTimeout(1_500);
    // The app's Export step still offers only the person's segmentation: no picker.
    await expect(picker).toHaveCount(0);
    // A second segmentation of the person's brings the picker; the scratch layer is not in it.
    const second = await writeTwoLabels(page, { name: 'Second' });
    await expect(picker).toBeVisible();
    expect(await picker.locator('option').allTextContents()).toEqual(['Organs', 'Second']);
    const list = (opts?: unknown) =>
      page.evaluate((o) => ((window as any).__bridge.listSegmentations(o ?? undefined) as Array<{ segmentationId: string; scratch?: boolean }>).map((x) => [x.segmentationId, x.scratch ?? false]), opts);
    expect(await list()).toEqual([
      [id, false],
      [second, false],
    ]);
    expect(await list({ includeScratch: true })).toEqual([
      [id, false],
      [scratch, true],
      [second, false],
    ]);
    const refused = await page.evaluate(async (x) => {
      const b = (window as any).__bridge;
      const msg = (p: Promise<unknown>) => p.then(() => 'done', (e: Error) => e.message);
      return { read: await msg(b.readSegmentation(x)), seg: await msg(b.dicomSegBytes(x)) };
    }, scratch);
    expect(refused.read).toMatch(/^This is a tool's working layer \(a preview\), not a result/);
    expect(refused.seg).toBe(refused.read);

    // The close-study warning counts the person's segmentations only.
    // The question is the app's own (#234); Cancel keeps the study.
    const questions = await answerQuestions(page, 'cancel');
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
    await expect.poll(() => questions.asked.at(-1)?.text ?? '').toContain('The open study has 2 segmentations.');

    // Removing: by default only a scratch layer; it tells listeners once and frees its images.
    await collectEvents(page);
    const cached = (ids: string[]) => frame.evaluate((l) => l.filter((i) => !!(window as any).cornerstone.cache.getImage(i)).length, ids);
    const scratchImages = await frame.evaluate(
      (segId) => [...((window as any).services.segmentationService.getSegmentation(segId).representationData.Labelmap.imageIds as string[])],
      scratch
    );
    expect(await cached(scratchImages)).toBe(NZ);
    const removePerson = await page.evaluate((x) => {
      try {
        return (window as any).__bridge.removeSegmentation(x);
      } catch (e) {
        return (e as Error).message;
      }
    }, id);
    expect(removePerson).toContain("not a tool's working layer; nothing was removed");
    expect(await page.evaluate((segId) => (window as any).__bridge.removeSegmentation(segId, { token: 'gone-1' }), scratch)).toBe(true);
    expect(await list({ includeScratch: true })).toEqual([
      [id, false],
      [second, false],
    ]);
    await expect.poll(() => labelInk(frame)).toBeLessThan(inkWithScratch);
    expect(await frame.evaluate((segId) => !!(window as any).services.segmentationService.getSegmentation(segId), scratch)).toBe(false);
    await page.waitForTimeout(2_000);
    // About the scratch layer: one event, the bridge's (the viewer may still be busy with the person's segmentations).
    const aboutScratch = async () => (await eventsOf(page, 'segmentations-changed')).filter((e) => e.segmentationId === scratch || e.segmentationId === undefined);
    expect(await aboutScratch()).toEqual([{ type: 'segmentations-changed', source: 'bridge', token: 'gone-1', segmentationId: scratch }]);
    expect(await cached(scratchImages)).toBe(0);
    // Already gone: false, and nobody is told again.
    expect(await page.evaluate((segId) => (window as any).__bridge.removeSegmentation(segId), scratch)).toBe(false);
    expect(await aboutScratch()).toHaveLength(1);
    // The person's segmentation is untouched and still writable.
    const again = await writeAndCompare(page, { segmentationId: id, segmentValue: 2, index: 27, rect: [0, 0, 10, 10], mode: 'fill-empty-and-same' });
    expect(again).toMatchObject({ wrongOnPlane: 0, changedElsewhere: 0 });
    expect(again.result.changedVoxels).toBe(100);
  });

  test("with only a preview in the viewer, the brush paints into a segmentation of the person's, never the preview; undo is exact (#186)", async ({ page }) => {
    const frame = await openCtWithBridge(page);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    // A tool's preview, and nothing of the person's: 60 x 60 voxels on the slice shown.
    const preview = await page.evaluate(
      ({ nx, ny, nz }) => {
        const labels = new Uint8Array(nx * ny * nz);
        for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) labels[x + nx * (y + ny * 77)] = 1;
        return (window as any).__bridge.writeLabelmap({ labels, dims: [nx, ny, nz], name: 'Preview', segments: [{ index: 1, label: 'Mask' }], scratch: true });
      },
      { nx: NX, ny: NY, nz: NZ }
    );
    await page.waitForTimeout(2_500);
    const previewVoxels = () =>
      page.evaluate(async (x) => {
        const l = (await (window as any).__bridge.readSegmentationPlane({ segmentationId: x, segmentValue: 1, plane: { axis: 2, index: 77 } })) as Uint8Array;
        return l.reduce((n, v) => n + v, 0);
      }, preview);
    expect(await previewVoxels()).toBe(3_600);
    const people = () => ownSegmentations(page);
    expect(await people()).toEqual([]);
    // The person picks the brush, as in OHIF's segmentation toolbox: a segmentation of their own is made and painted into.
    const brush = await frame.evaluate(() => {
      const w = window as any;
      const s = w.services;
      const vpId = s.viewportGridService.getActiveViewportId();
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(vpId);
      const tg = w.cornerstoneTools.ToolGroupManager.getToolGroupForViewport(vpId, vp.renderingEngineId);
      const name = Object.keys(tg.toolOptions ?? {}).find((t) => /CircularBrush/.test(t));
      w.commandsManager.runCommand('setToolActiveToolbar', { toolName: name });
      return name;
    });
    expect(brush).toBeTruthy();
    await expect.poll(people).toHaveLength(1);
    const [mine] = await people();
    const activeIn = () =>
      frame.evaluate(() => {
        const s = (window as any).services;
        return s.segmentationService.getActiveSegmentation(s.viewportGridService.getActiveViewportId())?.segmentationId as string | undefined;
      });
    await expect.poll(activeIn).toBe(mine);
    // Not work to lose, and not listed (nothing to export), while nothing is painted in it.
    expect(await page.evaluate((x) => (window as any).__bridge.segmentationWork(x), mine!)).toBeNull();
    expect(await listedSegmentations(page)).toEqual([]);
    const s0 = await snapLabels(page, mine!);
    await strokeAcross(page, frame, [
      [0.2, 0.25],
      [0.3, 0.3],
      [0.5, 0.5],
    ]);
    await expect.poll(async () => labelsDiffer(page, s0, await snapLabels(page, mine!))).toBeGreaterThan(500);
    await page.waitForTimeout(800);
    expect(await previewVoxels()).toBe(3_600);
    expect(await page.evaluate((x) => (window as any).__bridge.segmentationWork(x), mine!)).not.toBeNull();
    expect(await listedSegmentations(page)).toEqual([mine]);
    // Undo takes the stroke back exactly; the preview is as it was.
    await frame.evaluate(() => (window as any).commandsManager.runCommand('undo'));
    await expect.poll(async () => labelsDiffer(page, s0, await snapLabels(page, mine!))).toBe(0);
    expect(await previewVoxels()).toBe(3_600);
    // Clicking the preview in OHIF's panel does not make it the one painted into.
    await frame.evaluate((segId) => {
      const s = (window as any).services;
      s.segmentationService.setActiveSegmentation(s.viewportGridService.getActiveViewportId(), segId);
    }, preview);
    await expect.poll(activeIn).toBe(mine);
    expect(await people()).toEqual([mine]);
    expect(errors).toEqual([]);
  });

  test('with the brush in hand when a preview appears, the stroke goes into a segmentation of the person\'s, and closing the study warns about it (#186)', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    await frame.evaluate(() => {
      const w = window as any;
      const s = w.services;
      const vpId = s.viewportGridService.getActiveViewportId();
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(vpId);
      const tg = w.cornerstoneTools.ToolGroupManager.getToolGroupForViewport(vpId, vp.renderingEngineId);
      w.commandsManager.runCommand('setToolActiveToolbar', { toolName: Object.keys(tg.toolOptions ?? {}).find((t) => /CircularBrush/.test(t)) });
    });
    const preview = await page.evaluate(
      ({ nx, ny, nz }) => {
        const labels = new Uint8Array(nx * ny * nz);
        for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) labels[x + nx * (y + ny * 77)] = 1;
        return (window as any).__bridge.writeLabelmap({ labels, dims: [nx, ny, nz], name: 'Preview', segments: [{ index: 1, label: 'Mask' }], scratch: true });
      },
      { nx: NX, ny: NY, nz: NZ }
    );
    const people = () => ownSegmentations(page);
    await expect.poll(people).toHaveLength(1);
    const [mine] = await people();
    await expect
      .poll(() =>
        frame.evaluate(() => {
          const s = (window as any).services;
          return s.segmentationService.getActiveSegmentation(s.viewportGridService.getActiveViewportId())?.segmentationId as string | undefined;
        })
      )
      .toBe(mine);
    const before = await page.evaluate(async (x) => ((await (window as any).__bridge.readSegmentation(x, { includeScratch: true })).labels as Uint8Array).reduce((n, v) => n + (v ? 1 : 0), 0), preview);
    expect(before).toBe(3_600);
    await strokeAcross(page, frame, [
      [0.2, 0.25],
      [0.3, 0.3],
      [0.5, 0.5],
    ]);
    await expect
      .poll(() => page.evaluate(async (x) => ((await (window as any).__bridge.readSegmentation(x)).labels as Uint8Array).reduce((n, v) => n + (v ? 1 : 0), 0), mine!))
      .toBeGreaterThan(500);
    await page.waitForTimeout(800);
    expect(await page.evaluate(async (x) => ((await (window as any).__bridge.readSegmentation(x, { includeScratch: true })).labels as Uint8Array).reduce((n, v) => n + (v ? 1 : 0), 0), preview)).toBe(3_600);
    // The painted segmentation is work: closing the study warns about it, in the app's own question (#234).
    const questions = await answerQuestions(page, 'cancel');
    await page.getByRole('tab', { name: 'Open' }).click();
    await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
    await expect.poll(() => questions.asked.map((q) => q.text).join('\n')).toContain('The open study has 1 segmentation');
  });

  test('with only a preview, a measurement or prompt tool makes no segmentation and its clicks are not held back (#186)', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    const preview = await writePreview(page);
    await page.waitForTimeout(2_000);
    const marks = () => frame.evaluate(() => (window as any).services.measurementService.getMeasurements().length as number);
    // Length, and the tools the SAM panel places its prompts with (a point, a box, an arrow).
    const tools: Array<[string, [number, number], [number, number]]> = [
      ['Length', [0.3, 0.3], [0.5, 0.4]],
      ['Probe', [0.45, 0.6], [0.45, 0.6]],
      ['RectangleROI', [0.6, 0.3], [0.7, 0.4]],
      ['ArrowAnnotate', [0.3, 0.7], [0.4, 0.75]],
    ];
    for (const [tool, from, to] of tools) {
      const before = await marks();
      expect(await pickTool(frame, `^${tool}$`), tool).toBe(tool);
      await page.waitForTimeout(1_000);
      expect(await ownSegmentations(page), tool).toEqual([]);
      // The arrow asks for its text: answered, as a person would.
      page.once('dialog', (d) => void d.accept('note').catch(() => undefined));
      await drawWith(page, frame, tool, '.cornerstone-viewport-element', from, to);
      await expect.poll(marks, { message: tool }).toBeGreaterThan(before);
      expect(await ownSegmentations(page), tool).toEqual([]);
    }
    expect(await activeSegmentation(frame)).toBe(preview);
    expect(await labelledVoxels(page, preview)).toBe(3_600);
  });

  test('a stroke that starts before the brush has a segmentation is held back, not painted into the preview; then the person is told (#186)', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    const preview = await writePreview(page);
    await page.waitForTimeout(2_000);
    // The segmentation for the brush is still being made (held here on a promise of the test's), and notices are kept.
    await frame.evaluate((id) => {
      const w = window as any;
      w.__notes = [];
      const show = w.services.uiNotificationService.show.bind(w.services.uiNotificationService);
      w.services.uiNotificationService.show = (o: { message: string }) => {
        w.__notes.push(o.message);
        return show(o);
      };
      w.__tamiasBrush.making.set(id, new Promise((resolve) => (w.__finishMaking = resolve)));
    }, preview);
    expect(await pickTool(frame, 'CircularBrush')).toBeTruthy();
    await page.waitForTimeout(1_000);
    await strokeAcross(page, frame, [
      [0.2, 0.25],
      [0.3, 0.3],
      [0.5, 0.5],
    ]);
    await page.waitForTimeout(1_500);
    expect(await labelledVoxels(page, preview)).toBe(3_600);
    expect(await ownSegmentations(page)).toEqual([]);
    // Once it is ready: one short line says to paint again.
    await frame.evaluate(() => (window as any).__finishMaking(true));
    await expect.poll(() => frame.evaluate(() => (window as any).__notes as string[])).toEqual(['Made a segmentation for the brush: paint again.']);
  });

  test('switching to MPR with the brush keeps one segmentation of the person\'s: strokes in the stack view and in a sagittal pane go into it (#186)', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    const preview = await writePreview(page);
    await page.waitForTimeout(2_000);
    expect(await pickTool(frame, 'CircularBrush')).toBeTruthy();
    await expect.poll(() => ownSegmentations(page)).toHaveLength(1);
    const [mine] = await ownSegmentations(page);
    await expect.poll(() => activeSegmentation(frame)).toBe(mine);
    await strokeAcross(page, frame, [
      [0.2, 0.25],
      [0.3, 0.3],
      [0.5, 0.5],
    ]);
    await expect.poll(() => labelledVoxels(page, mine!)).toBeGreaterThan(500);
    await page.waitForTimeout(800);
    const onStack = await labelledVoxels(page, mine!);
    await frame.evaluate(() => (window as any).commandsManager.runCommand('toggleHangingProtocol', { protocolId: 'mpr' }));
    await expect
      .poll(() => frame.evaluate(() => (window as any).services.cornerstoneViewportService.getCornerstoneViewport('mpr-sagittal')?.type === 'orthographic'), { timeout: 60_000 })
      .toBe(true);
    await page.waitForTimeout(3_000);
    await frame.evaluate(() => (window as any).services.viewportGridService.setActiveViewportId('mpr-sagittal'));
    await page.waitForTimeout(1_000);
    expect(await pickTool(frame, 'CircularBrush')).toBeTruthy();
    await expect.poll(() => activeSegmentation(frame, 'mpr-sagittal')).toBe(mine);
    const box = (await frame.locator('[data-viewport-uid="mpr-sagittal"]').first().boundingBox())!;
    const at = (f: [number, number]): [number, number] => [box.x + box.width * f[0], box.y + box.height * f[1]];
    await page.mouse.move(...at([0.4, 0.4]));
    await page.mouse.down();
    await page.mouse.move(...at([0.5, 0.45]), { steps: 6 });
    await page.mouse.move(...at([0.55, 0.6]), { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => labelledVoxels(page, mine!)).toBeGreaterThan(onStack + 200);
    await page.waitForTimeout(800);
    // One segmentation of the person's holds both strokes; the preview is as it was.
    expect(await ownSegmentations(page)).toEqual([mine]);
    expect(await listedSegmentations(page)).toEqual([mine]);
    expect(await labelledVoxels(page, preview)).toBe(3_600);
  });

  test("a tool write is one step of the viewer's undo history, in order with brush strokes; events say who made a change", async ({ page }) => {
    const frame = await openCtWithBridge(page);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const id = await page.evaluate(
      async ({ dims }) => {
        const b = (window as any).__bridge;
        await b.goToSlice(77);
        return b.writeLabelmap({
          labels: new Uint8Array(dims[0] * dims[1] * dims[2]),
          dims,
          name: 'Hand',
          segments: [
            { index: 1, label: 'A', color: '#ff0000' },
            { index: 2, label: 'B', color: '#0000ff' },
          ],
        });
      },
      { dims: [NX, NY, NZ] }
    );
    await page.waitForTimeout(2_500);
    // The viewer's own brush, on segment A of this segmentation.
    const brush = await frame.evaluate((segId) => {
      const w = window as any;
      const s = w.services;
      const vpId = s.viewportGridService.getActiveViewportId();
      s.segmentationService.setActiveSegmentation?.(vpId, segId);
      s.segmentationService.setActiveSegment(segId, 1);
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(vpId);
      const tg = w.cornerstoneTools.ToolGroupManager.getToolGroupForViewport(vpId, vp.renderingEngineId);
      const name = Object.keys(tg.toolOptions ?? {}).find((t) => /CircularBrush/.test(t));
      w.commandsManager.runCommand('setToolActiveToolbar', { toolName: name });
      return name;
    }, id);
    expect(brush).toBeTruthy();
    const stroke = async (pts: Array<[number, number]>) => {
      const box = (await frame.locator('.cornerstone-viewport-element').first().boundingBox())!;
      const at = (f: [number, number]): [number, number] => [box.x + box.width * f[0], box.y + box.height * f[1]];
      await page.mouse.move(...at(pts[0]!));
      await page.mouse.down();
      for (const p of pts.slice(1)) await page.mouse.move(...at(p), { steps: 6 });
      await page.mouse.up();
    };
    // Snapshots of the whole label volume, kept in the page; `diff` counts the voxels that differ.
    const snap = () => page.evaluate(async (segId) => {
      const w = window as any;
      w.__snaps = w.__snaps ?? [];
      w.__snaps.push((await w.__bridge.readSegmentation(segId)).labels);
      return w.__snaps.length - 1;
    }, id);
    const diff = (a: number, b: number) =>
      page.evaluate(([x, y]) => {
        const s = (window as any).__snaps;
        let n = 0;
        for (let i = 0; i < s[x].length; i++) if (s[x][i] !== s[y][i]) n++;
        return n;
      }, [a, b]);
    const sameAs = async (k: number) => diff(k, await snap());
    const run = (command: 'undo' | 'redo') => frame.evaluate((c) => (window as any).commandsManager.runCommand(c), command);

    const s0 = await snap();
    await stroke([
      [0.4, 0.45],
      [0.5, 0.45],
      [0.5, 0.55],
    ]);
    await expect.poll(async () => diff(s0, await snap())).toBeGreaterThan(1_000);
    await page.waitForTimeout(800);
    const s1 = await snap();
    await collectEvents(page);
    // replace with label B over the right half of the stroke and a margin around it; the rule written out again here.
    const write = await page.evaluate(
      async ({ segId, k1, nx, ny }) => {
        const w = window as any;
        const before = w.__snaps[k1] as Uint8Array;
        const o = 77 * nx * ny;
        let x0 = nx, x1 = -1, y0 = ny, y1 = -1;
        for (let y = 0; y < ny; y++)
          for (let x = 0; x < nx; x++)
            if (before[o + x + nx * y]) [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
        const mask = new Uint8Array(nx * ny);
        for (let y = y0 - 5; y <= y1 + 5; y++) for (let x = Math.floor((x0 + x1) / 2); x <= x1 + 10; x++) mask[x + nx * y] = 1;
        const expected = Uint8Array.from(before);
        for (let i = 0; i < nx * ny; i++) expected[o + i] = mask[i] ? 2 : before[o + i] === 2 ? 0 : before[o + i]!;
        const result = await w.__bridge.writePlaneIntoSegmentation({ segmentationId: segId, segmentValue: 2, plane: { axis: 2, index: 77 }, mask, mode: 'replace', token: 'tool-1' });
        const after = (await w.__bridge.readSegmentation(segId)).labels as Uint8Array;
        let wrong = 0;
        let overStroke = 0;
        for (let i = 0; i < after.length; i++) {
          if (after[i] !== expected[i]) wrong++;
          if (before[i] === 1 && after[i] === 2) overStroke++;
        }
        return { result, wrong, overStroke };
      },
      { segId: id, k1: s1, nx: NX, ny: NY }
    );
    expect(write.result).toMatchObject({ undoable: true, token: 'tool-1' });
    expect(write.wrong).toBe(0);
    expect(write.overStroke).toBeGreaterThan(500);
    const s2 = await snap();
    expect(await diff(s1, s2)).toBe(write.result.changedVoxels);
    // Told once, as the bridge's, with the token; OHIF's statistics echo seconds later is not passed on.
    await page.waitForTimeout(5_000);
    expect(await eventsOf(page, 'segmentations-changed')).toEqual([{ type: 'segmentations-changed', source: 'bridge', token: 'tool-1', segmentationId: id }]);

    // undo, undo, redo, redo: exactly the state before each step.
    await run('undo');
    await expect.poll(() => sameAs(s1), { message: 'undo takes back the write, the stroke stays' }).toBe(0);
    await run('undo');
    await expect.poll(() => sameAs(s0), { message: 'undo again takes back the stroke' }).toBe(0);
    await run('redo');
    await expect.poll(() => sameAs(s1), { message: 'redo makes the stroke again' }).toBe(0);
    await run('redo');
    await expect.poll(() => sameAs(s2), { message: 'redo makes the write again' }).toBe(0);

    // A person's stroke right after a bridge write is the person's change, not an echo of the write.
    await collectEvents(page);
    await page.evaluate(
      ({ segId, per }) => {
        const mask = new Uint8Array(per);
        for (let i = 0; i < 400; i++) mask[i] = 1;
        return (window as any).__bridge.writePlaneIntoSegmentation({ segmentationId: segId, segmentValue: 2, plane: { axis: 2, index: 77 }, mask, mode: 'fill-empty-and-same', token: 'tool-2' });
      },
      { segId: id, per: PER }
    );
    await stroke([
      [0.3, 0.7],
      [0.4, 0.72],
    ]);
    await expect
      .poll(async () => (await eventsOf(page, 'segmentations-changed')).map((e) => (e.source === 'bridge' ? `bridge:${String(e.token)}` : 'viewer')))
      .toEqual(expect.arrayContaining(['bridge:tool-2', 'viewer']));
    const told = await eventsOf(page, 'segmentations-changed');
    expect(told[0]).toEqual({ type: 'segmentations-changed', source: 'bridge', token: 'tool-2', segmentationId: id });
    expect(told.filter((e) => e.source === 'bridge')).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test('several planes are written as one change and one undo step, and each plane reads back as the mask that wrote it', async ({ page }, testInfo) => {
    await openCtWithBridge(page);
    const id = await writeTwoLabels(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(25));
    // Let the viewer finish with the new segmentation (its segment statistics) first.
    await page.waitForTimeout(5_000);
    await collectEvents(page);
    const batch = await page.evaluate(
      async ({ segId, nx, ny, nz }) => {
        const b = (window as any).__bridge;
        // Masks with no symmetry, so a flipped or transposed plane would not match.
        const pattern = (w: number, h: number, seed: number) => Uint8Array.from({ length: w * h }, (_, i) => (((i % w) * 7 + Math.floor(i / w) * 13 + seed) % 5 < 2 ? 1 : 0));
        const planes = [
          { plane: { axis: 2, index: 25 }, mask: pattern(nx, ny, 1) },
          { plane: { axis: 1, index: 50 }, mask: pattern(nx, nz, 2) },
          { plane: { axis: 0, index: 40 }, mask: pattern(ny, nz, 3) },
        ];
        const before = (await b.readSegmentation(segId)).labels as Uint8Array;
        // The expected volume, by the replace rule, plane after plane.
        const expected = Uint8Array.from(before);
        for (const { plane, mask } of planes) {
          const [w, h] = plane.axis === 2 ? [nx, ny] : plane.axis === 1 ? [nx, nz] : [ny, nz];
          for (let v = 0; v < h; v++)
            for (let u = 0; u < w; u++) {
              const [x, y, z] = plane.axis === 2 ? [u, v, plane.index] : plane.axis === 1 ? [u, plane.index, v] : [plane.index, u, v];
              const o = x + nx * (y + ny * z);
              expected[o] = mask[u + w * v] ? 3 : expected[o] === 3 ? 0 : expected[o]!;
            }
        }
        const t0 = performance.now();
        const result = await b.writePlanesIntoSegmentation({ segmentationId: segId, segmentValue: 3, mode: 'replace', segment: { label: 'Lesion' }, token: 'batch-1', planes });
        const ms = performance.now() - t0;
        const after = (await b.readSegmentation(segId)).labels as Uint8Array;
        let wrong = 0;
        let changed = 0;
        for (let i = 0; i < after.length; i++) {
          if (after[i] !== expected[i]) wrong++;
          if (after[i] !== before[i]) changed++;
        }
        (window as any).__before = before;
        (window as any).__after = after;
        return { result, ms, wrong, changed };
      },
      { segId: id, nx: NX, ny: NY, nz: NZ }
    );
    expect(batch.wrong).toBe(0);
    expect(batch.result).toMatchObject({ segmentationId: id, addedSegment: true, token: 'batch-1', undoable: true, changedVoxels: batch.changed });
    expect(batch.result.perPlane).toHaveLength(3);
    await page.waitForTimeout(5_000);
    expect(await eventsOf(page, 'segmentations-changed')).toEqual([{ type: 'segmentations-changed', source: 'bridge', token: 'batch-1', segmentationId: id }]);
    // One undo takes back all three planes; one redo makes them again.
    const sameAs = (name: '__before' | '__after') =>
      page.evaluate(
        async ({ segId, key }) => {
          const now = (await (window as any).__bridge.readSegmentation(segId)).labels as Uint8Array;
          const then = (window as any)[key] as Uint8Array;
          let n = 0;
          for (let i = 0; i < now.length; i++) if (now[i] !== then[i]) n++;
          return n;
        },
        { segId: id, key: name }
      );
    const frame = await ohifFrame(page);
    await frame.evaluate(() => (window as any).commandsManager.runCommand('undo'));
    await expect.poll(() => sameAs('__before')).toBe(0);
    await frame.evaluate(() => (window as any).commandsManager.runCommand('redo'));
    await expect.poll(() => sameAs('__after')).toBe(0);

    // One plane at a time on each axis: what is read back is the mask, pixel for pixel; and without a value, the labels.
    const roundTrip = await page.evaluate(
      async ({ segId, nx, ny, nz }) => {
        const b = (window as any).__bridge;
        const out: Record<string, number> = {};
        for (const [axis, index, w, h] of [
          [2, 60, nx, ny],
          [1, 120, nx, nz],
          [0, 130, ny, nz],
        ] as const) {
          const mask = Uint8Array.from({ length: w * h }, (_, i) => (((i % w) * 3 + Math.floor(i / w) * 11) % 7 < 3 ? 1 : 0));
          await b.writePlaneIntoSegmentation({ segmentationId: segId, segmentValue: 4, plane: { axis, index }, mask, mode: 'replace', segment: { label: 'Check' } });
          const back = b.readSegmentationPlane({ segmentationId: segId, segmentValue: 4, plane: { axis, index } }) as Uint8Array;
          let wrong = back.length === mask.length ? 0 : -1;
          for (let i = 0; i < mask.length && wrong >= 0; i++) if (back[i] !== mask[i]) wrong++;
          out[`axis ${axis}`] = wrong;
        }
        const labels = (await b.readSegmentation(segId)).labels as Uint8Array;
        const slice = b.readSegmentationPlane({ segmentationId: segId, plane: { axis: 2, index: 25 } }) as Uint8Array;
        let wrong = 0;
        for (let i = 0; i < nx * ny; i++) if (slice[i] !== labels[25 * nx * ny + i]) wrong++;
        out.labels = wrong;
        return out;
      },
      { segId: id, nx: NX, ny: NY, nz: NZ }
    );
    expect(roundTrip).toEqual({ 'axis 2': 0, 'axis 1': 0, 'axis 0': 0, labels: 0 });
    console.log(`[bridge-slices] three planes in one call: ${batch.ms.toFixed(1)} ms, ${batch.result.changedVoxels} voxels`);
    testInfo.annotations.push({ type: 'three planes in one call', description: `${batch.ms.toFixed(1)} ms` });
  });

  test('in a three-plane layout every viewport counts slices in the series grid, and a coronal plane is written across the slices', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    const id = await writeTwoLabels(page);
    const views: Array<[string, number, number]> = [
      ['mpr-axial', 2, NZ],
      ['mpr-sagittal', 0, NX],
      ['mpr-coronal', 1, NY],
    ];
    await frame.evaluate(() => (window as any).commandsManager.runCommand('toggleHangingProtocol', { protocolId: 'mpr' }));
    await expect
      .poll(
        () =>
          frame.evaluate((ids) => {
            const s = (window as any).services;
            return ids.every((v) => s.cornerstoneViewportService.getCornerstoneViewport(v)?.type === 'orthographic');
          }, views.map((v) => v[0])),
        { timeout: 60_000 }
      )
      .toBe(true);
    await page.waitForTimeout(3_000);
    await collectEvents(page);
    for (const [viewportId, axis, count] of views) {
      // Two moves, each given time to be drawn: moves made within one frame are drawn, and reported, as one change.
      const lastMine = async () => (await eventsOf(page, 'slice-changed')).filter((e) => e.axis === axis).slice(-1)[0];
      // Made active and moved at once, without naming the viewport: the move is in the viewport just made active
      // (OHIF applies, then announces, a change of the active viewport a moment later).
      const first = await page.evaluate(async (v) => {
        const b = (window as any).__bridge;
        b.getWindow().services.viewportGridService.setActiveViewportId(v);
        return { target: await b.goToSlice(5), plane: await b.getViewPlane() };
      }, viewportId);
      expect(first.target, viewportId).toEqual({ index: 5, axis, clamped: false, viewportId });
      expect(first.plane, viewportId).toMatchObject({ axis, index: 5 });
      await expect.poll(lastMine, { message: viewportId }).toEqual({ type: 'slice-changed', index: 5, axis, viewportId });
      // The reader's number for it is what this viewport's overlay shows.
      await expect.poll(() => overlaySliceText(frame, viewportId), { message: viewportId }).toBe(await readerText(page, viewportId));
      // The viewer redraws a viewport it has just made active, sometimes on its first slice shown; let that pass.
      await page.waitForTimeout(2_000);
      // Named: the viewport given, whichever is active.
      const end = await page.evaluate(async (v) => {
        const b = (window as any).__bridge;
        return { target: await b.goToSlice(9_999, { viewportId: v }), info: await b.getSliceInfo({ viewportId: v }) };
      }, viewportId);
      expect(end.target, viewportId).toEqual({ index: count - 1, axis, clamped: true, viewportId });
      expect(end.info, viewportId).toMatchObject({ viewportId, axis, index: count - 1, count });
      await expect.poll(lastMine, { message: viewportId }).toEqual({ type: 'slice-changed', index: count - 1, axis, viewportId });
      await expect.poll(() => overlaySliceText(frame, viewportId), { message: viewportId }).toBe(await readerText(page, viewportId));
      await page.waitForTimeout(300);
      // The last two changes this viewport reported: slice 5, then the far end, once each.
      const mine = (await eventsOf(page, 'slice-changed')).filter((e) => e.axis === axis);
      expect(mine.slice(-2), viewportId).toEqual([
        { type: 'slice-changed', index: 5, axis, viewportId },
        { type: 'slice-changed', index: count - 1, axis, viewportId },
      ]);
    }

    // Asked for a viewport that is not the active one: that one moves, the active one stays.
    const named = await page.evaluate(async () => {
      const b = (window as any).__bridge;
      const s = b.getWindow().services;
      s.viewportGridService.setActiveViewportId('mpr-axial');
      await b.goToSlice(30);
      const target = await b.goToSlice(70, { viewportId: 'mpr-coronal' });
      return { target, axial: (await b.getSliceInfo({ viewportId: 'mpr-axial' })).index, active: s.viewportGridService.getActiveViewportId() };
    });
    expect(named).toEqual({ target: { index: 70, axis: 1, clamped: false, viewportId: 'mpr-coronal' }, axial: 30, active: 'mpr-axial' });
    // This CT is stored RAS (its sform is a positive diagonal); the app stores it in display order, rows of the
    // grid running to posterior (grid row = 241 - file j). The coronal view looks along LPS -y (anterior) and
    // counts its slices that way, so the viewer's own number for grid row 70 is 241 - 70: the bridge hides that.
    expect(await frame.evaluate(() => (window as any).services.cornerstoneViewportService.getCornerstoneViewport('mpr-coronal').getCurrentImageIdIndex())).toBe(NY - 1 - 70);
    expect(await page.evaluate(() => (window as any).__bridge.readerSliceNumber({ axis: 1, index: 70 }))).toMatchObject({ position: NY - 70, count: NY });

    // A coronal plane (row 100 of every slice) written in place: only that row changes, and the viewports repaint.
    await frame.evaluate(() => (window as any).services.viewportGridService.setActiveViewportId('mpr-axial'));
    await page.evaluate(() => (window as any).__bridge.goToSlice(45));
    await page.waitForTimeout(500);
    const inkBefore = await labelInk(frame);
    const coronal = await page.evaluate(
      async ({ id, nx, ny, nz }) => {
        const b = (window as any).__bridge;
        const before = (await b.readSegmentation(id)).labels as Uint8Array;
        const result = await b.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 2, plane: { axis: 1, index: 100 }, mask: new Uint8Array(nx * nz).fill(1), mode: 'replace' });
        const after = (await b.readSegmentation(id)).labels as Uint8Array;
        let wrongOnPlane = 0;
        let changedElsewhere = 0;
        for (let i = 0; i < after.length; i++) {
          const y = Math.floor(i / nx) % ny;
          if (y === 100) {
            if (after[i] !== 2) wrongOnPlane++;
          } else if (after[i] !== before[i]) changedElsewhere++;
        }
        return { result, wrongOnPlane, changedElsewhere };
      },
      { id, nx: NX, ny: NY, nz: NZ }
    );
    expect(coronal).toEqual({ result: { segmentationId: id, changedVoxels: NX * NZ, addedSegment: false, token: expect.any(String), undoable: true }, wrongOnPlane: 0, changedElsewhere: 0 });
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(inkBefore);

    // A length drawn on the sagittal view is listed on the plane of the series grid it was drawn on.
    // Grid columns run to patient left (grid column = 255 - file i, the file's i running to the right), and the
    // sagittal view looks along LPS +x (left): here the viewer's own number and the grid agree.
    await frame.evaluate(() => (window as any).services.viewportGridService.setActiveViewportId('mpr-sagittal'));
    await page.evaluate(() => (window as any).__bridge.goToSlice(60));
    await page.waitForTimeout(500);
    await drawWith(page, frame, 'Length', '[data-viewport-uid="mpr-sagittal"]', [0.4, 0.4], [0.6, 0.55]);
    await expect.poll(() => page.evaluate(() => (window as any).__bridge.listMeasurements().length)).toBe(1);
    const [sagittal] = await page.evaluate(() => (window as any).__bridge.listMeasurements());
    expect(sagittal).toMatchObject({ toolName: 'Length', sliceIndex: 60, plane: 'sagittal' });
    // The reader's number for that plane: what the sagittal overlay shows.
    expect(sagittal.readerSlice).toMatchObject({ position: 60 + 1, count: NX });
    await expect.poll(() => overlaySliceText(frame, 'mpr-sagittal')).toBe(sagittal.readerSlice.text.replace(/\s+/g, ''));
    expect(sagittal.text).toMatch(/^\d+(\.\d+)? mm$/);
    expect(sagittal.values).toEqual([{ name: 'Length', value: expect.any(Number), unit: 'mm' }]);
    expect(await frame.evaluate(() => (window as any).services.cornerstoneViewportService.getCornerstoneViewport('mpr-sagittal').getCurrentImageIdIndex())).toBe(60);
  });

  test('a measurement is listed with the value the viewer shows, its slice, its plane and its numbers', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(40));
    await page.waitForTimeout(500);
    const list = () => page.evaluate(() => (window as any).__bridge.listMeasurements()) as Promise<any[]>;
    expect(await list()).toEqual([]);

    await drawWith(page, frame, 'Length', '.cornerstone-viewport-element', [0.4, 0.4], [0.6, 0.55]);
    // The viewer works the number out a moment after the pointer is released, and the first text it
    // shows can be the one from part-way through the drag. Wait until two reads in a row agree.
    const settledText = async (): Promise<string> => {
      const first = (await list())[0]?.text ?? '';
      await page.waitForTimeout(400);
      const second = (await list())[0]?.text ?? '';
      return first !== '' && first === second ? second : '';
    };
    await expect.poll(settledText, { timeout: 20_000 }).toMatch(/^\d+(\.\d+)? mm$/);
    const [length] = await list();
    expect(length).toMatchObject({ toolName: 'Length', sliceIndex: 40, plane: 'axial', readerSlice: { position: 41, count: NZ } });
    expect(length.readerSlice.text.replace(/\s+/g, '')).toBe(await overlaySliceText(frame));
    expect(length.values).toEqual([{ name: 'Length', value: expect.any(Number), unit: 'mm' }]);
    // The text is the same number, rounded by the viewer.
    expect(Math.abs(length.values[0].value - parseFloat(length.text))).toBeLessThan(0.51);
    // The shape the viewer keeps the text in, which used to come out as "[object Object]".
    const kept = await frame.evaluate(() => (window as any).services.measurementService.getMeasurements()[0]);
    expect(kept.displayText).toEqual({ primary: [length.text], secondary: length.secondary });
    expect(length.secondary.join(' ')).toMatch(/\S/);

    await drawWith(page, frame, 'EllipticalROI', '.cornerstone-viewport-element', [0.45, 0.6], [0.55, 0.7]);
    await expect.poll(async () => (await list())[1]?.values?.length ?? 0).toBe(4);
    const [, region] = await list();
    expect(region).toMatchObject({ toolName: 'EllipticalROI', sliceIndex: 40, plane: 'axial' });
    expect(region.values.map((v: any) => [v.name, v.unit])).toEqual([
      ['Area', 'mm²'],
      ['Mean', 'HU'],
      ['SD', 'HU'],
      ['Max', 'HU'],
    ]);
    for (const v of region.values) expect(Number.isFinite(v.value), v.name).toBe(true);
    expect(region.text).toContain('mm²');

    // Nothing that identifies the study, series or image is passed on.
    const text = JSON.stringify(await list());
    expect(text).not.toContain('[object Object]');
    for (const id of [kept.SOPInstanceUID, kept.referenceSeriesUID, kept.referenceStudyUID, kept.displaySetInstanceUID, kept.FrameOfReferenceUID, kept.referencedImageId]) {
      expect(typeof id).toBe('string');
      expect(text).not.toContain(id);
    }
  });

  test('after the viewer restarts, an id from before fails in plain words and nothing is written', async ({ page }) => {
    // Opening the CT again replaces the study and its segmentation.
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await openCtWithBridge(page);
    const old = await writeTwoLabels(page);
    await page.evaluate(() => ((window as any).__viewerBefore = (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement).contentWindow!.performance.timeOrigin));

    // The same file opened a second time makes the app start a fresh viewer document; the draw check passes on it.
    await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
    await expect
      .poll(
        () =>
          page
            .evaluate(
              () => (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement).contentWindow!.performance.timeOrigin !== (window as any).__viewerBefore
            )
            .catch(() => false),
        { timeout: 120_000 }
      )
      .toBe(true);
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 120_000 }).toBeGreaterThan(2000);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
    await page.waitForTimeout(3_000);
    expect(await page.evaluate(() => (window as any).__bridge.listSegmentations())).toEqual([]);

    const attempt = await page.evaluate(
      async ({ id, per }) => {
        try {
          await (window as any).__bridge.writePlaneIntoSegmentation({ segmentationId: id, segmentValue: 1, plane: { axis: 2, index: 10 }, mask: new Uint8Array(per).fill(1), mode: 'replace' });
          return 'written';
        } catch (e) {
          return (e as Error).message;
        }
      },
      { id: old, per: PER }
    );
    expect(attempt).toBe('The viewer no longer has this segmentation (it was removed, or the study was opened again).');
    expect(await page.evaluate((id) => (window as any).__bridge.removeSegmentation(id), old)).toBe(false);
    expect(await labelInk(frame)).toBe(0);
    expect(await frame.evaluate(() => (window as any).services.segmentationService.getSegmentations().length)).toBe(0);

    // The same bridge works on the new viewer document: slices, a new segmentation, a plane write.
    expect(await page.evaluate(() => (window as any).__bridge.goToSlice(12))).toMatchObject({ index: 12, axis: 2, clamped: false });
    const fresh = await writeTwoLabels(page);
    expect(fresh).not.toBe(old);
    const write = await writeAndCompare(page, { segmentationId: fresh, segmentValue: 2, index: 12, rect: [10, 10, 30, 30], mode: 'fill-empty-and-same' });
    expect(write.result).toMatchObject({ segmentationId: fresh, changedVoxels: 400, addedSegment: false });
    expect(write).toMatchObject({ wrongOnPlane: 0, changedElsewhere: 0 });
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(1_000);
    // The study strip still shows the study: the open, and its draw check, finished normally.
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
  });
  test('segments a person deletes after a bridge write stay deleted; a segment OHIF drops is put back', async ({ page }) => {
    test.setTimeout(400_000);
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    const id = await emptyHand(page);
    await page.waitForTimeout(4_000);
    await collectEvents(page);
    // Two segments a tool adds, then the person deletes both, one after the other, the way the panel's Delete does
    // (OHIF 3.13.18 clears the voxels of only the first segment deleted in a segmentation).
    await writeRect(page, { segmentationId: id, segmentValue: 3, plane: { axis: 2, index: 77 }, rect: [5, 5, 25, 25], segment: { label: 'Three' }, token: 'w3' });
    await writeRect(page, { segmentationId: id, segmentValue: 4, plane: { axis: 2, index: 77 }, rect: [40, 5, 60, 25], segment: { label: 'Four' }, token: 'w4' });
    expect(await segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2, 3, 4], bridge: [1, 2, 3, 4] });
    await page.waitForTimeout(1_500);
    await frame.evaluate((x) => (window as any).services.segmentationService.removeSegment(x, 3), id);
    await page.waitForTimeout(500);
    await frame.evaluate((x) => (window as any).services.segmentationService.removeSegment(x, 4), id);
    // Gone, and still gone 12 s later, after OHIF's statistics have come and gone.
    for (const wait of [200, 12_000]) {
      await page.waitForTimeout(wait);
      expect(await segmentsNow(page, frame, id), `after ${wait} ms`).toEqual({ ohif: [1, 2], bridge: [1, 2] });
    }
    const bridgeEvents = (await eventsOf(page, 'segmentations-changed')).filter((e) => e.source === 'bridge').map((e) => e.token);
    expect(bridgeEvents).toEqual(['w3', 'w4']);

    // The other direction: OHIF writes back a copy of the segment list taken before a write (as its statistics do,
    // seconds later on this CT). The segment the write added leaves the list while its voxels stay; the bridge puts it back.
    await frame.evaluate((x) => ((window as any).__copy = JSON.parse(JSON.stringify((window as any).services.segmentationService.getSegmentation(x).segments))), id);
    await collectEvents(page);
    await writeRect(page, { segmentationId: id, segmentValue: 5, plane: { axis: 2, index: 77 }, rect: [80, 5, 100, 25], segment: { label: 'Five', color: '#00ff80' }, token: 'w5' });
    const writtenBack = await frame.evaluate((x) => {
      const w = window as any;
      const update = w.cornerstoneTools?.segmentation?.updateSegmentations;
      if (typeof update !== 'function') return false;
      update([{ segmentationId: x, payload: { segments: w.__copy } }]);
      return true;
    }, id);
    expect(writtenBack).toBe(true);
    await expect.poll(() => segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2, 5], bridge: [1, 2, 5] });
    await page.waitForTimeout(3_000);
    expect(await segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2, 5], bridge: [1, 2, 5] });
    expect(await frame.evaluate((x) => (window as any).services.segmentationService.getSegmentation(x).segments['5'].label, id)).toBe('Five');
    expect((await eventsOf(page, 'segmentations-changed')).filter((e) => e.source === 'bridge').map((e) => e.token)).toEqual(['w5', 'w5']);
  });

  test('undoing a write that re-added a value the person deleted removes the segment again; it stays deleted (#186)', async ({ page }) => {
    test.setTimeout(400_000);
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    const id = await emptyHand(page);
    await page.waitForTimeout(4_000);
    await writeRect(page, { segmentationId: id, segmentValue: 3, plane: { axis: 2, index: 77 }, rect: [5, 5, 25, 25], segment: { label: 'Three' }, token: 'w3' });
    await writeRect(page, { segmentationId: id, segmentValue: 4, plane: { axis: 2, index: 77 }, rect: [40, 5, 55, 20], segment: { label: 'Four' }, token: 'w4' });
    await page.waitForTimeout(1_500);
    // The second deletion: OHIF 3.13.18 leaves segment 4's 225 voxels behind.
    await frame.evaluate((x) => (window as any).services.segmentationService.removeSegment(x, 3), id);
    await page.waitForTimeout(500);
    await frame.evaluate((x) => (window as any).services.segmentationService.removeSegment(x, 4), id);
    await page.waitForTimeout(1_000);
    expect(await segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2], bridge: [1, 2] });
    const held = (v: number) =>
      page.evaluate(
        async ({ x, v }) => ((await (window as any).__bridge.readSegmentationPlane({ segmentationId: x, segmentValue: v, plane: { axis: 2, index: 77 } })) as Uint8Array).reduce((n, b) => n + b, 0),
        { x: id, v }
      );
    const left = await held(4);
    const run = (command: 'undo' | 'redo') => frame.evaluate((c) => (window as any).commandsManager.runCommand(c), command);
    // A tool adds value 4 again somewhere else; undo of that write.
    const r = await writeRect(page, { segmentationId: id, segmentValue: 4, plane: { axis: 2, index: 77 }, rect: [100, 100, 110, 110], segment: { label: 'Again' }, token: 'again' });
    expect(r).toMatchObject({ addedSegment: true, undoable: true });
    expect(await held(4)).toBe(100);
    expect(await segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2, 4], bridge: [1, 2, 4] });
    const deletedByPerson = () => frame.evaluate((x) => !!(window as any).__tamiasRemovedSegments?.get(x)?.has(4), id);
    expect(await deletedByPerson()).toBe(false);
    await run('undo');
    // The voxels are as before the write (exact), the segment is gone again, and it stays gone: the person's deletion again.
    await expect.poll(() => held(4)).toBe(left);
    expect(await deletedByPerson()).toBe(true);
    for (const wait of [200, 8_000]) {
      await page.waitForTimeout(wait);
      expect(await segmentsNow(page, frame, id), `after ${wait} ms`).toEqual({ ohif: [1, 2], bridge: [1, 2] });
    }
    // Redo makes the write again: the new segment with only what the write put.
    await run('redo');
    await expect.poll(() => segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2, 4], bridge: [1, 2, 4] });
    expect(await held(4)).toBe(100);
    // Made again, it is no deletion of the person's: OHIF dropping it from the list now is put right, as for any write.
    expect(await deletedByPerson()).toBe(false);
    // And undo once more removes it again.
    await run('undo');
    await expect.poll(() => segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2], bridge: [1, 2] });
    expect(await held(4)).toBe(left);
    expect(await deletedByPerson()).toBe(true);
  });

  test("a write during a person's brush stroke waits for mouse-up; undoing everything gives back the start exactly; undo takes out a segment a write added", async ({ page }) => {
    const frame = await openCtWithBridge(page);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.evaluate(() => (window as any).__bridge.goToSlice(77));
    const id = await emptyHand(page);
    await page.waitForTimeout(3_000);
    expect(await useBrush(frame, id, 1)).toBeTruthy();
    const history = () => frame.evaluate(() => (window as any).cornerstone.utilities.HistoryMemo.DefaultHistoryMemo.undoAvailable as number);
    const run = (command: 'undo' | 'redo') => frame.evaluate((c) => (window as any).commandsManager.runCommand(c), command);
    const h0 = await history();
    const s0 = await snapLabels(page, id);
    // Mouse down, paint A; a tool writes B across the stroke's rows (replace) while the mouse is still down; the stroke goes on.
    let pendingAtMouseUp: unknown = 'not asked';
    await strokeAcross(page, frame, [[0.4, 0.5], [0.46, 0.5], [0.55, 0.5]], async () => {
      await page.evaluate(
        ({ segId, nx, ny }) => {
          const w = window as any;
          const mask = new Uint8Array(nx * ny);
          for (let y = 100; y < 140; y++) for (let x = 0; x < nx; x++) mask[x + nx * y] = 1;
          w.__mid = { state: 'pending' };
          w.__bridge.writePlaneIntoSegmentation({ segmentationId: segId, segmentValue: 2, plane: { axis: 2, index: 77 }, mask, mode: 'replace', token: 'mid' }).then(
            (r: unknown) => (w.__mid = { state: 'done', r }),
            (e: Error) => (w.__mid = { state: 'failed', message: e.message })
          );
        },
        { segId: id, nx: NX, ny: NY }
      );
      await page.waitForTimeout(600);
      pendingAtMouseUp = await page.evaluate(() => (window as any).__mid.state);
    });
    // The write waited for the stroke, then landed after it on the history.
    expect(pendingAtMouseUp).toBe('pending');
    await expect.poll(() => page.evaluate(() => (window as any).__mid.state)).toBe('done');
    expect(await page.evaluate(() => (window as any).__mid.r)).toMatchObject({ undoable: true, token: 'mid' });
    await page.waitForTimeout(800);
    const s1 = await snapLabels(page, id);
    expect(await labelsDiffer(page, s0, s1)).toBeGreaterThan(1_000);
    expect(await history()).toBe(h0 + 2);
    // Undo both: exactly the start, not a voxel left. Redo both: exactly the end.
    await run('undo');
    await run('undo');
    await expect.poll(async () => labelsDiffer(page, s0, await snapLabels(page, id))).toBe(0);
    await run('redo');
    await run('redo');
    await expect.poll(async () => labelsDiffer(page, s1, await snapLabels(page, id))).toBe(0);

    // A write that adds a segment: undo takes the segment out of the list again (nothing exported for it), redo puts it back.
    await writeRect(page, { segmentationId: id, segmentValue: 7, plane: { axis: 2, index: 30 }, rect: [10, 10, 50, 50], segment: { label: 'Tool lesion' }, origin: 'semiautomatic', algorithm: { name: 'Tool', version: '1' } });
    expect(await segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2, 7], bridge: [1, 2, 7] });
    await run('undo');
    await expect.poll(() => segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2], bridge: [1, 2] });
    await page.waitForTimeout(3_000);
    expect(await segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2], bridge: [1, 2] });
    await run('redo');
    await expect.poll(() => segmentsNow(page, frame, id)).toEqual({ ohif: [1, 2, 7], bridge: [1, 2, 7] });
    expect(await frame.evaluate((x) => (window as any).services.segmentationService.getSegmentation(x).segments['7'].label, id)).toBe('Tool lesion');
    expect(errors).toEqual([]);
  });
});
