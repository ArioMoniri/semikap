import { expect, test, type Locator, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { answerQuestions } from './fixtures/ask';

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
const moreTasks = (page: Page) => home(page).getByRole('button', { name: 'More tasks', exact: true });
const study = (page: Page) => page.getByRole('status', { name: 'Study' });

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
  // Only the step to do next offers buttons: the two examples that come with the app (#140).
  await expect(checklist(page).getByRole('button')).toHaveText(['CT scan', 'Tissue slide', 'Hide this list']);
  await expect(checklist(page).getByTestId('home-example-ct')).toHaveCount(1);
  await expect(checklist(page).getByTestId('home-example-slide')).toHaveCount(1);
  // Both examples are CC BY images: each one's credit is shown where it is offered.
  await expect(checklist(page).getByTestId('home-example-credit')).toContainText('Lung-PET-CT-Dx');
  await expect(checklist(page).getByTestId('home-example-slide-credit')).toHaveText(
    'Tissue slide: CPTAC-COAD, NCI Imaging Data Commons (IDC), CC BY 4.0, modified.',
  );
  await expect(checklist(page).getByRole('button', { name: 'Start' })).toHaveCount(0);
  await expect(home(page)).toContainText('Images, masks and results stay on this device.');
  await expect(home(page)).toContainText('Nothing yet.');
  await expect(home(page).getByRole('region', { name: /need.? a decision/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('each task card and link opens the page it names', async ({ page }) => {
  const errors = watchErrors(page);
  const benchmarkPage = (title: string) => async () => {
    await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  };
  const monitorPage = (title: string) => async () => {
    await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  };
  const radiologyTab = (tab: string) => async () => {
    await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
    await expect(selectedTab(page, 'Radiology steps')).toHaveText(tab);
  };
  const cards: Array<[string, () => Promise<void>, RegExp]> = [
    ['Compare two models', benchmarkPage('New comparison'), /#\/evaluate\/new\/type$/],
    ['Check a model over time', monitorPage('Overview'), /#\/monitor\/overview$/],
    ['Review a study', radiologyTab('Open'), /#\/review\/radiology\/open$/],
    ['Annotate', radiologyTab('Segment'), /#\/review\/radiology\/segment$/],
  ];
  for (const [name, landed, url] of cards) {
    await gotoHome(page);
    await expect(card(page, name)).toContainText(/Opens (Evaluate|Monitor|Review › Radiology) › /);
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
        await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
        await expect(page.getByRole('heading', { level: 1, name: 'Models' })).toBeVisible();
        await expect(page).toHaveURL(/#\/library\/models\?kind=foundation$/);
      },
    ],
    [
      'Add a model…',
      async () => {
        const sheet = page.getByRole('dialog', { name: 'Add a model' });
        await expect(sheet).toBeVisible();
        await sheet.getByRole('button', { name: 'Cancel' }).click();
        await expect(sheet).toBeHidden();
      },
    ],
    ['Search the public archive (IDC)', radiologyTab('Open')],
  ];
  for (const [name, landed] of links) {
    await gotoHome(page);
    // The links are behind one "More tasks" disclosure (#140): closed when Home opens. It stays
    // as it was left while Home stays on screen (under the "Add a model" sheet).
    if (name === links[0]![0]) await expect(home(page).getByRole('button', { name, exact: true })).toBeHidden();
    if ((await moreTasks(page).getAttribute('aria-expanded')) !== 'true') await moreTasks(page).click();
    await home(page).getByRole('button', { name, exact: true }).click();
    await landed();
  }
  expect(errors).toEqual([]);
});

test('returning users land where they left off; the wordmark goes Home', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  await rail(page).getByRole('button', { name: 'Evaluate', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  await expect(home(page)).toHaveCount(0);
  // No hash: the stored view wins over Home.
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  await expect(page).toHaveURL(/#\/evaluate$/);

  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await expect(home(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/home$/);
  await expect(home(page)).toBeFocused();
  // Back returns to the workspace.
  await page.goBack();
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  // Settings opened from Home exits to Home.
  await page.goto('/#/home');
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Exit settings' }).click();
  await expect(home(page)).toBeVisible();
});

test('the rail shows every label as text, untruncated at 64 px', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#/evaluate');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  const box = await rail(page).boundingBox();
  expect(box?.width).toBe(64);
  for (const label of ['Home', 'Review', 'Evaluate', 'Monitor', 'Library', 'Settings']) {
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
  // The active item keeps its accent bar and aria-current; the status bar, under the rail, gives the shortcut.
  const bench = rail(page).getByRole('button', { name: 'Evaluate', exact: true });
  await expect(bench).toHaveAttribute('aria-current', 'page');
  await bench.hover();
  await expect(page.getByRole('contentinfo', { name: 'Status' }).getByRole('tooltip')).toHaveText('Alt+Shift+3');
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
  await expect(rail(page).getByRole('button', { name: 'Review', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(homeButton).toBeFocused();

  const compare = card(page, 'Compare two models');
  for (let i = 0; i < 40 && !(await compare.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(compare).toBeFocused();
  await expect(compare).toHaveAccessibleDescription(/same cases.*Opens Evaluate › New comparison/);
  // Neutral wording (#263): it does not promise a winner.
  await expect(compare).toHaveAccessibleDescription(/^Score both on the same cases and see whether they differ/);
  await page.keyboard.press('Tab');
  await expect(card(page, 'Check a model over time')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'New comparison' })).toBeVisible();
  await expect(page.locator('main[data-view="evaluate"]')).toBeFocused();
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
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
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
  // "CT scan" on the first step opens Review › Radiology › Open and the example itself,
  // so the step is done once the study is open (#140).
  await checklist(page).getByTestId('home-example-ct').click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(selectedTab(page, 'Radiology steps')).toHaveText('Open');
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });

  // Load the bundled example pair on the Leaderboard: "Compare two models" is done.
  await page.goto('/#/evaluate/leaderboard');
  const board = page.getByRole('region', { name: 'Leaderboard', exact: true });
  await board.getByRole('button', { name: 'Try with example data' }).click();
  await expect(board.getByRole('button', { name: 'Try with example data' })).toHaveCount(0);
  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  // The example study and the comparison: two steps.
  await expect(checklist(page)).toContainText('2 of 5');
  await expect(checklist(page).getByRole('listitem').nth(0)).toContainText('(done)');
  await expect(checklist(page).getByRole('listitem').nth(1)).not.toContainText('(done)');
  await expect(checklist(page).getByRole('listitem').nth(2)).toContainText('(done)');

  // The last step is done when a choice is saved, not when its page opens.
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
  const row = page.locator('#setting-model-download-folder');
  await expect(row).toBeFocused();
  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await expect(checklist(page)).toContainText('4 of 5');
  await checklist(page).getByRole('button', { name: 'Start' }).click();
  await expect(row).toBeFocused();
  await row.getByRole('button', { name: 'Keep browser storage' }).click();
  await expect(row.getByRole('status')).toHaveText('Saved. Models stay in browser storage.');
  await expect(row.getByRole('button', { name: 'Choose folder' })).toBeFocused();
  await expect(row.getByRole('button', { name: 'Keep browser storage' })).toHaveCount(0);
  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await expect(checklist(page)).toContainText('5 of 5');
  await expect(checklist(page)).toContainText('All five steps are done.');
  await expect(checklist(page).getByRole('button', { name: 'Start' })).toHaveCount(0);
});

test('a profile created from Home starts its own checklist at 0 of 5', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  // The app's own question (Close the open study?) is answered yes too (#234).
  await answerQuestions(page);
  // Local compares the two example models: 1 of 5.
  await page.goto('/#/evaluate/leaderboard');
  const board = page.getByRole('region', { name: 'Leaderboard', exact: true });
  await board.getByRole('button', { name: 'Try with example data' }).click();
  await expect(board.getByRole('button', { name: 'Try with example data' })).toHaveCount(0);
  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await expect(checklist(page)).toContainText('1 of 5');

  // Bob is created (and switched to) from Home: none of Local's progress.
  await page.getByRole('button', { name: /^Profile: / }).click();
  await page.getByLabel('New profile name').fill('Bob');
  await page.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('button', { name: 'Profile: Bob' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(checklist(page)).toContainText('0 of 5');
  // Nothing is saved for Bob from Local's records, even after the reads settle.
  await page.waitForTimeout(1000);
  await expect(checklist(page)).toContainText('0 of 5');
  const bob = await page.evaluate(() =>
    Object.keys(localStorage).filter((k) => k.startsWith('tamias.gettingStarted.v1__u_') && !k.endsWith('local-default'))
  );
  expect(bob).toEqual([]);
  await page.reload();
  await expect(checklist(page)).toContainText('0 of 5');

  // Back to Local: its own progress is still there.
  await page.getByRole('button', { name: 'Profile: Bob' }).click();
  await page.getByRole('dialog', { name: 'Profiles' }).getByRole('button', { name: 'Local', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Profile: Local/ })).toBeVisible();
  await expect(checklist(page)).toContainText('1 of 5');
});

test('recent files reopen where they came from, with local relative times', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  await page.evaluate(() => {
    const now = Date.now();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(12, 0, 0, 0);
    const iso = (t: number | Date) => new Date(t).toISOString();
    localStorage.setItem(
      'tamias.recentFiles.v1__u_local-default',
      JSON.stringify([
        {
          id: `${now}-chest.nii.gz`,
          kind: 'image',
          name: 'CT_chest.nii.gz',
          path: 'CT_chest.nii.gz',
          bytes: 10,
          loadedAt: iso(now - 5 * 60_000),
          workspace: 'radiology',
        },
        // Saved before entries had a workspace: a slide, known by its id.
        {
          id: `${yesterday.getTime()}-slide-CMU-1.svs`,
          kind: 'image',
          name: 'CMU-1.svs',
          path: 'CMU-1.svs',
          bytes: 20,
          loadedAt: iso(yesterday),
        },
        {
          id: `${now - 3 * 86_400_000}-unet.onnx`,
          kind: 'model',
          name: 'unet.onnx',
          path: 'unet.onnx',
          bytes: 30,
          loadedAt: iso(now - 3 * 86_400_000),
          workspace: 'radiology',
          hash: 'a'.repeat(64),
        },
      ])
    );
    // The profile lists the model as cached, but its bytes are gone.
    localStorage.setItem('tamias.cachedModels.v1__u_local-default', JSON.stringify(['a'.repeat(64)]));
  });
  await page.reload();
  const recent = home(page).getByRole('region', { name: 'Continue where you left off' });
  const row = (name: string) => recent.getByRole('button', { name, exact: true });
  await expect(recent.getByRole('button')).toHaveCount(3);

  // Relative time on screen; the full local time in the tooltip and for screen readers.
  await expect(row('CT_chest.nii.gz')).toContainText(/Image · \d+ min ago/);
  await expect(row('CT_chest.nii.gz')).toHaveAccessibleDescription(
    /^Image · opened .*20\d\d.* Open again… Review › Radiology › Open$/
  );
  const time = row('CT_chest.nii.gz').locator('time');
  expect(await time.getAttribute('dateTime')).toMatch(/^\d{4}-\d\d-\d\dT/);
  expect(await time.getAttribute('title')).toMatch(/20\d\d/);
  await expect(row('CT_chest.nii.gz')).not.toContainText('UTC');
  await expect(row('CMU-1.svs')).toContainText('yesterday');
  await expect(row('CMU-1.svs')).toContainText('Pathology');
  await expect(row('unet.onnx')).toContainText('3 days ago');
  await expect(row('unet.onnx')).toContainText('Load again');

  // An image: Review › Radiology › Open, Local source, with "Choose files" focused.
  await row('CT_chest.nii.gz').click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(selectedTab(page, 'Radiology steps')).toHaveText('Open');
  await expect(page.locator('[data-reopen="radiology-data"]')).toBeFocused();

  // A slide: Pathology, with its slide picker focused.
  await gotoHome(page);
  await row('CMU-1.svs').click();
  await expect(page.getByRole('region', { name: 'Whole-slide viewer' })).toBeVisible();
  await expect(page.locator('[data-reopen="pathology-slide"]')).toBeFocused();

  // A model no longer in browser storage: say so, and focus its file picker.
  await gotoHome(page);
  await row('unet.onnx').click();
  await expect(page.getByText('The browser no longer has access to unet.onnx. Choose it again to open it.')).toBeVisible();
  await expect(selectedTab(page, 'Radiology steps')).toHaveText('Run');
  await expect(page.locator('[data-reopen="radiology-model"]')).toBeFocused();
});

test('the rail is one Tab stop; arrows, Home and End move along it', async ({ page }) => {
  await page.goto('/#/evaluate');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  const items = rail(page).getByRole('button');
  // Home, Review, Evaluate, Monitor, Library, Settings.
  await expect(items).toHaveCount(6);
  // Only the active item is in the Tab order.
  const stops = await items.evaluateAll((els) => els.filter((el) => (el as HTMLElement).tabIndex === 0).length);
  expect(stops).toBe(1);
  await rail(page).getByRole('button', { name: 'Evaluate', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(rail(page).getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(rail(page).getByRole('button', { name: 'Home', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(rail(page).getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  // Tab leaves the rail at once; Shift+Tab comes back to the item focused last.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-rail]'))).toBe(false);
  await page.keyboard.press('Shift+Tab');
  await expect(rail(page).getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  // Moving focus does not switch: still on Evaluate.
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
});

test('the "More tasks" links describe themselves to screen readers', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  await moreTasks(page).click();
  const link = home(page).getByRole('button', { name: 'Try a foundation model', exact: true });
  const description = await link.getAttribute('title');
  expect(description).toBeTruthy();
  await expect(link).toHaveAccessibleDescription(description!);
});

test('forced colours: the active rail item, the progress bar and primary buttons keep an edge', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  const active = rail(page).getByRole('button', { name: 'Home', exact: true });
  const edge = (el: Element, side: string) => {
    const s = getComputedStyle(el);
    return side === 'outline'
      ? { style: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor }
      : { style: s.borderTopStyle, width: parseFloat(s.borderTopWidth), color: s.borderTopColor };
  };
  const transparent = /^(transparent|rgba\(\d+, \d+, \d+, 0\))$/;
  const a = await active.evaluate(edge, 'outline');
  expect(a.style).not.toBe('none');
  expect(a.width).toBeGreaterThanOrEqual(2);
  expect(a.color).not.toMatch(transparent);
  // Another item has none: the outline is what marks the active one.
  const other = await rail(page).getByRole('button', { name: 'Library', exact: true }).evaluate(edge, 'outline');
  expect(other.style).toBe('none');

  const bar = await checklist(page).getByRole('progressbar').evaluate(edge, 'border');
  expect(bar.style).toBe('solid');
  expect(bar.width).toBeGreaterThanOrEqual(1);
  // The primary button of the step to do next.
  const start = await checklist(page).getByTestId('home-example-ct').evaluate(edge, 'border');
  expect(start.style).toBe('solid');
  expect(start.width).toBeGreaterThanOrEqual(1);
  expect(start.color).not.toMatch(transparent);
});

test('opening a setting from Home or the palette scrolls only the settings content', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() =>
    localStorage.setItem(
      'tamias.gettingStarted.v1__u_local-default',
      JSON.stringify({ done: ['open-example', 'run-model', 'compare', 'monitor'], hidden: false })
    )
  );
  await page.reload();
  const shell = () =>
    page.evaluate(() => ({
      scrollTop: document.scrollingElement!.scrollTop,
      headerTop: document.querySelector('header')!.getBoundingClientRect().top,
    }));
  await checklist(page).getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('#setting-model-download-folder')).toBeFocused();
  await expect(page.locator('#setting-model-download-folder')).toBeInViewport();
  expect(await shell()).toEqual({ scrollTop: 0, headerTop: 0 });

  await page.getByRole('button', { name: 'TAMIAS Home' }).click();
  await openPalette(page);
  await field(page).fill('recent files');
  await page.keyboard.press('Enter');
  await expect(page.locator('#setting-files')).toBeFocused();
  await expect(page.locator('#setting-files')).toBeInViewport();
  expect(await shell()).toEqual({ scrollTop: 0, headerTop: 0 });
});

test('offline use is a status-bar item that says what is saved, and nothing floats over Home', async ({ page }) => {
  await page.goto('/');
  // Only the app shell is installed on a first visit: the item does not say "ready".
  const item = page.getByRole('contentinfo', { name: 'Status' }).getByRole('link', { name: 'Offline use: app only' });
  await expect(item).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Ready to work offline')).toHaveCount(0);
  // It is inside the status bar, clear of the rail and of the page.
  const n = (await item.boundingBox())!;
  const r = (await rail(page).boundingBox())!;
  const m = (await home(page).boundingBox())!;
  expect(n.x).toBeGreaterThanOrEqual(r.x + r.width);
  expect(n.y).toBeGreaterThanOrEqual(m.y + m.height);
  // It goes to where the viewer and models are saved for offline use.
  await item.click();
  await expect(page).toHaveURL(/#\/settings\/storage$/);
  await expect(page.getByTestId('offline-status')).toContainText('Available offline: viewer');
});

test('Alt+Shift digits open the same workspaces as before, from Home', async ({ page }) => {
  await page.goto('/');
  await expect(home(page)).toBeVisible();
  const keys: Array<[string, string]> = [
    ['Alt+Shift+1', 'Radiology'],
    ['Alt+Shift+3', 'Evaluate'],
    ['Alt+Shift+4', 'Library'],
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

test('the alert card names up to 3 waiting rules with model and date, then how many more', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/overview');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel).toContainText('200 exams');
  await expect(rail(page).locator('[data-rail-dot]')).toHaveCount(1);
  // The built-in checks fire under 3 rules; a rule of one's own makes a fourth.
  await page.getByRole('navigation', { name: 'Monitor' }).getByRole('button', { name: /^Alerts/ }).click();
  await panel.getByRole('button', { name: /^Add the suggested rule/ }).click();
  await expect(page.getByTestId('stop-rule-group')).toHaveCount(4);
  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  const alert = home(page).getByRole('region', { name: /need.? a decision/ });
  const heading = (await alert.getByRole('heading').textContent())!;
  const total = Number(heading.match(/^(\d+) alerts/)![1]);
  const rows = alert.getByRole('listitem');
  await expect(rows).toHaveCount(3);
  // Newest first: the rule just added.
  await expect(rows.first().getByTestId('home-alert-rule')).toHaveText('Agreement below 0.85 for 2 months');
  for (const row of await rows.all()) {
    await expect(row.getByTestId('home-alert-rule')).not.toBeEmpty();
    await expect(row).toContainText('ich-triage');
    await expect(row).toContainText(/waiting since \d{4}-\d\d-\d\d/);
    await expect(row.getByRole('button', { name: /^Decide: / })).toBeVisible();
  }
  // The rows and "and N more" add up to the count in the heading.
  const shown = await rows.evaluateAll((els) => els.reduce((n, el) => n + Number(el.getAttribute('data-count')), 0));
  await expect(alert.getByTestId('home-alert-more')).toHaveText(`and ${total - shown} more`);
  expect(errors).toEqual([]);
});

test('Home is short: four tasks, one "More tasks" disclosure, paths on hover or focus (#140)', async ({ page }) => {
  await gotoHome(page);
  const tasks = home(page).getByRole('list', { name: 'Tasks' });
  await expect(tasks.getByRole('button')).toHaveCount(4);

  // The other tasks are behind one disclosure, closed at first.
  const more = moreTasks(page);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const links = home(page).getByRole('list', { name: 'More tasks' });
  await expect(links).toBeHidden();
  await expect(home(page)).not.toContainText('Also:');
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(links.getByRole('button')).toHaveCount(6);
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(links).toBeHidden();

  // "Opens …" shows only on the card under the pointer or with keyboard focus.
  const shown = (name: string) =>
    card(page, name)
      .getByTestId('task-path')
      .evaluate((el) => getComputedStyle(el).opacity);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(0, 0);
  for (const name of ['Compare two models', 'Check a model over time', 'Review a study', 'Annotate']) {
    expect(await shown(name), name).toBe('0');
  }
  await card(page, 'Review a study').hover();
  expect(await shown('Review a study')).toBe('1');
  expect(await shown('Annotate')).toBe('0');
  await page.mouse.move(0, 0);
  expect(await shown('Review a study')).toBe('0');
  await more.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(card(page, 'Annotate')).toBeFocused();
  expect(await shown('Annotate')).toBe('1');
  await expect(card(page, 'Annotate').getByTestId('task-path')).toHaveText('Opens Review › Radiology › Segment');
  // Screen readers get the path whether it shows or not.
  await expect(card(page, 'Compare two models')).toHaveAccessibleDescription(/Opens Evaluate › New comparison/);
});

test('the top bar fits a 414 px phone; the brand mark shows next to TAMIAS from 640 px up', async ({ page }) => {
  const header = page.locator('header').first();
  const mark = page.getByRole('button', { name: 'TAMIAS Home' }).locator('svg[aria-hidden="true"]');
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoHome(page);
  await expect(mark).toBeVisible();

  await page.setViewportSize({ width: 414, height: 896 });
  await expect(mark).toBeHidden();
  const last = header.getByRole('button').last();
  await expect(last).toBeVisible();
  const box = (await last.boundingBox())!;
  expect(box.x + box.width, 'right edge of the last top-bar control').toBeLessThanOrEqual(414);
});
