import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation: a scored plan set up in the app's own form,
 * and a plan loaded from a plan file (#258).
 *
 * 1. "Start a plan for pathology slides", choose a scored endpoint (Ki-67:
 *    IKWG 2021, cut-offs 5 % and 30 %, the 30 % primary), fill in the boxes,
 *    load the Ki-67 slide tables, lock, open the results and load the tables
 *    again: the results are the ones tests/pathology.slide-scored.test.ts
 *    pins for the same plan, files and salt (e2e/fixtures/study-results/
 *    pathology-ki67.json), and the data fingerprint is the one that test
 *    locks.
 * 2. "Load a plan file": a file with a wrong field is refused, naming the
 *    field; the Ki-67 plan file is shown in short lines first, arrives as a
 *    draft (not locked), saves again as the same plan, and locks in the app.
 *
 * Made-up tables only (tests/fixtures/pathology-ki67); no slide is opened.
 */
const DIR = 'tests/fixtures/pathology-ki67';
const file = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${DIR}/${name}`) });
type Plan = Record<string, unknown> & { scoring: unknown; dataSha256: string | null };
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-study.json', 'utf8')) as { salt: string; draft: { draft: Plan }; locked: { versions: { plan: Plan }[] } };
type Shown = { label: string; value: string; interval: string; other: string | null; n: string; unit: string };
const PINNED = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-ki67.json', 'utf8')) as {
  verdict: { kind: string; headline: string };
  heading: string;
  measures: Record<string, Shown>;
};

const WORDS: [string, string][] = [
  ['Scored', 'Ki-67'],
  ['Antibody clone', 'MIB-1'],
  ['Platform', 'Automated stainer, laboratory protocol 4'],
  ['Tissue', 'Breast, invasive carcinoma, core biopsy'],
  ['Scoring method', 'Global: the whole region is scored'],
  ['Guideline', 'IKWG 2021'],
  ['Scale', 'Continuous: percent of positive tumour cells, 0 to 100%'],
  ['Cut-offs', '5%: 5% or less against above 5%; 30% (primary): 30% or more against below 30%'],
  ['Bland–Altman differences', 'Product − reference, in percentage points'],
  ['Scoring region', 'Whole slide'],
];

/** The page with the fixture's salt, so pseudonyms (and so the bootstrap) are those of the pinned results. */
async function open(page: Page) {
  await page.goto('/#/evaluate/study');
  await expect(page.getByRole('heading', { name: 'Product evaluation', level: 1 })).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  expect(profile).toBeTruthy();
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, FIXTURE.salt] as const);
  await page.reload();
  await expect(page.getByTestId('study-plan')).toBeVisible();
}

async function expectWords(box: Locator) {
  await expect(box).toBeVisible();
  for (const [label, text] of WORDS) await expect(box.locator(`[data-field="${label}"] dd`), label).toHaveText(text);
}

async function loadTables(plan: Locator) {
  await plan.getByLabel('Slide list', { exact: true }).setInputFiles(file('slides.csv'));
  await plan.getByLabel('Reference', { exact: true }).setInputFiles(file('reference.csv'));
  await plan.getByLabel('Scores of Product A', { exact: true }).setInputFiles(file('product-a.csv'));
  await expect(plan.getByTestId('slide-integrity')).toContainText('8 slides, 6 patients, 2 sites');
}

async function lock(page: Page) {
  await expect(page.getByTestId('lock-checklist')).toHaveCount(0);
  // Same plan, same files, same salt: the data fingerprint the unit test locks.
  await expect(page.getByTestId('data-sha')).toContainText(FIXTURE.locked.versions[0]!.plan.dataSha256!);
  await page.getByRole('button', { name: 'Lock the plan' }).click();
  const dialog = page.locator('[data-question="lock-plan"]');
  await page.waitForTimeout(400);
  await dialog.getByRole('button', { name: 'Lock plan' }).click();
  await expect(page.getByTestId('plan-versions').locator('li')).toHaveCount(1);
}

async function expectResults(page: Page) {
  await page.getByRole('button', { name: 'Open results' }).click();
  await page.getByLabel('Load again: Slide list').setInputFiles(file('slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file('reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a.csv'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);
  const version = page.locator('[data-result="version"][data-version="1"]');
  const block = version.locator('[data-result="scored"]');
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(version.getByTestId('verdict-headline')).toHaveText(PINNED.verdict.headline);
  await expect(block.getByRole('heading', { level: 4 })).toHaveText(PINNED.heading);
  await expect(block.locator('[data-result="measure"]')).toHaveCount(Object.keys(PINNED.measures).length);
  for (const [id, m] of Object.entries(PINNED.measures)) {
    const row = block.locator(`[data-measure="${id}"]`);
    await expect(row.locator('[data-cell="value"]'), `${id} value`).toHaveText(m.value);
    await expect(row.locator('[data-cell="interval"]'), `${id} interval`).toHaveText(m.interval);
    await expect(row.locator('[data-cell="n"]'), `${id} n`).toHaveText(m.n);
  }
}

test('a scored Ki-67 plan set up in the form: lock it on the slide tables, then its results', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Start a plan for pathology slides' }).click();
  const plan = page.getByTestId('study-plan');
  await expect(plan.getByRole('combobox', { name: 'Evaluates' })).toHaveValue('pathology');
  // The radiology import steps are not shown for a pathology plan.
  await expect(page.getByTestId('study-cases')).toHaveCount(0);

  await plan.getByLabel('Title').fill('Ki-67 in breast biopsies, local check');
  await plan.getByLabel('Intended use').fill('Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.');
  await plan.getByLabel('Population').fill('Made-up biopsies');
  await plan.getByLabel('Sites').fill('site-1, site-2');
  await expect(plan.getByLabel('Product 1: name')).toHaveValue('Product A');
  await plan.getByLabel('Version of Product A').fill('1.0');

  await plan.getByRole('combobox', { name: /^Endpoint / }).selectOption('scored');
  const form = plan.getByTestId('plan-scoring-form');
  await expect(form.getByRole('combobox', { name: 'Scored', exact: true })).toHaveValue('ki67');
  await expect(form.getByRole('combobox', { name: /^Guideline/ })).toHaveValue('ikwg-ki67:2021');
  await expect(form.getByTestId('plan-cutoff')).toHaveCount(2);
  await expect(form.getByLabel('Cut-off 1 in percent')).toHaveValue('5');
  await expect(form.getByLabel('Cut-off 2 in percent')).toHaveValue('30');
  await expect(form.getByRole('radio', { name: 'Primary cut-off' }).nth(1)).toBeChecked();
  await form.getByLabel('Antibody clone').fill('MIB-1');
  await form.getByLabel('Staining platform and protocol').fill('Automated stainer, laboratory protocol 4');
  await form.getByLabel('Tissue and specimen').fill('Breast, invasive carcinoma, core biopsy');
  await expectWords(plan.getByTestId('plan-scoring'));
  // No threshold: the cut-offs are the operating points. No target: no verdict. Intention-to-diagnose by default.
  await expect(plan.getByLabel('Threshold for Product A')).toHaveCount(0);
  await expect(plan.getByLabel('Target in percent (optional)')).toHaveValue('');
  await expect(plan.getByRole('combobox', { name: 'Slides with no output' })).toHaveValue('intention-to-diagnose');

  await expect(page.getByTestId('lock-checklist')).toContainText('Load the slide list, reference, scores of Product A.');
  await loadTables(plan);
  await lock(page);
  await expectWords(page.getByTestId('plan-scoring'));
  await expectResults(page);
});

test('a plan file: a wrong field is refused by name; the Ki-67 file is summarised, arrives as a draft, saves again unchanged and locks', async ({ page }) => {
  await open(page);
  const plan = page.getByTestId('study-plan');
  const bad = { ...FIXTURE.draft.draft, alpha: 0.9, colour: 'red' };
  await plan.getByLabel('Load a plan file').setInputFiles({ name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bad)) });
  await expect(plan.getByTestId('plan-file-problems').locator('li')).toHaveText(['Field colour: TAMIAS plans have no such field. Remove it from the file.', 'Field alpha: Must be at most 0.5.']);
  await expect(page.locator('[data-question="load-plan-file"]')).toHaveCount(0);

  // The locked plan's file: its lock fields are cleared, so it loads as a draft.
  const lockedFile = JSON.stringify(FIXTURE.locked.versions[0]!.plan, null, 2);
  await plan.getByLabel('Load a plan file').setInputFiles({ name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(lockedFile) });
  const dialog = page.locator('[data-question="load-plan-file"]');
  await expect(dialog).toBeVisible();
  const summary = dialog.getByTestId('plan-file-summary');
  await expect(summary.locator('[data-field="Title"] dd')).toHaveText('Ki-67 in breast biopsies, local check');
  await expect(summary.locator('[data-field="Evaluates"] dd')).toHaveText('Pathology slides');
  await expect(summary.locator('[data-field="Products"] dd')).toHaveText('Product A 1.0 (under test)');
  await expect(summary.locator('[data-field="Endpoint kind"] dd')).toHaveText('Scored, continuous: read at the cut-offs');
  await expect(summary.locator('[data-field="Cut-offs"] dd')).toHaveText('5%: 5% or less against above 5%; 30% (primary): 30% or more against below 30%');
  await expect(dialog.getByTestId('plan-file-cleared')).toBeVisible();
  await expect(dialog).toContainText('Nothing in the plan is missing. The lock also needs the data.');
  await page.waitForTimeout(400);
  await dialog.getByRole('button', { name: 'Use this plan' }).click();

  // A draft: the form, no versions, no lock hash.
  await expect(plan.getByLabel('Title')).toHaveValue('Ki-67 in breast biopsies, local check');
  await expect(page.getByTestId('plan-versions')).toHaveCount(0);
  await expect(page.getByTestId('lock-sha')).toHaveCount(0);
  await expectWords(plan.getByTestId('plan-scoring'));
  await expect(page.getByTestId('draft-status')).toHaveAttribute('data-state', 'saved');

  // Saved again, it is the draft plan, field for field.
  const download = page.waitForEvent('download');
  await plan.getByRole('button', { name: 'Save plan file' }).click();
  const d = await download;
  expect(d.suggestedFilename()).toBe('analysis-plan.json');
  const saved = JSON.parse(readFileSync(await d.path(), 'utf8')) as Plan;
  expect(saved).toEqual(FIXTURE.draft.draft);

  await loadTables(plan);
  await lock(page);
  await expectResults(page);
});
