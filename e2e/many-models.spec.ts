import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Many models, with records scored on the real chest CT
 * (examples/real; written by tests/real-benchmark-records.test.ts in the
 * 0.16.2 export formats: NDJSON and a JSON array). Four models, two datasets
 * of ten slabs each. damaged.ndjson holds two of those records again, a cut
 * line and a record of a later schema version.
 */
const DIR = 'e2e/fixtures/many-models';
const file = (name: string, mimeType = 'application/x-ndjson') => ({ name, mimeType, buffer: readFileSync(`${DIR}/${name}`) });

async function openPage(page: Page) {
  await page.goto('/#/evaluate/many-models');
  await expect(page.getByRole('heading', { name: 'Many models', level: 1 })).toBeVisible();
  const input = page.getByTestId('many-models-files');
  await expect(input).toBeEnabled();
  return input;
}

const pngHasDpiTag = (b: Buffer) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.includes(Buffer.from('pHYs'));

test('imports 0.16.2 record files and ranks the models per dataset', async ({ page }) => {
  const input = await openPage(page);
  await expect(page.getByText('No segmentation results yet')).toBeVisible();

  await input.setInputFiles([file('upper.ndjson'), file('lower.json', 'application/json'), file('damaged.ndjson')]);
  const notice = page.getByTestId('many-models-notice');
  await expect(notice).toContainText('Added 80 results from 3 files.');
  await expect(notice).toContainText('File 1: added 40.');
  await expect(notice).toContainText('File 3: nothing added');
  await expect(notice).toContainText('line 3');
  // Messages name files by position, never by name.
  await expect(notice).not.toContainText('ndjson');

  const blocks = page.getByTestId('many-models-dataset');
  await expect(blocks).toHaveCount(2);
  await expect(blocks.nth(0).getByRole('heading', { name: 'chest-ct-lower', exact: true })).toBeVisible();
  await expect(blocks.nth(1).getByRole('heading', { name: 'chest-ct-upper', exact: true })).toBeVisible();
  // Headings in order: the page (h1), each dataset and each section (h2), each figure (h3).
  await expect(page.getByRole('heading', { level: 2, name: 'chest-ct-upper', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Across datasets', exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 2, name: 'More figures', exact: true })).toHaveCount(1);
  await expect(blocks.nth(1).getByRole('heading', { level: 3, name: /^Ranks \(chest-ct-upper/ })).toBeVisible();

  await page.getByLabel('Structure').selectOption({ label: 'soft_tissue' });
  const upper = blocks.nth(1);
  await expect(upper).toContainText('4 models on 10 cases.');
  await expect(upper).toContainText(/The 4 models differ \(Friedman test/);
  await expect(upper.getByRole('row').nth(1)).toContainText('Band shift +5 HU');
  await expect(upper.getByRole('img', { name: /Mean rank of 4 models on 10 cases; Band shift \+5 HU ranks first/ })).toBeVisible();

  // The rest opens on request.
  await expect(upper.getByRole('heading', { name: /^Pairs of models/ })).toHaveCount(0);
  await upper.getByRole('button', { name: /Scores per case and more statistics/ }).click();
  await expect(upper.getByRole('heading', { name: /^Scores per case \(chest-ct-upper/ })).toBeVisible();
  await expect(upper.getByRole('heading', { name: /^Pairs of models \(chest-ct-upper/ })).toBeVisible();
  await expect(upper.getByRole('heading', { name: /^How sure the ranking is \(chest-ct-upper/ })).toBeVisible();

  // The same file again adds nothing.
  await input.setInputFiles([file('upper.ndjson')]);
  await expect(notice).toContainText('No new results.');
  await expect(notice).toContainText('Nothing new (40 already here).');

  // Across datasets.
  await page.getByRole('button', { name: /Across datasets/ }).click();
  await expect(page.getByRole('heading', { name: /^Across datasets \(chest-ct-lower and chest-ct-upper, soft_tissue, Dice\)$/ })).toBeVisible();

  // The other figures, on request.
  await page.getByRole('button', { name: /More figures/ }).click();
  await expect(page.getByRole('heading', { name: 'Inference time' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Volume agreement \(chest-ct-upper, soft_tissue\)$/ })).toBeVisible();
});

test('a structure without the chosen measure shows its first one', async ({ page }) => {
  // The soft-tissue entries without surface distances (as a run with them off would store).
  const text = readFileSync(`${DIR}/upper.ndjson`, 'utf8').trim();
  const lines = text.split('\n').map((l) => {
    const r = JSON.parse(l) as { segmentation: { label: number; hd95Mm: number | null; assdMm: number | null }[] };
    for (const s of r.segmentation) if (s.label === 1) Object.assign(s, { hd95Mm: null, assdMm: null });
    return JSON.stringify(r);
  });
  const input = await openPage(page);
  await input.setInputFiles([{ name: 'a.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from(lines.join('\n')) }]);
  await expect(page.getByTestId('many-models-notice')).toContainText('Added 40 results.');
  const structure = page.getByLabel('Structure');
  const measure = page.getByLabel('Measure');
  await structure.selectOption({ label: 'bone' });
  await measure.selectOption({ label: 'HD95 (mm)' });
  await expect(page.getByRole('heading', { name: /^Ranks \(chest-ct-upper, bone, HD95 \(mm\)\)$/ })).toBeVisible();
  await structure.selectOption({ label: 'soft_tissue' });
  await expect(measure.locator('option')).not.toContainText(['HD95 (mm)']);
  await expect(measure).toHaveValue('dice');
  await expect(page.getByRole('heading', { name: /^Ranks \(chest-ct-upper, soft_tissue, Dice\)$/ })).toBeVisible();
});

test('every download is made from pseudonyms', async ({ page }) => {
  const input = await openPage(page);
  await input.setInputFiles([file('upper.ndjson'), file('lower.json', 'application/json')]);
  await expect(page.getByTestId('many-models-notice')).toContainText('Added 80 results from 2 files.');
  await page.getByLabel('Structure').selectOption({ label: 'soft_tissue' });

  const read = async (start: () => Promise<void>) => {
    const [download] = await Promise.all([page.waitForEvent('download'), start()]);
    return { name: download.suggestedFilename(), bytes: readFileSync((await download.path())!) };
  };
  const menu = page.getByRole('button', { name: /^More for Ranks \(chest-ct-upper/ });

  const png = await read(async () => {
    await menu.click();
    await page.getByRole('menuitem', { name: 'Download image (PNG)' }).click();
  });
  expect(png.name).toMatch(/^ranks_dataset-[0-9a-f]{16}_soft_tissue_dice\.png$/);
  expect(pngHasDpiTag(png.bytes)).toBe(true);

  const svg = await read(async () => {
    await menu.click();
    await page.getByRole('menuitem', { name: 'Download vector image (SVG)' }).click();
  });
  const svgText = svg.bytes.toString('utf8');
  expect(svgText).toMatch(/^(<\?xml [^>]*\?>\s*)?<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  // Drawn in the light theme on white, whichever theme is on screen.
  const ink = await page.evaluate(() => {
    const probe = document.createElement('div');
    document.documentElement.classList.add('light');
    probe.style.color = 'rgb(var(--fg))';
    document.body.appendChild(probe);
    const light = getComputedStyle(probe).color;
    document.documentElement.classList.remove('light');
    const dark = getComputedStyle(probe).color;
    probe.remove();
    return { light, dark };
  });
  expect(ink.light).not.toBe(ink.dark);
  expect(svgText).toContain(`fill="${ink.light}"`);
  expect(svgText).not.toContain(`fill="${ink.dark}"`);
  expect(svgText).toContain('fill="rgb(255 255 255)"');
  expect(svgText).toContain('Band shift +5 HU');
  expect(svgText).not.toContain('chest-ct');
  expect(svgText).not.toMatch(/class="/);

  const csv = await read(async () => {
    await menu.click();
    await page.getByRole('menuitem', { name: 'Download data (CSV)' }).click();
  });
  expect(csv.bytes.toString('utf8')).toContain('Mean rank');

  await page.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  const figures = await read(() => dialog.getByRole('button', { name: 'Figures (.zip)' }).click());
  expect(figures.name).toBe('many-models-figures.zip');
  const figText = figures.bytes.toString('latin1');
  expect(figText).toContain('.png');
  expect(figText).toContain('.svg');
  for (const leak of ['chest-ct', 'slab-', 'chest_ct']) expect(figText).not.toContain(leak);
  await expect(dialog.getByText(/^Saved \d+ figures, each as PNG \(300 dpi\), SVG and CSV\.$/)).toBeVisible();

  const tables = await read(() => dialog.getByRole('button', { name: 'Tables (.zip)' }).click());
  expect(tables.name).toBe('many-models-tables.zip');
  for (const leak of ['chest-ct', 'slab-', 'chest_ct']) expect(tables.bytes.toString('latin1')).not.toContain(leak);
});

test('imports four files of 1,700 records each', async ({ page }) => {
  // 0.16.2 took about 4.5 s for this. The records are the real CT's, each case copied under a new id.
  const base = ['upper.ndjson', 'lower.json'].flatMap((n) => {
    const text = readFileSync(`${DIR}/${n}`, 'utf8').trim();
    return (text.startsWith('[') ? JSON.parse(text) : text.split('\n').map((l) => JSON.parse(l))) as {
      id: string;
      datasetName: string;
      case: { caseId: string };
    }[];
  });
  const cases = [...new Set(base.map((r) => `${r.datasetName}/${r.case.caseId}`))];
  expect(cases).toHaveLength(20);
  const files = [1, 2, 3, 4].map((f) => {
    const lines: string[] = [];
    for (let j = 0; j < 425; j++) {
      const c = cases[j % 20]!;
      for (const r of base.filter((x) => `${x.datasetName}/${x.case.caseId}` === c))
        lines.push(JSON.stringify({ ...r, id: `${r.id}#${f}-${j}`, datasetName: `perf-set-${f}`, case: { ...r.case, caseId: `${r.case.caseId}-${j}` } }));
    }
    expect(lines).toHaveLength(1700);
    return { name: `set-${f}.ndjson`, mimeType: 'application/x-ndjson', buffer: Buffer.from(lines.join('\n') + '\n') };
  });

  const input = await openPage(page);
  const t0 = Date.now();
  await input.setInputFiles(files);
  await expect(page.getByTestId('many-models-notice')).toContainText('Added 6,800 results from 4 files.', { timeout: 60_000 });
  await expect(page.getByTestId('many-models-dataset')).toHaveCount(4);
  await expect(page.getByTestId('many-models-dataset').nth(3)).toContainText('4 models on 425 cases.');
  const ms = Date.now() - t0;
  test.info().annotations.push({ type: 'import 4 × 1,700 records', description: `${ms} ms` });
  console.log(`[perf] 4 × 1,700 records imported and ranked in ${ms} ms`);
  expect(ms).toBeLessThan(20_000);
});
