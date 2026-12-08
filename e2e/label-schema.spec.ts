import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Library › Label lists (#94): add an example list, edit labels in place,
 * reorder with the keyboard, export the JSON and import it again as a second
 * list. Lists are kept per profile across a reload. The old Settings address
 * opens the page, and Settings keeps one row that links to it.
 */

interface SchemaJson {
  schema: string;
  name: string;
  labels: Array<{ value: number; name: string; retired?: boolean; description?: string; category?: unknown; type?: unknown }>;
}

const region = (page: Page) => page.getByRole('region', { name: 'Label lists' });
const details = (page: Page) => page.getByTestId('label-list-details');
const listTable = (page: Page) => page.getByRole('table', { name: 'Label lists' });
const labelOrder = (page: Page) =>
  details(page)
    .getByTestId('list-label')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-label-name')));

async function exportList(page: Page): Promise<{ name: string; json: SchemaJson; path: string }> {
  const [download] = await Promise.all([page.waitForEvent('download'), details(page).getByRole('button', { name: 'Export JSON' }).click()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), json: JSON.parse(readFileSync(path, 'utf8')) as SchemaJson, path };
}

test('an example list is added, edited, reordered with the keyboard, exported and imported again', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/library/labels');
  await expect(page.getByRole('heading', { level: 1, name: 'Label lists' })).toBeVisible();
  await expect(region(page)).toContainText('No label lists yet');

  await region(page).getByRole('button', { name: 'Abdominal organs (CT)' }).click();
  const row = listTable(page).getByRole('row', { name: /Abdominal organs/ });
  await expect(row).toContainText('6');
  await expect(row).toContainText('Review and Evaluate');
  await expect(details(page)).toBeVisible();
  // No code in this example is marked for checking (the Brain AVM list has one; see below).
  await expect(details(page)).toContainText('No codes to check');

  // Edit in place: name and guideline are saved when the field is left.
  await details(page).getByLabel('Name of label 1').fill('Liver parenchyma');
  await details(page).getByLabel('Name of label 1').press('Tab');
  await details(page).getByLabel('Guideline for Liver parenchyma').fill('Exclude the gallbladder and the IVC.');
  await details(page).getByLabel('Guideline for Liver parenchyma').press('Tab');
  await expect(details(page).getByRole('status')).toContainText('Saved');

  // Reorder with the keyboard: the handle moves with the arrow keys, the buttons with Enter.
  expect(await labelOrder(page)).toEqual(['Liver parenchyma', 'Spleen', 'Right kidney', 'Left kidney', 'Pancreas', 'Hepatic vessels']);
  await details(page).getByRole('button', { name: 'Reorder Right kidney' }).focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => labelOrder(page)).toEqual(['Liver parenchyma', 'Right kidney', 'Spleen', 'Left kidney', 'Pancreas', 'Hepatic vessels']);
  await expect(details(page).getByRole('button', { name: 'Reorder Right kidney' })).toBeFocused();
  await expect(details(page).getByRole('status')).toHaveText('Right kidney moved to 2 of 6.');
  await details(page).getByRole('button', { name: 'Move Liver parenchyma down' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => labelOrder(page)).toEqual(['Right kidney', 'Liver parenchyma', 'Spleen', 'Left kidney', 'Pancreas', 'Hepatic vessels']);

  // Retire, not delete: the label leaves the list, its value stays reserved.
  // Undo, for 10 seconds, puts it back where it was.
  await details(page).getByRole('button', { name: 'Retire Spleen' }).click();
  await expect.poll(() => labelOrder(page)).toEqual(['Right kidney', 'Liver parenchyma', 'Left kidney', 'Pancreas', 'Hepatic vessels']);
  await page.getByRole('status').filter({ hasText: 'Retired Spleen.' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => labelOrder(page)).toEqual(['Right kidney', 'Liver parenchyma', 'Spleen', 'Left kidney', 'Pancreas', 'Hepatic vessels']);
  await details(page).getByRole('button', { name: 'Retire Hepatic vessels' }).click();
  await expect.poll(() => labelOrder(page)).toEqual(['Right kidney', 'Liver parenchyma', 'Spleen', 'Left kidney', 'Pancreas']);
  // Retired labels are listed, folded, under their count.
  await details(page).getByRole('button', { name: /Retired labels/ }).click();
  await expect(details(page).getByRole('list', { name: 'Retired labels' })).toContainText('Hepatic vessels');

  const first = await exportList(page);
  expect(first.name).toBe('abdominal-organs-ct.labelschema.json');
  const example = JSON.parse(readFileSync(resolve('examples', 'label-schemas', 'abdominal-organs-ct.json'), 'utf8')) as SchemaJson;
  expect(first.json.schema).toBe('tamias.labelschema.v1');
  const liver = first.json.labels.find((l) => l.value === 1)!;
  expect(liver).toMatchObject({ name: 'Liver parenchyma', description: 'Exclude the gallbladder and the IVC.' });
  // The old name stays as a synonym, so files and segments named "Liver" still match.
  expect((liver as { synonyms?: string[] }).synonyms).toContain('Liver');
  expect(liver.category).toEqual(example.labels[0]!.category);
  expect(liver.type).toEqual(example.labels[0]!.type);
  expect(first.json.labels.find((l) => l.value === 6)).toMatchObject({ name: 'Hepatic vessels', retired: true });

  // Import the file: a second list with its own name; the first stays active.
  await region(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Import a file…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a label list' });
  await expect(sheet.getByRole('button', { name: 'Choose file…' })).toBeFocused();
  await sheet.getByTestId('label-list-file').setInputFiles(first.path);
  await expect(sheet).toBeHidden();
  const second = listTable(page).getByRole('row', { name: /Abdominal organs \(CT\) 2/ });
  await expect(second).toBeVisible();
  await expect(second).not.toContainText('Review and Evaluate');

  // Kept for the profile across a reload, with the order.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Label lists' })).toBeVisible();
  await listTable(page).getByRole('button', { name: 'Abdominal organs (CT)', exact: true }).click();
  await expect.poll(() => labelOrder(page)).toEqual(['Right kidney', 'Liver parenchyma', 'Spleen', 'Left kidney', 'Pancreas']);
  expect(errors).toEqual([]);
});

test('the old Settings address opens Label lists, and Settings keeps one row that links there', async ({ page }) => {
  await page.goto('/#/settings/labels');
  await expect(page.getByRole('heading', { level: 1, name: 'Label lists' })).toBeVisible();
  await expect(page).toHaveURL(/#\/library\/labels$/);
  // The Brain AVM example marks one code for checking.
  await region(page).getByRole('button', { name: 'Brain AVM (CT angiography)' }).click();
  await expect(details(page)).toContainText('1 code to check');
  await details(page).getByRole('button', { name: 'Checks' }).click();
  await expect(details(page)).toContainText('AVM nidus:');

  await page.keyboard.press('Alt+Shift+0');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  const section = page.locator('#settings-labels');
  await expect(section).toContainText('Label lists are in Library');
  await section.getByRole('link', { name: 'Open Label lists' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Label lists' })).toBeVisible();
});
