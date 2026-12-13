import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * Evaluate's comparisons list and New comparison (UX spec §3.3, §8): an empty
 * profile starts from the list's empty state, goes through the four steps
 * with the bundled example results, runs, lands on the saved comparison with
 * its verdict and comes back to a list that shows it. The step is in the
 * address and the choices survive a reload. Each step stays within the
 * control budget (§10).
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

async function controls(region: Locator): Promise<{ all: number; disabled: number }> {
  let all = 0;
  let disabled = 0;
  for (const role of CONTROL_ROLES) {
    all += await region.getByRole(role).count();
    disabled += await region.getByRole(role, { disabled: true }).count();
  }
  return { all, disabled };
}

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

async function withinBudget(page: Page, step: string) {
  const counts = await controls(setup(page));
  expect(counts.all, `${step}: controls`).toBeLessThanOrEqual(12);
  expect(counts.disabled, `${step}: disabled controls`).toBeLessThanOrEqual(1);
}

async function next(page: Page, label: RegExp) {
  await setup(page).getByRole('button', { name: label }).click();
}

test('an empty profile compares the two example models in four steps and the list shows the result', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/evaluate');
  const list = page.getByRole('region', { name: 'Comparisons', exact: true });
  await expect(list.getByText('Your comparisons will appear here')).toBeVisible();
  await list.getByRole('button', { name: 'Compare two models' }).click();

  // 1. What are you comparing?
  await expect(page).toHaveURL(/#\/evaluate\/new\/type$/);
  await expect(setup(page).getByText('Step 1 of 4')).toBeVisible();
  await withinBudget(page, 'type');
  // Next before choosing says what is missing.
  await next(page, /^Next: choose the cases/);
  await expect(setup(page).getByRole('alert')).toHaveText('Choose what you are comparing.');
  await setup(page).getByRole('radio', { name: /^Segmentation/ }).check();
  await next(page, /^Next: choose the cases/);

  // 2. Cases: import results; the import tool is the preview, with its example.
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await expect(setup(page).getByRole('heading', { name: /Cases$/ })).toBeFocused();
  await withinBudget(page, 'cases');
  await setup(page).getByRole('radio', { name: /^Import results/ }).check();
  await setup(page).getByRole('button', { name: 'Load example' }).click();
  await expect(setup(page).getByRole('combobox', { name: 'Results to compare' }).locator('option:checked')).toHaveText(
    /^segmentation-results\.csv · imported [\d:]+ · 24 cases · 2 models$/
  );
  await withinBudget(page, 'cases, with results');
  await next(page, /^Next: choose the models/);

  // 3. Models: both, with the cases they share in the preview.
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);
  await setup(page).getByRole('checkbox', { name: /^nnUNet-3d/ }).check();
  await setup(page).getByRole('checkbox', { name: /^UNet-baseline/ }).check();
  await expect(setup(page)).toContainText('24 shared');
  await withinBudget(page, 'models');
  await next(page, /^Next: review and run/);

  // 4. Review and run.
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await expect(setup(page).getByRole('textbox', { name: 'Name' })).toHaveValue('nnUNet-3d vs UNet-baseline');
  await withinBudget(page, 'review');
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();

  // The saved comparison opens, with its verdict sentence.
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByRole('heading', { level: 1, name: 'nnUNet-3d vs UNet-baseline' })).toBeVisible();
  await expect(result.getByTestId('verdict-sentence')).toHaveText(/^nnUNet-3d overlaps the reference better than UNet-baseline/);

  // Back to the list: one row, with its verdict.
  await result.getByRole('button', { name: 'Comparisons' }).click();
  await expect(page).toHaveURL(/#\/evaluate$/);
  const row = list.getByRole('row', { name: /nnUNet-3d vs UNet-baseline/ });
  await expect(row).toContainText('Segmentation');
  await expect(row).toContainText('24');
  await expect(row.locator('[data-chip]')).toHaveText('Clear difference');

  // The palette finds it by name.
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const field = palette.getByRole('combobox', { name: 'Search or run a command' });
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
    await expect(field).toBeFocused({ timeout: 1000 });
  }).toPass();
  await field.fill('nnUNet-3d vs UNet');
  await expect(palette.getByRole('option', { selected: true })).toContainText('nnUNet-3d vs UNet-baseline');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  expect(errors).toEqual([]);
});

test('"Use the two example models" opens the review step filled in, and Run saves it', async ({ page }) => {
  await page.goto('/#/evaluate');
  const list = page.getByRole('region', { name: 'Comparisons', exact: true });
  await list.getByRole('button', { name: 'Use the two example models' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await expect(setup(page).getByText('Step 4 of 4')).toBeVisible();
  await expect(setup(page)).toContainText(/segmentation-results\.csv · imported [\d:]+ · 24 cases/);
  await setup(page).getByRole('button', { name: 'Edit Models' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);
  await expect(setup(page).getByRole('checkbox', { name: /^nnUNet-3d/ })).toBeChecked();
  await page.keyboard.press('Control+Enter');
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await page.keyboard.press('Control+Enter');
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  await expect(page.getByTestId('verdict-sentence').filter({ visible: true })).toContainText('nnUNet-3d');
});

test('delete and clear ask first in a dialog; Esc keeps everything and focus goes back', async ({ page }) => {
  await page.goto('/#/evaluate');
  const list = page.getByRole('region', { name: 'Comparisons', exact: true });
  await list.getByRole('button', { name: 'Use the two example models' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);

  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  const remove = result.getByRole('button', { name: 'Delete', exact: true });
  await remove.click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete this comparison?' });
  await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(remove).toBeFocused();

  // Clearing the Leaderboard says which comparisons use the results, and can delete them too.
  await page.goto('/#/evaluate/leaderboard');
  await page.getByRole('button', { name: 'Clear results' }).filter({ visible: true }).click();
  const clear = page.getByRole('alertdialog', { name: 'Clear all results?' });
  await expect(clear).toContainText('1 saved comparison uses these results');
  await clear.getByRole('checkbox', { name: 'Delete that comparison too' }).check();
  await clear.getByRole('button', { name: 'Clear results' }).click();
  await expect(clear).toBeHidden();
  await page.goto('/#/evaluate');
  await expect(list.getByText('Your comparisons will appear here')).toBeVisible();
});

test('a reload keeps the step and the choices; a later step with earlier choices missing goes back', async ({ page }) => {
  await page.goto('/#/evaluate/new/models');
  // Nothing chosen yet: the address is corrected to the first step.
  await expect(page).toHaveURL(/#\/evaluate\/new\/type$/);
  await setup(page).getByRole('radio', { name: /^Segmentation/ }).check();
  await next(page, /^Next: choose the cases/);
  await setup(page).getByRole('radio', { name: /^Import results/ }).check();
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);

  await page.reload();
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await expect(setup(page).getByText('Step 2 of 4')).toBeVisible();
  await expect(setup(page).getByRole('radio', { name: /^Import results/ })).toBeChecked();
  await expect(setup(page).getByRole('listitem').first()).toContainText('Segmentation');

  // Back in the browser goes to the previous step; Close keeps the draft.
  await page.goBack();
  await expect(page).toHaveURL(/#\/evaluate\/new\/type$/);
  await setup(page).getByRole('button', { name: 'Close new comparison' }).click();
  await expect(page).toHaveURL(/#\/evaluate$/);
  await page.getByRole('region', { name: 'Comparisons', exact: true }).getByRole('button', { name: 'Compare two models' }).click();
  await expect(setup(page).getByRole('radio', { name: /^Segmentation/ })).toBeChecked();

  // A link with the example asks before it replaces the setup in progress.
  await page.goto('/#/evaluate/new/review?example=segmentation');
  const replace = page.getByRole('alertdialog', { name: 'Replace the comparison you were setting up?' });
  await replace.getByRole('button', { name: 'Keep my choices' }).click();
  await expect(replace).toBeHidden();
  await expect(page).not.toHaveURL(/example/);
  await expect(setup(page).getByRole('listitem').first()).toContainText('Segmentation');
});

test('two imports of the same file are separate choices, and the Leaderboard counts the newest (issue 85)', async ({ page }) => {
  const csv = readFileSync('examples/results/segmentation-results.csv', 'utf8').trim();
  const [head, ...lines] = csv.split('\n');
  // An edited re-export: the two models' values swapped, same file name, and
  // (as some tools write it) no patient ids and no HD95.
  const swappedCsv = [
    head,
    ...lines.map((l) => {
      const c = l.split(',');
      c[2] = c[2] === 'nnUNet-3d' ? 'UNet-baseline' : 'nnUNet-3d';
      c[1] = '';
      c[5] = '';
      return c.join(',');
    }),
  ].join('\n');
  // The newest Dice case means: each model has the other's original values.
  const meanDice = (model: string) => {
    const v = lines.map((l) => l.split(',')).filter((c) => c[2] === model).map((c) => Number(c[3]));
    return (v.reduce((a, b) => a + b, 0) / v.length).toFixed(3);
  };
  await page.goto('/#/evaluate/import');
  const input = page.getByLabel('Results file (.csv, .tsv or .xlsx)').filter({ visible: true });
  for (const text of [csv, swappedCsv]) {
    await input.setInputFiles({ name: 'study.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
    await expect(page.getByText(/Imported 48 rows/).filter({ visible: true })).toBeVisible();
  }

  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Segmentation/ }).check();
  await next(page, /^Next: choose the cases/);
  await setup(page).getByRole('radio', { name: /^Import results/ }).check();
  const options = setup(page).getByRole('combobox', { name: 'Results to compare' }).locator('option');
  await expect(options).toHaveCount(2);
  // Two imports in the same second are numbered.
  await expect(options.nth(0)).toHaveText(/^study\.csv · imported [\d:]+( \(2\))? · 24 cases · 2 models$/);
  await expect(options.nth(1)).toHaveText(/^study\.csv · imported [\d:]+ · 24 cases · 2 models$/);
  // The draft keeps which import, never the file name.
  await setup(page).getByRole('combobox', { name: 'Results to compare' }).selectOption({ index: 1 });
  expect(await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))).not.toContain('study.csv');

  // The Leaderboard counts the newest import alone (issue 87), and says which.
  await page.goto('/#/evaluate/leaderboard');
  const board = page.getByRole('main', { name: 'Evaluate' });
  await expect(board.getByTestId('leaderboard-files')).toContainText(/^Counting results from study\.csv · imported [\d:]+( \(2\))? \(2 models\)\./);
  await expect(board.getByText('repeated results for the same model and case', { exact: false })).toHaveCount(0);
  await expect(board.getByText('48 runs on 24 cases from 2 models')).toBeVisible();
  // The verdict and the case means are the newest import's: 24 cases, no patients
  // and no HD95 from the older import.
  await expect(board.getByTestId('verdict-sentence')).toHaveText(
    /^UNet-baseline overlaps the reference better than nnUNet-3d: .* across 24 cases\.$/
  );
  const means = board.getByRole('table', { name: 'Mean scores per model' });
  for (const [model, was] of [
    ['nnUNet-3d', 'UNet-baseline'],
    ['UNet-baseline', 'nnUNet-3d'],
  ] as const) {
    const cells = means.getByRole('row', { name: new RegExp(`^${model}`) }).getByRole('cell');
    await expect(cells.nth(1)).toHaveText('24');
    await expect(cells.nth(2)).toHaveText(meanDice(was));
    await expect(cells.nth(3)).toHaveText('n/a');
  }
  const leaderboardSentence = await board.getByTestId('verdict-sentence').textContent();

  // A comparison saved before imports were told apart is bound to both. Its row
  // in the list and its page give the Leaderboard's verdict on the newest results.
  await page.goto('/#/evaluate');
  const list = page.getByRole('region', { name: 'Comparisons', exact: true });
  await expect(list.getByText('Your comparisons will appear here')).toBeVisible();
  await saveOverEveryResult(page, 'cmp-0011223344556677');
  await page.reload();
  const row = list.getByRole('row', { name: /nnUNet-3d vs UNet-baseline/ });
  await expect(row.locator('[data-chip]')).toHaveText('Clear difference');
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/\/summary$/);
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByTestId('verdict-sentence')).toHaveText(leaderboardSentence!);
  await expect(result.locator('[data-chip]').first()).toHaveText('Clear difference');
  await expect(result.getByText('48 repeated results for the same model and case are left out', { exact: false })).toBeVisible();
  await expect(result).not.toContainText('changed since the comparison was saved');
});

test('two files that share case ids are counted separately once both are chosen, and the page says so', async ({ page }) => {
  const csv = readFileSync('examples/results/segmentation-results.csv', 'utf8').trim();
  await page.goto('/#/evaluate/import');
  const input = page.getByLabel('Results file (.csv, .tsv or .xlsx)').filter({ visible: true });
  for (const name of ['siteA.csv', 'siteB.csv']) {
    await input.setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(page.getByText(/Imported 48 rows/).filter({ visible: true })).toBeVisible();
  }
  await page.goto('/#/evaluate/leaderboard');
  const board = page.getByRole('main', { name: 'Evaluate' });
  // The newest file counts alone until both are chosen (issue 87).
  const files = board.getByTestId('leaderboard-files');
  await expect(files).toContainText(/^Counting results from siteB\.csv/);
  await expect(board.getByText('48 runs on 24 cases from 2 models')).toBeVisible();
  await files.getByRole('button', { name: 'Change the results files counted' }).click();
  const dialog = page.getByRole('dialog', { name: 'Results to count' });
  await dialog.getByRole('checkbox', { name: /siteA\.csv/ }).check();
  await dialog.getByRole('button', { name: 'Count 2 files' }).click();
  await expect(board.getByText('Cases with the same id in siteA.csv and siteB.csv are counted separately.')).toBeVisible();
  await expect(board.getByText('96 runs on 48 cases from 2 models')).toBeVisible();
  await expect(board.getByText('left out', { exact: false })).toHaveCount(0);
  const means = board.getByRole('table', { name: 'Mean scores per model' });
  for (const model of ['nnUNet-3d', 'UNet-baseline'])
    await expect(means.getByRole('row', { name: new RegExp(`^${model}`) }).getByRole('cell').nth(1)).toHaveText('48');
  // Each site's patients are their own: twice the example's 18.
  await expect(board.getByTestId('verdict-sentence')).toHaveText(/across 36 patients\.$/);
});

/**
 * Save a comparison the way the first Evaluate release did after two imports
 * of one file: bound to every stored result (read from the profile's results
 * file in OPFS), written straight to the profile's comparisons in IndexedDB.
 */
async function saveOverEveryResult(page: Page, id: string) {
  await page.evaluate(async (id) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('tamias-benchmarks');
    let file = '';
    let text = '';
    for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (/^runs__u_.+\.ndjson$/.test(name) && handle.kind === 'file') {
        file = name;
        text = await (await (handle as FileSystemFileHandle).getFile()).text();
      }
    }
    const profile = file.slice('runs__u_'.length, -'.ndjson'.length);
    const ids = text
      .trim()
      .split('\n')
      .map((l) => (JSON.parse(l) as { id: string }).id);
    const at = new Date().toISOString();
    const comparison = {
      schema: 'tamias.comparison.v1',
      id,
      name: 'nnUNet-3d vs UNet-baseline',
      type: 'segmentation',
      source: 'import',
      models: [
        { id: 'nnUNet-3d@imported', name: 'nnUNet-3d' },
        { id: 'UNet-baseline@imported', name: 'UNet-baseline' },
      ],
      cases: 24,
      dataset: 'study.csv',
      results: { store: 'benchmark-records', recordIds: ids },
      createdAt: at,
      updatedAt: at,
    };
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('tamias-profile-data');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', 'readwrite');
        tx.objectStore('kv').put([comparison], `tamias.data.comparisons.v1__u_${profile}`);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
    });
  }, id);
}

/** A Library dataset of the example results' 24 cases, 20 with a reference, imported as a manifest. */
/** The example results file under another name: another site's file with the same case ids. */
const exampleCsv = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync('examples/results/segmentation-results.csv') });

async function addLiverSet(page: Page, n = 24) {
  const pad = (i: number) => `case${String(i + 1).padStart(3, '0')}`;
  const manifest = {
    schema: 'tamias.dataset.v1',
    name: 'liver',
    task: 'segmentation',
    cases: Array.from({ length: n }, (_, i) => ({
      caseId: pad(i),
      imageName: `${pad(i)}.nii.gz`,
      ...(i < 20 ? { referenceLabelName: `${pad(i)}-mask.nii.gz` } : {}),
      groundTruthAvailable: i < 20,
      modality: 'CT',
    })),
  };
  await page.goto('/#/library/datasets');
  const region = page.getByRole('region', { name: 'Datasets', exact: true });
  await region.getByRole('button', { name: 'Import a manifest…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Import a manifest' });
  await sheet.getByTestId('dataset-manifest').setInputFiles({
    name: 'liver.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(manifest)),
  });
  await sheet.getByTestId('dataset-name').fill('Liver set');
  await sheet.getByTestId('dataset-save').click();
  await expect(region.getByTestId('dataset-row')).toContainText('Liver set');
  return region;
}

test('cases from a Library dataset: each model’s coverage, four steps, and the comparison keeps the dataset and version', async ({
  page,
}) => {
  // No folding animation: a section that is closing is gone at once, never
  // read for the 120 ms it takes to fold (issue 122).
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const datasets = await addLiverSet(page);
  await datasets.getByTestId('dataset-row').getByRole('button', { name: 'Liver set' }).click();
  const version = ((await page.getByTestId('dataset-details').getByText(/^Version [0-9a-f]{6}/).textContent()) ?? '').slice(8, 14);
  expect(version).toMatch(/^[0-9a-f]{6}$/);

  // 1. What: Segmentation.
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Segmentation/ }).check();
  await next(page, /^Next: choose the cases/);

  // 2. Cases from a dataset: with a dataset in Library it is the first choice, already made, with its cases and references; no model covers them yet.
  await expect(setup(page).getByRole('radio', { name: /^Cases from a dataset/ })).toBeChecked();
  await expect(setup(page).getByRole('radio', { name: /^Import results/ })).toBeHidden();
  await expect(setup(page).getByRole('combobox', { name: 'Dataset' }).locator('option:checked')).toHaveText(
    `Liver set · version ${version} · 24 cases`
  );
  await expect(setup(page)).toContainText('20 with a reference');
  const coverage = setup(page).getByRole('region', { name: 'Cases each model covers' });
  await expect(coverage).toContainText('No stored results cover these 24 cases yet.');
  await next(page, /^Next: choose the models/);
  await expect(setup(page).getByRole('alert')).toHaveText('No stored results cover these cases. Import results for them first.');
  // Results for them, from two sites' files with the same case ids, matched to the dataset's cases on this device.
  // The results import here has no example: the example file names other cases.
  await expect(setup(page).getByRole('button', { name: 'Load example' })).toHaveCount(0);
  const file = setup(page).locator('input[type=file]');
  await file.setInputFiles(exampleCsv('siteA.csv'));
  await expect(coverage.getByRole('listitem')).toHaveCount(2);
  await file.setInputFiles(exampleCsv('siteB.csv'));
  // One file is counted, never both: the newest, and the other is a choice.
  const counted = setup(page).getByRole('combobox', { name: 'Results to count' });
  await expect(counted.locator('option')).toHaveCount(2);
  await expect(counted.locator('option:checked')).toHaveText(/^siteB\.csv · imported .* · 24 cases$/);
  await expect(coverage.getByRole('listitem').filter({ hasText: 'nnUNet-3d' })).toContainText('24 of 24');
  await expect(coverage.getByRole('listitem').filter({ hasText: 'UNet-baseline' })).toContainText('24 of 24');
  await withinBudget(page, 'cases from a dataset, with results');
  await next(page, /^Next: choose the models/);

  // 3. Models.
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);
  await setup(page).getByRole('checkbox', { name: /^nnUNet-3d/ }).check();
  await setup(page).getByRole('checkbox', { name: /^UNet-baseline/ }).check();
  await expect(setup(page)).toContainText('20 with a reference · 24 shared');
  await withinBudget(page, 'models from a dataset');
  await next(page, /^Next: review and run/);

  // 4. Review and run: the cases shown are the cases saved.
  await expect(setup(page)).toContainText(`Liver set, version ${version} · 24 cases`);
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByTestId('verdict-sentence')).toHaveText(/^nnUNet-3d overlaps the reference better than UNet-baseline/);
  await result.getByRole('button', { name: 'About this comparison' }).click();
  await expect(result.getByText(`Liver set, version ${version}`)).toBeVisible();
  await expect(result).toContainText('24 cases');
  await expect(result).toContainText('Cases from a dataset');

  // Reopened after a reload: the same dataset and version.
  await page.reload();
  const again = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await again.getByRole('button', { name: 'About this comparison' }).click();
  await expect(again.getByText(`Liver set, version ${version}`)).toBeVisible();
  const comparisonUrl = page.url();

  // Deleting the dataset in Library names the comparison first; the comparison keeps its results and version.
  // Evaluate stays mounted while Library is shown, so the comparison comes
  // back as it was left: "About this comparison" still open (issue 122).
  await page.goto('/#/library/datasets');
  await datasets.getByTestId('dataset-row').getByRole('button', { name: 'Liver set' }).click();
  await page.getByTestId('dataset-delete').click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete Liver set?' });
  await expect(confirm).toContainText('Used by comparison “nnUNet-3d vs UNet-baseline”. They keep their results.');
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(datasets.getByTestId('dataset-row')).toHaveCount(0);
  await page.goto(comparisonUrl);
  const kept = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(kept.getByTestId('verdict-sentence')).toBeVisible();
  const about = kept.getByRole('button', { name: /^About this comparison/ });
  const used = kept.getByText(`Liver set, version ${version}`);
  await expect(about).toHaveAttribute('aria-expanded', 'true');
  await expect(used).toBeVisible();
  await expect(kept).toContainText('The dataset was deleted from Library. This comparison keeps its results.');
  // Said on the folded header too; opened again, the same dataset and version.
  await about.click();
  await expect(about).toHaveAttribute('aria-expanded', 'false');
  await expect(used).toBeHidden();
  await expect(about).toContainText('Dataset deleted from Library');
  await about.click();
  await expect(about).toHaveAttribute('aria-expanded', 'true');
  await expect(used).toBeVisible();
  expect(errors).toEqual([]);
});

test('"Compare models on it" in Library opens step 2 with that dataset chosen; the older sources are one click away', async ({ page }) => {
  const datasets = await addLiverSet(page, 30);
  await datasets.getByTestId('dataset-row').getByRole('button', { name: 'Liver set' }).click();
  await page.getByRole('button', { name: 'Compare models on it' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await expect(setup(page).getByRole('radio', { name: /^Cases from a dataset/ })).toBeChecked();
  await expect(setup(page).getByRole('combobox', { name: 'Dataset' }).locator('option:checked')).toContainText('Liver set');
  await withinBudget(page, 'cases from a dataset, others folded');

  // Cases without results are left out, and both the preview and the table say so.
  await setup(page).locator('input[type=file]').setInputFiles(exampleCsv('results.csv'));
  await expect(setup(page)).toContainText('6 cases have no results and are left out.');
  await expect(setup(page).getByRole('table', { name: 'Cases scored by each model' })).toContainText('6 cases without results');

  await setup(page).getByRole('button', { name: 'Other ways to choose cases' }).click();
  await expect(setup(page).getByRole('radio', { name: /^Run on images/ })).toBeVisible();
  await setup(page).getByRole('radio', { name: /^Import results/ }).check();
  await expect(setup(page).getByRole('combobox', { name: 'Results to compare' })).toBeVisible();
});

test('one results file per model pairs on a dataset, as on the Leaderboard', async ({ page }) => {
  const lines = readFileSync('examples/results/segmentation-results.csv', 'utf8').trim().split('\n');
  const only = (name: string, model: string) => ({
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from([lines[0], ...lines.slice(1).filter((l) => l.split(',')[2] === model), ''].join('\n')),
  });
  await addLiverSet(page);
  await page.goto('/#/evaluate/new/cases?source=dataset');
  await expect(setup(page).getByRole('combobox', { name: 'Dataset' }).locator('option:checked')).toContainText('Liver set');
  const file = setup(page).locator('input[type=file]');
  await file.setInputFiles(only('A.csv', 'nnUNet-3d'));
  const coverage = setup(page).getByRole('region', { name: 'Cases each model covers' });
  await expect(coverage.getByRole('listitem')).toHaveCount(1);
  await file.setInputFiles(only('B.csv', 'UNet-baseline'));
  await expect(coverage.getByRole('listitem')).toHaveCount(2);
  await expect(setup(page).getByRole('combobox', { name: 'Results to count' }).locator('option:checked')).toHaveText('B.csv and A.csv');
  await next(page, /^Next: choose the models/);
  await setup(page).getByRole('checkbox', { name: /^nnUNet-3d/ }).check();
  await setup(page).getByRole('checkbox', { name: /^UNet-baseline/ }).check();
  await expect(setup(page)).toContainText('24 shared');
  await next(page, /^Next: review and run/);
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByTestId('verdict-sentence')).toBeVisible();
  await expect(result).toContainText('24 cases');
});

test('without a dataset in Library, step 2 offers the example set and says where to add one', async ({ page }) => {
  await page.goto('/#/evaluate/new/cases?source=dataset');
  await expect(setup(page).getByRole('radio', { name: /^Cases from a dataset/ })).toBeChecked();
  await expect(setup(page)).toContainText('No datasets in Library yet.');
  await withinBudget(page, 'cases from a dataset, none in Library');
  await next(page, /^Next: choose the models/);
  await expect(setup(page).getByRole('alert')).toHaveText('Add a dataset in Library first.');
  await expect(setup(page).getByRole('link', { name: 'Open datasets' })).toHaveAttribute('href', '#/library/datasets');

  // The example set, end to end: its one case, with example results for it.
  await setup(page).getByRole('button', { name: 'Add the example set' }).click();
  await expect(setup(page).getByRole('combobox', { name: 'Dataset' }).locator('option:checked')).toContainText('Example: synthetic CT');
  const coverage = setup(page).getByRole('region', { name: 'Cases each model covers' });
  await expect(coverage).toContainText('No stored results cover this example case yet.');
  await coverage.getByRole('button', { name: 'Use example results for it' }).click();
  await expect(coverage.getByRole('listitem')).toHaveCount(2);
  await expect(coverage.getByRole('listitem').first()).toContainText('1 of 1');
  // The set has no reference, yet the scores have Dice: the page says where they come from.
  await expect(coverage).toContainText('The example scores are made up. Imported scores were computed elsewhere');
  await next(page, /^Next: choose the models/);
  await setup(page).getByRole('checkbox', { name: /^nnUNet-3d/ }).check();
  await setup(page).getByRole('checkbox', { name: /^UNet-baseline/ }).check();
  await next(page, /^Next: review and run/);
  await expect(setup(page)).toContainText('1 shared case. A verdict needs at least');
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await result.getByRole('button', { name: 'About this comparison' }).click();
  await expect(result).toContainText(/Example: synthetic CT, version [0-9a-f]{6}/);
});

test('a DICOM folder dataset matches results named by series UID, and says so when they are not', async ({ page }) => {
  const ct = (uid: string) => ({
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
    StudyInstanceUID: '1.2.826.0.9.1',
    SeriesInstanceUID: uid,
    Modality: 'CT',
    Rows: 64,
    Columns: 64,
    PatientIdentityRemoved: 'YES',
  });
  const uids = ['1.2.826.0.9.1.1', '1.2.826.0.9.1.2'];
  await page.goto('/#/library/datasets');
  await page.getByRole('region', { name: 'Datasets', exact: true }).getByTestId('datasets-add').click();
  const sheet = page.getByRole('dialog', { name: 'Add a dataset' });
  await sheet.getByTestId('dataset-files').setInputFiles([await dicomFile('a.dcm', ct(uids[0]!)), await dicomFile('b.dcm', ct(uids[1]!))]);
  await expect(sheet.getByTestId('dataset-preview')).toContainText('2 cases');
  await sheet.getByTestId('dataset-name').fill('Chest CT');
  await sheet.getByTestId('dataset-save').click();
  await expect(sheet).toBeHidden();

  await page.goto('/#/evaluate/new/cases?source=dataset');
  await expect(setup(page).getByRole('combobox', { name: 'Dataset' }).locator('option:checked')).toContainText('Chest CT');
  const coverage = setup(page).getByRole('region', { name: 'Cases each model covers' });
  const file = setup(page).locator('input[type=file]');
  // Results named another way match nothing; the page says how they must be named.
  await file.setInputFiles(exampleCsv('other.csv'));
  await expect(setup(page).getByText(/^Imported 48 rows/)).toBeVisible();
  await expect(coverage).toContainText('Results must name each case by its series UID.');
  // Named by series UID: matched through the same keyed hash the dataset used. The UIDs are never shown.
  const rows = uids.flatMap((u, i) => [`${u},nnUNet-3d,0.8${i},0.7,5,1`, `${u},UNet-baseline,0.7${i},0.6,6,1`]);
  await file.setInputFiles({ name: 'by-uid.csv', mimeType: 'text/csv', buffer: Buffer.from(['caseId,model,dice,iou,hd95,assd', ...rows, ''].join('\n')) });
  await expect(coverage.getByRole('listitem')).toHaveCount(2);
  await expect(coverage.getByRole('listitem').first()).toContainText('2 of 2');
});

interface Dcmjs {
  data: {
    DicomMetaDictionary: { denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown> };
    DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
  };
}

/** A small Part-10 file with the given attributes (no pixel data). */
async function dicomFile(name: string, attrs: Record<string, unknown>) {
  const dcmjs = (await import('dcmjs')) as unknown as Dcmjs;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: String(attrs.SOPClassUID),
    MediaStorageSOPInstanceUID: `${String(attrs.SeriesInstanceUID)}.${name.length}`,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(attrs);
  return { name, mimeType: 'application/dicom', buffer: Buffer.from(dict.write()) };
}
