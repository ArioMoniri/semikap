import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * Radiology SAM end to end with the real SAM 2.1 Tiny checkpoint (downloaded from
 * huggingface.co, so it only runs with E2E_SAM=1): CT_AVM in OHIF, encode the displayed
 * slice, a Probe from OHIF's Measurement tools as the point prompt, accept the mask, and
 * check the segment OHIF shows against the bright structure under the Probe.
 */

/** The colour of "Vessels", the first label of the Brain AVM example list, as RGB. */
const VESSELS_RGB = (() => {
  const json = JSON.parse(readFileSync('examples/label-schemas/brain-avm-ct-angiography.json', 'utf8')) as { labels: Array<{ name: string; color: string }> };
  const hex = json.labels.find((l) => l.name === 'Vessels')!.color;
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
})();

/** A bright structure on the displayed slice and where to click it. */
interface Target {
  imageId: string;
  cols: number;
  rows: number;
  /** Pixel (col, row) the Probe goes on: the component pixel farthest from its edge. */
  pixel: [number, number];
  /** That pixel in CSS px, relative to the OHIF iframe. */
  client: [number, number];
  /** Pixel indices (row * cols + col) of the component, 8-connected, above `threshold`. */
  component: number[];
  threshold: number;
  /** Pixel spacing (row, column) in mm. */
  spacing: [number, number];
  /** Corners of a box 3 px around the component, in CSS px relative to the OHIF iframe. */
  box: [[number, number], [number, number]];
}

/**
 * Pick a bright 8-connected component on the active viewport's slice
 * (threshold: 40 % of the slice maximum), the largest (rank 0) or the one
 * after it (rank 1), and its most interior pixel.
 */
async function displayedSliceTarget(frame: Frame, rank = 0): Promise<Target> {
  return frame.evaluate(async (rank) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const cs = w.cornerstone;
    const viewportId = w.services.viewportGridService.getActiveViewportId();
    const vp = cs.getEnabledElementByViewportId(viewportId).viewport;
    const imageId: string = vp.getCurrentImageId();
    const img = cs.cache.getImage(imageId) ?? (await cs.imageLoader.loadAndCacheImage(imageId));
    const px: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
    const cols: number = img.columns;
    const rows: number = img.rows;
    let max = 0;
    for (let i = 0; i < px.length; i++) max = Math.max(max, px[i]!);
    const threshold = 0.4 * max;
    const label = new Int32Array(cols * rows);
    const comps: number[][] = [];
    for (let s = 0; s < px.length; s++) {
      if (label[s] || px[s]! <= threshold) continue;
      const comp: number[] = [s];
      label[s] = 1;
      for (let q = 0; q < comp.length; q++) {
        const c = comp[q]! % cols;
        const r = Math.floor(comp[q]! / cols);
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            const cc = c + dc;
            const rr = r + dr;
            if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
            const n = rr * cols + cc;
            if (!label[n] && px[n]! > threshold) {
              label[n] = 1;
              comp.push(n);
            }
          }
      }
      comps.push(comp);
    }
    comps.sort((a, b) => b.length - a.length);
    const best = comps[rank] ?? [];
    // Most interior pixel: largest distance to a pixel outside the component.
    const inComp = new Set(best);
    const outside: number[] = [];
    for (const p of best) {
      const c = p % cols;
      const r = Math.floor(p / cols);
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const n = (r + dr) * cols + (c + dc);
        if (!inComp.has(n)) outside.push(n);
      }
    }
    let pick = best[0]!;
    let pickDist = -1;
    for (const p of best) {
      let d = Infinity;
      for (const o of outside) d = Math.min(d, (p % cols - (o % cols)) ** 2 + (Math.floor(p / cols) - Math.floor(o / cols)) ** 2);
      if (d > pickDist) {
        pickDist = d;
        pick = p;
      }
    }
    const pixel: [number, number] = [pick % cols, Math.floor(pick / cols)];
    const world = cs.utilities.imageToWorldCoords(imageId, pixel);
    const canvas: [number, number] = vp.worldToCanvas(world);
    const rect = (vp.canvas as HTMLCanvasElement).getBoundingClientRect();
    const plane = cs.metaData.get('imagePlaneModule', imageId);
    const toClient = (c: number, r: number): [number, number] => {
      const xy: [number, number] = vp.worldToCanvas(cs.utilities.imageToWorldCoords(imageId, [c, r]));
      return [rect.left + xy[0], rect.top + xy[1]];
    };
    const cs0 = best.map((p) => p % cols);
    const rs0 = best.map((p) => Math.floor(p / cols));
    const box: [[number, number], [number, number]] = [
      toClient(Math.min(...cs0) - 3, Math.min(...rs0) - 3),
      toClient(Math.max(...cs0) + 3, Math.max(...rs0) + 3),
    ];
    return {
      imageId,
      cols,
      rows,
      pixel,
      client: [rect.left + canvas[0], rect.top + canvas[1]],
      component: best,
      threshold,
      spacing: [plane.rowPixelSpacing ?? 1, plane.columnPixelSpacing ?? 1],
      box,
    };
  }, rank);
}

/**
 * The SAM segment's labelmap on the target's slice, compared with the image under it:
 *  - `coreRecall`: share of the probed component (40 % of the slice maximum) inside the mask;
 *  - `brightShare`: share of the mask above 10 % of the maximum (on the vessel, not air);
 *  - `iou`: best IoU with the 8-connected region around the probed pixel over thresholds
 *    from 5 % to 60 % of the maximum. SAM separates a vessel from the branches it touches,
 *    which no single threshold does, so this one is reported with a looser bound.
 */
async function samSegmentOnSlice(frame: Frame, target: Target, value: number) {
  return frame.evaluate(async ({ imageId, cols, rows, pixel, component, value }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const cs = w.cornerstone;
    const seg = w.services.segmentationService
      .getSegmentations()
      .find((s: { label?: string }) => s.label === 'SAM annotation');
    if (!seg) return null;
    const lm = seg.representationData.Labelmap;
    const idx = lm.referencedImageIds.indexOf(imageId);
    if (idx < 0) return null;
    const scalars = (im: { voxelManager?: { getScalarData(): ArrayLike<number> }; getPixelData(): ArrayLike<number> }) =>
      im.voxelManager ? im.voxelManager.getScalarData() : im.getPixelData();
    const all = scalars(cs.cache.getImage(lm.imageIds[idx]));
    const lab = Array.from(all, (v) => (v === value ? 1 : 0));
    const px = scalars(cs.cache.getImage(imageId) ?? (await cs.imageLoader.loadAndCacheImage(imageId)));
    let max = 0;
    for (let i = 0; i < px.length; i++) max = Math.max(max, px[i]!);
    let area = 0;
    let bright = 0;
    for (let i = 0; i < lab.length; i++) {
      if (!lab[i]) continue;
      area++;
      if (px[i]! > 0.1 * max) bright++;
    }
    let core = 0;
    for (const p of component) if (lab[p]) core++;
    const seed = pixel[1] * cols + pixel[0];
    let iou = 0;
    let iouThreshold = 0;
    let region = 0;
    for (let f = 0.05; f < 0.601; f += 0.05) {
      const t = f * max;
      if (px[seed]! <= t) break;
      const seen = new Uint8Array(px.length);
      const comp = [seed];
      seen[seed] = 1;
      let inter = 0;
      for (let q = 0; q < comp.length; q++) {
        const p = comp[q]!;
        if (lab[p]) inter++;
        const c = p % cols;
        const r = Math.floor(p / cols);
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            const cc = c + dc;
            const rr = r + dr;
            if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
            const n = rr * cols + cc;
            if (!seen[n] && px[n]! > t) {
              seen[n] = 1;
              comp.push(n);
            }
          }
      }
      const v = inter / (area + comp.length - inter);
      if (v > iou) {
        iou = v;
        iouThreshold = f;
        region = comp.length;
      }
    }
    // Labelled pixels on other slices (the mask belongs to one slice).
    let elsewhere = 0;
    for (let k = 0; k < lm.imageIds.length; k++) {
      const other = k === idx ? null : cs.cache.getImage(lm.imageIds[k]);
      if (!other) continue;
      const d = scalars(other);
      for (let i = 0; i < d.length; i++) if (d[i] === value) elsewhere++;
    }
    const vpId = w.services.viewportGridService.getActiveViewportId();
    const color =
      typeof w.services.segmentationService.getSegmentColor === 'function'
        ? (w.services.segmentationService.getSegmentColor(vpId, seg.segmentationId, value) as number[] | undefined)
        : undefined;
    return {
      label: seg.label as string,
      segmentLabel: (seg.segments?.[value]?.label ?? null) as string | null,
      segmentColor: color ? color.slice(0, 3) : null,
      area,
      containsProbe: !!lab[seed],
      coreRecall: core / component.length,
      brightShare: bright / area,
      iou,
      iouThreshold,
      region,
      elsewhere,
    };
  }, { ...target, value });
}

async function probeCount(frame: Frame): Promise<number> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const all = (window as any).cornerstoneTools.annotation.state.getAllAnnotations() as Array<{ metadata: { toolName: string } }>;
    return all.filter((a) => a.metadata.toolName === 'Probe').length;
  });
}

async function placeProbe(page: Page, frame: Frame, target: Target): Promise<void> {
  await frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName: 'Probe' });
  });
  const iframe = await page.locator('iframe[title="OHIF viewer"]').boundingBox();
  await page.mouse.click(iframe!.x + target.client[0], iframe!.y + target.client[1]);
  await expect.poll(() => probeCount(frame)).toBe(1);
}

/** Add a bundled example label list in Library › Label lists; the first one added is used for scoring and for new segments. */
async function addExampleList(page: Page, name: string): Promise<void> {
  await page.goto('/#/library/labels');
  const region = page.getByRole('region', { name: 'Label lists' });
  const table = page.getByRole('table', { name: 'Label lists' });
  await expect(region.getByText('No label lists yet').or(table)).toBeVisible();
  if (await table.isVisible()) {
    await region.getByRole('button', { name: 'Add label list' }).click();
    await page.getByRole('dialog', { name: 'Add a label list' }).getByRole('button', { name, exact: true }).click();
  } else {
    await region.getByRole('button', { name, exact: true }).click();
  }
  await expect(table.getByRole('button', { name, exact: true })).toBeVisible();
}

test.describe('Annotate: the label list in Review › Segment (#94)', () => {
  test('?annotate=1 asks for a label list, then focuses the chooser once there is one', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/#/review/radiology/segment?annotate=1');
    const segment = page.getByRole('main', { name: 'Radiology' });
    await expect(segment.getByText('Choose a label list, or add an example list')).toBeVisible();
    await expect(segment.getByRole('link', { name: 'add an example list' })).toBeFocused();
    await segment.getByRole('link', { name: 'add an example list' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Label lists' })).toBeVisible();

    await addExampleList(page, 'Brain AVM (CT angiography)');
    await addExampleList(page, 'Lung nodules (CT)');
    await page.goto('/#/home');
    await page.getByRole('list', { name: 'Tasks' }).getByRole('button', { name: 'Annotate', exact: true }).click();
    await expect(page).toHaveURL(/#\/review\/radiology\/segment$/);
    const chooser = segment.getByLabel('Label list');
    await expect(chooser).toBeFocused();
    await expect(chooser.locator('option:checked')).toHaveText('Brain AVM (CT angiography)');
    await expect(segment.getByText('Choose a label list, or add an example list')).toHaveCount(0);

    // Choosing another list names new segments only: scoring keeps the list chosen in Library.
    await expect(segment.getByText('Only affects new segments. Scores use the list chosen in Library.')).toBeVisible();
    await chooser.selectOption({ label: 'Lung nodules (CT)' });
    await segment.getByRole('link', { name: 'Manage in Library' }).click();
    const table = page.getByRole('table', { name: 'Label lists' });
    await expect(table.getByRole('row', { name: /Lung nodules/ })).toContainText('Review');
    await expect(table.getByRole('row', { name: /Lung nodules/ })).not.toContainText('Evaluate');
    await expect(table.getByRole('row', { name: /Brain AVM/ })).toContainText('Evaluate');
    await expect(table.getByRole('row', { name: /Brain AVM/ })).not.toContainText('Review');
    expect(errors).toEqual([]);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The segmentations OHIF holds, with their segments (scratch ones included: the preview is "Preview (not saved)"). */
async function segmentations(frame: Frame): Promise<Array<{ id: string; label: string; segments: Record<string, string> }>> {
  return frame.evaluate(() =>
    ((window as any).services.segmentationService.getSegmentations() as any[]).map((s) => ({
      id: s.segmentationId,
      label: s.label ?? '',
      segments: Object.fromEntries(Object.entries(s.segments ?? {}).filter(([, v]) => !!v).map(([k, v]) => [k, (v as any).label ?? ''])),
    }))
  );
}

/** Voxels of each label value of a segmentation, by slice index (only slices that hold any). */
async function voxelsBySlice(frame: Frame, label: string): Promise<Record<number, Record<number, number>>> {
  return frame.evaluate((label) => {
    const w = window as any;
    const seg = w.services.segmentationService.getSegmentations().find((s: any) => s.label === label);
    const out: Record<number, Record<number, number>> = {};
    if (!seg) return out;
    const lm = seg.representationData.Labelmap;
    lm.imageIds.forEach((id: string, k: number) => {
      const img = w.cornerstone.cache.getImage(id);
      if (!img) return;
      const d: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
      for (let i = 0; i < d.length; i++) {
        const v = d[i]!;
        if (!v) continue;
        out[k] ??= {};
        out[k]![v] = (out[k]![v] ?? 0) + 1;
      }
    });
    return out;
  }, label);
}

/** The pixels (row by row) that hold a label on one slice of a segmentation, by its name. */
async function pixelsOnSlice(frame: Frame, label: string, slice: number): Promise<number[]> {
  return frame.evaluate(
    ({ label, slice }) => {
      const w = window as any;
      const seg = w.services.segmentationService.getSegmentations().find((s: any) => s.label === label);
      if (!seg) return [];
      const img = w.cornerstone.cache.getImage(seg.representationData.Labelmap.imageIds[slice]);
      if (!img) return [];
      const d: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
      const out: number[] = [];
      for (let i = 0; i < d.length; i++) if (d[i]) out.push(i);
      return out;
    },
    { label, slice }
  );
}

const total = (m: Record<number, Record<number, number>>, value?: number) =>
  Object.values(m).reduce((sum, per) => sum + Object.entries(per).reduce((t, [v, n]) => t + (value === undefined || Number(v) === value ? n : 0), 0), 0);

async function annotationsOf(frame: Frame, tool: string): Promise<string[]> {
  return frame.evaluate((tool) => {
    const all = (window as any).cornerstoneTools.annotation.state.getAllAnnotations() as Array<{ annotationUID: string; metadata: { toolName: string } }>;
    return all.filter((a) => a.metadata.toolName === tool).map((a) => a.annotationUID);
  }, tool);
}

/** Drag a Rectangle ROI over `target`'s box. */
async function drawBox(page: Page, frame: Frame, target: Target): Promise<void> {
  await frame.evaluate(() => (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName: 'RectangleROI' }));
  const iframe = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
  const [[x0, y0], [x1, y1]] = target.box;
  await page.mouse.move(iframe.x + x0, iframe.y + y0);
  await page.mouse.down();
  await page.mouse.move(iframe.x + (x0 + x1) / 2, iframe.y + (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(iframe.x + x1, iframe.y + y1, { steps: 4 });
  await page.mouse.up();
}

/** Move the active viewport by `by` slices. */
async function moveSlices(frame: Frame, by: number): Promise<void> {
  await frame.evaluate(async (by) => {
    const w = window as any;
    const id = w.services.viewportGridService.getActiveViewportId();
    const vp = w.cornerstone.getEnabledElementByViewportId(id).viewport;
    await w.cornerstone.utilities.jumpToSlice(vp.element, { imageIndex: vp.getCurrentImageIdIndex() + by });
  }, by);
}

/**
 * Elements of the Segment step that stick out of it when it is `width` px
 * wide (screen-reader-only text and select options left out).
 */
async function overflowAt(page: Page, width: number): Promise<string[]> {
  return page.locator('#rad-panel-segment').evaluate((panel: HTMLElement, width) => {
    const old = panel.style.cssText;
    panel.style.width = `${width}px`;
    panel.style.maxWidth = `${width}px`;
    const box = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const el of Array.from(panel.querySelectorAll<HTMLElement>('*'))) {
      if (el.closest('.sr-only, option, select > *')) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > box.right + 0.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(r.right - box.right)} px`);
    }
    if (panel.scrollWidth > panel.clientWidth + 1) out.push(`panel scrolls ${panel.scrollWidth - panel.clientWidth} px`);
    panel.style.cssText = old;
    return out;
  }, width);
}

async function expectNoOverflow(page: Page): Promise<void> {
  for (const width of [280, 300, 360]) expect(await overflowAt(page, width), `Segment step at ${width} px`).toEqual([]);
}

/** Load SAM 2.1 Tiny (downloaded from Hugging Face into this browser's storage) and start on the slice shown. */
async function loadAndStart(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Segment' }).click();
  await page.getByRole('button', { name: /SAM 2\.1 Tiny/ }).click();
  const start = page.getByRole('button', { name: 'Start on this slice' });
  await expect(start).toBeEnabled({ timeout: 480_000 });
  await start.click();
  await expect(page.getByText(/^Axial slice \d+\./)).toBeVisible({ timeout: 180_000 });
}

const PREVIEW = 'Preview (not saved)';

/** Keep, once the preview matches the prompts (Keep waits while it is being worked out). */
async function keep(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Keep', exact: true });
  await expect(button).toBeEnabled({ timeout: 60_000 });
  await button.click();
}

/** True when the preview holds the target's probe pixel. */
async function previewHolds(frame: Frame, target: Target): Promise<boolean> {
  return frame.evaluate(({ imageId, pixel, cols }) => {
    const w = window as any;
    const seg = w.services.segmentationService.getSegmentations().find((s: any) => s.label === 'Preview (not saved)');
    if (!seg) return false;
    const lm = seg.representationData.Labelmap;
    const img = w.cornerstone.cache.getImage(lm.imageIds[lm.referencedImageIds.indexOf(imageId)]);
    const d: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
    return !!d[pixel[1] * cols + pixel[0]];
  }, target);
}

test.describe('radiology SAM with the real SAM 2.1 Tiny checkpoint', () => {
  test.skip(!process.env.E2E_SAM, 'set E2E_SAM=1 (network access to huggingface.co) to run');
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  if (proxy) test.use({ proxy: { server: proxy, bypass: '127.0.0.1,localhost' } });

  test('a Probe on the displayed CT_AVM slice shows a live preview, and Keep makes it a segment in OHIF (#127)', async ({ page }) => {
    test.setTimeout(600_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    // New segments take the chosen label's name and colour from the list chosen in Segment.
    await addExampleList(page, 'Brain AVM (CT angiography)');
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await loadAndStart(page);

    // Point prompt: a Probe from OHIF's Measurement tools on the structure. No button: the preview follows.
    const target = await displayedSliceTarget(frame);
    expect(target.component.length).toBeGreaterThan(30);
    await placeProbe(page, frame, target);
    await expect(page.getByText('Prompts (1)')).toBeVisible({ timeout: 10_000 });
    await expect.poll(async () => (await segmentations(frame)).filter((s) => s.label === PREVIEW).length, { timeout: 30_000 }).toBe(1);
    const previewId = (await segmentations(frame)).find((s) => s.label === PREVIEW)!.id;
    // The preview is drawn before Keep, on the started slice only, in a colour not in use (F-05).
    const previewVoxels = await voxelsBySlice(frame, PREVIEW);
    const sliceIndex = Number(Object.keys(previewVoxels)[0]);
    expect(Object.keys(previewVoxels)).toHaveLength(1);
    expect(total(previewVoxels)).toBeGreaterThan(target.component.length / 2);
    // The preview of the probe alone: what Keep must keep once the box is removed again.
    const probeOnly = await pixelsOnSlice(frame, PREVIEW, sliceIndex);
    const previewColour = await frame.evaluate((id) => {
      const w = window as any;
      return (w.services.segmentationService.getSegmentColor(w.services.viewportGridService.getActiveViewportId(), id, 1) as number[]).slice(0, 3);
    }, previewId);
    expect(previewColour).not.toEqual(VESSELS_RGB);
    expect(await previewHolds(frame, target)).toBe(true);
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeVisible();
    const predicted = Number((await page.getByText(/^IoU \d+%$/).textContent())!.match(/\d+/)![0]);

    // A box over the same structure updates the same preview (same id), without a button.
    // (Where the structure is on screen is read again: showing the first segmentation can move the view.)
    await drawBox(page, frame, await displayedSliceTarget(frame));
    await expect(page.getByText('Prompts (2)')).toBeVisible({ timeout: 10_000 });
    // The box is a prompt: its ROI statistics are not drawn over the image (F-36).
    const [boxUid] = await annotationsOf(frame, 'RectangleROI');
    await expect
      .poll(() => frame.evaluate((uid) => (window as any).cornerstoneTools.annotation.config.style.getAnnotationToolStyles(uid)?.textBoxVisibility, boxUid))
      .toBe(false);
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeEnabled({ timeout: 60_000 });
    expect((await segmentations(frame)).filter((s) => s.label === PREVIEW).map((s) => s.id)).toEqual([previewId]);
    expect(await previewHolds(frame, target)).toBe(true);
    // With the box the mask is another one: keeping it after the box is gone would keep the wrong mask.
    await expect.poll(() => pixelsOnSlice(frame, PREVIEW, sliceIndex), { timeout: 60_000 }).not.toEqual(probeOnly);
    await page.getByRole('button', { name: 'Remove prompt 2 from the viewer' }).click();
    // Keep at once: the preview with the box is still on show, so Keep waits for the one of the probe alone.
    await keep(page);
    expect(await annotationsOf(frame, 'RectangleROI')).toEqual([]);
    await expect.poll(async () => (await segmentations(frame)).map((s) => s.label)).toEqual(['SAM annotation']);
    // The prompt is used up: it leaves the viewer, and the list.
    expect(await probeCount(frame)).toBe(0);
    await expect(page.getByText('Prompts (0)')).toBeVisible();
    await expect(page.getByText(/^Kept in Vessels on axial slice \d+\./)).toBeVisible();
    // Kept: the preview of the prompts in the viewer then (the probe alone), voxel for voxel, not the one with the box.
    expect(await pixelsOnSlice(frame, 'SAM annotation', sliceIndex)).toEqual(probeOnly);
    // Undo of this first Keep takes its segment too (no empty "Vessels" left behind); Redo brings both back.
    const panel = page.locator('#rad-panel-segment');
    const annotation = async () => (await segmentations(frame)).find((s) => s.label === 'SAM annotation')?.segments;
    expect(await annotation()).toEqual({ 1: 'Vessels' });
    await panel.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(annotation).toEqual({});
    expect(await pixelsOnSlice(frame, 'SAM annotation', sliceIndex)).toEqual([]);
    await panel.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(annotation).toEqual({ 1: 'Vessels' });
    expect(await pixelsOnSlice(frame, 'SAM annotation', sliceIndex)).toEqual(probeOnly);

    const seg = await samSegmentOnSlice(frame, target, 1);
    expect(seg).not.toBeNull();
    const areaMm2 = seg!.area * target.spacing[0] * target.spacing[1];
    console.log(
      `SAM 2.1 Tiny on CT_AVM slice ${sliceIndex + 1}: probe at pixel (${target.pixel.join(', ')}), ` +
        `mask ${seg!.area} px (${areaMm2.toFixed(1)} mm²), probed component ${target.component.length} px ` +
        `(${(seg!.coreRecall * 100).toFixed(1)} % inside the mask), mask on bright pixels ${(seg!.brightShare * 100).toFixed(1)} %, ` +
        `best IoU ${(seg!.iou * 100).toFixed(1)} % (region of ${seg!.region} px at ${Math.round(seg!.iouThreshold * 100)} % of max), ` +
        `predicted IoU ${predicted} %`
    );
    // The segment covers the probed structure, stays on it, is about its size, and sits
    // on the started slice only. (Measured before #153: 100 %, 92 %, 1.6×, best IoU 74 %.)
    expect(seg!.segmentLabel).toBe('Vessels');
    if (seg!.segmentColor) expect(seg!.segmentColor).toEqual(VESSELS_RGB);
    expect(seg!.containsProbe).toBe(true);
    expect(seg!.coreRecall).toBeGreaterThan(0.95);
    expect(seg!.brightShare).toBeGreaterThan(0.85);
    expect(seg!.area).toBeGreaterThan(target.component.length);
    expect(seg!.area).toBeLessThan(3 * target.component.length);
    expect(seg!.area).toBeLessThan(0.02 * target.cols * target.rows);
    expect(seg!.iou).toBeGreaterThan(0.65);
    expect(seg!.elsewhere).toBe(0);
    expect(predicted).toBeGreaterThan(50);

    // The SAM worker ran on the app's single, self-hosted ONNX Runtime binary.
    const wasm = requests.filter((u) => u.endsWith('.wasm')).map((u) => new URL(u));
    expect(wasm.length).toBeGreaterThan(0);
    for (const u of wasm) {
      expect(u.origin).toBe(new URL(page.url()).origin);
      expect(u.pathname).toMatch(/^\/assets\/ort-wasm-simd-threaded\.asyncify-[\w-]+\.wasm$/);
    }
    expect(requests.filter((u) => /jsdelivr|unpkg|cdnjs/.test(u))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('Clear, Discard, one segmentation with a named segment per structure, keys 1 to 9, overwrite rule, undo and redo (#153, #127)', async ({ page }) => {
    test.setTimeout(600_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await loadAndStart(page);
    const panel = page.locator('#rad-panel-segment');
    expect((await displayedSliceTarget(frame, 0)).component.length).toBeGreaterThan(30);
    expect((await displayedSliceTarget(frame, 1)).component.length).toBeGreaterThan(10);

    // F-09: Clear takes the prompts out of the viewer, so nothing is read again.
    await placeProbe(page, frame, await displayedSliceTarget(frame, 0));
    await expect(page.getByText('Prompts (1)')).toBeVisible({ timeout: 10_000 });
    await expect.poll(async () => (await segmentations(frame)).some((s) => s.label === PREVIEW), { timeout: 30_000 }).toBe(true);
    await panel.getByRole('button', { name: 'Clear' }).click();
    await expect(page.getByText('Prompts (0)')).toBeVisible();
    expect(await probeCount(frame)).toBe(0);
    await expect.poll(async () => (await segmentations(frame)).some((s) => s.label === PREVIEW)).toBe(false);

    // #127 item 6: Discard removes the preview and changes no label voxel.
    await placeProbe(page, frame, await displayedSliceTarget(frame, 0));
    await expect.poll(async () => (await segmentations(frame)).some((s) => s.label === PREVIEW), { timeout: 30_000 }).toBe(true);
    await panel.getByRole('button', { name: 'Discard' }).click();
    await expect.poll(async () => (await segmentations(frame)).some((s) => s.label === PREVIEW)).toBe(false);
    expect((await segmentations(frame)).length).toBe(0);
    await panel.getByRole('button', { name: 'Clear' }).click();

    // Structure 1, then a new structure on the same slice: one segmentation, two named segments (F-11).
    await placeProbe(page, frame, await displayedSliceTarget(frame, 0));
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByLabel('Label')).toHaveValue('new');
    await keep(page);
    await expect(page.getByText(/^Kept in Structure 1 on axial slice/)).toBeVisible();
    await expect(panel.getByLabel('Label')).toHaveValue('1');
    await panel.getByLabel('Label').selectOption('new');
    await placeProbe(page, frame, await displayedSliceTarget(frame, 1));
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeVisible({ timeout: 30_000 });
    await keep(page);
    await expect(page.getByText(/^Kept in Structure 2 on axial slice/)).toBeVisible();
    let segs = (await segmentations(frame)).filter((s) => s.label !== PREVIEW);
    expect(segs.map((s) => s.label)).toEqual(['SAM annotation']);
    expect(segs[0]!.segments).toEqual({ 1: 'Structure 1', 2: 'Structure 2' });
    // Renamed in place, without leaving the page.
    await panel.getByLabel('Name').fill('Left branch');
    await panel.getByLabel('Name').press('Enter');
    await expect.poll(async () => (await segmentations(frame)).find((s) => s.label === 'SAM annotation')!.segments).toEqual({ 1: 'Structure 1', 2: 'Left branch' });

    // #127 item 7: keys 1 to 9 choose the label while the Segment step has focus, and say which.
    await panel.getByText('Keys 1 to 9 choose a label.').click();
    await page.keyboard.press('1');
    await expect(panel.getByLabel('Label')).toHaveValue('1');
    await expect(panel.locator('[aria-live="polite"]')).toHaveText('Label: Structure 1');

    // #127 item 5: Keep into Structure 1 over Structure 2's voxels leaves them as they are.
    const before = await voxelsBySlice(frame, 'SAM annotation');
    await placeProbe(page, frame, await displayedSliceTarget(frame, 1));
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeVisible({ timeout: 30_000 });
    await keep(page);
    await expect(page.getByText(/^Kept in Structure 1 on axial slice \d+\. \d+ voxels of another label were left as they are\./)).toBeVisible();
    const after = await voxelsBySlice(frame, 'SAM annotation');
    expect(total(after, 2)).toBe(total(before, 2));
    expect(total(after, 1)).toBeGreaterThanOrEqual(total(before, 1));

    // F-10: Ctrl+Z in the Segment step and Undo take back the last Keep; Redo makes it again.
    await panel.getByText('Keys 1 to 9 choose a label.').click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => total(await voxelsBySlice(frame, 'SAM annotation'), 1)).toBe(total(before, 1));
    await panel.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(async () => total(await voxelsBySlice(frame, 'SAM annotation'), 1)).toBe(total(after, 1));
    await panel.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => total(await voxelsBySlice(frame, 'SAM annotation'), 1)).toBe(total(before, 1));

    // #127 item 4: Keep on another slice goes into the same segmentation; the preview is removed.
    await moveSlices(frame, 3);
    await page.getByRole('button', { name: 'Start on the slice shown' }).click();
    await expect(page.getByText(/^Axial slice \d+\./)).toBeVisible({ timeout: 180_000 });
    const other = await displayedSliceTarget(frame, 0);
    await placeProbe(page, frame, other);
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeVisible({ timeout: 30_000 });
    const countBefore = (await segmentations(frame)).filter((s) => s.label !== PREVIEW).length;
    await keep(page);
    await expect(page.getByText(/^Kept in Structure 1 on axial slice/)).toBeVisible();
    segs = await segmentations(frame);
    expect(segs.filter((s) => s.label !== PREVIEW).length).toBe(countBefore);
    expect(segs.some((s) => s.label === PREVIEW)).toBe(false);
    expect(Object.keys(await voxelsBySlice(frame, 'SAM annotation')).length).toBe(2);
    await expectNoOverflow(page);
    expect(errors).toEqual([]);
  });

  test('Propagate shows slices done and Cancel, stops within a slice and keeps what is done (F-12, F-25)', async ({ page }) => {
    test.setTimeout(600_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await page.getByRole('tab', { name: 'Segment' }).click();
    // F-25: no storage paths, and no "0.0 MB" while the model downloads.
    await page.getByRole('button', { name: /SAM 2\.1 Tiny/ }).click();
    const sizes: string[] = [];
    const watch = setInterval(() => {
      void page
        .locator('#rad-panel-segment')
        .innerText()
        .then((t) => sizes.push(t))
        .catch(() => undefined);
    }, 200);
    await expect(page.getByRole('button', { name: 'Start on this slice' })).toBeEnabled({ timeout: 480_000 });
    clearInterval(watch);
    expect(sizes.join('\n')).not.toMatch(/0\.0 MB|OPFS|sam-cache|\.bin\b/);
    await page.getByRole('button', { name: 'Start on this slice' }).click();
    await expect(page.getByText(/^Axial slice \d+\./)).toBeVisible({ timeout: 180_000 });
    const target = await displayedSliceTarget(frame);
    await placeProbe(page, frame, target);
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeVisible({ timeout: 30_000 });
    await expectNoOverflow(page);
    await keep(page);
    await expect(page.getByText(/^Kept in Structure 1/)).toBeVisible();
    // Propagate is offered after Keep, not only while a preview is pending.
    await page.getByRole('button', { name: '±5 slices' }).click();
    const progress = page.getByText(/^\d+ of 10 slices done/);
    await expect(progress).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Carrying the mask to the next slices' })).toHaveAttribute('aria-valuenow', '0');
    await expect(page.getByText(/^[1-9] of 10 slices done/)).toBeVisible({ timeout: 120_000 });
    await expectNoOverflow(page);
    const t0 = Date.now();
    await page.getByRole('button', { name: 'Cancel' }).click();
    const stopped = page.getByText(/^Stopped after (\d+) of 10 slices\. (\d+) slices? kept in Structure 1\./);
    await expect(stopped).toBeVisible({ timeout: 60_000 });
    const stopMs = Date.now() - t0;
    const [, done, keptSlices] = (await stopped.textContent())!.match(/Stopped after (\d+) of 10 slices\. (\d+)/)!;
    console.log(`Propagation cancelled after ${done} of 10 slices in ${stopMs} ms; ${keptSlices} slices kept`);
    expect(Number(done)).toBeLessThan(10);
    // What was done is kept: the started slice and the slices carried to.
    expect(Object.keys(await voxelsBySlice(frame, 'SAM annotation')).length).toBe(1 + Number(keptSlices));
    expect(errors).toEqual([]);
  });
});
