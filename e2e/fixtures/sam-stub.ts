import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

/**
 * The stand-in SAM pair of examples/sam-stub/ (scripts/build_sam_stub_onnx.py,
 * #127): loaded in Review › Segment through "Choose model files", so a spec
 * needs no download.
 */

const STUB = 'examples/sam-stub';
/** The stub's name, as the Segment step shows it once loaded. */
const SAM_STUB_NAME = 'SAM test stub (draws the prompts)';

/**
 * Open the Segment step and load the stub as model files from disk: one
 * click on "Choose model files" opens one file dialog, which takes the
 * manifest, the encoder and the decoder at once.
 */
export async function loadSamStub(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Segment' }).click();
  const panel = page.locator('#rad-panel-segment');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), panel.getByRole('button', { name: 'Choose model files' }).click()]);
  await chooser.setFiles(
    ['manifest.json', 'encoder.onnx', 'decoder.onnx'].map((name) => ({
      name,
      mimeType: name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
      buffer: readFileSync(`${STUB}/${name}`),
    }))
  );
  await expect(panel.getByText(SAM_STUB_NAME)).toBeVisible();
}
