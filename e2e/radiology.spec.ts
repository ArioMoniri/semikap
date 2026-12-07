import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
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
  }).catch(() => 0); // the frame is navigating / reloading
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

interface Nifti {
  dims: [number, number, number];
  /** srow_x, srow_y, srow_z as stored (float32). */
  srow: number[][];
  qformCode: number;
  sformCode: number;
  /** Voxel values with scl_slope / scl_inter applied, x fastest. */
  values: Float64Array;
}

/** Minimal little-endian NIfTI-1 reader (uint8 / int16 / float32), for checking exports. */
function readNiftiFile(bytes: Buffer): Nifti {
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)] as [number, number, number];
  const datatype = v.getInt16(70, true);
  const off = v.getFloat32(108, true);
  const slope = v.getFloat32(112, true) || 1;
  const inter = v.getFloat32(116, true);
  const n = dims[0] * dims[1] * dims[2];
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x =
      datatype === 2 ? v.getUint8(off + i) : datatype === 4 ? v.getInt16(off + 2 * i, true) : v.getFloat32(off + 4 * i, true);
    values[i] = x * slope + inter;
  }
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  return { dims, srow, qformCode: v.getInt16(252, true), sformCode: v.getInt16(254, true), values };
}

/** examples/threshold_seg.onnx on a file array: minmax 0..255, label 1 where > 0.5. */
function thresholdReference(src: Nifti): Uint8Array {
  return Uint8Array.from(src.values, (x) => (x / 255 > 0.5 ? 1 : 0));
}

function dice(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let inter = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i]) na++;
    if (b[i]) nb++;
    if (a[i] && b[i]) inter++;
  }
  return (2 * inter) / (na + nb);
}

/** The same array with the slice order reversed (the bug the export must not have). */
function reverseSlices(a: Uint8Array, dims: [number, number, number]): Uint8Array {
  const per = dims[0] * dims[1];
  const out = new Uint8Array(a.length);
  for (let k = 0; k < dims[2]; k++) out.set(a.subarray(k * per, (k + 1) * per), (dims[2] - 1 - k) * per);
  return out;
}

/**
 * Capture files the app saves: a stand-in for the File System Access save
 * dialog that keeps the written bytes on window.__tamiasSaved.
 */
async function captureSaves(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__tamiasSaved = {};
    if (!('showOpenFilePicker' in w)) {
      w.showOpenFilePicker = async () => {
        throw new DOMException('cancelled', 'AbortError');
      };
    }
    w.showSaveFilePicker = async (o: { suggestedName: string }) => ({
      createWritable: async () => {
        const parts: Uint8Array[] = [];
        return {
          write: async (b: Uint8Array) => void parts.push(new Uint8Array(b)),
          close: async () => {
            const n = parts.reduce((s, p) => s + p.length, 0);
            const all = new Uint8Array(n);
            let o2 = 0;
            for (const p of parts) {
              all.set(p, o2);
              o2 += p.length;
            }
            let bin = '';
            for (let i = 0; i < all.length; i += 0x8000) bin += String.fromCharCode(...all.subarray(i, i + 0x8000));
            w.__tamiasSaved[o.suggestedName] = btoa(bin);
          },
        };
      },
    });
  });
}

async function savedFile(page: Page, pattern: RegExp): Promise<Buffer> {
  let name = '';
  await expect
    .poll(async () => {
      const names: string[] = await page.evaluate(() => Object.keys((window as unknown as { __tamiasSaved: object }).__tamiasSaved));
      name = names.find((n) => pattern.test(n)) ?? '';
      return name;
    })
    .not.toBe('');
  const b64: string = await page.evaluate(
    (n) => {
      const w = window as unknown as { __tamiasSaved: Record<string, string> };
      const v = w.__tamiasSaved[n]!;
      delete w.__tamiasSaved[n];
      return v;
    },
    name
  );
  return Buffer.from(b64, 'base64');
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

  test('exports the mask on the source file grid, and runs again after the viewer reloads', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await captureSaves(page);
    await page.goto('/');
    await waitForViewer(page);
    await dropFiles(page.locator('.border-dashed', { hasText: 'Medical image' }).first(), [example('CT_AVM.nii.gz')]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    // The Studies panel starts collapsed, so the viewport gets the width.
    const share = await frame.evaluate(
      () => Math.max(...Array.from(document.querySelectorAll('canvas')).map((c) => c.getBoundingClientRect().width)) / innerWidth
    );
    expect(share).toBeGreaterThan(0.6);

    // The example model with the file's own voxel size: resampling is then
    // the identity, so the app output must equal the threshold on the file
    // array exactly (RAS model; OHIF shows the series in its own LPS order).
    const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
    manifest.spacing = [0.72, 0.721, 1];
    await dropFiles(page.locator('.border-dashed', { hasText: 'ONNX model + manifest' }).first(), [
      example('threshold_seg.onnx'),
      { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const run = page.getByRole('button', { name: /^Run$/ });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });

    const source = readNiftiFile(readFileSync('examples/CT_AVM.nii.gz'));
    const reference = thresholdReference(source);
    const checkExport = async () => {
      const exportHeader = page.getByRole('button', { name: /^Export/ });
      const save = page.getByRole('button', { name: /Save \.nii/ });
      if (!(await save.isVisible())) await exportHeader.click();
      await save.click();
      const out = readNiftiFile(await savedFile(page, /__mask\.nii$/));
      expect(out.dims).toEqual(source.dims);
      expect(out.srow).toEqual(source.srow);
      expect([out.qformCode, out.sformCode]).toEqual([1, 1]);
      let mismatches = 0;
      for (let i = 0; i < reference.length; i++) if ((out.values[i]! > 0 ? 1 : 0) !== reference[i]) mismatches++;
      expect(mismatches).toBe(0);
      const labels = Uint8Array.from(out.values);
      expect(dice(labels, reference)).toBe(1);
      expect(dice(reverseSlices(labels, out.dims), reference)).toBeLessThan(0.5);
    };
    await checkExport();

    // The converted DICOM series the viewer shows (and DICOM-SEG refers to)
    // can be exported: one Part-10 file per slice, in a ZIP.
    await page.getByRole('button', { name: /Converted DICOM series/ }).click();
    const zip = await savedFile(page, /__dicom_series\.zip$/);
    const eocd = zip.length - 22;
    expect(zip.readUInt32LE(eocd)).toBe(0x06054b50);
    expect(zip.readUInt16LE(eocd + 10)).toBe(source.dims[2]);
    const firstName = zip.readUInt16LE(26);
    expect(zip.subarray(30 + firstName + 128, 30 + firstName + 132).toString('latin1')).toBe('DICM');
    const shownSeries = await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      const uid = s.viewportGridService.getDisplaySetsUIDsForViewport(s.viewportGridService.getActiveViewportId())[0];
      return s.displaySetService.getDisplaySetByUID(uid).SeriesInstanceUID as string;
    });
    expect(zip.includes(Buffer.from(shownSeries, 'latin1'))).toBe(true);

    // Reload the OHIF iframe: OHIF rebuilds its display sets with new UIDs.
    // Inference must find the series again (or reopen it) and succeed.
    const activeDisplaySet = () =>
      frame
        .evaluate(() => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const s = (window as any).services;
          return (s?.viewportGridService.getDisplaySetsUIDsForViewport(s.viewportGridService.getActiveViewportId())?.[0] as string) ?? '';
        })
        .catch(() => '');
    const before = await activeDisplaySet();
    const navigated = page.waitForEvent('framenavigated', { predicate: (f) => f === frame });
    await frame.evaluate(() => location.reload());
    await navigated;
    await expect.poll(() => viewportInk(frame), { timeout: 90_000 }).toBeGreaterThan(2000);
    // The stale-UID situation the shell has to recover from.
    await expect.poll(activeDisplaySet).not.toBe('');
    expect(await activeDisplaySet()).not.toBe(before);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
    await run.click();
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
    await expect(page.getByText(/No image series is displayed|no longer shows/)).toHaveCount(0);
    await checkExport();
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
