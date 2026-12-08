import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Home and the labelled rail (docs/design/UX_SIMPLIFICATION.md §3.1, §4,
 * PR 7): a first run lands on Home; each task card and link opens the page it
 * names; returning users land where they left off; the wordmark goes Home;
 * the checklist hides and comes back from the palette; the Alt+Shift digits
 * still open the same workspaces; and nothing on Home leaves the origin.
 */

const home = (page: Page) => page.getByRole('main', { name: 'Home' });
const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const checklist = (page: Page) => page.getByRole('region', { name: 'Get started' });
const palette = (page: Page) => page.getByRole('dialog', { name: 'Command palette' });
const field = (page: Page) =>
  palette(page).getByRole('combobox', { name: 'Search or run a command' });
const card = (page: Page, name: string) =>
  home(page).getByRole('list', { name: 'Tasks' }).getByRole('button', { name, exact: true });

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

async function openPalette(page: Page): Promise<void> {
  await expect(async () => {
    if (!(await palette(page).isVisible())) await page.keyboard.press('Control+K');
    await expect(field(page)).toBeFocused({ timeout: 1000 });
  }).toPass();
}

async function gotoHome(page: Page): Promise<void> {
  await page.goto('/#/home');
  await expect(home(page).getByRole('heading', { level: 1 })).toHaveText('What do you want to do?');
}

/** The selected tab of a tab list, by the list's name. */
const selectedTab = (page: Page, list: string): Locator =>
  page.getByRole('tablist', { name: list }).getByRole('tab', { selected: true });

test('a first run (nothing stored, no hash) lands on Home', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  await expect(home(page).getByRole('heading', { level: 1 })).toHaveText('What do you want to do?');
  await expect(page).toHaveURL(/#\/home$/);
  await expect(rail(page).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute(
    'aria-current',
    'page'
  );
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeHidden();
  // Four task cards, the checklist at 0 of 5, the privacy line, no alert.
  await expect(home(page).getByRole('list', { name: 'Tasks' }).getByRole('button')).toHaveCount(4);
  await expect(checklist(page)).toContainText('0 of 5');
  await expect(checklist(page).getByRole('button', { name: 'Start' })).toHaveCount(1);
  await expect(home(page)).toContainText('Images, masks and results stay on this device.');
  await expect(home(page)).toContainText('Nothing yet.');
  await expect(home(page).getByRole('region', { name: /need.? a decision/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('each task card and link opens the page it names', async ({ page }) => {
  const errors = watchErrors(page);
  const benchmarkPage = (title: string) => async () => {
    await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  };
  const radiologyTab = (tab: string) => async () => {
    await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
    await expect(selectedTab(page, 'Radiology panels')).toHaveText(tab);
  };
  const cards: Array<[string, () => Promise<void>, RegExp]> = [
    ['Compare two models', benchmarkPage('Leaderboard'), /#\/benchmark\/leaderboard$/],
    ['Check a model over time', benchmarkPage('Monitoring'), /#\/benchmark\/monitoring$/],
    ['Review a study', radiologyTab('Data'), /#\/radiology\/data$/],
    ['Annotate', radiologyTab('Segment'), /#\/radiology\/segment$/],
  ];
  for (const [name, landed, url] of cards) {
    await gotoHome(page);
    await expect(card(page, name)).toContainText(/Opens (Benchmark|Radiology) › /);
    await card(page, name).click();
    await landed();
    await expect(page).toHaveURL(url);
  }
  const links: Array<[string, () => Promise<void>]> = [
    ['Import results from a spreadsheet', benchmarkPage('Import results')],
    ["Score an agent's work-up", benchmarkPage('Agent traces')],
    [
      'Try a foundation model',
      async () => {
        await expect(page.getByRole('main', { name: 'Models' })).toBeVisible();
        await expect(page.getByRole('heading', { level: 1, name: 'Foundation models' })).toBeVisible();
      },
    ],
    ['Search the public archive (IDC)', radiologyTab('Data')],
  ];
  for (const [name, landed] of links) {
    await gotoHome(page);
    await home(page).getByRole('button', { name, exact: true }).click();
    await landed();
  }
  expect(errors).toEqual([]);
});

test('returning users land where they left off; the wordmark goes Home', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  await rail(page).getByRole('button', { name: 'Benchmark', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  await expect(home(page)).toHaveCount(0);
  // No hash: the stored view wins over Home.
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  await expect(page).toHaveURL(/#\/benchmark\/score$/);

  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await expect(home(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/home$/);
  await expect(home(page)).toBeFocused();
  // Back returns to the workspace.
  await page.goBack();
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  // Settings opened from Home exits to Home.
  await page.goto('/#/home');
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Exit settings' }).click();
  await expect(home(page)).toBeVisible();
});

test('the rail shows every label as text, untruncated at 64 px', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#/benchmark');
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  const box = await rail(page).boundingBox();
  expect(box?.width).toBe(64);
  for (const label of ['Home', 'Radiology', 'Pathology', 'Benchmark', 'Models', 'Settings']) {
    const text = rail(page).getByText(label, { exact: true });
    await expect(text).toBeVisible();
    const fit = await text.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const b = el.closest('button')!.getBoundingClientRect();
      return {
        overflow: el.scrollWidth > el.clientWidth,
        inside: r.left >= b.left && r.right <= b.right,
        size: getComputedStyle(el).fontSize,
      };
    });
    expect(fit, label).toEqual({ overflow: false, inside: true, size: '11px' });
  }
  // The active item keeps its accent bar and aria-current; the tooltip gives the shortcut.
  const bench = rail(page).getByRole('button', { name: 'Benchmark', exact: true });
  await expect(bench).toHaveAttribute('aria-current', 'page');
  await bench.hover();
  await expect(bench.getByRole('tooltip')).toHaveText('Alt+Shift+3');
});

test('keyboard: Tab reaches the rail and the cards, Enter opens', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const homeButton = rail(page).getByRole('button', { name: 'Home', exact: true });
  for (let i = 0; i < 40 && !(await homeButton.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(homeButton).toBeFocused();
  // The focus ring shows.
  expect(await homeButton.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
  await page.keyboard.press('ArrowDown');
  await expect(rail(page).getByRole('button', { name: 'Radiology', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(homeButton).toBeFocused();

  const compare = card(page, 'Compare two models');
  for (let i = 0; i < 40 && !(await compare.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(compare).toBeFocused();
  await expect(compare).toHaveAccessibleDescription(/same cases.*Opens Benchmark › Leaderboard/);
  await page.keyboard.press('Tab');
  await expect(card(page, 'Check a model over time')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
  await expect(page.locator('main[data-view="benchmark"]')).toBeFocused();
});

test('the checklist hides, stays hidden, and comes back from the palette', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expect(checklist(page)).toBeVisible();
  await checklist(page).getByRole('button', { name: 'Hide this list' }).click();
  await expect(checklist(page)).toHaveCount(0);
  await expect(home(page).getByRole('status')).toContainText('Show getting started');
  await expect(home(page)).toBeFocused();
  // Kept in the profile's own namespace.
  const keys = await page.evaluate(() => Object.keys(localStorage));
  expect(keys).toContain('tamias.gettingStarted.v1__u_local-default');
  await page.reload();
  await expect(home(page)).toBeVisible();
  await expect(checklist(page)).toHaveCount(0);

  // From another workspace: the command shows it and goes Home.
  await page.keyboard.press('Alt+Shift+3');
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('show getting started');
  await expect(palette(page).getByRole('option', { selected: true })).toContainText(
    'Show getting started'
  );
  await page.keyboard.press('Enter');
  await expect(home(page)).toBeVisible();
  await expect(checklist(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test('the checklist reads real state and Start opens the step', async ({ page }) => {
  await page.goto('/');
  await expect(checklist(page)).toContainText('0 of 5');
  // Start on the first step opens Radiology › Data.
  await checklist(page).getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(selectedTab(page, 'Radiology panels')).toHaveText('Data');

  // Load the bundled example pair on the Leaderboard: "Compare two models" is done.
  await page.goto('/#/benchmark/leaderboard');
  const board = page.getByRole('region', { name: 'Leaderboard', exact: true });
  await board.getByRole('button', { name: 'Try with example data' }).click();
  await expect(board.getByRole('button', { name: 'Try with example data' })).toHaveCount(0);
  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await expect(checklist(page)).toContainText('1 of 5');
  await expect(checklist(page).getByRole('listitem').nth(2)).toContainText('(done)');

  // The last step has nothing else to record it: opening the setting does.
  await page.evaluate(() =>
    localStorage.setItem(
      'tamias.gettingStarted.v1__u_local-default',
      JSON.stringify({ done: ['open-example', 'run-model', 'compare', 'monitor'], hidden: false })
    )
  );
  await page.reload();
  await expect(checklist(page)).toContainText('4 of 5');
  await expect(checklist(page)).toContainText('Choose where models are saved');
  await checklist(page).getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('#setting-model-download-folder')).toBeFocused();
  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await expect(checklist(page)).toContainText('5 of 5');
  await expect(checklist(page)).toContainText('All five steps are done.');
  await expect(checklist(page).getByRole('button', { name: 'Start' })).toHaveCount(0);
});

test('Alt+Shift digits open the same workspaces as before, from Home', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  const keys: Array<[string, string]> = [
    ['Alt+Shift+1', 'Radiology'],
    ['Alt+Shift+3', 'Benchmark'],
    ['Alt+Shift+4', 'Models'],
    ['Alt+Shift+0', 'Settings'],
  ];
  for (const [key, view] of keys) {
    await page.keyboard.press(key);
    await expect(page.getByRole('main', { name: view })).toBeVisible();
  }
  await page.goto('/#/home');
  await page.keyboard.press('Alt+Shift+2');
  await expect(page.getByRole('region', { name: 'Whole-slide viewer' })).toBeVisible();
  // No digit goes Home.
  for (const d of [5, 6, 7, 8, 9]) await page.keyboard.press(`Alt+Shift+${d}`);
  await expect(home(page)).toHaveCount(0);
});

test('Home stays calm: at most 12 controls in its main column', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  const all = await home(page).getByRole('button').count();
  const aside = await checklist(page).getByRole('button').count();
  expect(all - aside).toBeLessThanOrEqual(12);
});

test('nothing on Home leaves the origin', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const outside: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return;
    if (new URL(url).origin !== origin) outside.push(url);
  });
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
  // Hide and show the checklist, hover the cards: still nothing.
  await checklist(page).getByRole('button', { name: 'Hide this list' }).click();
  await card(page, 'Annotate').hover();
  await page.reload();
  await expect(home(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(outside).toEqual([]);
});
