import { expect, test, type Browser, type Frame, type Locator, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_CT } from './fixtures/example-ct';
import { addModelInReview, addModelSheet, drawByHand, dropFiles, example, ohifFrame, openCtAvm, openShippedExample, viewportInk, waitForViewer } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';
import { wideGamutTestProfile } from './fixtures/icc';
import { realJpegTiledSlide } from './fixtures/real-jpeg-slide';

/**
 * Screenshots of the app in use, for README.md. Opt-in: run after `npm run build` with
 *   UPDATE_README_SCREENSHOTS=1 npm run e2e -- e2e/readme-screenshots.spec.ts
 * (add E2E_SAM=1 for the SAM picture), then make the files smaller with
 *   pngquant --quality 75-95 --speed 1 --strip --force --skip-if-larger --ext .png docs/assets/screenshots/readme-*.png
 * (50-75 for readme-radiology.png, 40-65 for readme-pathology.png and readme-pathology-overlays.png,
 * the photo-like ones). The cropped light and dark pictures README.md and the project page show
 * (docs/assets/screenshots/readme/, the "README pictures" tests at the end) take
 *   pngquant --quality 70-92 --speed 1 --strip --force --skip-if-larger --ext .png docs/assets/screenshots/readme/*.png
 * (50-80 for review-ct-*.png and pathology-slide-*.png).
 * Light theme, 1440 × 900 at 2× pixel density. Every image shown is a real,
 * public, de-identified one from examples/ (the chest CT and the head and neck
 * CT angiogram, the colon slide); tables use the made-up example results that
 * come with the app, and the locked-study pictures the made-up Ki-67 tables of
 * tests/fixtures/pathology-ki67; the overlays are the GeoJSON fixtures drawn on the
 * colon slide. No patient data ends up in the repo, and every request
 * that leaves the app's origin is refused, except the SAM 2.1 Tiny download
 * from huggingface.co for the SAM picture (through HTTPS_PROXY when set).
 */

test.skip(process.env.UPDATE_README_SCREENSHOTS !== '1', 'set UPDATE_README_SCREENSHOTS=1 to regenerate');

const VIEWPORT = { width: 1440, height: 900 };
const OUT = join('docs', 'assets', 'screenshots');

/** Hosts of the SAM 2.1 Tiny checkpoint (the model, not an image). */
const HUGGING_FACE = /(^|\.)(huggingface\.co|hf\.co)$/;

async function newPage(browser: Browser, opts: { huggingFace?: boolean } = {}): Promise<Page> {
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  // No service worker: its one-off "ready to work offline" notice is not part of any screen shown here.
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'light',
    serviceWorkers: 'block',
    ...(opts.huggingFace && proxy ? { proxy: { server: proxy, bypass: '127.0.0.1,localhost' } } : {}),
  });
  await context.addInitScript(() => localStorage.setItem('tamias-theme', 'light'));
  // Offline only: nothing in these pictures may come from the network.
  await context.route(/^(https?|wss?):/, (route) => {
    const url = new URL(route.request().url());
    const allowed = url.hostname === '127.0.0.1' || (opts.huggingFace === true && HUGGING_FACE.test(url.hostname));
    return allowed ? route.continue() : route.abort('internetdisconnected');
  });
  return context.newPage();
}

/** Notices ("Added … to Library.") are not part of the screen being shown. */
async function dismissNotices(page: Page): Promise<void> {
  const dismiss = page.getByRole('status').getByRole('button', { name: 'Dismiss', exact: true });
  for (let i = 0; i < 10 && (await dismiss.count()) > 0; i++) await dismiss.first().click();
}

async function save(page: Page, name: string, only?: Locator): Promise<void> {
  await dismissNotices(page);
  // No error anywhere on the page.
  await expect(page.getByRole('alert')).toHaveCount(0);
  // Nothing may still be loading.
  await expect(page.getByText(/Loading|Checking the files/)).toHaveCount(0);
  await expect(page.locator('.animate-spin:visible')).toHaveCount(0);
  // Let fonts and the last chart transition settle; no caret in the picture.
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, VIEWPORT.height - 1);
  await page.waitForTimeout(600);
  writeFileSync(join(OUT, name), await (only ?? page).screenshot({ type: 'png' }));
}

/** Scroll the page's own scroller so `target` starts just below the top bar, or ends just above the status bar. */
async function scrollTo(target: Locator, edge: 'start' | 'end'): Promise<void> {
  await target.evaluate((el, at) => {
    el.scrollIntoView({ block: at });
    let p = el.parentElement;
    while (p && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
    p?.scrollBy(0, at === 'start' ? -40 : 40);
  }, edge);
}

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

test('home', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/home');
  const home = page.getByRole('main', { name: 'Home' });
  await expect(home.getByRole('heading', { level: 1 })).toHaveText('What do you want to do?');
  await save(page, 'readme-home.png');
});

/** Set the window of every viewport (OHIF's own VOI), so the picture shows soft tissue or vessels. */
async function setWindow(frame: Frame, lower: number, upper: number): Promise<void> {
  await frame.evaluate(
    ([lo, hi]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cs = (window as any).cornerstone;
      for (const engine of cs.getRenderingEngines()) {
        for (const vp of engine.getViewports()) {
          vp.setProperties({ voiRange: { lower: lo, upper: hi } });
          vp.render();
        }
      }
    },
    [lower, upper]
  );
}

test('radiology: the real chest CT with a model segmentation and its label volumes', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await newPage(browser);
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  // examples/real/chest_ct.nii.gz: Lung-PET-CT-Dx via IDC, CC BY 4.0 (examples/real/README.md).
  await dropFiles(page.getByTestId('image-dropzone'), [{ ...example('real/chest_ct.nii.gz'), name: 'chest_ct.nii.gz' }]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41', { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
  await page.getByRole('tab', { name: 'Export' }).click();
  await expect(page.getByRole('table', { name: 'Label volumes' }).locator('tbody tr')).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByText(/updating/i)).toHaveCount(0, { timeout: 30_000 });
  // Soft-tissue window (W 400, L 40 HU).
  await setWindow(frame, -160, 240);
  await save(page, 'readme-radiology.png');
});

test('pathology: the real example slide with the tissue-mask model', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await newPage(browser);
  await page.goto('/#/review/pathology/open');
  const viewer = page.getByRole('region', { name: 'Whole-slide viewer' });
  await viewer.getByRole('button', { name: 'Open the example' }).click();
  const panel = page.getByRole('complementary', { name: 'Pathology panel' });
  const row = panel.getByTestId('example-row');
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg');
  await row.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(panel.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  await panel.getByRole('tab', { name: 'Open' }).click();
  await expect(row).toContainText('The tissue mask is drawn on the slide in green.');
  await save(page, 'readme-pathology.png');
});

/** Names of the segmentations the viewer holds. */
async function segmentationNames(frame: Frame): Promise<string[]> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      return s ? (s.segmentationService.getSegmentations() as { label: string }[]).map((x) => x.label).sort() : [];
    })
    .catch(() => []);
}

test('evaluate: a saved comparison of two models on the same cases', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/evaluate/new/review?example=segmentation');
  await expect(setup(page).getByText('Step 4 of 4')).toBeVisible();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByTestId('verdict-sentence')).toBeVisible();
  await save(page, 'readme-comparison.png');
});

test('evaluate: the example comparison from real images, a case opened in Review with both masks', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await newPage(browser);
  // Two test models of the kit, run on the chest CT that comes with the app.
  await page.goto('/#/evaluate/new/review?example=chest-ct');
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/, { timeout: 60_000 });
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/, { timeout: 180_000 });
  await expect(page.getByTestId('verdict-sentence').first()).toBeVisible();
  const disagree = page.getByRole('table', { name: 'Cases where the models disagree most' });
  await disagree.getByRole('button', { name: 'Open chest_ct in Review with both masks' }).click();
  await expect(page.getByRole('status', { name: 'Study' })).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  const frame = await ohifFrame(page);
  await expect.poll(() => segmentationNames(frame), { timeout: 60_000 }).toEqual(['Example model: threshold demo', 'Example model: vessel band-pass']);
  await expect(page.getByRole('link', { name: 'Back to comparison' })).toBeVisible();
  await page.waitForTimeout(1500);
  await setWindow(frame, -160, 240);
  await save(page, 'readme-open-in-review.png');
});

test('review: after a reload, the app offers the masks not yet exported', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await newPage(browser);
  page.on('dialog', (d) => void d.accept());
  // The app's own question (Close the open study?) is answered yes too (#234).
  await answerQuestions(page);
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await openShippedExample(page);
  const frame = await ohifFrame(page);
  await drawByHand(frame, 'Nodule', [{ index: 1, slices: [18, 19, 20, 21, 22], x: [100, 119], y: [80, 99] }]);
  // Kept on this computer as it changes: wait until the copy is written.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          try {
            const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('tamias-unsaved-work');
            type It = { entries(): AsyncIterable<[string, FileSystemHandle]> };
            for await (const [, h] of (dir as unknown as It).entries()) {
              if (h.kind !== 'directory') continue;
              for await (const [n] of (h as unknown as It).entries()) if (n.endsWith('.bin')) return true;
            }
          } catch {
            // Not written yet.
          }
          return false;
        }),
      { timeout: 30_000 }
    )
    .toBe(true);
  // A narrower window, so the strip reads at README width.
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.reload();
  await waitForViewer(page);
  const offer = page.getByRole('region', { name: 'Restore your work' });
  await expect(offer).toContainText(`Restore your work on ${EXAMPLE_CT.fileName}?`, { timeout: 30_000 });
  // The strip alone: in the whole window it is a thin line at the bottom.
  await save(page, 'readme-restore.png', offer);
});

/** A bright structure on the active viewport's slice (the `rank`-th largest above 40 % of the slice maximum), and where it is on screen. */
async function brightStructure(frame: Frame, rank: number): Promise<[number, number]> {
  return frame.evaluate(async (rank) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const cs = w.cornerstone;
    const vp = cs.getEnabledElementByViewportId(w.services.viewportGridService.getActiveViewportId()).viewport;
    const imageId: string = vp.getCurrentImageId();
    const img = cs.cache.getImage(imageId) ?? (await cs.imageLoader.loadAndCacheImage(imageId));
    const px: ArrayLike<number> = img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData();
    const cols: number = img.columns;
    const rows: number = img.rows;
    let max = 0;
    for (let i = 0; i < px.length; i++) max = Math.max(max, px[i]!);
    const seen = new Uint8Array(cols * rows);
    const comps: number[][] = [];
    for (let s = 0; s < px.length; s++) {
      if (seen[s] || px[s]! <= 0.4 * max) continue;
      const comp = [s];
      seen[s] = 1;
      for (let q = 0; q < comp.length; q++) {
        const c = comp[q]! % cols;
        const r = Math.floor(comp[q]! / cols);
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            const n = (r + dr) * cols + (c + dc);
            if (c + dc < 0 || r + dr < 0 || c + dc >= cols || r + dr >= rows || seen[n] || px[n]! <= 0.4 * max) continue;
            seen[n] = 1;
            comp.push(n);
          }
      }
      comps.push(comp);
    }
    comps.sort((a, b) => b.length - a.length);
    const comp = comps[rank]!;
    // The pixel of the structure with the most of the structure around it.
    const inside = new Set(comp);
    let pick = comp[0]!;
    let best = -1;
    for (const p of comp) {
      let n = 0;
      for (let dr = -3; dr <= 3; dr++) for (let dc = -3; dc <= 3; dc++) if (inside.has(p + dr * cols + dc)) n++;
      if (n > best) [best, pick] = [n, p];
    }
    const xy: [number, number] = vp.worldToCanvas(cs.utilities.imageToWorldCoords(imageId, [pick % cols, Math.floor(pick / cols)]));
    const rect = (vp.canvas as HTMLCanvasElement).getBoundingClientRect();
    return [rect.left + xy[0], rect.top + xy[1]] as [number, number];
  }, rank);
}

async function probeAt(page: Page, frame: Frame, at: [number, number]): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await frame.evaluate(() => (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName: 'Probe' }));
  const iframe = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
  await page.mouse.click(iframe.x + at[0], iframe.y + at[1]);
}

test('review: Segment with SAM, one structure kept and the preview of the next', async ({ browser }) => {
  test.skip(!process.env.E2E_SAM, 'set E2E_SAM=1 (network access to huggingface.co) for the SAM picture');
  test.setTimeout(600_000);
  const page = await newPage(browser, { huggingFace: true });
  // New segments take their names and colours from the example label list.
  await page.goto('/#/library/labels');
  await page.getByRole('region', { name: 'Label lists' }).getByRole('button', { name: 'Brain AVM (CT angiography)', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Label lists' }).getByRole('button', { name: 'Brain AVM (CT angiography)', exact: true })).toBeVisible();
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  const frame = await openCtAvm(page);
  await setWindow(frame, 20, 220);
  await page.getByRole('tab', { name: 'Segment' }).click();
  await page.getByRole('button', { name: /SAM 2\.1 Tiny/ }).click();
  const start = page.getByRole('button', { name: 'Start on this slice' });
  await expect(start).toBeEnabled({ timeout: 480_000 });
  await start.click();
  await expect(page.getByText(/^Axial slice \d+\./)).toBeVisible({ timeout: 180_000 });
  const keep = page.getByRole('button', { name: 'Keep', exact: true });

  await probeAt(page, frame, await brightStructure(frame, 0));
  await expect(page.getByText('Prompts (1)')).toBeVisible({ timeout: 10_000 });
  await expect(keep).toBeEnabled({ timeout: 60_000 });
  await keep.click();
  await expect(page.getByText(/^Kept in Vessels on axial slice \d+\./)).toBeVisible({ timeout: 30_000 });

  // The next structure: its outline is shown as the preview, before Keep.
  await probeAt(page, frame, await brightStructure(frame, 1));
  await expect(page.getByText('Prompts (1)')).toBeVisible({ timeout: 10_000 });
  await expect(keep).toBeEnabled({ timeout: 60_000 });
  await save(page, 'readme-sam.png');
});

test('evaluate: the Leaderboard with the example results', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/evaluate/leaderboard');
  await page.getByRole('button', { name: 'Try with example data' }).click();
  await expect(page.getByRole('region', { name: 'Answer' }).getByTestId('verdict-sentence')).toBeVisible();
  // The verdict is in the comparison picture; here, the runs, the ranking and the paired test.
  await scrollTo(page.getByText('Segmentation runs', { exact: true }), 'start');
  await save(page, 'readme-leaderboard.png');
});

test('evaluate: readers vs AI with the example reads', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();
  await setup(page).getByRole('button', { name: 'Use the example reads' }).click();
  await expect(setup(page).getByRole('combobox', { name: 'Reads to compare' })).toBeVisible();
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  await setup(page).getByRole('checkbox', { name: /^Example AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  const summary = page.getByRole('region', { name: 'Summary', exact: true });
  await expect(summary.getByTestId('readers-sentence')).toBeVisible();
  await expect(summary.getByTestId('readers-range')).toBeVisible();
  await save(page, 'readme-readers.png');
});

test('monitor: a deployed model with the sample records', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await panel.getByRole('button', { name: 'Use the sample records' }).click();
  await expect(panel).toContainText('200 exams');
  await expect(panel.getByRole('img', { name: /Agreement vs month/ })).toBeVisible();
  // The measures, then the chart over time with its values by month, whole.
  await scrollTo(panel.getByRole('cell', { name: '2024-06', exact: true }).first(), 'end');
  await save(page, 'readme-monitor.png');
});

test('library: models with their model card', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/library/models');
  const library = page.getByRole('main', { name: 'Library' });
  await expect(library.getByText('No models yet')).toBeVisible();
  const models: [string, string, string?, string?][] = [
    ['liver_vessel_band', 'Liver Vessel Band'],
    ['avm_vessel_bandpass', 'AVM Vessel Band-Pass'],
    [
      'threshold_seg',
      'Intensity-Threshold-Test',
      'A toy model for trying the app: marks bright voxels in a CT volume.',
      'Not trained on data. Its output means nothing clinically.',
    ],
  ];
  for (const [file, name, intendedUse, limitations] of models) {
    await page.getByTestId('library-add').first().click();
    const sheet = addModelSheet(page);
    await expect(sheet).toBeVisible();
    await dropFiles(sheet.getByTestId('model-dropzone'), [example(`${file}.onnx`), example(`${file}.json`)]);
    const add = sheet.getByTestId('add-model-save');
    await expect(add).toHaveText('Add to Library', { timeout: 30_000 });
    if (intendedUse && limitations) {
      await sheet.getByRole('button', { name: 'Model card details (optional)' }).click();
      await sheet.getByLabel('Intended use').fill(intendedUse);
      await sheet.getByLabel('Limitations').fill(limitations);
    }
    await add.click();
    await expect(sheet).toBeHidden({ timeout: 30_000 });
    await expect(library.getByTestId('library-row').filter({ hasText: name })).toHaveCount(1);
  }
  await library.getByTestId('library-row').filter({ hasText: 'Intensity-Threshold-Test' }).getByRole('button', { name: 'Intensity-Threshold-Test' }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details.getByTestId('model-details')).toBeVisible();
  const card = details.getByRole('button', { name: 'Intended use and limitations' });
  if ((await card.getAttribute('aria-expanded')) !== 'true') await card.click();
  await expect(details).toContainText('Not trained on data.');
  await save(page, 'readme-library.png');
});

test('command palette', async ({ browser }) => {
  const page = await newPage(browser);
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('heading', { level: 1 })).toBeVisible();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const field = palette.getByRole('combobox', { name: 'Search or run a command' });
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
    await expect(field).toBeFocused({ timeout: 1000 });
  }).toPass();
  await field.fill('compare');
  await page.waitForTimeout(300);
  // Keep the caret: the palette is the screen here, so save without blurring it.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  writeFileSync(join(OUT, 'readme-palette.png'), await page.screenshot({ type: 'png' }));
});

/*
 * Evaluate › Product evaluation on a locked study with a scored endpoint: the
 * Ki-67 study of e2e/study-scored-plan.spec.ts (made-up slide, reference and
 * score tables in tests/fixtures/pathology-ki67, locked with the salt of
 * e2e/fixtures/pathology-ki67-study.json). No slide is opened: no openly
 * licensed set of scored immunostained slides exists (#288).
 */
const KI67 = 'tests/fixtures/pathology-ki67';
const KI67_STUDY = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-study.json', 'utf8')) as { salt: string; locked: unknown };
const ki67File = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${KI67}/${name}`) });

/** Store the locked Ki-67 study under the profile, open its results and load its tables again. */
async function openKi67Results(page: Page): Promise<void> {
  await page.goto('/#/evaluate/study');
  await expect(page.getByRole('heading', { name: 'Product evaluation', level: 1 })).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  expect(profile).toBeTruthy();
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, KI67_STUDY.salt] as const);
  await page.evaluate(
    ([id, value]) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('tamias-profile-data', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('kv');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(value, `tamias.data.studies.v1__u_${id}`);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      }),
    [profile!, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [KI67_STUDY.locked], index: [] }] as const,
  );
  await page.reload();
  await expect(page.getByTestId('plan-versions').locator('li')).toHaveCount(1);
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Slide list').setInputFiles(ki67File('slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(ki67File('reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(ki67File('product-a.csv'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);
  await expect(page.locator('[data-result="version"][data-version="1"] [data-result="scored"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('review-queue')).toBeVisible();
}

test('evaluate: a locked Ki-67 study, agreement at the primary cut-off first', async ({ browser }) => {
  const page = await newPage(browser);
  await openKi67Results(page);
  const version = page.locator('[data-result="version"][data-version="1"]');
  await scrollTo(version.locator('[data-result="verdict"]'), 'start');
  await save(page, 'readme-study-results.png');
});

test('evaluate: the review queue of the locked Ki-67 study, blind first look', async ({ browser }) => {
  const page = await newPage(browser);
  await openKi67Results(page);
  const queue = page.getByTestId('review-queue');
  await queue.getByTestId('queue-items').locator('button[data-item]').first().click();
  await scrollTo(queue, 'start');
  await save(page, 'readme-review-queue.png');
});

test('pathology: reference and product overlays, the colour profile and display settings', async ({ browser }) => {
  test.setTimeout(240_000);
  const page = await newPage(browser);
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  const viewer = page.getByTestId('pathology-viewer');
  await expect(viewer).toBeVisible();
  // The real example section as JPEG tiles in the Aperio layout, with the test colour profile embedded (e2e/fixtures/icc.ts).
  const svs = await realJpegTiledSlide({ iccProfile: wideGamutTestProfile() });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open slide' }).first().click();
  await (await chooser).setFiles({ name: 'colon-example.svs', mimeType: 'application/octet-stream', buffer: Buffer.from(svs) });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('µm/px');
  const panel = page.getByRole('complementary', { name: 'Pathology panel' });
  const overlay = async (button: 'Open reference' | 'Add product', path: string, name: string, units: 'Pixels' | 'µm') => {
    await panel.getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: units }).click();
    const files = page.waitForEvent('filechooser');
    await panel.getByRole('button', { name: button }).click();
    await (await files).setFiles({ name, mimeType: 'application/geo+json', buffer: readFileSync(path) });
  };
  await overlay('Open reference', 'tests/fixtures/geometry/geojson-colon.geojson', 'reference.geojson', 'Pixels');
  await overlay('Add product', 'tests/fixtures/pathology/overlay-points-px.geojson', 'product-1.geojson', 'Pixels');
  await overlay('Add product', 'tests/fixtures/pathology/overlay-points-um.geojson', 'product-2.geojson', 'µm');
  const legend = page.getByTestId('pathology-overlay-legend');
  await expect(legend.getByRole('listitem')).toHaveText(['Reference', 'Product 1', 'Product 2']);
  await expect(legend).not.toContainText('reading');
  const display = page.getByRole('group', { name: 'Slide display' });
  await display.getByRole('switch', { name: /Apply the slide's colour profile/ }).check();
  await display.getByLabel('Contrast').evaluate((el) => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1.1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(display.getByTestId('display-adjusted')).toHaveText('Contrast 1.10');
  await scrollTo(display, 'end');
  await page.waitForTimeout(300);
  await expect.poll(async () => `${await viewer.getAttribute('data-tiles-reading')} ${await viewer.getAttribute('data-view-loaded')}`, { timeout: 60_000 }).toBe('0 true');
  await expect(viewer).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
  await save(page, 'readme-pathology-overlays.png');
});

/*
 * The README's pictures: each one cropped to the part of the window that shows
 * the job, in the light and the dark theme, at 1180 × 760 (2× density), so the
 * text still reads at README width. Written to docs/assets/screenshots/readme/
 * as <name>-light.png and <name>-dark.png; README.md and the project page pick
 * one with <picture>. Same images and made-up tables as above.
 */
const CROP_VIEWPORT = { width: 1180, height: 760 };
const CROP_OUT = join(OUT, 'readme');
type Theme = 'light' | 'dark';

async function cropPage(browser: Browser, theme: Theme, viewport = CROP_VIEWPORT): Promise<Page> {
  const page = await newPage(browser);
  await page.context().addInitScript((t) => localStorage.setItem('tamias-theme', t), theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize(viewport);
  return page;
}

/**
 * Save the part of the window `target` covers, inside the window and above the
 * status bar, ending above `until` when it is given.
 */
async function saveCrop(page: Page, name: string, theme: Theme, target: Locator, until?: Locator): Promise<void> {
  await dismissNotices(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.animate-spin:visible')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const view = page.viewportSize()!;
  await page.mouse.move(0, view.height - 1);
  await page.waitForTimeout(600);
  const box = (await target.boundingBox())!;
  // The bottom of the page's main area: the status bar is not part of the picture.
  const mainBox = (await page.locator('main:visible').first().boundingBox())!;
  let bottom = Math.min(view.height, mainBox.y + mainBox.height, box.y + box.height);
  if (until) bottom = Math.min(bottom, (await until.boundingBox())!.y - 6);
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const width = Math.min(view.width, Math.ceil(box.x + box.width)) - x;
  writeFileSync(join(CROP_OUT, `${name}-${theme}.png`), await page.screenshot({ type: 'png', clip: { x, y, width, height: Math.floor(bottom) - y } }));
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`README pictures, ${theme}`, () => {
    test('review: the chest CT with the example model and its label volumes', async ({ browser }) => {
      test.setTimeout(300_000);
      const page = await cropPage(browser, theme);
      await page.goto('/#/review/radiology/open');
      await waitForViewer(page);
      await dropFiles(page.getByTestId('image-dropzone'), [{ ...example('real/chest_ct.nii.gz'), name: 'chest_ct.nii.gz' }]);
      await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196 × 41', { timeout: 120_000 });
      const frame = await ohifFrame(page);
      await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
      await page.getByRole('tab', { name: 'Run' }).click();
      await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
      const run = page.getByRole('button', { name: 'Run model on this series' });
      await expect(run).toBeEnabled({ timeout: 30_000 });
      await run.click();
      await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });
      await page.getByRole('tab', { name: 'Export' }).click();
      await expect(page.getByRole('table', { name: 'Label volumes' }).locator('tbody tr')).toHaveCount(1, { timeout: 60_000 });
      await expect(page.getByText(/updating/i)).toHaveCount(0, { timeout: 30_000 });
      await setWindow(frame, -160, 240);
      await saveCrop(page, 'review-ct', theme, page.getByRole('main', { name: 'Radiology' }));
    });

    test('pathology: the colon slide with its tissue mask', async ({ browser }) => {
      test.setTimeout(180_000);
      // A short window: the slide is wide, and a tall one only adds black above and below it.
      const page = await cropPage(browser, theme, { width: 1180, height: 560 });
      await page.goto('/#/review/pathology/open');
      const viewer = page.getByRole('region', { name: 'Whole-slide viewer' });
      await viewer.getByRole('button', { name: 'Open the example' }).click();
      const panel = page.getByRole('complementary', { name: 'Pathology panel' });
      const row = panel.getByTestId('example-row');
      await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('colon_he_cptac_coad.jpg');
      await row.getByRole('button', { name: 'Run on whole slide' }).click();
      await expect(panel.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
      await panel.getByRole('tab', { name: 'Open' }).click();
      await expect(row).toContainText('The tissue mask is drawn on the slide in green.');
      await saveCrop(page, 'pathology-slide', theme, page.getByRole('main').first());
    });

    test('evaluate: the verdict of two models compared on the same cases', async ({ browser }) => {
      const page = await cropPage(browser, theme);
      await page.goto('/#/evaluate/new/review?example=segmentation');
      await expect(setup(page).getByText('Step 4 of 4')).toBeVisible();
      await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
      await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
      const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
      await expect(result.getByTestId('verdict-sentence')).toBeVisible();
      await saveCrop(page, 'compare', theme, result, result.getByRole('heading', { name: 'Where they disagree most' }));
    });

    test('evaluate: a locked study, agreement at the primary cut-off', async ({ browser }) => {
      const page = await cropPage(browser, theme);
      await openKi67Results(page);
      const version = page.locator('[data-result="version"][data-version="1"]');
      await scrollTo(version.locator('[data-result="verdict"]'), 'start');
      await saveCrop(page, 'study-results', theme, version, version.getByText(/^Sensitivity analysis/).first());
    });

    test('monitor: agreement with the read over time, with the sample records', async ({ browser }) => {
      const page = await cropPage(browser, theme, { width: 980, height: 760 });
      await page.goto('/#/monitor/agreement');
      const panel = page.getByTestId('monitoring-panel');
      await panel.getByRole('button', { name: 'Use the sample records' }).click();
      await expect(panel).toContainText('200 exams');
      const chart = panel.getByRole('img', { name: /Agreement vs month/ });
      await expect(chart).toBeVisible();
      // The card with the chart over time.
      const card = panel.getByRole('region', { name: 'Over time', exact: true });
      await scrollTo(card, 'start');
      await saveCrop(page, 'monitor', theme, card, card.getByTestId('monitoring-periods'));
    });
  });
}
