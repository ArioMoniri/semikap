import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ohifFrame, openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * What Safari does in a private window (found on WebKit 26.6), simulated in
 * Chromium: the origin private file system refuses with UnknownError,
 * IndexedDB refuses Blob writes, and dropped files' entries fail with
 * NotFoundError. The app must work, say once that nothing will be kept, and
 * raise no uncaught error.
 */

// Requests made by the app's service worker bypass page.route().
test.use({ serviceWorkers: 'block' });

const NOTICE =
  'This browser window does not allow local storage (a private window?). Models and results will not be kept after you close it.';

async function blockStorage(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const unknown = () =>
      new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError');
    if (typeof StorageManager !== 'undefined') {
      StorageManager.prototype.getDirectory = () => Promise.reject(unknown());
    }
    if (typeof IDBObjectStore !== 'undefined') {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
        if (value instanceof Blob) throw unknown();
        return put.call(this, value, key);
      };
    }
  });
  return errors;
}

test('the app starts without an error and says once that nothing will be kept', async ({ page }) => {
  const errors = await blockStorage(page);
  await page.goto('/');
  const notice = page.getByRole('status', { name: 'Storage' });
  await expect(notice).toHaveText(NOTICE);
  await expect(page.getByText(NOTICE)).toHaveCount(1);
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);
  // A first run opens Home; the viewer starts too once Radiology is shown.
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Radiology', exact: true }).click();
  await waitForViewer(page);
  expect(errors).toEqual([]);
});

test('Benchmark, Import results keeps the imported rows for the session', async ({ page }) => {
  const errors = await blockStorage(page);
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Benchmark' }).click();
  await page.getByRole('navigation', { name: 'Benchmark' }).getByRole('button', { name: /^Import results/ }).click();
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'two-models.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(['caseId,model,dice', 'c1,Alpha,0.9', 'c2,Alpha,0.8', 'c1,Beta,0.7', 'c2,Beta,0.6'].join('\n')),
  });
  await expect(page.getByText(/Imported 4 rows for 2 models/)).toBeVisible();
  await expect(page.getByText(/Could not import results/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Pathology, the example kit downloads into memory and loads', async ({ page }) => {
  const errors = await blockStorage(page);
  const examples = join(process.cwd(), 'examples/pathology');
  await page.route('https://raw.githubusercontent.com/**/examples/pathology/*', async (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '');
    await route.fulfill({ body: readFileSync(join(examples, name)) });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Pathology', exact: true }).click();
  await page.getByRole('button', { name: /Download examples/ }).click();
  await page.getByRole('button', { name: 'Load example slide and model' }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('synthetic_he_512.png');
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask');
  expect(errors).toEqual([]);
});

test('a drop whose entries fail (WebKit) is read from the files and opens on the middle slice', async ({ page }) => {
  const errors = await blockStorage(page);
  await page.addInitScript(() => {
    DataTransferItem.prototype.webkitGetAsEntry = function () {
      const name = this.getAsFile()?.name ?? 'file';
      return {
        isFile: true,
        isDirectory: false,
        name,
        file: (_ok: unknown, fail: (e: DOMException) => void) => fail(new DOMException('Path does not exist', 'NotFoundError')),
      } as unknown as FileSystemEntry;
    };
  });
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);
  const frame = await ohifFrame(page);
  const slice = () =>
    frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      return s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).getCurrentImageIdIndex();
    });
  await expect.poll(slice).toBe(77);
  expect(errors).toEqual([]);
});
