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

/** Open the profile menu (a click on its button toggles it; a switch closes it a moment later). */
async function openProfiles(page: Page): Promise<void> {
  const menu = page.getByRole('dialog', { name: 'Profiles' });
  await expect(async () => {
    if (!(await menu.isVisible())) await page.getByRole('button', { name: /^Profile: / }).click();
    await expect(menu).toBeVisible({ timeout: 1000 });
  }).toPass();
}

/** Create Reader2 (which switches to it), then switch back to Local; the menu is closed after. */
async function createReader2(page: Page): Promise<void> {
  const menu = page.getByRole('dialog', { name: 'Profiles' });
  await openProfiles(page);
  await menu.getByLabel('New profile name').fill('Reader2');
  await menu.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('button', { name: 'Profile: Reader2' })).toBeVisible();
  // A switch closes the menu once the profile's results are read.
  await expect(menu).toHaveCount(0);
  await openProfiles(page);
  await menu.getByRole('button', { name: 'Local', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();
  await expect(menu).toHaveCount(0);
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

  const question = page.getByRole('alertdialog', { name: `Open ${EXAMPLE_CT.fileName} and close the open study?` });
  await page.getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await shippedExampleRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true }).click();
  await expect(question).toBeVisible();
  await expect(question).toContainText('The open study has 1 segmentation. It is closed too; export what you need first.');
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

  // Asked again; this time Close study.
  await shippedExampleRow(page).getByRole('button', { name: `Open ${EXAMPLE_CT.rowName}`, exact: true }).click();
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
  const openMenu = () => openProfiles(page);
  await createReader2(page);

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
  // The row that asked is gone: focus is on the profile menu's button.
  await expect(page.getByRole('button', { name: /^Profile: / })).toBeFocused();
  await openMenu();
  await expect(menu.getByRole('button', { name: 'Reader2', exact: true })).toHaveCount(0);
  await expect(menu.getByRole('button', { name: 'Delete profile Local' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();
  expect(browserAsked).toEqual([]);
});

test('a double-click on the first question never confirms the destructive question after it; the profile is kept (#234 review)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const browserAsked = noBrowserQuestions(page);
  // Reader2 exists; Local is active.
  await page.goto('/#/home');
  const menu = page.getByRole('dialog', { name: 'Profiles' });
  await createReader2(page);

  // A mask not exported on CT_AVM.
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openCtAvm(page);
  await drawByHand(frame, 'Hand drawn', [{ index: 1, slices: [40, 41, 42], x: [100, 119], y: [80, 99] }]);
  await expect.poll(() => hasUnsavedWork(page)).toBe(true);
  await page.getByRole('tab', { name: 'Open' }).click();

  // Two questions in a row: opening the chest CT (Close study), then deleting Reader2 (Delete profile).
  await openProfiles(page);
  await dropFiles(page.getByTestId('image-dropzone'), [{ ...example(EXAMPLE_CT.repoPath.slice('examples/'.length)), name: EXAMPLE_CT.fileName }]);
  const first = page.getByRole('alertdialog', { name: `Open ${EXAMPLE_CT.fileName} and close the open study?` });
  await expect(first).toBeVisible();
  // The menu behind is inert; its delete button is pressed by script, as a click that arrived late would.
  await page.locator('[aria-label="Delete profile Reader2"]').dispatchEvent('click');
  const second = page.getByRole('alertdialog', { name: 'Delete the profile Reader2?' });
  // It waits for its turn.
  await expect(first).toBeVisible();
  await expect(second).toHaveCount(0);

  // The second click of the double-click, wherever its button lands: pressed the moment the
  // second question appears, by pointer and by Enter.
  await page.evaluate(() => {
    const press = (d: Element) => {
      const b = d.querySelector('[data-answer="confirm"]') as HTMLElement | null;
      b?.click();
      b?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of Array.from(r.addedNodes)) {
          const d = n instanceof Element ? (n.matches('[data-question="delete-profile"]') ? n : n.querySelector('[data-question="delete-profile"]')) : null;
          if (d) press(d);
        }
    }).observe(document.body, { childList: true, subtree: true });
  });
  const closeStudy = first.getByRole('button', { name: 'Close study' });
  await expect(closeStudy).not.toHaveAttribute('aria-disabled', 'true');
  await closeStudy.dblclick();

  // The chest CT opens; the profile question is still asked, not answered.
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  await page.waitForTimeout(600);
  const kept = async () =>
    page.evaluate(() => (JSON.parse(localStorage.getItem('tamias.profiles.v1') ?? '[]') as { name: string }[]).some((p) => p.name === 'Reader2'));
  expect(await kept()).toBe(true);
  if (await second.isVisible()) await second.getByRole('button', { name: 'Cancel' }).click();
  await expect(second).toHaveCount(0);
  await openProfiles(page);
  await expect(menu.getByRole('button', { name: 'Reader2', exact: true })).toBeVisible();
  expect(await kept()).toBe(true);
  expect(browserAsked).toEqual([]);
});
