import { createHash } from 'node:crypto';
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
  // Imported scores: no image to open, said plainly, and no link that opens an empty Review (#155).
  await expect(worst.getByRole('link')).toHaveCount(0);
  await expect(worst.getByText('Scores only')).toHaveCount(3);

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
  await expect(result.getByRole('button', { name: 'Download reference set' })).toBeVisible();
  // Before freezing, one prerequisite line instead of a bundle button.
  await expect(result.getByTestId('bundle-prerequisite')).toHaveText('Freeze the comparison first to download its reproducibility bundle.');
  await expect(result.getByRole('button', { name: /reproducibility bundle/ })).toHaveCount(0);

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
  await expect(details).toContainText('These scores were imported from a table: the app has no image or masks for this case.');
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

/** Every file of a stored (uncompressed) ZIP, as bytes. */
function unzipBytes(zip: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let p = 0;
  while (zip.readUInt32LE(p) === 0x04034b50) {
    const size = zip.readUInt32LE(p + 18);
    const n = zip.readUInt16LE(p + 26);
    const e = zip.readUInt16LE(p + 28);
    out.set(zip.subarray(p + 30, p + 30 + n).toString('utf8'), zip.subarray(p + 30 + n + e, p + 30 + n + e + size));
    p += 30 + n + e + size;
  }
  return out;
}

test('freezing pins the settings, offers the bundle, checks it, and unfreezing asks first (#97)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let requests = 0;
  page.on('request', (r) => {
    if (!r.url().startsWith('http://127.0.0.1') && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) requests++;
  });
  const result = await runExample(page);
  const tabs = result.getByRole('tablist', { name: 'Comparison' });

  // A changed setting before freezing is what gets frozen.
  await tabs.getByRole('tab', { name: 'Statistics' }).click();
  await result.getByRole('button', { name: /^Options/ }).click();
  await result.getByLabel('Significance level α').fill('0.1');
  await tabs.getByRole('tab', { name: 'Report' }).click();
  const freeze = result.getByRole('region', { name: 'Freeze and reproduce' });
  await expect(freeze.getByTestId('bundle-prerequisite')).toBeVisible();
  await freeze.getByRole('button', { name: 'Freeze comparison' }).click();
  await expect(result.getByTestId('frozen-chip')).toHaveText(/^\s*Frozen \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  await expect(result.getByTestId('frozen-chip')).toHaveAccessibleDescription(/results, reference set, settings and verdict are pinned/);
  // Focus moves to the frozen status, which says what was pinned.
  await expect(freeze.getByTestId('frozen-status')).toBeFocused();
  await expect(freeze.getByTestId('frozen-status')).toContainText('Its results, reference set, settings and verdict are pinned.');
  await expect(freeze).toContainText('48 results from 1 file');
  // The settings in words; the full hashes only under Fingerprints.
  await expect(freeze.getByTestId('frozen-settings-text')).toHaveText(/^Overlap \(Dice\) · all pairs · Holm correction · α 0\.1 · equivalence off$/);
  await expect(freeze.getByText(/^[0-9a-f]{64}$/)).toHaveCount(0);
  await freeze.getByRole('button', { name: /^Fingerprints/ }).click();
  await expect(freeze.getByRole('definition').filter({ hasText: /^[0-9a-f]{64}$/ })).toHaveCount(6);
  // Imported results carry no label-list stamp; the freeze says so rather than guess.
  await expect(freeze.getByTestId('frozen-label-list')).toHaveText('Not recorded on these results');
  await expect(freeze.getByTestId('bundle-prerequisite')).toHaveCount(0);

  // Read-only settings in Statistics, at the frozen α.
  await tabs.getByRole('tab', { name: 'Statistics' }).click();
  await expect(result.getByTestId('frozen-settings')).toContainText('α 0.1');
  await expect(result.getByLabel('Significance level α')).toHaveCount(0);

  // The download sheet lists every file and its size; the ZIP's SHA256SUMS verifies.
  await tabs.getByRole('tab', { name: 'Report' }).click();
  await freeze.getByRole('button', { name: 'Download reproducibility bundle' }).click();
  const sheet = page.getByRole('dialog', { name: 'Reproducibility bundle' });
  const list = sheet.getByRole('table', { name: 'Files in the bundle' });
  for (const name of ['freeze.json', 'settings.json', 'statistics.json', 'METHODS.txt', 'SHA256SUMS'])
    await expect(list.getByRole('row', { name: new RegExp(`^${name.replace('.', '\\.')}`) })).toBeVisible();
  const rowsShown = (await list.getByRole('row').count()) - 1;
  await expect(sheet.getByTestId('bundle-total')).toHaveText(new RegExp(`^${rowsShown} files · \\d+ KB$`));
  const download = page.waitForEvent('download');
  await sheet.getByRole('button', { name: 'Download' }).click();
  const path = await (await download).path();
  const zip = readFileSync(path);
  const files = unzipBytes(zip);
  expect(files.size).toBe(rowsShown);
  const sums = files.get('SHA256SUMS')!.toString('utf8').trim().split('\n');
  expect(sums).toHaveLength(files.size - 1);
  for (const line of sums) {
    const [hex, name] = line.split('  ') as [string, string];
    expect(createHash('sha256').update(files.get(name)!).digest('hex'), name).toBe(hex);
  }
  expect(JSON.parse(files.get('settings.json')!.toString('utf8'))).toMatchObject({ alpha: 0.1, adjust: 'holm' });
  for (const [name, data] of files) expect(data.toString('utf8'), name).not.toMatch(/\bcase0\d\d\b|\bP0\d\d\b/);

  // Check a bundle: the intact one matches; one changed byte names its file.
  const picker = freeze.getByLabel('Bundle to check');
  await picker.setInputFiles({ name: 'bundle.zip', mimeType: 'application/zip', buffer: zip });
  await expect(freeze.getByRole('status')).toHaveText(
    /^All \d+ files match their checksums, and the bundle is this comparison's freeze\. report\.html is a readable rendering and is not checked against the freeze\.$/
  );
  const changed = Buffer.from(zip);
  const at = changed.indexOf('"alpha": 0.1');
  changed.write('"alpha": 0.2', at);
  await picker.setInputFiles({ name: 'bundle.zip', mimeType: 'application/zip', buffer: changed });
  await expect(freeze.getByRole('status')).toContainText('Changed since it was made: settings.json');

  // Unfreeze asks first; keeping it frozen changes nothing.
  await result.getByRole('button', { name: 'Unfreeze' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Unfreeze this comparison?' });
  await confirm.getByRole('button', { name: 'Keep it frozen' }).click();
  await expect(result.getByTestId('frozen-chip')).toBeVisible();
  await result.getByRole('button', { name: 'Unfreeze' }).click();
  await confirm.getByRole('button', { name: 'Unfreeze' }).click();
  await expect(result.getByTestId('frozen-chip')).toHaveCount(0);
  await expect(freeze.getByTestId('bundle-prerequisite')).toBeVisible();
  await freeze.getByRole('button', { name: /^History/ }).click();
  const history = freeze.getByRole('list', { name: 'Freeze history' }).getByRole('listitem');
  await expect(history).toHaveCount(2);
  await expect(history.first()).toContainText('Unfrozen');
  expect(requests).toBe(0);
  expect(errors).toEqual([]);
});

test('an edited result never changes a frozen comparison silently (#97)', async ({ page }) => {
  const result = await runExample(page);
  const tabs = result.getByRole('tablist', { name: 'Comparison' });
  await tabs.getByRole('tab', { name: 'Report' }).click();
  const freeze = result.getByRole('region', { name: 'Freeze and reproduce' });
  await freeze.getByRole('button', { name: 'Freeze comparison' }).click();
  await expect(result.getByTestId('frozen-chip')).toBeVisible();
  await expect(freeze.getByRole('button', { name: 'Download reproducibility bundle' })).toBeEnabled();

  // Change one stored value in place (same record id), as an edit would, and score it under a label list.
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('tamias-benchmarks');
    for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (!/^runs__u_.+\.ndjson$/.test(name) || handle.kind !== 'file') continue;
      const file = handle as FileSystemFileHandle;
      const lines = (await (await file.getFile()).text()).trim().split('\n');
      const first = JSON.parse(lines[0]!) as { segmentation: { dice: number }[]; labelListId?: string; labelSchemaHash?: string };
      first.segmentation[0]!.dice = 0.01;
      first.labelListId = 'list-other';
      first.labelSchemaHash = '0badc0de';
      lines[0] = JSON.stringify(first);
      const w = await file.createWritable();
      await w.write(`${lines.join('\n')}\n`);
      await w.close();
    }
  });
  await page.reload();
  await expect(result.getByTestId('frozen-chip')).toBeVisible();
  await expect(result.getByRole('alert')).toContainText('The results this comparison was frozen with changed');
  await expect(result.getByRole('alert')).toContainText('some were scored with another label list');
  await tabs.getByRole('tab', { name: 'Report' }).click();
  await expect(freeze).toContainText('a bundle would not match the freeze');
  await expect(freeze.getByRole('button', { name: 'Download reproducibility bundle' })).toHaveCount(0);
  // The comparisons list says it too, beside Frozen.
  await page.goto('/#/evaluate');
  await expect(page.getByTestId('list-frozen')).toHaveText('Frozen · results changed');
});

test('a frozen comparison reloads without a false alarm, here and in the list (#97)', async ({ page }) => {
  // Note any alert about changed results from the first paint on, so a brief one is caught too.
  await page.addInitScript(() => {
    const w = window as unknown as { sawDrift: boolean };
    w.sawDrift = false;
    new MutationObserver(() => {
      if (Array.from(document.querySelectorAll('[role="alert"]')).some((n) => /frozen with changed/.test(n.textContent ?? ''))) w.sawDrift = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const result = await runExample(page);
  const tabs = result.getByRole('tablist', { name: 'Comparison' });
  await tabs.getByRole('tab', { name: 'Report' }).click();
  const freeze = result.getByRole('region', { name: 'Freeze and reproduce' });
  await freeze.getByRole('button', { name: 'Freeze comparison' }).click();
  await expect(result.getByTestId('frozen-chip')).toBeVisible();

  await page.reload();
  await expect(result.getByTestId('frozen-chip')).toBeVisible();
  // The check has run once the bundle can be downloaded.
  await expect(freeze.getByRole('button', { name: 'Download reproducibility bundle' })).toBeEnabled();
  await expect(result.getByRole('alert')).toHaveCount(0);
  await expect(result.getByTestId('frozen-outputs-changed')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { sawDrift: boolean }).sawDrift)).toBe(false);

  await page.goto('/#/evaluate');
  await page.reload();
  await expect(page.getByTestId('list-frozen')).toHaveText('Frozen');
  // Give the list's check time to run against the stored results: it stays plain.
  await page.waitForTimeout(500);
  await expect(page.getByTestId('list-frozen')).toHaveText('Frozen');
});

test('the bundle asks before using names that look like identifiers, and ships only pseudonyms', async ({ page }) => {
  const rows = ['caseId,model,dice,hd95'];
  for (const [i, id] of ['DOE_JANE_19650412', 'MRN_1234567', 'c3', 'c4'].entries())
    rows.push(`${id},Alpha,${0.9 - i * 0.01},3`, `${id},Beta,${0.8 - i * 0.01},4`);
  await page.goto('/#/evaluate/new/cases?kind=segmentation&source=import');
  await setup(page)
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'r.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) });
  await expect(setup(page).getByRole('combobox', { name: 'Results to compare' }).locator('option:checked')).toHaveText(/^r\.csv/);
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  for (const m of ['Alpha', 'Beta']) await setup(page).getByRole('checkbox', { name: new RegExp(`^${m}`) }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'Alpha vs Beta', exact: true });
  await result.getByRole('tablist', { name: 'Comparison' }).getByRole('tab', { name: 'Report' }).click();
  await result.getByRole('button', { name: 'Freeze comparison' }).click();
  await result.getByRole('button', { name: 'Download reproducibility bundle' }).click();

  const sheet = page.getByRole('dialog', { name: 'Reproducibility bundle' });
  await expect(sheet.getByRole('alert')).toContainText(/look like .*dates/);
  // Nothing is built, and there is no Download, until the names are cleared.
  await expect(sheet.getByRole('button', { name: 'Download' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Continue with pseudonyms' }).click();
  const download = page.waitForEvent('download');
  await sheet.getByRole('button', { name: 'Download' }).click();
  const files = unzipBytes(readFileSync(await (await download).path()));
  expect(files.size).toBeGreaterThan(5);
  for (const [name, data] of files) {
    for (const phi of ['DOE', 'JANE', '19650412', '1234567']) expect(data.toString('utf8'), `${name} carries ${phi}`).not.toContain(phi);
  }
  expect(files.get('records.json')!.toString('utf8')).toMatch(/"caseId": "case-[0-9a-f]{16}"/);
});
