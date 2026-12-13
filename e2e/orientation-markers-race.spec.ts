import { readFileSync } from 'node:fs';
import { expect, test, type Frame } from '@playwright/test';
import { dropFiles, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * OHIF 3.13 draws a viewport's orientation letters only when a
 * camera-modified event reaches its marker overlay. When every camera event
 * of a new viewport comes before the overlay listens (seen under load on a
 * drop-open in a fresh page, CI on #165 and #173), the letters stayed away
 * until the person scrolled or zoomed. This forces that order: in the
 * viewer, camera events are held back while the study opens, then let
 * through; the viewport draws again but its camera does not change. The
 * viewer must still show the letters (ohif/tamias-boot.js section 7).
 *
 * Real image: examples/CT_AVM.nii.gz (see examples/README.md), which opens
 * A at the top and the patient's right on screen left (e2e/nifti-orientation.spec.ts).
 */

async function markers(frame: Frame): Promise<Array<{ top: string; left: string }>> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      const out: Array<{ top: string; left: string }> = [];
      for (const [id] of s.viewportGridService.getState().viewports) {
        const vp = s.cornerstoneViewportService.getCornerstoneViewport(id);
        if (!vp) continue;
        let el: Element | null = vp.element;
        while (el && !el.querySelector('.ViewportOrientationMarkers')) el = el.parentElement;
        const text = (sel: string) => (el?.querySelector(`${sel}.orientation-marker .orientation-marker-value`)?.textContent ?? '').trim();
        out.push({ top: text('.top-mid'), left: text('.left-mid') });
      }
      return out;
    })
    .catch(() => []);
}

test('orientation letters appear when the marker overlay missed the viewport camera events', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (window === window.top) return;
    const w = window as unknown as { __holdCameraEvents: boolean; __heldCameraEvents: number };
    w.__holdCameraEvents = true;
    w.__heldCameraEvents = 0;
    // Registered before the viewer's own scripts, so it runs first.
    window.addEventListener(
      'CORNERSTONE_CAMERA_MODIFIED',
      (e) => {
        if (!w.__holdCameraEvents) return;
        w.__heldCameraEvents++;
        e.stopImmediatePropagation();
      },
      true
    );
  });
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'CT_AVM.nii.gz', base64: readFileSync('examples/CT_AVM.nii.gz').toString('base64') }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  // Every camera event of the open went by before the overlay listened: no letters.
  const held = await frame.evaluate(() => (window as unknown as { __heldCameraEvents: number }).__heldCameraEvents);
  expect(held).toBeGreaterThan(0);
  expect(await markers(frame)).toEqual([{ top: '', left: '' }]);
  // From now on the overlay hears camera events. The viewport draws again
  // (as it does when a segmentation or the next image arrives), but its
  // camera does not change, so OHIF sends none by itself.
  await frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__holdCameraEvents = false;
    for (const [id] of w.services.viewportGridService.getState().viewports) w.services.cornerstoneViewportService.getCornerstoneViewport(id)?.render();
  });
  await expect.poll(() => markers(frame), { timeout: 15_000 }).toEqual([{ top: 'A', left: 'R' }]);
  // Nothing moved: the picture is the one OHIF drew.
  expect(errors).toEqual([]);
});
