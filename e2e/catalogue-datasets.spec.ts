import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { addModelInSheet, addModelSheet, example, type DropFile } from './fixtures/ohif';

/**
 * Catalogue datasets (#192, S9): Library › Datasets › Add a public dataset
 * shows each dataset's licence and citation and adds its case list without
 * downloading anything; Details › Run models lists Library segmentation
 * models (one without a liver label says why it cannot run); a run reads
 * from the IDC open-data bucket only, and a listing that is not the pinned
 * one is refused before any file is read, the case named by its number.
 *
 * The bucket is routed here: dataset images are not in the repository.
 * Scoring real cases is covered by tests/catalogue-batch.test.ts and
 * tests/catalogue-case.test.ts (the repository's real example CTs).
 */

const BUCKET = 'idc-open-data.s3.amazonaws.com';
const datasetsPage = (page: Page) => page.getByRole('region', { name: 'Datasets', exact: true });
const details = (page: Page) => page.getByRole('complementary', { name: 'Details' });

/** Route the bucket (answered by `bucket`) and refuse every other host off the app's origin, recording each request. */
async function routeNetwork(context: BrowserContext, origin: string, bucket: (url: URL) => { status: number; body: string }) {
  const external: string[] = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!/^(https?|wss?):$/.test(url.protocol) || url.origin === origin) return route.continue();
    external.push(url.href);
    if (url.host === BUCKET) {
      const r = bucket(url);
      return route.fulfill({ status: r.status, body: r.body, headers: { 'content-type': 'application/xml', 'access-control-allow-origin': '*' } });
    }
    return route.abort('internetdisconnected');
  });
  return external;
}

/** The liver band model with a manifest that names its label "liver", so it can be scored on liver references. */
function liverModel(): DropFile[] {
  const manifest = JSON.parse(readFileSync('examples/liver_vessel_band.json', 'utf8')) as { output: { labels: Record<string, string> } };
  manifest.output.labels = { 0: 'background', 1: 'liver' };
  return [example('liver_vessel_band.onnx'), { name: 'liver_vessel_band.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') }];
}

test('a public dataset shows its licence and citation and is added without a download', async ({ page, context, baseURL }) => {
  const external = await routeNetwork(context, new URL(baseURL!).origin, () => ({ status: 500, body: '' }));
  await page.goto('/#/library/datasets');
  const region = datasetsPage(page);
  await expect(region.getByText('No datasets yet')).toBeVisible();
  await region.getByTestId('datasets-add-public').click();

  const sheet = page.getByRole('dialog', { name: 'Add a public dataset' });
  const items = sheet.getByTestId('public-dataset');
  await expect(items).toHaveCount(2);
  const hcc = items.filter({ hasText: 'HCC-TACE-Seg' });
  await expect(hcc).toContainText('CC BY 4.0');
  await expect(hcc).toContainText('doi:10.7937/TCIA.5FNA-0924');
  await expect(hcc).toContainText('82 cases');
  await expect(hcc).toContainText(BUCKET);
  await expect(items.filter({ hasText: 'Colorectal-Liver-Metastases' })).toContainText('doi:10.7937/QXK2-QG03');
  await hcc.getByTestId('public-dataset-add').click();
  await expect(sheet).toBeHidden();

  const row = region.getByTestId('dataset-row').filter({ hasText: 'HCC-TACE-Seg' });
  await expect(row).toHaveCount(1);
  const info = details(page).getByTestId('dataset-details');
  await expect(info).toContainText('82 cases');
  await expect(info.getByTestId('dataset-licence')).toContainText('CC BY 4.0');
  await expect(info.getByTestId('dataset-licence')).toContainText('Moawad AW');

  // Added again: the sheet says it is in Library.
  await region.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Add a public dataset…' }).click();
  await expect(sheet.getByTestId('public-dataset').filter({ hasText: 'HCC-TACE-Seg' })).toContainText('In Library');
  await sheet.getByRole('button', { name: 'Close' }).first().click();

  // Nothing was downloaded.
  expect(external).toEqual([]);
});

test('a run refuses a bucket listing that is not the pinned one, names the case by number, and reads nothing else', async ({ page, context, baseURL }) => {
  const external = await routeNetwork(context, new URL(baseURL!).origin, (url) =>
    url.searchParams.get('list-type') === '2'
      ? {
          status: 200,
          body:
            '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>' +
            `<Contents><Key>${url.searchParams.get('prefix')}x.dcm</Key><Size>10</Size><ETag>"00000000000000000000000000000000"</ETag></Contents>` +
            '</ListBucketResult>',
        }
      : { status: 404, body: '' }
  );
  // Two Library models: one with a liver label, one without.
  await page.goto('/#/library/models');
  await page.getByTestId('library-add').click();
  await addModelInSheet(page, liverModel());
  await page.getByTestId('library-add').click();
  await expect(addModelSheet(page)).toBeVisible();
  await addModelInSheet(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);

  await page.goto('/#/library/datasets');
  await datasetsPage(page).getByTestId('datasets-add-public').click();
  const add = page.getByRole('dialog', { name: 'Add a public dataset' });
  await add.getByTestId('public-dataset').filter({ hasText: 'Colorectal-Liver-Metastases' }).getByTestId('public-dataset-add').click();
  await details(page).getByTestId('dataset-run-models').click();

  const sheet = page.getByRole('dialog', { name: /^Run models on Colorectal-Liver-Metastases/ });
  const models = sheet.getByRole('list', { name: 'Models' });
  await expect(models.getByRole('checkbox', { name: /Intensity-Threshold-Test/ })).toBeDisabled();
  await expect(models).toContainText('It has no label named liver, so it cannot be scored against the liver reference.');
  await expect(sheet.getByTestId('catalogue-run')).toBeDisabled();
  await models.getByRole('checkbox', { name: /Liver Vessel Band-Pass/ }).check();
  await sheet.getByTestId('catalogue-cases').fill('1');
  await sheet.getByTestId('catalogue-run').click();

  await expect(sheet.getByRole('list', { name: 'Problems' })).toContainText(
    'Case 1: The series listing on the Imaging Data Commons bucket is not the one the catalogue pins, so nothing was read from it.'
  );
  await expect(sheet.getByTestId('catalogue-run')).toBeEnabled();
  // Only the bucket's listing was asked for: no file, and no other host.
  expect(external.length).toBeGreaterThan(0);
  for (const u of external) {
    const url = new URL(u);
    expect(url.host).toBe(BUCKET);
    expect(url.searchParams.get('list-type')).toBe('2');
  }
});

/** The element is on screen in full: visible, inside `within`, and its text not cut off. */
async function expectUnclipped(el: Locator, within: Locator) {
  await el.scrollIntoViewIfNeeded();
  await expect(el).toBeVisible();
  const box = (await el.boundingBox())!;
  const outer = (await within.boundingBox())!;
  expect(box.width).toBeGreaterThan(0);
  expect(box.x).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
  // No ancestor cuts it off (an ellipsis, or overflow hidden on a narrower box).
  const clipped = await el.evaluate((node) => {
    for (let n: HTMLElement | null = node as HTMLElement; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.textOverflow === 'ellipsis' && n.scrollWidth > n.clientWidth) return true;
      if (cs.overflowX !== 'visible' && n.scrollWidth > n.clientWidth + 1 && n !== document.documentElement && n !== document.body) return true;
      if (n.getAttribute('role') === 'dialog' || n.tagName === 'ASIDE') break;
    }
    return false;
  });
  expect(clipped).toBe(false);
}

for (const width of [390, 1280]) {
  test(`the full citation and DOI link are on screen at ${width} px, in the sheet and in Details`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 900 });
    await routeNetwork(context, new URL(baseURL!).origin, () => ({ status: 500, body: '' }));
    await page.goto('/#/library/datasets');
    await datasetsPage(page).getByTestId('datasets-add-public').click();
    const sheet = page.getByRole('dialog', { name: 'Add a public dataset' });
    const hcc = sheet.getByTestId('public-dataset').filter({ hasText: 'HCC-TACE-Seg' });
    const doi = hcc.getByRole('link', { name: 'doi:10.7937/TCIA.5FNA-0924' });
    await expect(doi).toHaveAttribute('href', 'https://doi.org/10.7937/TCIA.5FNA-0924');
    await expectUnclipped(doi, sheet);
    await expectUnclipped(hcc.getByTestId('dataset-citation'), sheet);
    await hcc.getByTestId('public-dataset-add').click();
    await expect(sheet).toBeHidden();
    if (width >= 1280) {
      const aside = details(page);
      const licence = aside.getByTestId('dataset-licence');
      await expectUnclipped(licence.getByRole('link', { name: 'doi:10.7937/TCIA.5FNA-0924' }), aside);
      await expectUnclipped(licence.getByTestId('dataset-citation'), aside);
    } else {
      await expect(datasetsPage(page).getByTestId('dataset-row').filter({ hasText: 'HCC-TACE-Seg' })).toHaveCount(1);
    }
  });
}
