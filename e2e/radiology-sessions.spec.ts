import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { dropFiles, example, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * What a study open and a profile switch leave behind: the profile's viewer,
 * model and cached-model list (privacy on a shared workstation), the "Reopen
 * last IDC study" record, IDC proxy failures, and the model file chooser.
 */

function thresholdModelFiles() {
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
  manifest.spacing = [0.72, 0.721, 1];
  return [
    example('threshold_seg.onnx'),
    { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ];
}

/** Display sets OHIF has active (-1 while the viewer document is loading). */
function activeDisplaySets(frame: Frame): Promise<number> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      return s ? s.displaySetService.getActiveDisplaySets().length : -1;
    })
    .catch(() => -1);
}

async function openProfiles(page: Page) {
  await page.getByRole('button', { name: /^Profile: / }).click();
  return page.getByRole('dialog', { name: 'Profiles' });
}

/** Search IDC for LIDC-IDRI-0001 and open its CT series. */
async function openLidcCt(page: Page) {
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await page.getByPlaceholder('e.g. TCGA-CC-A8KK').fill('LIDC-IDRI-0001');
  await page.getByLabel('Modality').selectOption('CT');
  await page.getByRole('button', { name: /^Search$/ }).click();
  const study = page.getByRole('button', { name: /LIDC-IDRI-0001/ });
  await expect(study.first()).toBeVisible({ timeout: 60_000 });
  await study.first().click();
  const ctRow = page
    .locator('li li')
    .filter({ has: page.getByRole('button', { name: 'Open' }) })
    .filter({ hasText: /Series 3000566/ });
  await expect(ctRow).toHaveCount(1, { timeout: 60_000 });
  return ctRow.getByRole('button', { name: 'Open' });
}

test.describe('study and profile state', () => {
  test.setTimeout(300_000);

  test('a profile switch closes the study, unloads the model and hides the other profile\'s cached models', async ({ page }) => {
    const dialogs: string[] = [];
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.accept();
    });
    await page.goto('/');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await page.getByRole('tab', { name: 'Model' }).click();
    await dropFiles(page.getByTestId('model-dropzone'), thresholdModelFiles());
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
    // The finished run moves to the Export panel; the cached list is under Model.
    await page.getByRole('tab', { name: 'Model' }).click();
    const cachedModel = page.getByRole('button', { name: /Intensity-Threshold-Test 1\.0\.0/ });
    await expect(cachedModel).toBeVisible();

    // A second reader with a passphrase. The open study has a segmentation:
    // the switch asks first.
    const profiles = await openProfiles(page);
    await profiles.getByLabel('New profile name').fill('Reader2');
    await profiles.getByLabel('Passphrase for the new profile (optional)').fill('correct horse');
    await profiles.getByRole('button', { name: 'Create profile' }).click();
    await expect(page.getByRole('button', { name: 'Profile: Reader2' })).toBeVisible();
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toMatch(/The open study has 1 segmentation\. Switching to a new profile closes it/);

    await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open');
    await expect.poll(() => activeDisplaySets(frame), { timeout: 60_000 }).toBe(0);
    await page.getByRole('tab', { name: 'Model' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Model' }).getByText('No series open')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Loaded model' })).toHaveCount(0);
    await expect(run).toHaveCount(0);
    await expect(page.getByText('Models you load are kept in this browser and listed here.')).toBeVisible();
    await expect(cachedModel).toHaveCount(0);
    await expect(page.getByTestId('load-last-model')).toHaveCount(0);

    // Back in Local (nothing open now: no question), its model is listed again.
    const again = await openProfiles(page);
    await again.getByRole('button', { name: 'Local', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();
    await page.getByRole('tab', { name: 'Model' }).click();
    await expect(cachedModel).toBeVisible();
    expect(dialogs).toHaveLength(1);
  });

  test('the last IDC study can be reopened after a local study was opened', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    await page.goto('/');
    await waitForViewer(page);
    await (await openLidcCt(page)).click();
    const status = page.getByRole('status', { name: 'Study' });
    await expect(status).toContainText(/512 × 512/, { timeout: 180_000 });

    await page.getByRole('radio', { name: 'Local' }).click();
    await openCtAvm(page);
    await page.reload();
    await waitForViewer(page);
    await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
    await page.getByRole('button', { name: 'Reopen last IDC study' }).click();
    await expect(status).toContainText(/512 × 512/, { timeout: 180_000 });
    await expect(status).not.toContainText('CT_AVM');
    await expect(page.getByText(/Could not reopen the IDC study/)).toHaveCount(0);
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 120_000 }).toBeGreaterThan(2000);
  });

  test('an IDC open fails fast and says why when the image proxy refuses or the network is down', async ({ page, context }) => {
    await page.goto('/');
    await waitForViewer(page);
    const open = await openLidcCt(page);
    await expect(page.getByText('Image proxy reachable')).toBeVisible({ timeout: 30_000 });

    // The proxy's daily quota is used up: HTTP 403.
    await context.route('https://proxy.imaging.datacommons.cancer.gov/**', (r) => r.fulfill({ status: 403, body: 'Forbidden' }));
    let t0 = Date.now();
    await open.click();
    await expect(page.getByText(/refused the request \(HTTP 403\)/).first()).toBeVisible({ timeout: 15_000 });
    expect(Date.now() - t0).toBeLessThan(15_000);
    await expect(page.getByText('Image proxy not reachable')).toBeVisible();
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open');

    // A server error reads differently.
    await context.unroute('https://proxy.imaging.datacommons.cancer.gov/**');
    await context.route('https://proxy.imaging.datacommons.cancer.gov/**', (r) => r.fulfill({ status: 503, body: 'down' }));
    await open.click();
    await expect(page.getByText(/server error \(HTTP 503\)/).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/HTTP 403/)).toHaveCount(0);

    // Offline.
    await context.unroute('https://proxy.imaging.datacommons.cancer.gov/**');
    await context.setOffline(true);
    t0 = Date.now();
    await open.click();
    await expect(page.getByText(/This computer is offline/).first()).toBeVisible({ timeout: 15_000 });
    expect(Date.now() - t0).toBeLessThan(15_000);
    await context.setOffline(false);
  });

  test('Choose model files opens one chooser that takes the model and its manifest together', async ({ page }) => {
    // The <input type=file> path (browsers without the File System Access API).
    await page.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).showOpenFilePicker;
    });
    await page.goto('/');
    await waitForViewer(page);
    await page.getByRole('tab', { name: 'Model' }).click();
    let choosers = 0;
    page.on('filechooser', () => choosers++);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose model files' }).click();
    const fc = await chooser;
    expect(fc.isMultiple()).toBe(true);
    const accept = await fc.element().getAttribute('accept');
    expect(accept).toContain('.onnx');
    expect(accept).toContain('.ort');
    expect(accept).toContain('.json');
    await fc.setFiles(
      thresholdModelFiles().map((f) => ({ name: f.name, mimeType: 'application/octet-stream', buffer: Buffer.from(f.base64, 'base64') }))
    );
    await expect(page.getByRole('heading', { name: 'Loaded model' })).toBeVisible({ timeout: 30_000 });
    expect(choosers).toBe(1);

    // Two model files are refused with the reason.
    const second = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose model files' }).click();
    await (await second).setFiles([
      { name: 'a.onnx', mimeType: 'application/octet-stream', buffer: readFileSync('examples/threshold_seg.onnx') },
      { name: 'b.onnx', mimeType: 'application/octet-stream', buffer: readFileSync('examples/threshold_seg.onnx') },
    ]);
    await expect(page.getByText(/got 2 model files \(a\.onnx, b\.onnx\)/)).toBeVisible();
  });
});
