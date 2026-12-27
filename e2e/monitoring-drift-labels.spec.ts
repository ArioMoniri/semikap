import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Monitoring: embedding drift with the toy encoder in examples/foundation, and
 * labels from report text used as the read. Everything runs on this device.
 */

const SAMPLE = 'examples/monitoring/sample.ndjson';
const FX = 'examples/foundation';

async function openMonitoring(page: Page) {
  // Change the hash in place so the foundation models loaded earlier stay loaded.
  await page.evaluate(() => {
    window.location.hash = '#/monitor/agreement';
  });
  const panel = page.getByTestId('monitoring-panel');
  await expect(panel).toBeVisible();
  return panel;
}

/** Switch Monitor tabs in place: records, image sets and results stay. */
async function openTab(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Monitor' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/** A folder holding `copies` copies of each image whose name starts with one of `prefixes`. */
function imageFolder(name: string, prefixes: string[], copies: number): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'tamias-e2e-')), name);
  mkdirSync(dir);
  const files = readdirSync(join(FX, 'images')).filter((f) => f.endsWith('.png') && prefixes.some((p) => f.startsWith(p)));
  for (const f of files) for (let c = 0; c < copies; c++) copyFileSync(join(FX, 'images', f), join(dir, `${c}_${f}`));
  return dir;
}

test('embedding drift: two image folders, alarms with the other drift alarms, saved reference set', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Add the toy encoder through the Add model sheet in Review; it is loaded at once.
  await page.goto('/#/review/radiology/run');
  await page.getByTestId('radiology-run-picker').getByTestId('run-add-model').click();
  const sheet = page.getByRole('dialog', { name: 'Add a model' });
  await sheet.getByTestId('model-files').setInputFiles([join(FX, 'toy_encoder.json'), join(FX, 'toy_encoder.onnx')]);
  await expect(sheet.getByTestId('add-model-save')).toHaveText('Add to Library', { timeout: 30_000 });
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden({ timeout: 30_000 });
  await expect(page.getByTestId('radiology-run-picker').getByTestId('run-picker-model').first()).toContainText('Toy encoder A');

  const panel = await openMonitoring(page);
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles(SAMPLE);
  await expect(panel).toContainText('200 exams');

  await openTab(page, 'Inputs');
  const drift = panel.getByTestId('monitoring-embedding-drift');
  await expect(drift.getByLabel('Image encoder')).toContainText('Toy encoder A');
  await drift.getByTestId('embedding-reference-folder').setInputFiles(imageFolder('central', ['lung_'], 3));
  await drift.getByTestId('embedding-current-folder').setInputFiles(imageFolder('edges', ['bone_', 'colon_'], 2));
  await expect(drift.getByTestId('embedding-expected')).toContainText(/^Expected time: .*56 images to embed/);
  await drift.getByRole('button', { name: /^Options/ }).click();
  await drift.getByLabel('Permutations').fill('200');
  await drift.getByTestId('embedding-drift-run').click();

  const result = drift.getByTestId('embedding-drift-result');
  await expect(result).toContainText('MMD²');
  await expect(result).toContainText('200 permutations');
  await expect(result.locator('p').filter({ hasText: 'How well a classifier' })).toContainText(/: \d\.\d{3} \(\d\.\d{3}–\d\.\d{3}, 95% range\)$/);
  await expect(result.getByRole('img', { name: /PC2/ })).toBeVisible();

  // The result leads with one sentence; the statistics wait under Details.
  await expect(result.getByTestId('image-verdict')).toHaveText('The current images look different from the reference set.');
  await expect(result.getByTestId('embedding-details')).not.toHaveAttribute('open', '');
  await expect(drift.getByTestId('image-runs')).toContainText('Earlier image checks (1)');

  // Each embedding alarm opens a stop-rule event that waits for a decision and names the encoder.
  await openTab(page, 'Alerts');
  const embRule = panel.getByTestId('monitoring-stop-rules').getByTestId('stop-rule').filter({ hasText: 'Image check' }).first();
  await expect(embRule).toContainText('Waiting for a decision');
  await expect(embRule).toContainText(/computed with \S.* \d\S*/);

  // The HTML report includes the embedding drift section.
  await openTab(page, 'Agreement');
  const [report] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Export HTML report' }).click()]);
  const html = readFileSync((await report.path())!, 'utf8');
  expect(html).toContain('Embedding drift');
  // Sets are named "Reference" and "Current", never after the picked folders.
  expect(html).toContain('Reference');
  expect(html).not.toContain('central');
  expect(html).not.toContain('edges');

  // Save the reference set under a name the user types, and pick it again from the profile.
  // The run above survived the tab switches.
  await openTab(page, 'Inputs');
  await expect(drift.getByTestId('embedding-drift-result')).toContainText('MMD²');
  await drift.getByLabel('Reference set: name').fill('Baseline Q3');
  await drift.getByRole('button', { name: 'Save reference set' }).click();
  await expect(drift).toContainText('Saved "Baseline Q3"');
  await drift.getByTestId('embedding-reference').getByLabel(/Saved set/).check();
  await expect(drift.getByLabel('Reference set: saved set')).toContainText('Baseline Q3');
  await expect(drift.getByLabel('Reference set: saved set')).not.toContainText('central');
  await drift.getByLabel('Reference set: saved set').selectOption({ index: 1 });
  await drift.getByTestId('embedding-drift-run').click();
  await expect(drift.getByTestId('embedding-drift-result')).toContainText('Current (');
  await expect(drift.getByTestId('embedding-drift-result')).toContainText('against Baseline Q3');

  // The audit log has each run, with the encoder but no set names, and the stop-rule events.
  await openTab(page, 'Alerts');
  await panel.getByTestId('monitoring-audit').getByRole('button', { name: 'Export and verify' }).click();
  const [auditFile] = await Promise.all([page.waitForEvent('download'), panel.getByTestId('monitoring-audit').getByRole('button', { name: 'Export audit log' }).click()]);
  const auditText = readFileSync((await auditFile.path())!, 'utf8');
  const auditRecords = auditText.trimEnd().split('\n').slice(1).map((l) => JSON.parse(l) as { kind: string; data: Record<string, unknown> });
  const runs = auditRecords.filter((r) => r.kind === 'embedding-drift.run');
  expect(runs).toHaveLength(2);
  expect(runs[0]!.data.encoder).toMatchObject({ model: expect.any(String), swVersion: expect.any(String) });
  expect(auditRecords.some((r) => r.kind === 'alarm.raised' && (r.data.trigger as { layer: string }).layer === 'embedding')).toBe(true);
  for (const name of ['central', 'edges']) expect(auditText).not.toContain(name);

  expect(errors).toEqual([]);
});

test('labels from reports: review, override, export and use as the read', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  const panel = await openMonitoring(page);
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles(SAMPLE);
  await expect(panel).toContainText('200 exams');

  const ids = readFileSync(SAMPLE, 'utf8')
    .trim()
    .split('\n')
    .slice(0, 3)
    .map((l) => (JSON.parse(l) as { accessionNumber: string }).accessionNumber);
  const csv = [
    'accession_number,report',
    `${ids[0]},"FINDINGS: Hyperdense collection over the left convexity.\nIMPRESSION: Acute subdural hemorrhage."`,
    `${ids[1]},"IMPRESSION: No evidence of intracranial hemorrhage."`,
    `${ids[2]},"IMPRESSION: Hemorrhage cannot be excluded."`,
    'not-an-exam,"IMPRESSION: Normal."',
  ].join('\n');
  const file = join(mkdtempSync(join(tmpdir(), 'tamias-e2e-')), 'reports.csv');
  writeFileSync(file, csv);

  const labels = panel.getByTestId('report-labels');
  await labels.getByLabel('Import reports (CSV with an id and a report column)').setInputFiles(file);
  await expect(labels).toContainText('4 reports added');
  await labels.getByLabel('Finding to review').selectOption('hemorrhage');

  const table = labels.getByTestId('report-labels-table');
  await expect(table.getByLabel(`Label for ${ids[0]}`)).toHaveValue('positive');
  await expect(table.getByLabel(`Label for ${ids[1]}`)).toHaveValue('negative');
  await expect(table.getByLabel(`Label for ${ids[2]}`)).toHaveValue('uncertain');
  // The finding and the trigger are marked in the evidence sentence; the impression decides.
  const row1 = table.getByRole('row', { name: new RegExp(ids[1]!) });
  await expect(row1.locator('mark[title="finding"]')).toHaveText('hemorrhage');
  await expect(row1.locator('mark[title="negation trigger"]')).toHaveText('No evidence of');
  await expect(table.getByRole('row', { name: new RegExp(ids[0]!) })).toContainText('IMPRESSION');

  // Override the uncertain label: it becomes confirmed, the rules' label is kept.
  await table.getByLabel(`Label for ${ids[2]}`).selectOption('positive');
  await expect(table.getByRole('row', { name: new RegExp(ids[2]!) })).toContainText('confirmed');
  await expect(table.getByRole('row', { name: new RegExp(ids[2]!) })).toContainText('rules: uncertain');

  const [dl] = await Promise.all([page.waitForEvent('download'), labels.getByRole('button', { name: 'Export labels (CSV)' }).click()]);
  const out = readFileSync((await dl.path())!, 'utf8');
  expect(out).toContain(`${ids[2]},hemorrhage,positive,confirmed,uncertain`);
  expect(out).toContain(`${ids[1]},hemorrhage,negative,extracted,negative`);
  expect(out).not.toContain('Hyperdense collection');

  await labels.getByRole('button', { name: 'Use as the read in monitoring records' }).click();
  await expect(labels).toContainText('the read of 3 exams now comes from the report labels');
  await expect(labels).toContainText('1 report matched no exam');

  const [rec] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Export records (CSV)' }).click()]);
  const records = readFileSync((await rec.path())!, 'utf8');
  const line = records.split('\n').find((l) => l.startsWith(ids[2]!))!;
  expect(line).toContain('manual');
  expect(line).toContain('tamias-report-rules/2');

  expect(errors).toEqual([]);
});

test('Inputs: verdict first, a share table per field, a chart with the reference period; the range changes the chart only', async ({ page }) => {
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles(SAMPLE);
  await expect(panel).toContainText('200 exams');
  await openTab(page, 'Inputs');

  const verdict = panel.getByTestId('input-verdict');
  await expect(verdict).toHaveText(/^Scanner and protocol mix changed from \d{1,2} \w+ 2024: 2 new values/);
  const sw = panel.getByRole('region', { name: 'Software version' });
  await expect(sw.getByRole('columnheader')).toHaveText(['Value', 'Reference period', 'Since', 'Change']);
  await expect(sw.getByRole('row', { name: /revo_ct_23/ })).toContainText('New');
  await expect(sw.getByTestId('chart-reference')).toHaveText(/^Reference: \d{1,2} Jan to \d{1,2} \w{3} 2024, \d+ exams \(shaded\)\.$/);
  await expect(sw.getByTestId('chart-band')).toHaveCount(1);
  // The statistic sits under "How we decided", each name explained.
  await sw.getByText('How we decided').click();
  await expect(sw.getByRole('button', { name: 'Mix test (chi-square)' })).toBeVisible();
  await expect(sw.getByRole('button', { name: 'Holm' })).toBeVisible();
  // Fields with nothing to report fold away.
  await expect(panel.getByTestId('input-fields-unchanged')).toContainText(/^\d+ fields unchanged: /);
  await expect(panel.getByTestId('input-range-note')).toContainText('The range changes the charts only: 200 shown.');
  // The numbers behind a chart, for screen readers and copying, fold away under it.
  await expect(sw.getByTestId('chart-values')).not.toHaveAttribute('open', '');
  await sw.getByTestId('chart-values').getByText('Values by period').click();
  await expect(sw.getByTestId('chart-values').getByRole('table')).toContainText('revo_ct_23');

  // 30 days: the chart shows fewer exams, in weeks; the verdict and the table do not move.
  const before = await verdict.textContent();
  const rows = await sw.getByTestId('share-table').getByRole('row').allTextContents();
  const ticks = await sw.getByRole('img').first().textContent();
  const range = panel.getByRole('group', { name: 'Charts show' });
  await range.getByRole('button', { name: '30 days' }).click();
  await expect(range.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByTestId('input-range-note')).not.toContainText(': 200 shown.');
  await expect(sw.getByRole('img').first()).not.toHaveText(ticks ?? '');
  await expect(sw.getByRole('img').first()).toContainText('-W');
  await expect(verdict).toHaveText(before ?? '');
  expect(await sw.getByTestId('share-table').getByRole('row').allTextContents()).toEqual(rows);

  // Remembered for this profile.
  await page.reload();
  await openTab(page, 'Inputs');
  await expect(panel.getByRole('group', { name: 'Charts show' }).getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
});

test('Inputs: "Use the example encoder and images" runs offline and leaves Alerts and the audit log as they were', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith('http://127.0.0.1') && !r.url().startsWith('http://localhost') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) requests.push(r.url());
  });
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles(SAMPLE);
  await expect(panel).toContainText('200 exams');

  // Alerts and the audit log before the example.
  await openTab(page, 'Alerts');
  const auditStatus = panel.getByTestId('audit-status');
  await expect(auditStatus).toContainText('hash chain intact');
  // The import's own alarms are written after it: wait until the log stops growing.
  const settled = async () => {
    const a = await auditStatus.textContent();
    await page.waitForTimeout(1500);
    return a === (await auditStatus.textContent());
  };
  await expect.poll(settled, { timeout: 20_000 }).toBe(true);
  const auditBefore = await auditStatus.textContent();
  const firingsBefore = await panel.getByTestId('stop-rules-count').textContent();

  await openTab(page, 'Inputs');
  const drift = panel.getByTestId('monitoring-embedding-drift');
  await expect(drift.getByText('Load an image encoder to compare images')).toBeVisible();
  await drift.getByRole('button', { name: 'Use the example encoder and images' }).click();
  const result = drift.getByTestId('embedding-drift-result');
  await expect(result.getByTestId('image-verdict')).toBeVisible({ timeout: 60_000 });
  await expect(drift.getByTestId('embedding-example-note')).toContainText('8 and 16 real image patches, each repeated to reach the 20-image minimum');
  await expect(drift.getByTestId('embedding-example-note')).toContainText('not saved to the audit log');
  // The example is not a check of real images: nothing to save, nothing listed.
  await expect(drift.getByRole('button', { name: /^Save (reference|current) set$/ })).toHaveCount(0);
  await expect(drift.getByTestId('image-runs')).toHaveCount(0);
  // The next run states its expected time first, measured on this computer.
  await expect(drift.getByTestId('embedding-expected')).toContainText(/^Expected time: .*56 images to embed\)\.$/);

  // Alerts and the audit log are unchanged.
  await openTab(page, 'Alerts');
  await expect(auditStatus).toHaveText(auditBefore ?? '');
  await expect(panel.getByTestId('stop-rules-count')).toHaveText(firingsBefore ?? '');
  await expect(panel.getByTestId('monitoring-stop-rules').getByTestId('stop-rule-group').filter({ hasText: 'Image check' })).toHaveCount(0);
  await panel.getByTestId('monitoring-audit').getByRole('button', { name: 'Export and verify' }).click();
  const [auditFile] = await Promise.all([page.waitForEvent('download'), panel.getByTestId('monitoring-audit').getByRole('button', { name: 'Export audit log' }).click()]);
  const auditRecords = readFileSync((await auditFile.path())!, 'utf8').trimEnd().split('\n').slice(1).map((l) => JSON.parse(l) as { kind: string; data: Record<string, unknown> });
  expect(auditRecords.filter((r) => r.kind === 'embedding-drift.run')).toEqual([]);
  expect(auditRecords.some((r) => r.kind === 'alarm.raised' && (r.data.trigger as { layer: string }).layer === 'embedding')).toBe(false);

  // Changing a set ends the example: its note goes with it.
  await openTab(page, 'Inputs');
  await drift.getByTestId('embedding-reference-folder').setInputFiles(imageFolder('central-only', ['lung_'], 3));
  await expect(drift.getByTestId('embedding-example-note')).toHaveCount(0);
  expect(requests).toEqual([]);
});
