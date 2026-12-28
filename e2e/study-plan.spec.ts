import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation, the analysis plan (#258, slice P2): the
 * results gate (strict review T2), the lock, `results.opened`, and an
 * amendment after results were seen (decision 1 acceptance 4-5). The data
 * are the D1 fixtures in e2e/fixtures/study-import (24 pseudonymous CT exams
 * of 18 patients, two products).
 */
const DIR = 'e2e/fixtures/study-import';
const file = (name: string, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(`${DIR}/${name}`) });
const REASON = 'The protocol names 0.40 as the operating point, not 0.50.';
/** Scores in the product files: none of them may ever be on screen. */
const SCORES = ['0.797', '0.426', '0.12', '0.01'];

async function importStudy(page: Page) {
  await page.goto('/#/evaluate/study');
  await page.getByTestId('study-cases').setInputFiles(file('cases.csv'));
  await page.getByTestId('study-reference').setInputFiles(file('reference.tsv', 'text/tab-separated-values'));
  await page.getByLabel('Outputs of product 1').setInputFiles(file('product-a.csv'));
  await expect(page.getByTestId('same-exams-report')).toBeVisible();
}

async function fillPlan(page: Page) {
  const plan = page.getByTestId('study-plan');
  await plan.getByLabel('Title').fill('Head CT triage, local check');
  await plan.getByLabel('Intended use').fill('Flag non-contrast head CT with suspected haemorrhage for priority reading.');
  await plan.getByLabel('Population').fill('Adults seen in the emergency department');
  await plan.getByLabel('Sites').fill('site-a');
  await plan.getByLabel('Threshold for Product A').fill('0.5');
}

async function expectNoResults(page: Page) {
  await expect(page.locator('[data-result]')).toHaveCount(0);
  const text = await page.locator('main[data-view="evaluate"]').innerText();
  for (const s of [...SCORES, '%']) expect(text, s).not.toContain(s);
  await expect(page.getByRole('heading', { name: 'Results', level: 2 })).toHaveCount(0);
}

async function lock(page: Page) {
  await page.getByRole('button', { name: 'Lock the plan' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Lock the analysis plan?' });
  await expect(dialog).toBeVisible();
  // The confirm button arms itself after a moment (ui/modal.ts).
  const confirm = dialog.getByRole('button', { name: 'Lock plan' });
  // Locking records; it does not discard: the primary style, not the danger one (UI test 2, finding 18).
  await expect(confirm).toHaveClass(/bg-accent-fill/);
  await expect(confirm).not.toHaveClass(/text-danger/);
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true');
  await confirm.click();
  await expect(page.getByTestId('plan-versions')).toBeVisible();
}

test('no result before the lock; lock, open results, amend after: red banner, v1 stays first, and the audit chain has every step', async ({ page }) => {
  await importStudy(page);
  await expectNoResults(page);

  await page.getByRole('button', { name: 'Start the analysis plan' }).click();
  const checklist = page.getByTestId('lock-checklist');
  await expect(checklist).toContainText('Give the plan a title.');
  await expect(checklist).toContainText('Set the threshold for Product A.');
  // The version comes from the outputs file.
  await expect(page.getByLabel('Version of Product A')).toHaveValue('2.4.1');
  await expect(page.getByRole('button', { name: 'Lock the plan' })).toHaveCount(0);
  await fillPlan(page);
  await expect(checklist).toHaveCount(0);
  // Pre-lock integrity view: data counts and the fingerprint, no result.
  const integrity = page.getByTestId('plan-integrity');
  await expect(integrity).toContainText('24 exams, 18 patients');
  await expect(integrity).toContainText('8 positive, 15 negative, 1 not known');
  await expect(page.getByTestId('data-sha')).toHaveText(/^[0-9a-f]{64}$/);
  await expectNoResults(page);

  await lock(page);
  const versions = page.getByTestId('plan-versions');
  await expect(versions.locator('li')).toHaveCount(1);
  // The import steps are gone: the data are fixed with the lock.
  await expect(page.getByTestId('study-cases')).toHaveCount(0);
  await expectNoResults(page);
  const lockSha = await page.getByTestId('lock-sha').innerText();
  expect(lockSha).toMatch(/^[0-9a-f]{64}$/);
  // Right after the lock: the checks are the ones the lock records, and the lock hash is shown once (UI test 2, finding 18).
  await expect(page.getByTestId('plan-integrity')).toContainText('the checks this lock records');
  await expect(page.getByTestId('plan-integrity')).not.toContainText('files not loaded again');
  await expect(versions).not.toContainText(lockSha);
  await expect(page.getByText(lockSha, { exact: true })).toHaveCount(1);

  await page.getByRole('button', { name: 'Open results' }).click();
  const results = page.getByTestId('study-results');
  await expect(results).toBeVisible();
  await expect(page.locator('[data-result]').first()).toBeVisible();
  await expect(page.getByTestId('amendment-banners')).toHaveCount(0);
  // The results page computes them (#258 S3; its own e2e test checks the numbers).
  await expect(results.locator('[data-result="measure"]').first()).toBeVisible();

  await page.getByRole('button', { name: 'Amend the plan' }).click();
  const amend = page.getByTestId('plan-amendment');
  await expect(amend).toContainText('Results were already opened');
  await amend.getByLabel('Threshold for Product A').fill('0.4');
  await amend.getByLabel('Reason for the amendment').fill('too short');
  await amend.getByRole('button', { name: 'Save amendment' }).click();
  await expect(amend).toContainText('at least 20 characters');
  await amend.getByLabel('Reason for the amendment').fill(REASON);
  await amend.getByRole('button', { name: 'Save amendment' }).click();
  await expect(amend).toHaveCount(0);

  await expect(versions.locator('li')).toHaveCount(2);
  await expect(versions.locator('li[data-version="2"]')).toContainText('Amended after results were seen');
  const banner = page.getByTestId('amendment-banners');
  await expect(banner).toContainText(`Amendment 1, made after results were seen: ${REASON}`);
  // The version locked when results were opened stays primary and first.
  const shownVersions = results.locator('[data-result="version"]');
  await expect(shownVersions).toHaveCount(2);
  await expect(shownVersions.first()).toHaveAttribute('data-version', '1');
  await expect(shownVersions.first()).toHaveAttribute('data-primary', 'true');
  await expect(shownVersions.nth(1)).toContainText('Secondary analysis, plan amended after results were seen');

  await page.getByText(/^Audit chain \(/).click();
  const audit = page.getByRole('table', { name: 'Audit chain' });
  await expect(audit.locator('tr[data-kind]')).toHaveCount(5);
  const kinds = await audit.locator('tr[data-kind]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-kind')));
  // The results page opens version 2 too, so its opening is recorded.
  expect(kinds).toEqual(['plan.created', 'plan.locked', 'results.opened', 'plan.amended', 'results.opened']);

  // After a reload the banner and the order are still there.
  await page.reload();
  await expect(page.getByTestId('amendment-banners')).toContainText(REASON);
  await expect(page.locator('[data-result="version"]').first()).toHaveAttribute('data-version', '1');
});

test('a reload keeps the study: the draft and its data checks, and it can be locked without loading the files again', async ({ page }) => {
  await importStudy(page);
  await page.getByRole('button', { name: 'Start the analysis plan' }).click();
  await fillPlan(page);
  const sha = await page.getByTestId('data-sha').innerText();
  // The draft and its data checks are in the store.
  await expect(page.getByTestId('draft-status')).toHaveAttribute('data-state', 'saved');

  await page.reload();
  const plan = page.getByTestId('study-plan');
  await expect(plan.getByLabel('Title')).toHaveValue('Head CT triage, local check');
  await expect(plan.getByLabel('Threshold for Product A')).toHaveValue('0.5');
  await expect(page.getByTestId('plan-integrity')).toContainText('files not loaded again');
  await expect(page.getByTestId('data-sha')).toHaveText(sha);
  await expectNoResults(page);

  await lock(page);
  await page.reload();
  await expect(page.getByTestId('plan-versions').locator('li')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Open results' })).toBeVisible();
  await expectNoResults(page);
});

test('a reload straight after typing keeps the last edit (a scratch copy is kept at once, then saved)', async ({ page }) => {
  await importStudy(page);
  await page.getByRole('button', { name: 'Start the analysis plan' }).click();
  await fillPlan(page);
  // The last edit, then a reload at once: no wait for the 300 ms save timer.
  await page.getByTestId('study-plan').getByLabel('Sites').fill('site-a, site-b');
  await page.reload();
  const plan = page.getByTestId('study-plan');
  await expect(plan.getByLabel('Title')).toHaveValue('Head CT triage, local check');
  await expect(plan.getByLabel('Sites')).toHaveValue('site-a, site-b');
  // The restored edit is written to the store, and its scratch copy is then dropped.
  await expect(page.getByTestId('draft-status')).toHaveAttribute('data-state', 'saved');
  const scratch = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tamias.plan-draft-scratch')));
  await expect.poll(scratch).toEqual([]);
  await page.reload();
  await expect(page.getByTestId('study-plan').getByLabel('Sites')).toHaveValue('site-a, site-b');
});
