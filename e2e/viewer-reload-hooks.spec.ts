import { expect, test, type Frame, type Page } from '@playwright/test';
import { build } from 'vite';
import { drawByHand, ohifFrame, openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * Issue #220: the bridge follows each new viewer document, not only the
 * first. The viewer's frame keeps its window object when it reloads
 * (offline recovery, the viewer-start reload of #190, OhifViewer's reload),
 * so anything the bridge hooks once "per window" would stay hooked to the
 * old document only. After a reload of the frame:
 * - an error inside the viewer is still caught (Settings › Crash reports);
 * - a mask drawn by hand still counts as unsaved work (the leave question, #152);
 * - "the active viewport" is still the one OHIF just made active.
 *
 * The CT is examples/CT_AVM.nii.gz, a real public de-identified scan.
 */

test.use({ serviceWorkers: 'block' });
test.setTimeout(300_000);

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Reload the viewer's frame and wait until the shell has the study on screen again in the new document. */
async function reloadFrame(page: Page, frame: Frame): Promise<Frame> {
  await frame.evaluate(() => {
    (window as any).__oldDocument = true;
    location.reload();
  });
  const again = await ohifFrame(page);
  await expect
    .poll(() => again.evaluate(() => !(window as any).__oldDocument && !!(window as any).services).catch(() => false), {
      timeout: 90_000,
      message: 'a new viewer document',
    })
    .toBe(true);
  // The study again in the new document (on whichever slice: the first one of this CT is nearly black).
  await expect
    .poll(
      () =>
        again
          .evaluate(() => {
            const s = (window as any).services;
            const vp = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
            return Boolean(vp?.getCurrentImageId?.());
          })
          .catch(() => false),
      { timeout: 90_000, message: 'the study shown in the new viewer document' }
    )
    .toBe(true);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
  // The app keeps a freshly opened study on its middle slice for a moment (jumpToMiddleSlice).
  await page.waitForTimeout(3_000);
  return again;
}

/** Whether the page would ask before leaving now (see e2e/unsaved-radiology.spec.ts). */
async function wouldAsk(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
}

/** Messages of the crash log entries the viewer reported. */
async function viewerCrashes(page: Page): Promise<string[]> {
  await page.keyboard.press('Alt+Shift+0');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Crash reports' }).click();
  const entries = page.locator('#settings-privacy').getByRole('list', { name: 'Crash reports' }).getByTestId('crash-entry');
  return (await entries.filter({ hasText: 'Viewer error' }).allInnerTexts()).map((t) => t.replace(/\n+/g, ' '));
}

/** An uncaught error inside the viewer document. */
const throwInViewer = (frame: Frame, message: string) =>
  frame.evaluate((m) => {
    setTimeout(() => {
      throw new Error(m);
    }, 0);
  }, message);

test('an error inside the viewer is still caught after the frame reloads', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  let frame = await openCtAvm(page);
  await throwInViewer(frame, 'Viewer test failure before the reload');
  frame = await reloadFrame(page, frame);
  await throwInViewer(frame, 'Viewer test failure after the reload');
  await page.waitForTimeout(500);
  const crashes = await viewerCrashes(page);
  // Each recorded once: in the first document as in a later one, not once per listener added twice.
  for (const said of ['Viewer test failure before the reload', 'Viewer test failure after the reload']) {
    const entries = crashes.filter((e) => e.includes(said));
    expect(entries, said).toHaveLength(1);
    expect(entries[0], `${said}: recorded once`).not.toMatch(/\d+ times/);
  }
});

test('a mask drawn by hand after the frame reloads is still asked about on leave', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  let frame = await openCtAvm(page);
  // A click on the page, so the browser may ask at all.
  await page.getByRole('tab', { name: 'Open' }).click();
  frame = await reloadFrame(page, frame);
  expect(await wouldAsk(page)).toBe(false);
  await drawByHand(frame, 'Hand drawn', [{ index: 1, slices: [40, 41, 42], x: [100, 119], y: [80, 99] }]);
  await expect.poll(() => wouldAsk(page), { message: 'asked about the mask drawn after the reload' }).toBe(true);
});

let bridgeBundle = '';

test.describe('active viewport', () => {
  test.beforeAll(async () => {
    const out = await build({
      configFile: false,
      logLevel: 'silent',
      publicDir: false,
      build: { write: false, minify: false, lib: { entry: 'src/lib/ohif/bridge.ts', formats: ['iife'], name: '__tamiasBridgeModule' } },
    });
    const chunk = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : [])).find((c) => c.type === 'chunk');
    if (!chunk || chunk.type !== 'chunk') throw new Error('The bridge module did not bundle');
    bridgeBundle = chunk.code;
  });

  /** Switch to MPR and wait for its three volume viewports. */
  async function mpr(frame: Frame): Promise<void> {
    await frame.evaluate(() => (window as any).commandsManager.runCommand('toggleHangingProtocol', { protocolId: 'mpr' }));
    await expect
      .poll(
        () =>
          frame.evaluate(() => {
            const s = (window as any).services;
            return ['mpr-axial', 'mpr-sagittal', 'mpr-coronal'].every((v) => s.cornerstoneViewportService.getCornerstoneViewport(v)?.type === 'orthographic');
          }),
        { timeout: 60_000 }
      )
      .toBe(true);
    await frame.page().waitForTimeout(3_000);
  }

  /** Make a viewport active and, at once, move "the active viewport" through the bridge: which one moved. */
  const activateAndMove = (page: Page, viewportId: string) =>
    page.evaluate(async (v) => {
      const b = (window as any).__bridge;
      b.getWindow().services.viewportGridService.setActiveViewportId(v);
      return (await b.goToSlice(5)).viewportId as string;
    }, viewportId);

  test('"the active viewport" is still followed after the frame reloads', async ({ page }) => {
    await page.goto('/#/radiology');
    await waitForViewer(page);
    let frame = await openCtAvm(page);
    // A bridge on the app's viewer frame, as src/lib/ohif/instance.ts makes the app's; it outlives the reload.
    await page.evaluate(bridgeBundle);
    await page.evaluate(() => {
      const w = window as any;
      const viewer = () => (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement | null)?.contentWindow ?? null;
      w.__bridge = new w.__tamiasBridgeModule.OhifBridge(viewer, w.__TAMIAS_OHIF__, location.origin);
    });
    await page.waitForTimeout(3_000);
    await mpr(frame);
    expect(await activateAndMove(page, 'mpr-sagittal')).toBe('mpr-sagittal');
    expect(await activateAndMove(page, 'mpr-coronal')).toBe('mpr-coronal');

    frame = await reloadFrame(page, frame);
    await mpr(frame);
    // The bridge listens to the new document's announcements of the active viewport, as it did to the first one's.
    const listening = () =>
      frame.evaluate(() => {
        const g = (window as any).services.viewportGridService;
        return (g.listeners?.[g.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED] ?? []).length as number;
      });
    const before = await listening();
    expect(await activateAndMove(page, 'mpr-sagittal')).toBe('mpr-sagittal');
    expect(await listening(), 'the bridge subscribed to the new document').toBe(before + 1);
    for (const v of ['mpr-sagittal', 'mpr-coronal', 'mpr-axial', 'mpr-sagittal']) {
      expect(await activateAndMove(page, v), `made ${v} active after the reload`).toBe(v);
      await page.waitForTimeout(1_000);
    }
  });
});
