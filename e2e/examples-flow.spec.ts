import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { ohifFrame, shippedExampleRow, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * Issue #140: one click from Home to a drawn study, and Review › Radiology ›
 * Open › Examples as one flat list with sizes and real download progress.
 *
 * The example that comes with the app is a real chest CT (issue #143,
 * e2e/fixtures/example-ct.ts). No test here uses the network: requests to the
 * one host examples are downloaded from are answered by the test, from files
 * of this repository. Every download that finishes is the head CT angiogram,
 * whose three files are here; the two images that are not in the repository
 * (CT_Abdo.nii.gz and mni152.nii.gz) are only started, cancelled or failed.
 * The one exception in the suite is the first test of e2e/demo-pack.spec.ts
 * ("Save everything for a demo", then offline): it must finish every
 * download, so the test runner (never the page) fetches those two images
 * once, checks their SHA-256 and caches them (CI caches the folder).
 * No test says which way up an image is drawn (issue #150).
 *
 * Criterion 12 (offline before the viewer is saved) needs the service worker:
 * e2e/offline-examples.spec.ts, "after a Home-only visit…".
 */

test.use({ serviceWorkers: 'block' });

const EXAMPLE_HOST = 'https://raw.githubusercontent.com/**';
const SIZE_LABEL = /(Comes with the app|\d+(\.\d+)? (KB|MB) download|Saved on this device)/;
/** The download whose three files are all in this repository: a real head CT angiogram and its model. */
const HEAD = 'Head CT angiogram';
const HEAD_FILES = ['CT_AVM.nii.gz', 'threshold_seg.onnx', 'threshold_seg.json'];
/** The credit shown wherever the example CT is offered (examples/real/SOURCES.json, attribution.short_text). */
const CREDIT_LINE = 'Chest CT: Lung-PET-CT-Dx (Li et al. 2020, TCIA) via NCI Imaging Data Commons, CC BY 4.0, modified.';
/** The first row's button: each of the six buttons is named with its row (review of #173, M3). */
const OPEN_SHIPPED = `Open ${EXAMPLE_CT.rowName}`;
const PROGRESS_TEXT = /\d+ (KB|MB) of \d+ (KB|MB)/;
/** The status bar's line for a download: either order (#168 puts the percentage first), with a space between. */
const DOWNLOADING_PCT = /\d+% Downloading example|Downloading example \d+%/;

const home = (page: Page) => page.getByRole('main', { name: 'Home' });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Radiology panel' });
const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });
const list = (page: Page) => page.getByTestId('examples-list');
const rows = (page: Page) => page.getByTestId('example-row');
const row = (page: Page, name: string) => page.locator('[data-testid="example-row"]', { has: page.getByText(name, { exact: true }) });
const announcement = (page: Page) => page.getByTestId('examples-announcement');
const errorList = (page: Page) => page.getByRole('alert', { name: 'Errors' });
/** Filled (primary) buttons that show. */
const primaryButtons = (scope: Locator) => scope.locator('button.bg-accent-fill:visible');

/** The bytes the test answers a download with. */
function exampleBytes(url: string): Buffer {
  const name = new URL(url).pathname.split('/').pop()!;
  // The two images from niivue-demo-images are not in this repository. No test lets their
  // download finish; if one did, the app would refuse this answer (it is not the listed file).
  if (name === 'CT_Abdo.nii.gz' || name === 'mni152.nii.gz') return Buffer.from('not in this repository');
  return readFileSync(`examples/${name}`);
}

/** Answer the example host from the repository, after `delayMs`, or with `status`. Returns the addresses asked for. */
async function serveExamples(context: BrowserContext, opts: { delayMs?: number; status?: number } = {}): Promise<string[]> {
  const seen: string[] = [];
  await context.route(EXAMPLE_HOST, async (route) => {
    const url = route.request().url();
    seen.push(url);
    try {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.status && opts.status !== 200) {
        await route.fulfill({ status: opts.status, body: 'Not Found', headers: { 'access-control-allow-origin': '*' } });
        return;
      }
      const body = exampleBytes(url);
      await route.fulfill({
        status: 200,
        body,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(body.length),
          'access-control-allow-origin': '*',
        },
      });
    } catch {
      /* the page cancelled the request while the answer was held back */
    }
  });
  return seen;
}

/** Count the clicks a person makes (pointer or keyboard activation), on the page itself. */
async function countClicks(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __clicks: number };
    w.__clicks = 0;
    window.addEventListener('click', (e) => void (e.isTrusted && w.__clicks++), true);
  });
  return () => page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
}

/** The viewer starts in the background while Home shows; true once it has. */
async function viewerStarted(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const frame = document.querySelector<HTMLIFrameElement>('iframe[title="OHIF viewer"]');
          return !!(frame?.contentWindow as unknown as { services?: unknown } | null)?.services;
        }),
      { timeout: 90_000 },
    )
    .toBe(true);
}

/**
 * Lets a test hold back the page's drawing. React draws a change that does not
 * come straight from a click or a key in a later task, and the browser does
 * not promise that this task runs before the next frame: on a busy computer
 * frames can come first. `hold()` keeps those tasks waiting and `release()`
 * lets them run, so a test can let frames pass before the change is drawn.
 * Only the app's own window is touched, not the viewer's frame.
 */
async function drawingHeldBack(page: Page): Promise<{ hold(): Promise<void>; release(): Promise<void> }> {
  type Held = { __held: (() => void)[] | null };
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const w = window as unknown as { __held: (() => void)[] | null };
    w.__held = null;
    const Native = window.MessageChannel;
    window.MessageChannel = class extends Native {
      constructor() {
        super();
        const post = this.port2.postMessage.bind(this.port2) as (message: unknown) => void;
        this.port2.postMessage = (message: unknown) => {
          if (w.__held) w.__held.push(() => post(message));
          else post(message);
        };
      }
    };
  });
  return {
    hold: () => page.evaluate(() => void ((window as unknown as Held).__held = [])),
    release: () =>
      page.evaluate(() => {
        const w = window as unknown as Held;
        const waiting = w.__held ?? [];
        w.__held = null;
        for (const run of waiting) run();
      }),
  };
}

async function openExamples(page: Page): Promise<void> {
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Examples' }).click();
  await expect(rows(page).first()).toBeVisible();
  // Sizes are read from browser storage: wait until every row says one.
  await expect(page.getByTestId('example-size').filter({ hasText: SIZE_LABEL })).toHaveCount(await rows(page).count());
}

/** Names of the files kept in the examples folder of browser storage. */
const savedFiles = (page: Page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    try {
      const dir = await root.getDirectoryHandle('tamias-examples');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for await (const name of (dir as any).keys()) names.push(name as string);
    } catch {
      /* the folder was never made */
    }
    return names.sort();
  });

test.describe('from Home', () => {
  // Two time limits of the issue are checked against the clock (10 s to a drawn
  // study, 30 s to a result). On a machine that runs other suites at the same
  // time a single run can miss them, so these tests get two more attempts; the
  // limits themselves are the issue's.
  test.describe.configure({ retries: 2 });
  test.setTimeout(240_000);

  test('criteria 1, 2, 3: one click draws the example CT with focus on the next step; a second click gives a result', async ({
    page,
    context,
  }) => {
    const external = await serveExamples(context);
    const clicks = await countClicks(page);
    // A cold profile: nothing stored.
    await page.goto('/');
    await expect(home(page).getByTestId('home-example-ct')).toBeVisible();
    // The CT is a CC BY image: its credit is on Home, beside the button that opens it.
    await expect(home(page).getByTestId('home-example-credit')).toHaveText(CREDIT_LINE);
    // The tissue slide is a CC BY image too: its credit is beside the CT's (review of #173, M1).
    await expect(home(page).getByTestId('home-example-slide-credit')).toHaveText('Tissue slide: CPTAC-COAD, NCI Imaging Data Commons (IDC), CC BY 4.0, modified.');
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => /recent|gettingStarted/.test(k)))).toEqual([]);
    // A person reads Home for a moment; the viewer starts in the background meanwhile.
    await viewerStarted(page);

    // 1. One click, and within 10 s the top bar names the study and the viewer has drawn it.
    const t0 = Date.now();
    await home(page).getByTestId('home-example-ct').click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 10_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: Math.max(1, 10_000 - (Date.now() - t0)) }).toBeGreaterThan(2000);
    test.info().annotations.push({ type: 'Home to a drawn study', description: `${Date.now() - t0} ms` });
    expect(await clicks()).toBe(1);
    await expect(study(page)).toContainText(EXAMPLE_CT.dimsText);
    // The top bar marks it as an example.
    await expect(page.getByRole('banner').getByText('Example', { exact: true })).toBeVisible();

    // 2. Focus is on the one next step, and it is the only primary button of the side panel.
    const run = page.getByRole('button', { name: 'Run the example model' });
    await expect(run).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Run the example model');
    await expect(primaryButtons(panel(page))).toHaveCount(1);
    await expect(primaryButtons(panel(page))).toHaveText('Run the example model');
    // It stays there after the viewer has finished taking focus for the new study.
    await page.waitForTimeout(2_000);
    await expect(run).toBeFocused();
    await expect(announcement(page)).toHaveText(`${EXAMPLE_CT.rowName} is open.`);

    // 3. The second click: within 30 s Export is selected and the result table has a row.
    const t1 = Date.now();
    await run.click();
    await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 30_000 });
    const result = page.getByRole('tabpanel', { name: 'Export' }).getByRole('table');
    await expect(result.locator('tbody tr')).not.toHaveCount(0, { timeout: Math.max(1, 30_000 - (Date.now() - t1)) });
    test.info().annotations.push({ type: 'Run to a result', description: `${Date.now() - t1} ms` });
    expect(await clicks()).toBe(2);
    // The numbers are the file's own (tests/shipped-example.test.ts recomputes them).
    const line = result.getByRole('row', { name: new RegExp(EXAMPLE_CT.model.label) });
    await expect(line).toContainText(EXAMPLE_CT.model.voxelsText);
    await expect(line).toContainText(EXAMPLE_CT.model.volumeCell);
    await expect(page.getByText('Example result. Not a clinical model.')).toBeVisible();
    await expect(frame.getByText(EXAMPLE_CT.model.label).first()).toBeVisible();

    // The end of the flow offers the way on: another example, one click away.
    await page.getByRole('button', { name: 'Open another example' }).click();
    await expect(page.getByRole('tab', { name: 'Open', selected: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Examples' })).toBeChecked();
    await expect(list(page)).toBeFocused();
    // Nothing was downloaded on the way.
    expect(external).toEqual([]);
    await expect(errorList(page)).toHaveCount(0);
  });

  test('criterion 13: after a reload, "Open again" on Home opens the same example', async ({ page, context }) => {
    const external = await serveExamples(context);
    await openExamples(page);
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    expect(external.map((u) => u.split('/').pop())).toEqual(HEAD_FILES);

    await page.reload();
    await page.goto('/#/home');
    const recent = home(page).getByRole('button', { name: 'CT_AVM.nii.gz' });
    // No ellipsis: an example opens with no further step (a file of one's own says "Open again…").
    await expect(recent).toContainText('Open again');
    await expect(recent).not.toContainText('…');
    await expect(recent).toContainText('Review › Radiology › Open');
    await viewerStarted(page);
    await recent.click();
    // The same study, from the copy saved on this device: no second download, no file to choose.
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 10_000 });
    expect(external).toHaveLength(HEAD_FILES.length);
    // Open remembers the source used last, and the row shows its next step.
    await expect(page.getByRole('radio', { name: 'Examples' })).toBeChecked();
    await expect(head).toContainText('Saved on this device');
    await expect(head.getByRole('button', { name: 'Run the example model' })).toBeFocused();
  });
});

test.describe('the empty viewer', () => {
  test.setTimeout(240_000);

  test('criterion 5: "Open the example" opens the CT with no further click', async ({ page, context }) => {
    const external = await serveExamples(context);
    const clicks = await countClicks(page);
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    const viewer = page.getByRole('region', { name: 'Image viewer' });
    await expect(viewer).toContainText('No series open');
    await expect(viewer).not.toContainText('Data panel');
    await expect(viewer.getByRole('button')).toHaveText(['Choose files', 'Open the example', 'More examples']);
    // The example's credit is shown where it is offered.
    await expect(viewer.getByTestId('viewer-example-credit')).toHaveText(`The example is a chest CT. Credit: ${CREDIT_LINE.replace('Chest CT: ', '')}`);
    // Open starts on Local for a first visit.
    await expect(page.getByRole('radio', { name: 'Local' })).toBeChecked();

    await viewer.getByRole('button', { name: 'Open the example' }).click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    expect(await clicks()).toBe(1);
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    // The side panel shows where it came from, with the next step focused.
    await expect(page.getByRole('radio', { name: 'Examples' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Run the example model' })).toBeFocused();
    expect(external).toEqual([]);
  });

  test('"More examples" shows the list in the side panel and puts focus on it', async ({ page }) => {
    await page.goto('/#/review/radiology/run');
    await waitForViewer(page);
    await page.getByRole('region', { name: 'Image viewer' }).getByRole('button', { name: 'More examples' }).click();
    await expect(page.getByRole('tab', { name: 'Open', selected: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Examples' })).toBeChecked();
    await expect(list(page)).toBeFocused();
    await expect(rows(page)).not.toHaveCount(0);
  });
});

test.describe('Open › Examples', () => {
  test.setTimeout(240_000);

  test('criterion 6: a flat list, one button and a size per row, no select', async ({ page, context }) => {
    await serveExamples(context);
    await openExamples(page);
    await expect(rows(page)).toHaveCount(6);
    const check = async () => {
      for (const r of await rows(page).all()) {
        await expect(r.getByRole('button')).toHaveCount(1);
        await expect(r.getByTestId('example-size')).toHaveCount(1);
        await expect(r.getByTestId('example-size')).toHaveText(SIZE_LABEL);
      }
    };
    await check();
    await expect(rows(page).getByTestId('example-size')).toHaveText([
      'Comes with the app',
      '7.4 MB download',
      '4.1 MB download',
      '464 KB download',
      '464 KB download',
      '1 KB download',
    ]);
    await expect(rows(page).getByRole('button')).toHaveText([
      'Open',
      'Download and open',
      'Download and open',
      'Download and open',
      'Download and open',
      'Download and load',
    ]);
    await expect(list(page).locator('select')).toHaveCount(0);
    await expect(list(page).getByRole('combobox')).toHaveCount(0);
    await expect(list(page).getByRole('listbox')).toHaveCount(0);
    // One primary button on the screen while nothing is open: the viewer's "Choose files".
    // The list's buttons are all secondary (review of #173, L6).
    await expect(primaryButtons(panel(page))).toHaveCount(0);
    await expect(primaryButtons(page.getByRole('region', { name: 'Image viewer' }))).toHaveText('Choose files');
    // The credit is on screen once: in the first row, not a second time in the viewer (L1).
    await expect(page.getByTestId('viewer-example-credit')).toHaveCount(0);

    // Each row says in one line what the image is, where it is from and its licence.
    // The first is the real chest CT, with the credit its licence (CC BY 4.0) asks for.
    await expect(rows(page).nth(0)).toContainText(EXAMPLE_CT.rowName);
    // (The title says "Chest CT", so the line under it starts at the collection.)
    await expect(rows(page).nth(0)).toContainText(CREDIT_LINE.replace('Chest CT: ', ''));
    await expect(rows(page).nth(0)).not.toContainText('Chest CT: ');
    // The three images taken from niivue-demo-images name their own origin, and no licence:
    // that repository's BSD licence is not a statement about the images (review of #173, H2).
    await expect(rows(page).nth(1)).toContainText('Real abdominal CT (3D Slicer sample CTA-cardio, via niivue-demo-images). Image terms not stated. Model CC0.');
    await expect(rows(page).nth(2)).toContainText('Average T1 brain (ICBM 152 2009, McConnell Brain Imaging Centre, MNI), via niivue-demo-images. Image only.');
    // The head CT angiogram is not in Hounsfield units, and its row says so.
    await expect(rows(page).nth(3)).toContainText(HEAD);
    await expect(rows(page).nth(3)).toContainText('Real head CT angiogram; values are not in HU (IBIS PRISMDatabase, via niivue-demo-images). Image terms not stated.');
    await expect(rows(page).nth(4)).toContainText('Image: as above.');
    for (const i of [1, 2, 3, 4]) await expect(rows(page).nth(i)).not.toContainText(/BSD|CC BY/);
    await expect(page.getByTestId('examples-panel')).not.toContainText(/synthetic|made up|phantom|\bkit\b|\bbundle\b/i);

    // File names, delete and sources are behind one disclosure, closed at first.
    const manage = page.getByRole('button', { name: 'Manage downloads' });
    await expect(manage).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('example-credits')).toBeHidden();
    await manage.click();
    await expect(page.getByText('No example has been downloaded.')).toBeVisible();
    const credits = page.getByTestId('example-credits').getByRole('listitem');
    await expect(credits).toHaveCount(await rows(page).count());
    await expect(credits.nth(0)).toContainText('Chest CT from the collection Lung-PET-CT-Dx (Li, Wang, Li, Lu, HuangFu and Wang, 2020, The Cancer Imaging Archive');
    await expect(credits.nth(0)).toContainText('Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Changes were made:');
    await expect(credits.nth(3)).toContainText('names github.com/IbisNeuronav/PRISMDatabase (IBIS) as its origin. Neither states terms for this image.');
    await expect(credits.nth(1)).toContainText('comes from a 3D Slicer example dataset (CTA-cardio). Terms for the image are not stated there.');
    await expect(credits.nth(2)).toContainText('The atlas has its own terms of use, published by that centre; they were not re-read for this list.');
    for (const i of [1, 2, 3]) {
      await expect(credits.nth(i)).toContainText('The BSD 2-Clause licence of niivue-demo-images covers that repository; it is not a statement about this image.');
    }
    await manage.click();

    // With an example open, its row turns into the next step: still one button and a size.
    await shippedExampleRow(page).getByRole('button', { name: OPEN_SHIPPED, exact: true }).click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    await expect(rows(page).nth(0).getByRole('button')).toHaveText('Run the example model');
    await check();
    await expect(primaryButtons(panel(page))).toHaveText('Run the example model');
  });

  test('criteria 7, 8: a download shows a bar, bytes and Cancel at once; Cancel leaves nothing behind', async ({ page, context }) => {
    const external = await serveExamples(context, { delayMs: 5_000 });
    await openExamples(page);
    const abdo = row(page, 'Abdominal CT');
    await expect(abdo.getByTestId('example-size')).toHaveText('7.4 MB download');
    await abdo.getByRole('button', { name: 'Download and open' }).click();

    // 7. Within a second: a determinate bar, bytes of bytes, Cancel, and the status bar.
    const bar = abdo.getByRole('progressbar');
    await expect(bar).toHaveAttribute('aria-valuenow', /^\d+$/, { timeout: 1_000 });
    await expect(bar).toHaveAttribute('aria-valuemin', '0');
    await expect(bar).toHaveAttribute('aria-valuemax', '100');
    await expect(bar).toHaveAccessibleName('Downloading Abdominal CT');
    await expect(bar).toHaveAttribute('aria-valuetext', /^\d+ %, \d+ (KB|MB) of \d+ (KB|MB)/);
    await expect(abdo.getByTestId('example-progress-text')).toHaveText(PROGRESS_TEXT, { timeout: 1_000 });
    await expect(abdo).toContainText(PROGRESS_TEXT);
    await expect(abdo.getByRole('button', { name: 'Cancel' })).toBeVisible({ timeout: 1_000 });
    await expect(abdo.getByRole('button')).toHaveCount(1);
    await expect(statusBar(page)).toContainText('Downloading example', { timeout: 1_000 });
    // "7% Downloading example": the percentage first since the status bar is one flat row (#168,
    // N4), with a space between; the stage first before it.
    await expect(statusBar(page)).toContainText(DOWNLOADING_PCT);
    // Said once to screen readers, with the size.
    await expect(announcement(page)).toHaveText('Downloading Abdominal CT, 7.4 MB.');
    await expect(announcement(page)).toHaveAttribute('aria-live', 'polite');
    // No time left is said before data has arrived for two seconds.
    await expect(abdo).not.toContainText(/ left/);
    // The other rows wait their turn.
    await expect(row(page, 'Brain MR template').getByRole('button')).toBeDisabled();

    // 8. Cancel: within a second the row offers the download again, with no error.
    const cancel = abdo.getByRole('button', { name: 'Cancel' });
    await cancel.focus();
    await page.keyboard.press('Enter');
    const again = abdo.getByRole('button', { name: 'Download and open' });
    await expect(again).toBeVisible({ timeout: 1_000 });
    await expect(again).toBeEnabled();
    await expect(again).toBeFocused();
    await expect(abdo.getByRole('progressbar')).toHaveCount(0);
    await expect(page.getByTestId('examples-panel').getByRole('alert')).toHaveCount(0);
    await expect(errorList(page)).toHaveCount(0);
    await expect(statusBar(page)).not.toContainText('Downloading example');
    await expect(announcement(page)).toHaveText('Download cancelled.');
    await expect(abdo.getByTestId('example-size')).toHaveText('7.4 MB download');
    await expect(study(page)).toContainText('No study open');

    // Nothing is kept of it: not in browser storage, not in the list of saved files.
    expect(await savedFiles(page)).toEqual([]);
    await page.getByRole('button', { name: 'Manage downloads' }).click();
    await expect(page.getByText('No example has been downloaded.')).toBeVisible();
    // Only the first file was asked for; the answer held back by the test never arrived.
    expect(external.map((u) => u.split('/').pop())).toEqual(['CT_Abdo.nii.gz']);
    await page.waitForTimeout(5_500);
    expect(await savedFiles(page)).toEqual([]);
    await expect(study(page)).toContainText('No study open');
  });

  test('criterion 7 in motion: the bar and the bytes follow the stream; a time left is said after two seconds of data', async ({
    page,
    context,
  }) => {
    await serveExamples(context);
    // The answer arrives whole from the test; hand it to the app in 20 parts, one every 300 ms
    // (6 s in all), as a slow connection would.
    await page.addInitScript(() => {
      const real = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.startsWith('https://raw.githubusercontent.com/')) return real(input, init);
        const resp = await real(input, init);
        if (!resp.ok) return resp;
        const all = new Uint8Array(await resp.arrayBuffer());
        // Only the image is slowed; the two small model files arrive as they are.
        if (all.length < 10_000) return new Response(all, { status: 200, headers: { 'content-length': String(all.length) } });
        const part = Math.ceil(all.length / 20);
        let at = 0;
        let timer: ReturnType<typeof setInterval>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            timer = setInterval(() => {
              if (at >= all.length) {
                clearInterval(timer);
                c.close();
                return;
              }
              c.enqueue(all.subarray(at, at + part));
              at += part;
            }, 300);
            init?.signal?.addEventListener('abort', () => {
              clearInterval(timer);
              c.error(new DOMException('Aborted', 'AbortError'));
            });
          },
          cancel: () => clearInterval(timer),
        });
        return new Response(body, { status: 200, headers: { 'content-length': String(all.length) } });
      };
    });
    await openExamples(page);
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    const bar = head.getByRole('progressbar');
    const text = head.getByTestId('example-progress-text');
    const now = async () => Number(await bar.getAttribute('aria-valuenow'));

    // Bytes received so far of the three files' size (475,211 bytes: 464 KB).
    await expect(text).toHaveText(/^\d+ KB of 464 KB$/);
    await expect.poll(now).toBeGreaterThan(0);
    const early = await now();
    expect(early).toBeLessThan(50);
    await expect(text).not.toContainText('left');
    // Later: further on, never backwards, and a time left once two seconds of data are in.
    await expect(text).toHaveText(/^\d+ KB of 464 KB, about \d+ s left$/, { timeout: 5_000 });
    const later = await now();
    expect(later).toBeGreaterThan(early);
    expect(later).toBeLessThanOrEqual(100);
    await expect(statusBar(page)).toContainText(DOWNLOADING_PCT);
    // The bar's own text says the same to assistive technology.
    await expect(bar).toHaveAttribute('aria-valuetext', /^\d+ %, \d+ KB of 464 KB/);

    // It ends by itself: the study opens and the status bar lets go of the line.
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(statusBar(page)).not.toContainText('Downloading example');
    await expect(head.getByRole('progressbar')).toHaveCount(0);
  });

  test('criterion 9: when the download ends the study opens by itself, with focus on the next step', async ({ page, context }) => {
    const external = await serveExamples(context);
    const clicks = await countClicks(page);
    await openExamples(page);
    const before = await clicks();
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    // One click did it all.
    expect((await clicks()) - before).toBe(1);
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    const next = head.getByRole('button', { name: 'Run the example model' });
    await expect(next).toBeFocused();
    await expect(head.getByRole('button')).toHaveCount(1);
    await expect(head.getByTestId('example-size')).toHaveText('Saved on this device');
    await expect(primaryButtons(panel(page))).toHaveCount(1);
    // Start and end were announced, nothing in between is left.
    await expect(announcement(page)).toHaveText(`${HEAD} is open.`);
    // The three files, once each, in order; all saved.
    expect(external.map((u) => u.split('/').pop())).toEqual(HEAD_FILES);
    expect(await savedFiles(page)).toEqual([...HEAD_FILES].sort());
    // The row that shares the image needs only its own model now.
    const second = row(page, 'Head CT angiogram, second model');
    await expect(second.getByTestId('example-size')).toHaveText('1 KB download');
    await expect(second.getByRole('button')).toHaveText('Download and open');

    // Saved files can be removed under "Manage downloads"; the row then offers the whole download again.
    await page.getByRole('button', { name: 'Manage downloads' }).click();
    await page.getByRole('button', { name: 'Delete CT_AVM.nii.gz' }).click();
    await expect(second.getByTestId('example-size')).toHaveText('464 KB download');
    await page.getByRole('button', { name: 'Remove all downloaded examples' }).click();
    await expect(page.getByText('No example has been downloaded.')).toBeVisible();
    expect(await savedFiles(page)).toEqual([]);
    await expect(errorList(page)).toHaveCount(0);
  });

  test('criterion 10: a failed download says so once, in the row, with one way on', async ({ page, context }) => {
    await serveExamples(context, { status: 404 });
    await openExamples(page);
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    const alert = head.getByRole('alert');
    await expect(alert).toHaveCount(1);
    await expect(alert).toHaveText('The download server answered 404. Try again later, or use the example that comes with the app.');
    await expect(alert).toContainText('404');
    await expect(alert).not.toContainText(';');
    await expect(alert).not.toContainText(/\.json|\.onnx|\.nii|https?:/);
    await expect(head.getByRole('button')).toHaveText('Try again');
    await expect(head.getByRole('button', { name: 'Try again' })).toBeFocused();
    // One message in one place: no second copy in the shell's error list or in another row.
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(errorList(page)).toHaveCount(0);
    await expect(statusBar(page)).not.toContainText('Downloading example');
    expect(await savedFiles(page)).toEqual([]);
    await expect(row(page, 'Brain MR template').getByRole('button')).toHaveText('Download and open');

    // The server is back: "Try again" downloads and opens, and the message goes.
    await context.unroute(EXAMPLE_HOST);
    await serveExamples(context);
    await head.getByRole('button', { name: 'Try again' }).click();
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a connection lost part way says how much was saved and keeps it', async ({ page, context }) => {
    // The image arrives, then the connection goes.
    let n = 0;
    await context.route(EXAMPLE_HOST, async (route) => {
      n += 1;
      if (n > 1) return route.abort('internetdisconnected');
      const body = exampleBytes(route.request().url());
      return route.fulfill({ status: 200, body, headers: { 'content-length': String(body.length), 'access-control-allow-origin': '*' } });
    });
    await openExamples(page);
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    await expect(head.getByRole('alert')).toHaveText('The connection was lost. 1 of 3 files saved.');
    await expect(head.getByRole('button')).toHaveText('Try again');
    // What is left to download is the two small files.
    await expect(head.getByTestId('example-size')).toHaveText('1 KB download');
    expect(await savedFiles(page)).toEqual(['CT_AVM.nii.gz']);
    await expect(page.getByRole('alert')).toHaveCount(1);
  });

  test('going offline during a download says so in plain words, not "Failed to fetch"', async ({ page, context }) => {
    // The answer is held back until the test lets the connection drop.
    let drop!: () => void;
    const dropped = new Promise<void>((r) => void (drop = r));
    await context.route(EXAMPLE_HOST, async (route) => {
      await dropped;
      await route.abort('internetdisconnected').catch(() => undefined);
    });
    await openExamples(page);
    const abdo = row(page, 'Abdominal CT');
    await abdo.getByRole('button', { name: 'Download and open' }).click();
    await expect(abdo.getByRole('progressbar')).toBeVisible();
    await context.setOffline(true);
    try {
      drop();
      const alert = abdo.getByRole('alert');
      await expect(alert).toHaveText('You are offline. Connect once to download this example.');
      await expect(page.getByRole('alert')).toHaveCount(1);
      await expect(page.getByTestId('examples-panel')).not.toContainText('Failed to fetch');
      // Nothing to press until there is a network again.
      await expect(abdo.getByRole('button', { name: 'Try again' })).toBeDisabled();
      await expect(abdo.getByTestId('example-size')).toHaveText('Needs a network connection (7.4 MB).');
      expect(await savedFiles(page)).toEqual([]);
    } finally {
      await context.setOffline(false);
    }
    await expect(abdo.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  test('criterion 11: with no network, downloads are disabled and say what they need', async ({ page, context }) => {
    await serveExamples(context);
    await openExamples(page);
    await context.setOffline(true);
    try {
      const downloads = page.getByRole('button', { name: /^Download and (open|load) / });
      await expect(downloads).toHaveCount(5);
      for (const b of await downloads.all()) await expect(b).toBeDisabled();
      for (const r of await rows(page).filter({ has: downloads }).all()) await expect(r).toContainText('Needs a network connection');
      await expect(row(page, 'Abdominal CT').getByTestId('example-size')).toHaveText('Needs a network connection (7.4 MB).');
      await expect(row(page, 'Brain MR template').getByTestId('example-size')).toHaveText('Needs a network connection (4.1 MB).');
      // The size is the button's description, so a screen reader hears why it is disabled.
      await expect(row(page, 'Abdominal CT').getByRole('button')).toHaveAccessibleDescription('Needs a network connection (7.4 MB).');
      // The example that comes with the app needs none.
      await expect(shippedExampleRow(page).getByRole('button', { name: OPEN_SHIPPED, exact: true })).toBeEnabled();
      await expect(page.getByTestId('examples-panel').getByRole('alert')).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    // Back online, the downloads are offered again.
    await expect(row(page, 'Abdominal CT').getByRole('button', { name: 'Download and open' })).toBeEnabled();
    await expect(row(page, 'Abdominal CT').getByTestId('example-size')).toHaveText('7.4 MB download');
  });

  test('an error page answered with 200 is not saved as the example: one sentence, "Try again", nothing kept', async ({
    page,
    context,
  }) => {
    // What a proxy or a sign-in wall sends: status 200 and a page instead of the file.
    await context.route(EXAMPLE_HOST, (route) =>
      route.fulfill({
        status: 200,
        body: '<!doctype html><html><body><h1>Sign in to continue</h1></body></html>',
        headers: { 'content-type': 'text/html', 'access-control-allow-origin': '*' },
      }),
    );
    await openExamples(page);
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    const alert = head.getByRole('alert');
    await expect(alert).toHaveText('The download was not the expected file, so nothing was saved. Try again.');
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(head).toHaveAttribute('data-state', 'download');
    await expect(head.getByRole('button')).toHaveText('Try again');
    await expect(head.getByTestId('example-size')).toHaveText('464 KB download');
    await expect(study(page)).toContainText('No study open');
    expect(await savedFiles(page)).toEqual([]);
    await expect(errorList(page)).toHaveCount(0);

    // The real files: "Try again" downloads and opens, and the message goes.
    await context.unroute(EXAMPLE_HOST);
    await serveExamples(context);
    await head.getByRole('button', { name: 'Try again' }).click();
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a file cut short is not saved, even when the server\'s size agrees with what came', async ({ page, context }) => {
    await context.route(EXAMPLE_HOST, (route) => {
      const whole = exampleBytes(route.request().url());
      const body = whole.subarray(0, Math.min(whole.length, 200_000));
      return route.fulfill({ status: 200, body, headers: { 'content-length': String(body.length), 'access-control-allow-origin': '*' } });
    });
    await openExamples(page);
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    await expect(head.getByRole('alert')).toHaveText('The download was not the expected file, so nothing was saved. Try again.');
    await expect(page.getByTestId('examples-panel')).not.toContainText('Failed to fetch');
    await expect(head.getByRole('button')).toHaveText('Try again');
    expect(await savedFiles(page)).toEqual([]);
    await expect(study(page)).toContainText('No study open');
  });

  test('a saved copy that is not the listed file is removed when opened, and the row offers the download again', async ({
    page,
    context,
  }) => {
    const external = await serveExamples(context);
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    // What a version before this check could leave behind: an error page saved under the image's name.
    await page.evaluate(async (files) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('tamias-examples', { create: true });
      for (const [name, text] of files) {
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write(text);
        await w.close();
      }
    }, HEAD_FILES.map((n) => [n, '<html>Not Found</html>'] as const));
    await page.getByRole('radio', { name: 'Examples' }).click();
    const head = row(page, HEAD);
    await expect(head.getByTestId('example-size')).toHaveText('Saved on this device');
    await head.getByRole('button', { name: `Open ${HEAD}`, exact: true }).click();

    await expect(head.getByRole('alert')).toHaveText('The saved copy could not be read and was removed. Download it again.');
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(head).toHaveAttribute('data-state', 'download');
    const again = head.getByRole('button', { name: `Download and open ${HEAD}`, exact: true });
    await expect(again).toBeFocused();
    await expect(head.getByTestId('example-size')).toHaveText('464 KB download');
    expect(await savedFiles(page)).toEqual([]);
    await expect(study(page)).toContainText('No study open');
    await expect(errorList(page)).toHaveCount(0);
    expect(external).toEqual([]);

    // One press: the real files are fetched and the study opens.
    await again.click();
    await expect(study(page)).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await savedFiles(page)).toEqual([...HEAD_FILES].sort());
  });

  test('"CT scan" during a download opens at once, and the finished download does not replace it', async ({ page, context }) => {
    // The download's answers are held back for 8 s.
    await serveExamples(context, { delayMs: 8_000 });
    await openExamples(page);
    const head = row(page, HEAD);
    await head.getByRole('button', { name: 'Download and open' }).click();
    await expect(head.getByRole('progressbar')).toBeVisible();

    // Home, then "CT scan": the example that comes with the app does not wait for the download.
    await page.evaluate(() => void (window.location.hash = '#/home'));
    await home(page).getByTestId('home-example-ct').click();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 7_000 });
    // The download goes on meanwhile, with its bar.
    await expect(head.getByRole('progressbar')).toBeVisible();

    // When it ends, the study the reader opened stays; the row is saved, with Open.
    await expect(head.getByTestId('example-size')).toHaveText('Saved on this device', { timeout: 60_000 });
    await expect(head.getByRole('button')).toHaveText('Open');
    await expect(announcement(page)).toHaveText(`${HEAD} is saved on this device.`);
    await page.waitForTimeout(1_500);
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName);
    await expect(study(page)).not.toContainText('CT_AVM.nii.gz');
    expect(await savedFiles(page)).toEqual([...HEAD_FILES].sort());
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  // CI failed here once in two runs (#173): focus was asked for one frame after the saved copy
  // was removed, the frame came before the page had drawn the row again, and the button was
  // still the disabled "Open". This test makes frames pass first, every time.
  test('a saved copy removed while the page draws late: focus still lands on "Download and open", and stays', async ({
    page,
    context,
  }) => {
    await serveExamples(context);
    const drawing = await drawingHeldBack(page);
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    await page.evaluate(async (files) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('tamias-examples', { create: true });
      for (const name of files) {
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write('<html>Not Found</html>');
        await w.close();
      }
    }, HEAD_FILES);
    await page.getByRole('radio', { name: 'Examples' }).click();
    const head = row(page, HEAD);
    const open = head.getByRole('button', { name: `Open ${HEAD}`, exact: true });
    await expect(open).toBeEnabled();

    await drawing.hold();
    await open.click();
    // The copy is gone; the row on screen is still the old one, and frames pass.
    await expect.poll(() => savedFiles(page)).toEqual([]);
    await page.waitForTimeout(500);
    await expect(head).toHaveAttribute('data-state', 'saved');
    await drawing.release();

    await expect(head.getByRole('alert')).toHaveText('The saved copy could not be read and was removed. Download it again.');
    const again = head.getByRole('button', { name: `Download and open ${HEAD}`, exact: true });
    await expect(again).toBeEnabled();
    await expect(again).toBeFocused();
    // Nothing takes focus away afterwards.
    await page.waitForTimeout(1_000);
    await expect(again).toBeFocused();
  });

  test('every row is reached and used from the keyboard, in order', async ({ page, context }) => {
    await serveExamples(context);
    await openExamples(page);
    await page.getByRole('radio', { name: 'Examples' }).focus();
    const expected = ['Open', 'Download and open', 'Download and open', 'Download and open', 'Download and open', 'Download and load', 'Manage downloads'];
    for (const name of expected) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(name);
      // The focus ring shows.
      expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).not.toBe('none');
    }
    // Each button is named with its row, so no two of the six have the same name (review of #173, M3).
    const names = [
      OPEN_SHIPPED,
      'Download and open Abdominal CT',
      'Download and open Brain MR template',
      `Download and open ${HEAD}`,
      'Download and open Head CT angiogram, second model',
      'Download and load Threshold model, for your own CT',
    ];
    for (const [i, name] of names.entries()) await expect(rows(page).nth(i).getByRole('button')).toHaveAccessibleName(name);
    expect(new Set(names).size).toBe(6);
    // Back to the first row; Enter opens it.
    for (let i = 0; i < expected.length - 1; i++) await page.keyboard.press('Shift+Tab');
    await expect(shippedExampleRow(page).getByRole('button', { name: OPEN_SHIPPED, exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    await expect(page.getByRole('button', { name: 'Run the example model' })).toBeFocused();
  });

  test('Open remembers the source used last, for this profile', async ({ page }) => {
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    await expect(page.getByRole('radio', { name: 'Local' })).toBeChecked();
    await page.getByRole('radio', { name: 'Examples' }).click();
    await page.reload();
    await waitForViewer(page);
    await expect(page.getByRole('radio', { name: 'Examples' })).toBeChecked();
    await expect(rows(page).first()).toBeVisible();
    // Kept in the profile's own namespace, so deleting the profile removes it.
    expect(await page.evaluate(() => localStorage.getItem('tamias.radiology.openSource.v1__u_local-default'))).toBe('examples');
    await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
    await page.reload();
    await waitForViewer(page);
    await expect(page.getByRole('radio', { name: 'Public archive (IDC)' })).toBeChecked();
  });

  test('Settings › About gives the example image\'s attribution in full', async ({ page }) => {
    await page.goto('/#/settings/about');
    const credit = page.getByTestId('about-example-credit');
    await expect(credit.getByRole('heading', { name: 'Example image' })).toBeVisible();
    await expect(credit).toContainText('Chest CT from the collection Lung-PET-CT-Dx (Li, Wang, Li, Lu, HuangFu and Wang, 2020, The Cancer Imaging Archive, https://doi.org/10.7937/TCIA.2020.NNC2-0461)');
    await expect(credit).toContainText('Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Changes were made:');
    await expect(credit).toContainText('do not endorse TAMIAS or this use.');
  });

  test('the palette lists all examples and opens the example CT', async ({ page }) => {
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const field = palette.getByRole('combobox', { name: 'Search or run a command' });
    // The shortcut is pressed again if the app was not listening yet (right after a load).
    const openPalette = () =>
      expect(async () => {
        if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
        await expect(field).toBeFocused({ timeout: 1000 });
      }).toPass();
    await page.goto('/#/evaluate/leaderboard');
    await openPalette();
    await field.fill('radiology examples');
    await expect(palette.getByRole('option', { selected: true })).toContainText('See all radiology examples');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('radio', { name: 'Examples' })).toBeChecked();
    await expect(list(page)).toBeFocused();

    await openPalette();
    await field.fill('example ct');
    await expect(palette.getByRole('option', { selected: true })).toContainText('Open the example CT');
    await page.keyboard.press('Enter');
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    await expect(page.getByRole('button', { name: 'Run the example model' })).toBeFocused();
  });
});

test.describe('window sizes', () => {
  for (const [width, height] of [
    [1024, 768],
    [1366, 768],
    [1920, 1080],
  ] as const) {
    test(`${width} × ${height}: Home and the examples list fit, nothing is cut off`, async ({ page, context }) => {
      await serveExamples(context);
      await page.setViewportSize({ width, height });
      await page.goto('/');
      await expect(home(page).getByTestId('home-example-ct')).toBeVisible();
      // Home does not scroll sideways, and the first step's buttons are in view without scrolling.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await expect(home(page).getByTestId('home-example-ct')).toBeInViewport();
      await expect(home(page).getByTestId('home-example-slide')).toBeInViewport();
      await expect(home(page).getByRole('list', { name: 'Tasks' }).getByRole('button')).toHaveCount(4);

      await openExamples(page);
      // No row's text or button is cut off by the panel.
      const cut = await rows(page).evaluateAll((els) =>
        els.flatMap((el) =>
          [el, ...Array.from(el.querySelectorAll<HTMLElement>('button, p, span, div'))]
            .filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX !== 'visible')
            .map((x) => x.textContent ?? ''),
        ),
      );
      expect(cut).toEqual([]);
      const panelBox = (await panel(page).boundingBox())!;
      for (const b of await rows(page).getByRole('button').all()) {
        const box = (await b.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(panelBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
      }
    });
  }
});
