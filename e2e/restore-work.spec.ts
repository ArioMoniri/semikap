import { expect, test, type Frame, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { captureSaves, drawByHand, ohifFrame, openShippedExample, savedFile, waitForViewer, type Box } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';

/**
 * Restore your work (#152): masks not yet exported are kept on this
 * computer as they change, and after a reload the app offers them back.
 * Restore opens the study again with the masks voxel for voxel; Discard
 * removes the kept copy; exported work is not offered. After a reload the
 * page does not come back on an empty Export step.
 *
 * The study is the example that comes with the app, a real public
 * de-identified chest CT (examples/real/chest_ct.nii.gz).
 */

test.use({ serviceWorkers: 'block' });
test.setTimeout(300_000);

const BOXES: Box[] = [
  { index: 1, slices: [18, 19, 20, 21, 22], x: [100, 119], y: [80, 99] },
  { index: 1, slices: [30], x: [40, 47], y: [150, 160] },
];

/** Leaving with unsaved work asks first: say Leave. The app's own questions (#234) are answered yes too. */
async function leaveWhenAsked(page: Page): Promise<void> {
  page.on('dialog', (d) => void d.accept());
  await answerQuestions(page);
}

/** The files kept for Restore, by path, read from the browser's private storage. */
async function keptFiles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await root.getDirectoryHandle('tamias-unsaved-work');
    } catch {
      return [];
    }
    const out: string[] = [];
    type It = { entries(): AsyncIterable<[string, FileSystemHandle]> };
    for await (const [p, h] of (dir as unknown as It).entries()) {
      if (h.kind !== 'directory') continue;
      try {
        for await (const [n] of (h as unknown as It).entries()) out.push(`${p}/${n}`);
      } catch {
        // The profile's folder went with its last file (Discard) while it was read: nothing in it.
      }
    }
    return out.sort();
  });
}

/** Wait until the masks are kept (a description and its mask files). */
async function waitUntilKept(page: Page, masks: number): Promise<string[]> {
  await expect.poll(async () => (await keptFiles(page)).filter((f) => f.endsWith('.bin')).length, { timeout: 30_000 }).toBe(masks);
  return keptFiles(page);
}

/**
 * The voxels of the segmentation named `name`, in the order of the series'
 * images: how many are set and a checksum of all of them (value and place).
 */
async function voxelsOf(frame: Frame, name: string): Promise<{ set: number; sum: string; slices: number } | null> {
  return frame.evaluate((name) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const s = w.services;
    const seg = s.segmentationService.getSegmentations().find((x: { label?: string }) => x.label === name);
    if (!seg) return null;
    const lm = seg.representationData.Labelmap;
    const vpId = s.viewportGridService.getActiveViewportId();
    const ds = s.displaySetService.getDisplaySetByUID(s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)[0]);
    const order = new Map<string, number>(ds.imageIds.map((id: string, k: number) => [id, k]));
    const bySlice: (ArrayLike<number> | null)[] = new Array(ds.imageIds.length).fill(null);
    lm.imageIds.forEach((id: string, idx: number) => {
      const ref = lm.referencedImageIds?.[idx];
      const k = ref !== undefined ? (order.get(ref) ?? -1) : idx;
      const img = w.cornerstone.cache.getImage(id);
      if (k >= 0 && img) bySlice[k] = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
    });
    let set = 0;
    let h = 0x811c9dc5;
    bySlice.forEach((px, k) => {
      if (!px) return;
      for (let i = 0; i < px.length; i++) {
        const v = px[i]!;
        if (v === 0) continue;
        set++;
        h = Math.imul(h ^ k, 16777619);
        h = Math.imul(h ^ i, 16777619);
        h = Math.imul(h ^ v, 16777619);
      }
    });
    return { set, sum: (h >>> 0).toString(16), slices: bySlice.filter(Boolean).length };
  }, name);
}

async function wouldAsk(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
}

/** Open the example, draw a mask by hand in the viewer, and wait until it is kept. */
async function drawOnExample(page: Page): Promise<{ frame: Frame; before: { set: number; sum: string; slices: number } }> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openShippedExample(page);
  const frame = await ohifFrame(page);
  await drawByHand(frame, 'Hand drawn', BOXES);
  const before = (await voxelsOf(frame, 'Hand drawn'))!;
  expect(before.set).toBe(20 * 20 * 5 + 8 * 11);
  await waitUntilKept(page, 1);
  return { frame, before };
}

const offer = (page: Page) => page.getByRole('region', { name: 'Restore your work' });

test('after a reload, Restore brings back the mask drawn by hand, voxel for voxel, and not on an empty Export', async ({ page }) => {
  await leaveWhenAsked(page);
  const { before } = await drawOnExample(page);
  const kept = await keptFiles(page);
  // Hashes only: no file name, no study text.
  for (const f of kept) expect(f).toMatch(/^p-[0-9a-f]{24}\/[0-9a-f]{64}(?:-[0-9a-z]+-\d+\.bin|\.json)$/);
  // Export open when the page goes.
  await page.getByRole('tab', { name: 'Export' }).click();
  await expect(page).toHaveURL(/radiology\/export$/);

  await page.reload();
  await waitForViewer(page);
  // Nothing open yet: the step is Open, not an empty Export.
  await expect(page.getByRole('tab', { name: 'Open' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Export' })).toHaveAttribute('aria-selected', 'false');
  await expect(page).not.toHaveURL(/export/);

  await expect(offer(page)).toContainText(`Restore your work on ${EXAMPLE_CT.fileName}?`);
  await expect(offer(page)).toContainText('1 mask was not exported');
  await offer(page).getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  await expect(offer(page)).toHaveCount(0, { timeout: 60_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => voxelsOf(frame, 'Hand drawn'), { timeout: 30_000 }).toEqual(before);
  // Restored work is unsaved work again: kept, and asked about before leaving.
  expect(await wouldAsk(page)).toBe(true);
  await waitUntilKept(page, 1);
});

test('Discard removes the kept copy and it is not offered again', async ({ page }) => {
  await leaveWhenAsked(page);
  await drawOnExample(page);
  await page.reload();
  await waitForViewer(page);
  await expect(offer(page)).toBeVisible();
  await offer(page).getByRole('button', { name: 'Discard' }).click();
  await expect(offer(page)).toHaveCount(0);
  await expect.poll(() => keptFiles(page)).toEqual([]);
  await page.reload();
  await waitForViewer(page);
  // Give the check time to answer: still nothing offered.
  await page.waitForTimeout(3000);
  await expect(offer(page)).toHaveCount(0);
});

test('work that was exported is not offered after a reload', async ({ page }) => {
  await captureSaves(page);
  await drawOnExample(page);
  await page.getByRole('tab', { name: 'Export' }).click();
  await page.getByRole('button', { name: /DICOM-SEG/ }).click();
  await savedFile(page, /_seg\.dcm$/);
  await expect.poll(() => keptFiles(page)).toEqual([]);
  expect(await wouldAsk(page)).toBe(false);
  await page.reload();
  await waitForViewer(page);
  await page.waitForTimeout(3000);
  await expect(offer(page)).toHaveCount(0);
});

test('Settings › Storage › Files shows the kept copy and removes it', async ({ page }) => {
  await drawOnExample(page);
  await page.goto('/#/settings/storage');
  const files = page.locator('#setting-files');
  await expect(files.getByTestId('files-summary')).toContainText('1 unsaved mask kept');
  await files.getByRole('button', { name: 'Show' }).click();
  await expect(files.getByTestId('kept-work')).toContainText(`1 mask on ${EXAMPLE_CT.fileName}, not exported`);
  await files.getByRole('button', { name: 'Remove' }).click();
  await expect.poll(() => keptFiles(page)).toEqual([]);
  await expect(files.getByTestId('kept-work')).toHaveCount(0);
});

test('a copy an earlier visit kept is never replaced by new work: the strip says the new masks are not kept', async ({ page }) => {
  await leaveWhenAsked(page);
  await drawOnExample(page);
  const kept = await keptFiles(page);
  await page.reload();
  await waitForViewer(page);
  await expect(offer(page)).toBeVisible();
  // The same study opened by hand, and new masks drawn, without Restore.
  await openShippedExample(page);
  const frame = await ohifFrame(page);
  await drawByHand(frame, 'Second', [BOXES[1]!]);
  await expect(offer(page)).toContainText('New masks are not kept on this computer until the earlier work is restored or discarded.', {
    timeout: 30_000,
  });
  expect(await keptFiles(page)).toEqual(kept);
  // Discard: the earlier copy goes and the new masks are kept from then on.
  await offer(page).getByRole('button', { name: 'Discard' }).click();
  await expect.poll(async () => (await keptFiles(page)).filter((f) => f.endsWith('.bin')).length, { timeout: 30_000 }).toBe(1);
  expect(await keptFiles(page)).not.toEqual(kept);
  await expect(page.locator('[data-notice="keep-work"]')).toHaveCount(0);
});
