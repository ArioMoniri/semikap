import { expect, test, type Page } from '@playwright/test';
import { buildPyramidalOmeTiff } from './fixtures/ome-tiff';
import { realSlide } from './fixtures/real-slide';

// A2: the slide overview panel. The example slide (a real H&E section,
// CPTAC-COAD, CC BY 4.0) for the thumbnail and properties; an SVS built here
// from other places of the same section for the label and macro images.

test.use({ serviceWorkers: 'block' });

async function open(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  return errors;
}

async function openFile(page: Page, name: string, buffer: Buffer) {
  await page.getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles({ name, mimeType: 'application/octet-stream', buffer });
}

test('overview: thumbnail with the view on it, click to move, and the properties', async ({ page }) => {
  const errors = await open(page);
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  const overview = page.getByTestId('slide-overview');
  await expect(overview.getByTestId('slide-thumbnail')).toHaveAttribute('data-ready', 'true');
  const props = overview.getByTestId('slide-properties');
  await expect(props).toContainText('Size: 2,560 × 1,024 px');
  await expect(props).toContainText('Area: 10.24 × 4.10 mm');
  await expect(props).toContainText('Label and macro images: none in the file');
  await expect(overview.getByRole('switch')).toHaveCount(0);
  // The thumbnail is the section: not blank.
  const filled = await overview.locator('[data-testid="slide-thumbnail"] canvas').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! < 200) dark++;
    return { w: c.width, h: c.height, dark: dark / (d.length / 4) };
  });
  expect([filled.w, filled.h]).toEqual([240, 96]);
  expect(filled.dark).toBeGreaterThan(0.05);

  // Zoom in, then click the right end of the thumbnail: the view's box moves right.
  await page.getByTestId('pathology-viewer').hover();
  await page.mouse.wheel(0, -600);
  const box = overview.getByTestId('slide-thumbnail-view');
  await expect(box).toBeVisible();
  const before = (await box.boundingBox())!;
  const thumb = (await overview.getByTestId('slide-thumbnail').boundingBox())!;
  await page.mouse.click(thumb.x + thumb.width * 0.85, thumb.y + thumb.height / 2);
  await expect.poll(async () => (await box.boundingBox())!.x).toBeGreaterThan(before.x + 40);
  expect(errors).toEqual([]);
});

test('label and macro images stay hidden until the switch is turned on, and again for the next slide', async ({ page }) => {
  const errors = await open(page);
  const real = await realSlide();
  const at = (dx: number, dy: number) => (x: number, y: number) => real.pixel(x + dx, y + dy);
  const svs = Buffer.from(
    buildPyramidalOmeTiff({
      width: 512,
      height: 256,
      levels: 2,
      factor: 4,
      tileSize: 128,
      mpp: null,
      layout: 'ifd-chain',
      levelSubfileType: 0,
      description: 'Aperio Image Library v12.0.15 \n512x256 [0,0 512x256] (128x128) |AppMag = 20|MPP = 0.5',
      pixel: at(1200, 300),
      associated: [
        { width: 96, height: 80, description: 'Aperio Image Library v12.0.15\nlabel 96x80', newSubfileType: 1, pixel: at(100, 100) },
        { width: 200, height: 80, description: 'Aperio Image Library v12.0.15\nmacro 200x80', newSubfileType: 9, pixel: at(1800, 600) },
      ],
    })
  );
  await openFile(page, 'case.svs', svs);
  const overview = page.getByTestId('slide-overview');
  await expect(overview.getByTestId('slide-properties')).toContainText('Label and macro images: label and macro in the file');
  const sw = overview.getByRole('switch', { name: 'Show the label and macro images' });
  await expect(sw).not.toBeChecked();
  await expect(overview.getByText(/can show a patient name, a case number or a barcode/)).toBeVisible();
  await expect(page.getByRole('img', { name: 'label image' })).toHaveCount(0);

  await sw.check();
  await expect(overview.getByTestId('associated-label')).toContainText('Label, 96 × 80 px shown');
  await expect(overview.getByTestId('associated-macro')).toContainText('Macro, 200 × 80 px shown');
  // Never in the slide view (what exports read).
  await expect(page.getByTestId('pathology-viewer').getByRole('img', { name: 'label image' })).toHaveCount(0);
  await sw.uncheck();
  await expect(page.getByRole('img', { name: 'label image' })).toHaveCount(0);
  await sw.check();
  await expect(overview.getByTestId('associated-label')).toBeVisible();

  // The next slide opens with the switch off.
  await openFile(page, 'case2.svs', svs);
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('case2.svs');
  await expect(page.getByTestId('slide-overview').getByRole('switch')).not.toBeChecked();
  await expect(page.getByRole('img', { name: 'label image' })).toHaveCount(0);
  expect(errors).toEqual([]);
});
