import { expect, test, type Page } from '@playwright/test';

// The cursor readout always gives the slide pixel under the pointer in the
// view on screen, also in the frames right after the viewer changes size
// (Details opened, a window resize). OpenSeadragon applies a new container
// size on its next animation frame, keeping the centre and the scale; a
// pointer event in between was converted with the old size, so its readout
// was off by half the change (CI, pathology-aniso-pixels: 67 px). On the
// example slide (CPTAC-COAD, CC BY 4.0).

test.use({ serviceWorkers: 'block' });

/** Change the viewer's size and move the pointer over the slide at once,
 *  before OpenSeadragon's next frame: the readout of that move. */
async function readoutRightAfterResize(page: Page, x: number, y: number, width: number): Promise<string> {
  await page.evaluate((width) => {
    const host = document.querySelector<HTMLElement>('[data-testid="pathology-viewer"]')!;
    host.style.right = 'auto';
    host.style.width = `${width}px`;
  }, width);
  await page.mouse.move(x, y);
  await page.waitForTimeout(100);
  return page.getByRole('status', { name: 'Cursor position' }).innerText();
}

test('the readout matches the view in the frames right after the viewer changes size', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/review/pathology/open');
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const x = box.x + 200;
  const y = box.y + box.height / 2;

  await page.mouse.move(x, y - 40);
  await expect(page.getByRole('status', { name: 'Cursor position' })).toContainText('px');
  const straightAfter = await readoutRightAfterResize(page, x, y, Math.round(box.width * 0.6));
  // The same point once OpenSeadragon has resized its view.
  await page.waitForTimeout(500);
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  const settled = await page.getByRole('status', { name: 'Cursor position' }).innerText();
  expect(straightAfter, 'readout straight after the resize').toBe(settled);

  // Turned and mirrored (#297): the view still turns about its centre, so the same holds.
  await page.getByRole('button', { name: 'Turn right' }).click();
  await page.getByRole('button', { name: 'Mirror' }).click();
  await page.waitForTimeout(1500);
  const now = (await page.getByTestId('pathology-viewer').boundingBox())!;
  await page.mouse.move(x, y - 40);
  const turned = await readoutRightAfterResize(page, x, y, Math.round(now.width * 1.4));
  await page.waitForTimeout(500);
  await page.mouse.move(x + 1, y);
  await page.mouse.move(x, y);
  const turnedSettled = await page.getByRole('status', { name: 'Cursor position' }).innerText();
  expect(turned, 'turned and mirrored: readout straight after the resize').toBe(turnedSettled);
  expect(errors).toEqual([]);
});
