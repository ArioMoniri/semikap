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
  await drift.getByTestId('embedding-reference-folder').setInputFiles(imageFolder('central', ['central_'], 3));
  await drift.getByTestId('embedding-current-folder').setInputFiles(imageFolder('edges', ['left_', 'upper_'], 2));
  await drift.getByLabel('Permutations').fill('200');
  await drift.getByTestId('embedding-drift-run').click();

  const result = drift.getByTestId('embedding-drift-result');
  await expect(result).toContainText('MMD²');
  await expect(result).toContainText('200 permutations');
  await expect(result).toContainText(/AUC \d\.\d{3}/);
  await expect(result.getByRole('img', { name: /PC2/ })).toBeVisible();

  // The alarms join the other drift alarms, in their own layer.
  const layer = panel.getByTestId('monitoring-alarms-embedding');
  await expect(layer).toContainText(/Embedding \(image distribution\): [1-9]\d* alarms?/);
  await expect(layer).toContainText('MMD');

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
