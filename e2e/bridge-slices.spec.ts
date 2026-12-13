import { expect, test, type Frame, type Page } from '@playwright/test';
import { build } from 'vite';
import { dropFiles, example, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';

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
      const before = (await b.readSegmentation(input.segmentationId)).labels as Uint8Array;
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
      const after = (await b.readSegmentation(input.segmentationId)).labels as Uint8Array;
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
    expect(timed.target).toEqual({ index: 10, axis: 2, clamped: false });
    expect(timed.shown).toBe(10);
    expect(timed.ms).toBeLessThan(2_000);
    expect(await b('b.getViewPlane()')).toMatchObject({ axis: 2, index: 10 });
    expect(await b('b.goToSlice(999)')).toEqual({ index: NZ - 1, axis: 2, clamped: true });
    expect(await b('b.getCurrentSliceIndex()')).toBe(NZ - 1);
    expect(await b('b.goToSlice(-4)')).toEqual({ index: 0, axis: 2, clamped: true });
    expect(await b('b.getCurrentSliceIndex()')).toBe(0);

    // Criterion 2: slice-changed, once per change.
    await b('b.goToSlice(20)');
    await collectEvents(page);
    const box = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => b<number>('b.getCurrentSliceIndex()')).toBe(21);
    await expect.poll(() => eventsOf(page, 'slice-changed')).toEqual([{ type: 'slice-changed', index: 21, axis: 2 }]);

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
    expect(shown.result).toEqual({ segmentationId: id, changedVoxels: 50 * 20, addedSegment: false });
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
    expect(added.result).toEqual({ segmentationId: id, changedVoxels: 50 * 20, addedSegment: true });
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

  test('a tool plane is semi-automatic until hand-edited; removing a segmentation tells listeners once', async ({ page }) => {
    const frame = await openCtWithBridge(page);
    await page.evaluate(() => (window as any).__bridge.goToSlice(25));
    const id = await writeTwoLabels(page);
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(2_000);

    // Criterion 6: provenance of a plane a tool wrote.
    const origins = () =>
      page.evaluate(async (segId) => Object.fromEntries(await (window as any).__bridge.segmentOrigins(segId)), id) as Promise<
        Record<string, { type: string; algorithm?: { name: string }; edited?: boolean }>
      >;
    expect(await origins()).toEqual({});
    await writeAndCompare(page, {
      segmentationId: id,
      segmentValue: 1,
      index: 25,
      rect: [30, 40, 80, 60],
      mode: 'fill-empty-and-same',
      more: { origin: 'semiautomatic', algorithm: { name: 'Click segmentation', version: '1' } },
    });
    let now = await origins();
    expect(now['1']).toEqual({ type: 'SEMIAUTOMATIC', algorithm: { name: 'Click segmentation', version: '1', type: 'SEMIAUTOMATIC' } });
    // The spleen was drawn by hand: nothing recorded, the viewer's MANUAL stands.
    expect(now['2']).toBeUndefined();
    // A hand edit of the liver, as the viewer's brush makes it: voxels change, then the viewer announces it.
    await frame.evaluate(
      ({ segId, nx }) => {
        const w = window as any;
        const lm = w.services.segmentationService.getSegmentation(segId).representationData.Labelmap;
        const data = w.cornerstone.cache.getImage(lm.imageIds[25]).voxelManager.getScalarData();
        for (let x = 20; x < 30; x++) data[x + nx * 80] = 1;
        w.cornerstoneTools.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(segId);
      },
      { segId: id, nx: NX }
    );
    now = await origins();
    expect(now['1']).toMatchObject({ type: 'SEMIAUTOMATIC', edited: true });
    expect(now['2']).toBeUndefined();

    // Criterion 5: a scratch layer is listed as one, and removing it tells listeners once.
    const scratch = await page.evaluate(
      ({ dims }) =>
        (window as any).__bridge.writeLabelmap({ labels: new Uint8Array(dims[0]! * dims[1]! * dims[2]!), dims, name: 'Scratch layer', segments: [{ index: 1, label: 'Scratch mask' }], scratch: true }),
      { dims: [NX, NY, NZ] }
    );
    const list = () => page.evaluate(() => (window as any).__bridge.listSegmentations() as Array<{ segmentationId: string; scratch?: boolean }>);
    expect((await list()).map((x) => [x.segmentationId, x.scratch ?? false])).toEqual([
      [id, false],
      [scratch, true],
    ]);
    await writeAndCompare(page, { segmentationId: scratch, segmentValue: 1, index: 25, rect: [0, 80, NX, NY], mode: 'replace' });
    await expect(frame.getByText('Scratch layer').first()).toBeVisible();
    const inkWithScratch = await labelInk(frame);
    // The viewer announces new statistics about a second after a write; let that pass first.
    await page.waitForTimeout(2_500);
    await collectEvents(page);
    const cached = (ids: string[]) => frame.evaluate((list) => list.filter((i) => !!(window as any).cornerstone.cache.getImage(i)).length, ids);
    const scratchImages = await frame.evaluate(
      (segId) => [...((window as any).services.segmentationService.getSegmentation(segId).representationData.Labelmap.imageIds as string[])],
      scratch
    );
    expect(await cached(scratchImages)).toBe(NZ);
    expect(await page.evaluate((segId) => (window as any).__bridge.removeSegmentation(segId), scratch)).toBe(true);
    expect((await list()).map((x) => x.segmentationId)).toEqual([id]);
    await expect.poll(() => labelInk(frame)).toBeLessThan(inkWithScratch);
    await expect(frame.getByText('Scratch layer')).toHaveCount(0);
    await page.waitForTimeout(2_000);
    expect(await eventsOf(page, 'segmentations-changed')).toHaveLength(1);
    expect(await cached(scratchImages)).toBe(0);
    // Already gone: false, and nobody is told again.
    expect(await page.evaluate((segId) => (window as any).__bridge.removeSegmentation(segId), scratch)).toBe(false);
    expect(await eventsOf(page, 'segmentations-changed')).toHaveLength(1);
    // The other segmentation is untouched and still writable.
    const again = await writeAndCompare(page, { segmentationId: id, segmentValue: 2, index: 27, rect: [0, 0, 10, 10], mode: 'fill-empty-and-same' });
    expect(again).toMatchObject({ wrongOnPlane: 0, changedElsewhere: 0 });
    expect(again.result.changedVoxels).toBe(100);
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
      await frame.evaluate((v) => (window as any).services.viewportGridService.setActiveViewportId(v), viewportId);
      // Two moves, each given time to be drawn: moves made within one frame are drawn, and reported, as one change.
      const lastMine = async () => (await eventsOf(page, 'slice-changed')).filter((e) => e.axis === axis).slice(-1)[0];
      const first = await page.evaluate(async () => {
        const b = (window as any).__bridge;
        return { target: await b.goToSlice(5), plane: await b.getViewPlane() };
      });
      expect(first.target, viewportId).toEqual({ index: 5, axis, clamped: false });
      expect(first.plane, viewportId).toMatchObject({ axis, index: 5 });
      await expect.poll(lastMine, { message: viewportId }).toEqual({ type: 'slice-changed', index: 5, axis });
      const end = await page.evaluate(async () => {
        const b = (window as any).__bridge;
        return { target: await b.goToSlice(9_999), plane: await b.getViewPlane() };
      });
      expect(end.target, viewportId).toEqual({ index: count - 1, axis, clamped: true });
      expect(end.plane, viewportId).toMatchObject({ axis, index: count - 1 });
      await expect.poll(lastMine, { message: viewportId }).toEqual({ type: 'slice-changed', index: count - 1, axis });
      await page.waitForTimeout(300);
      // The last two changes this viewport reported: slice 5, then the far end, once each.
      const mine = (await eventsOf(page, 'slice-changed')).filter((e) => e.axis === axis);
      expect(mine.slice(-2), viewportId).toEqual([
        { type: 'slice-changed', index: 5, axis },
        { type: 'slice-changed', index: count - 1, axis },
      ]);
    }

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
    expect(coronal).toEqual({ result: { segmentationId: id, changedVoxels: NX * NZ, addedSegment: false }, wrongOnPlane: 0, changedElsewhere: 0 });
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(inkBefore);

    // A length drawn on the sagittal view is listed on the plane of the series grid it was drawn on.
    // This CT's sagittal viewport counts the other way round, so the viewer's own number differs.
    await frame.evaluate(() => (window as any).services.viewportGridService.setActiveViewportId('mpr-sagittal'));
    await page.evaluate(() => (window as any).__bridge.goToSlice(60));
    await page.waitForTimeout(500);
    await drawWith(page, frame, 'Length', '[data-viewport-uid="mpr-sagittal"]', [0.4, 0.4], [0.6, 0.55]);
    await expect.poll(() => page.evaluate(() => (window as any).__bridge.listMeasurements().length)).toBe(1);
    const [sagittal] = await page.evaluate(() => (window as any).__bridge.listMeasurements());
    expect(sagittal).toMatchObject({ toolName: 'Length', sliceIndex: 60, plane: 'sagittal' });
    expect(sagittal.text).toMatch(/^\d+(\.\d+)? mm$/);
    expect(sagittal.values).toEqual([{ name: 'Length', value: expect.any(Number), unit: 'mm' }]);
    expect(await frame.evaluate(() => (window as any).services.cornerstoneViewportService.getCornerstoneViewport('mpr-sagittal').getCurrentImageIdIndex())).toBe(NX - 1 - 60);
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
    expect(length).toMatchObject({ toolName: 'Length', sliceIndex: 40, plane: 'axial' });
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
    expect(await page.evaluate(() => (window as any).__bridge.goToSlice(12))).toEqual({ index: 12, axis: 2, clamped: false });
    const fresh = await writeTwoLabels(page);
    expect(fresh).not.toBe(old);
    const write = await writeAndCompare(page, { segmentationId: fresh, segmentValue: 2, index: 12, rect: [10, 10, 30, 30], mode: 'fill-empty-and-same' });
    expect(write.result).toEqual({ segmentationId: fresh, changedVoxels: 400, addedSegment: false });
    expect(write).toMatchObject({ wrongOnPlane: 0, changedElsewhere: 0 });
    await expect.poll(() => labelInk(frame)).toBeGreaterThan(1_000);
    // The study strip still shows the study: the open, and its draw check, finished normally.
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
  });
});
