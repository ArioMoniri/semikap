import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * De-identified slide copy (#378), end to end, on the real IDC DICOM WSI
 * fixtures (tests/fixtures/pathology/dicom-wsi, CC BY 4.0). Their headers hold
 * test markers in place of the patient's name and ID, the accession number and
 * the slide's barcode: the exported copy must hold none of them, and must have
 * both levels. The bundled example slide (a real CPTAC-COAD JPEG) gets a copy
 * named by its neutral name.
 */

test.use({ serviceWorkers: 'block' });

const DIR = 'tests/fixtures/pathology/dicom-wsi';
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const viewer = (page: Page) => page.getByTestId('pathology-viewer');

async function openPathology(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
}

/** Entries of a stored (uncompressed) ZIP by their local headers. */
function storedEntries(zip: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  let p = 0;
  while (zip.readUInt32LE(p) === 0x04034b50) {
    const size = zip.readUInt32LE(p + 18);
    const nameLen = zip.readUInt16LE(p + 26);
    const extra = zip.readUInt16LE(p + 28);
    const name = zip.subarray(p + 30, p + 30 + nameLen).toString('utf8');
    const start = p + 30 + nameLen + extra;
    out.push({ name, data: zip.subarray(start, start + size) });
    p = start + size;
  }
  return out;
}

test('a DICOM slide exports without its markers, as both levels', async ({ page }) => {
  const lines: string[] = [];
  page.on('console', (m) => lines.push(m.text()));
  await openPathology(page);
  await panel(page).getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles([`${DIR}/gtex/level-0.dcm`, `${DIR}/gtex/level-1.dcm`]);
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('0.494 µm/px', { timeout: 30_000 });

  await panel(page).getByRole('tab', { name: 'Export' }).click();
  const done = page.waitForEvent('download');
  await page.getByRole('button', { name: 'De-identified slide copy' }).click();
  const d = await done;
  expect(d.suggestedFilename()).toMatch(/^slide-[0-9a-f]{12}__deidentified\.zip$/);
  const zip = readFileSync((await d.path())!);
  expect(zip.toString('latin1')).not.toMatch(/SENTINEL/);
  const entries = storedEntries(zip);
  expect(entries.map((e) => e.name)).toEqual([expect.stringMatching(/\/instance-001\.dcm$/), expect.stringMatching(/\/instance-002\.dcm$/)]);
  for (const e of entries) expect(e.data.subarray(128, 132).toString('latin1')).toBe('DICM');
  await expect(page.getByTestId('pathology-deid-note')).toContainText('No label, macro or overview image was in the file');
  expect(lines.join('\n')).not.toMatch(/SENTINEL/);
});

test('the example slide exports a copy named by its neutral name', async ({ page }) => {
  await openPathology(page);
  await panel(page).getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('µm/px', { timeout: 30_000 });
  await panel(page).getByRole('tab', { name: 'Export' }).click();
  const done = page.waitForEvent('download');
  await page.getByRole('button', { name: 'De-identified slide copy' }).click();
  const d = await done;
  expect(d.suggestedFilename()).toMatch(/__deidentified\.jpg$/);
  const jpg = readFileSync((await d.path())!);
  expect([jpg[0], jpg[1]]).toEqual([0xff, 0xd8]);
});
