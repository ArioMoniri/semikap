import { expect, test, type Page } from '@playwright/test';

/**
 * Local slide library (#377), end to end, on real slides: the bundled example
 * (a CPTAC-COAD H&E JPEG, CC BY 4.0) with its tissue model, and the IDC GTEx
 * DICOM whole-slide fixture (CC BY 4.0, test markers in its header). Both are
 * added from Pathology, the example is scored by a model run, the list is
 * ordered by that score, moved through the worklist, tagged and filtered, and
 * a slide chosen in the library is checked by SHA-256 when it opens. No file
 * name or header marker appears in the library.
 */

test.use({ serviceWorkers: 'block' });

const DIR = 'tests/fixtures/pathology/dicom-wsi';
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const slideMeta = (page: Page) => page.getByRole('status', { name: 'Slide metadata' });

async function openExample(page: Page) {
  await panel(page).getByRole('tab', { name: 'Open' }).click();
  await panel(page).getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(slideMeta(page)).toContainText('µm/px', { timeout: 30_000 });
}

async function openDicom(page: Page) {
  await panel(page).getByRole('tab', { name: 'Open' }).click();
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles([`${DIR}/gtex/level-0.dcm`, `${DIR}/gtex/level-1.dcm`]);
  await expect(slideMeta(page)).toContainText('0.494 µm/px', { timeout: 30_000 });
}

const card = (page: Page) => page.getByTestId('pathology-library-card');

test('slides are added, scored, ordered, tracked and reopened by SHA-256', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();

  await openExample(page);
  await card(page).getByRole('button', { name: /^Add to slide library as slide-[0-9a-f]{12}$/ }).click();
  await expect(card(page)).toContainText(/In the slide library as slide-[0-9a-f]{12}/);
  const exampleName = /slide-[0-9a-f]{12}/.exec(await card(page).innerText())![0];
  // A run on a slide in the library records its score.
  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await panel(page).getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(panel(page).getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });

  await openDicom(page);
  await card(page).getByRole('button', { name: /^Add to slide library as / }).click();
  await expect(card(page)).toContainText('In the slide library as');
  const dicomName = /slide-[0-9a-f]{12}/.exec(await card(page).innerText())![0];
  expect(dicomName).not.toBe(exampleName);

  await page.goto('/#/library/slides');
  const lib = page.getByTestId('slide-library');
  await expect(lib.getByTestId('slide-row')).toHaveCount(2);
  const text = await lib.innerText();
  expect(text).not.toMatch(/SENTINEL|level-0|colon_he_cptac_coad|\.dcm|\.jpg/);

  // Priority: order by the tissue model's score, the scored slide first.
  const order = lib.getByRole('combobox', { name: 'Order' });
  const option = order.locator('option', { hasText: /^Priority: / });
  await expect(option).toHaveCount(1);
  await order.selectOption({ label: (await option.innerText()).trim() });
  await expect(lib.getByTestId('slide-row').first()).toHaveAttribute('data-slide', exampleName);
  const score = Number(await lib.getByTestId('slide-row').first().getByTestId('slide-score').innerText());
  expect(score).toBeGreaterThan(0.05);
  expect(score).toBeLessThan(1);
  await expect(lib.getByTestId('slide-row').nth(1).getByTestId('slide-score')).toHaveText('None');

  // Worklist status, study and tag, then the filters.
  const dicomRow = lib.locator(`[data-slide="${dicomName}"]`);
  await dicomRow.getByRole('combobox', { name: `Status of ${dicomName}` }).selectOption({ label: 'In review' });
  await expect(dicomRow.getByRole('combobox', { name: `Status of ${dicomName}` })).toHaveValue('in-review');
  await dicomRow.getByRole('button', { name: dicomName }).click();
  await dicomRow.getByRole('textbox', { name: 'Study name' }).fill('Colon set');
  await dicomRow.getByRole('button', { name: 'Set study' }).click();
  await dicomRow.getByRole('textbox', { name: 'New tag' }).fill('recut');
  await dicomRow.getByRole('button', { name: 'Add tag' }).click();
  await expect(dicomRow).toContainText('Colon set');
  await expect(dicomRow.getByRole('combobox', { name: `Status of ${dicomName}` })).toHaveValue('in-review');
  await lib.getByRole('combobox', { name: 'Filter by status' }).selectOption({ label: 'In review' });
  await expect(lib.getByTestId('slide-row')).toHaveCount(1);
  await lib.getByRole('combobox', { name: 'Filter by status' }).selectOption({ label: 'All statuses' });
  await lib.getByRole('searchbox', { name: 'Search slides' }).fill('recut');
  await expect(lib.getByTestId('slide-row')).toHaveCount(1);
  await expect(lib.getByTestId('slide-row')).toHaveAttribute('data-slide', dicomName);

  // Kept across a reload.
  await page.reload();
  await expect(page.getByTestId('slide-library').getByTestId('slide-row')).toHaveCount(2);

  // Open in Pathology: a different file is flagged, the right one is confirmed.
  await page.getByTestId('slide-library').locator(`[data-slide="${dicomName}"]`).getByRole('button', { name: 'Open in Pathology' }).click();
  await expect(viewer(page)).toBeVisible();
  await openExample(page);
  await expect(page.getByTestId('library-slide-check')).toContainText(`This file is not ${dicomName}`);
  await openDicom(page);
  await expect(page.getByTestId('library-slide-check')).toContainText(`This is ${dicomName} from the slide library.`);
  await expect(card(page).getByRole('combobox', { name: 'Worklist status' })).toHaveValue('in-review');
});
