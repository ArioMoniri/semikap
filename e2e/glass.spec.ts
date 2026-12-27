import { writeFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { dropFiles, example, ohifFrame, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Glass surfaces on the app's frame (src/index.css, .glass and .glass-float):
 * frosted where the browser can, solid when less transparency is asked for,
 * and never in or over a viewer. Real images only: the chest CT
 * (examples/real/chest_ct.nii.gz) and the colon slide that come with the app.
 *
 * E2E_GLASS_OUT=<file> writes the frame times measured on Review (glass on,
 * glass off) as JSON.
 */

/** Ask the page for less transparency (or stop asking). Chromium only. */
async function reducedTransparency(page: Page, on: boolean): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: on ? 'reduce' : '' }] });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(on);
}

interface Surface {
  backdrop: string;
  alpha: number;
}

/** The surface of a bar (the element) or of a floating panel (its ::before layer, which carries the frost). */
function surface(el: Locator, layer: '' | '::before' = ''): Promise<Surface> {
  return el.evaluate((node, pseudo) => {
    const s = getComputedStyle(node, pseudo || null);
    const backdrop = s.backdropFilter || s.getPropertyValue('-webkit-backdrop-filter') || 'none';
    const m = /rgba?\(([^)]+)\)/.exec(s.backgroundColor);
    const parts = m ? m[1]!.split(/[,\s/]+/).filter(Boolean) : [];
    return { backdrop, alpha: parts.length > 3 ? Number(parts[3]) : 1 };
  }, layer);
}
const float = (el: Locator) => surface(el, '::before');

const topBar = (page: Page) => page.locator('header').first();
const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const palette = (page: Page) => page.getByRole('dialog', { name: 'Command palette' });

async function openPalette(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Search or run a command' }).click();
  await expect(palette(page)).toBeVisible();
  return palette(page);
}

test('the frame is glass, and solid when less transparency or less motion is asked for', async ({ page }) => {
  await page.goto('/#/library/models');
  await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
  const bars = [topBar(page), rail(page)];
  // The bars: a translucent tint over the canvas, no backdrop filter.
  for (const el of bars) {
    const s = await surface(el);
    expect(s.backdrop).toBe('none');
    expect(s.alpha).toBeLessThan(1);
  }
  // A floating panel: frosted, by its ::before layer, not by itself (fixed popovers inside it stay unclipped).
  let panel = await openPalette(page);
  expect((await float(panel)).backdrop).toContain('blur(');
  expect((await float(panel)).alpha).toBeLessThan(1);
  expect((await surface(panel)).backdrop).toBe('none');

  await reducedTransparency(page, true);
  for (const el of bars) expect(await surface(el)).toEqual({ backdrop: 'none', alpha: 1 });
  expect(await float(panel)).toEqual({ backdrop: 'none', alpha: 1 });
  await page.keyboard.press('Escape');
  await expect(palette(page)).toBeHidden();

  // Less motion asked for: solid too.
  await reducedTransparency(page, false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  panel = await openPalette(page);
  for (const el of bars) expect(await surface(el)).toEqual({ backdrop: 'none', alpha: 1 });
  expect(await float(panel)).toEqual({ backdrop: 'none', alpha: 1 });
});

/** The area's ancestors with a backdrop filter or a filter, and elements inside it or on top of it (by their box) with a backdrop filter. */
function filtersOver(area: Locator): Promise<string[]> {
  return area.evaluate((target) => {
    const r = target.getBoundingClientRect();
    const out: string[] = [];
    const describe = (el: Element) => `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 80)}`;
    // The area and everything it sits in.
    for (let el: Element | null = target; el; el = el.parentElement) {
      const s = getComputedStyle(el);
      const backdrop = s.backdropFilter || s.getPropertyValue('-webkit-backdrop-filter') || 'none';
      if (backdrop !== 'none' || s.filter !== 'none') out.push(`ancestor ${describe(el)}: ${backdrop} / ${s.filter}`);
    }
    // Anything inside it or laid over it.
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (el === target || el.contains(target)) continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom) continue;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none') continue;
      for (const pseudo of [null, '::before', '::after']) {
        const p = getComputedStyle(el, pseudo);
        const backdrop = p.backdropFilter || p.getPropertyValue('-webkit-backdrop-filter') || 'none';
        if (backdrop !== 'none') out.push(`${target.contains(el) ? 'inside' : 'over'} ${describe(el)}${pseudo ?? ''}: ${backdrop}`);
      }
    }
    return out;
  });
}

async function openChestCt(page: Page): Promise<void> {
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  // examples/real/chest_ct.nii.gz: Lung-PET-CT-Dx via IDC, CC BY 4.0 (examples/real/README.md).
  await dropFiles(page.getByTestId('image-dropzone'), [{ ...example('real/chest_ct.nii.gz'), name: 'chest_ct.nii.gz' }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
}

test('no glass in or over the radiology viewer, with the palette and a menu open', async ({ page }) => {
  test.setTimeout(240_000);
  await openChestCt(page);
  const iframe = page.locator('iframe').first();
  expect(await filtersOver(iframe)).toEqual([]);
  await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-viewer'))).toBe(true);

  const panel = await openPalette(page);
  expect(await float(panel)).toEqual({ backdrop: 'none', alpha: 1 });
  expect(await filtersOver(iframe)).toEqual([]);
  await page.keyboard.press('Escape');

  // The viewer switch in the top bar opens a menu over the viewer.
  await page.getByRole('button', { name: /Switch viewer/ }).click();
  const menu = page.getByRole('menu').first();
  await expect(menu).toBeVisible();
  expect(await filtersOver(iframe)).toEqual([]);
  await page.keyboard.press('Escape');

  // Back on a page without a viewer, the floating surfaces are glass again.
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Library' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-viewer'))).toBe(false);
  expect((await float(await openPalette(page))).backdrop).toContain('blur(');
});

test('no glass in or over the slide viewer', async ({ page }) => {
  await page.goto('/#/review/pathology/open');
  const viewer = page.getByRole('region', { name: 'Whole-slide viewer' });
  await viewer.getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg', { timeout: 60_000 });
  expect(await filtersOver(viewer)).toEqual([]);
  await openPalette(page);
  expect(await filtersOver(viewer)).toEqual([]);
});

/** Frame times (ms between animation frames) and long tasks while the slices are scrolled with the wheel. */
async function scrollFrames(page: Page, ms: number): Promise<{ frames: number[]; longTasks: number[]; viewerTasks: number[] }> {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __long: { d: number; frame: boolean }[]; __stop: boolean };
    w.__frames = [];
    w.__long = [];
    w.__stop = false;
    new PerformanceObserver((list) => {
      // The viewer frame's own tasks (drawing the slices) are told apart from the page's.
      for (const e of list.getEntries()) {
        const at = (e as unknown as { attribution?: { containerType: string }[] }).attribution ?? [];
        w.__long.push({ d: e.duration, frame: at.some((a) => a.containerType === 'iframe') });
      }
    }).observe({ type: 'longtask' });
    let last = performance.now();
    const tick = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const box = (await page.locator('iframe').first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const end = Date.now() + ms;
  let dir = 1;
  for (let i = 0; Date.now() < end; i++) {
    if (i % 20 === 0) dir = -dir;
    await page.mouse.wheel(0, 100 * dir);
    await page.waitForTimeout(30);
  }
  return page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __long: { d: number; frame: boolean }[]; __stop: boolean };
    w.__stop = true;
    const round = (d: number) => Math.round(d);
    return {
      frames: w.__frames.slice(5),
      longTasks: w.__long.filter((t) => !t.frame).map((t) => round(t.d)),
      viewerTasks: w.__long.filter((t) => t.frame).map((t) => round(t.d)),
    };
  });
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};

test('frame time on Review with a study open, glass on and off; no page task over 100 ms', async ({ page }) => {
  test.setTimeout(300_000);
  await openChestCt(page);
  const results: Record<string, { p50: number; p95: number; max: number; frames: number; longTasks: number[]; viewerTasks: number[] }> = {};
  for (const [name, off] of [
    ['glass on', false],
    ['glass off', true],
    ['glass on (again)', false],
  ] as const) {
    await reducedTransparency(page, off);
    await page.waitForTimeout(500);
    const { frames, longTasks, viewerTasks } = await scrollFrames(page, 5000);
    results[name] = { p50: pct(frames, 50), p95: pct(frames, 95), max: pct(frames, 100), frames: frames.length, longTasks, viewerTasks };
  }
  console.log(`Review, chest CT, wheel through the slices for 5 s each:\n${JSON.stringify(results, null, 1)}`);
  if (process.env.E2E_GLASS_OUT) writeFileSync(process.env.E2E_GLASS_OUT, JSON.stringify(results, null, 1));
  for (const r of Object.values(results)) expect(r.longTasks.filter((d) => d > 100)).toEqual([]);
});
