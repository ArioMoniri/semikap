import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// A1: the channels and focal planes of a slide that holds several. The slide
// is tests/fixtures/pathology/multichannel_zstack.ome.tif: the red, green and
// blue samples of the real example H&E section (CPTAC-COAD, CC BY 4.0) stored
// as three 16-bit channels, at two places of the section as two focal planes
// (scripts/build_multichannel_fixture.py). Shown alone, a channel is grey;
// the three together in red, green and blue give the colour section back.

test.use({ serviceWorkers: 'block' });

async function openSlide(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  await page.getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({
    name: 'multichannel_zstack.ome.tif',
    mimeType: 'application/octet-stream',
    buffer: readFileSync(join(process.cwd(), 'tests/fixtures/pathology/multichannel_zstack.ome.tif')),
  });
  return errors;
}

/** Share of sampled viewer pixels that are clearly coloured (not grey). */
async function colourShare(page: Page): Promise<number> {
  await expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-tiles-reading', '0');
  const png = await page.getByTestId('pathology-viewer').screenshot();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    // The middle half of the view: the slide, not the navigator or the background.
    const d = ctx.getImageData(c.width >> 2, c.height >> 2, c.width >> 1, c.height >> 1).data;
    let n = 0;
    let coloured = 0;
    for (let i = 0; i < d.length; i += 4 * 7) {
      n++;
      if (Math.max(Math.abs(d[i]! - d[i + 1]!), Math.abs(d[i + 1]! - d[i + 2]!)) > 25) coloured++;
    }
    return coloured / n;
  }, png.toString('base64'));
}

test('channels: turn on, colour and window each one; choose the focal plane or extended focus', async ({ page }) => {
  const errors = await openSlide(page);
  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('Channel 1 of 3 (Red) shown');
  await expect(meta).toContainText('Focal plane 1 of 2 shown');
  const panel = page.getByRole('group', { name: 'Channels and focal planes' });
  await expect(panel.getByRole('checkbox', { name: 'Red' })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: 'Green' })).not.toBeChecked();
  await expect(panel.getByTestId('stack-legend')).toHaveText('Channel: Red, as stored; focal plane 1 of 2');
  // The last channel on cannot be turned off.
  await expect(panel.getByRole('checkbox', { name: 'Red' })).toBeDisabled();
  // One channel alone: grey.
  await expect.poll(() => colourShare(page)).toBeLessThan(0.02);

  // Green and blue on: each in the file's colour, the red channel takes red.
  await panel.getByRole('checkbox', { name: 'Green' }).check();
  await expect(meta).toContainText('2 of 3 channels (Red, Green) shown together');
  await panel.getByRole('checkbox', { name: 'Blue' }).check();
  await expect(meta).toContainText('3 channels (Red, Green, Blue) shown together in one colour image');
  await expect(panel.getByTestId('stack-legend')).toHaveText('Channels: Red #ff0000, Green #00ff00, Blue #0000ff; focal plane 1 of 2');
  // Each channel in the same window (0 to 25500, the samples are 8-bit values × 100): the H&E colours come back.
  for (const [i] of ['Red', 'Green', 'Blue'].entries()) {
    const row = panel.getByTestId(`channel-${i}`);
    await row.getByLabel('Minimum').fill('0');
    await row.getByLabel('Maximum').fill('25500');
    await row.getByRole('button', { name: 'Apply' }).click();
    await expect(row.getByRole('button', { name: 'Automatic' })).toBeEnabled();
  }
  await expect.poll(() => colourShare(page)).toBeGreaterThan(0.3);

  // A colour and a name of the user's choice.
  const blue = panel.getByTestId('channel-2');
  await blue.getByLabel('Colour of Blue').fill('#ffff00');
  await blue.getByLabel('Name').fill('Counterstain');
  await blue.getByLabel('Name').blur();
  await expect(blue.getByText('In the file: Blue')).toBeVisible();
  await expect(panel.getByTestId('stack-legend')).toContainText('Counterstain #ffff00');

  // The other focal plane, then the extended focus of both.
  await panel.getByLabel('Focal plane', { exact: true }).selectOption({ label: 'Plane 2 of 2' });
  await expect(meta).toContainText('Focal plane 2 of 2 shown');
  await panel.getByLabel('Focal plane', { exact: true }).selectOption({ value: 'extended-focus' });
  await expect(meta).toContainText('Extended focus of 2 focal planes shown');
  await expect.poll(() => colourShare(page)).toBeGreaterThan(0.3);
  expect(errors).toEqual([]);
});
