import { readFileSync } from 'node:fs';
import { expect, type Frame, type Locator, type Page } from '@playwright/test';

/** Helpers shared by the radiology (OHIF) specs. */

export interface DropFile {
  name: string;
  base64: string;
}

export function example(name: string): DropFile {
  return { name, base64: readFileSync(`examples/${name}`).toString('base64') };
}

/** Drop files on an element through a synthetic DataTransfer. */
export async function dropFiles(target: Locator, files: DropFile[]): Promise<void> {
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

export async function ohifFrame(page: Page): Promise<Frame> {
  const handle = await page.locator('iframe[title="OHIF viewer"]').elementHandle();
  const frame = await handle!.contentFrame();
  if (!frame) throw new Error('OHIF iframe has no frame');
  return frame;
}

/** Count of non-black pixels in the active OHIF viewport canvas. */
export async function viewportInk(frame: Frame): Promise<number> {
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
  }).catch(() => 0); // the frame is navigating / reloading
}

export async function waitForViewer(page: Page): Promise<void> {
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open', { timeout: 90_000 });
}

/** Open examples/CT_AVM.nii.gz in OHIF and wait until the viewport shows it. */
export async function openCtAvm(page: Page): Promise<Frame> {
  await dropFiles(page.locator('.border-dashed', { hasText: 'Medical image' }).first(), [example('CT_AVM.nii.gz')]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 242 × 154');
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  return frame;
}
