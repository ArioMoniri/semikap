import { expect, test, type Page } from '@playwright/test';

/**
 * Pathology reader study (#376), end to end, on real slides: the bundled
 * example (CPTAC-COAD H&E, CC BY 4.0) and two IDC DICOM WSI fixtures (GTEx and
 * CPTAC-COAD, CC BY 4.0), added by file and kept by SHA-256. Two readers read
 * all three unaided, then aided with the AI's read shown; the results show
 * kappa, sensitivity and specificity, aided minus unaided, readers against
 * the AI and reading time. A second study with a 14-day washout holds
 * session 2 back.
 */

test.use({ serviceWorkers: 'block' });

const FILES = ['examples/pathology/colon_he_cptac_coad.jpg', 'tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm', 'tests/fixtures/pathology/dicom-wsi/cptac/level-0.dcm'];

async function setup(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/evaluate/reader-study');
  await expect(page.getByTestId('reader-study')).toBeVisible();
}

async function design(page: Page, title: string, washout: string, refs: string[], ai: string[]) {
  await page.getByRole('button', { name: 'New reader study' }).click();
  const form = page.getByTestId('reader-study-form');
  await form.getByLabel('Title').fill(title);
  await form.getByLabel('Washout (days)').fill(washout);
  await form.getByLabel('AI shown in the aided session').fill('Tissue mask 0.1.0');
  for (const f of FILES) {
    const chooser = page.waitForEvent('filechooser');
    await form.getByRole('button', { name: 'Add a slide…' }).click();
    await (await chooser).setFiles(f);
  }
  await expect(form.getByRole('row')).toHaveCount(4);
  for (let i = 0; i < 3; i++) {
    await form.getByRole('combobox', { name: `Reference for case ${i + 1}` }).selectOption(refs[i]!);
    await form.getByRole('combobox', { name: `AI read for case ${i + 1}` }).selectOption(ai[i]!);
  }
  expect(await form.innerText()).not.toMatch(/colon_he|level-0|\.dcm|\.jpg/);
  await form.getByRole('button', { name: 'Save design' }).click();
  await page.getByRole('button', { name: 'Lock the design' }).click();
  await expect(page.getByTestId('reader-study-lock')).toContainText(/Design lock [0-9a-f]{64}/);
}

async function readSession(page: Page, reader: string, answer: (caseId: string) => string, aided: boolean) {
  const desk = page.getByTestId('reading-desk');
  await desk.getByRole('combobox', { name: 'Reader' }).selectOption(reader);
  for (let i = 0; i < 3; i++) {
    await desk.getByRole('button', { name: 'Start the next case' }).click();
    const c = desk.getByTestId('reader-case');
    const id = /Case \d/.exec(await c.innerText())![0];
    await expect(desk.getByTestId('reader-ai')).toHaveCount(aided ? 1 : 0);
    await c.getByRole('combobox', { name: 'Your read' }).selectOption(answer(id));
    await c.getByRole('button', { name: 'Record read' }).click();
    await expect(desk.getByTestId('reader-progress')).toContainText(i < 2 ? `${i + 1} of 3 read` : /of 3 read/);
  }
}

test('two readers read unaided then aided; the results show agreement, accuracy, the AI and time', async ({ page }) => {
  test.setTimeout(120_000);
  await setup(page);
  // Reference yes, no, yes; the AI yes, no, no.
  await design(page, 'Tumour present', '0', ['yes', 'no', 'yes'], ['yes', 'no', 'no']);
  const ref: Record<string, string> = { 'Case 1': 'yes', 'Case 2': 'no', 'Case 3': 'yes' };
  await readSession(page, 'Reader 1', (id) => ref[id]!, false);
  await readSession(page, 'Reader 2', (id) => (id === 'Case 3' ? 'no' : ref[id]!), false);
  await readSession(page, 'Reader 1', (id) => ref[id]!, true);
  await readSession(page, 'Reader 2', (id) => ref[id]!, true);
  await expect(page.getByTestId('reader-gate')).toHaveText('Session 2 is finished.');

  const results = page.getByTestId('reader-study-results');
  await expect(results.getByTestId('agreement-session-2')).toContainText('2 of 2');
  // Aided, both readers agree on every case: kappa 1.
  await expect(results.getByTestId('agreement-session-2')).toContainText('1.000');
  await expect(results.getByTestId('reader-accuracy')).toHaveCount(4);
  // Reader 2 unaided: 1 of 2 positives found.
  await expect(results.getByTestId('reader-accuracy').filter({ hasText: 'Reader 2' }).filter({ hasText: 'Unaided' })).toContainText('1/2 = 0.500');
  await expect(results.getByTestId('aided-effect').filter({ hasText: 'Reader 2' })).toContainText('+0.500');
  await expect(results.getByTestId('readers-vs-ai')).toHaveCount(2);
  await expect(results.getByTestId('reader-timing')).toHaveCount(4);
  expect(await page.getByTestId('reader-study').innerText()).not.toMatch(/colon_he|level-0|SENTINEL/);
});

test('session 2 waits for the washout', async ({ page }) => {
  await setup(page);
  await design(page, 'Washout check', '14', ['yes', 'no', 'yes'], ['yes', 'no', 'yes']);
  await readSession(page, 'Reader 1', () => 'yes', false);
  await expect(page.getByTestId('reader-gate')).toContainText('The washout ends at');
});
