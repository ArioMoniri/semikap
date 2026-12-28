import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation, the review queue (#258 slice Q1).
 *
 * Radiology: D1's fixtures (e2e/fixtures/study-import: 24 pseudonymous exams
 * of 18 patients, two products), imported, planned at 0.5 for both products,
 * locked and opened through the page, as e2e/study-results.spec.ts does.
 * Hand counts (tests/review-queue.test.ts): Product 1 misses EX-01105 and
 * flags EX-01049 wrongly (both have no output, counted against it), Product
 * 2 flags five negative exams; 16 exams are concordant, so 2 are controls.
 *
 * Checked on screen: the queue holds exactly those 7 errors and 2 controls,
 * never a product's own name; blind first look hides the kind until it is
 * recorded; J and K move between items; a disposition is in the audit chain
 * and is still there after a reload (the files loaded again); and the locked
 * results digest is the same before and after reviewing.
 */
const D1 = 'e2e/fixtures/study-import';
const file = (dir: string, name: string, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(`${dir}/${name}`) });
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
/** The page's pseudonym of an id (benchmark/export-privacy.ts): HMAC-SHA-256 of kind NUL value, under the profile's salt. */
const pseudonym = (kind: string, value: string) => `${kind}-${createHmac('sha256', SALT).update(`${kind}\u0000${value}`).digest('hex').slice(0, 16)}`;
/** Names typed for the products. Neither may be on screen in the queue. */
const NAMES = ['Vendor Alpha 2.1', 'Vendor Beta'];

async function useSalt(page: Page) {
  await page.goto('/#/evaluate/study');
  await expect(page.getByTestId('study-cases').or(page.getByTestId('plan-versions'))).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  expect(profile).toBeTruthy();
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, SALT] as const);
  await page.reload();
}

async function importRadiology(page: Page) {
  await page.getByTestId('study-cases').setInputFiles(file(D1, 'cases.csv'));
  await page.getByTestId('study-reference').setInputFiles(file(D1, 'reference.tsv', 'text/tab-separated-values'));
  // The products get vendor-like names, which the queue must never show.
  await page.getByLabel('Product 1 name').fill(NAMES[0]!);
  await page.getByLabel('Outputs of product 1').setInputFiles(file(D1, 'product-a.csv'));
  await page.getByRole('button', { name: 'Add a product' }).click();
  await page.getByLabel('Product 2 name').fill(NAMES[1]!);
  await page.getByLabel('Outputs of product 2').setInputFiles(file(D1, 'product-b.xlsx', XLSX));
  await expect(page.getByTestId('same-exams-report')).toBeVisible();
  await expect(page.getByTestId('same-exams-report').getByRole('table', { name: 'Outputs per product' }).locator('tbody tr')).toHaveCount(2);
}

async function planAndLock(page: Page) {
  await page.getByRole('button', { name: 'Start the analysis plan' }).click();
  const plan = page.getByTestId('study-plan');
  await plan.getByLabel('Title').fill('Head CT triage, local check');
  await plan.getByLabel('Intended use').fill('Flag non-contrast head CT with suspected haemorrhage for priority reading.');
  await plan.getByLabel('Population').fill('Adults seen in the emergency department');
  await plan.getByLabel('Sites').fill('site-a');
  for (const t of await plan.getByLabel(/^Threshold for /).all()) await t.fill('0.5');
  for (const v of await plan.getByLabel(/^Version of /).all()) if ((await v.inputValue()) === '') await v.fill('1.0');
  await page.getByRole('button', { name: 'Lock the plan' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Lock the analysis plan?' });
  await page.waitForTimeout(500);
  await dialog.getByRole('button', { name: 'Lock plan' }).click();
  await expect(page.getByTestId('plan-versions')).toBeVisible();
}

const queue = (page: Page) => page.getByTestId('review-queue');
const items = (page: Page) => queue(page).getByTestId('queue-items').locator('button[data-item]');
const current = (page: Page) => queue(page).getByTestId('queue-items').locator('button[aria-current="true"]');

test('radiology: the queue holds every miss and false alarm of the locked result and the fixed controls; J/K move; a disposition stays after a reload; no locked number changes', async ({ page }) => {
  await useSalt(page);
  await importRadiology(page);
  await planAndLock(page);
  // No queue before results are opened (it is a result component).
  await expect(queue(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Open results' }).click();
  const v1 = page.locator('[data-result="version"][data-version="1"]');
  await expect(v1).toBeVisible();
  const digest = await v1.getByTestId('v1-results-digest').innerText();
  expect(digest).toMatch(/^[0-9a-f]{64}$/);

  await expect(queue(page)).toBeVisible();
  await expect(items(page)).toHaveCount(9);
  await expect(queue(page).getByTestId('queue-rule')).toContainText('Plus 2 of the 16 exams every product called right, as controls');
  await expect(queue(page).getByTestId('queue-rule')).toContainText('Order: random, fixed by the lock hash. Not by score.');
  const ids = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  const units = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-unit')!));
  // Exactly the hand-counted errors, by their pseudonymous exam keys.
  const unitOf = (kind: string, p: string) => ids.filter((i) => i.startsWith(`unit:${kind}:${p}:`)).map((i) => i.split(':')[3]).sort();
  expect(unitOf('miss', 'A')).toEqual([pseudonym('case', 'EX-01105')]);
  expect(unitOf('false-alarm', 'A')).toEqual([pseudonym('case', 'EX-01049')]);
  expect(unitOf('false-alarm', 'B')).toEqual(['EX-01007', 'EX-01014', 'EX-01091', 'EX-01098', 'EX-01140'].map((e) => pseudonym('case', e)).sort());
  expect(unitOf('miss', 'B')).toEqual([]);
  expect(ids.filter((i) => i.startsWith('unit:control:'))).toHaveLength(2);
  expect(new Set(units).size).toBeLessThanOrEqual(9);

  // Blind first look: nothing says which item is an error or a control, or whose.
  await expect(items(page).filter({ hasText: /Product|Miss|False alarm|Control/ })).toHaveCount(0);
  const text = await queue(page).innerText();
  for (const n of NAMES) expect(text).not.toContain(n);

  // J and K move between items, from the keyboard.
  await items(page).first().click();
  await expect(current(page)).toHaveAttribute('data-index', '0');
  await page.keyboard.press('j');
  await expect(current(page)).toHaveAttribute('data-index', '1');
  await page.keyboard.press('j');
  await expect(current(page)).toHaveAttribute('data-index', '2');
  await page.keyboard.press('k');
  await expect(current(page)).toHaveAttribute('data-index', '1');
  await expect(current(page)).toBeFocused();
  await page.keyboard.press('k');
  await page.keyboard.press('k');
  await expect(current(page)).toHaveAttribute('data-index', '0');

  // Pick Product 1's miss, record a first look (key 1), then a category (key 6: reference wrong).
  const miss = ids.findIndex((i) => i.startsWith('unit:miss:A:'));
  for (let k = 0; k < miss; k++) await page.keyboard.press('j');
  const panel = queue(page).getByTestId('review-item');
  await expect(panel).toHaveAttribute('data-item', ids[miss]!);
  await expect(panel).toHaveAttribute('data-shown', 'false');
  await expect(panel.getByTestId('review-item-facts')).toHaveText(`Exam ${pseudonym('case', 'EX-01105')}`);
  await page.keyboard.press('1');
  await expect(panel).toHaveAttribute('data-shown', 'true');
  await expect(panel.getByTestId('review-item-facts')).toHaveText(`Exam ${pseudonym('case', 'EX-01105')} · Miss: Product 1 · no output (counted against it)`);
  await expect(current(page)).toContainText('Product 1 · Miss');
  await page.keyboard.press('6');
  await expect(panel.getByTestId('review-item-status')).toHaveText(/^Recorded: Reference wrong \(no finding on review\), by /);
  await expect(panel.getByRole('button', { name: '6. Reference wrong (no finding on review)' })).toHaveAttribute('aria-pressed', 'true');
  const after = queue(page).getByTestId('after-review');
  await expect(after).toContainText('After review (secondary, not pre-specified)');
  await expect(after.locator('tr[data-row="1:miss"]')).toContainText('Reference wrong (no finding on review): 1');
  await expect(after.getByTestId('after-review-reference')).toHaveText(/^References called wrong: 1 positive to negative, 0 negative to positive\./);

  // The locked results are the same, to the last digit.
  await expect(v1.getByTestId('v1-results-digest')).toHaveText(digest);
  // The disposition is in the study's audit chain, after the results were opened.
  await page.getByText(/^Audit chain \(/).click();
  const kinds = await page.getByRole('table', { name: 'Audit chain' }).locator('tr[data-kind]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-kind')));
  expect(kinds).toEqual(['plan.created', 'plan.locked', 'results.opened', 'review.decided', 'review.decided']);

  // After a reload the rows are asked for again; the queue comes back in the same order, with the disposition.
  await page.reload();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Case list').setInputFiles(file(D1, 'cases.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(D1, 'reference.tsv', 'text/tab-separated-values'));
  await page.getByLabel(`Load again: Outputs of ${NAMES[0]}`).setInputFiles(file(D1, 'product-a.csv'));
  await page.getByLabel(`Load again: Outputs of ${NAMES[1]}`).setInputFiles(file(D1, 'product-b.xlsx', XLSX));
  await expect(items(page)).toHaveCount(9);
  expect(await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!))).toEqual(ids);
  await items(page).nth(miss).click();
  await expect(panel).toHaveAttribute('data-shown', 'true');
  await expect(panel.getByTestId('review-item-status')).toHaveText(/^Recorded: Reference wrong \(no finding on review\), by /);
  await expect(items(page).nth(miss)).toContainText('reviewed');
  await expect(page.locator('[data-result="version"][data-version="1"]').getByTestId('v1-results-digest')).toHaveText(digest);
});
