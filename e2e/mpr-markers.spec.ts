import { readFileSync } from 'node:fs';
import { expect, test, type Frame } from '@playwright/test';
import { dropFiles, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Issue #175: after a switch to MPR, each of the three panes shows its
 * orientation letters as soon as it is drawn, with no scroll, zoom or pan.
 * OHIF 3.13 draws a viewport's letters after its first camera change; the
 * bridge sends one (the camera set to itself) once a pane has its data.
 *
 * Real image: examples/real/chest_ct.nii.gz (examples/real/SOURCES.json),
 * which shows axial A/R, sagittal H/A and coronal H/R
 * (e2e/nifti-orientation.spec.ts).
 */

interface Pane {
  id: string;
  top: string;
  left: string;
  /** Milliseconds from the pane's first drawn image to its letters, -1 while either is missing. */
  delay: number;
}

/** Letters of every viewport, and how long after its first drawn image they came. */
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
        const text = (sel: string) =>
          (
            el?.querySelector(`${sel}.orientation-marker .orientation-marker-value`)?.textContent ??
            ''
          ).trim();
        const drawn = w.__firstDrawn.get(vp.element) as number | undefined;
        const lettered = w.__firstLetters.get(vp.element) as number | undefined;
        out.push({
          id,
          top: text('.top-mid'),
          left: text('.left-mid'),
          delay: drawn && lettered ? lettered - drawn : -1,
        });
      }
      return out;
    })
    .catch(() => []);
}

test('MPR panes show their orientation letters as soon as they are drawn, without a camera change', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // In the viewer: when each viewport element first draws an image, and when its letters first appear.
  await page.addInitScript(() => {
    if (window === window.top) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__firstDrawn = new Map<Element, number>();
    w.__firstLetters = new Map<Element, number>();
    window.addEventListener(
      'CORNERSTONE_IMAGE_RENDERED',
      (e) => {
        const el = e.target as Element;
        if (el && !w.__firstDrawn.has(el)) w.__firstDrawn.set(el, performance.now());
        look();
      },
      true
    );
    function look() {
      for (const el of w.__firstDrawn.keys() as Iterable<Element>) {
        if (w.__firstLetters.has(el)) continue;
        let box: Element | null = el;
        while (box && !box.querySelector('.ViewportOrientationMarkers')) box = box.parentElement;
        if (
          box
            ?.querySelector('.top-mid.orientation-marker .orientation-marker-value')
            ?.textContent?.trim()
        )
          w.__firstLetters.set(el, performance.now());
      }
    }
    // Often: the letters are text the viewer's React overlay writes.
    setInterval(() => {
      try {
        look();
      } catch {
        /* the page is still starting */
      }
    }, 10);
  });
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await dropFiles(page.getByTestId('image-dropzone'), [
    {
      name: 'chest_ct.nii.gz',
      base64: readFileSync('examples/real/chest_ct.nii.gz').toString('base64'),
    },
  ]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', {
    timeout: 120_000,
  });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

  // MPR, then nothing: no scroll, zoom, pan or camera call from here.
  await frame.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).commandsManager.runCommand('setHangingProtocol', { protocolId: 'mpr' })
  );
  let last: Pane[] = [];
  await expect
    .poll(
      async () => {
        last = await panes(frame);
        return last.length === 3 && last.every((p) => p.top && p.left);
      },
      { timeout: 60_000 }
    )
    .toBe(true);
  const by = (re: RegExp) => last.find((p) => re.test(p.id))!;
  expect(by(/axial/)).toMatchObject({ top: 'A', left: 'R' });
  expect(by(/sagittal/)).toMatchObject({ top: 'H', left: 'A' });
  expect(by(/coronal/)).toMatchObject({ top: 'H', left: 'R' });
  // As soon as drawn: well before the boot shim's first look (300 ms after the first image, ohif/tamias-boot.js section 7).
  for (const p of last) expect(p.delay, p.id).toBeGreaterThanOrEqual(0);
  for (const p of last) expect(p.delay, p.id).toBeLessThan(250);
  expect(errors).toEqual([]);
});
