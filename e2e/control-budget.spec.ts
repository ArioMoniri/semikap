import { expect, test, type Locator, type Page } from '@playwright/test';
import { openChestCt, waitForViewer } from './fixtures/ohif';
import { loadSamStub } from './fixtures/sam-stub';

/**
 * Density rule (docs/design/UX_SIMPLIFICATION.md §10, rule 2): an empty page
 * shows at most 12 controls beyond the shell and its page list, and no
 * configuration before there is data (§5, rule 1). Each page is a region
 * named by its title; controls are counted by role, so hidden content and
 * collapsed options do not count. The pages come from each workspace's page
 * list itself, so a new page is covered the day it is added.
 */

const CONTROL_ROLES = [
  'button',
  'link',
  'textbox',
  'searchbox',
  'spinbutton',
  'combobox',
  'listbox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'tab',
] as const;

/** Home's load budget (#160), with room for a slow test machine. */
const HOME_BYTES = 600_000;
const HOME_BLOCKING_MS = 750;

async function countControls(region: Locator): Promise<{ controls: number; disabled: number }> {
  let controls = 0;
  let disabled = 0;
  for (const role of CONTROL_ROLES) {
    controls += await region.getByRole(role).count();
    disabled += await region.getByRole(role, { disabled: true }).count();
  }
  return { controls, disabled };
}

async function checkPages(page: Page, workspace: string, url: string, atLeast: number) {
  await page.goto(url);
  const nav = page.getByRole('navigation', { name: workspace });
  await expect(nav.getByRole('button').first()).toBeVisible();
  // The first line of each entry is the page's title; the second is its hint.
  const titles = await nav
    .getByRole('button')
    .evaluateAll((els) => els.map((el) => el.querySelector('span')?.textContent?.trim() ?? ''));
  expect(titles.length).toBeGreaterThanOrEqual(atLeast);

  for (const title of titles) {
    await test.step(title, async () => {
      await nav.getByRole('button', { name: new RegExp(`^${title}`) }).click();
      const region = page.getByRole('region', { name: title, exact: true });
      await expect(region.getByRole('heading', { level: 1, name: title })).toBeVisible();
      const counts = await countControls(region);
      expect(counts.controls, `${title}: controls`).toBeLessThanOrEqual(12);
      // At most one disabled control per page: blocked actions get a checklist instead.
      expect(counts.disabled, `${title}: disabled controls`).toBeLessThanOrEqual(1);
    });
  }
}

test('every empty Evaluate page stays within the control budget', async ({ page }) => {
  await checkPages(page, 'Evaluate', '/#/evaluate/score', 6);
});

test('every empty Monitor page stays within the control budget', async ({ page }) => {
  await checkPages(page, 'Monitor', '/#/monitor/overview', 5);
});

test('every empty Library page stays within the control budget', async ({ page }) => {
  // Library's page list: Models, Datasets and Label lists.
  await checkPages(page, 'Library', '/#/library/models', 3);
  // Empty pages offer no disabled control.
  for (const [url, title, empty] of [
    ['/#/library/models', 'Models', 'No models yet'],
    ['/#/library/datasets', 'Datasets', 'No datasets yet'],
    ['/#/library/labels', 'Label lists', 'No label lists yet'],
  ] as const) {
    await page.goto(url);
    const region = page.getByRole('region', { name: title, exact: true });
    await expect(region.getByText(empty)).toBeVisible();
    expect((await countControls(region)).disabled, `${title}: disabled controls`).toBe(0);
  }
});

/**
 * Home's load budget (#160): the page a first run lands on renders without
 * the viewer. Radiology and the viewer document (/ohif/) are pre-warmed only
 * once the page has loaded and the browser is idle (the app marks
 * `tamias:viewer-prewarm` then), so the first study still opens quickly.
 * Measured in the page: whether the viewer's frame is in the document when
 * Home first renders, when the pre-warm and the viewer's first request start,
 * and the bytes fetched and the main thread's blocking time (each long
 * task's time past 50 ms) before the pre-warm.
 */
test('Home renders without the viewer, within its byte and blocking-time budget', async ({ page }) => {
  await page.addInitScript(() => {
    type Probe = { homeAt?: number; frameAtHome?: boolean; tasks: { start: number; duration: number }[] };
    const probe: Probe = { tasks: [] };
    (window as unknown as { __homeProbe: Probe }).__homeProbe = probe;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) probe.tasks.push({ start: e.startTime, duration: e.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // No long-task timing in this browser: blocking time reads 0.
    }
    // Called in the task that rendered Home, before anything else runs.
    const seen = new MutationObserver(() => {
      if (probe.homeAt !== undefined || !document.querySelector('main[data-view="home"] h1')) return;
      probe.homeAt = performance.now();
      probe.frameAtHome = !!document.querySelector('iframe[title="OHIF viewer"]');
      seen.disconnect();
    });
    seen.observe(document, { childList: true, subtree: true });
  });
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('heading', { level: 1 })).toBeVisible();
  // The pre-warm: Radiology and the viewer start in the background while Home is on screen.
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((r) => new URL(r.name).pathname.startsWith('/ohif/'))
  );
  const m = await page.evaluate(() => {
    const probe = (window as unknown as {
      __homeProbe: { homeAt?: number; frameAtHome?: boolean; tasks: { start: number; duration: number }[] };
    }).__homeProbe;
    const res = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const viewer = res.filter((r) => new URL(r.name).pathname.startsWith('/ohif/'));
    const warmAt = performance.getEntriesByName('tamias:viewer-prewarm', 'mark')[0]?.startTime ?? NaN;
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    return {
      frameAtHome: probe.frameAtHome,
      homeAt: probe.homeAt ?? NaN,
      loadEnd: nav.loadEventEnd,
      warmAt,
      viewerAt: Math.min(...viewer.map((r) => r.startTime)),
      bytes: nav.encodedBodySize + res.filter((r) => r.startTime < warmAt).reduce((n, r) => n + r.encodedBodySize, 0),
      blocking: probe.tasks.filter((t) => t.start < warmAt).reduce((n, t) => n + Math.max(0, t.duration - 50), 0),
    };
  });
  test.info().annotations.push({ type: 'home-budget', description: JSON.stringify(m) });
  expect(m.frameAtHome, 'the viewer frame is in the page when Home first renders').toBe(false);
  expect(m.warmAt, 'the pre-warm starts after the page has loaded').toBeGreaterThan(m.loadEnd);
  expect(m.warmAt, 'the pre-warm starts after Home is on screen').toBeGreaterThan(m.homeAt);
  expect(m.viewerAt, 'the viewer starts with the pre-warm, not before').toBeGreaterThan(m.warmAt);
  expect(m.bytes, 'bytes fetched before the pre-warm').toBeLessThan(HOME_BYTES);
  expect(m.blocking, 'blocking time before the pre-warm (ms)').toBeLessThan(HOME_BLOCKING_MS);
});

/**
 * Review › Radiology › Segment (#127 item 8): the same density rule, in each
 * state the step goes through while a structure is outlined: no model yet, a
 * model loaded, started on a slice with a preview of one prompt, after
 * Keep, and after Propagate with slices to check. With the stand-in SAM pair (examples/sam-stub/), on the chest CT.
 */
test('the Segment step stays within the control budget in each of its states', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openChestCt(page);
  await page.getByRole('tab', { name: 'Segment' }).click();
  const step = page.locator('#rad-panel-segment');
  const counted: Record<string, { controls: number; disabled: number }> = {};
  const check = async (state: string) => {
    const counts = await countControls(step);
    counted[state] = counts;
    expect(counts.controls, `Segment, ${state}: controls`).toBeLessThanOrEqual(12);
    expect(counts.disabled, `Segment, ${state}: disabled controls`).toBeLessThanOrEqual(1);
  };
  await expect(step.getByRole('button', { name: 'Choose model files' })).toBeVisible();
  await check('no model');
  await loadSamStub(page);
  await check('model loaded');
  await step.getByRole('button', { name: 'Start on this slice' }).click();
  await expect(step.getByText(/^Axial slice \d+\./)).toBeVisible({ timeout: 60_000 });
  await check('started');
  // One include point (a Probe) in the middle of the image: the preview comes, with Keep.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await frame.evaluate(() => (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName: 'Probe' }));
  const canvas = (await frame.locator('.cornerstone-canvas').first().boundingBox())!;
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  const keep = step.getByRole('button', { name: 'Keep', exact: true });
  await expect(keep).toBeEnabled({ timeout: 10_000 });
  await check('preview');
  await keep.click();
  await expect(step.getByText(/^Kept in /)).toBeVisible();
  await check('kept');
  // After Propagate (#130): the slices to check, with Accept all and Remove from this slice on, in place of Propagate.
  await step.getByRole('button', { name: '±5 slices' }).click();
  await expect(step.getByText(/^\d+ slices to check$/)).toBeVisible({ timeout: 60_000 });
  await check('to check');
  console.log(`Segment step controls by state: ${JSON.stringify(counted)}`);
});
