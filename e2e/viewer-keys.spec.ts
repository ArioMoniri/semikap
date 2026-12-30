import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { dropFiles, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Issue #157, on the real chest CT (examples/real/chest_ct.nii.gz):
 * - F-28: the number keys 1 to 5 set the CT windows in the order the window
 *   menu lists them (5 is Brain), the menu shows each key, and on a series
 *   with no presets (the same image opened as MR) the viewer says why.
 * - Length is a button on the toolbar itself.
 * - F-27: back from MPR to one viewport, the mouse tool is the one used
 *   before MPR and Crosshairs no longer draws its reference dot.
 */

async function openChestCt(page: Page): Promise<Frame> {
  await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct.nii.gz', base64: readFileSync('examples/real/chest_ct.nii.gz').toString('base64') }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('chest_ct.nii.gz', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  return frame;
}

/** Window width and level of the active viewport. */
async function windowLevel(frame: Frame): Promise<{ width: number; level: number }> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    const vp = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
    // cornerstone keeps a window as the range [level - (width - 1) / 2, level + (width - 1) / 2].
    const { lower, upper } = vp.getProperties().voiRange;
    return { width: Math.round(upper - lower + 1), level: Math.round((upper + lower) / 2) };
  });
}

/** The mouse tool of the active viewport, and the mode of its Crosshairs tool. */
async function tools(frame: Frame): Promise<{ viewports: number; active: string; crosshairs: string }> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const s = w.services;
    const id = s.viewportGridService.getActiveViewportId();
    const vp = s.cornerstoneViewportService.getCornerstoneViewport(id);
    const g = w.cornerstoneTools.ToolGroupManager.getToolGroupForViewport(id, vp.renderingEngineId);
    return {
      viewports: s.viewportGridService.getState().viewports.size,
      active: g.getActivePrimaryMouseButtonTool() ?? '',
      crosshairs: g.hasTool('Crosshairs') ? g.getToolOptions('Crosshairs').mode : 'none',
    };
  });
}

const run = (frame: Frame, name: string, options: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  frame.evaluate(({ name, options }) => (window as any).commandsManager.runCommand(name, options), { name, options });

test('keys 1 to 5 set the CT windows as the window menu lists them, and say why on a series with none', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openChestCt(page);
  // Keys go to the viewer once it has focus (a click on the image).
  await frame.locator('.cornerstone-viewport-element').first().click();
  const want = [
    ['1', { width: 400, level: 40 }],
    ['2', { width: 1500, level: -600 }],
    ['3', { width: 150, level: 90 }],
    ['4', { width: 2500, level: 480 }],
    ['5', { width: 80, level: 40 }],
  ] as const;
  for (const [key, wl] of want) {
    await page.keyboard.press(key);
    await expect.poll(() => windowLevel(frame), { message: `key ${key}` }).toEqual(wl);
  }
  // The viewport's window menu names each preset's key.
  await frame.locator('[data-cy="windowLevelMenu-btn"]').first().click();
  await frame.getByText('Modality Window Presets').click();
  for (const name of ['Soft tissue (1)', 'Lung (2)', 'Liver (3)', 'Bone (4)', 'Brain (5)']) await expect(frame.getByText(name, { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');

  // The same image as MR: no presets, and the viewer says so.
  await page.getByLabel('Modality of the converted series').selectOption('MR');
  await expect.poll(() => frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    return s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId())?.getImageData?.()?.metadata?.Modality;
  }), { timeout: 60_000 }).toBe('MR');
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  await frame.locator('.cornerstone-viewport-element').first().click();
  await page.keyboard.press('5');
  await expect(frame.getByText('Keys 1 to 5 set CT windows. On this MR series, use the Window/Level tool to change the window.')).toBeVisible();
});

test('Length is on the toolbar itself', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openChestCt(page);
  const bar = frame.locator('[data-cy="Length"]');
  await expect(bar).toBeVisible();
  await bar.click();
  await expect.poll(async () => (await tools(frame)).active).toBe('Length');
});

test('back from MPR to one viewport, the mouse tool is the one from before MPR and Crosshairs is off', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openChestCt(page);
  await run(frame, 'setToolActiveToolbar', { toolName: 'Pan' });
  await expect.poll(async () => (await tools(frame)).active).toBe('Pan');
  await run(frame, 'setHangingProtocol', { protocolId: 'mpr' });
  await expect.poll(async () => (await tools(frame)).viewports, { timeout: 60_000 }).toBe(3);
  const inMpr = (await tools(frame)).crosshairs;
  await run(frame, 'setToolActiveToolbar', { toolName: 'Crosshairs' });
  await expect.poll(async () => (await tools(frame)).active).toBe('Crosshairs');

  await run(frame, 'setViewportGridLayout', { numRows: 1, numCols: 1 });
  await expect.poll(() => tools(frame), { timeout: 30_000 }).toEqual({ viewports: 1, active: 'Pan', crosshairs: 'Disabled' });
  await expect.poll(() => viewportInk(frame)).toBeGreaterThan(2000);

  // MPR again: Crosshairs is as the viewer sets it up for MPR, and can be chosen again.
  await run(frame, 'setHangingProtocol', { protocolId: 'mpr' });
  await expect.poll(async () => (await tools(frame)).viewports, { timeout: 60_000 }).toBe(3);
  await expect.poll(async () => (await tools(frame)).crosshairs).toBe(inMpr);
  await run(frame, 'setToolActiveToolbar', { toolName: 'Crosshairs' });
  await expect.poll(async () => (await tools(frame)).crosshairs).toBe('Active');
});

test('after the viewer frame is reloaded, back from MPR still restores the mouse tool (#157 review)', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const first = await openChestCt(page);
  await first.evaluate(() => location.reload());
  // The shell opens the study again in the new viewer document.
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 90_000 }).toBeGreaterThan(2000);
  await run(frame, 'setToolActiveToolbar', { toolName: 'Pan' });
  await expect.poll(async () => (await tools(frame)).active).toBe('Pan');
  await run(frame, 'setHangingProtocol', { protocolId: 'mpr' });
  await expect.poll(async () => (await tools(frame)).viewports, { timeout: 60_000 }).toBe(3);
  await run(frame, 'setToolActiveToolbar', { toolName: 'Crosshairs' });
  await expect.poll(async () => (await tools(frame)).active).toBe('Crosshairs');
  await run(frame, 'setViewportGridLayout', { numRows: 1, numCols: 1 });
  await expect.poll(() => tools(frame), { timeout: 30_000 }).toEqual({ viewports: 1, active: 'Pan', crosshairs: 'Disabled' });
});
