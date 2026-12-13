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
 * through, with the viewport drawing again (its camera unchanged) or not
 * drawing at all. Either way the viewer must still show the letters
 * (ohif/tamias-boot.js section 7), and nothing on screen may move.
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

/** Camera, slice and a hash of the canvas pixels of every viewport: what the person sees. */
async function picture(frame: Frame): Promise<unknown> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    const out: unknown[] = [];
    for (const [id] of s.viewportGridService.getState().viewports) {
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(id);
      if (!vp) continue;
      const c = vp.getCamera();
      const round = (v: number[] | undefined) => (v ?? []).map((x) => Math.round(x * 1e4) / 1e4);
      let hash = 0;
      for (const canvas of Array.from((vp.element as Element).querySelectorAll('canvas'))) {
        const ctx = canvas.getContext('2d');
        if (!ctx || canvas.width < 64) continue;
        const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 0; i < d.length; i += 4) hash = (hash * 31 + d[i]! + d[i + 1]! * 7 + d[i + 2]! * 13) >>> 0;
      }
      out.push({
        id,
        focalPoint: round(c.focalPoint),
        position: round(c.position),
        viewUp: round(c.viewUp),
        parallelScale: Math.round(c.parallelScale * 1e4) / 1e4,
        slice: typeof vp.getCurrentImageIdIndex === 'function' ? vp.getCurrentImageIdIndex() : null,
        hash,
      });
    }
    return out;
  });
}

/**
 * The shim looks for missing letters for two minutes after a series first
 * draws in a viewport (ohif/tamias-boot.js, MARKER_WINDOW_MS). The hold
 * below must end well inside that window, or the test would rely on how
 * slowly the study opened: the open is timed and checked.
 */
const HOLD_LIMIT_MS = 90_000;

for (const redraw of [true, false]) {
  test(`orientation letters appear when the marker overlay missed the viewport camera events (${redraw ? 'the viewport draws again' : 'nothing draws again'})`, async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      if (window === window.top) return;
      const w = window as unknown as { __holdCameraEvents: boolean; __heldCameraEvents: number; __firstRenderAt: number };
      w.__holdCameraEvents = true;
      w.__heldCameraEvents = 0;
      w.__firstRenderAt = 0;
      // Registered before the viewer's own scripts, so these run first.
      window.addEventListener('CORNERSTONE_IMAGE_RENDERED', () => (w.__firstRenderAt ||= Date.now()), true);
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
    const before = await picture(frame);
    // From now on the overlay hears camera events. OHIF sends none by itself:
    // the camera does not change. With `redraw` the viewport draws again (as
    // when a segmentation or the next image arrives); without, nothing happens.
    const holdMs = await frame.evaluate((redraw) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      w.__holdCameraEvents = false;
      if (redraw) for (const [id] of w.services.viewportGridService.getState().viewports) w.services.cornerstoneViewportService.getCornerstoneViewport(id)?.render();
      return Date.now() - w.__firstRenderAt;
    }, redraw);
    expect(holdMs).toBeLessThan(HOLD_LIMIT_MS);
    await expect.poll(() => markers(frame), { timeout: 15_000 }).toEqual([{ top: 'A', left: 'R' }]);
    // Nothing moved: same camera, slice and pixels as OHIF drew them.
    expect(await picture(frame)).toEqual(before);
    expect(errors).toEqual([]);
  });
}
