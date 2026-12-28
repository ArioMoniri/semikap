import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Monitor (UX spec §3.4, PR 8; Alerts from PR 15): its own workspace after
 * Benchmark, old Benchmark links redirect, no forms before there is data,
 * stop rules created from a sheet, firings decided with the identifier scan
 * and written to the verified audit log, and a warning dot on the rail while
 * a firing waits for a decision.
 */

const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const panel = (page: Page) => page.getByTestId('monitoring-panel');

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

/** Switch Monitor tabs in place, so the loaded records stay loaded. */
async function openTab(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Monitor' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/** Press Tab until `target` has focus (keyboard only). */
async function tabTo(page: Page, target: Locator, max = 30) {
  for (let i = 0; i < max && !(await target.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
}

/** History groups that still have a firing waiting for a decision. */
const waitingGroups = (page: Page) =>
  page
    .getByTestId('monitoring-stop-rules')
    .getByTestId('stop-rule-group')
    .filter({ has: page.getByRole('button', { name: /^(Decide all \d+|Record decision)$/ }) });

/** The audit log sits collapsed at the bottom of Alerts: open its details (export, head, checks). */
async function openAudit(page: Page): Promise<Locator> {
  const audit = page.getByTestId('monitoring-audit');
  const toggle = audit.getByRole('button', { name: 'Export and verify' });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return audit;
}

/** Read the exported audit log's records. */
function auditRecords(text: string) {
  return text
    .trimEnd()
    .split('\n')
    .slice(1)
    .map((l) => JSON.parse(l) as { kind: string; data: Record<string, unknown> });
}

test('old Benchmark links land on the matching Monitor tab', async ({ page }) => {
  const errors = watchErrors(page);
  for (const [from, to, heading] of [
    ['#/benchmark/monitoring', /#\/monitor\/agreement$/, 'Agreement'],
    ['#/benchmark/drift', /#\/monitor\/inputs$/, 'Inputs'],
    ['#/benchmark/stop-rules', /#\/monitor\/alerts$/, 'Alerts'],
    ['#/monitor/alarms', /#\/monitor\/alerts$/, 'Alerts'],
    ['#/monitor/drift', /#\/monitor\/inputs$/, 'Inputs'],
    // Top-level short forms go to their tab, not to the last tab used.
    ['#/monitoring', /#\/monitor\/agreement$/, 'Agreement'],
    ['#/drift', /#\/monitor\/inputs$/, 'Inputs'],
  ] as const) {
    await page.goto(`/${from}`);
    await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page).toHaveURL(to);
  }
  // Evaluate (was Benchmark) no longer lists Monitoring.
  await page.goto('/#/evaluate/score');
  const nav = page.getByRole('navigation', { name: 'Evaluate' });
  await expect(nav.getByRole('button').first()).toBeVisible();
  await expect(nav.getByRole('button', { name: /^Monitoring/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Monitor sits after Evaluate on the rail, opens with Alt+Shift+5 and from the palette', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/radiology');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  const names = await rail(page).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim()));
  expect(names.slice(0, 5)).toEqual(['Home', 'Review', 'Evaluate', 'Monitor', 'Library']);
  await expect(rail(page).getByRole('button', { name: 'Monitor', exact: true })).toHaveAttribute('aria-keyshortcuts', 'Alt+Shift+5');

  await page.keyboard.press('Alt+Shift+5');
  await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
  await expect(page.locator('main[data-view="monitor"]')).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  // 1 to 4 are unchanged.
  await page.keyboard.press('Alt+Shift+4');
  await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
  await page.keyboard.press('Alt+Shift+3');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();

  // The palette goes to any Monitor tab.
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const field = palette.getByRole('combobox', { name: 'Search or run a command' });
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
    await expect(field).toBeFocused({ timeout: 1000 });
  }).toPass();
  await field.fill('monitor alerts');
  const alerts = palette.getByRole('option').filter({ hasText: 'Stop rules and decisions' });
  await expect(alerts).toHaveCount(1);
  await alerts.click();
  await expect(page).toHaveURL(/#\/monitor\/alerts$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();

  // The Keyboard shortcuts dialog (Settings › Keyboard) lists the shortcut.
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Keyboard' }).click();
  await page.getByRole('button', { name: 'Show shortcuts' }).click();
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(shortcuts.getByRole('row', { name: /Alt.*Shift.*5.*Monitor/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('with no records, Monitor shows an empty state and no forms', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/overview');
  for (const tab of ['Overview', 'Agreement', 'Inputs', 'Subgroups']) {
    await openTab(page, tab);
    await expect(panel(page).getByRole('button', { name: 'Use the sample records' })).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Download a template' })).toBeVisible();
    // No configuration before there is data (§5): no fields, no selects, no option rows.
    await expect(panel(page).locator('select:visible, textarea:visible, input:not([type=file]):visible')).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: /^Options/ })).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('example records fill Overview and the Agreement charts', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/overview');
  await panel(page).getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel(page)).toContainText('200 exams');

  // Overview: one row per model, its status and the latest 30 days of data.
  const row = page.getByTestId('monitor-overview-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('ich-triage');
  await expect(row.getByTestId('monitor-status')).toHaveText('Alert');
  await expect(row).toContainText('Latest 30 days of data');
  // Agreement as the Agreement tab shows it: a fraction with its 95% CI, then x of n.
  await expect(row.getByTestId('monitor-agreement')).toHaveText(/^0\.\d{3} \(0\.\d{3}–0\.\d{3}\), \d+ of \d+ exams$/);
  // #263: sensitivity and specificity against the read lead, each with its CI and n; overall agreement is second.
  await expect(row.getByTestId('monitor-ppa')).toHaveText(/^0\.\d{3} \(0\.\d{3}–0\.\d{3}\), \d+ of \d+ read-positive exams$/);
  await expect(row.getByTestId('monitor-npa')).toHaveText(/^0\.\d{3} \(0\.\d{3}–0\.\d{3}\), \d+ of \d+ read-negative exams$/);
  const terms = await row.locator('dt').allInnerTexts();
  expect(terms.indexOf('Sensitivity vs read (PPA, 95% CI)')).toBeLessThan(terms.indexOf('Overall agreement (95% CI)'));
  expect(terms.indexOf('Specificity vs read (NPA, 95% CI)')).toBeLessThan(terms.indexOf('Overall agreement (95% CI)'));
  await expect(row.getByTestId('monitor-failed')).toHaveText('none');

  // Agreement: the chart, with its one-line description, and the options collapsed with their defaults written out.
  await openTab(page, 'Agreement');
  await expect(panel(page).getByRole('img', { name: /Agreement vs month/ })).toBeVisible();
  await expect(panel(page)).toContainText('Agreement per month; the dashed lines are its 95% CI (Wilson).');
  const options = panel(page).getByRole('button', { name: /^Options/ });
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await expect(options).toContainText('compared with the radiologist read');
  await expect(panel(page).getByLabel('Alarm limit: Running-total limit (CUSUM h)')).toHaveCount(0);

  // Subgroups: the forest chart has its description too.
  await openTab(page, 'Subgroups');
  await expect(panel(page)).toContainText("Each row's estimate with its 95% CI; the grey line is the overall value.");
  expect(errors).toEqual([]);
});

test('Agreement leads with PPA and NPA, warns about bias, and counts failed AI outputs as misses unless excluded', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/agreement');
  // The sample with every 20th AI output marked failed.
  const lines = readFileSync('examples/monitoring/sample.ndjson', 'utf8').trim().split('\n');
  const failed = lines.map((l, i) => {
    if (i % 20 !== 0) return l;
    const r = JSON.parse(l);
    r.aiResult.result = 'failed';
    delete r.aiResult.score;
    return JSON.stringify(r);
  });
  await panel(page).getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    name: 'with-failures.ndjson',
    mimeType: 'application/x-ndjson',
    buffer: Buffer.from(failed.join('\n') + '\n'),
  });
  await expect(panel(page)).toContainText('200 exams');
  const summary = panel(page).getByTestId('monitoring-summary');
  const value = (name: string) => summary.getByRole('row', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }).locator('td').nth(1);

  // Default: the 10 failures count as negative calls and are not in "Excluded".
  await expect(value('Failed AI outputs')).toHaveText('10, counted as negative (a miss when the read is positive)');
  await expect(summary.getByLabel('Failed AI outputs')).toHaveValue('as-miss');
  // The sample has exams with no read or an uncertain one; those stay out either way.
  const analysed = Number((await value('Exams analysed').textContent())!.match(/^(\d+) /)![1]);
  const ppaDefault = (await value('Sensitivity vs read (PPA, 95% CI)').textContent())!;
  const rows = await summary.locator('tbody tr td:first-child').allInnerTexts();
  expect(rows.indexOf('Sensitivity vs read (PPA, 95% CI)')).toBeLessThan(rows.indexOf('Overall agreement (95% CI)'));

  // Readers saw the AI result for most of the sample: Agreement says so.
  await expect(panel(page).getByTestId('agreement-caution')).toHaveText(
    /^Readers saw the AI result before reading for \d+ of \d+ exams \(\d+%\); not recorded for \d+\. Agreement with their reads may be higher than the AI's accuracy\.$/,
  );

  // The exclude-failures view, labelled as such.
  await summary.getByLabel('Failed AI outputs').selectOption('exclude');
  await expect(summary).toContainText('Exclude-failures view: failed AI outputs are left out');
  await expect(value('Failed AI outputs')).toHaveText('10, excluded');
  await expect(value('Exams analysed')).toContainText(new RegExp(`^${analysed - 10} `));
  await expect(value('Sensitivity vs read (PPA, 95% CI)')).not.toHaveText(ppaDefault);

  // Against adjudicated truth on a subset, the caution names the subset.
  await panel(page).getByRole('button', { name: /^Options/ }).click();
  await panel(page).getByLabel('Reference').selectOption('truth');
  await expect(panel(page).getByTestId('agreement-caution')).toHaveText(/^Adjudicated truth exists for \d+ of 200 exams\. If these exams were chosen/);
  expect(errors).toEqual([]);
});

test('a stop rule made from a chip with the keyboard fires, shows on Home, and its decision verifies in the audit log', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/alerts');
  const monitorButton = rail(page).getByRole('button', { name: /^Monitor/ });
  await expect(monitorButton).toHaveAccessibleName('Monitor');
  await expect(rail(page).locator('[data-rail-dot]')).toHaveCount(0);

  // Load the example records; the built-in drift checks fire and the rail shows a dot.
  await openTab(page, 'Overview');
  await panel(page).getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel(page)).toContainText('200 exams');
  await expect(monitorButton).toHaveAccessibleName(/^Monitor, \d+ alerts waiting$/);
  await expect(rail(page).locator('[data-rail-dot]')).toHaveCount(1);
  await openTab(page, 'Alerts');
  const count = page.getByTestId('stop-rules-count');
  await expect(count).toHaveText(/^(\d+) firings, \1 waiting/);
  const before = Number((await count.textContent())!.match(/^(\d+)/)![1]);

  // Open the sheet from the keyboard; Esc closes it and gives focus back.
  const create = panel(page).getByRole('button', { name: 'Create stop rule' });
  await create.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Create stop rule' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Agreement drops below 0.85' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(create).toBeFocused();

  // Again: pick a chip, check the plain-words preview, Tab to Create rule. Focus stays in the sheet.
  await page.keyboard.press('Enter');
  await expect(sheet).toBeVisible();
  const chip = sheet.getByRole('button', { name: 'AI positive rate above 0.30' });
  await tabTo(page, chip);
  await page.keyboard.press('Space');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.getByRole('status')).toHaveText('Fires when: above 0.30 in the latest month, with at least 30 exams.');
  // What one period at the minimum can show by chance (Wilson 95% CI).
  await expect(sheet.getByTestId('rule-range')).toHaveText(
    'With 30 exams, an observed 0.30 is consistent with a true AI positive rate of 0.17 to 0.48 (95% CI).',
  );
  // The metric's latest value sits beside the threshold.
  await expect(sheet.getByTestId('rule-latest')).toHaveText(/^Latest month: 0\.\d{3} \(2024-0\d, \d+ of \d+ exams\)$/);
  await expect(sheet.getByLabel('Threshold (0 to 1)')).toHaveValue('0.3');
  await tabTo(page, sheet.getByRole('button', { name: 'Create rule' }));
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  await expect(create).toBeFocused();

  // The rule is listed in plain words and has fired once; History groups its firings under its name.
  const ruleRow = page.getByTestId('stop-rule-list').getByRole('row', { name: /above 0\.30 for 1 month/ });
  await expect(ruleRow).toContainText('Above 0.30 in the latest month');
  await expect(ruleRow).toContainText('Fired, awaiting decision');
  await expect(count).toHaveText(new RegExp(`^${before + 1} firings, ${before + 1} waiting`));
  const group = page.getByTestId('stop-rule-group').filter({ hasText: /above 0\.30 for 1 month/ });
  await expect(group).toHaveCount(1);
  // The group's toggle is named after the rule; each firing's own toggle starts with its status.
  const toggle = group.getByRole('button', { name: /^AI positive rate above 0\.30 for 1 month( \(rule removed\))?$/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(group).toContainText('1 waiting · 1 firing');
  const firing = group.getByTestId('stop-rule');
  await expect(firing).toBeHidden();
  await toggle.click();
  await expect(firing).toHaveCount(1);
  await expect(firing).toContainText('Waiting for a decision');
  // What it is based on shows without opening anything: per period, x/n.
  await expect(firing.getByTestId('firing-evidence')).toContainText(/\(\d+\/\d+, \d{4}-\d{2}\)/);

  // Home counts it and links to Monitor › Alerts.
  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  const card = page.getByRole('main', { name: 'Home' }).getByRole('region', { name: /need.? a decision/ });
  await expect(card).toContainText(`${before + 1} alerts need a decision`);
  // Each waiting rule is a row naming the rule and the model; the newest first.
  await expect(card.getByRole('listitem').first()).toContainText('AI positive rate above 0.30 for 1 month');
  await expect(card.getByRole('listitem').first()).toContainText('ich-triage');
  await card.getByRole('button', { name: 'Review in Monitor › Alerts' }).click();
  await expect(page).toHaveURL(/#\/monitor\/alerts$/);

  // Deciding goes through the identifier scan, then pauses the rule.
  await group.getByRole('button', { name: 'Record decision', exact: true }).click();
  // #263: a bought product is not retrained here; the escalation says who to tell.
  await expect(group.getByRole('combobox').locator('option')).toHaveText(['Choose…', 'Continue', 'Pause the model', 'Inform the vendor / report an incident']);
  await group.getByRole('combobox').selectOption('pause');
  await group.getByRole('textbox').fill('Called Smith, John about MRN 1234567.');
  await group.getByRole('button', { name: 'Record decision', exact: true }).click();
  await expect(group.getByRole('alert')).toContainText('looks like it contains');
  await group.getByRole('textbox').fill('Positive rate rose in June; paused while 30 cases are reread.');
  await group.getByRole('button', { name: 'Record decision', exact: true }).click();
  await expect(group).toContainText('all decided');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(firing).toContainText(/Pause the model by .+: Positive rate rose in June/);
  await expect(ruleRow).toContainText('Model paused');
  await expect(count).toHaveText(new RegExp(`^${before + 1} firings, ${before} waiting`));

  // The audit log is intact; its export verifies and names the rule, never the typed identifiers.
  const audit = await openAudit(page);
  await expect(audit.getByTestId('audit-status')).toContainText('hash chain intact');
  const [file] = await Promise.all([page.waitForEvent('download'), audit.getByRole('button', { name: 'Export audit log' }).click()]);
  const text = readFileSync((await file.path())!, 'utf8');
  expect(text).not.toContain('1234567');
  const records = auditRecords(text);
  const added = records.find((r) => r.kind === 'settings.change' && JSON.stringify(r.data).includes('stopRule.add'));
  // The rule's definition travels with the change and with its firing.
  expect(JSON.stringify(added?.data)).toContain('"definition"');
  const raised = records.find((r) => r.kind === 'alarm.raised' && String(r.data.key).startsWith('rule:metric:'));
  expect(raised).toBeTruthy();
  expect(JSON.stringify(raised?.data)).toContain('"periods"');
  expect(records.some((r) => r.kind === 'alarm.acknowledged' && r.data.decision === 'pause')).toBe(true);
  await audit.getByText('Check a recorded head or an exported log').click();
  await audit.getByTestId('audit-file-input').setInputFiles({ name: 'audit.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from(text) });
  await expect(audit.getByTestId('audit-file-result')).toContainText('The file is internally consistent');
  await expect(audit.getByTestId('audit-file-result')).toContainText('hash chain intact');

  // "Decide all N" decides every waiting firing of a rule at once: one audit record each, same reason.
  await expect(rail(page).locator('[data-rail-dot]')).toHaveCount(1);
  const expected = new Map<string, number>();
  for (let i = 0, left = await waitingGroups(page).count(); left > 0; i++, left--) {
    const next = waitingGroups(page).first();
    const button = next.getByRole('button', { name: /^(Decide all \d+|Record decision)$/ });
    const label = (await button.textContent())!.trim();
    const n = label === 'Record decision' ? 1 : Number(label.match(/\d+/)![0]);
    const reason = `Reviewed with the vendor; expected after the scanner update (${i + 1}).`;
    await button.click();
    await next.getByRole('combobox').selectOption('continue');
    await next.getByRole('textbox').fill(reason);
    await next.getByRole('button', { name: label, exact: true }).click();
    expected.set(reason, n);
    await expect(waitingGroups(page)).toHaveCount(left - 1);
  }
  expect([...expected.values()].reduce((a, b) => a + b, 0)).toBe(before);
  expect(Math.max(...expected.values())).toBeGreaterThan(1);
  await expect(count).toHaveText(new RegExp(`^${before + 1} firings, 0 waiting`));
  await expect(rail(page).locator('[data-rail-dot]')).toHaveCount(0);
  await expect(monitorButton).toHaveAccessibleName('Monitor');
  const [file2] = await Promise.all([page.waitForEvent('download'), audit.getByRole('button', { name: 'Export audit log' }).click()]);
  const text2 = readFileSync((await file2.path())!, 'utf8');
  const acks = auditRecords(text2).filter((r) => r.kind === 'alarm.acknowledged');
  for (const [reason, n] of expected) expect(acks.filter((r) => r.data.reason === reason)).toHaveLength(n);
  await audit.getByTestId('audit-file-input').setInputFiles({ name: 'audit2.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from(text2) });
  await expect(audit.getByTestId('audit-file-result')).toContainText(`${text2.trimEnd().split('\n').length - 1} records`);
  await expect(audit.getByTestId('audit-file-result')).toContainText('hash chain intact');

  // Removing the rule keeps its firings, marked as from a removed rule.
  await ruleRow.getByRole('button', { name: /^Remove rule .*above 0\.30/ }).click();
  await page.getByTestId('stop-rule-list').getByRole('group', { name: /^Remove rule .*above 0\.30/ }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(ruleRow).toHaveCount(0);
  await expect(toggle).toContainText('(rule removed)');

  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('region', { name: /need.? a decision/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the suggested rule is one click, and a rule can be removed', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/alerts');
  const list = page.getByTestId('stop-rule-list');
  // No records: the built-in rules are one line, not a table.
  await expect(list).toHaveCount(0);
  await page.getByRole('button', { name: /^Add the suggested rule: agreement below 0\.85 for 2 months/ }).click();
  const row = list.getByRole('row', { name: /Agreement below 0\.85 for 2 months/ });
  // Nothing to check yet, so it says so; it never reads OK.
  await expect(row).toContainText('Not checked yet');
  await expect(row).toContainText('No exam records yet');
  await expect(row).not.toContainText('OK');
  // Removing asks first, in place; Keep puts focus back on the button.
  const trash = row.getByRole('button', { name: 'Remove rule Agreement below 0.85 for 2 months' });
  await trash.click();
  // The question goes on a line below the rule, so the columns keep their width.
  await expect(trash).toHaveAttribute('aria-expanded', 'true');
  const ask = list.getByRole('group', { name: 'Remove rule Agreement below 0.85 for 2 months?' });
  await expect(ask).toContainText('Its firings stay in the history.');
  await expect(ask.getByRole('button', { name: 'Remove', exact: true })).toBeFocused();
  await ask.getByRole('button', { name: 'Keep' }).click();
  await expect(trash).toBeFocused();
  await trash.click();
  await ask.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Removed' })).toContainText('Removed "Agreement below 0.85 for 2 months".');
  expect(errors).toEqual([]);
});

test('while the sheet is open, Ctrl+K and Alt+Shift+digit do nothing', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/alerts');
  await page.getByRole('button', { name: 'Create stop rule' }).click();
  const sheet = page.getByRole('dialog', { name: 'Create stop rule' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Control+K');
  await page.keyboard.press('Meta+K');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);
  await page.keyboard.press('Alt+Shift+3');
  await page.keyboard.press('Alt+Shift+1');
  await expect(page).toHaveURL(/#\/monitor\/alerts$/);
  await expect(sheet).toBeVisible();
  // Closed, the shortcuts work again.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await page.keyboard.press('Alt+Shift+3');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the sheet keeps a changed draft on an outside click and points the threshold at its error', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/alerts');
  const create = page.getByRole('button', { name: 'Create stop rule' });
  const sheet = page.getByRole('dialog', { name: 'Create stop rule' });

  // Unchanged: a click outside closes it.
  await create.click();
  await expect(sheet).toBeVisible();
  await page.mouse.click(20, 450);
  await expect(sheet).toBeHidden();

  // Changed: a click outside keeps it, and the error is the field's description.
  await create.click();
  const threshold = sheet.getByLabel('Threshold (0 to 1)');
  await threshold.fill('2');
  await expect(threshold).toHaveAttribute('aria-invalid', 'true');
  await expect(threshold).toHaveAccessibleDescription('The threshold must be greater than 0 and less than 1, for example 0.85.');
  await expect(sheet.getByRole('status')).toContainText('threshold');
  await page.mouse.click(20, 450);
  await expect(sheet).toBeVisible();
  await expect(threshold).toHaveValue('2');
  // Focus stays in the sheet, so Esc still works.
  await expect(threshold).toBeFocused();

  // The fewest exams per period sits under More options, 30 by default whatever Subgroups uses.
  await threshold.fill('0.85');
  await expect(sheet.getByRole('status')).toHaveText('Fires when: below 0.85 in each of the last 2 months, with at least 30 exams each.');
  await expect(sheet.getByTestId('rule-range')).toHaveText(
    'With 30 exams, an observed 0.85 is consistent with a true agreement of 0.68 to 0.94 (95% CI).',
  );
  await sheet.getByLabel('Periods').selectOption('week');
  await expect(sheet.getByTestId('rule-range')).toContainText('A weekly rule needs 30 exams every week: high-volume sites only.');
  await sheet.getByText('More options').click();
  await expect(sheet.getByLabel('Fewest exams per period')).toHaveValue('30');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect(errors).toEqual([]);
});

/** Load the sample records on Overview, then go to Alerts. */
async function sampleOnAlerts(page: Page) {
  await page.goto('/#/monitor/overview');
  await panel(page).getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel(page)).toContainText('200 exams');
  await openTab(page, 'Alerts');
}

test('More options stays open and keeps focus while the fewest exams is retyped', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/alerts');
  await page.getByRole('button', { name: 'Create stop rule' }).click();
  const sheet = page.getByRole('dialog', { name: 'Create stop rule' });
  const more = sheet.locator('details');
  await sheet.getByText('More options').click();
  await expect(more).toHaveJSProperty('open', true);
  const minN = sheet.getByLabel('Fewest exams per period');
  await minN.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await expect(minN).toHaveAccessibleDescription('The minimum number of exams per period must be a whole number, 1 or more.');
  // Typing clears the error; the section stays open and every key lands in the field.
  await page.keyboard.type('2');
  await expect(minN).toHaveAttribute('aria-invalid', 'false');
  await expect(more).toHaveJSProperty('open', true);
  await expect(minN).toBeFocused();
  await page.keyboard.type('5');
  await expect(minN).toHaveValue('25');
  await expect(minN).toBeFocused();
  await expect(sheet.getByRole('status')).toHaveText('Fires when: below 0.85 in each of the last 2 months, with at least 25 exams each.');
  // It still closes when the person closes it.
  await sheet.getByText('More options').click();
  await expect(more).toHaveJSProperty('open', false);
  // Created rule keeps the 25.
  await sheet.getByRole('button', { name: 'Create rule' }).click();
  await expect(page.getByTestId('stop-rule-list')).toContainText('with at least 25 exams each');
  expect(errors).toEqual([]);
});

test('each firing shows the periods with x/n, the rule and the data dates, apart from when it was detected', async ({ page }) => {
  const errors = watchErrors(page);
  await sampleOnAlerts(page);
  await page.getByRole('button', { name: /^Add the suggested rule/ }).click();
  const group = page.getByTestId('stop-rule-group').filter({ hasText: 'Agreement below 0.85 for 2 months' });
  await group.getByRole('button', { name: /^Agreement below 0\.85 for 2 months/ }).click();
  const firing = group.getByTestId('stop-rule');
  await expect(firing.getByRole('button', { expanded: false })).toContainText('Agreement below 0.85 for 2 months (agreement fell)');
  await expect(firing).not.toContainText('performance');
  const evidence = firing.getByTestId('firing-evidence');
  await expect(evidence.getByRole('term')).toHaveText(['Evidence', 'Rule', 'Data']);
  // June has fewer than 30 exams and is still filling, so April and May are the run.
  await expect(evidence).toContainText('Agreement 0.742 (23/31, 2024-04), 0.733 (22/30, 2024-05)');
  await expect(evidence).toContainText('Below 0.85 in each of the last 2 months, with at least 30 exams each; compared with the radiologist read');
  await expect(evidence).toContainText(/Exams from 2024-04-\d\d to 2024-05-\d\d$/);
  // Next steps (§8.2): the period before, inline; then the exams behind it, on Agreement.
  await firing.getByRole('button', { name: /^Waiting for a decision/ }).click();
  await firing.getByRole('button', { name: 'Compare with the period before' }).click();
  const compare = firing.getByTestId('firing-compare');
  await expect(compare).toContainText(/Feb to Mar 2024: 0\.\d{3} \(0\.\d{3}–0\.\d{3}\), \d+ of \d+/);
  await expect(compare).toContainText(/Apr to May 2024: 0\.738 \(0\.\d{3}–0\.\d{3}\), 45 of 61/);
  // The period it covers comes first; the time TAMIAS found it is labelled as such.
  await expect(firing).toContainText(/Apr to May 2024, found \d{4}-\d\d-\d\d \d\d:\d\d/);
  await expect(group).toContainText(/newest Apr to May 2024, found \d{4}-\d\d-\d\d/);
  await expect(firing).not.toContainText(/fired \d{4}/);

  // A built-in check shows its own line and its test.
  const scanner = page.getByTestId('stop-rule-group').filter({ hasText: 'Scanner and protocol mix' });
  await scanner.getByRole('button', { name: /^Scanner and protocol mix/ }).click();
  const kernel = scanner.getByTestId('stop-rule').filter({ hasText: 'New value (input: convolution kernel)' });
  await expect(kernel.getByTestId('firing-evidence')).toContainText('Convolution kernel: new value "BONEPLUS" first seen 2024-04-05');
  await expect(kernel.getByTestId('firing-evidence')).toContainText('Statistic 39, threshold 5');
  await expect(kernel.getByTestId('firing-evidence')).toContainText(/Baseline 2024-01-02 to 2024-02-22 \(66 exams\), monitoring .*; limit crossed on 2024-04-05/);
  await expect(scanner).toContainText(/newest [A-Z][a-z]{2} to Jun 2024, found \d{4}-\d\d-\d\d/);
  expect(errors).toEqual([]);
});

test('the decision form starts with no decision; Decide all needs one chosen', async ({ page }) => {
  const errors = watchErrors(page);
  await sampleOnAlerts(page);
  const group = page.getByTestId('stop-rule-group').filter({ hasText: 'Scanner and protocol mix' });
  const decideAll = group.getByRole('button', { name: /^Decide all \d+$/ });
  const label = (await decideAll.textContent())!.trim();
  await decideAll.click();
  const decision = group.getByRole('combobox', { name: /^Decision for Scanner and protocol mix/ });
  await expect(decision).toBeFocused();
  await expect(decision).toHaveValue('');
  await expect(decision.locator('option:checked')).toHaveText('Choose…');
  // What each firing is based on is listed with the form.
  await expect(group.getByTestId('firing-evidence').first()).toBeVisible();
  await group.getByRole('textbox').fill('Checked the scanner change with physics.');
  const submit = group.getByRole('button', { name: label, exact: true });
  await expect(submit).toBeDisabled();
  await decision.selectOption('pause');
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(group).toContainText('all decided');
  await expect(group.getByTestId('stop-rule').first()).toContainText('Pause the model');

  // One firing's own form starts empty too.
  const other = waitingGroups(page).first();
  await other.getByRole('button', { name: /^(Decide all \d+|Record decision)$/ }).click();
  await expect(other.getByRole('combobox')).toHaveValue('');
  await other.getByRole('textbox').fill('Reviewed.');
  await expect(other.getByRole('button', { name: /^(Decide all \d+|Record decision)$/ }).last()).toBeDisabled();
  expect(errors).toEqual([]);
});

test('after Add the suggested rule, focus is on the new rule, not lost; the notice clears on the next action', async ({ page }) => {
  const errors = watchErrors(page);
  await sampleOnAlerts(page);
  const add = page.getByRole('button', { name: /^Add the suggested rule/ });
  await add.focus();
  await page.keyboard.press('Enter');
  const row = page.getByTestId('stop-rule-list').getByRole('row', { name: /Agreement below 0\.85 for 2 months/ });
  await expect(row).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TR');
  const notice = page.getByRole('status').filter({ hasText: 'Rule created.' });
  await expect(notice).toBeVisible();
  // The new firing is announced once, politely, in one line.
  await expect(page.getByTestId('alerts-arrivals')).toHaveText('1 new alert waits for a decision.');
  // Tab goes on from the row to its Remove button.
  await page.keyboard.press('Tab');
  await expect(row.getByRole('button', { name: /^Remove rule/ })).toBeFocused();
  // Starting a removal clears the old notice.
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('with no records, Alerts shows the empty state; the built-in rules are one line and none reads OK', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/alerts');
  await expect(panel(page).getByText('Stop rules need exam records')).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Use the sample records' })).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Download a template' })).toBeVisible();
  // History and the audit log stay hidden until they have something in them.
  await expect(page.getByTestId('monitoring-stop-rules')).toHaveCount(0);
  await expect(page.getByTestId('monitoring-audit')).toHaveCount(0);
  const builtIn = panel(page).getByRole('button', { name: '4 built-in rules are ready' });
  await expect(builtIn).toHaveAttribute('aria-expanded', 'false');
  await expect(panel(page)).not.toContainText(/\bOK\b/);

  // They expand in place: nothing has been checked, and each says why in plain words.
  await builtIn.click();
  const list = page.getByTestId('stop-rule-list');
  await expect(list.getByRole('row')).toHaveCount(5);
  for (const name of ['Agreement drift', 'AI output drift', 'Scanner and protocol mix', 'Input change \\(images\\)']) {
    await expect(list.getByRole('row', { name: new RegExp(`^${name}`) })).toContainText('Not checked yet');
  }
  await expect(list).not.toContainText(/\bOK\b/);
  await expect(list.getByRole('row', { name: /^Agreement drift/ })).toContainText('No exam records yet');
  await expect(list.getByRole('row', { name: /^Input change \(images\)/ })).toContainText('No image check run yet');
  // Plain names on screen, as in Agreement (#119); the technical names are one step away, in the terms.
  const shown = await list.innerText();
  expect(shown).not.toMatch(/\((CUSUM|Page-Hinkley|PSI)\)/);
  const cusum = list.getByRole('button', { name: 'running-total limit 4', exact: true }).first();
  await expect(cusum).toBeVisible();
  await cusum.focus();
  const tip = page.getByRole('tooltip');
  await expect(tip).toContainText('Running-total limit (CUSUM)');
  await expect(tip).toContainText('fires once the running total passes the limit');
  await cusum.blur();
  const gradual = list.getByRole('button', { name: 'gradual shift', exact: true });
  await expect(gradual).toHaveAccessibleDescription(/Page-Hinkley/);
  const mix = list.getByRole('button', { name: 'mix shift of 0.25 or more', exact: true });
  await expect(mix).toHaveAccessibleDescription(/PSI/);

  // With the sample, the checks run: fired rules say so, the image check still waits for a run.
  await panel(page).getByRole('button', { name: 'Use the sample records' }).click();
  await expect(page.getByTestId('monitoring-stop-rules')).toBeVisible();
  await expect(list.getByRole('row', { name: /^Scanner and protocol mix/ })).toContainText('Fired, awaiting decision');
  await expect(list.getByRole('row', { name: /^Input change \(images\)/ })).toContainText('Not checked yet');
  // The audit log is there now, collapsed, with its status in view.
  const audit = page.getByTestId('monitoring-audit');
  await expect(audit.getByTestId('audit-status')).toContainText('hash chain intact');
  await expect(audit.getByRole('button', { name: 'Export and verify' })).toHaveAttribute('aria-expanded', 'false');
  await expect(audit.getByRole('button', { name: 'Export audit log' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('Decide on Home opens that alert in Alerts with focus on its decision', async ({ page }) => {
  const errors = watchErrors(page);
  await sampleOnAlerts(page);
  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  const card = page.getByRole('main', { name: 'Home' }).getByRole('region', { name: /need.? a decision/ });
  const first = card.getByRole('listitem').first();
  const rule = (await first.getByTestId('home-alert-rule').textContent())!.trim();
  await first.getByRole('button', { name: `Decide: ${rule}` }).click();
  await expect(page).toHaveURL(/#\/monitor\/alerts$/);
  const escaped = rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await expect(page.getByRole('combobox', { name: new RegExp(`^Decision for ${escaped}`) })).toBeFocused();
  // The firings it decides are listed under the form.
  const group = page.getByTestId('stop-rule-group').filter({ has: page.getByRole('combobox', { name: new RegExp(`^Decision for ${escaped}`) }) });
  await expect(group.getByTestId('stop-rule').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('Open the exams behind it shows Agreement for that period only, until Show all', async ({ page }) => {
  const errors = watchErrors(page);
  await sampleOnAlerts(page);
  await page.getByRole('button', { name: /^Add the suggested rule/ }).click();
  const group = page.getByTestId('stop-rule-group').filter({ hasText: 'Agreement below 0.85 for 2 months' });
  await group.getByRole('button', { name: /^Agreement below 0\.85 for 2 months/ }).click();
  const firing = group.getByTestId('stop-rule');
  await firing.getByRole('button', { name: /^Waiting for a decision/ }).click();
  await firing.getByRole('button', { name: 'Open the exams behind it' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Agreement' })).toBeVisible();
  const range = panel(page).getByTestId('exam-range');
  // Whole periods, so the count, the table and the chart agree.
  await expect(range).toContainText(/Periods touching \d{1,2} Apr to \d{1,2} May 2024 \(Apr to May 2024\), \d+ exams/);
  await expect(range).toBeFocused();
  await expect(panel(page).getByTestId('monitoring-periods').getByRole('row')).toHaveCount(3);
  await expect(panel(page).getByTestId('monitoring-summary')).toContainText(/Exams analysed\s*61 /);
  await range.getByRole('button', { name: 'Show all exams' }).click();
  await expect(range).toHaveCount(0);
  await expect(panel(page).getByTestId('monitoring-periods').getByRole('row')).toHaveCount(7);

  // Importing records again drops the filter: it belonged to the exams it was opened on.
  await openTab(page, 'Alerts');
  await group.getByRole('button', { name: /^Agreement below 0\.85 for 2 months/ }).click();
  await firing.getByRole('button', { name: /^Waiting for a decision/ }).click();
  await firing.getByRole('button', { name: 'Open the exams behind it' }).click();
  await expect(range).toBeVisible();
  await panel(page).getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles('examples/monitoring/sample.ndjson');
  await expect(panel(page)).toContainText('200 exams');
  await expect(range).toHaveCount(0);
  await expect(panel(page).getByTestId('monitoring-periods').getByRole('row')).toHaveCount(7);
  expect(errors).toEqual([]);
});

test('Settings › Activity log links to the monitoring audit log, opened and in focus', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/overview');
  await panel(page).getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel(page)).toContainText('200 exams');
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Activity log' }).click();
  await page.getByRole('link', { name: 'Monitor › Alerts' }).click();
  await expect(page).toHaveURL(/#\/monitor\/alerts$/);
  const audit = page.getByTestId('monitoring-audit');
  await expect(audit.getByRole('heading', { name: 'Audit log' })).toBeFocused();
  await expect(audit.getByRole('button', { name: 'Export and verify' })).toHaveAttribute('aria-expanded', 'true');
  await expect(audit.getByRole('button', { name: 'Export audit log' })).toBeVisible();
  expect(errors).toEqual([]);
});

/** The `settings.change` records of the exported audit log that set `setting` to `to`. */
async function exportedSettingChanges(page: Page, setting: string, to: number) {
  await openTab(page, 'Alerts');
  const audit = await openAudit(page);
  await expect(audit.getByTestId('audit-status')).toContainText('hash chain intact');
  const [file] = await Promise.all([page.waitForEvent('download'), audit.getByRole('button', { name: 'Export audit log' }).click()]);
  const records = auditRecords(readFileSync((await file.path())!, 'utf8'));
  return records.filter(
    (r) => r.kind === 'settings.change' && (r.data.changes as { setting?: string; to?: unknown }[]).some((c) => c.setting === setting && c.to === to),
  );
}

test('a limit changed just before a reload is kept, with exactly one audit record (#309)', async ({ page }) => {
  const errors = watchErrors(page);
  // E2E_CPU_THROTTLE=<n> slows the CPU n times, to show this does not depend on timing.
  const throttle = Number(process.env.E2E_CPU_THROTTLE ?? 1);
  if (throttle > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await page.goto('/#/monitor/agreement');
  await panel(page).getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel(page)).toContainText('200 exams');
  const options = panel(page).getByRole('button', { name: /^Options/ });
  await options.click();
  await panel(page).getByLabel('Alarm limit: Running-total limit (CUSUM h)').fill('7');
  // Reload at once: well inside the 800 ms the change waits for typing to stop.
  await page.reload();

  await expect(panel(page)).toContainText('200 exams');
  await expect(options).toContainText('running-total limit 7');
  if ((await options.getAttribute('aria-expanded')) !== 'true') await options.click();
  await expect(panel(page).getByLabel('Alarm limit: Running-total limit (CUSUM h)')).toHaveValue('7');
  // The change has exactly one audit record, in an intact chain.
  expect(await exportedSettingChanges(page, 'cusumH', 7)).toHaveLength(1);
  // Restoring the change wrote it to the store and dropped the scratch copy.
  const scratch = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tamias.monitor-settings-scratch')));
  await expect.poll(scratch).toEqual([]);

  // A second load neither logs the change again nor loses it.
  await page.reload();
  await openTab(page, 'Agreement');
  await expect(options).toContainText('running-total limit 7');
  expect(await exportedSettingChanges(page, 'cusumH', 7)).toHaveLength(1);
  expect(errors).toEqual([]);
});
