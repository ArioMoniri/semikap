import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const SAMPLE = 'examples/monitoring/sample.ndjson';

/** Switch Monitor tabs in place, so the loaded records stay loaded. */
async function openTab(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Monitor' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

test('Monitor imports records and shows agreement, drift, subgroups and checklist on their tabs', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/monitor/agreement');

  const panel = page.getByTestId('monitoring-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Import exam records…' })).toBeVisible();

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

  // Drift alarms on Agreement: the agreement and output layers, with the per-scanner rate alarm.
  const alarms = panel.getByTestId('monitoring-alarms');
  await expect(alarms.getByTestId('monitoring-alarms-output')).toContainText('Revolution CT');
  await expect(alarms.getByTestId('monitoring-alarms-performance')).toContainText(/\d+ alarms?, \d+ warnings?/);
  await expect(alarms.getByTestId('monitoring-alarms-input')).toHaveCount(0);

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
  expect(lines[0]).toMatch(/^accession_number,acr_id,exam_date,/);
  expect(lines).toHaveLength(201);

  // Inputs: the software update shows in the scanner and protocol mix.
  await openTab(page, 'Inputs');
  await expect(panel.getByTestId('input-verdict')).toContainText('Scanner and protocol mix changed from');
  await expect(panel.getByRole('region', { name: 'Software version' }).getByRole('row', { name: /revo_ct_23/ })).toContainText('New');

  // Subgroups: NPA by scanner model flags the updated scanner.
  await openTab(page, 'Subgroups');
  await panel.getByLabel('Subgroup field').selectOption('modelName');
  await panel.getByLabel('Subgroup metric').selectOption('npa');
  const sub = panel.getByTestId('monitoring-subgroups');
  await expect(sub.getByRole('row', { name: /Revolution CT/ })).toContainText('CI below overall');

  expect(errors).toEqual([]);
});

test('alarms open stop-rule events that need a decision, and everything lands in a verified audit log', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await expect(panel).toBeVisible();
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles(SAMPLE);
  await expect(panel).toContainText('200 exams');

  // Each alarm of the fixture opens one stop-rule event, all waiting, listed in Alerts.
  await panel.getByRole('button', { name: /Review in Alerts/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  const stop = panel.getByTestId('monitoring-stop-rules');
  await expect(stop.getByTestId('stop-rules-count')).toHaveText(/^(\d+) firings, \1 waiting for a decision/);
  // History is grouped by rule; open the newest group to see its firings.
  const group = stop.getByTestId('stop-rule-group').first();
  await group.getByRole('button', { expanded: false }).click();
  const first = group.getByTestId('stop-rule').first();
  await expect(first).toContainText('Waiting for a decision');
  await expect(first).toContainText('ich-triage 3.1.0');

  // Record a decision; the profile is the one who decided. The form opens in place.
  await first.getByRole('button', { name: 'Record decision' }).click();
  await expect(first.getByRole('combobox')).toBeFocused();
  await first.getByRole('combobox').selectOption('pause');
  const record = first.getByRole('button', { name: 'Record decision' });
  await expect(record).toBeDisabled();
  await expect(first).toContainText("Don't type patient names or IDs.");
  // A reason that looks like it names a patient is held back until confirmed or edited.
  await first.getByRole('textbox').fill('Checked with Smith, John, MRN 1234567.');
  await record.click();
  await expect(first.getByRole('alert')).toContainText('looks like it contains record numbers, names');
  await expect(first.getByRole('button', { name: 'Record anyway' })).toBeVisible();
  await expect(first).toContainText('Waiting for a decision');
  await first.getByRole('textbox').fill('Positive rate rose on one scanner; paused while 20 cases are reviewed.');
  await expect(first.getByRole('button', { name: 'Record anyway' })).toHaveCount(0);
  await record.click();
  await expect(first).toContainText(/Pause the model by .+: Positive rate rose on one scanner/);
  // Focus goes back to the row's button, which now offers to change the decision.
  await expect(first.getByRole('button', { name: 'Change decision' })).toBeFocused();
  const total = Number((await stop.getByTestId('stop-rules-count').textContent())!.match(/^(\d+)/)![1]);
  await expect(stop.getByTestId('stop-rules-count')).toHaveText(`${total} firings, ${total - 1} waiting for a decision. The decision, its reason and who decided go into the audit log.`);

  // A limit change (under Agreement › Options) is logged; the chain stays intact and the head is shown.
  const audit = panel.getByTestId('monitoring-audit');
  // The audit log sits collapsed; its status stays in view.
  await audit.getByRole('button', { name: 'Export and verify' }).click();
  const status = audit.getByTestId('audit-status');
  await expect(status).toContainText('hash chain intact');
  const before = (await status.textContent())!;
  await openTab(page, 'Agreement');
  await panel.getByRole('button', { name: /^Options/ }).click();
  await panel.getByLabel('Alarm limit: Running-total limit (CUSUM h)').fill('5');
  await expect(panel.getByRole('button', { name: /^Options/ })).toContainText('running-total limit 5');
  await openTab(page, 'Alerts');
  await expect(status).not.toHaveText(before);
  await expect(status).toContainText('hash chain intact');
  const head = audit.getByTestId('audit-head-hash');
  await expect(head).toHaveText(/^[0-9a-f]{64}$/);

  // The head checks out against itself (the checks sit behind a disclosure).
  await audit.getByText('Check a recorded head or an exported log').click();
  const recorded = (await head.textContent())!;
  await audit.getByLabel('Recorded head hash').fill(recorded);
  await audit.getByRole('button', { name: 'Check' }).click();
  await expect(audit.getByTestId('audit-anchor-result')).toContainText('the log up to it is unchanged');

  // The HTML report lists the stop rules and prints a head hash.
  await openTab(page, 'Agreement');
  const [report] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Export HTML report' }).click()]);
  await openTab(page, 'Alerts');
  const html = readFileSync((await report.path())!, 'utf8');
  expect(html).toContain('Stop-rule decisions');
  expect(html).toContain('Positive rate rose on one scanner');
  expect(html).toMatch(/Audit log head: record \d+, SHA-256 <code>[0-9a-f]{64}<\/code>/);

  // The audit export carries the head hash and every kind of event, including its own export.
  const [file] = await Promise.all([page.waitForEvent('download'), audit.getByRole('button', { name: 'Export audit log' }).click()]);
  const lines = readFileSync((await file.path())!, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
  const [header, ...records] = lines;
  expect(header.schema).toBe('tamias.audit.v1');
  expect(header.records).toBe(records.length);
  expect(header.head.hash).toBe(records[records.length - 1].hash);
  const kinds = new Set(records.map((r: { kind: string }) => r.kind));
  for (const k of ['records.import', 'alarm.raised', 'alarm.acknowledged', 'settings.change', 'export']) expect(kinds).toContain(k);
  expect(records[records.length - 1].data.what).toBe('audit-log');
  await expect(head).toHaveText(header.head.hash);

  // The exported file verifies; an edited copy names the first broken record.
  const exported = readFileSync((await file.path())!, 'utf8');
  const verify = audit.getByTestId('audit-file-input');
  await verify.setInputFiles({ name: 'audit.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from(exported) });
  await expect(audit.getByTestId('audit-file-result')).toContainText(`audit.ndjson: The file is internally consistent: ${records.length} records, hash chain intact`);
  await expect(audit.getByTestId('audit-file-result')).toContainText('Compare its hash (below) with a head hash you recorded elsewhere');
  await expect(audit.getByTestId('audit-file-head-hash')).toHaveText(header.head.hash);
  const tampered = exported.trimEnd().split('\n');
  tampered[2] = tampered[2]!.replace('"actor":"', '"actor":"X');
  await verify.setInputFiles({ name: 'edited.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from(tampered.join('\n')) });
  await expect(audit.getByTestId('audit-file-result')).toContainText('edited.ndjson: Broken at record 2: it was changed after it was written');

  expect(errors).toEqual([]);
});

test('monitoring panel rejects a file with identifier columns and says why', async ({ page }) => {
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    name: 'bad.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('accession_number,patient_name,exam_date\ne000000000000001,DOE^JANE,2024-01-01\n'),
  });
  await expect(panel.getByRole('alert')).toContainText('direct identifier');
  await expect(panel).not.toContainText('200 exams');
});

test('monitoring panel pseudonymises raw accession numbers on request', async ({ page }) => {
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  const csv = [
    'accession_number,acr_id,exam_date,ai_model,ai_sw_version,ai_result,read_result,read_source',
    '12345678,MRN0042,2024-02-01,m,1,positive,positive,manual',
    'ACC20240001,MRN0043,2024-02-02,m,1,negative,negative,manual',
  ].join('\n');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    // File names can carry identifiers; this one must not reach the audit log.
    name: 'MRN123_ICH.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText('must be a pseudonymised hash');
  await alert.getByRole('button', { name: 'Pseudonymise IDs and import' }).click();
  await expect(panel).toContainText('2 exams');
  await expect(panel).toContainText("4 ids hashed with this profile's salt");
  await expect(panel).not.toContainText('12345678');

  // The import is logged as "CSV import" with the file's hash; Forget logs no name either.
  // Forget asks first, in a dialog of the app (#234); cancelling keeps the records.
  const forget = panel.getByRole('button', { name: 'Forget records' });
  const question = page.getByRole('alertdialog', { name: 'Forget 2 records on this device?' });
  await forget.click();
  await expect(question).toBeVisible();
  await expect(question).toContainText('The audit log keeps a record that they were removed');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  await expect(panel).toContainText('2 exams');
  await forget.click();
  await question.getByRole('button', { name: 'Forget records' }).click();
  await expect(forget).toHaveCount(0);
  await openTab(page, 'Alerts');
  const audit = panel.getByTestId('monitoring-audit');
  // The audit log sits collapsed; its status stays in view.
  await audit.getByRole('button', { name: 'Export and verify' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), audit.getByRole('button', { name: 'Export audit log' }).click()]);
  const log = readFileSync((await file.path())!, 'utf8');
  expect(log).not.toContain('MRN123');
  const records = log.trimEnd().split('\n').slice(1).map((l) => JSON.parse(l));
  const imported = records.find((r: { kind: string }) => r.kind === 'records.import');
  expect(imported.data.source).toBe('CSV import');
  expect(imported.data.fileSha256).toBe(createHash('sha256').update(csv).digest('hex'));
  expect(records.some((r: { kind: string }) => r.kind === 'records.clear')).toBe(true);

  // An empty file is reported, not silently loaded.
  await openTab(page, 'Agreement');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    name: 'empty.ndjson',
    mimeType: 'application/x-ndjson',
    buffer: Buffer.from('\n'),
  });
  await expect(panel.getByRole('alert')).toContainText('file contains no records');
});

test('Assess-AI reports, exports and import of an Assess-AI AI Results CSV', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await expect(panel).toBeVisible();
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles(SAMPLE);
  await expect(panel).toContainText('200 exams');

  // Accrual and completeness.
  const accrual = panel.getByTestId('monitoring-accrual');
  await expect(accrual).toContainText('200 accessions');
  await expect(accrual).toContainText('AI results 200');

  // Concordance by use case and algorithm, by month, with intervals.
  const conc = panel.getByTestId('monitoring-concordance');
  await expect(conc.getByLabel('Use case and algorithm')).toContainText('ICH');
  await expect(conc.getByRole('row', { name: /^2024-01/ })).toContainText(/%\s\(\d/);

  // Discordant cases download with the DART column names.
  const cases = panel.getByTestId('monitoring-cases');
  const [casesFile] = await Promise.all([page.waitForEvent('download'), cases.getByRole('button', { name: 'Download cases (CSV)' }).click()]);
  const caseLines = readFileSync((await casesFile.path())!, 'utf8').split('\n');
  expect(caseLines[0]).toMatch(/^Accession #,Patient Id,Physician Id,Study Date,Scanner Manufacturer,/);
  expect(caseLines.slice(1).every((l) => l.includes(',Discordant,'))).toBe(true);

  // Assess-AI AI Results CSV: the specification's columns, one row per record, gaps listed first.
  const exp = panel.getByTestId('monitoring-assess-ai-export');
  await expect(exp.getByTestId('assess-ai-gaps')).toContainText('Manufacturer');
  const [aiCsv] = await Promise.all([page.waitForEvent('download'), exp.getByRole('button', { name: 'Export AI Results CSV (Assess-AI)' }).click()]);
  const lines = readFileSync((await aiCsv.path())!, 'utf8').split('\n');
  expect(lines[0]).toBe(
    'Patient Identifier,Accession Number,Study Date,Result Indicator,AI Result,Manufacturer,Model,Software Version,Platform,Inference Date,Age,Sex,Race,Ethnicity,Exam Name,Modality,Body Part Examined,Contrast Indication',
  );
  expect(lines).toHaveLength(201);

  // An Assess-AI file with raw ids is refused, then pseudonymised and read.
  const raw = [
    lines[0],
    'PID-123-ABC,AN123456,20240624,ICH,Present,Company B,ICH Triage,3.1.0,PlatformXYZ,20240624,67,F,2106-3,N,CT HEAD,CT,HEAD,no',
    'PID-124-ABC,AN123457,20240625,ICH,Absent,Company B,ICH Triage,3.1.0,PlatformXYZ,20240625,45,M,,,CT HEAD,CT,HEAD,no',
  ].join('\n');
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({ name: 'assess-ai.csv', mimeType: 'text/csv', buffer: Buffer.from(raw) });
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText('Accession Number: must be a pseudonymised hash');
  await alert.getByRole('button', { name: 'Pseudonymise IDs and import' }).click();
  await expect(panel).toContainText('2 exams');
  await expect(panel).not.toContainText('AN123456');

  expect(errors).toEqual([]);
});
