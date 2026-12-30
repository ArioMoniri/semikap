import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { openChestCt, waitForViewer } from './fixtures/ohif';

/**
 * "Choose model files" in Review › Segment (#127 follow-up): one file
 * dialog, opened by the person's own click, takes the manifest, the encoder
 * and the decoder at once, in any order. A browser may refuse a file dialog
 * a page opens without a fresh click, so the app never opens a second one by
 * itself: when a file is missing it says which, and "Choose the missing
 * file" opens the dialog again from a click. With the stand-in SAM pair of
 * examples/sam-stub/, on the chest CT that ships with the app.
 */

const STUB = 'examples/sam-stub';
const SAM_STUB_NAME = 'SAM test stub (draws the prompts)';
const file = (name: string) => ({ name, mimeType: name.endsWith('.json') ? 'application/json' : 'application/octet-stream', buffer: readFileSync(`${STUB}/${name}`) });

/** Click `button` and give the one file dialog it opens these files; fails when the click opens no dialog. */
async function chooseThrough(page: Page, button: Locator, names: string[]): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10_000 }), button.click()]);
  if (names.length > 1) expect(chooser.isMultiple(), 'the dialog takes several files').toBe(true);
  await chooser.setFiles(names.map(file));
}

test.beforeEach(async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
});

test('one dialog takes the manifest, the encoder and the decoder at once, in any order', async ({ page }) => {
  let dialogs = 0;
  page.on('filechooser', () => void dialogs++);
  await page.getByRole('tab', { name: 'Segment' }).click();
  const panel = page.locator('#rad-panel-segment');
  await chooseThrough(page, panel.getByRole('button', { name: 'Choose model files' }), ['decoder.onnx', 'manifest.json', 'encoder.onnx']);
  await expect(panel.getByText(SAM_STUB_NAME)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Start on this slice' })).toBeVisible();
  expect(dialogs).toBe(1);
});

test('a missing file is named, and "Choose the missing file" asks for it from a click; the model then runs on the chest CT', async ({ page }) => {
  test.setTimeout(180_000);
  await openChestCt(page);
  await page.getByRole('tab', { name: 'Segment' }).click();
  const panel = page.locator('#rad-panel-segment');
  await chooseThrough(page, panel.getByRole('button', { name: 'Choose model files' }), ['manifest.json', 'encoder.onnx']);
  await expect(panel.getByText('Still needed: the decoder (.onnx).')).toBeVisible();
  await expect(panel.getByText(SAM_STUB_NAME)).toHaveCount(0);
  // Nothing opens by itself: the next dialog waits for the click.
  await chooseThrough(page, panel.getByRole('button', { name: 'Choose the missing file' }), ['decoder.onnx']);
  await expect(panel.getByText(SAM_STUB_NAME)).toBeVisible();
  await expect(panel.getByText(/Still needed/)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Start on this slice' }).click();
  await expect(panel.getByText(/^Axial slice \d+\./)).toBeVisible({ timeout: 60_000 });
});

test('files that are not a SAM model are named, and nothing is loaded', async ({ page }) => {
  await page.getByRole('tab', { name: 'Segment' }).click();
  const panel = page.locator('#rad-panel-segment');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel.getByRole('button', { name: 'Choose model files' }).click()]);
  await chooser.setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a model') }]);
  await expect(panel.getByText('Still needed: the manifest (.json), the encoder (.onnx) and the decoder (.onnx).')).toBeVisible();
  await expect(panel.getByText('Not used: notes.txt.')).toBeVisible();
  await expect(panel.getByText(SAM_STUB_NAME)).toHaveCount(0);
});
