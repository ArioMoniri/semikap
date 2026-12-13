import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Frame, type Page } from '@playwright/test';
import {
  addModelInReview,
  captureSaves,
  dropFiles,
  example,
  ohifFrame,
  savedFile,
  viewportInk,
  waitForViewer,
  type DropFile,
} from './fixtures/ohif';

/**
 * Issue #150: a NIfTI must open in the radiological convention (A at the
 * top, patient's right on screen left) on first paint, keep that orientation
 * and zoom through an MPR round trip, and everything that maps between
 * voxels and the screen must still hit the right voxel.
 *
 * Ground truth comes from the files themselves (header parsed here, not by
 * the app), never from the app's own conversion:
 *
 *  - examples/CT_AVM.nii.gz: sform diag(0.7199, 0.7209, 1), qform the same, so
 *    i runs to the patient's RIGHT and j to ANTERIOR (RAS). File voxel
 *    (92, 22, 77) is a vessel (448) whose left-right, front-back and 180°
 *    mirrors in the slice are 0. It lies 25.6 mm to the patient's LEFT of the
 *    slice centre (RAS x -7.2 vs 18.4 mm) and 71 mm POSTERIOR (RAS y -53.8 vs
 *    17.2 mm): radiological display puts it right of and below the centre.
 *  - examples/real/chest_ct.nii.gz (PR #147): sform diag(-1.3164, -1.3164, 5),
 *    i to the LEFT, j to POSTERIOR. Found by looking at the slices: a mass in
 *    the RIGHT lung at file voxel (75, 140, 20), +31 HU, RAS x +63 mm, whose
 *    mirror (180, 140, 20) is aerated left lung (-588 HU); the heart near its
 *    apex at (185, 60, 12), +112 HU, RAS x -82 mm, mirror (70, 60, 12) right
 *    lung (-533 HU). Radiological display: mass on screen left, apex on
 *    screen right.
 */

interface Nifti {
  dims: [number, number, number];
  /** Voxel → RAS, rows of the sform. */
  srow: number[][];
  values: Float64Array;
}

function readNiftiFile(path: string): Nifti {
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
  for (let i = 0; i < n; i++) {
    const x = datatype === 2 ? v.getUint8(off + i) : v.getInt16(off + 2 * i, true);
    values[i] = x * slope + inter;
  }
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  return { dims, srow, values };
}

/** Patient position (DICOM LPS, as OHIF uses) of a file voxel. */
function lpsOf(f: Nifti, ijk: number[]): number[] {
  const ras = f.srow.map((r) => r[0]! * ijk[0]! + r[1]! * ijk[1]! + r[2]! * ijk[2]! + r[3]!);
  return [-ras[0]!, -ras[1]!, ras[2]!];
}

interface ViewportState {
  id: string;
  type: string;
  top: string;
  left: string;
  parallelScale: number;
}

/** Viewports on screen with the orientation markers OHIF shows on them. */
async function viewports(frame: Frame): Promise<ViewportState[]> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    const out: ViewportState[] = [];
    for (const [id] of s.viewportGridService.getState().viewports) {
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(id);
      if (!vp) continue;
      let el: Element | null = vp.element;
      while (el && !el.querySelector('.top-mid.orientation-marker')) el = el.parentElement;
      const text = (sel: string) => (el?.querySelector(`${sel}.orientation-marker .orientation-marker-value`)?.textContent ?? '').trim();
      out.push({ id, type: vp.type, top: text('.top-mid'), left: text('.left-mid'), parallelScale: vp.getCamera().parallelScale });
    }
    return out;
  });
}

/** Show the slice through `lps` in viewport `id` (stack: by index; volume: move the camera). */
async function showSliceThrough(frame: Frame, id: string, lps: number[]): Promise<void> {
  await frame.evaluate(
    async ({ id, lps }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const vp = w.services.cornerstoneViewportService.getCornerstoneViewport(id);
      if (vp.type === 'stack') {
        const ids: string[] = vp.getImageIds();
        let best = 0;
        let bestD = Infinity;
        ids.forEach((imageId, k) => {
          const p = w.cornerstone.metaData.get('imagePlaneModule', imageId).imagePositionPatient as number[];
          const d = Math.abs(p[2]! - lps[2]!);
          if (d < bestD) [best, bestD] = [k, d];
        });
        await vp.setImageIdIndex(best);
      } else {
        const cam = vp.getCamera();
        const n = cam.viewPlaneNormal as number[];
        const t = (lps[0]! - cam.focalPoint[0]) * n[0]! + (lps[1]! - cam.focalPoint[1]) * n[1]! + (lps[2]! - cam.focalPoint[2]) * n[2]!;
        vp.setCamera({
          focalPoint: cam.focalPoint.map((v: number, a: number) => v + t * n[a]!),
          position: cam.position.map((v: number, a: number) => v + t * n[a]!),
        });
        vp.render();
      }
    },
    { id, lps }
  );
  await frame.page().waitForTimeout(800);
}

interface Sample {
  /** Canvas position in CSS pixels. */
  x: number;
  y: number;
  /** Mean grey (0-255) of the 5 × 5 device pixels there. */
  grey: number;
}

/**
 * Where the viewer draws `points` (patient LPS) in viewport `id` and how bright
 * the screen is there, plus the same for the point mirrored through `centre`
 * left-right, top-bottom and both (where a flipped picture would put it).
 */
async function sample(frame: Frame, id: string, points: number[][], centre: number[]) {
  return frame.evaluate(
    ({ id, points, centre }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vp = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(id);
      const canvas = vp.canvas as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const ratio = canvas.width / canvas.clientWidth;
      const grey = (x: number, y: number) => {
        const d = ctx.getImageData(Math.round(x * ratio) - 2, Math.round(y * ratio) - 2, 5, 5).data;
        let s = 0;
        for (let i = 0; i < d.length; i += 4) s += (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
        return s / 25;
      };
      const c = vp.worldToCanvas(centre) as [number, number];
      return {
        centre: { x: c[0], y: c[1] },
        width: canvas.clientWidth,
        points: points.map((p) => {
          const [x, y] = vp.worldToCanvas(p) as [number, number];
          const mx = 2 * c[0] - x;
          const my = 2 * c[1] - y;
          return {
            at: { x, y, grey: grey(x, y) },
            leftRight: { x: mx, y, grey: grey(mx, y) },
            upDown: { x, y: my, grey: grey(x, my) },
            turned: { x: mx, y: my, grey: grey(mx, my) },
          } as Record<'at' | 'leftRight' | 'upDown' | 'turned', Sample>;
        }),
      };
    },
    { id, points, centre }
  );
}

async function openNifti(page: Page, path: string, name: string, dims: string): Promise<Frame> {
  await dropFiles(page.getByTestId('image-dropzone'), [{ name, base64: readFileSync(path).toString('base64') }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(name, { timeout: 120_000 });
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(dims);
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  return frame;
}

async function runCommand(frame: Frame, name: string, options: Record<string, unknown>): Promise<void> {
  await frame.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ({ name, options }) => (window as any).commandsManager.runCommand(name, options),
    { name, options }
  );
}

/**
 * Markers of every viewport, once OHIF has drawn them. OHIF 3.13 draws the
 * markers of a viewport only after its first camera-modified event, which
 * the three MPR viewports do not get when they open; `nudge` sets each
 * camera to itself to send one (the picture does not move).
 */
async function markersSettled(frame: Frame, count: number, nudge = false): Promise<ViewportState[]> {
  let last: ViewportState[] = [];
  await expect
    .poll(
      async () => {
        if (nudge) {
          await frame.evaluate(() => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const s = (window as any).services;
            for (const [id] of s.viewportGridService.getState().viewports) {
              const vp = s.cornerstoneViewportService.getCornerstoneViewport(id);
              if (!vp) continue;
              vp.setCamera(vp.getCamera());
              vp.render();
            }
          });
        }
        last = await viewports(frame);
        return last.length === count && last.every((v) => v.top && v.left);
      },
      { timeout: 60_000 }
    )
    .toBe(true);
  return last;
}

/** Bright vessel / mass on its own position and dark where a flipped picture would put it. */
function expectOnItsVoxel(s: Record<'at' | 'leftRight' | 'upDown' | 'turned', Sample>, bright: number, dark: number) {
  expect(s.at.grey).toBeGreaterThan(bright);
  expect(s.leftRight.grey).toBeLessThan(dark);
  expect(s.upDown.grey).toBeLessThan(dark);
  expect(s.turned.grey).toBeLessThan(dark);
}


/** Entries of a ZIP written with stored (uncompressed) entries, as TAMIAS writes them. */
function unzipStored(zip: Buffer): DropFile[] {
  const out: DropFile[] = [];
  let off = 0;
  while (zip.readUInt32LE(off) === 0x04034b50) {
    const size = zip.readUInt32LE(off + 18);
    const nameLen = zip.readUInt16LE(off + 26);
    const extra = zip.readUInt16LE(off + 28);
    const name = zip.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const start = off + 30 + nameLen + extra;
    out.push({ name: name.split('/').pop()!, base64: zip.subarray(start, start + size).toString('base64') });
    off = start + size;
  }
  return out;
}

/** Inverse of the 3 × 3 part of a voxel → RAS affine. */
function inverse3(srow: number[][]): number[][] {
  const m = srow.map((r) => r.slice(0, 3));
  const [a, b, c] = m[0]!;
  const [d, e, f] = m[1]!;
  const [g, h, i] = m[2]!;
  const A = e! * i! - f! * h!;
  const B = -(d! * i! - f! * g!);
  const C = d! * h! - e! * g!;
  const det = a! * A + b! * B + c! * C;
  return [
    [A / det, -(b! * i! - c! * h!) / det, (b! * f! - c! * e!) / det],
    [B / det, (a! * i! - c! * g!) / det, -(a! * f! - c! * d!) / det],
    [C / det, -(a! * h! - b! * g!) / det, (a! * e! - b! * d!) / det],
  ];
}

/**
 * File voxels (x-fastest indices of the NIfTI) that a viewer segmentation
 * labels: every labelled labelmap pixel is placed in patient space with the
 * geometry of the image it labels, then mapped through the FILE's affine.
 * -1 marks a pixel that does not land on a file voxel centre.
 */
async function labelledFileVoxels(frame: Frame, label: RegExp, file: Nifti): Promise<number[]> {
  const inv = inverse3(file.srow);
  const t = file.srow.map((r) => r[3]!);
  return frame.evaluate(
    ({ source, inv, t, dims }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const seg = w.services.segmentationService.getSegmentations().find((x: { label: string }) => new RegExp(source).test(x.label));
      if (!seg) return [];
      const out: number[] = [];
      for (const id of seg.representationData.Labelmap.imageIds as string[]) {
        const img = w.cornerstone.cache.getImage(id);
        if (!img) continue;
        const px: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
        const p = w.cornerstone.metaData.get('imagePlaneModule', img.referencedImageId);
        const ipp = p.imagePositionPatient as number[];
        const row = p.rowCosines as number[];
        const col = p.columnCosines as number[];
        for (let n = 0; n < px.length; n++) {
          if (!px[n]) continue;
          const c = n % p.columns;
          const r = Math.floor(n / p.columns);
          const lps = [0, 1, 2].map((a) => ipp[a]! + c * p.columnPixelSpacing * row[a]! + r * p.rowPixelSpacing * col[a]!);
          const ras = [-lps[0]! - t[0]!, -lps[1]! - t[1]!, lps[2]! - t[2]!];
          const ijk = inv.map((m) => m[0]! * ras[0]! + m[1]! * ras[1]! + m[2]! * ras[2]!);
          const near = ijk.map(Math.round);
          const exact = ijk.every((x, a) => Math.abs(x - near[a]!) < 0.01 && near[a]! >= 0 && near[a]! < dims[a]!);
          out.push(exact ? near[0]! + dims[0]! * (near[1]! + dims[1]! * near[2]!) : -1);
        }
      }
      return out.sort((a, b) => a - b);
    },
    { source: label.source, inv, t, dims: file.dims }
  );
}

/** examples/threshold_seg.onnx on the file array (minmax 0..255, label 1 where > 0.5): labelled indices. */
function thresholdIndices(file: Nifti): number[] {
  const out: number[] = [];
  file.values.forEach((v, i) => v / 255 > 0.5 && out.push(i));
  return out;
}

async function runThresholdModel(page: Page, frame: Frame): Promise<void> {
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  manifest.spacing = [0.72, 0.721, 1];
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [
    example('threshold_seg.onnx'),
    { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
}

/** Page coordinates of where viewport `id` draws `lps`. */
async function pagePoint(page: Page, frame: Frame, id: string, lps: number[]): Promise<{ x: number; y: number }> {
  const box = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
  const p = await frame.evaluate(
    ({ id, lps }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vp = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(id);
      const r = (vp.canvas as HTMLCanvasElement).getBoundingClientRect();
      const [x, y] = vp.worldToCanvas(lps) as [number, number];
      return { x: r.left + x, y: r.top + y };
    },
    { id, lps }
  );
  return { x: box.x + p.x, y: box.y + p.y };
}

test.describe('NIfTI orientation (issue #150)', () => {
  test.use({ deviceScaleFactor: 2 });
  test.setTimeout(420_000);

  test('CT_AVM opens A top / R left and keeps orientation and zoom through MPR', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => void d.accept());
    await captureSaves(page);
    const file = readNiftiFile('examples/CT_AVM.nii.gz');
    const vessel = lpsOf(file, [92, 22, 77]);
    const centre = lpsOf(file, [127.5, 120.5, 77]);
    expect(file.values[92 + 256 * (22 + 242 * 77)]).toBeGreaterThan(440);

    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openNifti(page, 'examples/CT_AVM.nii.gz', 'CT_AVM.nii.gz', '256 × 242 × 154');

    // First paint: radiological convention.
    const [first] = await markersSettled(frame, 1);
    expect(first).toMatchObject({ type: 'stack', top: 'A', left: 'R' });
    await showSliceThrough(frame, first!.id, vessel);
    const s1 = await sample(frame, first!.id, [vessel], centre);
    // Patient's left of the centre → screen right; posterior → screen bottom.
    expect(s1.points[0]!.at.x).toBeGreaterThan(s1.centre.x + 20);
    expect(s1.points[0]!.at.y).toBeGreaterThan(s1.centre.y + 50);
    expectOnItsVoxel(s1.points[0]!, 100, 40);

    // MPR: axial A/R, sagittal H(ead)/A, coronal H/R (OHIF writes H and F for superior and inferior).
    await runCommand(frame, 'setHangingProtocol', { protocolId: 'mpr' });
    const mpr = await markersSettled(frame, 3, true);
    const by = (re: RegExp) => mpr.find((v) => re.test(v.id))!;
    expect(by(/axial/)).toMatchObject({ top: 'A', left: 'R' });
    expect(by(/sagittal/)).toMatchObject({ top: 'H', left: 'A' });
    expect(by(/coronal/)).toMatchObject({ top: 'H', left: 'R' });
    await showSliceThrough(frame, by(/axial/).id, vessel);
    expectOnItsVoxel((await sample(frame, by(/axial/).id, [vessel], centre)).points[0]!, 100, 40);

    // Back to one viewport: same orientation, same zoom, same pixels.
    await runCommand(frame, 'setViewportGridLayout', { numRows: 1, numCols: 1 });
    const [back] = await markersSettled(frame, 1);
    expect(back).toMatchObject({ top: 'A', left: 'R' });
    // Same zoom as on first paint once the single viewport has been fitted again.
    await expect.poll(async () => Math.round((await viewports(frame))[0]!.parallelScale * 1000), { timeout: 30_000 }).toBe(Math.round(first!.parallelScale * 1000));
    await showSliceThrough(frame, back!.id, vessel);
    const s2 = await sample(frame, back!.id, [vessel], centre);
    expectOnItsVoxel(s2.points[0]!, 100, 40);
    expect(s2.points[0]!.at.x).toBeCloseTo(s1.points[0]!.at.x, 0);
    expect(s2.points[0]!.at.y).toBeCloseTo(s1.points[0]!.at.y, 0);
    expect(errors).toEqual([]);
  });

  test('chest CT opens A top / R left: right-lung mass on screen left, heart apex on screen right, also after MPR', async ({ page }) => {
    const file = readNiftiFile('examples/real/chest_ct.nii.gz');
    const at = (i: number, j: number, k: number) => file.values[i + file.dims[0] * (j + file.dims[1] * k)]!;
    expect(at(75, 140, 20)).toBeGreaterThan(0); // mass, soft tissue
    expect(at(185, 60, 12)).toBeGreaterThan(50); // heart
    const mass = lpsOf(file, [75, 140, 20]);
    const apex = lpsOf(file, [185, 60, 12]);
    // The patient's right is RAS +x (LPS -x).
    expect(-mass[0]!).toBeGreaterThan(0);
    expect(-apex[0]!).toBeLessThan(0);

    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openNifti(page, 'examples/real/chest_ct.nii.gz', 'chest_ct.nii.gz', '256 × 196 × 41');

    const check = async (id: string) => {
      for (const [p, k] of [
        [mass, 20],
        [apex, 12],
      ] as const) {
        await showSliceThrough(frame, id, p);
        const s = await sample(frame, id, [p], lpsOf(file, [127.5, p === mass ? 140 : 60, k]));
        // Soft tissue (mass, heart) where the file has it; aerated lung on the mirrored side.
        expect(s.points[0]!.at.grey).toBeGreaterThan(80);
        expect(s.points[0]!.leftRight.grey).toBeLessThan(30);
        if (p === mass) expect(s.points[0]!.at.x).toBeLessThan(s.centre.x - 20);
        else expect(s.points[0]!.at.x).toBeGreaterThan(s.centre.x + 20);
      }
    };

    const [first] = await markersSettled(frame, 1);
    expect(first).toMatchObject({ type: 'stack', top: 'A', left: 'R' });
    await check(first!.id);

    await runCommand(frame, 'setHangingProtocol', { protocolId: 'mpr' });
    const mpr = await markersSettled(frame, 3, true);
    expect(mpr.find((v) => /axial/.test(v.id))).toMatchObject({ top: 'A', left: 'R' });
    expect(mpr.find((v) => /sagittal/.test(v.id))).toMatchObject({ top: 'H', left: 'A' });
    expect(mpr.find((v) => /coronal/.test(v.id))).toMatchObject({ top: 'H', left: 'R' });

    await runCommand(frame, 'setViewportGridLayout', { numRows: 1, numCols: 1 });
    const [back] = await markersSettled(frame, 1);
    expect(back).toMatchObject({ top: 'A', left: 'R' });
    // Same zoom as on first paint once the single viewport has been fitted again.
    await expect.poll(async () => Math.round((await viewports(frame))[0]!.parallelScale * 1000), { timeout: 30_000 }).toBe(Math.round(first!.parallelScale * 1000));
    await check(back!.id);
  });
});

test.describe('NIfTI voxel mapping after the display reorder (issue #150)', () => {
  test.setTimeout(420_000);

  test('CT_AVM: model result, brush stroke, NIfTI and DICOM-SEG export land on the file voxels', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => void d.accept());
    await captureSaves(page);
    const file = readNiftiFile('examples/CT_AVM.nii.gz');
    const reference = thresholdIndices(file);
    expect(reference.length).toBeGreaterThan(1000);

    await page.goto('/#/radiology');
    await waitForViewer(page);
    let frame = await openNifti(page, 'examples/CT_AVM.nii.gz', 'CT_AVM.nii.gz', '256 × 242 × 154');

    // 1) Model result on the viewer: exactly the file voxels the model labels.
    await runThresholdModel(page, frame);
    await expect.poll(async () => (await labelledFileVoxels(frame, /Intensity-Threshold-Test/, file)).length, { timeout: 60_000 }).toBe(reference.length);
    expect(await labelledFileVoxels(frame, /Intensity-Threshold-Test/, file)).toEqual(reference);

    // 2) A brush dab centred on file voxel (190, 180, 77) (patient's right, posterior).
    const target = [190, 180, 77];
    const [vp] = await viewports(frame);
    await showSliceThrough(frame, vp!.id, lpsOf(file, target));
    const tools: string[] = await frame.evaluate((id) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const vpInfo = w.services.cornerstoneViewportService.getCornerstoneViewport(id);
      const group = w.cornerstoneTools.ToolGroupManager.getToolGroupForViewport(id, vpInfo.renderingEngineId);
      const names = Object.keys(group.toolOptions ?? group._toolInstances ?? {});
      const brush = names.find((n) => /^CircularBrush$/.test(n)) ?? names.find((n) => /Brush/.test(n) && !/Threshold|Eraser/.test(n));
      // OHIF's own command: it also takes the left button away from the active tool.
      if (brush) w.commandsManager.runCommand('setToolActive', { toolName: brush, toolGroupId: group.id });
      return names;
    }, vp!.id);
    expect(tools.some((n) => /Brush/.test(n))).toBe(true);
    const at = await pagePoint(page, frame, vp!.id, lpsOf(file, target));
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 0.5, at.y);
    await page.mouse.move(at.x, at.y);
    await page.mouse.up();
    let brushed: number[] = [];
    await expect
      .poll(async () => {
        brushed = await labelledFileVoxels(frame, /Intensity-Threshold-Test/, file);
        return brushed.length > reference.length;
      }, { timeout: 30_000 })
      .toBe(true);
    expect(brushed).not.toContain(-1);
    const refSet = new Set(reference);
    const added = brushed.filter((v) => !refSet.has(v));
    const ijkOf = (v: number) => [v % 256, Math.floor(v / 256) % 242, Math.floor(v / (256 * 242))];
    const mean = [0, 1, 2].map((a) => added.reduce((s, v) => s + ijkOf(v)[a]!, 0) / added.length);
    // The dab is on the file slice and centred on the voxel under the pointer.
    expect(added.every((v) => ijkOf(v)[2] === 77)).toBe(true);
    expect(Math.abs(mean[0]! - target[0]!)).toBeLessThan(1.5);
    expect(Math.abs(mean[1]! - target[1]!)).toBeLessThan(1.5);
    expect(reference.every((v) => brushed.includes(v))).toBe(true);

    // 3) NIfTI export (read back through the bridge): same voxels, the file's affine.
    const exportTab = page.getByRole('tab', { name: 'Export' });
    const save = page.getByRole('button', { name: /Save NIfTI/ });
    if (!(await save.isVisible())) await exportTab.click();
    await save.click();
    const nifti = await savedFile(page, /_seg\.nii\.gz$/);
    const raw = gunzipSync(nifti);
    const hv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    expect([hv.getInt16(42, true), hv.getInt16(44, true), hv.getInt16(46, true)]).toEqual(file.dims);
    const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => hv.getFloat32(280 + 16 * r + 4 * c, true)));
    expect(srow).toEqual(file.srow);
    const off = hv.getFloat32(108, true);
    const exported: number[] = [];
    for (let i = 0; i < 256 * 242 * 154; i++) if (raw[off + i]) exported.push(i);
    expect(exported).toEqual(brushed);

    // 4) DICOM-SEG export, loaded back with the converted series: the same file voxels.
    const segButton = page.getByRole('button', { name: /DICOM-SEG/ });
    await segButton.click();
    const seg = await savedFile(page, /_seg\.dcm$/);
    const segName = await page.evaluate(() => (window as unknown as { __tamiasLastSaved?: string }).__tamiasLastSaved ?? '');
    await page.getByRole('button', { name: /Converted DICOM series/ }).click();
    const series = unzipStored(await savedFile(page, /__dicom_series\.zip$/));
    expect(series).toHaveLength(154);
    expect(errors).toEqual([]);
    // Reload them in a fresh page (the first one holds the study, the model and the saved files).
    const context = page.context();
    await page.close();
    const fresh = await context.newPage();
    fresh.on('pageerror', (e) => errors.push(e.message));
    await fresh.goto('/#/radiology');
    await waitForViewer(fresh);
    await dropFiles(fresh.getByTestId('image-dropzone'), [...series, { name: segName, base64: seg.toString('base64') }]);
    await expect(fresh.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz (CT, series 1)', { timeout: 120_000 });
    frame = await ohifFrame(fresh);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    // Reopened as DICOM it still opens A top / R left.
    const [dicom] = await markersSettled(frame, 1);
    expect(dicom).toMatchObject({ top: 'A', left: 'R' });
    await expect
      .poll(async () => (await labelledFileVoxels(frame, /Intensity-Threshold-Test/, file)).length, { timeout: 120_000 })
      .toBe(brushed.length);
    expect(await labelledFileVoxels(frame, /Intensity-Threshold-Test/, file)).toEqual(brushed);
    expect(errors).toEqual([]);
  });
});


/** The series UID, InstanceNumber and overlay text of the image viewport `id` shows. */
async function shownImage(frame: Frame, id: string): Promise<{ series: string; instance: number; z: number; overlay: string }> {
  return frame.evaluate((id) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const vp = w.services.cornerstoneViewportService.getCornerstoneViewport(id);
    const imageId = vp.getCurrentImageId();
    const series = w.cornerstone.metaData.get('generalSeriesModule', imageId).seriesInstanceUID as string;
    const instance = w.cornerstone.metaData.get('generalImageModule', imageId).instanceNumber as number;
    const z = (w.cornerstone.metaData.get('imagePlaneModule', imageId).imagePositionPatient as number[])[2]!;
    let el: Element | null = vp.element;
    while (el && !/I:\d+ \(/.test(el.textContent ?? '')) el = el.parentElement;
    const overlay = (el?.textContent ?? '').match(/I:\d+ \(\d+\/\d+\)/)?.[0] ?? '';
    return { series, instance, z, overlay };
  }, id);
}

/**
 * The UIDs TAMIAS derives from a file's bytes (src/lib/ohif/uids.ts, written
 * out again here so the test does not take them from the app): UID i is a
 * version-8 UUID OID from SHA-256 of "tamias-dicom-uid:<sha256(file)><salt>:i".
 * Order: study, series, frame of reference, then one per slice. Before #150
 * the salt was the modality; files reordered for display now add
 * ":display-order".
 */
function fileUids(content: Uint8Array, count: number, salt: string): string[] {
  const seed = createHash('sha256').update(content).digest('hex') + salt;
  return Array.from({ length: count }, (_, i) => {
    const b = createHash('sha256').update(`tamias-dicom-uid:${seed}:${i}`).digest().subarray(0, 16);
    b[6] = (b[6]! & 0x0f) | 0x80;
    b[8] = (b[8]! & 0x3f) | 0x80;
    return `2.25.${BigInt(`0x${b.toString('hex')}`).toString()}`;
  });
}

interface Dcmjs {
  data: {
    DicomDict: new (meta: unknown) => { dict: unknown; write(): ArrayBuffer };
    DicomMetaDictionary: { denaturalizeDataset(d: Record<string, unknown>): unknown };
  };
}

/**
 * A DICOM-SEG as TAMIAS before #150 saved it for `image`: it references the
 * study, series and frame of reference derived without the display-order
 * salt. Its one frame is empty; it is never placed, only matched by UID.
 */
async function oldSeg(image: Uint8Array): Promise<Buffer> {
  const dcmjs = (await import('dcmjs')) as unknown as Dcmjs;
  const [study, series, frameOfReference] = fileUids(image, 3, 'CT');
  const sop = `${series}.9`;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
    MediaStorageSOPInstanceUID: sop,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
    _vrMap: { PixelData: 'OB' },
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
    SOPInstanceUID: sop,
    StudyInstanceUID: study,
    SeriesInstanceUID: `${series}.8`,
    FrameOfReferenceUID: frameOfReference,
    Modality: 'SEG',
    SeriesNumber: 2,
    Rows: 242,
    Columns: 256,
    NumberOfFrames: 1,
    ReferencedSeriesSequence: [{ SeriesInstanceUID: series, ReferencedInstanceSequence: [] }],
    PixelData: new Uint8Array((256 * 242) / 8).buffer,
  });
  return Buffer.from(dict.write());
}

test.describe('Work saved before the display reorder (issue #150)', () => {
  test.setTimeout(420_000);

  test('slice I:1 is the file k=0 end; reordered files get new UIDs, files in display order keep theirs', async ({ page }) => {
    const avmBytes = readFileSync('examples/CT_AVM.nii.gz');
    const chestBytes = readFileSync('examples/real/chest_ct.nii.gz');
    const file = readNiftiFile('examples/CT_AVM.nii.gz');
    await page.goto('/#/radiology');
    await waitForViewer(page);
    let frame = await openNifti(page, 'examples/CT_AVM.nii.gz', 'CT_AVM.nii.gz', '256 × 242 × 154');
    const [vp] = await markersSettled(frame, 1);
    for (const [k, n] of [
      [0, 1],
      [153, 154],
    ] as const) {
      const lps = lpsOf(file, [0, 0, k]);
      await showSliceThrough(frame, vp!.id, lps);
      const shown = await shownImage(frame, vp!.id);
      expect(shown.instance).toBe(n);
      expect(shown.z).toBeCloseTo(lps[2]!, 3);
      expect(shown.overlay).toMatch(new RegExp(`^I:${n} \\(`));
    }
    const avm = await shownImage(frame, vp!.id);
    expect(avm.series).not.toBe(fileUids(avmBytes, 2, 'CT')[1]);
    expect(avm.series).toBe(fileUids(avmBytes, 2, 'CT:display-order')[1]);

    frame = await openNifti(page, 'examples/real/chest_ct.nii.gz', 'chest_ct.nii.gz', '256 × 196 × 41');
    const [chestVp] = await markersSettled(frame, 1);
    expect((await shownImage(frame, chestVp!.id)).series).toBe(fileUids(chestBytes, 2, 'CT')[1]);
  });

  test('a DICOM-SEG saved before #150 for CT_AVM: the image opens with a plain message; Evaluate refuses it as reference', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const image = readFileSync('examples/CT_AVM.nii.gz');
    const seg = await oldSeg(image);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await dropFiles(page.getByTestId('image-dropzone'), [
      { name: 'CT_AVM.nii.gz', base64: image.toString('base64') },
      { name: 'old_seg.dcm', base64: seg.toString('base64') },
    ]);
    const status = page.getByRole('status', { name: 'Study' });
    await expect(status).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(status).toContainText('256 × 242 × 154');
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    await expect(frame.getByText('No study open')).toHaveCount(0);
    const alert = page.getByRole('alert', { name: 'Errors' });
    await expect(alert).toContainText(
      'old_seg.dcm: saved by an earlier version of TAMIAS for CT_AVM.nii.gz, when that file was shown turned round. It cannot be placed on the image as it is shown now.'
    );
    await expect(alert).toContainText('"Converted DICOM series" zip');
    const [vp] = await markersSettled(frame, 1);
    expect(vp).toMatchObject({ top: 'A', left: 'R' });
    await page.screenshot({ path: test.info().outputPath('m1-old-seg.png') });

    // Evaluate: the same SEG as ground truth for the open CT_AVM is refused.
    await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
    await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: /^Score cases/ }).click();
    await expect(page.getByRole('heading', { name: 'Score cases', level: 1 })).toBeVisible();
    await page.getByLabel('Ground-truth mask file').setInputFiles({ name: 'old_seg.dcm', mimeType: 'application/dicom', buffer: seg });
    await expect(page.getByText(/^This DICOM-SEG was made for another series, not the one open in the viewer/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear the reference' })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('m2-refused.png') });
    expect(errors).toEqual([]);
  });
});
