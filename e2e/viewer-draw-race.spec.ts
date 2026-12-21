import { expect, test, type Page } from '@playwright/test';
import { dropFiles, example, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';
import { shownError } from './fixtures/notices';
import { answerQuestions } from './fixtures/ask';

/**
 * #112: under load OHIF could finish an open with the series in the viewport
 * and its image loaded, but nothing drawn. The shell named the study and the
 * viewer stayed black, with no message. Here the viewer document stops
 * drawing its canvases (each copy to the screen paints black instead), on a
 * CPU slowed 4×: the open must restart the viewer and show the study, or say
 * plainly that it could not. A viewer that draws nothing because it gets no
 * animation frames (a background tab) is waited for, not restarted.
 */

const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const NOT_DRAWN = 'The viewer loaded the study but did not draw it, even after restarting.';

/**
 * Run in a viewer document: from now on it paints black where it would copy
 * a rendered image to the screen, and counts those copies on the shell.
 */
function paintBlack() {
  if (!location.pathname.startsWith('/ohif')) return;
  const top = window.parent as unknown as { __undrawn?: number };
  CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D) {
    this.fillStyle = '#000';
    this.fillRect(0, 0, this.canvas.width, this.canvas.height);
    top.__undrawn = (top.__undrawn ?? 0) + 1;
  };
}

/**
 * Stop the current viewer document drawing; with `everyDocument`, also each
 * one that replaces it (the viewer restarting).
 */
async function stopDrawing(page: Page, everyDocument: boolean) {
  if (everyDocument) await page.context().addInitScript(paintBlack);
  await (await ohifFrame(page)).evaluate(paintBlack);
}

const undrawn = (page: Page) => page.evaluate(() => (window as unknown as { __undrawn?: number }).__undrawn ?? 0);

async function slowCpu(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
}

test.describe('a study the viewer did not draw', () => {
  test.setTimeout(240_000);

  test('opened after another study: the viewer restarts and shows it', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await slowCpu(page);
    await openCtAvm(page);

    await stopDrawing(page, false);
    // A second, different real CT (issue #143).
    await dropFiles(page.getByTestId('image-dropzone'), [example('real/chest_ct.nii.gz')]);
    await expect(study(page)).toContainText('chest_ct.nii.gz', { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 30_000 }).toBeGreaterThan(2000);
    // The first document did paint black: the check above saw the restart's work.
    expect(await undrawn(page)).toBeGreaterThan(0);
    await expect(page.getByText(NOT_DRAWN)).toHaveCount(0);
  });

  test('not drawn in a fresh viewer either: the open fails and says so', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await slowCpu(page);
    await openCtAvm(page);

    await stopDrawing(page, true);
    await dropFiles(page.getByTestId('image-dropzone'), [example('real/chest_ct.nii.gz')]);
    await expect(shownError(page, `Could not open the image: ${NOT_DRAWN}`)).toBeVisible({ timeout: 120_000 });
    // Neither study is named: the viewer let go of the first and did not draw the second.
    await expect(study(page)).toContainText('No study open');
    expect(await undrawn(page)).toBeGreaterThan(0);
  });

  test('a viewer that gets no animation frames for a while (a background tab) is waited for, not restarted', async ({ page }) => {
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await slowCpu(page);
    const frame = await ohifFrame(page);
    // As in a background tab: animation frames are held, so cornerstone draws nothing.
    await frame.evaluate(() => {
      const w = window as unknown as Record<string, unknown> & { requestAnimationFrame: (cb: FrameRequestCallback) => number };
      const held: FrameRequestCallback[] = [];
      w.__firstDocument = true;
      w.__held = held;
      w.__raf = w.requestAnimationFrame;
      w.requestAnimationFrame = (cb) => held.push(cb);
    });
    // A real CT (issue #143).
    await dropFiles(page.getByTestId('image-dropzone'), [example('real/chest_ct.nii.gz')]);
    await expect
      .poll(() =>
        frame.evaluate(() => {
          const w = window as unknown as { services?: { displaySetService: { getActiveDisplaySets(): Array<{ Modality?: string }> } } };
          return !!w.services?.displaySetService.getActiveDisplaySets().some((d) => d.Modality === 'CT');
        })
      )
      .toBe(true);
    // Well past the 3 s a drawing viewer may stay blank.
    await page.waitForTimeout(8_000);
    expect(await frame.evaluate(() => (window as unknown as { __firstDocument?: boolean }).__firstDocument)).toBe(true);
    await expect(page.getByText(NOT_DRAWN)).toHaveCount(0);

    // Back in the foreground: the held frames run and the study shows, in the same document.
    await frame.evaluate(() => {
      const w = window as unknown as { __held: FrameRequestCallback[]; __raf: typeof requestAnimationFrame; requestAnimationFrame: typeof requestAnimationFrame };
      w.requestAnimationFrame = w.__raf;
      for (const cb of w.__held.splice(0)) w.requestAnimationFrame(cb);
    });
    await expect(study(page)).toContainText('chest_ct.nii.gz', { timeout: 60_000 });
    await expect.poll(() => viewportInk(frame), { timeout: 30_000 }).toBeGreaterThan(2000);
    expect(await frame.evaluate(() => (window as unknown as { __firstDocument?: boolean }).__firstDocument)).toBe(true);
    await expect(page.getByText(NOT_DRAWN)).toHaveCount(0);
  });
});
