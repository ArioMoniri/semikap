import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { realJpegTiledSlide } from './fixtures/real-jpeg-slide';

// Tile decoding stays off the page's main thread (#285): while the user
// zooms, no task on the main thread runs for more than 100 ms. Checked on
// the example that comes with the app (a real H&E section, CPTAC-COAD,
// CC BY 4.0), as it is offered and as a JPEG-tiled slide in the Aperio
// layout, and, when E2E_WSI_DIR holds it, on a real 181 MB Aperio AT2 SVS
// (Zenodo 14225659, CC BY 4.0).

test.use({ serviceWorkers: 'block' });

const LONG_TASK_MS = 100;

async function openPathology(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __longTasks: LongTask[] };
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
    w.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const src = (e as unknown as { attribution?: Array<{ containerSrc?: string }> }).attribution?.[0]?.containerSrc;
        w.__longTasks.push({ start: e.startTime, duration: e.duration, src: src ?? '' });
      }
    }).observe({ type: 'longtask', buffered: true });
    // Long Animation Frames: what each long frame ran (scripts, style and
    // layout, rendering), so a failure names its cause.
    const lw = window as unknown as { __loaf: unknown[] };
    lw.__loaf = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) lw.__loaf.push((e as unknown as { toJSON(): unknown }).toJSON());
      }).observe({ type: 'long-animation-frame', buffered: true });
    } catch {
      // No Long Animation Frames in this browser.
    }
  });
  // E2E_CPU_THROTTLE=4 slows the page's CPU fourfold (CDP), to stand in for
  // a 2-core CI runner on a fast machine.
  const throttle = Number(process.env.E2E_CPU_THROTTLE ?? 1);
  if (throttle > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  }
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  return errors;
}

interface LongTask {
  start: number;
  duration: number;
  src: string;
}

/** The app loads the radiology viewer in the background once the page is
 *  idle (#160), on the same main thread. Wait until that is done and the
 *  page has had no long task for two seconds, so only the slide view's own
 *  work is measured. */
async function waitForQuietPage(page: Page): Promise<void> {
  await page.waitForFunction(() => performance.getEntriesByName('tamias:viewer-prewarm').length > 0, null, {
    timeout: 30_000,
  });
  await page.waitForFunction(
    () => {
      const tasks = (window as unknown as { __longTasks: LongTask[] }).__longTasks;
      const last = tasks.reduce((t, e) => Math.max(t, e.start + e.duration), 0);
      return performance.now() - last > 2000;
    },
    null,
    { timeout: 90_000, polling: 250 }
  );
}

/** Wait until no tile has been read for `quiet` ms; the time it took.
 *  Polls the viewer's count of tiles being read: a screenshot would itself
 *  make work on the main thread. */
async function settle(page: Page, quiet = 800, limit = 90_000): Promise<number> {
  const t0 = Date.now();
  let idleSince: number | null = null;
  let lastBusy = t0;
  while (Date.now() - t0 < limit) {
    const reading = await page.getByTestId('pathology-viewer').getAttribute('data-tiles-reading');
    const now = Date.now();
    // A build without the count (before #285): give the view a fixed time.
    if (reading === null && now - t0 >= 6000) return now - t0;
    if (reading === '0') {
      idleSince ??= now;
      if (now - idleSince >= quiet) return lastBusy - t0;
    } else {
      idleSince = null;
      lastBusy = now;
    }
    await page.waitForTimeout(50);
  }
  throw new Error('the view did not settle');
}

async function longTasks(page: Page): Promise<number[]> {
  const tasks = await page.evaluate(() => (window as unknown as { __longTasks: LongTask[] }).__longTasks.slice());
  for (const t of tasks) if (t.src) console.log(`long task ${Math.round(t.duration)} ms in ${t.src}`);
  return tasks.map((t) => t.duration);
}

async function resetLongTasks(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __longTasks: LongTask[]; __loaf: unknown[] }).__longTasks = [];
    (window as unknown as { __loaf: unknown[] }).__loaf = [];
  });
}

interface LoafScript {
  invoker: string;
  invokerType: string;
  sourceURL: string;
  sourceFunctionName: string;
  sourceCharPosition: number;
  duration: number;
  forcedStyleAndLayoutDuration: number;
  pauseDuration: number;
}
interface Loaf {
  startTime: number;
  duration: number;
  blockingDuration: number;
  renderStart: number;
  styleAndLayoutStart: number;
  firstUIEventTimestamp: number;
  scripts: LoafScript[];
}

/** The long animation frames of the window being measured, longest first,
 *  attached to the test and summed up in words for the assertion message. */
async function explainLongFrames(page: Page, label: string): Promise<string> {
  const frames = (await page.evaluate(() => (window as unknown as { __loaf: unknown[] }).__loaf.slice())) as Loaf[];
  frames.sort((a, b) => b.duration - a.duration);
  await test.info().attach(`long-animation-frames-${label}.json`, {
    body: JSON.stringify(frames, null, 2),
    contentType: 'application/json',
  });
  const ms = (v: number) => Math.round(v);
  const file = (u: string) => u.split('/').pop() || '(none)';
  return frames
    .filter((f) => f.duration > 50)
    .slice(0, 3)
    .map((f) => {
      const scripts = [...f.scripts].sort((a, b) => b.duration - a.duration);
      const inScripts = scripts.reduce((n, sc) => n + sc.duration, 0);
      const render = f.renderStart ? f.startTime + f.duration - f.renderStart : 0;
      const style = f.styleAndLayoutStart ? f.startTime + f.duration - f.styleAndLayoutStart : 0;
      const top = scripts
        .slice(0, 4)
        .map(
          (sc) =>
            `${sc.invokerType} ${sc.invoker} → ${sc.sourceFunctionName || '(anonymous)'} @ ${file(sc.sourceURL)}:${sc.sourceCharPosition} ` +
            `${ms(sc.duration)} ms (forced style/layout ${ms(sc.forcedStyleAndLayoutDuration)} ms)`
        )
        .join('; ');
      return (
        `frame ${ms(f.duration)} ms (blocking ${ms(f.blockingDuration)}): scripts ${ms(inScripts)} ms, ` +
        `rendering ${ms(render)} ms (style and layout ${ms(style)} ms), other ${ms(f.duration - inScripts - render)} ms` +
        `${f.firstUIEventTimestamp ? ', after an input event' : ''}; ${top || 'no script'}`
      );
    })
    .join(' | ');
}

/** Six zoom-ins in a row, then wait for the view to settle. */
async function zoomSixTimes(page: Page): Promise<{ settleMs: number; tasks: number[]; frames: string }> {
  await resetLongTasks(page);
  for (let i = 0; i < 6; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  const settleMs = await settle(page);
  return { settleMs, tasks: await longTasks(page), frames: await explainLongFrames(page, 'zoom') };
}

function longest(tasks: number[]): number {
  return Math.max(0, ...tasks);
}

test('the example slide: zooming leaves the page responsive', async ({ page }) => {
  const errors = await openPathology(page);
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
  await settle(page);
  await waitForQuietPage(page);
  const { tasks, frames } = await zoomSixTimes(page);
  expect(longest(tasks), `long tasks: ${tasks.map(Math.round).join(', ')}; ${frames}`).toBeLessThanOrEqual(LONG_TASK_MS);
  expect(errors).toEqual([]);
});

test('the example as a JPEG-tiled Aperio-layout slide: tiles decode off the main thread', async ({ page }) => {
  test.setTimeout(180_000);
  const svs = await realJpegTiledSlide();
  const errors = await openPathology(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).first().click();
  await (await chooser).setFiles({
    name: 'example-jpeg-tiles.svs',
    buffer: Buffer.from(svs),
    mimeType: 'application/octet-stream',
  });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('example-jpeg-tiles.svs');
  await settle(page);
  await waitForQuietPage(page);
  const { tasks, frames } = await zoomSixTimes(page);
  expect(longest(tasks), `long tasks: ${tasks.map(Math.round).join(', ')}; ${frames}`).toBeLessThanOrEqual(LONG_TASK_MS);
  // Decoded in the workers, the tiles still show H&E colours: no YCbCr left unconverted.
  expect(await tealShare(page)).toBeLessThan(0.05);
  expect(errors).toEqual([]);
});

/** Share of the slide view that is teal (YCbCr shown as RGB would be). */
async function tealShare(page: Page): Promise<number> {
  const png = await page.getByTestId('pathology-viewer').screenshot();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    let teal = 0;
    for (let i = 0; i < d.length; i += 4 * 97) {
      n++;
      if (d[i + 1]! > d[i]! + 40 && d[i + 2]! > d[i]! + 40) teal++;
    }
    return teal / n;
  }, png.toString('base64'));
}

// The real Aperio AT2 slide of the viewer review. Put 340DD_HE.svs in
// E2E_WSI_DIR to run.
test.describe('real Aperio AT2 slide', () => {
  const dir = process.env.E2E_WSI_DIR ?? '';
  const file = '340DD_HE.svs';
  test.skip(!dir || !existsSync(join(dir, file)), `put ${file} in E2E_WSI_DIR to run`);

  test('six zoom-ins and a 400 px pan without a long task', async ({ page }) => {
    test.setTimeout(300_000);
    const errors = await openPathology(page);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open slide' }).first().click();
    await (await chooser).setFiles(join(dir, file));
    const meta = page.getByRole('status', { name: 'Slide metadata' });
    await expect(meta).toContainText('93,624', { timeout: 60_000 });
    await settle(page);
    await waitForQuietPage(page);
    const zoom = await zoomSixTimes(page);

    await resetLongTasks(page);
    const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 400, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    const panSettle = await settle(page);
    const pan = await longTasks(page);
    const panFrames = await explainLongFrames(page, 'pan');
    // Regression numbers only, never a claim.
    console.log(
      JSON.stringify({
        zoom: { settleMs: zoom.settleMs, longTasks: zoom.tasks.length, longestMs: Math.round(longest(zoom.tasks)) },
        pan: { settleMs: panSettle, longTasks: pan.length, longestMs: Math.round(longest(pan)) },
      })
    );
    expect(longest(zoom.tasks), `zoom: ${zoom.tasks.map(Math.round).join(', ')}; ${zoom.frames}`).toBeLessThanOrEqual(LONG_TASK_MS);
    expect(longest(pan), `pan: ${pan.map(Math.round).join(', ')}; ${panFrames}`).toBeLessThanOrEqual(LONG_TASK_MS);
    expect(errors).toEqual([]);
  });
});
