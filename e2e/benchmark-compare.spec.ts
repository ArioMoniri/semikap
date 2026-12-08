import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Paired model comparison and step-level trace scoring inside the Evaluate workspace.
 * Records are seeded through the results-import ("Excel") path, so no viewer run
 * or model is needed.
 */

const RESULTS = [
  'caseId,model,dice,hd95',
  ...['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'].flatMap((c, i) => [
    `${c},Alpha,${(0.9 - i * 0.01).toFixed(3)},${3 + i * 0.1}`,
    `${c},Beta,${(0.82 - i * 0.012).toFixed(3)},${5 + i * 0.2}`,
    `${c},Gamma,${(0.9 - i * 0.01 + (i % 2 ? 0.002 : -0.002)).toFixed(3)},${3.1 + i * 0.1}`,
  ]),
  'c9,Beta,0.7,6',
].join('\n');

const PROBS = [
  'caseId,label,scoreA,scoreB',
  'p1,1,0.91,0.55',
  'p2,0,0.12,0.48',
  'p3,1,0.78,0.62',
  'p4,0,0.25,0.51',
  'p5,1,0.66,0.40',
  'p6,0,0.08,0.35',
  'p7,1,0.83,0.58',
  'p8,0,0.30,0.52',
].join('\n');

async function openBenchmark(page: Page): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await expect(page.getByRole('heading', { name: 'Comparisons', level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
}

/** Opens a page from the Evaluate side navigation. */
async function openPage(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

test('paired comparison leaderboard renders for imported records', async ({ page }) => {
  await openBenchmark(page);
  await openPage(page, 'Import results');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'three-models.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(RESULTS),
  });
  await expect(page.getByText(/Imported 25 rows for 3 models/)).toBeVisible();
  await openPage(page, 'Leaderboard');

  const ranking = page.getByRole('table', { name: 'Model ranking' });
  await expect(ranking).toContainText('Alpha@imported');
  await expect(ranking).toContainText('Gamma@imported');
  const comparisons = page.getByRole('list', { name: 'Paired comparisons' });
  await expect(comparisons.getByRole('listitem')).toHaveCount(3);
  await expect(comparisons).toContainText('95% CI');
  // Beta has a case (c9) the others lack: reported, not silently dropped.
  await expect(comparisons).toContainText('Unpaired, dropped');
  // 8 shared cases are too few for a test to move a model down: all three share rank 1.
  const rankOf = async (model: string) =>
    // The rank number; a rank the verdict cannot judge also says "not judged".
    /^\d+/.exec((await ranking.locator('tr', { hasText: model }).locator('td').first().textContent()) ?? '')?.[0];
  expect(await rankOf('Alpha@imported')).toBe('1');
  expect(await rankOf('Gamma@imported')).toBe('1');
  expect(await rankOf('Beta@imported')).toBe('1');
  // Too few cases for the verdict to separate Beta from the leader, so its rank says so.
  await expect(ranking.locator('tr', { hasText: 'Beta@imported' }).locator('td').first()).toContainText('not judged');
  await expect(page.getByText(/over all 3 pairwise comparison/)).toBeVisible();

  // The settings sit in a collapsed Options row that states the defaults.
  const paired = page.locator('section[aria-label="Paired model comparison"]');
  const options = paired.getByRole('button', { name: /^Options/ });
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await expect(options).toContainText('Dice · all pairs · Holm correction · α 0.05 · equivalence off');
  await expect(paired.getByText('Defaults', { exact: true })).toBeVisible();
  await options.click();
  await expect(options).toHaveAttribute('aria-expanded', 'true');

  // The CI level follows α, and an out-of-range α is refused with a message.
  const alpha = page.getByLabel('Significance level α');
  await alpha.fill('0.1');
  await expect(comparisons).toContainText('90% CI');
  await alpha.fill('0.6');
  await expect(page.getByText('α must be greater than 0 and less than 0.5.')).toBeVisible();
  await alpha.fill('0.05');
  await expect(comparisons).toContainText('95% CI');
  // A changed setting shows "Changed" and Reset brings back the defaults.
  await alpha.fill('0.1');
  await expect(paired.getByText('Changed', { exact: true })).toBeVisible();
  await paired.getByRole('button', { name: 'Reset options to defaults' }).click();
  await expect(alpha).toHaveValue('0.05');
  await expect(paired.getByText('Defaults', { exact: true })).toBeVisible();

  // Decision-aware scoring from per-case probabilities.
  // No stored classification runs, so the file is the only source and no source picker shows.
  await expect(page.getByLabel('Probability source')).toHaveCount(0);
  await page.getByLabel('Per-case probabilities file').setInputFiles({
    name: 'probs.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(PROBS),
  });
  await expect(page.getByText(/S_ν A .* S_ν B/)).toBeVisible();
  await expect(page.getByText('Model A has the lower decision loss.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'net benefit vs threshold probability' })).toBeVisible();
  // A separates the outcomes perfectly (slope not estimable); B gets a slope with its CI.
  await expect(page.getByText(/A: calibration slope not estimable/)).toBeVisible();
  await expect(page.getByText(/B: calibration slope -?\d+\.\d\d \(95% CI/)).toBeVisible();
});

test('saved classification runs feed decision-aware scoring', async ({ page }) => {
  await openBenchmark(page);
  await openPage(page, 'Classification and detection');
  const classify = page.getByRole('region', { name: 'Classification', exact: true });
  const rows = PROBS.split('\n').slice(1).map((l) => l.split(','));
  for (const [name, col] of [
    ['Alpha', 2],
    ['Beta', 3],
  ] as const) {
    await classify.locator('input[type=file]').setInputFiles({
      name: 'cxr.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(['caseId,label,score', ...rows.map((r) => `${r[0]},${r[1]},${r[col]}`)].join('\n')),
    });
    await classify.getByRole('button', { name: 'Import labels' }).click();
    await classify.getByLabel('Model name for saved run').fill(name);
    await classify.getByRole('button', { name: 'Save as benchmark run' }).click();
    await expect(classify.getByText(`as ${name}@run`)).toBeVisible();
  }
  await openPage(page, 'Leaderboard');
  await expect(page.getByLabel('Probability source')).toHaveValue('stored');
  await expect(page.getByText('A = Alpha@run, B = Beta@run')).toBeVisible();
  await expect(page.getByText('Model A has the lower decision loss.')).toBeVisible();
});

test('importing the example trace shows cheapest-fix verdicts and the fix map', async ({ page }) => {
  await openBenchmark(page);
  await openPage(page, 'Agent traces');
  await page
    .getByLabel('Trace files')
    .setInputFiles(resolve('examples', 'traces', 'pe-workup.json'));
  await expect(page.getByText('8 traces from 1 file')).toBeVisible();
  const fixMap = page.getByRole('list', { name: 'Fix map' });
  // Step types read as words, not schema ids.
  await expect(fixMap).toContainText('Test choice');
  await expect(fixMap).toContainText('Committed diagnosis');
  await expect(fixMap).toContainText('Problem representation');
  await expect(fixMap).not.toContainText('problem-representation');
  // The scoring settings are labelled fields.
  const settings = page.getByRole('group', { name: 'Trace scoring settings' });
  await expect(settings.getByLabel('β coherence')).toHaveValue('0.25');
  await expect(settings.getByLabel('Partial improvement')).toHaveValue('0');
  const encounters = page.getByTestId('trace-encounter');
  await expect(encounters).toHaveCount(2);
  await expect(encounters.first()).toContainText('Prompt-fixable (prompt-variant-1)');
  await expect(encounters.first()).toContainText('Retrieval-fixable (retrieval)');
  await expect(encounters.first()).toContainText('stated posterior 0.600 but prior 0.250');
  await expect(encounters.nth(1)).toContainText('Capability-bound');
  await expect(encounters.nth(1)).toContainText('inherited from upstream');
});

test('trace import errors show the field path, and Clear removes them', async ({ page }) => {
  await openBenchmark(page);
  await openPage(page, 'Agent traces');
  const bad = {
    schema: 'tamias.trace.v1',
    traces: [
      { caseId: 'x', modelId: 'm', condition: 'baseline', steps: [{ id: 's1', kind: 'guess', type: 't', output: 'x' }] },
    ],
  };
  await page.getByLabel('Trace files').setInputFiles([
    { name: 'pe-workup.json', mimeType: 'application/json', buffer: readFileSync(resolve('examples', 'traces', 'pe-workup.json')) },
    { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bad)) },
  ]);
  const errors = page.getByRole('list', { name: 'Trace import errors' });
  await expect(errors).toContainText('bad.json at trace[0].steps[0].kind');
  await expect(page.getByText('8 traces from 1 file')).toBeVisible();
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(errors).toHaveCount(0);
  await expect(page.getByText(/No traces loaded/)).toBeVisible();
});

/** Two models on 12 cases; `better` leads on Dice by about 0.1. */
function twoModelCsv(better: 'Alpha' | 'Beta'): string {
  const worse = better === 'Alpha' ? 'Beta' : 'Alpha';
  const lines = ['caseId,model,dice'];
  for (let i = 0; i < 12; i++) {
    const j = ((i * 7) % 5) / 1000;
    lines.push(`c${i},${better},${(0.9 + j).toFixed(3)}`, `c${i},${worse},${(0.8 - j).toFixed(3)}`);
  }
  return lines.join('\n');
}

async function importCsv(page: Page, name: string, csv: string): Promise<void> {
  await openPage(page, 'Import results');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText(/Imported 24 rows for 2 models/)).toBeVisible();
}

test('the Leaderboard counts the files chosen, and an import never changes its verdict on its own', async ({ page }) => {
  await openBenchmark(page);
  await importCsv(page, 'first.csv', twoModelCsv('Alpha'));
  await openPage(page, 'Leaderboard');
  const sentence = page.getByRole('region', { name: 'Answer' }).getByTestId('verdict-sentence');
  const runs = page.getByRole('region', { name: 'Segmentation runs' });
  const files = page.getByTestId('leaderboard-files');
  await expect(sentence).toHaveText(/^Alpha .* than Beta/);
  // One file: nothing to choose, so nothing is said.
  await expect(files).toHaveCount(0);

  // A newer file: offered, not used. The verdict and every count stay.
  await importCsv(page, 'second.csv', twoModelCsv('Beta'));
  await openPage(page, 'Leaderboard');
  await expect(files).toContainText(/Counting results from first\.csv · imported [\d:]+ \(2 models\)\./);
  await expect(files.getByRole('status')).toContainText(/A newer file was imported: second\.csv · imported [\d:]+ \(2 models\)\. Use it\?/);
  await expect(sentence).toHaveText(/^Alpha .* than Beta/);
  await expect(runs).toContainText('24 runs on 12 cases from 2 models');

  await files.getByRole('button', { name: 'Use it' }).click();
  await expect(files.getByRole('status')).toHaveCount(0);
  await expect(files).toContainText(/Counting results from second\.csv/);
  await expect(sentence).toHaveText(/^Beta .* than Alpha/);
  await expect(runs).toContainText('24 runs on 12 cases from 2 models');
  const table = page.getByRole('table', { name: 'Mean scores per model' });
  await expect(table.getByRole('row')).toHaveCount(3);

  // Change: the chooser lists both files, the default marked; choosing both pairs them, and every count follows.
  await files.getByRole('button', { name: 'Change the results files counted' }).click();
  const dialog = page.getByRole('dialog', { name: 'Results to count' });
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  await expect(dialog.getByRole('checkbox', { name: /second\.csv/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /first\.csv/ })).not.toBeChecked();
  await expect(dialog.getByText('Default', { exact: true })).toHaveCount(1);
  await dialog.getByRole('checkbox', { name: /first\.csv/ }).check();
  await expect(dialog).toContainText('Results from the chosen files are paired by case id.');
  await dialog.getByRole('button', { name: 'Count 2 files' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(files).toContainText(/Counting results from second\.csv · imported [\d:]+ \(2 models\) and first\.csv/);
  await expect(runs).toContainText('48 runs on 24 cases from 2 models');
  await expect(page.getByText('Cases with the same id in first.csv and second.csv are counted separately.')).toBeVisible();
  await expect(table.getByRole('row').nth(1)).toContainText('24');

  // Kept for the profile.
  await page.reload();
  await openPage(page, 'Leaderboard');
  await expect(files).toContainText(/second\.csv · imported [\d:]+ \(2 models\) and first\.csv/);
  await expect(runs).toContainText('48 runs on 24 cases from 2 models');

  // Back to one file: none chosen is refused, with a reason.
  await files.getByRole('button', { name: 'Change the results files counted' }).click();
  await dialog.getByRole('checkbox', { name: /second\.csv/ }).uncheck();
  await dialog.getByRole('checkbox', { name: /first\.csv/ }).uncheck();
  await dialog.getByRole('button', { name: 'Count 0 files' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Choose at least one file.');
  await dialog.getByRole('checkbox', { name: /first\.csv/ }).check();
  await dialog.getByRole('button', { name: 'Count 1 file' }).click();
  await expect(sentence).toHaveText(/^Alpha .* than Beta/);
  await expect(runs).toContainText('24 runs on 12 cases from 2 models');
});
