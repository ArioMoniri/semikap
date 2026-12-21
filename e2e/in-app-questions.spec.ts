import { expect, test, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { drawByHand, dropFiles, example, ohifFrame, openCtAvm, shippedExampleRow, waitForViewer } from './fixtures/ohif';

/**
 * #234: the questions before closing a study with unsaved work and before
 * deleting a profile are dialogs of the app, not window.confirm (the macOS
 * desktop app answers that with Cancel without showing anything). Cancel
 * changes nothing; the action button does what it says.
 *
 * Real images: examples/CT_AVM.nii.gz and the chest CT that comes with the app.
 */

test.use({ serviceWorkers: 'block' });

/** A browser dialog would mean window.confirm is back: fail on it. */
function noBrowserQuestions(page: Page): string[] {
  const asked: string[] = [];
  page.on('dialog', (d) => {
    if (d.type() === 'beforeunload') return void d.accept();
    asked.push(`${d.type()}: ${d.message()}`);
    void d.dismiss();
  });
  return asked;
}

/** Whether the page would ask before leaving (unsaved work), read without leaving. */
async function hasUnsavedWork(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
}

test('opening another study with a mask not exported asks in the app; Cancel keeps the study, Close study opens the new one', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const browserAsked = noBrowserQuestions(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openCtAvm(page);
  await drawByHand(frame, 'Hand drawn', [{ index: 1, slices: [40, 41, 42], x: [100, 119], y: [80, 99] }]);
  const study = page.getByRole('status', { name: 'Study' });
  await expect.poll(() => hasUnsavedWork(page)).toBe(true);

  const question = page.getByRole('alertdialog', { name: 'Close the open study?' });
  await page.getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await shippedExampleRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true }).click();
  await expect(question).toBeVisible();
  await expect(question).toContainText('The open study has 1 segmentation. Opening another study closes it; export what you need first.');
  // Cancel has focus first: Enter never closes the study by accident.
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  await expect(study).toContainText('CT_AVM.nii.gz');
  expect(await hasUnsavedWork(page)).toBe(true);
  const kept = await (await ohifFrame(page)).evaluate(
    () => (window as unknown as { services: { segmentationService: { getSegmentations(): unknown[] } } }).services.segmentationService.getSegmentations().length
  );
  expect(kept).toBe(1);

  // Dropped files ask the same; this time Close study.
  await dropFiles(page.getByTestId('image-dropzone'), [example(EXAMPLE_CT.repoPath.slice('examples/'.length))]);
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Close study' }).click();
  await expect(question).toHaveCount(0);
  await expect(study).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  await expect.poll(() => hasUnsavedWork(page)).toBe(false);
  expect(browserAsked).toEqual([]);
});

test('deleting a profile asks in the app; Cancel keeps it, Delete profile removes it', async ({ page }) => {
  const browserAsked = noBrowserQuestions(page);
  await page.goto('/#/home');
  const menu = page.getByRole('dialog', { name: 'Profiles' });
  const openMenu = async () => {
    if (!(await menu.isVisible())) await page.getByRole('button', { name: /^Profile: / }).click();
    await expect(menu).toBeVisible();
  };
  await openMenu();
  await menu.getByLabel('New profile name').fill('Reader2');
  await menu.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('button', { name: 'Profile: Reader2' })).toBeVisible();
  await openMenu();
  await menu.getByRole('button', { name: 'Local', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();

  const question = page.getByRole('alertdialog', { name: 'Delete the profile Reader2?' });
  await openMenu();
  await menu.getByRole('button', { name: 'Delete profile Reader2' }).click();
  await expect(question).toBeVisible();
  await expect(question).toContainText('This cannot be undone.');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  await openMenu();
  await expect(menu.getByRole('button', { name: 'Reader2', exact: true })).toBeVisible();

  await menu.getByRole('button', { name: 'Delete profile Reader2' }).click();
  await question.getByRole('button', { name: 'Delete profile' }).click();
  await expect(question).toHaveCount(0);
  await openMenu();
  await expect(menu.getByRole('button', { name: 'Reader2', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('button', { name: 'Local', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();
  expect(browserAsked).toEqual([]);
});
