import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { addModelInReview, example, openChestCt, waitForViewer } from './fixtures/ohif';
import { readNodeNifti, thresholdMargins, type ThresholdModel } from './fixtures/prelabel';

/**
 * Review › Run with "Margin between the top two class scores" (#135), on the chest CT that
 * comes with the app (examples/real/chest_ct.nii.gz, a real chest CT from the public archive
 * IDC, CC BY 4.0) and the example model (threshold_seg.onnx with
 * examples/offline/threshold_demo_chest.json: the file's own voxel order, its own voxel
 * size, window 150 / 100).
 *
 * The threshold graph outputs (0.5 - x, x - 0.5), so each voxel it marks has margin 2x - 1:
 * the per-slice means are worked out here from the voxels (e2e/fixtures/prelabel.ts), without
 * the app. The line must name the lowest of them, and the least sure slices (the lowest
 * tenth of the labelled ones) must be marked on the slice map.
 */

const MANIFEST = 'examples/offline/threshold_demo_chest.json';
const DEMO = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { spacing: [number, number, number]; normalization: { level: number; width: number } };
const MODEL: ThresholdModel = { orientation: 'native', spacing: DEMO.spacing, window: { level: DEMO.normalization.level, width: DEMO.normalization.width } };

test('Review › Run: one line on the least sure slices, and those slices marked on the slice map', async ({ page }) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openChestCt(page);
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('offline/threshold_demo_chest.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });

  // Off (the default): the run says nothing about margins and marks nothing.
  const box = page.getByTestId('run-margins');
  await expect(box).not.toBeChecked();
  // A finished run moves on to Export; back on Run its result is there.
  const runAndBack = async () => {
    await run.click();
    await expect(page.getByRole('tab', { name: 'Export' })).toHaveAttribute('aria-selected', 'true', { timeout: 120_000 });
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(page.getByText(/^Finished on /)).toBeVisible();
  };
  await runAndBack();
  await expect(page.getByTestId('run-least-sure')).toHaveCount(0);

  // On.
  await box.check();
  await runAndBack();
  const line = page.getByTestId('run-least-sure');
  await expect(line).toBeVisible();
  const text = (await line.textContent())!;
  console.log(`run-margins: ${text}`);
  const m = /^Least sure around slices? (\d+)(?: to (\d+))?: lowest mean margin between the top two class scores ([\d.]+), on slice (\d+)\. It ranks slices of this model only\.$/.exec(text);
  expect(m, text).not.toBeNull();

  // By hand: the per-slice means of 2x - 1 over the marked voxels.
  const want = thresholdMargins(readNodeNifti(readFileSync('examples/real/chest_ct.nii.gz')), MODEL);
  const means = want.slices.filter(([, n]) => n > 0).map(([s, n]) => s / n);
  const lowest = Math.min(...means);
  expect(Number(m![3])).toBeCloseTo(lowest, lowest < 0.1 ? 3 : 2);
  const leastCount = Math.max(1, Math.ceil(means.length * 0.1));

  // The slice map: the least sure slices hatched on the model's label, the lowest among them.
  const map = page.getByTestId('slice-map');
  const trigger = map.getByRole('button', { name: /Slice map/ });
  if ((await trigger.getAttribute('aria-expanded')) === 'false') await trigger.click();
  const strip = map.locator('svg[data-chart]');
  // The two runs wrote two segmentations: the second one's row carries the marks.
  const hatched = strip.locator('[data-kind="hatch"]');
  await expect(hatched).toHaveCount(leastCount, { timeout: 30_000 });
  const labels = await hatched.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  expect(labels.some((l) => l.includes(`Slice ${m![4]}`)), labels.join(' | ')).toBe(true);
  expect(labels.every((l) => /least sure/.test(l)), labels.join(' | ')).toBe(true);
  expect(errors).toEqual([]);
});
