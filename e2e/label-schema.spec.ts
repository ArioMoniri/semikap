import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Settings > Labels: start from an example label schema, edit a label, export
 * the JSON, and import it again: the file round-trips, keeps the example's
 * codes, and the schema is still active after a reload (kept per profile).
 */

interface SchemaJson {
  schema: string;
  name: string;
  labels: Array<{ value: number; name: string; synonyms?: string[]; description?: string; category?: unknown; type?: unknown }>;
}

async function openLabels(page: Page) {
  await page.keyboard.press('Alt+Shift+0');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Labels' }).click();
  return page.locator('#settings-labels');
}

async function exportSchema(page: Page, labels: ReturnType<Page['locator']>): Promise<{ name: string; json: SchemaJson; path: string }> {
  const [download] = await Promise.all([page.waitForEvent('download'), labels.getByRole('button', { name: 'Export JSON' }).click()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), json: JSON.parse(readFileSync(path, 'utf8')) as SchemaJson, path };
}

test('an example label schema is edited, exported and imported again unchanged', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeVisible();
  let labels = await openLabels(page);
  await expect(labels).toContainText('No label schema.');

  await labels.getByLabel('Example label schema').selectOption('Abdominal organs (CT)');
  await expect(labels).toContainText('Using Abdominal organs (CT)');

  await labels.getByRole('button', { name: 'Edit labels' }).click();
  const table = labels.getByRole('table', { name: 'Labels in the schema' });
  await table.getByLabel('Name of label 1').fill('Liver parenchyma');
  await table.getByLabel('Synonyms of Liver parenchyma').fill('liver, hepar');
  await table.getByLabel('Guideline for Liver parenchyma').fill('Exclude the gallbladder and the IVC.');
  await labels.getByRole('button', { name: 'Save changes' }).click();
  await expect(labels.getByRole('status')).toContainText('Changes saved.');

  const first = await exportSchema(page, labels);
  expect(first.name).toBe('abdominal-organs-ct.labelschema.json');
  const example = JSON.parse(readFileSync(resolve('examples', 'label-schemas', 'abdominal-organs-ct.json'), 'utf8')) as SchemaJson;
  expect(first.json.schema).toBe('tamias.labelschema.v1');
  const liver = first.json.labels.find((l) => l.value === 1)!;
  expect(liver).toMatchObject({ name: 'Liver parenchyma', synonyms: ['liver', 'hepar'], description: 'Exclude the gallbladder and the IVC.' });
  // The codes are not edited in the app and come through unchanged.
  expect(liver.category).toEqual(example.labels[0]!.category);
  expect(liver.type).toEqual(example.labels[0]!.type);
  expect(first.json.labels.slice(1)).toEqual(example.labels.slice(1));

  // Stop using it, import the exported file, and export again: the same JSON.
  await labels.getByRole('button', { name: 'Stop using' }).click();
  await expect(labels).toContainText('No label schema.');
  await labels.locator('input[type=file]').setInputFiles(first.path);
  await expect(labels).toContainText('Using Abdominal organs (CT)');
  const second = await exportSchema(page, labels);
  expect(second.json).toEqual(first.json);

  // Kept for the profile across a reload.
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeVisible();
  labels = await openLabels(page);
  await expect(labels).toContainText('Using Abdominal organs (CT)');
  await labels.getByRole('button', { name: 'Edit labels' }).click();
  await expect(labels.getByRole('table', { name: 'Labels in the schema' }).getByLabel('Name of label 1')).toHaveValue('Liver parenchyma');
});
