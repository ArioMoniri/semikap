import { expect, test, type Page } from '@playwright/test';

/**
 * #59: "Try with example data" and the other example buttons unmount once
 * the example loads. From the keyboard, focus must then land on the loaded
 * content, not fall back to <body>.
 */
async function pressExample(page: Page, button: ReturnType<Page['getByRole']>) {
  await button.focus();
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
}

const active = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return { tag: a?.tagName ?? null, id: a?.id ?? '', label: a?.getAttribute('aria-label') ?? '', text: (a?.textContent ?? '').trim().slice(0, 40) };
  });

test('Leaderboard: focus moves to the segmentation runs after "Try with example data"', async ({ page }) => {
  await page.goto('/#/benchmark/leaderboard');
  await pressExample(page, page.getByRole('button', { name: 'Try with example data' }));
  await expect(page.getByRole('table', { name: 'Model ranking' })).toContainText('nnUNet-3d');
  await expect.poll(async () => (await active(page)).id).toBe('benchmark-segmentation-runs');
  await expect(page.getByRole('region', { name: 'Segmentation runs' })).toBeFocused();
});

test('Classification: focus moves to the score-column choice after "Try with example data"', async ({ page }) => {
  await page.goto('/#/benchmark/tasks');
  const classify = page.getByRole('region', { name: 'Classification', exact: true });
  await pressExample(page, classify.getByRole('button', { name: 'Try with example data' }));
  await expect(classify.getByRole('group', { name: 'Choose the score column' })).toBeFocused();
});

for (const tab of ['overview', 'agreement']) {
  test(`Monitor › ${tab}: focus moves to the loaded records after "Use the sample records"`, async ({ page }) => {
    await page.goto(`/#/monitor/${tab}`);
    const monitoring = page.getByTestId('monitoring-panel');
    await pressExample(page, monitoring.getByRole('button', { name: 'Use the sample records' }));
    await expect.poll(async () => (await active(page)).text).toBe('200 exams');
  });
}

test('Agent traces: focus moves to the loaded traces after "Use the example work-up"', async ({ page }) => {
  await page.goto('/#/benchmark/traces');
  const traces = page.getByRole('region', { name: 'Diagnostic trace evaluation' });
  await pressExample(page, traces.getByRole('button', { name: 'Use the example work-up' }));
  await expect.poll(async () => (await active(page)).text).toBe('8 traces from 1 file');
  expect((await active(page)).tag).not.toBe('BODY');
});
