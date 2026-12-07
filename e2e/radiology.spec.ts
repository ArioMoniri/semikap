import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Locator, type Page } from '@playwright/test';

/**
 * Radiology viewer (OHIF) end to end: local NIfTI → OHIF viewport, model
 * output → OHIF segmentation, IDC series → OHIF viewport.
 */

interface DropFile {
  name: string;
  base64: string;
}

function example(name: string): DropFile {
  return { name, base64: readFileSync(`examples/${name}`).toString('base64') };
}

/** Drop files on an element through a synthetic DataTransfer. */
async function dropFiles(target: Locator, files: DropFile[]): Promise<void> {
  const dataTransfer = await target.page().evaluateHandle((list: DropFile[]) => {
    const dt = new DataTransfer();
    for (const f of list) {
      const bin = atob(f.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name));
    }
    return dt;
  }, files);
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
}

async function ohifFrame(page: Page): Promise<Frame> {
  const handle = await page.locator('iframe[title="OHIF viewer"]').elementHandle();
  const frame = await handle!.contentFrame();
  if (!frame) throw new Error('OHIF iframe has no frame');
  return frame;
}

/** Count of non-black pixels in the active OHIF viewport canvas. */
async function viewportInk(frame: Frame): Promise<number> {
  return frame.evaluate(() => {
    let best = 0;
    for (const c of Array.from(document.querySelectorAll('canvas'))) {
      if (c.width < 64 || c.height < 64) continue;
      const ctx = c.getContext('2d');
      if (!ctx) continue;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! > 30) n++;
      best = Math.max(best, n);
    }
    return best;
  });
}

async function waitForViewer(page: Page): Promise<void> {
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open', { timeout: 90_000 });
}

test.describe('radiology viewer (OHIF)', () => {
  test('opens a local NIfTI in OHIF and shows a model result as a segmentation', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await waitForViewer(page);

    // 1) CT_AVM.nii.gz → OHIF viewport renders a non-blank image.
    await dropFiles(page.locator('.border-dashed', { hasText: 'Medical image' }).first(), [example('CT_AVM.nii.gz')]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 242 × 154');
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

    // 2) threshold_seg.onnx → result appears in OHIF's segmentation panel.
    await dropFiles(page.locator('.border-dashed', { hasText: 'ONNX model + manifest' }).first(), [
      example('threshold_seg.onnx'),
      example('threshold_seg.json'),
    ]);
    const run = page.getByRole('button', { name: /^Run$/ });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
    await expect(frame.getByText(/Intensity-Threshold-Test output/).first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('opens an IDC CT series in OHIF', async ({ page }) => {
    await page.goto('/');
    await waitForViewer(page);
    const idcCard = page
      .getByText('IDC + TCIA public data')
      .locator('xpath=ancestor::div[.//button[normalize-space()="Browse"]][1]');
    await idcCard.getByRole('button', { name: 'Browse' }).click();
    await page.getByPlaceholder('e.g. TCGA-CC-A8KK').fill('LIDC-IDRI-0001');
    await page.getByRole('button', { name: /^Search$/ }).click();
    // The patient has a DX and a CT study: expand both, open the CT series.
    const studies = page.getByRole('button', { name: /LIDC-IDRI-0001/ });
    await expect(studies.first()).toBeVisible({ timeout: 60_000 });
    for (let i = 0; i < (await studies.count()); i++) await studies.nth(i).click();
    const ctRow = page
      .locator('li')
      .filter({ has: page.getByRole('button', { name: 'Open' }) })
      .filter({ hasText: /^CT/ });
    await ctRow.first().getByRole('button', { name: 'Open' }).click({ timeout: 60_000 });
    await expect(page.getByRole('status', { name: 'Study' })).toContainText(/512 × 512/, { timeout: 180_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 120_000 }).toBeGreaterThan(2000);
  });
});
