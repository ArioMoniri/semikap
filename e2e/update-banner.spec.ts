import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectNothingFloatsOverWork, exposeStores, setStores } from './fixtures/notices';
import { openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * The update banner and the update page (Settings › About), desktop and web.
 *
 * Desktop: the updater plugin is answered in the page, as the Tauri shell
 * would answer it (window.__TAURI_INTERNALS__): `plugin:updater|check` returns
 * the version in localStorage `__stubVersion` (the next minor version by default), and
 * `plugin:updater|download_and_install` reports progress on its channel, then
 * waits for the test to finish or fail it. No request leaves the page.
 *
 * Web: a waiting version is set in the notice store (exposeStores), as the
 * service worker watch sets it.
 *
 * E2E_SHOTS=<dir> saves the banner and the page at 1024 and 1440 px in both themes.
 */

const SHOTS = process.env.E2E_SHOTS;

/** This build's version (package.json), the next minor version offered, and a patch of that. */
const CURRENT = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
const [MAJOR, MINOR] = CURRENT.split('.').map(Number) as [number, number];
const NEXT = `${MAJOR}.${MINOR + 1}.0`;
const NEWER = `${MAJOR}.${MINOR + 1}.1`;

const NOTES = [
  '## What changed',
  '',
  'This release adds the comparison bundle export and makes the slide tile cache use less memory.',
  '',
  '- Faster first paint',
  '- **Fixed** the window level menu for MR series opened from `NIfTI` files',
  '',
  'See the [full changelog](https://github.com/ArioMoniri/semikap/blob/main/CHANGELOG.md).',
].join('\n');

/** 48 MB, of which 42 % arrives before the download waits. */
const TOTAL = 48_000_000;
const FIRST = 20_160_000;

async function stubUpdater(page: Page): Promise<void> {
  await page.addInitScript(
    ({ notes, total, first, current, next }) => {
      const w = window as unknown as Record<string, unknown> & { __calls: string[] };
      w.__calls = [];
      let downloads = 0;
      w.__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
          w.__calls.push(cmd);
          if (cmd === 'plugin:updater|check') {
            const version = localStorage.getItem('__stubVersion') ?? next;
            return {
              rid: 7,
              available: true,
              currentVersion: current,
              version,
              date: '2026-12-20T10:00:00Z',
              body: notes,
              rawJson: {},
            };
          }
          if (cmd === 'plugin:updater|download_and_install') {
            downloads++;
            const channel = args.onEvent as { id: number };
            const send = (message: unknown, index: number) =>
              (w[`_${channel.id}`] as ((m: unknown) => void) | undefined)?.({ message, index });
            send({ event: 'Started', data: { contentLength: total } }, 0);
            if (downloads > 1 || localStorage.getItem('__stubInstall') === 'ok') {
              send({ event: 'Progress', data: { chunkLength: total } }, 1);
              send({ event: 'Finished' }, 2);
              return null;
            }
            send({ event: 'Progress', data: { chunkLength: first } }, 1);
            return new Promise((_resolve, reject) => {
              w.__failDownload = () =>
                reject('error sending request for url (https://github.com/): connection refused');
            });
          }
          if (cmd === 'plugin:process|restart') return null;
          if (cmd.startsWith('plugin:resources|')) return null;
          throw new Error(`not available in this test: ${cmd}`);
        },
        transformCallback: (cb: unknown) => {
          const id = Math.floor(Math.random() * 1e9);
          w[`_${id}`] = cb;
          return id;
        },
        unregisterCallback: (id: number) => {
          delete w[`_${id}`];
        },
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      };
    },
    { notes: NOTES, total: TOTAL, first: FIRST, current: CURRENT, next: NEXT }
  );
}

const banner = (page: Page) => page.getByRole('region', { name: 'Update', exact: true });
const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });
const updates = (page: Page) => page.getByRole('region', { name: 'Updates', exact: true });
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __calls: string[] }).__calls);

test.use({ serviceWorkers: 'block' });

test('the banner offers the new version; "Later" puts it off until a newer one', async ({
  page,
}) => {
  await stubUpdater(page);
  await page.goto('/#/home');
  await expect(banner(page)).toBeVisible({ timeout: 60_000 });
  await expect(banner(page)).toContainText(`TAMIAS ${NEXT} is available`);
  await expect(banner(page).getByRole('button')).toHaveText([
    "What's new",
    'Install and restart',
    'Later',
  ]);
  // One quiet line: no dialog opened by itself, nothing laid over the page.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectNothingFloatsOverWork(page, 'banner on Home');

  await banner(page).getByRole('button', { name: 'Later' }).click();
  await expect(banner(page)).toHaveCount(0);
  // The status bar still says so.
  await expect(statusBar(page).getByRole('button', { name: 'Update available' })).toBeVisible();

  // The same version after a restart: no banner.
  await page.reload();
  await expect(statusBar(page).getByRole('button', { name: 'Update available' })).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForTimeout(500);
  await expect(banner(page)).toHaveCount(0);

  // A newer one: the banner is back.
  await page.evaluate((v) => localStorage.setItem('__stubVersion', v), NEWER);
  await page.reload();
  await expect(banner(page)).toContainText(`TAMIAS ${NEWER} is available`, { timeout: 60_000 });
});

test('"What\'s new" opens the update page: both versions, the notes as written, and where updates come from', async ({
  page,
}) => {
  await stubUpdater(page);
  await page.goto('/#/home');
  await banner(page).getByRole('button', { name: "What's new" }).click();
  const region = updates(page);
  await expect(region).toBeVisible();
  await expect(region).toContainText('This version');
  await expect(region).toContainText(CURRENT);
  await expect(region).toContainText('New version');
  await expect(region).toContainText(NEXT);
  // The notes, rendered: a heading, a list, bold, code and a link, not markdown marks.
  await expect(region.getByRole('heading', { name: 'What changed' })).toBeVisible();
  await expect(region.getByRole('listitem')).toHaveCount(2);
  await expect(region.getByRole('listitem').first()).toHaveText('Faster first paint');
  await expect(region.locator('strong', { hasText: 'Fixed' })).toBeVisible();
  await expect(region.locator('code', { hasText: 'NIfTI' })).toBeVisible();
  await expect(region.getByRole('link', { name: 'full changelog' })).toHaveAttribute(
    'href',
    'https://github.com/ArioMoniri/semikap/blob/main/CHANGELOG.md'
  );
  await expect(region).not.toContainText('##');
  await expect(region).not.toContainText('**');
  await expect(region).toContainText(
    "Updates are signed and come only from the project's GitHub releases."
  );
  // The banner is not repeated on the page that already says it all.
  await expect(banner(page)).toHaveCount(0);
});

test('the page shows the download, a plain error with "Try again", and restarts once installed', async ({
  page,
}) => {
  await stubUpdater(page);
  await page.goto('/#/settings/about');
  const region = updates(page);
  await expect(region.getByRole('button', { name: 'Install and restart' })).toBeVisible({
    timeout: 60_000,
  });
  await region.getByRole('button', { name: 'Install and restart' }).click();

  const bar = region.getByRole('progressbar', { name: 'Download' });
  await expect(bar).toHaveAttribute('aria-valuenow', '42');
  await expect(region).toContainText('20.2 of 48.0 MB');
  await expect(region.getByRole('button', { name: 'Install and restart' })).toHaveCount(0);

  await page.evaluate(() => (window as unknown as { __failDownload(): void }).__failDownload());
  await expect(region.getByRole('alert')).toHaveText(
    'The update could not be downloaded. Check the connection and try again.'
  );
  await expect(bar).toHaveCount(0);
  expect(await calls(page)).not.toContain('plugin:process|restart');

  await region.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => calls(page)).toContain('plugin:process|restart');
  expect(
    (await calls(page)).filter((c) => c === 'plugin:updater|download_and_install')
  ).toHaveLength(2);
});

test('with a study open, "Install and restart" first says what restarting closes', async ({
  page,
}) => {
  await stubUpdater(page);
  await page.goto('/#/radiology');
  await page.evaluate(() => localStorage.setItem('__stubInstall', 'ok'));
  await waitForViewer(page);
  await openCtAvm(page);
  await expect(banner(page)).toBeVisible({ timeout: 60_000 });
  await banner(page).getByRole('button', { name: 'Install and restart' }).click();
  const dialog = page.getByRole('dialog', { name: `TAMIAS ${NEXT} is available` });
  await expect(dialog).toContainText('Restarting closes the open study; open it again afterwards.');
  expect(await calls(page)).not.toContain('plugin:updater|download_and_install');
  await dialog.getByRole('button', { name: 'Restart to update' }).click();
  await expect.poll(() => calls(page)).toContain('plugin:process|restart');
});

test('the web app says a new version is ready, with Reload', async ({ page }) => {
  await exposeStores(page);
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  await setStores(page, null, { updateReady: true });
  await expect(banner(page)).toHaveText(/A new version of the web app is ready/);
  await expect(banner(page).getByRole('button')).toHaveText(['Reload', 'Later']);
  await expectNothingFloatsOverWork(page, 'web banner');
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, 'web-banner-dark.png') });
  }
  await banner(page).getByRole('button', { name: 'Later' }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(statusBar(page).getByRole('button', { name: 'Update ready' })).toBeVisible();
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1024, 1440]) {
    test(`banner and page fit at ${width} px, ${theme} theme`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width, height: 768 },
        colorScheme: theme,
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      await page.addInitScript((t) => localStorage.setItem('tamias-theme', t), theme);
      await stubUpdater(page);
      await page.goto('/#/home');
      await expect(banner(page)).toBeVisible({ timeout: 60_000 });
      const box = (await banner(page).boundingBox())!;
      // One line, the whole width, inside the window.
      expect(box.height).toBeLessThanOrEqual(40);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      for (const name of ["What's new", 'Install and restart', 'Later']) {
        const b = (await banner(page).getByRole('button', { name }).boundingBox())!;
        expect(b.x + b.width, name).toBeLessThanOrEqual(width);
        expect(b.y, name).toBeGreaterThanOrEqual(box.y);
      }
      await expectNothingFloatsOverWork(page, `banner ${width} ${theme}`);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: join(SHOTS, `banner-${theme}-${width}.png`) });
      }

      await page.goto('/#/settings/about');
      const region = updates(page);
      await region.getByRole('button', { name: 'Install and restart' }).click();
      await expect(region.getByRole('progressbar', { name: 'Download' })).toBeVisible();
      // Nothing on the page is wider than the window, and nothing scrolls sideways.
      const overflow = await region.evaluate((el) => {
        const r = el.getBoundingClientRect();
        let worst = r.right;
        for (const c of Array.from(el.querySelectorAll('*')))
          worst = Math.max(worst, c.getBoundingClientRect().right);
        return {
          right: worst,
          scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(overflow.right).toBeLessThanOrEqual(width);
      expect(overflow.scroll).toBe(0);
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `page-progress-${theme}-${width}.png`) });
        await page.evaluate(() =>
          (window as unknown as { __failDownload(): void }).__failDownload()
        );
        await expect(region.getByRole('alert')).toBeVisible();
        await page.screenshot({ path: join(SHOTS, `page-error-${theme}-${width}.png`) });
      }
      await context.close();
    });
  }
}
