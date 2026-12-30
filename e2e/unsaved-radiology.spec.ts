import { expect, test, type Frame, type Page } from '@playwright/test';
import {
  captureSaves,
  drawByHand,
  dropFiles,
  ohifFrame,
  openCtAvm,
  savedFile,
  type Box,
  viewportInk,
  waitForViewer,
} from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';
import { watchDownloads } from './fixtures/download-diagnostics';

/**
 * Reload with work on a CT (issue #152, review of PR #213). The browser asks
 * first while a mask drawn by hand or a measurement is not exported, and not
 * once it is (DICOM-SEG, Measurements › Download JSON or CSV). A segmentation
 * that came with the study (a DICOM-SEG loaded with its series) is not
 * unsaved work: a study that is only looked at reloads with no question.
 *
 * The CT is examples/CT_AVM.nii.gz, a real public de-identified scan.
 */

test.use({ serviceWorkers: 'block' });
test.setTimeout(300_000);

/**
 * Answers "Leave site?": `stay` keeps the page. The app's own questions
 * (Close the open study?, #234) are answered yes.
 */
async function answerLeave(page: Page): Promise<{ asked: number; stay: boolean }> {
  const state = { asked: 0, stay: true };
  page.on('dialog', (d) => {
    if (d.type() !== 'beforeunload') return void d.accept();
    state.asked++;
    void (state.stay ? d.dismiss() : d.accept());
  });
  await answerQuestions(page);
  return state;
}

/** Ask the page to reload, as F5 would, and give it a moment to answer. */
async function pressReload(page: Page): Promise<void> {
  await page.evaluate(() => setTimeout(() => window.location.reload(), 0));
  await page.waitForTimeout(1500);
}

/**
 * A real reload: asked about (and the page stays), or not asked about (the
 * page reloads, so this ends what is open).
 */
async function expectAsked(page: Page, leave: { asked: number }, asked: boolean): Promise<void> {
  const before = leave.asked;
  await pressReload(page);
  expect(leave.asked - before).toBe(asked ? 1 : 0);
}

/**
 * Whether the page would ask before leaving now, read without leaving: the
 * same "beforeunload" event the browser sends, cancelled when the page asks.
 */
async function wouldAsk(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
}

const BOX: Box = { index: 1, slices: [40, 41, 42, 43, 44], x: [100, 119], y: [80, 99] };

/** Zip entries (stored, no compression) as files to drop. */
function unzipStored(zip: Buffer): { name: string; base64: string }[] {
  const out: { name: string; base64: string }[] = [];
  let off = 0;
  while (zip.readUInt32LE(off) === 0x04034b50) {
    const size = zip.readUInt32LE(off + 18);
    const nameLen = zip.readUInt16LE(off + 26);
    const extra = zip.readUInt16LE(off + 28);
    const name = zip.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const start = off + 30 + nameLen + extra;
    out.push({
      name: name.split('/').pop()!,
      base64: zip.subarray(start, start + size).toString('base64'),
    });
    off = start + size;
  }
  return out;
}

async function openExport(page: Page): Promise<void> {
  const tab = page.getByRole('tab', { name: 'Export' });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
}

test('a mask drawn by hand is asked about until its DICOM-SEG is saved; the SEG loaded back with its series is not', async ({
  page,
}) => {
  await captureSaves(page);
  const leave = await answerLeave(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  let frame = await openCtAvm(page);
  // Only looked at (a click on the page, so the browser may ask at all): no question.
  await page.getByRole('tab', { name: 'Open' }).click();
  expect(await wouldAsk(page)).toBe(false);

  // Drawn in the viewer, nothing written by TAMIAS: asked.
  await drawByHand(frame, 'Hand drawn', [BOX]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
  await expectAsked(page, leave, true);

  // Its DICOM-SEG saved: not asked.
  await openExport(page);
  await page.getByRole('button', { name: /DICOM-SEG/ }).click();
  const seg = await savedFile(page, /_seg\.dcm$/);
  const segName = await page.evaluate(
    () => (window as unknown as { __tamiasLastSaved?: string }).__tamiasLastSaved ?? ''
  );
  expect(await wouldAsk(page)).toBe(false);
  // A stroke after the save: asked again.
  await drawByHand(frame, 'Second', [{ ...BOX, slices: [60], index: 1 }]);
  expect(await wouldAsk(page)).toBe(true);

  // The series and the SEG opened together, then only looked at: no question.
  await page.getByRole('button', { name: /Converted DICOM series/ }).click();
  const series = unzipStored(await savedFile(page, /__dicom_series\.zip$/));
  await page.getByRole('tab', { name: 'Open' }).click();
  await dropFiles(page.getByTestId('image-dropzone'), [
    ...series,
    { name: segName, base64: seg.toString('base64') },
  ]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(
    'CT_AVM.nii.gz (CT, series 1)',
    { timeout: 120_000 }
  );
  frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  await expect(frame.getByText('Lesion').first()).toBeVisible({ timeout: 120_000 });
  await page.waitForTimeout(3000);
  expect(await wouldAsk(page)).toBe(false);

  // The viewer announces the loaded SEG's labels as changed with nothing changed in them
  // (as it may while it shows or converts a loaded SEG): still nothing to ask about.
  await loadedSegEdit(frame, 'announce');
  await page.waitForTimeout(500);
  expect(await wouldAsk(page)).toBe(false);
  // One voxel of it really changed: asked; changed back: not asked.
  await loadedSegEdit(frame, 'paint');
  await expect.poll(() => wouldAsk(page)).toBe(true);
  await loadedSegEdit(frame, 'unpaint');
  await expect.poll(() => wouldAsk(page)).toBe(false);
  await expectAsked(page, leave, false);
});

/**
 * In the viewer, on the one segmentation it holds (the loaded SEG): announce
 * its labels as changed, or set (and then clear) one voxel next to its labels
 * and announce that, as a brush stroke would.
 */
async function loadedSegEdit(frame: Frame, what: 'announce' | 'paint' | 'unpaint'): Promise<void> {
  await frame.evaluate((what) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const segs = w.services.segmentationService.getSegmentations();
    if (segs.length !== 1) throw new Error(`expected one segmentation, found ${segs.length}`);
    const id: string = segs[0].segmentationId;
    if (what !== 'announce') {
      const lm = segs[0].representationData.Labelmap;
      const marked = (w.__paintedAt ??= null) as { image: string; index: number } | null;
      if (what === 'paint') {
        for (const imageId of lm.imageIds as string[]) {
          const img = w.cornerstone.cache.getImage(imageId);
          const px = img?.voxelManager ? img.voxelManager.getScalarData() : img?.getPixelData();
          if (!px) continue;
          const at = (px as ArrayLike<number>).length
            ? Array.prototype.findIndex.call(px, (v: number) => v === 0)
            : -1;
          if (at < 0) continue;
          px[at] = 1;
          w.__paintedAt = { image: imageId, index: at };
          break;
        }
        if (!w.__paintedAt) throw new Error('no voxel to paint');
      } else if (marked) {
        const img = w.cornerstone.cache.getImage(marked.image);
        const px = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
        px[marked.index] = 0;
      }
    }
    w.cornerstoneTools.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(id);
  }, what);
}

/** One length measurement on the open CT, placed with the mouse as a reader places it. */
async function placeLength(page: Page, frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName: 'Length' });
  });
  const outer = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
  const inner = await frame.evaluate(() => {
    const c = Array.from(document.querySelectorAll('canvas')).find(
      (x) => x.width > 64 && x.height > 64
    )!;
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const v = { x: outer.x + inner.x, y: outer.y + inner.y, w: inner.w, h: inner.h };
  await page.mouse.move(v.x + v.w * 0.3, v.y + v.h * 0.4);
  await page.mouse.down();
  await page.mouse.move(v.x + v.w * 0.55, v.y + v.h * 0.45, { steps: 6 });
  await page.mouse.up();
}

test('measurements are asked about until downloaded (JSON or CSV), and again after a label is changed', async ({
  page,
}) => {
  // A download that never comes fails within a minute and says what the page did (#274).
  const downloads = await watchDownloads(page);
  const leave = await answerLeave(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await page.getByRole('button', { name: 'Show details' }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  const frame = await openCtAvm(page);

  // One length measurement, as a reader places it.
  await placeLength(page, frame);
  const row = details.getByRole('button', { name: 'Measurements: 1' });
  await expect(row).toBeVisible();
  await expectAsked(page, leave, true);

  // Downloaded as JSON: not asked.
  await row.click();
  const section = details.getByTestId('measurements');
  const json = page.waitForEvent('download', { timeout: 60_000 });
  await section.getByRole('button', { name: 'Download (JSON)' }).click();
  await json.catch((e) => downloads.explain(e, 'Download (JSON)'));
  expect(await wouldAsk(page)).toBe(false);

  // A label typed afterwards: asked again.
  await frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const svc = (window as any).services.measurementService;
    const first = svc.getMeasurements()[0];
    svc.update(first.uid, { ...first, label: 'Lesion 1' }, true);
  });
  await expect(section.getByRole('table').locator('tbody tr').first()).toContainText('Lesion 1');
  expect(await wouldAsk(page)).toBe(true);

  // Downloaded for spreadsheets (CSV): not asked.
  const csv = page.waitForEvent('download', { timeout: 60_000 });
  await section.getByRole('button', { name: 'More measurement actions' }).click();
  await page.getByRole('menuitem', { name: 'Download for spreadsheets (CSV)' }).click();
  await csv.catch((e) => downloads.explain(e, 'Download for spreadsheets (CSV)'));
  await expectAsked(page, leave, false);
});

test('a button in a section that is still opening stays where it is when scrolled to, so a press on it is a click; its menu drops over what follows (#274)', async ({
  page,
}) => {
  // On CI the Download (JSON) press began on the button and ended on the row
  // beside it: Playwright, like focus or a scroll to the button, scrolled the
  // section's clipped box while it was still opening, and the box scrolled
  // back as it grew, taking the button from under the pointer. No click, no
  // download. Here the opening is held part-way, the button is scrolled to,
  // and the opening is let go: the button must not move.
  const downloads = await watchDownloads(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await page.getByRole('button', { name: 'Show details' }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  const frame = await openCtAvm(page);
  await placeLength(page, frame);
  await expect(details.getByRole('button', { name: 'Measurements: 1' })).toBeVisible();

  const seen = await page.evaluate(async () => {
    const frameDone = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    const section = document.querySelector('[data-testid="measurements"]')!;
    const trigger = section.querySelector<HTMLButtonElement>('button[aria-controls]')!;
    trigger.click();
    let content: HTMLElement | null = null;
    let opening: Animation[] = [];
    for (let i = 0; i < 20 && opening.length === 0; i++) {
      await frameDone();
      content = document.getElementById(trigger.getAttribute('aria-controls')!);
      opening = content?.getAnimations() ?? [];
    }
    if (!content || opening.length === 0) throw new Error('the section did not animate its opening');
    // Held a fifth of the way open.
    for (const a of opening) {
      a.pause();
      a.currentTime = Number(a.effect?.getComputedTiming().duration ?? 120) * 0.2;
    }
    await frameDone();
    const button = Array.from(content.querySelectorAll('button')).find((b) => b.textContent?.includes('Download (JSON)'))!;
    const clipped = content.getBoundingClientRect().bottom < button.getBoundingClientRect().bottom;
    const before = Math.round(button.getBoundingClientRect().y);
    button.scrollIntoView({ block: 'nearest' });
    const ys = [Math.round(button.getBoundingClientRect().y)];
    for (const a of opening) a.play();
    for (let i = 0; i < 30; i++) {
      await frameDone();
      ys.push(Math.round(button.getBoundingClientRect().y));
    }
    return { clipped, before, ys: [...new Set(ys)], scrolled: content.scrollTop, open: content.getAnimations().length === 0 };
  });
  expect(seen).toEqual({ clipped: true, before: expect.any(Number), ys: [seen.before], scrolled: 0, open: true });

  // And the press itself, as long as a person's: it downloads.
  const section = details.getByTestId('measurements');
  const json = page.waitForEvent('download', { timeout: 60_000 });
  await section.getByRole('button', { name: 'Download (JSON)' }).click({ delay: 120 });
  await json.catch((e) => downloads.explain(e, 'Download (JSON)'));

  // Its menu drops over what follows the open section: the section does not move to show it.
  const table = section.getByRole('table', { name: 'Measurements' });
  const tableAt = (await table.boundingBox())!.y;
  await section.getByRole('button', { name: 'More measurement actions' }).click();
  const item = page.getByRole('menuitem', { name: 'Download for spreadsheets (CSV)' });
  await expect(item).toBeFocused();
  expect((await table.boundingBox())!.y).toBe(tableAt);
  expect(
    await item.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
    'the menu item is on top where it is drawn'
  ).toBe(true);
});
