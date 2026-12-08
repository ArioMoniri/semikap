import { expect, test, type Page } from '@playwright/test';

/**
 * A saved comparison's page (UX spec §3.3, PR 11): `#/evaluate/<id>/<tab>`
 * with Summary, Cases, Statistics, Subgroups and Report. The Summary gives
 * the verdict, the measures with their direction, the 3 cases where the
 * models disagree most and next steps; Cases steps through every case with
 * a Details inspector; Statistics holds what the Leaderboard shows.
 */

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

async function runExample(page: Page) {
  await page.goto('/#/evaluate/new/review?example=segmentation');
  await expect(setup(page).getByText('Step 4 of 4')).toBeVisible();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  return page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
}

test('the Summary gives the verdict, the measures, where the models disagree most and next steps', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const result = await runExample(page);
  const tabs = result.getByRole('tablist', { name: 'Comparison' });
  await expect(tabs.getByRole('tab', { selected: true })).toHaveText('Summary');
  await expect(result.getByTestId('verdict-sentence')).toHaveText(/^nnUNet-3d overlaps the reference better than UNet-baseline/);
  await expect(result.getByTestId('verdict-meaning')).toHaveText(/^The gap is larger than chance/);
  const measures = result.getByRole('table', { name: 'Headline measures' });
  await expect(measures).toContainText('Higher is better');
  await expect(measures).toContainText('Lower is better');
  await expect(result).toContainText('Analysis: Dice · all pairs · Holm correction · α 0.05 · equivalence off, the defaults.');

  const worst = result.getByRole('table', { name: 'Cases where the models disagree most' });
  await expect(worst.getByRole('row')).toHaveCount(4);
  const open = worst.getByRole('link', { name: /^Open case\d+ in the viewer$/ });
  await expect(open).toHaveCount(3);
  await expect(open.first()).toHaveAttribute('href', '#/review/radiology/open');

  // Two models: no ranking.
  await expect(result.getByRole('table', { name: 'Ranking' })).toHaveCount(0);

  // Next steps after a clear verdict (§8.2); a tab step changes the address.
  await result.getByRole('button', { name: 'Check subgroups' }).click();
  await expect(page).toHaveURL(/\/subgroups$/);
  await expect(tabs.getByRole('tab', { selected: true })).toHaveText('Subgroups');
  await expect(result.getByRole('heading', { name: 'Data completeness' })).toBeVisible();
  // Back returns to the Summary.
  await page.goBack();
  await expect(page).toHaveURL(/\/summary$/);
  await expect(result.getByTestId('verdict-sentence')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Cases steps through the disagreements with a Details inspector; the other tabs hold today\'s pages', async ({ page }) => {
  const result = await runExample(page);
  const tabs = result.getByRole('tablist', { name: 'Comparison' });
  await tabs.getByRole('tab', { name: 'Cases, 24 cases' }).click();
  await expect(page).toHaveURL(/\/cases$/);
  const cases = result.getByRole('table', { name: 'Cases', exact: true });
  await expect(cases.getByRole('row')).toHaveCount(25);
  await expect(result.getByRole('complementary', { name: 'Details' })).toHaveCount(0);

  // Next opens the case the models disagree on most, the same as Summary's first.
  await result.getByRole('button', { name: 'Next' }).click();
  const details = result.getByRole('complementary', { name: 'Details' });
  await expect(details).toBeVisible();
  const first = (await cases.getByRole('row').nth(1).getByRole('cell').first().textContent())!.trim();
  await expect(details).toContainText(first);
  await expect(cases.getByRole('row', { name: new RegExp(first) })).toHaveAttribute('aria-current', 'true');
  await expect(result).toContainText('1 of 24');
  await result.getByRole('button', { name: 'Next' }).click();
  await expect(result).toContainText('2 of 24');
  await details.getByRole('button', { name: 'Close details' }).click();
  await expect(details).toBeHidden();

  // A case picked in the table.
  await cases.getByRole('button', { name: 'case001', exact: true }).click();
  await expect(result.getByRole('complementary', { name: 'Details' })).toContainText('case001');

  // Statistics: everything the Leaderboard shows, for this comparison's results.
  await tabs.getByRole('tab', { name: 'Statistics' }).click();
  await expect(page).toHaveURL(/\/statistics$/);
  for (const heading of ['Segmentation runs', 'Paired model comparison', 'Statistical comparison', 'AUROC comparison'])
    await expect(result.getByRole('heading', { name: heading })).toBeVisible();
  await expect(result.getByRole('table', { name: 'Mean scores per model' }).getByRole('row')).toHaveCount(3);
  // Only the open tab is on the page.
  await expect(result.getByRole('table', { name: 'Cases', exact: true })).toHaveCount(0);

  // Report: Governance, with its outputs.
  await tabs.getByRole('tab', { name: 'Report' }).click();
  await expect(page).toHaveURL(/\/report$/);
  await expect(result.getByRole('button', { name: 'Freeze reference set' })).toBeVisible();
  await expect(result).toContainText('to freeze the comparison');

  // The address opens the tab after a reload.
  await page.reload();
  await expect(page.getByRole('tablist', { name: 'Comparison' }).getByRole('tab', { selected: true })).toHaveText('Report');
});

test('with 3 models the Summary ranks them, with one sorted measure and a chip per row', async ({ page }) => {
  const rows = ['caseId,model,dice'];
  for (let i = 0; i < 24; i++) {
    const w = (k: number) => Math.sin((i + k) * 12.9898) % 1;
    const id = `c${String(i).padStart(3, '0')}`;
    rows.push(`${id},Alpha,${(0.9 + 0.01 * w(0)).toFixed(3)}`);
    rows.push(`${id},Beta,${(0.8 + 0.01 * w(5)).toFixed(3)}`);
    rows.push(`${id},Gamma,${(0.9 + 0.01 * w(9)).toFixed(3)}`);
  }
  await page.goto('/#/evaluate/new/cases?kind=segmentation&source=import');
  await setup(page)
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'three-models.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) });
  const results = setup(page).getByRole('combobox', { name: 'Results to compare' });
  await expect(results.locator('option:checked')).toHaveText(/^three-models\.csv · imported /);
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  for (const m of ['Alpha', 'Beta', 'Gamma']) await setup(page).getByRole('checkbox', { name: new RegExp(`^${m}`) }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);

  const ranking = page.getByRole('table', { name: 'Ranking' });
  await expect(ranking.getByRole('columnheader', { name: /Mean.*Higher is better/ })).toHaveAttribute('aria-sort', 'descending');
  const body = ranking.getByRole('row');
  await expect(body).toHaveCount(4);
  await expect(body.nth(3)).toContainText('Beta');
  await expect(body.nth(3).locator('[data-chip]')).toHaveText('Worse');
  await expect(body.nth(1).locator('[data-chip]')).toHaveText(/^Best/);
  // The disagreement table shows the spread for 3 models.
  await expect(page.getByRole('table', { name: 'Cases where the models disagree most' })).toContainText('Largest − smallest');
});
