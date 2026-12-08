import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { addModelInReview, addModelSheet, example, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';

/**
 * What a study open and a profile switch leave behind: the profile's viewer,
 * model and cached-model list (privacy on a shared workstation), its recent
 * files and foundation-model state, what deleting a profile removes, the
 * "Reopen last IDC study" record, IDC proxy failures, and the model file
 * chooser.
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
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const frame = await openCtAvm(page);
    await page.getByRole('tab', { name: 'Run' }).click();
    await addModelInReview(page, thresholdModelFiles());
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
    // The finished run moves to the Export panel; Run's picker lists the profile's Library.
    await page.getByRole('tab', { name: 'Run' }).click();
    const cachedModel = page.getByTestId('radiology-run-picker').getByRole('button', { name: /Intensity-Threshold-Test 1\.0\.0/ });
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
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Run' }).getByText('No series open')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Loaded model' })).toHaveCount(0);
    await expect(run).toHaveCount(0);
    await expect(page.getByTestId('radiology-run-picker').getByText('No models in Library yet. Add one to run it here.')).toBeVisible();
    await expect(cachedModel).toHaveCount(0);
    await expect(page.getByTestId('load-last-model')).toHaveCount(0);

    // Back in Local (nothing open now: no question), its model is listed again.
    const again = await openProfiles(page);
    await again.getByRole('button', { name: 'Local', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(cachedModel).toBeVisible();
    expect(dialogs).toHaveLength(1);
  });

  test('each profile keeps its own recent files and foundation-model state; deleting one removes its data', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => void d.accept());
    // A recent-files list from before profiles had their own: it becomes Local's.
    await page.addInitScript(() => {
      if (localStorage.getItem('e2e.seeded')) return;
      localStorage.setItem('e2e.seeded', '1');
      const old = { id: 'old-1', kind: 'image', name: 'legacy-scan.nii.gz', path: 'legacy-scan.nii.gz', bytes: 4096, loadedAt: '2026-01-01T00:00:00Z' };
      localStorage.setItem('tamias.recentFiles.v1', JSON.stringify([old]));
    });
    // Show a page without reloading. A profile switch can change the page while the address
    // stays the same, so step through Home when the hash would not change. Evaluate's setup can
    // also move the address to its draft's step shortly after a profile switch or a reload (PR 11
    // owns that), so a plain page is asked for again until it stays.
    const setHash = (h: string) => page.evaluate((x) => void (window.location.hash = x), h);
    const showOnce = async (hash: string) => {
      if (new URL(page.url()).hash === hash) {
        await setHash('#/home');
        await expect(page).toHaveURL(/#\/home$/, { timeout: 2_000 });
      }
      await setHash(hash);
    };
    const go = async (hash: string) => {
      if (hash.includes('?')) return showOnce(hash); // its query is applied once, then dropped from the address
      await expect(async () => {
        await showOnce(hash);
        await expect.poll(() => new URL(page.url()).hash, { timeout: 2_000 }).toBe(hash);
        await page.waitForTimeout(500);
        expect(new URL(page.url()).hash).toBe(hash);
      }).toPass({ timeout: 30_000 });
    };
    const recent = page.getByText('legacy-scan.nii.gz');
    // Settings › Files is one summary line; Show opens its lists.
    const showFiles = async () => {
      const show = page.locator('#setting-files').getByRole('button', { name: 'Show' });
      await expect(page.getByTestId('files-summary')).toContainText('1 recent file');
      if (await show.isVisible()) await show.click();
    };
    const bench = page.getByTestId('foundation-benchmark-panel');
    const kInput = bench.getByLabel('k (kNN)');
    const picker = page.getByTestId('radiology-run-picker');
    const current = picker.locator('[aria-current="true"]');
    const embeddings = page.getByTestId('foundation-embedding-results');
    const sheet = addModelSheet(page);
    // Add the toy encoder in Review › Run through the Add model sheet: it is loaded there at once.
    const addToyEncoder = async () => {
      await go('#/review/radiology/run');
      await picker.getByTestId('run-add-model').click();
      await sheet.getByTestId('model-files').setInputFiles(['examples/foundation/toy_encoder.json', 'examples/foundation/toy_encoder.onnx']);
      await expect(sheet.getByTestId('add-model-save')).toHaveText('Add to Library');
      await sheet.getByTestId('add-model-save').click();
      await expect(sheet).toBeHidden();
      await expect(current).toContainText('Toy encoder A');
    };
    // Benchmark settings show once a model of the kind is loaded (no configuration before data).
    // Right after a profile switch the new profile's draft can open at step 1; choose the type then.
    const benchmark = async () => {
      await go('#/evaluate/new/cases?kind=foundation');
      const type = page.getByRole('radio', { name: /^Foundation encoders/ });
      await expect(bench.or(type).first()).toBeVisible();
      if (await type.isVisible()) {
        await type.check();
        await page.getByRole('button', { name: 'Next: choose the cases' }).click();
      }
    };

    await page.goto('/#/settings/storage');
    await showFiles();
    await expect(recent).toBeVisible();

    // Local: a foundation model, its embeddings and a benchmark setting.
    await addToyEncoder();
    await page.getByTestId('foundation-run-images').setInputFiles('examples/foundation/images');
    await page.getByTestId('foundation-run-embed').click();
    await expect(embeddings).toContainText('24 images, 16 dimensions');
    await benchmark();
    await kInput.fill('7');

    // Reader2 sees none of it.
    const profiles = await openProfiles(page);
    await profiles.getByLabel('New profile name').fill('Reader2');
    await profiles.getByRole('button', { name: 'Create profile' }).click();
    await expect(page.getByRole('button', { name: 'Profile: Reader2' })).toBeVisible();
    // The comparison draft is per profile; open the benchmark again for Reader2.
    await benchmark();
    await expect(bench.getByText('No embedding model loaded')).toBeVisible();
    await go('#/review/radiology/run');
    await expect(picker.getByText('No models in Library yet. Add one to run it here.')).toBeVisible();
    await expect(embeddings).toHaveCount(0);
    await addToyEncoder();
    await benchmark();
    await expect(kInput).toHaveValue('5');
    await kInput.fill('9');
    await go('#/settings/storage');
    await expect(page.getByText('Open files and cached model weights.')).toBeVisible();
    await expect(recent).toHaveCount(0);
    const readerId = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
    expect(readerId).toMatch(/^reader2-/);

    // Back in Local: its recent files, settings and Library; the model itself was unloaded, so
    // choosing it asks for its files again, and its last embeddings are still there.
    const again = await openProfiles(page);
    await again.getByRole('button', { name: 'Local', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();
    // Local's comparison draft (the benchmark) may reopen on the switch; Storage is where the files are listed.
    await go('#/settings/storage');
    await showFiles();
    await expect(recent).toBeVisible();
    await go('#/review/radiology/run');
    await expect(current).toHaveCount(0);
    await picker.getByRole('button', { name: /^Toy encoder A/ }).click();
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Choose the files of Toy encoder A 1.0.0');
    await sheet.getByTestId('model-files').setInputFiles('examples/foundation/toy_encoder.onnx');
    await sheet.getByTestId('add-model-save').click();
    await expect(sheet).toBeHidden();
    await expect(current).toContainText('Toy encoder A');
    await expect(embeddings).toContainText('24 images, 16 dimensions');
    await benchmark();
    await expect(kInput).toHaveValue('7');

    // Delete Reader2: its keys go, Local's stay.
    const scoped = () => page.evaluate((id) => Object.keys(localStorage).filter((k) => k.endsWith(`__u_${id}`)), readerId!);
    expect((await scoped()).length).toBeGreaterThan(0);
    const menu = await openProfiles(page);
    await menu.getByRole('button', { name: 'Delete profile Reader2' }).click();
    await expect(menu.getByRole('button', { name: 'Reader2', exact: true })).toHaveCount(0);
    await expect.poll(scoped).toEqual([]);

    // After a reload Local still has its data, and the old shared list was moved, not copied again.
    await page.reload();
    await go('#/review/radiology/run');
    await expect(picker.getByRole('button', { name: /^Toy encoder A/ })).toBeVisible();
    await addToyEncoder();
    await benchmark();
    await expect(kInput).toHaveValue('7');
    await go('#/settings/storage');
    await showFiles();
    await expect(recent).toHaveCount(1);
    expect(await page.evaluate(() => localStorage.getItem('tamias.recentFiles.v1'))).toBeNull();
    expect(errors).toEqual([]);
  });

  test('the last IDC study can be reopened after a local study was opened', async ({ page }) => {
    page.on('dialog', (d) => void d.accept());
    await page.goto('/#/radiology');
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
    await page.goto('/#/radiology');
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

  test('the Add model sheet opens one chooser that takes the model and its manifest together', async ({ page }) => {
    // The <input type=file> path (browsers without the File System Access API).
    await page.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).showOpenFilePicker;
    });
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await page.getByRole('tab', { name: 'Run' }).click();
    const picker = page.getByTestId('radiology-run-picker');
    await picker.getByTestId('run-add-model').click();
    const sheet = addModelSheet(page);
    let choosers = 0;
    page.on('filechooser', () => choosers++);
    const chooser = page.waitForEvent('filechooser');
    await sheet.getByRole('button', { name: 'Choose files…' }).click();
    const fc = await chooser;
    expect(fc.isMultiple()).toBe(true);
    await fc.setFiles(
      thresholdModelFiles().map((f) => ({ name: f.name, mimeType: 'application/octet-stream', buffer: Buffer.from(f.base64, 'base64') }))
    );
    await expect(sheet.getByTestId('add-model-save')).toHaveText('Add to Library', { timeout: 30_000 });
    await sheet.getByTestId('add-model-save').click();
    await expect(picker.locator('[aria-current="true"]')).toContainText('Intensity-Threshold-Test', { timeout: 30_000 });
    expect(choosers).toBe(1);

    // Two model files are refused with the reason.
    await picker.getByTestId('run-add-model').click();
    const second = page.waitForEvent('filechooser');
    await sheet.getByRole('button', { name: 'Choose files…' }).click();
    await (await second).setFiles([
      { name: 'threshold_seg.json', mimeType: 'application/json', buffer: readFileSync('examples/threshold_seg.json') },
      { name: 'a.onnx', mimeType: 'application/octet-stream', buffer: readFileSync('examples/threshold_seg.onnx') },
      { name: 'b.onnx', mimeType: 'application/octet-stream', buffer: readFileSync('examples/threshold_seg.onnx') },
    ]);
    await expect(sheet.getByTestId('model-check')).toContainText('Choose one model file; got 2 (a.onnx, b.onnx).');
    await expect(sheet.getByTestId('add-model-save')).toBeDisabled();
  });
});
