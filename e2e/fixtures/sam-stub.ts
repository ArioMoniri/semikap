import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

/**
 * The stand-in SAM pair of examples/sam-stub/ (scripts/build_sam_stub_onnx.py,
 * #127): loaded in Review › Segment through "Choose model files", so a spec
 * needs no download.
 */

const STUB = 'examples/sam-stub';
/** The stub's name, as the Segment step shows it once loaded. */
export const SAM_STUB_NAME = 'SAM test stub (draws the prompts)';

/** Before the page loads: a stand-in for the system file dialog that gives the files queued on window.__picks, one per call. */
export async function standInFilePicker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__picks = [];
    w.showOpenFilePicker = async () => {
      const file: File | undefined = w.__picks.shift();
      if (!file) throw new DOMException('cancelled', 'AbortError');
      return [{ kind: 'file', name: file.name, getFile: async () => file }];
    };
  });
}

/**
 * Open the Segment step and load the stub as model files from disk: the
 * manifest, then the encoder, then the decoder, as "Choose model files" asks
 * for them (needs {@link standInFilePicker}).
 */
export async function loadSamStub(page: Page): Promise<void> {
  const files = ['manifest.json', 'encoder.onnx', 'decoder.onnx'].map((name) => ({ name, base64: readFileSync(`${STUB}/${name}`).toString('base64') }));
  await page.evaluate((files) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__picks = files.map((f) => new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name));
  }, files);
  await page.getByRole('tab', { name: 'Segment' }).click();
  const panel = page.locator('#rad-panel-segment');
  await panel.getByRole('button', { name: 'Choose model files' }).click();
  await expect(panel.getByText(SAM_STUB_NAME)).toBeVisible();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expect(await page.evaluate(() => (window as any).__picks.length)).toBe(0);
}
