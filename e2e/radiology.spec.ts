import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Locator, type Page } from '@playwright/test';

/**
 * Radiology viewer (OHIF) end to end: local NIfTI → OHIF viewport, model
 * output → OHIF segmentation (aligned with the image), measurement tools in
 * segmentation mode, OHIF's AI labelmap tool runtime, IDC series → viewport.
 */

interface DropFile {
  name: string;
  base64: string;
}

function example(name: string): DropFile {
  return { name, base64: readFileSync(`examples/${name}`).toString('base64') };
}

/** Drop files on an element through a synthetic DataTransfer. */
async function dropFiles(target: Locator, files: DropFile[]): Promise<void> {
  const dataTransfer = await target.page().evaluateHandle((list: DropFile[]) => {
    const dt = new DataTransfer();
    for (const f of list) {
      const bin = atob(f.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name));
    }
    return dt;
  }, files);
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
}

async function ohifFrame(page: Page): Promise<Frame> {
  const handle = await page.locator('iframe[title="OHIF viewer"]').elementHandle();
  const frame = await handle!.contentFrame();
  if (!frame) throw new Error('OHIF iframe has no frame');
  return frame;
}

/** Count of non-black pixels in the active OHIF viewport canvas. */
async function viewportInk(frame: Frame): Promise<number> {
  return frame.evaluate(() => {
    let best = 0;
    for (const c of Array.from(document.querySelectorAll('canvas'))) {
      if (c.width < 64 || c.height < 64) continue;
      const ctx = c.getContext('2d');
      if (!ctx) continue;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! > 30) n++;
      best = Math.max(best, n);
    }
    return best;
  });
}

/**
 * Agreement between the model's labelmap and a plain intensity threshold on
 * two slices of the displayed series (best Dice over thresholds). A model
 * output written back in the wrong voxel order (flipped / reversed slices)
 * does not line up with the image and scores low; `control` compares against
 * deliberately misaligned images (slice order reversed, then x mirrored).
 */
async function labelImageAgreement(frame: Frame, control: 'none' | 'reversed' | 'mirrored' = 'none'): Promise<number[]> {
  return frame.evaluate(async (control) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const seg = w.services.segmentationService.getSegmentations()[0];
    const lm = seg.representationData.Labelmap;
    const n = lm.referencedImageIds.length;
    const out: number[] = [];
    for (const q of [0.3, 0.7]) {
      const idx = Math.floor(n * q);
      const imgIdx = control === 'reversed' ? n - 1 - idx : idx;
      const img = await w.cornerstone.imageLoader.loadAndCacheImage(lm.referencedImageIds[imgIdx]);
      const raw: ArrayLike<number> = img.getPixelData();
      const cols: number = img.columns ?? img.width;
      const px =
        control === 'mirrored'
          ? Float64Array.from(raw, (_, i) => raw[Math.floor(i / cols) * cols + (cols - 1 - (i % cols))]!)
          : raw;
      const segImg = w.cornerstone.cache.getImage(lm.imageIds[idx]);
      const lab: ArrayLike<number> = segImg.voxelManager ? segImg.voxelManager.getScalarData() : segImg.getPixelData();
      let labelled = 0;
      for (let i = 0; i < lab.length; i++) if (lab[i]) labelled++;
      if (labelled < 20) continue;
      const sorted = Float64Array.from(px).sort();
      let best = 0;
      for (let p = 0.5; p < 0.999; p += 0.005) {
        const t = sorted[Math.floor(p * sorted.length)]!;
        let inter = 0;
        let a = 0;
        for (let i = 0; i < px.length; i++) {
          if (px[i]! > t) {
            a++;
            if (lab[i]) inter++;
          }
        }
        best = Math.max(best, (2 * inter) / (a + labelled));
      }
      out.push(best);
    }
    return out;
  }, control);
}

async function waitForViewer(page: Page): Promise<void> {
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open', { timeout: 90_000 });
}

test.describe('radiology viewer (OHIF)', () => {
  test('opens a local NIfTI in OHIF and shows a model result as a segmentation', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await waitForViewer(page);

    // 1) CT_AVM.nii.gz → OHIF viewport renders a non-blank image.
    await dropFiles(page.locator('.border-dashed', { hasText: 'Medical image' }).first(), [example('CT_AVM.nii.gz')]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 242 × 154');
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

    // 2) threshold_seg.onnx → result appears in OHIF's segmentation panel.
    await dropFiles(page.locator('.border-dashed', { hasText: 'ONNX model + manifest' }).first(), [
      example('threshold_seg.onnx'),
      example('threshold_seg.json'),
    ]);
    const run = page.getByRole('button', { name: /^Run$/ });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
    await expect(frame.getByText(/Intensity-Threshold-Test output/).first()).toBeVisible();
    // The manifest declares RAS: the input was reoriented for the model and
    // the output mapped back onto OHIF's grid; it must sit on the image.
    const agreement = await labelImageAgreement(frame);
    const reversed = await labelImageAgreement(frame, 'reversed');
    const mirrored = await labelImageAgreement(frame, 'mirrored');
    for (const d of [...reversed, ...mirrored]) expect(d).toBeLessThan(0.5);
    expect(agreement.length).toBeGreaterThan(0);
    for (const d of agreement) expect(d).toBeGreaterThan(0.85);

    // 3) Measurement tools (SAM prompts) are available in segmentation mode:
    //    no mode switch, so the segmentation above stays.
    await expect(page.getByRole('group', { name: 'Viewer mode' })).toHaveCount(0);
    const tools = await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const tg = w.cornerstoneTools.ToolGroupManager.getToolGroup('default');
      const names = ['Probe', 'RectangleROI', 'Length', 'Bidirectional', 'EllipticalROI', 'ArrowAnnotate'];
      return {
        path: location.pathname,
        inToolGroup: names.filter((t) => tg?.hasTool(t)),
        buttons: ['MeasurementTools', ...names].filter((b) => !!w.services.toolbarService.getButton(b)),
        primary: (w.services.toolbarService.getButtonSection('primary') ?? []).map((b: { id: string }) => b.id),
      };
    });
    expect(tools.path).toMatch(/^\/ohif\/segmentation\//);
    expect(tools.inToolGroup).toHaveLength(6);
    expect(tools.buttons).toHaveLength(7);
    expect(tools.primary[0]).toBe('MeasurementTools');
    // Activate Probe from OHIF's toolbar machinery and place nothing: the
    // segmentation must still be there.
    await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName: 'Probe' });
    });
    await expect(frame.getByText(/Intensity-Threshold-Test output/).first()).toBeVisible();

    // 4) OHIF's AI-assisted labelmap tool initialises offline: its model is
    //    read from Cache Storage (installed by the shell; a small ONNX
    //    stands in for SAM here) and onnxruntime loads from /ohif/ort/.
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    const onnx = readFileSync('examples/threshold_seg.onnx').toString('base64');
    await page.evaluate(async (b64: string) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const cache = await caches.open('onnx');
      for (const f of ['sam_vit_b_01ec64.encoder-fp16.onnx', 'sam_vit_b_01ec64.decoder.onnx']) {
        await cache.put(`${location.origin}/ohif/__tamias__/ai/sam-b/${f}`, new Response(new Blob([bytes])));
      }
    }, onnx);
    await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const tg = w.cornerstoneTools.ToolGroupManager.getToolGroup('default');
      tg.setToolActive('MarkerLabelmap', { bindings: [{ mouseButton: 1 }] });
    });
    await expect
      .poll(() => requests.filter((u) => /\/ohif\/ort\/ort-wasm[^/]*\.wasm$/.test(new URL(u).pathname)).length, {
        timeout: 60_000,
      })
      .toBeGreaterThan(0);
    const wasm = requests.find((u) => /\/ohif\/ort\/ort-wasm[^/]*\.wasm$/.test(new URL(u).pathname))!;
    expect((await page.request.get(wasm)).status()).toBe(200);
    // The OHIF route survives (no worker / CSP failure tearing it down).
    await expect(frame.getByText(/Intensity-Threshold-Test output/).first()).toBeVisible();
    expect(requests.filter((u) => !u.startsWith('http://127.0.0.1') && !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([]);
    expect(requests.filter((u) => u.includes('/ohif/__tamias__/ai/'))).toEqual([]);
    expect((await page.request.get('/ohif/__tamias__/ai/sam-b/sam_vit_b_01ec64.decoder.onnx')).status()).toBe(404);
    expect(errors).toEqual([]);
  });

  test('opens an IDC CT series in OHIF', async ({ page }) => {
    await page.goto('/');
    await waitForViewer(page);
    const idcCard = page
      .getByText('IDC + TCIA public data')
      .locator('xpath=ancestor::div[.//button[normalize-space()="Browse"]][1]');
    await idcCard.getByRole('button', { name: 'Browse' }).click();
    await page.getByPlaceholder('e.g. TCGA-CC-A8KK').fill('LIDC-IDRI-0001');
    await page.getByRole('button', { name: /^Search$/ }).click();
    // The patient has a DX and a CT study: expand both, open the CT series.
    const studies = page.getByRole('button', { name: /LIDC-IDRI-0001/ });
    await expect(studies.first()).toBeVisible({ timeout: 60_000 });
    for (let i = 0; i < (await studies.count()); i++) await studies.nth(i).click();
    const ctRow = page
      .locator('li')
      .filter({ has: page.getByRole('button', { name: 'Open' }) })
      .filter({ hasText: /^CT/ });
    await ctRow.first().getByRole('button', { name: 'Open' }).click({ timeout: 60_000 });
    await expect(page.getByRole('status', { name: 'Study' })).toContainText(/512 × 512/, { timeout: 180_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 120_000 }).toBeGreaterThan(2000);
  });
});
