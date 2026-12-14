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
}

/**
 * Pick the largest bright 8-connected component on the active viewport's slice
 * (threshold: 40 % of the slice maximum) and its most interior pixel.
 */
async function displayedSliceTarget(frame: Frame): Promise<Target> {
  return frame.evaluate(async () => {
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
    let best: number[] = [];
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
      if (comp.length > best.length) best = comp;
    }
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
    return {
      imageId,
      cols,
      rows,
      pixel,
      client: [rect.left + canvas[0], rect.top + canvas[1]],
      component: best,
      threshold,
      spacing: [plane.rowPixelSpacing ?? 1, plane.columnPixelSpacing ?? 1],
    };
  });
}

/**
 * The SAM segment's labelmap on the target's slice, compared with the image under it:
 *  - `coreRecall`: share of the probed component (40 % of the slice maximum) inside the mask;
 *  - `brightShare`: share of the mask above 10 % of the maximum (on the vessel, not air);
 *  - `iou`: best IoU with the 8-connected region around the probed pixel over thresholds
 *    from 5 % to 60 % of the maximum. SAM separates a vessel from the branches it touches,
 *    which no single threshold does, so this one is reported with a looser bound.
 */
async function samSegmentOnSlice(frame: Frame, target: Target) {
  return frame.evaluate(async ({ imageId, cols, rows, pixel, component }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const cs = w.cornerstone;
    const seg = w.services.segmentationService
      .getSegmentations()
      .find((s: { label?: string }) => /^SAM /.test(s.label ?? ''));
    if (!seg) return null;
    const lm = seg.representationData.Labelmap;
    const idx = lm.referencedImageIds.indexOf(imageId);
    if (idx < 0) return null;
    const scalars = (im: { voxelManager?: { getScalarData(): ArrayLike<number> }; getPixelData(): ArrayLike<number> }) =>
      im.voxelManager ? im.voxelManager.getScalarData() : im.getPixelData();
    const lab = scalars(cs.cache.getImage(lm.imageIds[idx]));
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
      for (let i = 0; i < d.length; i++) if (d[i]) elsewhere++;
    }
    const vpId = w.services.viewportGridService.getActiveViewportId();
    const color =
      typeof w.services.segmentationService.getSegmentColor === 'function'
        ? (w.services.segmentationService.getSegmentColor(vpId, seg.segmentationId, 1) as number[] | undefined)
        : undefined;
    return {
      label: seg.label as string,
      segmentLabel: (seg.segments?.[1]?.label ?? null) as string | null,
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
  }, target);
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

test.describe('radiology SAM with the real SAM 2.1 Tiny checkpoint', () => {
  test.skip(!process.env.E2E_SAM, 'set E2E_SAM=1 (network access to huggingface.co) to run');
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  if (proxy) test.use({ proxy: { server: proxy, bypass: '127.0.0.1,localhost' } });

  test('a Probe on the displayed CT_AVM slice becomes a SAM segment in OHIF', async ({ page }) => {
    test.setTimeout(600_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    // New segments take the first label's name and colour from the list chosen in Segment.
    await addExampleList(page, 'Brain AVM (CT angiography)');
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);

    // SAM 2.1 Tiny, downloaded from Hugging Face into OPFS.
    await page.getByRole('tab', { name: 'Segment' }).click();
    await page.getByRole('button', { name: /SAM 2\.1 Tiny/ }).click();
    const encode = page.getByRole('button', { name: /Encode current slice/ });
    await expect(encode).toBeEnabled({ timeout: 480_000 });

    // Encode the slice the viewer shows.
    const target = await displayedSliceTarget(frame);
    expect(target.component.length).toBeGreaterThan(30);
    await encode.click();
    await expect(page.getByText(/Encoded axial slice/)).toBeVisible({ timeout: 180_000 });

    // Point prompt: a Probe from OHIF's Measurement tools on the structure.
    await placeProbe(page, frame, target);
    await page.getByRole('button', { name: /Generate mask/ }).click();
    await expect(page.getByText('Preview ready')).toBeVisible({ timeout: 120_000 });
    const predicted = Number((await page.getByText(/^IoU \d+%$/).textContent())!.match(/\d+/)![0]);
    await page.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(frame.getByText(/SAM axial slice \d+/).first()).toBeVisible({ timeout: 60_000 });

    const seg = await samSegmentOnSlice(frame, target);
    expect(seg).not.toBeNull();
    const areaMm2 = seg!.area * target.spacing[0] * target.spacing[1];
    console.log(
      `SAM 2.1 Tiny on CT_AVM ${seg!.label}: probe at pixel (${target.pixel.join(', ')}), ` +
        `mask ${seg!.area} px (${areaMm2.toFixed(1)} mm²), probed component ${target.component.length} px ` +
        `(${(seg!.coreRecall * 100).toFixed(1)} % inside the mask), mask on bright pixels ${(seg!.brightShare * 100).toFixed(1)} %, ` +
        `best IoU ${(seg!.iou * 100).toFixed(1)} % (region of ${seg!.region} px at ${Math.round(seg!.iouThreshold * 100)} % of max), ` +
        `predicted IoU ${predicted} %`
    );
    // The segment covers the probed structure, stays on it, is about its size, and sits
    // on the encoded slice only. (Measured: 100 %, 92 %, 1.6×, best IoU 74 %.)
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
});
