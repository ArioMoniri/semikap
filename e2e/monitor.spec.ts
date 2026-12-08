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

/** Record a decision on a firing row: open its form, pick, give a reason, submit. */
async function decide(row: Locator, decision: 'continue' | 'pause' | 'retrain', reason: string) {
  await row.getByRole('button', { name: 'Record decision' }).click();
  await row.getByRole('combobox').selectOption(decision);
  await row.getByRole('textbox').fill(reason);
  // The row then leaves the waiting list; the caller checks the count.
  await row.getByRole('button', { name: 'Record decision' }).click();
}

const waiting = (page: Page) =>
  page.getByTestId('monitoring-stop-rules').getByTestId('stop-rule').filter({ has: page.getByRole('button', { name: 'Record decision' }) });

test('old Benchmark links land on the matching Monitor tab', async ({ page }) => {
  const errors = watchErrors(page);
  for (const [from, to, heading] of [
    ['#/benchmark/monitoring', /#\/monitor\/agreement$/, 'Agreement'],
    ['#/benchmark/drift', /#\/monitor\/inputs$/, 'Inputs'],
    ['#/benchmark/stop-rules', /#\/monitor\/alerts$/, 'Alerts'],
    ['#/monitor/alarms', /#\/monitor\/alerts$/, 'Alerts'],
    ['#/monitor/drift', /#\/monitor\/inputs$/, 'Inputs'],
  ] as const) {
    await page.goto(`/${from}`);
    await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page).toHaveURL(to);
  }
  // Benchmark no longer lists Monitoring.
  await page.goto('/#/benchmark/score');
  const nav = page.getByRole('navigation', { name: 'Benchmark' });
  await expect(nav.getByRole('button').first()).toBeVisible();
  await expect(nav.getByRole('button', { name: /^Monitoring/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Monitor sits after Benchmark on the rail, opens with Alt+Shift+5 and from the palette', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/radiology');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  const names = await rail(page).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim()));
  expect(names.slice(0, 6)).toEqual(['Home', 'Radiology', 'Pathology', 'Benchmark', 'Monitor', 'Models']);
  await expect(rail(page).getByRole('button', { name: 'Monitor', exact: true })).toHaveAttribute('aria-keyshortcuts', 'Alt+Shift+5');

  await page.keyboard.press('Alt+Shift+5');
  await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
  await expect(page.locator('main[data-view="monitor"]')).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  // 1 to 4 are unchanged.
  await page.keyboard.press('Alt+Shift+4');
  await expect(page.getByRole('main', { name: 'Models' })).toBeVisible();
  await page.keyboard.press('Alt+Shift+3');
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();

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

  // Settings lists the shortcut.
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('row', { name: /Alt.*Shift.*5.*Monitor/ })).toBeVisible();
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

  // Overview: one row per model, its status and the last 30 days.
  const row = page.getByTestId('monitor-overview-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('ich-triage');
  await expect(row.getByTestId('monitor-status')).toHaveText('Alert');
  await expect(row).toContainText('Last 30 days');

  // Agreement: the chart, with its one-line description, and the options collapsed with their defaults written out.
  await openTab(page, 'Agreement');
  await expect(panel(page).getByRole('img', { name: /Agreement vs month/ })).toBeVisible();
  await expect(panel(page)).toContainText('Agreement per month; the dashed lines are its 95% range (Wilson).');
  const options = panel(page).getByRole('button', { name: /^Options/ });
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await expect(options).toContainText('compared with the radiologist read');
  await expect(panel(page).getByLabel('Alarm limit: CUSUM h')).toHaveCount(0);

  // Subgroups: the forest chart has its description too.
  await openTab(page, 'Subgroups');
  await expect(panel(page)).toContainText("Each row's estimate with its 95% range; the grey line is the overall value.");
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
  await expect(sheet.getByRole('status')).toHaveText('Fires when: above 0.30 in the latest month.');
  await expect(sheet.getByLabel('Threshold (0 to 1)')).toHaveValue('0.3');
  await tabTo(page, sheet.getByRole('button', { name: 'Create rule' }));
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();
  await expect(create).toBeFocused();

  // The rule is listed in plain words and has fired once.
  const ruleRow = page.getByTestId('stop-rule-list').getByRole('row', { name: /above 0\.30 for 1 month/ });
  await expect(ruleRow).toContainText('Above 0.30 in the latest month');
  await expect(ruleRow).toContainText('Fired, awaiting decision');
  await expect(count).toHaveText(new RegExp(`^${before + 1} firings, ${before + 1} waiting`));
  const firing = page.getByTestId('stop-rule').filter({ hasText: /above 0\.30 for 1 month \(/ });
  await expect(firing).toHaveCount(1);
  await expect(firing).toContainText('Waiting for a decision');

  // Home counts it and links to Monitor › Alerts.
  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  const card = page.getByRole('main', { name: 'Home' }).getByRole('region', { name: /need.? a decision/ });
  await expect(card).toContainText(`${before + 1} alarms need a decision`);
  await card.getByRole('button', { name: 'Review in Monitor › Alerts' }).click();
  await expect(page).toHaveURL(/#\/monitor\/alerts$/);

  // Deciding goes through the identifier scan, then pauses the rule.
  await firing.getByRole('button', { name: 'Record decision' }).click();
  await firing.getByRole('combobox').selectOption('pause');
  await firing.getByRole('textbox').fill('Called Smith, John about MRN 1234567.');
  await firing.getByRole('button', { name: 'Record decision' }).click();
  await expect(firing.getByRole('alert')).toContainText('looks like it contains');
  await firing.getByRole('textbox').fill('Positive rate rose in June; paused while 30 cases are reread.');
  await firing.getByRole('button', { name: 'Record decision' }).click();
  await expect(firing).toContainText(/Pause the model by .+: Positive rate rose in June/);
  await expect(ruleRow).toContainText('Paused');
  await expect(count).toHaveText(new RegExp(`^${before + 1} firings, ${before} waiting`));

  // The audit log is intact; its export verifies and names the rule, never the typed identifiers.
  const audit = page.getByTestId('monitoring-audit');
  await expect(audit.getByTestId('audit-status')).toContainText('hash chain intact');
  const [file] = await Promise.all([page.waitForEvent('download'), audit.getByRole('button', { name: 'Export audit log (NDJSON)' }).click()]);
  const text = readFileSync((await file.path())!, 'utf8');
  expect(text).not.toContain('1234567');
  const records = text.trimEnd().split('\n').slice(1).map((l) => JSON.parse(l) as { kind: string; data: Record<string, unknown> });
  expect(records.some((r) => r.kind === 'settings.change' && JSON.stringify(r.data).includes('stopRule.add'))).toBe(true);
  expect(records.some((r) => r.kind === 'alarm.raised' && String(r.data.key).startsWith('rule:'))).toBe(true);
  expect(records.some((r) => r.kind === 'alarm.acknowledged' && r.data.decision === 'pause')).toBe(true);
  await audit.getByTestId('audit-file-input').setInputFiles({ name: 'audit.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from(text) });
  await expect(audit.getByTestId('audit-file-result')).toContainText('The file is internally consistent');
  await expect(audit.getByTestId('audit-file-result')).toContainText('hash chain intact');

  // Deciding the rest clears the dot.
  await expect(rail(page).locator('[data-rail-dot]')).toHaveCount(1);
  for (let left = before; left > 0; left--) {
    await decide(waiting(page).first(), 'continue', 'Reviewed with the vendor; expected after the scanner update.');
    await expect(count).toHaveText(new RegExp(`, ${left - 1} waiting`));
  }
  await expect(count).toHaveText(new RegExp(`^${before + 1} firings, 0 waiting`));
  await expect(rail(page).locator('[data-rail-dot]')).toHaveCount(0);
  await expect(monitorButton).toHaveAccessibleName('Monitor');
  await rail(page).getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('region', { name: /need.? a decision/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the suggested rule is one click, and a rule can be removed', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/monitor/alerts');
  const list = page.getByTestId('stop-rule-list');
  await expect(list.getByRole('row')).toHaveCount(5);
  await page.getByRole('button', { name: /^Add the suggested rule: agreement below 0\.85 for 2 months/ }).click();
  const row = list.getByRole('row', { name: /Agreement below 0\.85 for 2 months/ });
  await expect(row).toContainText('OK');
  page.once('dialog', (d) => void d.accept());
  await row.getByRole('button', { name: 'Remove rule Agreement below 0.85 for 2 months' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Removed' })).toContainText('Removed "Agreement below 0.85 for 2 months".');
  expect(errors).toEqual([]);
});
