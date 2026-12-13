import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { addModelInReview, example, openCtAvm, waitForViewer, type DropFile } from './fixtures/ohif';

/**
 * Label mapping for a model run (#128). A model of several labels under the
 * active label list opens "Match labels" on Run: unmatched rows first, a
 * wrong match fixed, two model labels merged into one, a label left empty.
 * The result carries the list's names and values. The mapping is kept for
 * the model and the list, so the next run starts at once, and the Run
 * options say "Mapping saved" with a way back in. With no label list, or a
 * one-label model, Run starts as it always did.
 *
 * Everything runs on the real example scan, examples/CT_AVM.nii.gz (a head
 * and neck CT angiogram), under the example list "Brain AVM (CT
 * angiography)". The model is examples/label-mapping/vessel_bands.onnx: five
 * intensity bands (about a thousand bytes of thresholds,
 * scripts/build_vessel_bands_onnx.py), on the scan's own grid. Voxel counts
 * below are those the build script prints for that scan.
 */

const VOXELS = { small: 81236, veins: 65054, arteries: 39576, nidus: 10830, bleed: 37768 };
const MODEL = 'Vessel bands (label mapping test)';
const LIST = 'Brain AVM (CT angiography)';

/** The test model, with other label names when given. */
function vesselBands(labels?: Record<number, string>): DropFile[] {
  const manifest = JSON.parse(readFileSync('examples/label-mapping/vessel_bands.json', 'utf8')) as { output: { labels: Record<string, string> } };
  if (labels) manifest.output.labels = { 0: 'background', ...labels };
  return [
    example('label-mapping/vessel_bands.onnx'),
    { name: 'vessel_bands.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ];
}

interface ViewerSegmentation {
  label: string;
  /** Segment index → name. */
  segments: Record<number, string>;
  /** Value in the label map → voxels. */
  voxels: Record<number, number>;
}

/** Every segmentation in the viewer, with its segments and the voxels per value. */
async function segmentations(frame: Frame): Promise<ViewerSegmentation[]> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      if (!w.services || !w.cornerstone) return [];
      const out: ViewerSegmentation[] = [];
      for (const seg of w.services.segmentationService.getSegmentations()) {
        const voxels: Record<number, number> = {};
        for (const id of seg.representationData.Labelmap?.imageIds ?? []) {
          const img = w.cornerstone.cache.getImage(id);
          if (!img) continue;
          const px: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
          for (let i = 0; i < px.length; i++) if (px[i]) voxels[px[i]!] = (voxels[px[i]!] ?? 0) + 1;
        }
        const segments: Record<number, string> = {};
        for (const [index, s] of Object.entries(seg.segments ?? {})) segments[Number(index)] = (s as { label: string }).label;
        out.push({ label: seg.label, segments, voxels });
      }
      return out;
    })
    .catch(() => []);
}

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Match labels' });
/** The Run options row: its title "Mapping" and its state ("saved"). */
const mappingRow = (page: Page) => page.getByRole('button', { name: /^Mapping/ });
const runButton = (page: Page) => page.getByRole('button', { name: 'Run model on this series' });
const rowNames = (page: Page) =>
  sheet(page)
    .getByTestId('mapping-row')
    .evaluateAll((rows) => rows.map((r) => `${r.getAttribute('data-label-name')}: ${r.getAttribute('data-state')}`));

/** Library › Label lists: add an example list (the first list becomes the active one). */
async function addExampleList(page: Page, name: string): Promise<void> {
  await page.goto('/#/library/labels');
  await page.getByRole('region', { name: 'Label lists' }).getByRole('button', { name }).click();
  await expect(page.getByRole('table', { name: 'Label lists' }).getByRole('row', { name: new RegExp(name.replace(/[()]/g, '\\$&')) })).toContainText('Review and Evaluate');
}

/** Review › Radiology: the real example CT open, the Run step shown. */
async function openRealScan(page: Page): Promise<Frame> {
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const frame = await openCtAvm(page);
  await page.getByRole('tab', { name: 'Run' }).click();
  return frame;
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test.describe('label mapping for a model run', () => {
  test.setTimeout(300_000);

  test('Run opens the sheet under a label list; a fixed, a merged and an empty label give the list’s segments, and the mapping is kept', async ({ page }) => {
    const errors = watchErrors(page);
    await addExampleList(page, LIST);
    const frame = await openRealScan(page);
    await addModelInReview(page, vesselBands());
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });

    // Before anything is saved the Run options say so.
    await mappingRow(page).click();
    await expect(mappingRow(page)).toHaveText(/^Mapping\s*not saved$/);
    await expect(page.getByTestId('mapping-options')).toContainText(`2 of 3 matched automatically to ${LIST}`);

    // Run opens the sheet instead of running.
    await runButton(page).click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toContainText('2 of 3 matched automatically');
    expect(await segmentations(frame)).toEqual([]);

    // The unmatched row first, with an icon and the words "No match".
    expect(await rowNames(page)).toEqual(['Vessels: no-match', 'AVM nidus: filled', 'Haemorrhage: filled']);
    const unmatched = sheet(page).locator('[data-state="no-match"]');
    await expect(unmatched).toHaveCount(1);
    await expect(unmatched).toContainText('No match');
    await expect(unmatched.locator('svg').first()).toBeVisible();
    // Focus starts on the first row that needs a look.
    await expect(sheet(page).getByLabel('Model label for Vessels')).toBeFocused();
    await expect(sheet(page).getByLabel('Model label for AVM nidus')).toHaveValue('4');
    await expect(sheet(page).getByLabel('Model label for Haemorrhage')).toHaveValue('5');
    await expect(sheet(page).locator('[data-label-name="AVM nidus"]')).toContainText('Matched by another name');
    await expect(sheet(page).getByTestId('mapping-summary')).toHaveText("2 labels filled, 1 left empty. 3 of the model's labels are not used.");

    // Esc closes it and nothing runs.
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toBeHidden();
    await expect(runButton(page)).toBeFocused();
    await expect(runButton(page)).toBeEnabled();
    expect(await segmentations(frame)).toEqual([]);

    await runButton(page).click();
    // Fix a match: the arteries go to Vessels.
    await sheet(page).getByLabel('Model label for Vessels').selectOption({ label: 'arteries' });
    await expect(sheet(page).locator('[data-label-name="Vessels"]')).not.toContainText('No match');
    // Merge: the veins join them in Vessels.
    await sheet(page).getByRole('button', { name: 'Add another model label to Vessels' }).click();
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toBeFocused();
    await sheet(page).getByLabel('Model label 2 for Vessels').selectOption({ label: 'veins' });
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toHaveValue('2');
    // Leave empty: Haemorrhage gets nothing.
    await sheet(page).getByLabel('Model label for Haemorrhage').selectOption({ label: 'Leave empty' });
    await expect(sheet(page).getByTestId('mapping-summary')).toHaveText("2 labels filled, 1 left empty. 2 of the model's labels are not used.");
    // The model labels nobody uses are listed, folded.
    await sheet(page).getByRole('button', { name: 'Model labels not used (2)' }).click();
    await expect(sheet(page).getByRole('list', { name: 'Model labels not used' }).getByRole('listitem')).toHaveText(['small_vessels', 'bleed']);
    // The rows stay where they were while they are edited.
    expect((await rowNames(page)).map((r) => r.split(':')[0])).toEqual(['Vessels', 'AVM nidus', 'Haemorrhage']);

    await sheet(page).getByRole('button', { name: 'Run' }).click();
    await expect(sheet(page)).toBeHidden();

    // One segmentation with the list's names and values: Vessels (1) holds the
    // arteries and the veins, AVM nidus (2) the nidus; nothing else.
    await expect
      .poll(() => segmentations(frame), { timeout: 180_000 })
      .toEqual([
        {
          label: `${MODEL} output`,
          segments: { 1: 'Vessels', 2: 'AVM nidus' },
          voxels: { 1: VOXELS.arteries + VOXELS.veins, 2: VOXELS.nidus },
        },
      ]);
    await expect(frame.getByText('AVM nidus').first()).toBeVisible();
    // The app has moved on to Export; back in Run, a line says what the mapping left out.
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(page.getByText('Left out, as mapped: small_vessels, bleed.')).toBeVisible();

    // The options summary says it is saved, and "Change" opens it as saved.
    const options = mappingRow(page);
    await expect(options).toHaveText(/^Mapping\s*saved$/);
    await expect(page.getByTestId('mapping-options')).toContainText(`${LIST}: 2 labels filled, 1 left empty.`);
    await page.getByTestId('mapping-options').getByRole('button', { name: 'Change' }).click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toContainText('Saved for this model and list');
    await expect(sheet(page).getByLabel('Model label for Vessels')).toHaveValue('3');
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toHaveValue('2');
    await expect(sheet(page).getByLabel('Model label for Haemorrhage')).toHaveValue('');
    await expect(sheet(page).getByLabel('Model label for AVM nidus')).toHaveValue('4');
    // A saved row left empty is a choice, not a missing match.
    await expect(sheet(page).locator('[data-state="no-match"]')).toHaveCount(0);
    await expect(sheet(page).getByRole('button', { name: 'Save' })).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('mapping-options').getByRole('button', { name: 'Change' })).toBeFocused();

    // It differs from the automatic matches, so the row says "Changed".
    await expect(page.getByText('Changed', { exact: true })).toBeVisible();

    // The next run starts at once, with the same mapping.
    await runButton(page).click();
    await expect
      .poll(async () => (await segmentations(frame)).map((s) => s.voxels), { timeout: 180_000 })
      .toEqual([
        { 1: VOXELS.arteries + VOXELS.veins, 2: VOXELS.nidus },
        { 1: VOXELS.arteries + VOXELS.veins, 2: VOXELS.nidus },
      ]);
    await expect(sheet(page)).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('with no label list the run starts as before, with the model’s own labels', async ({ page }) => {
    const errors = watchErrors(page);
    const frame = await openRealScan(page);
    await addModelInReview(page, vesselBands());
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await expect(mappingRow(page)).toHaveCount(0);
    await runButton(page).click();
    await expect
      .poll(() => segmentations(frame), { timeout: 180_000 })
      .toEqual([
        {
          label: `${MODEL} output`,
          segments: { 1: 'small_vessels', 2: 'veins', 3: 'arteries', 4: 'nidus', 5: 'bleed' },
          voxels: { 1: VOXELS.small, 2: VOXELS.veins, 3: VOXELS.arteries, 4: VOXELS.nidus, 5: VOXELS.bleed },
        },
      ]);
    await expect(sheet(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a one-label model under a label list runs without the sheet', async ({ page }) => {
    await addExampleList(page, LIST);
    const frame = await openRealScan(page);
    await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await expect(mappingRow(page)).toHaveCount(0);
    await runButton(page).click();
    // The list does not know the model's one label: it keeps its own name, above the list's values.
    await expect.poll(async () => (await segmentations(frame)).map((s) => s.segments), { timeout: 180_000 }).toEqual([{ 4: 'bright_voxels' }]);
    await expect(sheet(page)).toHaveCount(0);
  });

  test('a fully matched model needs one confirmation; a label retired afterwards brings the sheet back with the row marked', async ({ page }) => {
    const errors = watchErrors(page);
    await addExampleList(page, LIST);
    const frame = await openRealScan(page);
    // Names that match by side (a left and right pair into one label), by another name and as a plural.
    await addModelInReview(page, vesselBands({ 1: 'small_vessels', 2: 'vessels_left', 3: 'vessels_right', 4: 'nidus', 5: 'haemorrhages' }));
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await runButton(page).click();
    await expect(sheet(page)).toContainText('3 of 3 matched automatically');
    await expect(sheet(page).locator('[data-state="no-match"]')).toHaveCount(0);
    await expect(sheet(page).locator('[data-label-name="Vessels"]')).toContainText('Matched by side: left and right');
    await expect(sheet(page).getByLabel('Model label for Vessels')).toHaveValue('2');
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toHaveValue('3');
    await expect(sheet(page).locator('[data-label-name="AVM nidus"]')).toContainText('Matched by another name');
    await expect(sheet(page).locator('[data-label-name="Haemorrhage"]')).toContainText('Matched as singular or plural');
    await expect(sheet(page).getByRole('button', { name: 'Model labels not used (1)' })).toBeVisible();
    // Everything matched: focus is on Run, so Enter is the one confirmation.
    await expect(sheet(page).getByRole('button', { name: 'Run' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(sheet(page)).toBeHidden();
    await expect
      .poll(() => segmentations(frame), { timeout: 180_000 })
      .toEqual([
        {
          label: `${MODEL} output`,
          segments: { 1: 'Vessels', 2: 'AVM nidus', 3: 'Haemorrhage' },
          voxels: { 1: VOXELS.veins + VOXELS.arteries, 2: VOXELS.nidus, 3: VOXELS.bleed },
        },
      ]);
    // Confirmed as suggested: saved, and still the default.
    await page.getByRole('tab', { name: 'Run' }).click();
    await mappingRow(page).click();
    await expect(page.getByTestId('mapping-options')).toContainText(`${LIST}: 3 labels filled.`);
    await expect(page.getByText('Defaults', { exact: true })).toBeVisible();
    await expect(mappingRow(page)).toHaveText(/^Mapping\s*saved$/);

    // Retire Haemorrhage in Library; the study stays open.
    await page.evaluate(() => void (window.location.hash = '#/library/labels'));
    await page.getByRole('table', { name: 'Label lists' }).getByRole('button', { name: LIST, exact: true }).click();
    await page.getByTestId('label-list-details').getByRole('button', { name: 'Retire Haemorrhage' }).click();
    await page.evaluate(() => void (window.location.hash = '#/review/radiology/run'));
    await expect(mappingRow(page)).toHaveText(/^Mapping\s*$/);
    await expect(mappingRow(page)).toHaveAccessibleDescription('Out of date');
    await expect(page.getByTestId('mapping-options')).toContainText('Out of date: the label list or the model changed since this was saved.');
    await expect(page.getByTestId('mapping-options').getByRole('button', { name: 'Check now' })).toBeVisible();

    // Run asks again instead of dropping what filled Haemorrhage.
    await runButton(page).click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toContainText('The saved mapping is out of date. Check the rows that are marked.');
    expect((await rowNames(page)).map((r) => r.split(':')[0])).toEqual(['Vessels', 'AVM nidus']);
    const unused = sheet(page).getByRole('list', { name: 'Model labels not used' });
    await expect(unused.getByRole('listitem')).toHaveText(['haemorrhagesFilled Haemorrhage, which is no longer in the list', 'small_vessels']);
    // Give it to AVM nidus as well, and run: nothing is lost without a word.
    await sheet(page).getByRole('button', { name: 'Add another model label to AVM nidus' }).click();
    await sheet(page).getByLabel('Model label 2 for AVM nidus').selectOption({ label: 'haemorrhages' });
    await sheet(page).getByRole('button', { name: 'Run' }).click();
    await expect
      .poll(async () => (await segmentations(frame)).map((s) => s.voxels)[1], { timeout: 180_000 })
      .toEqual({ 1: VOXELS.veins + VOXELS.arteries, 2: VOXELS.nidus + VOXELS.bleed });
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(mappingRow(page)).toHaveText(/^Mapping\s*saved$/);
    expect(errors).toEqual([]);
  });

  test('a saved mapping follows the model’s label names: the same model with its labels reordered is marked out of date and filled by name', async ({ page }) => {
    const errors = watchErrors(page);
    await addExampleList(page, LIST);
    const frame = await openRealScan(page);
    await addModelInReview(page, vesselBands());
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await runButton(page).click();
    await sheet(page).getByLabel('Model label for Vessels').selectOption({ label: 'arteries' });
    await sheet(page).getByRole('button', { name: 'Add another model label to Vessels' }).click();
    await sheet(page).getByLabel('Model label 2 for Vessels').selectOption({ label: 'veins' });
    await sheet(page).getByRole('button', { name: 'Run' }).click();
    await expect.poll(async () => (await segmentations(frame)).length, { timeout: 180_000 }).toBe(1);

    // The same ONNX file, its labels in another order: each name now has another value.
    await page.getByRole('tab', { name: 'Run' }).click();
    await addModelInReview(page, vesselBands({ 1: 'small_vessels', 2: 'nidus', 3: 'bleed', 4: 'veins', 5: 'arteries' }));
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await runButton(page).click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toContainText('The saved mapping is out of date. Check the rows that are marked.');
    // Each row holds the names it was given, at their new values, and says the model changed.
    await expect(sheet(page).getByLabel('Model label for Vessels')).toHaveValue('5');
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toHaveValue('4');
    await expect(sheet(page).getByLabel('Model label for AVM nidus')).toHaveValue('2');
    await expect(sheet(page).getByLabel('Model label for Haemorrhage')).toHaveValue('3');
    for (const name of ['Vessels', 'AVM nidus', 'Haemorrhage']) await expect(sheet(page).locator(`[data-label-name="${name}"]`)).toContainText('Changed in the model');
    await sheet(page).getByRole('button', { name: 'Run' }).click();
    // The graph is the same, so each output value still holds the same band; the manifest only renamed them.
    // By name, Vessels now takes values 5 and 4 (the bands first called bleed and nidus), and so on.
    await expect
      .poll(async () => (await segmentations(frame))[1], { timeout: 180_000 })
      .toEqual({
        label: `${MODEL} output`,
        segments: { 1: 'Vessels', 2: 'AVM nidus', 3: 'Haemorrhage' },
        voxels: { 1: VOXELS.bleed + VOXELS.nidus, 2: VOXELS.veins, 3: VOXELS.arteries },
      });
    expect(errors).toEqual([]);
  });

  test('keyboard: arrowing through a select leaves the other rows alone; a label moves only when chosen, and the sheet says so; focus stays in the sheet', async ({ page }) => {
    const errors = watchErrors(page);
    await addExampleList(page, LIST);
    const frame = await openRealScan(page);
    await addModelInReview(page, vesselBands());
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await runButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(sheet(page)).toBeVisible();
    const vessels = sheet(page).getByLabel('Model label for Vessels');
    const nidus = sheet(page).getByLabel('Model label for AVM nidus');
    const haem = sheet(page).getByLabel('Model label for Haemorrhage');
    const summary = sheet(page).getByTestId('mapping-summary');
    /** Focus is inside the sheet, on a control. */
    const focusInSheet = () =>
      expect.poll(() => page.evaluate(() => !!document.activeElement && document.activeElement !== document.body && !!document.activeElement.closest('[role="dialog"]'))).toBe(true);
    await expect(vessels).toBeFocused();

    // Five down and two up on the closed select: AVM nidus and Haemorrhage stay as they were at every press.
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) {
      await page.keyboard.press(key);
      await expect(nidus).toHaveValue('4');
      await expect(haem).toHaveValue('5');
    }
    await expect(vessels).toHaveValue('3');
    await expect(sheet(page).getByTestId('held-note')).toHaveCount(0);
    await expect(summary).toHaveText("3 labels filled. 2 of the model's labels are not used.");
    await expect(vessels).toBeFocused();

    // On nidus, which AVM nidus has: shown here, with where it is, and not taken yet.
    await page.keyboard.press('ArrowDown');
    await expect(vessels).toHaveValue('4');
    await expect(sheet(page).getByTestId('held-note')).toHaveText('In AVM nidus now. Press Enter or leave this field to move it here.');
    await expect(nidus).toHaveValue('4');
    // Enter makes the choice: it moves, the status line says so and the row it left is marked.
    await page.keyboard.press('Enter');
    await expect(nidus).toHaveValue('');
    await expect(summary).toContainText('nidus moved from AVM nidus to Vessels.');
    await expect(sheet(page).locator('[data-label-name="AVM nidus"]')).toContainText('nidus moved to Vessels');
    await expect(sheet(page).locator('[data-label-name="AVM nidus"]')).toHaveAttribute('data-moved', '');
    await expect(sheet(page).locator('[data-label-name="AVM nidus"]')).not.toContainText('Matched by another name');
    await expect(vessels).toBeFocused();

    // Leaving the select makes a held choice too.
    await page.keyboard.press('ArrowDown');
    await expect(vessels).toHaveValue('5');
    await expect(haem).toHaveValue('5');
    await page.keyboard.press('Tab');
    await expect(haem).toHaveValue('');
    await expect(summary).toContainText('bleed moved from Haemorrhage to Vessels.');
    await expect(sheet(page).locator('[data-label-name="Haemorrhage"]')).toContainText('bleed moved to Vessels');
    await expect(sheet(page).getByRole('button', { name: 'Add another model label to Vessels' })).toBeFocused();

    // "+" with the keyboard: the new chooser takes focus, and after a choice focus is on the chooser that holds it.
    await page.keyboard.press('Enter');
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toHaveValue('1');
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toBeFocused();
    await focusInSheet();
    await page.keyboard.press('ArrowDown');
    await expect(sheet(page).getByLabel('Model label 2 for Vessels')).toHaveValue('2');
    await focusInSheet();
    // Remove it again with the keyboard: focus goes back to the row's first chooser.
    await page.keyboard.press('Tab');
    await expect(sheet(page).getByRole('button', { name: 'Remove veins from Vessels' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(vessels).toBeFocused();
    await focusInSheet();
    expect(await sheet(page).locator('[data-label-name="Vessels"] select').evaluateAll((els) => els.map((e) => (e as HTMLSelectElement).value))).toEqual(['5']);

    // Run gives what the rows say: Vessels holds the bleed band, the other two are empty.
    await sheet(page).getByRole('button', { name: 'Run' }).click();
    await expect
      .poll(() => segmentations(frame), { timeout: 180_000 })
      .toEqual([{ label: `${MODEL} output`, segments: { 1: 'Vessels' }, voxels: { 1: VOXELS.bleed } }]);
    expect(errors).toEqual([]);
  });

  test('Run pressed while a choice is held: the move is shown and nothing runs; the next press runs what the sheet shows', async ({ page }) => {
    const errors = watchErrors(page);
    await addExampleList(page, LIST);
    const frame = await openRealScan(page);
    await addModelInReview(page, vesselBands());
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await runButton(page).click();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByLabel('Model label for Vessels').selectOption({ label: 'arteries' });
    await sheet(page).getByRole('button', { name: 'Add another model label to Vessels' }).click();
    await sheet(page).getByLabel('Model label 2 for Vessels').selectOption({ label: 'small_vessels' });
    // One stray ArrowUp on AVM nidus holds "arteries (in Vessels)".
    await sheet(page).getByLabel('Model label for AVM nidus').focus();
    await page.keyboard.press('ArrowUp');
    await expect(sheet(page).getByTestId('held-note')).toHaveText('In Vessels now. Press Enter or leave this field to move it here.');
    await expect(sheet(page).getByLabel('Model label for Vessels')).toHaveValue('3');

    // The first press makes the move and shows it; the sheet stays and nothing runs.
    const run = sheet(page).getByRole('button', { name: 'Run' });
    await run.click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByTestId('mapping-summary')).toContainText('arteries moved from Vessels to AVM nidus.');
    await expect(sheet(page).locator('[data-label-name="Vessels"]')).toContainText('arteries moved to AVM nidus');
    await expect(sheet(page).getByLabel('Model label for Vessels')).toHaveValue('1');
    await expect(sheet(page).getByLabel('Model label for AVM nidus')).toHaveValue('3');
    await expect(run).toBeFocused();
    await page.waitForTimeout(1500);
    expect(await segmentations(frame)).toEqual([]);

    // The second press runs exactly that.
    await run.click();
    await expect(sheet(page)).toBeHidden();
    await expect
      .poll(() => segmentations(frame), { timeout: 180_000 })
      .toEqual([
        {
          label: `${MODEL} output`,
          segments: { 1: 'Vessels', 2: 'AVM nidus', 3: 'Haemorrhage' },
          voxels: { 1: VOXELS.small, 2: VOXELS.arteries, 3: VOXELS.bleed },
        },
      ]);
    expect(errors).toEqual([]);
  });

  test('Save pressed while a choice is held keeps the sheet open; Tab shows the move first, so Enter on Save then saves at once', async ({ page }) => {
    const errors = watchErrors(page);
    await addExampleList(page, LIST);
    await openRealScan(page);
    await addModelInReview(page, vesselBands());
    await expect(runButton(page)).toBeEnabled({ timeout: 30_000 });
    await mappingRow(page).click();
    await page.getByTestId('mapping-options').getByRole('button', { name: 'Check now' }).click();
    await expect(sheet(page)).toBeVisible();
    const save = sheet(page).getByRole('button', { name: 'Save' });
    const summary = sheet(page).getByTestId('mapping-summary');

    // Held by the mouse path: the first Save shows the move and keeps the sheet.
    await sheet(page).getByLabel('Model label for Vessels').focus();
    await page.keyboard.press('End'); // bleed, which Haemorrhage has
    await expect(sheet(page).getByTestId('held-note')).toBeVisible();
    await save.click();
    await expect(sheet(page)).toBeVisible();
    await expect(summary).toContainText('bleed moved from Haemorrhage to Vessels.');
    await expect(sheet(page).locator('[data-label-name="Haemorrhage"]')).toContainText('bleed moved to Vessels');
    await expect(save).toBeFocused();
    await expect(mappingRow(page)).toHaveText(/^Mapping\s*not saved$/);

    // Keyboard: Tab from a held select makes the move and shows it before focus reaches Save.
    await sheet(page).getByLabel('Model label for AVM nidus').focus();
    await page.keyboard.press('ArrowDown'); // bleed, in Vessels now
    await expect(sheet(page).getByTestId('held-note')).toHaveText('In Vessels now. Press Enter or leave this field to move it here.');
    await page.keyboard.press('Tab');
    await expect(summary).toContainText('bleed moved from Vessels to AVM nidus.');
    await expect(sheet(page).locator('[data-label-name="Vessels"]')).toContainText('bleed moved to AVM nidus');
    await expect(sheet(page).getByTestId('held-note')).toHaveCount(0);
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(sheet(page)).toBeHidden();
    await expect(mappingRow(page)).toHaveText(/^Mapping\s*saved$/);
    await expect(page.getByTestId('mapping-options')).toContainText(`${LIST}: 1 label filled, 2 left empty.`);
    expect(errors).toEqual([]);
  });
});

