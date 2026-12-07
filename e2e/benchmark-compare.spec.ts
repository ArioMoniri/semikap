import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';

/**
 * Paired model comparison and step-level trace scoring inside the Benchmark panel.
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
  await page.getByRole('button', { name: /^Benchmark/ }).click();
  await expect(page.getByText('Paired model comparison')).toBeVisible();
  expect(errors).toEqual([]);
}

test('paired comparison leaderboard renders for imported records', async ({ page }) => {
  await openBenchmark(page);
  await page.getByRole('button', { name: 'Import results (Excel)' }).click();
  await page.getByLabel('Results file (.csv / .tsv)').setInputFiles({
    name: 'three-models.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(RESULTS),
  });
  await expect(page.getByText(/Imported 25 row\(s\) across 3 model\(s\)/)).toBeVisible();

  const ranking = page.getByRole('table', { name: 'Model ranking' });
  await expect(ranking).toContainText('Alpha@imported');
  await expect(ranking).toContainText('Gamma@imported');
  const comparisons = page.getByRole('table', { name: 'Paired comparisons' });
  await expect(comparisons.locator('tbody tr')).toHaveCount(3);
  // Beta has a case (c9) the others lack: reported, not silently dropped.
  await expect(comparisons).toContainText('Unpaired, dropped');
  // Alpha and Gamma are tied (rank 1); Beta is ranked third.
  const rankOf = async (model: string) =>
    (await ranking.locator('tr', { hasText: model }).locator('td').first().textContent())?.trim();
  expect(await rankOf('Alpha@imported')).toBe('1');
  expect(await rankOf('Gamma@imported')).toBe('1');
  expect(await rankOf('Beta@imported')).toBe('3');

  // Decision-aware scoring from per-case probabilities.
  await page.getByLabel('Per-case probabilities file').setInputFiles({
    name: 'probs.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(PROBS),
  });
  await expect(page.getByText(/S_ν A .* S_ν B/)).toBeVisible();
  await expect(page.getByText('Model A has the lower decision loss.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'net benefit vs threshold probability' })).toBeVisible();
});

test('importing the example trace shows cheapest-fix verdicts and the fix map', async ({ page }) => {
  await openBenchmark(page);
  await page
    .getByLabel('Trace files')
    .setInputFiles(resolve('examples', 'traces', 'pe-workup.json'));
  await expect(page.getByText('8 trace(s) from 1 file(s)')).toBeVisible();
  const fixMap = page.getByRole('table', { name: 'Fix map' });
  await expect(fixMap).toContainText('test-choice');
  await expect(fixMap).toContainText('committed-diagnosis');
  const encounters = page.getByTestId('trace-encounter');
  await expect(encounters).toHaveCount(2);
  await expect(encounters.first()).toContainText('Prompt-fixable (prompt-variant-1)');
  await expect(encounters.first()).toContainText('Retrieval-fixable (retrieval)');
  await expect(encounters.first()).toContainText('stated posterior 0.600 but prior 0.250');
  await expect(encounters.nth(1)).toContainText('Capability-bound');
  await expect(encounters.nth(1)).toContainText('inherited from upstream');
});
