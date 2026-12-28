import { readFileSync } from 'node:fs';
import { expect, type Frame, type JSHandle, type Locator, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './example-ct';
import { attachViewerStartReport, recordViewerStart } from './viewer-start-diagnostics';

/** Helpers shared by the radiology (OHIF) specs. */

export interface DropFile {
  name: string;
  base64: string;
}

export function example(name: string): DropFile {
  return { name, base64: readFileSync(`examples/${name}`).toString('base64') };
}

/** The files as a DataTransfer in the page, ready to drop (decoded there now, not at the drop). */
export function dataTransferOf(page: Page, files: DropFile[]): Promise<JSHandle<DataTransfer>> {
  return page.evaluateHandle((list: DropFile[]) => {
    const dt = new DataTransfer();
    for (const f of list) {
      const bin = atob(f.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name));
    }
    return dt;
  }, files);
}

async function dropDataTransfer(target: Locator, dataTransfer: JSHandle<DataTransfer>): Promise<void> {
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
}

/** Drop files on an element through a DataTransfer built in the page. */
export async function dropFiles(target: Locator, files: DropFile[]): Promise<void> {
  await dropDataTransfer(target, await dataTransferOf(target.page(), files));
}

export async function ohifFrame(page: Page): Promise<Frame> {
  const handle = await page.locator('iframe[title="OHIF viewer"]').elementHandle();
  const frame = await handle!.contentFrame();
  if (!frame) throw new Error('OHIF iframe has no frame');
  return frame;
}

/** Count of non-black pixels in the active OHIF viewport canvas. */
export async function viewportInk(frame: Frame): Promise<number> {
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
 * Wait until the viewer has started ("No study open" in the top bar, or
 * `study` when the page reopens one). When it does not start in 90 s, the
 * test's report gets a "viewer start" attachment, also printed: the start
 * watchdog's decisions, the viewer frame's state, and the page's and the
 * frame's console lines, navigations and requests, recorded from this wait
 * on, and on any page opened later in the same context from when it opens
 * (e2e/fixtures/viewer-start-diagnostics.ts, #255).
 */
export async function waitForViewer(page: Page, study: string | RegExp = 'No study open'): Promise<void> {
  recordViewerStart(page);
  try {
    await expect(page.getByRole('status', { name: 'Study' })).toContainText(study, { timeout: 90_000 });
  } catch (e) {
    await attachViewerStartReport(page, 'waitForViewer: the viewer did not start in 90 s.');
    throw e;
  }
}

/**
 * Open the real chest CT (examples/real/chest_ct.nii.gz, the file of the
 * example that ships with the app) as a dropped local file, and wait until
 * the viewport shows it.
 */
export async function openChestCt(page: Page): Promise<Frame> {
  await dropFiles(page.getByTestId('image-dropzone'), [example(EXAMPLE_CT.repoPath.slice('examples/'.length))]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.dimsText);
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  return frame;
}

/** Open examples/CT_AVM.nii.gz in OHIF and wait until the viewport shows it. */
export async function openCtAvm(page: Page): Promise<Frame> {
  await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 242 × 154');
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  return frame;
}

/** The row of the example that comes with the app, in Review › Radiology › Open › Examples. */
export function shippedExampleRow(page: Page): Locator {
  return page.getByTestId('example-row').filter({ hasText: 'Comes with the app' });
}

/**
 * On Review › Radiology › Open: choose Examples and open the example that
 * comes with the app (a real CT, e2e/fixtures/example-ct.ts). Resolves when
 * the top bar names it.
 */
export async function openShippedExample(page: Page): Promise<void> {
  await page.getByRole('radio', { name: 'Examples' }).click();
  await shippedExampleRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true }).click();
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
}

/**
 * Capture files the app saves: a stand-in for the File System Access save
 * dialog that keeps the written bytes on window.__tamiasSaved.
 */
export async function captureSaves(page: Page): Promise<void> {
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
            w.__tamiasLastSaved = o.suggestedName;
          },
        };
      },
    });
  });
}

export async function savedFile(page: Page, pattern: RegExp): Promise<Buffer> {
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

/** The Add model sheet (PR 13): the one place a model is added. */
export function addModelSheet(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Add a model' });
}

/**
 * Add a model through the open Add model sheet: drop its files, wait for the
 * automatic check, then add it (`Add anyway` when the check found a problem).
 */
export async function addModelInSheet(page: Page, files: DropFile[]): Promise<void> {
  const sheet = addModelSheet(page);
  await expect(sheet).toBeVisible();
  await dropFiles(sheet.getByTestId('model-dropzone'), files);
  const save = sheet.getByTestId('add-model-save');
  await expect(save).toHaveText(/^(Add to Library|Add anyway)$/, { timeout: 30_000 });
  await save.click();
  await expect(sheet).toBeHidden({ timeout: 30_000 });
}

/** Review › Radiology › Run: add a model through the sheet; it is loaded at once. */
export async function addModelInReview(page: Page, files: DropFile[]): Promise<void> {
  await page.getByTestId('radiology-run-picker').getByTestId('run-add-model').click();
  await addModelInSheet(page, files);
}

export interface Box {
  index: number;
  slices: number[];
  x: [number, number];
  y: [number, number];
}

/**
 * A segmentation made in the viewer itself, as its brush does: OHIF creates
 * the labelmap and the voxels are set in its slice images (as in
 * e2e/label-volumes.spec.ts). TAMIAS writes nothing.
 */
export async function drawByHand(frame: Frame, name: string, boxes: Box[]): Promise<string> {
  return frame.evaluate(
    async ({ name, boxes }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const s = w.services;
      const vpId = s.viewportGridService.getActiveViewportId();
      const ds = s.displaySetService.getDisplaySetByUID(
        s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)[0]
      );
      const id: string = await s.segmentationService.createLabelmapForDisplaySet(ds, {
        label: name,
        segments: { 1: { label: 'Lesion', active: true } },
      });
      const lm = s.segmentationService.getSegmentation(id).representationData.Labelmap;
      const refIndex = new Map<string, number>(
        ds.imageIds.map((imageId: string, k: number) => [imageId, k])
      );
      lm.imageIds.forEach((segImageId: string, idx: number) => {
        const ref = lm.referencedImageIds?.[idx];
        const k = ref !== undefined ? (refIndex.get(ref) ?? -1) : idx;
        const img = w.cornerstone.cache.getImage(segImageId);
        if (!img || k < 0) return;
        const px = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
        const cols: number = img.columns ?? img.width;
        for (const b of boxes) {
          if (!b.slices.includes(k)) continue;
          for (let y = b.y[0]; y <= b.y[1]; y++)
            for (let x = b.x[0]; x <= b.x[1]; x++) px[y * cols + x] = b.index;
        }
      });
      w.cornerstoneTools.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(id);
      await s.segmentationService.addSegmentationRepresentation(vpId, { segmentationId: id });
      return id;
    },
    { name, boxes }
  );
}

/**
 * Reload the viewer's frame and wait for the new viewer document (its
 * services), so nothing is read from the old one while it unloads (an
 * evaluate there fails with "Execution context was destroyed").
 */
export async function reloadViewerFrame(page: Page, frame: Frame): Promise<Frame> {
  await frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__oldDocument = true;
    // After this evaluate has answered: the reload destroys the context it runs in.
    setTimeout(() => location.reload(), 0);
  });
  const again = await ohifFrame(page);
  await expect
    .poll(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () => again.evaluate(() => !(window as any).__oldDocument && !!(window as any).services).catch(() => false),
      { timeout: 90_000, message: 'a new viewer document' }
    )
    .toBe(true);
  return again;
}
