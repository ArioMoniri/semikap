import { expect, test, type Page } from '@playwright/test';

/**
 * Run comparison under load (#106). On a slow machine the stored results are
 * read late; a Run pressed before then was judged against an empty draft and
 * lost, so the comparison page never opened. Here the CPU is throttled and
 * the storage read is held for a while: Run stays disabled and says why, and
 * a click made as early as possible still opens the comparison.
 */

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

async function slowMachine(page: Page, holdMs: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  // Slow storage, as under load: the first reads of the origin's files wait.
  await page.addInitScript((ms) => {
    const storage = navigator.storage;
    const open = storage.getDirectory.bind(storage);
    const until = performance.now() + ms;
    storage.getDirectory = () =>
      new Promise((resolve, reject) => setTimeout(() => open().then(resolve, reject), Math.max(0, until - performance.now())));
  }, holdMs);
}

test('a Run pressed while the results are still being read opens the comparison', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await slowMachine(page, 3000);
  await page.goto('/#/evaluate/new/review?example=segmentation');
  await expect(setup(page).getByText('Step 4 of 4')).toBeVisible();
  const run = setup(page).getByRole('button', { name: /^Run comparison/ });
  // Disabled, with the reason, until the results are read and the example added.
  await expect(run).toBeDisabled();
  await expect(run).toHaveAccessibleDescription(/^(Run is available once your results are read\.|Adding the example results…)$/);
  // Clicked as early as it can be: the click waits for Run, and is not lost.
  await run.click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  await expect(page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true }).getByTestId('verdict-sentence')).toBeVisible();
  expect(errors).toEqual([]);
});
