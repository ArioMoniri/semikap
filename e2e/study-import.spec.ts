import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

/*
 * Evaluate › Product evaluation (#258, slice D1). A case list, a reference
 * and two products (one CSV with boxes, one Excel file) from
 * e2e/fixtures/study-import: 24 made-up pseudonymous CT exams of 18
 * patients; the boxes lie on axial slices of the shipped real chest CT.
 * Before a plan is locked the page shows data checks only (strict review
 * T2): no sensitivity, specificity, AUC, percentages, scores or box counts.
 */
const DIR = 'e2e/fixtures/study-import';
const file = (name: string, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(`${DIR}/${name}`) });
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

test('imports a case list, a reference and two products and shows the same-exams checks, with no outcome numbers', async ({ page }) => {
  await page.goto('/#/evaluate/study');
  await expect(page.getByRole('heading', { name: 'Product evaluation', level: 1 })).toBeVisible();

  // One step at a time: only the case list until it is read.
  await expect(page.getByTestId('study-reference')).toHaveCount(0);
  await page.getByTestId('study-cases').setInputFiles(file('cases.csv'));
  await expect(page.getByLabel('Outputs of product 1')).toHaveCount(0);
  await page.getByTestId('study-reference').setInputFiles(file('reference.tsv', 'text/tab-separated-values'));
  await page.getByLabel('Outputs of product 1').setInputFiles(file('product-a.csv'));
  // Box files are optional: each opens from its own button.
  await page.getByRole('button', { name: 'Add boxes for product 1' }).click();
  await page.getByLabel('Boxes of product 1').setInputFiles(file('product-a-boxes.csv'));
  await page.getByRole('button', { name: 'Add a product' }).click();
  await page.getByLabel('Product 2 name').fill('Product B');
  await page.getByLabel('Outputs of product 2').setInputFiles(file('product-b.xlsx', XLSX));

  const report = page.getByTestId('same-exams-report');
  await expect(report).toBeVisible();
  await expect(report).toContainText('24 exams, 18 patients');
  await expect(page.getByTestId('same-exams')).toContainText('22 exams of 24');
  await expect(report).toContainText('8 positive, 15 negative, 1 not known, 0 with no reference row');

  const products = report.getByRole('table', { name: 'Outputs per product' });
  await expect(products.getByRole('row', { name: /Product A 2\.4\.1 2/ })).toBeVisible();
  await expect(products.getByRole('row', { name: /Product B — 0/ })).toBeVisible();
  const files = report.getByRole('table', { name: 'Checks per file' });
  // Product B's Excel file has one exam that is not in the case list (row 26).
  await expect(files.getByRole('row', { name: /Outputs of Product B 25 0 1 \(rows 26\) 0/ })).toBeVisible();
  // A box file shows no row count: a product's box count is an outcome.
  await expect(files.getByRole('row', { name: /Boxes of Product A — 0 0 0/ })).toBeVisible();

  // Pseudonymous ids such as PT-001 raise no identifier warning.
  await expect(page.getByTestId('identifier-scan')).toHaveCount(0);

  // Fingerprints: a bytes and a content SHA-256 per file.
  await report.getByText('File fingerprints (SHA-256)').click();
  await expect(report.getByRole('table', { name: 'File fingerprints' }).getByRole('row')).toHaveCount(6);

  // No outcome numbers and no raw ids anywhere on the page.
  const text = (await page.locator('main[data-view="evaluate"]').innerText()).toLowerCase();
  for (const word of ['sensitivity', 'specificity', 'auc', 'false alarm', 'mcnemar', 'delong', '%', 'ex-01000', 'pt-001', 'ex-09999', 'slice-18']) {
    expect(text, word).not.toContain(word);
  }
  // No product score from the files is on screen.
  for (const score of ['0.797', '0.426', '0.12']) expect(text).not.toContain(score);
  await expect(page.locator('[data-result]')).toHaveCount(0);
});

test('lists refused identifier columns and warns about ids that look like record numbers', async ({ page }) => {
  await page.goto('/#/evaluate/study');
  const cases = ['exam_id,patient_id,patient_name,site', '1234567,PT-1,Doe,site-a', 'EX-2,PT-2,Roe,site-b', ''].join('\n');
  await page.getByTestId('study-cases').setInputFiles({ name: 'cases.csv', mimeType: 'text/csv', buffer: Buffer.from(cases) });
  await page.getByTestId('study-reference').setInputFiles({ name: 'r.csv', mimeType: 'text/csv', buffer: Buffer.from('exam,label\n1234567,1\nEX-2,0\n') });
  await page.getByLabel('Outputs of product 1').setInputFiles({ name: 'o.csv', mimeType: 'text/csv', buffer: Buffer.from('exam,score\n1234567,0.9\nEX-2,0.1\n') });
  const scan = page.getByTestId('identifier-scan');
  await expect(scan).toContainText('1 exam id looks like record numbers');
  await expect(scan).toContainText('Case list: Column 3 ("patient_name") was not imported');
  const text = await page.locator('main[data-view="evaluate"]').innerText();
  expect(text).not.toContain('Doe');
  expect(text).not.toContain('1234567');
});

test('reads COCO reference boxes on the real chest CT, and names the file, row and fix of a box outside the image', async ({ page }) => {
  // tests/fixtures/geometry: lung outlines drawn from slices 18, 21 and 24 of the shipped chest CT
  // (COCO), and a TAMIAS box file whose row 5 reaches 4 px past the 256-pixel-wide image.
  const geo = (name: string, mimeType: string) => ({ name, mimeType, buffer: readFileSync(`tests/fixtures/geometry/${name}`) });
  await page.goto('/#/evaluate/study');
  await page.getByTestId('study-cases').setInputFiles(file('cases.csv'));
  await page.getByTestId('study-reference').setInputFiles(file('reference.tsv', 'text/tab-separated-values'));
  await page.getByLabel('Outputs of product 1').setInputFiles(file('product-a.csv'));
  await page.getByRole('button', { name: 'Add reference boxes' }).click();
  await page.getByLabel('Reference boxes').setInputFiles(geo('coco-chest-ct.json', 'application/json'));
  const report = page.getByTestId('same-exams-report');
  const files = report.getByRole('table', { name: 'Checks per file' });
  await expect(files.getByRole('row', { name: /^Reference boxes — 0 0 0$/ })).toBeVisible();
  // No geometry message names the COCO file: it has no error and no warning.
  expect(await report.innerText()).not.toMatch(/Reference boxes[,:]/);
  // The COCO image file names are not shown or kept.
  expect(await page.locator('main[data-view="evaluate"]').innerText()).not.toContain('chest_ct_z018');

  await page.getByRole('button', { name: 'Add boxes for product 1' }).click();
  await page.getByLabel('Boxes of product 1').setInputFiles(geo('errors/e04-outside-image.csv', 'text/csv'));
  await expect(page.getByTestId('study-blocking')).toContainText(
    'Boxes of Product A, row 5: the box lies outside the image (4 px beyond its 256 × 196 pixels). Check the image size and the frame (px or normalized, xyxy or xywh).',
  );
  await expect(page.getByTestId('study-warnings')).toContainText('Boxes of Product A, row 4: the box lies up to 0.5 px outside the image; it was clipped to the image.');
  await expect(files.getByRole('row', { name: /^Boxes of Product A — 0 0 .*5/ })).toBeVisible();
});
