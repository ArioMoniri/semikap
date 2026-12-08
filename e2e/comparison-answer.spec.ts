import { expect, test, type Locator } from '@playwright/test';

/**
 * The Leaderboard's answer (UX spec §5 Level 0): a verdict chip, one sentence
 * and the headline measures above the detailed paired statistics. The
 * sentence must quote the interval the details compute, and follow the options.
 */

/** Signed numbers in a text, with the true minus sign read as "-". */
function numbers(text: string): number[] {
  return [...text.replace(/−/g, '-').matchAll(/[-+]?\d+\.\d+/g)].map((m) => Number(m[0]));
}

/** Decimals printed in the first number after `label` in the sentence. */
function decimalsAfter(text: string, label: string): number {
  const m = new RegExp(`${label} [+\\u2212]?\\d+\\.(\\d+)`).exec(text);
  return m?.[1]?.length ?? 0;
}

async function bootstrapInterval(comparisons: Locator): Promise<[number, number]> {
  const line = (await comparisons.getByText(/Patient-level bootstrap/).textContent()) ?? '';
  // "Patient-level bootstrap (18 patients): 95% CI [lo, hi], p …"
  const inBrackets = /\[([^\]]+)\]/.exec(line)?.[1] ?? '';
  const [lo, hi] = numbers(inBrackets);
  return [lo!, hi!];
}

test('the example pair gets a chip and a sentence that quotes the computed interval; it follows the metric', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/benchmark/leaderboard');
  await page.getByRole('button', { name: 'Try with example data' }).click();

  const answer = page.getByRole('region', { name: 'Answer' });
  await expect(answer).toBeVisible();
  // Focus lands on the answer, the top of the result.
  await expect(answer).toBeFocused();
  const chip = answer.locator('[data-chip]').first();
  await expect(chip).toHaveText('Clear difference');
  const sentence = answer.getByTestId('verdict-sentence');
  await expect(sentence).toHaveText(/^nnUNet-3d overlaps the reference better than UNet-baseline: Dice \+0\.\d+ \(95% CI/);
  await expect(answer).toContainText('How we decided: Paired t-test on the same 24 cases');

  // The interval in the sentence is the patient-level interval the details show, rounded.
  const comparisons = page.getByRole('list', { name: 'Paired comparisons' });
  const [lo, hi] = await bootstrapInterval(comparisons);
  const text = (await sentence.textContent()) ?? '';
  const d = decimalsAfter(text, 'Dice');
  const ci = numbers(/95% CI ([^)]+)\)/.exec(text)?.[1] ?? '');
  expect(ci).toHaveLength(2);
  expect(Math.abs(ci[0]! - lo)).toBeLessThanOrEqual(0.5 * 10 ** -d + 1e-12);
  expect(Math.abs(ci[1]! - hi)).toBeLessThanOrEqual(0.5 * 10 ** -d + 1e-12);

  // Headline measures: Dice first, then the boundary errors, each with a chip.
  const table = answer.getByRole('table', { name: 'Headline measures' });
  await expect(table.locator('tbody tr')).toHaveCount(3);
  await expect(table.locator('tbody tr').first()).toContainText('Overlap');
  await expect(table.locator('tbody [data-chip]')).toHaveCount(3);
  await expect(answer.getByRole('button', { name: 'Export report' })).toBeVisible();

  // The live region stays empty until the user changes something.
  const live = answer.getByRole('status');
  await expect(live).toHaveText('');

  // Change the metric to HD95: the sentence follows and is announced.
  const paired = page.locator('section[aria-label="Paired model comparison"]');
  await paired.getByRole('button', { name: /^Options/ }).click();
  await paired.getByLabel('Metric').selectOption('hd95');
  await expect(sentence).toHaveText(/^nnUNet-3d has a smaller boundary error than UNet-baseline: HD95 −\d+\.\d+ mm \(95% CI −/);
  await expect(live).toHaveText(await sentence.textContent() ?? '');
  await expect(table.locator('tbody tr').first()).toContainText('Boundary error');
  const [lo2, hi2] = await bootstrapInterval(comparisons);
  const text2 = (await sentence.textContent()) ?? '';
  const d2 = decimalsAfter(text2, 'HD95');
  // Lower is better: printed as better − worse, which is the comparison's own orientation here.
  const ci2 = numbers(/95% CI ([^)]+)\)/.exec(text2)?.[1] ?? '');
  expect(Math.abs(ci2[0]! - lo2)).toBeLessThanOrEqual(0.5 * 10 ** -d2 + 1e-12);
  expect(Math.abs(ci2[1]! - hi2)).toBeLessThanOrEqual(0.5 * 10 ** -d2 + 1e-12);

  // A wide margin on HD95 that the interval fits inside: equivalent within the margin, though clearly different.
  await paired.getByLabel('Equivalence margin ± (0 = off)').fill('5');
  await expect(chip).toHaveText('Equivalent within margin');
  // Dice and ASSD (no margin: it is in HD95's unit) still differ clearly, so the sentence says both.
  await expect(sentence).toHaveText(
    'Equivalent within ±5 mm on boundary error; nnUNet-3d is better on overlap and average boundary error.',
  );
  await expect(answer).toContainText('but by less than the margin');
  expect(errors).toEqual([]);
});

test('three models: the ranking gets a chip per row against the best, and too few cases says so', async ({ page }) => {
  const rows = [
    'caseId,model,dice,hd95',
    ...['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'].flatMap((c, i) => [
      `${c},Alpha,${(0.9 - i * 0.01).toFixed(3)},${3 + i * 0.1}`,
      `${c},Beta,${(0.82 - i * 0.012).toFixed(3)},${5 + i * 0.2}`,
      `${c},Gamma,${(0.9 - i * 0.01 + (i % 2 ? 0.002 : -0.002)).toFixed(3)},${3.1 + i * 0.1}`,
    ]),
  ].join('\n');
  await page.goto('/#/benchmark/import');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'three-models.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(rows),
  });
  await expect(page.getByText(/Imported 24 rows for 3 models/)).toBeVisible();
  await page.goto('/#/benchmark/leaderboard');

  const answer = page.getByRole('region', { name: 'Answer' });
  await expect(answer.locator('[data-chip]').first()).toHaveText('Too few cases');
  await expect(answer.getByTestId('verdict-sentence')).toHaveText(
    'Too few cases to judge overlap: 8 paired cases; a verdict needs at least 10.',
  );
  await expect(answer).toContainText('Top two of 3 models');
  const ranking = page.getByRole('table', { name: 'Model ranking' });
  await expect(ranking.locator('th', { hasText: 'Against the best' })).toBeVisible();
  await expect(ranking.locator('tbody [data-chip]').first()).toHaveText('Best');
  await expect(ranking.locator('tbody [data-chip="too-few"]')).toHaveCount(2);
});
