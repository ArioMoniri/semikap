import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { dropFiles, example, ohifFrame, openCtAvm, viewportInk, waitForViewer, type DropFile } from './fixtures/ohif';
import { radiologyMain, radiologyShown, settledPanels, viewerPanels, type ViewerPanels } from './fixtures/layout';

/**
 * Issue #139: the viewer's layout after leaving Review and coming back
 * (L-01), and the small findings around it (L-04, L-05, L-07, L-08).
 *
 * Before the fix a hidden Radiology workspace was `display: none`. The
 * viewer's frame then had no layout, its panel group measured 0 px wide, and
 * the panel sizes OHIF computed from that stayed after the return: 33 / 754 /
 * 280 px (Studies strip, image, segmentation panel) became 787 / 271 / 9.
 *
 * The radiology tests open the real head and neck CT that comes with the
 * app (examples/CT_AVM.nii.gz). The pathology test opens the real example
 * slide the app ships.
 */

// The one-off "ready to work offline" card is not part of any screen measured here.
// 1440x900 is the window the issue's numbers were measured in.
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const NOT_DRAWN = 'The viewer loaded the study but did not draw it';

async function openStudy(page: Page): Promise<Frame> {
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  return openCtAvm(page);
}

/** Each column within 2 px of where it was (acceptance criterion 16). */
function expectSamePanels(now: ViewerPanels, before: ViewerPanels, when: string) {
  for (const k of ['left', 'image', 'right', 'frame'] as const) {
    expect(Math.abs(now[k] - before[k]), `${k} ${when}: ${now[k]} px, was ${before[k]} px`).toBeLessThanOrEqual(2);
  }
}

/** Count what the viewer copies to its canvases from now on (a drawn frame is a drawImage). */
async function countDraws(frame: Frame): Promise<() => Promise<number>> {
  await frame.evaluate(() => {
    const w = window as unknown as { __draws?: number; __drawPatched?: boolean };
    w.__draws = 0;
    if (w.__drawPatched) return;
    w.__drawPatched = true;
    const original = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      w.__draws = (w.__draws ?? 0) + 1;
      return (original as (...a: unknown[]) => void).apply(this, args);
    } as typeof original;
  });
  return () => frame.evaluate(() => (window as unknown as { __draws?: number }).__draws ?? 0);
}

test.describe('the viewer after leaving Review and coming back (#139, L-01)', () => {
  test.setTimeout(300_000);

  test('criterion 16: the image panel is within 2 px of its width before leaving, from every other view', async ({ page }) => {
    const frame = await openStudy(page);
    const before = await settledPanels(frame);
    // A study open at 1440 px: the image has the room, the viewer's own panels are strips.
    expect(before.image).toBeGreaterThanOrEqual(480);
    expect(before.left).toBeLessThan(40);
    const inkBefore = await viewportInk(frame);

    const leave: Array<[string, () => Promise<void>]> = [
      ['Home', () => rail(page).getByRole('button', { name: 'Home', exact: true }).click()],
      ['Pathology', () => page.keyboard.press('Alt+Shift+2')],
      ['Evaluate', () => rail(page).getByRole('button', { name: 'Evaluate', exact: true }).click()],
      ['Settings', () => rail(page).getByRole('button', { name: 'Settings', exact: true }).click()],
    ];
    for (const [where, go] of leave) {
      await go();
      await expect.poll(() => radiologyShown(page), { message: `Radiology hidden on ${where}` }).toBe(false);
      await expect(page.getByRole('main', { name: 'Radiology' })).toHaveCount(0);
      // Hidden, the viewer keeps the size it has on screen: nothing to save wrongly.
      await page.waitForTimeout(600);
      expectSamePanels(await viewerPanels(frame), before, `while ${where} is shown`);

      await page.keyboard.press('Alt+Shift+1');
      await expect.poll(() => radiologyShown(page)).toBe(true);
      expectSamePanels(await settledPanels(frame), before, `after returning from ${where}`);
      // And still the same picture, not a blank or a re-fitted one.
      await expect.poll(() => viewportInk(frame)).toBeGreaterThan(inkBefore * 0.9);
      expect(await viewportInk(frame)).toBeLessThan(inkBefore * 1.1);
    }
    await expect(study(page)).toContainText('CT_AVM.nii.gz');
  });

  test('the window resized while Review is hidden: the viewer follows, and its panels stay strips', async ({ page }) => {
    const frame = await openStudy(page);
    const before = await settledPanels(frame);
    await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
    await expect.poll(() => radiologyShown(page)).toBe(false);

    for (const size of [
      { width: 1920, height: 1080 },
      { width: 1024, height: 768 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(size);
      const hidden = await settledPanels(frame);
      const box = await page.locator('iframe[title="OHIF viewer"]').evaluate((el) => el.getBoundingClientRect().width);
      expect(hidden.frame, `frame at ${size.width}`).toBeCloseTo(box, 0);
      expect(hidden.left, `Studies strip at ${size.width}`).toBeCloseTo(before.left, 0);
      expect(hidden.right, `segmentation strip at ${size.width}`).toBeCloseTo(before.right, 0);
      expect(hidden.image, `image at ${size.width}`).toBeGreaterThanOrEqual(480);
      // The three columns fill the frame (the rest is two resize handles).
      expect(hidden.frame - hidden.left - hidden.image - hidden.right).toBeLessThanOrEqual(12);
    }

    await page.keyboard.press('Alt+Shift+1');
    await expect.poll(() => radiologyShown(page)).toBe(true);
    expectSamePanels(await settledPanels(frame), before, 'back at 1440 px');
    await expect.poll(() => viewportInk(frame)).toBeGreaterThan(2000);
  });

  test('a hidden Review cannot be focused, clicked or read, and draws nothing', async ({ page }) => {
    const frame = await openStudy(page);
    await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
    const home = page.getByRole('main', { name: 'Home' });
    await expect(home).toBeVisible();

    const main = radiologyMain(page);
    await expect(main).toHaveCSS('visibility', 'hidden');
    await expect(main).toHaveAttribute('aria-hidden', 'true');
    // The modal layers count on nothing in the page being inert once they close (e2e/command-palette.spec.ts).
    await expect(page.locator('[inert]')).toHaveCount(0);
    await expect(main).toBeHidden();
    // Not in the accessibility tree: neither the workspace nor anything in it.
    await expect(page.getByRole('main', { name: 'Radiology' })).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: 'Radiology steps' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Image viewer' })).toHaveCount(0);
    // Its panels' content is not laid out at all (only their columns are kept).
    await expect(page.getByRole('tab', { name: 'Run', includeHidden: true }).first()).toBeHidden();
    expect(await main.locator('aside > *').evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).length)).toBe(0);

    // A click where the viewer is lands on Home, not on the viewer under it.
    const hit = await page.evaluate(() => {
      const f = document.querySelector('iframe[title="OHIF viewer"]')!.getBoundingClientRect();
      const el = document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2);
      return { inRadiology: !!el?.closest('main[data-view="radiology"]'), inHome: !!el?.closest('main[data-view="home"]') };
    });
    expect(hit).toEqual({ inRadiology: false, inHome: true });

    // Tab never enters it, the viewer's frame included.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const a = document.activeElement;
        return a?.tagName === 'IFRAME' || !!a?.closest('main[data-view="radiology"]');
      });
      expect(inside, `Tab ${i + 1}`).toBe(false);
    }

    // A script in the viewer cannot take focus either (OHIF focuses its viewport after an open).
    const stolen = await frame.evaluate(() => {
      const target = document.querySelector<HTMLElement>('button, [tabindex]');
      target?.focus();
      return { inert: document.documentElement.hasAttribute('inert'), focused: !!target && document.activeElement === target };
    });
    expect(stolen).toEqual({ inert: true, focused: false });
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');

    // Keys go to the page on screen: nothing reaches the viewer.
    await frame.evaluate(() => {
      const w = window as unknown as { __keys?: number };
      w.__keys = 0;
      window.addEventListener('keydown', () => void (w.__keys = (w.__keys ?? 0) + 1), true);
    });
    await home.focus();
    for (const key of ['w', 'ArrowDown', 'Space', 'r']) await page.keyboard.press(key);
    expect(await frame.evaluate(() => (window as unknown as { __keys?: number }).__keys)).toBe(0);

    // Nothing is drawn while it is hidden: no frame of the viewport is rendered.
    const draws = await countDraws(frame);
    await page.waitForTimeout(3_000);
    expect(await draws()).toBe(0);

    // Shown again it takes focus, clicks and keys as before.
    await page.keyboard.press('Alt+Shift+1');
    await expect(page.getByRole('main', { name: 'Radiology' })).toBeFocused();
    await expect(main).toHaveCSS('visibility', 'visible');
    await expect(main).not.toHaveAttribute('aria-hidden', 'true');
    expect(await frame.evaluate(() => document.documentElement.hasAttribute('inert'))).toBe(false);
    await expect(page.getByRole('tab', { name: 'Run' })).toBeVisible();
  });

  test('leaving by shortcut from inside the viewer takes focus out of it', async ({ page }) => {
    const frame = await openStudy(page);
    await page.locator('iframe[title="OHIF viewer"]').evaluate((el: HTMLIFrameElement) => {
      el.focus();
      el.contentWindow?.focus();
    });
    await expect(page.locator('iframe[title="OHIF viewer"]')).toBeFocused();
    await page.waitForTimeout(100);
    await page.frameLocator('iframe[title="OHIF viewer"]').locator('body').press('Alt+Shift+3');
    await expect(page.locator('main[data-view="evaluate"]')).toBeFocused();
    expect(await frame.evaluate(() => document.hasFocus())).toBe(false);
  });

  test('a study opened just before leaving is drawn while Review is hidden, and is there on return', async ({ page }) => {
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    const frame = await ohifFrame(page);
    await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
    await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
    // The viewer has its real size while hidden, so the open finishes as it would on screen.
    await expect.poll(() => viewportInk(frame), { timeout: 150_000 }).toBeGreaterThan(2000);
    await expect(page.getByText(NOT_DRAWN)).toHaveCount(0);

    await page.keyboard.press('Alt+Shift+1');
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 60_000 });
    const panels = await settledPanels(frame);
    expect(panels.image).toBeGreaterThanOrEqual(480);
    expect(panels.left).toBeLessThan(40);
    await expect(page.getByText(NOT_DRAWN)).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

/** The real chest CT (examples/real, CC BY 4.0; see examples/real/README.md). */
const chestCt = (): DropFile => ({ name: 'chest_ct.nii.gz', base64: readFileSync('examples/real/chest_ct.nii.gz').toString('base64') });

/** What the keyboard can change in the viewer: slice, window/level and the active tool. */
async function viewerState(frame: Frame): Promise<{ slice: number; voi: string; tool: string }> {
  return frame.evaluate(() => {
    type Vp = { getCurrentImageIdIndex?(): number; getProperties?(): { voiRange?: { lower: number; upper: number } } };
    const s = (window as unknown as { services: Record<string, any> }).services; // eslint-disable-line @typescript-eslint/no-explicit-any
    const id = s.viewportGridService.getActiveViewportId();
    const vp = s.cornerstoneViewportService.getCornerstoneViewport(id) as Vp;
    const voi = vp.getProperties?.().voiRange;
    return {
      slice: vp.getCurrentImageIdIndex?.() ?? -1,
      voi: voi ? `${Math.round(voi.lower)}/${Math.round(voi.upper)}` : '',
      tool: String(s.toolGroupService.getToolGroupForViewport(id)?.getActivePrimaryMouseButtonTool?.() ?? ''),
    };
  });
}

/** Note, from now on, whether the viewer's frame ever had the page's focus. */
async function watchFrameFocus(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    const w = window as unknown as { __frameFocused?: boolean; __frameWatch?: number };
    w.__frameFocused = false;
    window.clearInterval(w.__frameWatch);
    // The page's active element, or the frame's own document (Chromium can give the frame the keys and still report the field).
    const check = () => {
      const f = document.querySelector<HTMLIFrameElement>('iframe[title="OHIF viewer"]');
      if (document.activeElement === f || f?.contentDocument?.hasFocus()) w.__frameFocused = true;
    };
    w.__frameWatch = window.setInterval(check, 20);
    window.addEventListener('blur', () => setTimeout(check), true);
  });
  return () => page.evaluate(() => (window as unknown as { __frameFocused?: boolean }).__frameFocused ?? false);
}

test.describe('a hidden Review never takes the keyboard (#139 review, H1)', () => {
  test.setTimeout(300_000);
  const KEYS = ['ArrowDown', 'ArrowDown', 'PageDown', 'ArrowUp'];

  test('a study that finishes opening while Settings is shown leaves the keys with the field being typed in', async ({ page }) => {
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    const frame = await ohifFrame(page);
    await dropFiles(page.getByTestId('image-dropzone'), [chestCt()]);
    await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await expect.poll(() => radiologyShown(page)).toBe(false);
    const field = page.getByRole('searchbox', { name: 'Search settings' });
    await field.click();
    const frameFocused = await watchFrameFocus(page);

    // The open finishes while Review is hidden (the viewer is laid out, so it draws).
    await expect.poll(() => viewportInk(frame), { timeout: 150_000 }).toBeGreaterThan(2000);
    // The open's last step (the viewer's slice and focus) is a moment after the first picture.
    await page.waitForTimeout(2_000);
    const before = await viewerState(frame);
    await page.keyboard.type('abc');
    for (const key of KEYS) await page.keyboard.press(key);
    await page.waitForTimeout(500);

    await expect(field).toHaveValue('abc');
    await expect(field).toBeFocused();
    expect(await frameFocused()).toBe(false);
    expect(await frame.evaluate(() => document.hasFocus())).toBe(false);
    expect(await viewerState(frame)).toEqual(before);

    // Back in Review the study is there and, as after an open on screen, the viewer has the keys.
    await rail(page).getByRole('button', { name: 'Review', exact: true }).click();
    await expect(study(page)).toContainText('chest_ct.nii.gz');
    await expect.poll(() => frame.evaluate(() => document.hasFocus())).toBe(true);
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await viewerState(frame)).slice).not.toBe(before.slice);
  });

  test("the viewer's own window.focus() while Review is hidden gives the focus straight back", async ({ page }) => {
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    await dropFiles(page.getByTestId('image-dropzone'), [chestCt()]);
    await expect(study(page)).toContainText('chest_ct.nii.gz', { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    // An open made on screen gives the viewer the keys (as before #139).
    await expect.poll(() => frame.evaluate(() => document.hasFocus())).toBe(true);

    await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await expect.poll(() => radiologyShown(page)).toBe(false);
    const field = page.getByRole('searchbox', { name: 'Search settings' });
    await field.click();
    const frameFocused = await watchFrameFocus(page);
    const before = await viewerState(frame);

    // A script in the viewer focuses its own window, as OHIF does after an open.
    await frame.evaluate(() => window.focus());
    await page.waitForTimeout(300);
    await expect(field).toBeFocused();
    await page.keyboard.type('xyz');
    for (const key of KEYS) await page.keyboard.press(key);
    await page.waitForTimeout(500);

    await expect(field).toHaveValue('xyz');
    expect(await frameFocused()).toBe(false);
    expect(await viewerState(frame)).toEqual(before);

    // On Home, with nothing focused but the page, focus goes back to the view on screen.
    await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page.getByRole('main', { name: 'Home' })).toBeFocused();
    await frame.evaluate(() => window.focus());
    await page.waitForTimeout(300);
    await expect(page.getByRole('main', { name: 'Home' })).toBeFocused();
    expect(await frameFocused()).toBe(false);
    for (const key of KEYS) await page.keyboard.press(key);
    expect(await viewerState(frame)).toEqual(before);
  });
});

test('Pathology keeps the slide where it was after leaving and coming back', async ({ page }) => {
  await page.goto('/#/review/pathology/open');
  const viewer = page.getByTestId('pathology-viewer');
  await expect(viewer).toBeVisible();
  // The real example slide that comes with the app (CPTAC-COAD, CC BY 4.0).
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
  const box = (await viewer.boundingBox())!;
  // Zoom in off-centre so a reset or a re-fit would show.
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
  await page.mouse.wheel(0, -300);
  // The middle of the slide view, clear of the toolbar, the readouts and the navigator.
  const clip = { x: box.x + 150, y: box.y + 120, width: box.width - 420, height: box.height - 340 };
  const picture = async () => {
    await page.mouse.move(2, 2);
    let last = '';
    await expect
      .poll(async () => {
        await page.waitForTimeout(300);
        const now = (await page.screenshot({ clip })).toString('base64');
        const same = now === last;
        last = now;
        return same;
      })
      .toBe(true);
    return last;
  };
  const before = await picture();
  const canvasBefore = await viewer.locator('canvas').first().evaluate((c: HTMLCanvasElement) => [c.width, c.height]);

  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('main', { name: 'Pathology' })).toHaveCount(0);
  await page.keyboard.press('Alt+Shift+2');
  await expect(viewer).toBeVisible();

  expect(await viewer.locator('canvas').first().evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual(canvasBefore);
  expect((await viewer.boundingBox())!.width).toBeCloseTo(box.width, 0);
  // The same pixels: zoom and position are as they were.
  const difference = await page.evaluate(
    async ([a, b]) => {
      const read = async (b64: string) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [p, q] = [await read(a!), await read(b!)];
      if (p.length !== q.length) return 255;
      let sum = 0;
      for (let i = 0; i < p.length; i++) sum += Math.abs(p[i]! - q[i]!);
      return sum / p.length;
    },
    [before, await picture()]
  );
  // Mean difference per channel, of 255: the same view (a re-fitted one differs by 20 or more).
  expect(difference).toBeLessThan(1);
});

test('the viewer header does not repeat the app name (L-04)', async ({ page }) => {
  test.setTimeout(240_000);
  const frame = await openStudy(page);
  // One wordmark on the page: the top bar's.
  await expect(page.getByRole('button', { name: 'TAMIAS Home' })).toHaveText('TAMIAS');
  await expect(frame.getByText('TAMIAS', { exact: true })).toHaveCount(0);
  expect(await frame.evaluate(() => document.body.innerText.includes('TAMIAS'))).toBe(false);
  // The slot is ours and empty, so OHIF's own logo does not come back either.
  const slot = frame.locator('[data-tamias-logo-slot]');
  await expect(slot).toHaveCount(1);
  expect(await slot.evaluate((el) => ({ text: el.textContent, children: el.childElementCount }))).toEqual({ text: '', children: 0 });
  await expect(frame.locator('[data-cy="return-to-work-list"] svg')).toHaveCount(0);
});

test('the rail tooltip waits on hover, goes away on click and stays away (L-05)', async ({ page }) => {
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  const review = rail(page).getByRole('button', { name: 'Review', exact: true });
  // The shortcut is shown in the status bar, under the rail (#138, F-23).
  const tip = page.getByRole('contentinfo', { name: 'Status' }).getByRole('tooltip');

  await review.hover();
  // 600 ms before it shows on hover.
  const hovered = Date.now();
  await page.waitForTimeout(300);
  if (Date.now() - hovered < 550) await expect(tip).toHaveCount(0);
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText('Alt+Shift+1 Radiology · Alt+Shift+2 Pathology');

  // The click opens Review; the pointer is still on the item, and the tooltip is gone.
  await review.click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(tip).toBeHidden();
  await page.waitForTimeout(900);
  await expect(tip).toBeHidden();
  // Nothing covers the side panel's first rows.
  const panel = page.getByRole('complementary', { name: 'Radiology panel' });
  for (const target of [panel.getByRole('tab', { name: 'Open' }), panel.getByRole('radio', { name: 'Local' }), panel.getByText('Open files')]) {
    await expect(target).toBeVisible();
    const covered = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + Math.min(r.width / 2, 8), r.top + r.height / 2);
      return !(top === el || el.contains(top) || top?.contains(el));
    });
    expect(covered).toBe(false);
  }

  // Away and back: it shows again.
  await page.mouse.move(700, 500);
  await review.hover();
  await expect(tip).toBeVisible();

  // On keyboard focus it shows at once.
  await page.mouse.move(700, 500);
  await rail(page).getByRole('button', { name: 'Home', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(review).toBeFocused();
  // At once: no wait on keyboard focus.
  await expect(tip).toBeVisible({ timeout: 300 });
  // Enter puts it away like a click does (the same item: its panel toggles, focus stays).
  await page.keyboard.press('Enter');
  await expect(tip).toBeHidden();
});

test('the top bar keeps the file name and never cuts the dimensions (L-07, #270)', async ({ page }) => {
  test.setTimeout(240_000);
  await openStudy(page);
  const status = study(page);
  const full = 'CT_AVM.nii.gz · CT · 256 × 242 × 154 · 0.72 × 0.72 × 1.00 mm';
  const measure = () =>
    status.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const name = el.querySelector<HTMLElement>('[data-study-name]')!;
      const details = el.querySelector<HTMLElement>('[data-study-details]')!;
      const n = name.getBoundingClientRect();
      const d = details.getBoundingClientRect();
      return {
        nameWidth: n.width,
        nameCut: name.scrollWidth > name.clientWidth,
        nameInside: n.left >= box.left - 0.5 && n.right <= box.right + 0.5,
        // On the name's line and whole, whole on a second line below it (#270), or wrapped out of the box: never cut.
        details:
          d.top >= box.bottom - 0.5
            ? 'dropped'
            : d.left >= n.right && d.right <= box.right + 0.5
              ? 'whole'
              : d.top >= n.bottom - 0.5 && d.bottom <= box.bottom + 0.5 && d.right <= box.right + 0.5
                ? 'below'
                : 'cut',
        inHeader: box.right <= document.querySelector('header')!.getBoundingClientRect().right,
      };
    });

  // Wide: name and details, both whole.
  expect(await measure()).toMatchObject({ nameCut: false, nameInside: true, details: 'whole' });
  await expect(status).toHaveAttribute('title', full);

  // The matrix's narrower windows (CSS px): the details go first, whole; the name stays.
  for (const width of [1024, 911, 853, 819, 683]) {
    await page.setViewportSize({ width, height: 700 });
    const m = await measure();
    expect(m.details, `details at ${width}`).not.toBe('cut');
    expect(m.nameInside, `name inside at ${width}`).toBe(true);
    expect(m.inHeader, `inside the top bar at ${width}`).toBe(true);
    // While the details are shown the name is never the one that is cut.
    if (m.details === 'whole') expect(m.nameCut, `name whole at ${width}`).toBe(false);
    await expect(status).toHaveAttribute('title', full);
    // The whole text is still there to be read out.
    await expect(status).toContainText('256 × 242 × 154');
  }
  // At 1024 px the name is whole (it was cut to "…" there before), and the
  // dimensions and spacing are still on screen, on a second line (#270).
  await page.setViewportSize({ width: 1024, height: 768 });
  const at1024 = await measure();
  expect(at1024.nameCut).toBe(false);
  expect(at1024.details).not.toBe('dropped');
});

test('forced colours: the selected tab and the selected segment stand out (L-08)', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/#/review/radiology/open');
  const panel = page.getByRole('complementary', { name: 'Radiology panel' });
  await expect(panel.getByRole('tab', { name: 'Open' })).toBeVisible();

  const colours = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'border: 1px solid Canvas; outline: 1px solid Highlight';
    document.body.append(probe);
    const system = { canvas: getComputedStyle(probe).borderTopColor, highlight: getComputedStyle(probe).outlineColor };
    probe.remove();
    const line = (el: Element, side: 'Bottom' | 'Top') => getComputedStyle(el)[`border${side}Color`];
    const tabs = Array.from(document.querySelectorAll('[role="tablist"][aria-label="Radiology steps"] [role="tab"]'));
    const segments = Array.from(document.querySelectorAll('[role="radiogroup"][aria-label="Data source"] [role="radio"]'));
    return {
      system,
      tabs: tabs.map((t) => ({ selected: t.getAttribute('aria-selected') === 'true', line: line(t, 'Bottom') })),
      segments: segments.map((s) => ({ selected: s.getAttribute('aria-checked') === 'true', line: line(s, 'Top') })),
    };
  });
  expect(colours.system.canvas).not.toBe(colours.system.highlight);
  expect(colours.tabs).toHaveLength(4);
  expect(colours.segments).toHaveLength(3);
  for (const group of [colours.tabs, colours.segments]) {
    expect(group.filter((g) => g.selected)).toHaveLength(1);
    for (const item of group) {
      // The selected one carries the line in the highlight colour; the others have none (the page colour).
      expect(item.line, item.selected ? 'selected' : 'unselected').toBe(item.selected ? colours.system.highlight : colours.system.canvas);
    }
  }

  // It follows the selection.
  await panel.getByRole('tab', { name: 'Export' }).click();
  const after = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="tablist"][aria-label="Radiology steps"] [role="tab"]')).map((t) => [
      t.textContent,
      getComputedStyle(t).borderBottomColor,
    ])
  );
  expect(after.filter(([, c]) => c === colours.system.highlight).map(([name]) => name)).toEqual(['Export']);
});
