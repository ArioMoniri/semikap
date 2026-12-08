import { readFileSync } from 'node:fs';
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
  const open = worst.getByRole('link', { name: /^Open Review for case\d+$/ });
  await expect(open).toHaveCount(3);
  await expect(open.first()).toHaveAttribute('href', '#/review/radiology/open');

  // Two models: no ranking.
  await expect(result.getByRole('table', { name: 'Ranking' })).toHaveCount(0);

  // Next steps after a clear verdict (§8.2); a tab step changes the address.
  await result.getByRole('button', { name: 'Check subgroups' }).click();
  await expect(page).toHaveURL(/\/subgroups$/);
  await expect(tabs.getByRole('tab', { selected: true })).toHaveText('Subgroups');
  // The pair within each group, exploratory, with the rest of Analysis behind More analysis.
  await expect(result.getByRole('heading', { name: 'Subgroups', level: 2 })).toBeVisible();
  await expect(result).toContainText('Exploratory: each group is tested on its own, with no correction for testing many groups.');
  const groups = result.getByRole('table', { name: 'nnUNet-3d against UNet-baseline by modality' });
  await expect(groups.getByRole('columnheader')).toHaveText(['Modality', 'Shared cases', 'nnUNet-3d', 'UNet-baseline', 'Difference', '95% CI', 'Verdict']);
  await expect(result.getByRole('heading', { name: 'Data completeness' })).toHaveCount(0);
  await result.getByRole('button', { name: 'More analysis' }).click();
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

/** Bind a saved comparison to every stored result of the active profile (as a comparison saved before results were kept per import). */
async function bindAll(page: Page, id: string, cases: number) {
  await page.evaluate(
    async ({ id, cases }) => {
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
        cases,
        dataset: 'siteA.csv',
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
    },
    { id, cases }
  );
}

test('every tab counts the same 48 cases for a file imported twice and a second file with the same case ids', async ({ page }) => {
  const csv = readFileSync('examples/results/segmentation-results.csv', 'utf8').trim();
  await page.goto('/#/evaluate/import');
  const input = page.getByLabel('Results file (.csv, .tsv or .xlsx)').filter({ visible: true });
  for (const name of ['siteA.csv', 'siteA.csv', 'siteB.csv']) {
    await input.setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(page.getByText(/Imported 48 rows/).filter({ visible: true })).toBeVisible();
    // A later import is newer by its time stamp.
    await page.waitForTimeout(1100);
  }
  await page.goto('/#/evaluate');
  await bindAll(page, 'cmp-00112233445566aa', 48);
  await page.reload();
  await page.getByRole('region', { name: 'Comparisons', exact: true }).getByRole('row', { name: /nnUNet-3d vs UNet-baseline/ }).getByRole('link').click();
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByTestId('verdict-sentence')).toBeVisible();
  const tabs = result.getByRole('tablist', { name: 'Comparison' });

  // Cases: 48 rows, and Details finds a split-file case's patient and reference.
  await tabs.getByRole('tab', { name: 'Cases, 48 cases' }).click();
  const cases = result.getByRole('table', { name: 'Cases', exact: true });
  await expect(cases.getByRole('row')).toHaveCount(49);
  await cases.getByRole('button', { name: /^case001 · siteB\.csv$/ }).click();
  const details = result.getByRole('complementary', { name: 'Details' });
  await expect(details).toContainText('Patient');
  await expect(details).toContainText('P001');
  await expect(details).toContainText('siteB.csv');

  // Statistics: the runs table counts the same cases.
  await tabs.getByRole('tab', { name: 'Statistics' }).click();
  await expect(result.getByText(/runs on 48 cases from 2 models/).first()).toBeVisible();

  // Subgroups: the pair's shared cases add up to 48, and completeness says 48 distinct cases.
  await tabs.getByRole('tab', { name: 'Subgroups' }).click();
  const groups = result.getByRole('table', { name: 'nnUNet-3d against UNet-baseline by modality' });
  await expect(groups.getByRole('row', { name: /Not recorded/ }).getByRole('cell').nth(1)).toHaveText('48');
  await result.getByRole('button', { name: 'More analysis' }).click();
  await expect(result).toContainText('48 distinct cases in 96 records');
});

test('keyboard: tabs open on Enter, and Details takes focus and gives it back', async ({ page }) => {
  const result = await runExample(page);
  const tabs = result.getByRole('tablist', { name: 'Comparison' });
  await tabs.getByRole('tab', { selected: true }).focus();
  // Arrows move focus only; the address and the open tab stay until Enter.
  await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: 'Cases, 24 cases' })).toBeFocused();
  await expect(page).toHaveURL(/\/summary$/);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/cases$/);
  await expect(result.getByRole('heading', { name: 'Cases', level: 2 })).toBeVisible();

  const cases = result.getByRole('table', { name: 'Cases', exact: true });
  const button = cases.getByRole('button', { name: 'case001', exact: true });
  await button.click();
  const details = result.getByRole('complementary', { name: 'Details' });
  await expect(details).toBeFocused();
  await expect(details.getByRole('link', { name: 'Open Review' })).toHaveAttribute('href', '#/review/radiology/open');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(button).toBeFocused();
  // Esc also closes it from the case's button.
  await button.press('Enter');
  await expect(details).toBeVisible();
  await button.focus();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
});

test('the ranking says Best only with evidence, and sorts by the mean it shows', async ({ page }) => {
  // 6 cases: too few for any verdict, so no Best.
  const few = ['caseId,model,dice'];
  for (let i = 0; i < 6; i++) {
    few.push(`f${i},Alpha,${(0.9 + 0.003 * (i % 3)).toFixed(3)}`);
    few.push(`f${i},Beta,${(0.7 + 0.004 * (i % 2)).toFixed(3)}`);
    few.push(`f${i},Gamma,${(0.69 + 0.003 * ((i + 1) % 3)).toFixed(3)}`);
  }
  await importAndRun(page, 'few.csv', few);
  const ranking = page.getByRole('table', { name: 'Ranking' });
  await expect(ranking.locator('[data-chip]')).toHaveText(['Too few cases', 'Too few cases', 'Too few cases']);
  await expect(page.getByTestId('verdict-sentence').filter({ visible: true })).toBeVisible();

  // Gamma scored on the hard cases only: ranked and shown on the 12 shared cases.
  const sets = ['caseId,model,dice'];
  for (let i = 0; i < 24; i++) {
    const hard = i >= 12;
    const n = 0.004 * ((i * 7) % 5);
    sets.push(`d${i},Alpha,${((hard ? 0.6 : 0.92) + n).toFixed(3)}`);
    sets.push(`d${i},Beta,${((hard ? 0.57 : 0.89) + n * 0.5).toFixed(3)}`);
    if (hard) sets.push(`d${i},Gamma,${(0.75 + n).toFixed(3)}`);
  }
  await importAndRun(page, 'sets.csv', sets);
  await expect(ranking.getByRole('columnheader', { name: /On the 12 shared cases/ })).toBeVisible();
  const rows = ranking.getByRole('row');
  await expect(rows.nth(1)).toContainText('Gamma');
  const means = await rows.evaluateAll((trs) => trs.slice(1).map((tr) => Number(tr.querySelectorAll('td')[2]!.textContent)));
  expect(means).toEqual([...means].sort((a, b) => b - a));
  expect(means[1]).toBeLessThan(0.7);
});

async function importAndRun(page: Page, name: string, rows: string[]) {
  await page.goto('/#/evaluate/new/cases?kind=segmentation&source=import');
  await setup(page)
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) });
  await expect(setup(page).getByRole('combobox', { name: 'Results to compare' }).locator('option:checked')).toHaveText(
    new RegExp(`^${name.replace('.', '\\.')}`)
  );
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  for (const m of ['Alpha', 'Beta', 'Gamma']) await setup(page).getByRole('checkbox', { name: new RegExp(`^${m}`) }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
}
