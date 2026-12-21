import { expect, test } from '@playwright/test';
const said = 'Details closed to keep the image wide enough. The Details button opens it again.';
const shownWidthOf = (page: import('@playwright/test').Page) => async () => {
  let widest = 0;
  for (const el of await page.getByText(said, { exact: true }).all()) widest = Math.max(widest, (await el.boundingBox())?.width ?? 0);
  return widest;
};
test('A: note stays on screen -> message names the value', async ({ page }) => {
  await page.setContent(`<div style="width:600px"><span>${said}</span></div>`);
  await expect.poll(shownWidthOf(page), { timeout: 2_000 }).toBeLessThan(2);
});
test('B: note goes between count and boundingBox -> bare predicate timeout', async ({ page }) => {
  await page.setContent(`<div style="width:600px"><span id="n">${said}</span></div>`);
  // The note is dismissed a moment after the poll has listed it (the shell's dismissToast).
  await page.exposeFunction('noop', () => 0);
  const shownWidth = async () => {
    let widest = 0;
    const all = await page.getByText(said, { exact: true }).all();
    await page.evaluate(() => document.getElementById('n')?.remove());
    for (const el of all) widest = Math.max(widest, (await el.boundingBox())?.width ?? 0);
    return widest;
  };
  await expect.poll(shownWidth, { timeout: 2_000 }).toBeLessThan(2);
});
