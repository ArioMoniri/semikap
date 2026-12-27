import { expect, test, type Dialog, type Frame, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { ohifFrame, openShippedExample } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';

/**
 * #155: the example comparison from real images is one click from step 1
 * of Evaluate and from the palette, both models chosen, and the result is
 * one more click (Run comparison). (Home's example is the 24-case one, which
 * gives a verdict, #270.) It is made from real images: the two test models of the kit
 * run on the chest CT that ships with the app. "Where they disagree most"
 * opens that case in Review with both models' masks, each its own
 * segmentation named by the model, in two colours, and "Back to comparison"
 * returns to the same result. A comparison of imported scores says it has
 * no image to open instead of offering a link that opens nothing.
 */

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });
const THRESHOLD = 'Example model: threshold demo';
const BAND = 'Example model: vessel band-pass';

/** Voxels and colour of each segment, by segmentation name, as the viewer holds them. */
async function segmentations(frame: Frame): Promise<Record<string, { voxels: number; colors: string[] }>> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const s = w.services;
      if (!s || !w.cornerstone) return {};
      const vp = s.viewportGridService.getActiveViewportId();
      const out: Record<string, { voxels: number; colors: string[] }> = {};
      for (const seg of s.segmentationService.getSegmentations()) {
        let n = 0;
        for (const id of seg.representationData.Labelmap?.imageIds ?? []) {
          const img = w.cornerstone.cache.getImage(id);
          const px: ArrayLike<number> = img ? (img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData()) : [];
          for (let i = 0; i < px.length; i++) if (px[i]) n++;
        }
        const colors = Object.keys(seg.segments)
          .filter((k) => seg.segments[k])
          .map((k) => String(s.segmentationService.getSegmentColor(vp, seg.segmentationId, Number(k))?.slice(0, 3)));
        out[seg.label] = { voxels: n, colors };
      }
      return out;
    })
    .catch(() => ({}));
}

/** The example in review: both models chosen, the real-image note shown; Run comparison gives the verdict. */
async function runExample(page: Page): Promise<void> {
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/, { timeout: 60_000 });
  await expect(setup(page).getByTestId('image-example-note')).toContainText('the chest CT that comes with the app');
  await expect(setup(page).getByTestId('image-example-note')).toContainText('not drawn by a person');
  await expect(setup(page)).toContainText(THRESHOLD);
  await expect(setup(page)).toContainText(BAND);
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/, { timeout: 180_000 });
  await expect(page.getByTestId('verdict-sentence').first()).toBeVisible();
  // The result says what the reference is, on every tab.
  for (const tab of ['Summary', 'Cases', 'Report', 'Summary']) {
    await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
    await expect(page.getByTestId('image-example-note')).toContainText('made by the app, not drawn by a person');
  }
}

test.describe('example comparison from real images (#155)', () => {
  test.setTimeout(300_000);

  test('from the palette: two steps to the result, then the disagreement case opens in Review with both masks and Back returns', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const field = palette.getByRole('combobox', { name: 'Search or run a command' });
    await expect(async () => {
      if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
      await expect(field).toBeFocused({ timeout: 1000 });
    }).toPass();
    await field.fill('Run two test models on the example CT');
    await page.keyboard.press('Enter');
    await runExample(page);
    const result = page.url();

    const disagree = page.getByRole('table', { name: 'Cases where the models disagree most' });
    await expect(disagree).toContainText('chest_ct');
    await disagree.getByRole('button', { name: 'Open chest_ct in Review with both masks' }).click();

    await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
    await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(async () => Object.keys(await segmentations(frame)).sort(), { timeout: 60_000 }).toEqual([THRESHOLD, BAND]);
    const segs = await segmentations(frame);
    // The threshold model's mask is the voxels over 150 HU, counted from the file (e2e/fixtures/example-ct.ts).
    expect(segs[THRESHOLD]!.voxels).toBe(EXAMPLE_CT.model.voxels);
    expect(segs[BAND]!.voxels).toBeGreaterThan(0);
    expect(segs[BAND]!.voxels).not.toBe(segs[THRESHOLD]!.voxels);
    // Two colours, one per model.
    expect(segs[THRESHOLD]!.colors).toEqual(['37,99,235']);
    expect(segs[BAND]!.colors).toEqual(['249,115,22']);

    // On a phone-sized screen the way back is still there and takes the click, and the top bar does not spill over.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    const backLink = page.getByRole('link', { name: 'Back to comparison' });
    await expect(backLink).toBeVisible();
    await backLink.click({ trial: true });
    const header = page.locator('header').first();
    expect(await header.evaluate((h) => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(0);
    await backLink.click();
    await expect(page).toHaveURL(result);
    await page.setViewportSize(desktop);
    await expect(page.getByTestId('verdict-sentence').first()).toBeVisible();

    // Opening the case again, whatever the answer to "Open the new study?", never gives its masks twice.
    const names = async () => Object.keys(await segmentations(frame)).sort();
    for (const answer of ['dismiss', 'accept'] as const) {
      const asked: string[] = [];
      const onDialog = (d: Dialog) => {
        asked.push(d.message());
        void (answer === 'accept' ? d.accept() : d.dismiss());
      };
      page.on('dialog', onDialog);
      // The question is the app's own (#234): answered the same way.
      await answerQuestions(page, answer === 'accept' ? 'confirm' : 'cancel');
      await disagree.getByRole('button', { name: 'Open chest_ct in Review with both masks' }).click();
      await expect(page.getByRole('link', { name: 'Back to comparison' })).toBeVisible({ timeout: 60_000 });
      await expect.poll(names, { timeout: 60_000 }).toEqual([THRESHOLD, BAND]);
      // Still exactly two: nothing is added once the viewer settles.
      await page.waitForTimeout(1500);
      const segs2 = await segmentations(frame);
      expect(Object.keys(segs2)).toHaveLength(2);
      expect(segs2[THRESHOLD]!.voxels).toBe(EXAMPLE_CT.model.voxels);
      page.off('dialog', onDialog);
      await page.getByRole('link', { name: 'Back to comparison' }).click();
      await expect(page).toHaveURL(result);
    }

    // The same file opened from Examples is not the comparison's case: no way back is offered.
    page.on('dialog', (d) => void d.accept());
    // The app's own question (Close the open study?) is answered yes too (#234).
    await answerQuestions(page);
    const rail = page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Review' });
    await rail.click();
    await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
    // The side panel was closed by the narrow window above: the rail opens it again.
    const openTab = page.getByRole('tab', { name: 'Open' });
    if (!(await openTab.isVisible())) await rail.click();
    await openTab.click();
    await openShippedExample(page);
    await expect.poll(names, { timeout: 60_000 }).toEqual([]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName);
    await expect(page.getByRole('link', { name: 'Back to comparison' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('from step 1 of Evaluate: one click to the example, one to the verdict', async ({ page }) => {
    await page.goto('/#/evaluate/new/type');
    await setup(page).getByRole('link', { name: 'Try the example comparison' }).click();
    await runExample(page);
    const result = page.url();

    // The Comparisons list marks it as the example, with a reference made by the app.
    await page.goto('/#/evaluate');
    const list = page.getByRole('table', { name: 'Saved comparisons' });
    await expect(list.getByTestId('list-example')).toHaveText('Example: reference made by the app, not drawn by a person');

    // After a reload the images and masks are gone: the case says so, rather than "Scores only".
    await page.goto(result);
    await page.reload();
    const disagree = page.getByRole('table', { name: 'Cases where the models disagree most' });
    await expect(disagree.getByText('Not kept').first()).toBeVisible({ timeout: 60_000 });
    await expect(disagree.getByRole('button', { name: /in Review/ })).toHaveCount(0);
    await expect(page.getByTestId('image-example-note')).toBeVisible();
  });

  test('imported scores say there is no image to open, and offer no link', async ({ page }) => {
    await page.goto('/#/evaluate/new/review?example=segmentation');
    await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
    await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
    const disagree = page.getByRole('table', { name: 'Cases where the models disagree most' });
    await expect(disagree.getByText('Scores only').first()).toBeVisible();
    await expect(disagree.getByRole('button', { name: /in Review/ })).toHaveCount(0);
    await expect(disagree.getByRole('link')).toHaveCount(0);
  });
});
