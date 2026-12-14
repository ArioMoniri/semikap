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

/** The interval the details compute for the decision ("Patient means: mean diff …, 95% CI [lo, hi] over …"). */
async function patientInterval(comparisons: Locator): Promise<[number, number]> {
  const line = (await comparisons.getByText(/^Patient means: mean diff/).textContent()) ?? '';
  const inBrackets = /\[([^\]]+)\]/.exec(line)?.[1] ?? '';
  const [lo, hi] = numbers(inBrackets);
  return [lo!, hi!];
}

/** A results file: `patients` patients, `per` cases each, two models (A better on Dice). */
function clusteredCsv(patients: number, per: number): string {
  const lines = ['caseId,patientId,model,dice,hd95'];
  for (let p = 0; p < patients; p++) {
    for (let k = 0; k < per; k++) {
      const i = p * per + k;
      const jitter = ((i * 37) % 11) / 1000;
      lines.push(`c${i},P${p},Alpha,${(0.88 + jitter).toFixed(3)},${(4 + jitter * 10).toFixed(2)}`);
      lines.push(`c${i},P${p},Beta,${(0.82 + ((i * 13) % 7) / 1000).toFixed(3)},${(5 + jitter * 10).toFixed(2)}`);
    }
  }
  return lines.join('\n');
}

test('the example pair gets a chip and a sentence that quotes the computed interval; it follows the metric', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/evaluate/leaderboard');
  await page.getByRole('button', { name: 'Try with example data' }).click();

  const answer = page.getByRole('region', { name: 'Answer' });
  await expect(answer).toBeVisible();
  // Focus lands on the answer, the top of the result.
  await expect(answer).toBeFocused();
  const chip = answer.locator('[data-chip]').first();
  await expect(chip).toHaveText('Clear difference');
  const sentence = answer.getByTestId('verdict-sentence');
  await expect(sentence).toHaveText(
    /^nnUNet-3d overlaps the reference better than UNet-baseline: Dice \+0\.\d+ \(95% CI [^)]+\) across 18 patients\.$/,
  );
  await expect(answer).toContainText("How we decided: Paired t-test on 18 patients' mean differences (24 cases)");
  await expect(answer).toContainText('nnUNet-3d vs UNet-baseline · 18 patients, 24 cases');

  // More on how we decided sits behind Details.
  const details = answer.getByRole('button', { name: 'Details' });
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  const note = answer.getByText('Cases of one patient are correlated, so each patient counts once; means weight patients equally.');
  await expect(note).toBeHidden();
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(note).toBeVisible();

  // The interval in the sentence is the patient-means interval the details show, rounded.
  const comparisons = page.getByRole('list', { name: 'Paired comparisons' });
  const [lo, hi] = await patientInterval(comparisons);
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
  await expect(table.locator('thead')).toContainText('Difference (nnUNet-3d − UNet-baseline)');
  // Means are patient means here (each patient weighted equally), and say so.
  await expect(table.locator('thead')).toContainText('Patient mean');
  await expect(table.locator('tbody tr').first()).toContainText('Decides the verdict');
  await expect(table.locator('tbody tr').nth(1)).toContainText('Context');
  await expect(answer.getByRole('button', { name: 'Export report' })).toBeVisible();

  // The live region stays empty until the user changes something.
  const live = answer.getByRole('status');
  await expect(live).toHaveText('');

  // Change the metric to HD95: the sentence follows and is announced.
  const paired = page.locator('section[aria-label="Paired model comparison"]');
  await expect(paired).toContainText('where a patient has several cases, it tests patient means');
  await paired.getByRole('button', { name: /^Options/ }).click();
  await paired.getByLabel('Metric').selectOption('hd95');
  await expect(sentence).toHaveText(/^nnUNet-3d has a smaller boundary error than UNet-baseline: HD95 −\d+\.\d+ mm \(95% CI −/);
  await expect(live).toHaveText(await sentence.textContent() ?? '');
  await expect(table.locator('tbody tr').first()).toContainText('Boundary error');
  const [lo2, hi2] = await patientInterval(comparisons);
  const text2 = (await sentence.textContent()) ?? '';
  const d2 = decimalsAfter(text2, 'HD95');
  // Lower is better: printed as better − worse, which is the comparison's own orientation here.
  const ci2 = numbers(/95% CI ([^)]+)\)/.exec(text2)?.[1] ?? '');
  expect(Math.abs(ci2[0]! - lo2)).toBeLessThanOrEqual(0.5 * 10 ** -d2 + 1e-12);
  expect(Math.abs(ci2[1]! - hi2)).toBeLessThanOrEqual(0.5 * 10 ** -d2 + 1e-12);

  // A wide margin on HD95 that the interval fits inside: equivalent within the margin, though clearly
  // better, so the sentence names the better model (the other measures agree on it).
  await paired.getByLabel('Equivalence margin ± (0 = off)').fill('5');
  await expect(chip).toHaveText('Equivalent within margin');
  await expect(sentence).toHaveText(
    /^nnUNet-3d has a smaller boundary error \(HD95 −\d+\.\d+ mm\), but by less than the ±5 mm margin\.$/,
  );
  // Both intervals are labelled.
  await expect(table.locator('tbody tr').first()).toContainText('95% CI');
  await expect(table.locator('tbody tr').first()).toContainText('90% CI');
  await expect(table.locator('tbody tr').first()).toContainText('(margin ±5)');

  // Leaving the Leaderboard and coming back does not announce the sentence again.
  await page.goto('/#/evaluate/import');
  // Two hash changes in a row can both land before React renders Import; wait for it to show.
  await expect(sentence).toBeHidden();
  await page.goto('/#/evaluate/leaderboard');
  await expect(sentence).toBeVisible();
  await expect(live).toHaveText('');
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
  await page.goto('/#/evaluate/import');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'three-models.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(rows),
  });
  await expect(page.getByText(/Imported 24 rows for 3 models/)).toBeVisible();
  await page.goto('/#/evaluate/leaderboard');

  const answer = page.getByRole('region', { name: 'Answer' });
  await expect(answer.locator('[data-chip]').first()).toHaveText('Too few cases');
  await expect(answer.getByTestId('verdict-sentence')).toHaveText(
    'Too few cases to judge overlap: 8 paired cases; a verdict needs at least 10.',
  );
  await expect(answer).toContainText('Top two of 3 models');
  const ranking = page.getByRole('table', { name: 'Model ranking' });
  await expect(ranking.locator('th', { hasText: 'Against the best' })).toBeVisible();
  // No row is clearly worse, so nothing is "Best": the top row says Too few cases too, as the verdict does.
  await expect(ranking.locator('tbody [data-chip]').first()).toHaveText('Too few cases');
  await expect(ranking.locator('tbody [data-chip="too-few"]')).toHaveCount(3);
  await expect(ranking.locator('tbody [data-chip^="best"]')).toHaveCount(0);
});

test('two patients with many cases each: too few patients for a verdict', async ({ page }) => {
  await page.goto('/#/evaluate/import');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'two-patients.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(clusteredCsv(2, 10)),
  });
  await expect(page.getByText(/Imported 40 rows for 2 models/)).toBeVisible();
  await page.goto('/#/evaluate/leaderboard');

  const answer = page.getByRole('region', { name: 'Answer' });
  await expect(answer.locator('[data-chip]').first()).toHaveText('Too few cases');
  await expect(answer.getByTestId('verdict-sentence')).toHaveText(
    'Too few cases to judge overlap: 2 patients (20 cases); a verdict needs at least 10.',
  );
  await expect(answer).toContainText('Alpha vs Beta · 2 patients, 20 cases');
});

test('cases with no boundary for either model are left out and said, not counted as failures', async ({ page }) => {
  const lines = ['caseId,model,dice,hd95'];
  for (let i = 0; i < 30; i++) {
    for (const m of ['A', 'B']) {
      const neg = i < 6;
      const d = neg ? 1 : m === 'A' ? 0.85 + (i % 5) * 0.01 : 0.82 + (i % 4) * 0.01;
      const h = neg ? '' : (m === 'A' ? 4 + (i % 3) * 0.3 : 5 + (i % 5) * 0.2).toFixed(2);
      lines.push(`c${i},${m},${d},${h}`);
    }
  }
  await page.goto('/#/evaluate/import');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'negatives.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(lines.join('\n')),
  });
  await expect(page.getByText(/Imported 60 rows for 2 models/)).toBeVisible();
  await page.goto('/#/evaluate/leaderboard');

  const answer = page.getByRole('region', { name: 'Answer' });
  const table = answer.getByRole('table', { name: 'Headline measures' });
  const hd95 = table.locator('tbody tr').nth(1);
  await expect(hd95).toContainText('Boundary error (HD95, mm)');
  await expect(hd95.locator('[data-chip]')).toHaveText('Clear difference');
  // The caveat is shown next to the sentence, not only behind Details.
  await expect(answer.getByTestId('verdict-caveat')).toHaveText(
    '6 cases left out of boundary error: no boundary for either model (for example an empty reference).',
  );
  await expect(answer.getByTestId('verdict-caveat')).toBeVisible();
});
