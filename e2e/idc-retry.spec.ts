import { expect, test, type Page } from '@playwright/test';
import { waitForViewer } from './fixtures/ohif';

/**
 * The IDC browser checks the image proxy and loads the collection list once,
 * on the first search. If either fails, it can be tried again without a
 * reload: with Retry, or on a later search after a short back-off (#62).
 * Every IDC request is answered here; nothing reaches the network.
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const COLLECTIONS = [
  { collection_id: 'lidc_idri', collection_name: 'LIDC-IDRI', cancer_types: 'Lung Cancer', subjects: 1010 },
  { collection_id: 'tcga_kirc', collection_name: 'TCGA-KIRC', cancer_types: 'Kidney Cancer', subjects: 267 },
];

/** Answer IDC requests: the proxy ping and the collection list fail the first time only. */
async function mockIdc(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const calls = { proxy: 0, collections: 0, sql: 0, other: [] as string[] };
  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!/^https?:$/.test(url.protocol) || url.origin === origin) return route.continue();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (url.hostname === 'proxy.imaging.datacommons.cancer.gov') {
      calls.proxy++;
      return calls.proxy === 1
        ? route.fulfill({ status: 503, headers: CORS, body: 'down' })
        : route.fulfill({ status: 200, headers: { ...CORS, 'Content-Type': 'application/dicom+json' }, body: '[]' });
    }
    if (url.hostname === 'api.imaging.datacommons.cancer.gov' && url.pathname.endsWith('/collections')) {
      calls.collections++;
      return calls.collections === 1
        ? route.fulfill({ status: 503, headers: CORS, body: 'down' })
        : route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(COLLECTIONS) });
    }
    if (url.hostname === 'api.imaging.datacommons.cancer.gov' && url.pathname.endsWith('/sql')) {
      calls.sql++;
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ rows: [] }) });
    }
    calls.other.push(req.url());
    return route.abort();
  });
  return calls;
}

async function openIdc(page: Page) {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await expect(page.getByText('Image proxy checked when you search')).toBeVisible();
}

const search = (page: Page) => page.getByRole('button', { name: /^Search$/ }).click();
const noMatch = (page: Page) => page.getByText('No studies match these filters', { exact: false });

test('a failed proxy check and collection list can be retried without a reload', async ({ page, baseURL }) => {
  const calls = await mockIdc(page, baseURL!);
  await openIdc(page);
  await search(page);
  await expect(noMatch(page)).toBeVisible();

  await expect(page.getByText('Image proxy not reachable')).toBeVisible();
  await expect(page.getByText('Could not load the collection list.')).toBeVisible();
  const collection = page.getByLabel('Collection');
  await expect(collection.locator('option')).toHaveCount(1);
  expect(calls.proxy).toBe(1);
  expect(calls.collections).toBe(1);

  await page.getByRole('button', { name: 'Retry the image proxy check' }).click();
  await expect(page.getByText('Image proxy reachable')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry the image proxy check' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Retry the collection list' }).click();
  await expect(collection.locator('option')).toHaveCount(1 + COLLECTIONS.length);
  await expect(page.getByText('Could not load the collection list.')).toHaveCount(0);
  await collection.selectOption('lidc_idri');

  expect(calls.proxy).toBe(2);
  expect(calls.collections).toBe(2);
  expect(calls.other).toEqual([]);
});

test('a later search checks the proxy and the collection list again after a short wait', async ({ page, baseURL }) => {
  const calls = await mockIdc(page, baseURL!);
  await openIdc(page);
  await search(page);
  await expect(page.getByText('Image proxy not reachable')).toBeVisible();
  await expect(page.getByText('Could not load the collection list.')).toBeVisible();

  // A search straight away does not check again.
  await search(page);
  await expect.poll(() => calls.sql).toBe(2);
  await expect(noMatch(page)).toBeVisible();
  expect(calls.proxy).toBe(1);
  expect(calls.collections).toBe(1);

  // After the back-off, the next search does.
  await page.waitForTimeout(2200);
  await search(page);
  await expect(page.getByText('Image proxy reachable')).toBeVisible();
  await expect(page.getByLabel('Collection').locator('option')).toHaveCount(1 + COLLECTIONS.length);
  expect(calls.proxy).toBe(2);
  expect(calls.collections).toBe(2);

  // Once both worked, searches do not repeat them.
  await search(page);
  await expect.poll(() => calls.sql).toBe(4);
  expect(calls.proxy).toBe(2);
  expect(calls.collections).toBe(2);
  expect(calls.other).toEqual([]);
});
