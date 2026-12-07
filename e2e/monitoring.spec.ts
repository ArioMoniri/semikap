import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const SAMPLE = 'examples/monitoring/sample.ndjson';

test('monitoring panel imports records and shows concordance, drift, subgroups and checklist', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');

  const panel = page.getByTestId('monitoring-panel');
  if (!(await panel.isVisible())) {
    await page.getByRole('button', { name: /^Benchmark/ }).click();
  }
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Import monitoring records');

  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles(SAMPLE);
  await expect(panel).toContainText('200 exams');

  // Concordance summary against the radiologist read (values from the unit tests).
  const summary = panel.getByTestId('monitoring-summary');
  await expect(summary).toContainText('0.801');
  await expect(summary).toContainText('0.738');

  // Time series chart and period table.
  await expect(panel.getByRole('img', { name: /Agreement vs month/ })).toBeVisible();
  await expect(panel.getByTestId('monitoring-periods')).toContainText('2024-05');
  // x/n of the selected metric, not just the number of pairs.
  await expect(panel.getByTestId('monitoring-periods').getByRole('row', { name: /^2024-01/ })).toContainText(/\d+\/\d+/);

  // Drift alarms, grouped by layer: the software update and the per-scanner rate alarm.
  const alarms = panel.getByTestId('monitoring-alarms');
  await expect(alarms.getByTestId('monitoring-alarms-input')).toContainText('revo_ct_23');
  await expect(alarms.getByTestId('monitoring-alarms-output')).toContainText('Revolution CT');
  await expect(alarms.getByTestId('monitoring-alarms-performance')).toContainText(/\d+ alarms?, \d+ warnings?/);

  // Subgroups: NPA by scanner model flags the updated scanner.
  await panel.getByLabel('Subgroup field').selectOption('scannerModel');
  await panel.getByLabel('Subgroup metric').selectOption('npa');
  const sub = panel.getByTestId('monitoring-subgroups');
  await expect(sub.getByRole('row', { name: /Revolution CT/ })).toContainText('CI below overall');

  // Checklist JSON export.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Export checklist (JSON)' }).click(),
  ]);
  const path = await download.path();
  const json = JSON.parse(readFileSync(path!, 'utf8'));
  expect(json.schema).toBe('tamias.checklist.v1');
  expect(json.items.length).toBeGreaterThan(30);

  // HTML report export.
  const [report] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Export HTML report' }).click(),
  ]);
  const html = readFileSync((await report.path())!, 'utf8');
  expect(html).toContain('Real-world monitoring');
  expect(html).toContain('<title>TAMIAS Monitoring Report');

  // Records CSV export.
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Export records (CSV)' }).click(),
  ]);
  const lines = readFileSync((await csv.path())!, 'utf8').split('\n');
  expect(lines[0]).toMatch(/^exam_id,patient_key,exam_datetime,/);
  expect(lines).toHaveLength(201);

  expect(errors).toEqual([]);
});

test('monitoring panel rejects a file with identifier columns and says why', async ({ page }) => {
  await page.goto('/');
  const panel = page.getByTestId('monitoring-panel');
  if (!(await panel.isVisible())) {
    await page.getByRole('button', { name: /^Benchmark/ }).click();
  }
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    name: 'bad.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('exam_id,patient_name,exam_datetime\ne000000000000001,DOE^JANE,2024-01-01\n'),
  });
  await expect(panel.getByRole('alert')).toContainText('direct identifier');
  await expect(panel).not.toContainText('200 exams');
});

test('monitoring panel pseudonymises raw accession numbers on request', async ({ page }) => {
  await page.goto('/');
  const panel = page.getByTestId('monitoring-panel');
  if (!(await panel.isVisible())) {
    await page.getByRole('button', { name: /^Benchmark/ }).click();
  }
  const csv = [
    'exam_id,patient_key,exam_datetime,ai_model_id,ai_model_version,ai_result,read_result,read_source',
    '12345678,MRN0042,2024-02-01,m,1,positive,positive,manual',
    'ACC20240001,MRN0043,2024-02-02,m,1,negative,negative,manual',
  ].join('\n');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    name: 'raw.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText('must be a pseudonymised hash');
  await alert.getByRole('button', { name: 'Pseudonymise IDs and import' }).click();
  await expect(panel).toContainText('2 exams');
  await expect(panel).toContainText("4 ids hashed with this profile's salt");
  await expect(panel).not.toContainText('12345678');

  // An empty file is reported, not silently loaded.
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    name: 'empty.ndjson',
    mimeType: 'application/x-ndjson',
    buffer: Buffer.from('\n'),
  });
  await expect(panel.getByRole('alert')).toContainText('file contains no records');
});
