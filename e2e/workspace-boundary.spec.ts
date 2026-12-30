import { expect, test, type Page } from '@playwright/test';
import { openShippedExample, waitForViewer } from './fixtures/ohif';
import { EXAMPLE_CT } from './fixtures/example-ct';

/**
 * Each workspace loads on first use (#160) inside its own boundary: if its
 * code cannot be loaded, only its area says so, with Reload, and the study
 * open in Review stays; a slow load says "Loading …" after a moment.
 */

test.use({ serviceWorkers: 'block' });

const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });

test('a workspace whose code cannot be loaded says so in its own area; the open study stays', async ({ page }) => {
  test.setTimeout(240_000);
  await page.route(/\/assets\/LibraryWorkspace-[\w-]+\.js$/, (route) => route.abort('failed'));
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await openShippedExample(page);

  await rail(page).getByRole('button', { name: 'Library', exact: true }).click();
  const area = page.getByRole('main', { name: 'Library' });
  await expect(area.getByRole('alert')).toContainText('Library could not be opened');
  await expect(area.getByRole('alert')).toContainText('This tab is out of date. Reload it to keep working.');
  await expect(area.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  // The rest of the app is still there, the viewer and its study included.
  await expect(page.getByRole('heading', { name: 'Something went wrong' })).toHaveCount(0);
  await expect(page.locator('iframe[title="OHIF viewer"]')).toHaveCount(1);

  // Back in Review, the study is still open (the top bar names it there).
  await rail(page).getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName);
  await expect(page.getByRole('main', { name: 'Library' })).toHaveCount(0);
});

test('a slow workspace says "Loading …" until it is there', async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/assets\/MonitorWorkspace-[\w-]+\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await rail(page).getByRole('button', { name: 'Monitor', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Loading Monitor…' })).toBeVisible();
  release();
  await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
  await expect(page.getByRole('main', { name: 'Monitor' })).toBeFocused();
  await expect(page.getByText('Loading Monitor…')).toHaveCount(0);
});

test('a workspace that fails while drawing goes to the app\'s own error screen, crash log and audit log', async ({ page }) => {
  // The Library chunk loads, but its page throws when drawn (a real bug, not an old tab).
  await page.route(/\/assets\/LibraryWorkspace-[\w-]+\.js$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace(
      // The minifier's name for the component may hold a `$` (for example `$l`).
      /export\{([\w$]+) as LibraryWorkspace\}/,
      'const __drawFails=()=>{throw new Error("Test: Library failed to draw")};export{__drawFails as LibraryWorkspace}'
    );
    expect(body).toContain('__drawFails');
    await route.fulfill({ response: res, body });
  });
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await rail(page).getByRole('button', { name: 'Library', exact: true }).click();

  const screen = page.getByRole('alert').filter({ hasText: 'Something went wrong' });
  await expect(screen).toContainText('Test: Library failed to draw');
  await expect(screen.getByRole('button', { name: 'Dismiss' })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Save crash report' })).toBeVisible();
  await expect(page.getByText('Library could not be opened')).toHaveCount(0);
  // Recorded once in the crash log, and in the audit log.
  const crashes = (await page.evaluate(() => JSON.parse(localStorage.getItem('tamias-crash-log') ?? '{"entries":[]}'))) as {
    entries: { source: string; message: string; count: number }[];
  };
  const drawn = crashes.entries.filter((e) => e.message === 'Test: Library failed to draw');
  expect(drawn).toHaveLength(1);
  expect(drawn[0]).toMatchObject({ source: 'render', count: 1 });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        try {
          const dir = await navigator.storage.getDirectory();
          return await (await (await dir.getFileHandle('tamias-audit.log')).getFile()).text();
        } catch {
          return '';
        }
      })
    )
    .toMatch(/app-error[^\n]*Test: Library failed to draw|Test: Library failed to draw[^\n]*app-error/);
});
