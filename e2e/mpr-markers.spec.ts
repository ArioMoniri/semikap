import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { dropFiles, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Issue #175: after a switch to MPR, each of the three panes shows its
 * orientation letters as soon as it is drawn, with no scroll, zoom or pan.
 * OHIF 3.13 draws a viewport's letters after a camera change its marker
 * overlay hears; the bridge sends one (the camera set to itself) once the
 * overlay is there (src/lib/ohif/bridge.ts, showMarkersOnMount).
 *
 * The boot shim (ohif/tamias-boot.js section 7) also gives missing letters a
 * camera event, 300 ms later. Here it is served with that look switched off,
 * so the letters can only come from the bridge: no clock is involved, and the
 * test fails without the bridge's fix however fast or slow the machine.
 *
 * Also: a second MPR entry, and MPR after the viewer's frame was reloaded
 * (the bridge follows each new viewer document).
 *
 * Real image: examples/real/chest_ct.nii.gz (examples/real/SOURCES.json),
 * which shows axial A/R, sagittal H/A and coronal H/R
 * (e2e/nifti-orientation.spec.ts).
 */

test.use({ serviceWorkers: 'block' });

interface Pane {
  id: string;
  top: string;
  left: string;
}

/** Letters of every viewport. */
async function panes(frame: Frame): Promise<Pane[]> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const out: Pane[] = [];
      for (const [id] of w.services.viewportGridService.getState().viewports) {
        const vp = w.services.cornerstoneViewportService.getCornerstoneViewport(id);
        if (!vp) continue;
        let el: Element | null = vp.element;
        while (el && !el.querySelector('.ViewportOrientationMarkers')) el = el.parentElement;
        const text = (sel: string) => (el?.querySelector(`${sel}.orientation-marker .orientation-marker-value`)?.textContent ?? '').trim();
        out.push({ id, top: text('.top-mid'), left: text('.left-mid') });
      }
      return out;
    })
    .catch(() => []);
}

const run = (frame: Frame, name: string, options: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  frame.evaluate(({ name, options }) => (window as any).commandsManager.runCommand(name, options), { name, options });

/** Switch to MPR and, with no camera call, wait for the three panes' letters. */
async function mprLetters(frame: Frame, where: string): Promise<void> {
  await run(frame, 'setHangingProtocol', { protocolId: 'mpr' });
  const letters = async () => {
    const by = new Map((await panes(frame)).map((p) => [p.id.replace(/^mpr-/, ''), `${p.top}/${p.left}`]));
    return { axial: by.get('axial'), sagittal: by.get('sagittal'), coronal: by.get('coronal'), panes: by.size };
  };
  await expect
    .poll(letters, { timeout: 30_000, message: `${where}: letters on all three panes` })
    .toEqual({ axial: 'A/R', sagittal: 'H/A', coronal: 'H/R', panes: 3 });
}

async function openChestCt(page: Page): Promise<Frame> {
  // The boot shim without its own look for missing letters.
  await page.route('**/ohif/tamias-boot.js', async (route) => {
    const res = await route.fetch();
    const body = await res.text();
    const off = body.replace('var MARKER_CHECKS_MS = [300, 1000, 2000, 4000];', 'var MARKER_CHECKS_MS = [3600000];');
    if (off === body) throw new Error('the boot shim no longer schedules its look as this test expects');
    await route.fulfill({ response: res, body: off });
  });
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct.nii.gz', base64: readFileSync('examples/real/chest_ct.nii.gz').toString('base64') }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  return frame;
}

test('MPR panes show their orientation letters without a camera change, also on a second MPR', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const frame = await openChestCt(page);
  await mprLetters(frame, 'first MPR');
  // Back to one viewport, then MPR again: new panes, letters again.
  await run(frame, 'setViewportGridLayout', { numRows: 1, numCols: 1 });
  await expect.poll(async () => (await panes(frame)).length).toBe(1);
  await mprLetters(frame, 'second MPR');
  expect(errors).toEqual([]);
});

test('MPR letters also after the viewer frame is reloaded', async ({ page }) => {
  test.setTimeout(240_000);
  const frame = await openChestCt(page);
  await frame.evaluate(() => location.reload());
  // The shell opens the study again in the new viewer document.
  const again = await ohifFrame(page);
  await expect.poll(() => viewportInk(again), { timeout: 90_000 }).toBeGreaterThan(2000);
  await mprLetters(again, 'MPR after a reload');
});
