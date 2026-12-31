import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * PDF evaluation report (#379), end to end. A view of the real example slide
 * (CPTAC-COAD H&E, CC BY 4.0) with the example tissue model's result is added
 * from Pathology › Export; then the locked Ki-67 study with three readers
 * (made-up tables, tests/fixtures/pathology-ki67*, pinned by
 * tests/pathology.slide-readers.test.ts) is opened in Evaluate, its files are
 * loaded again, and the PDF report is downloaded. Its text (poppler's
 * pdftotext) holds the plan and lock hashes, the audit chain head, the
 * readers' agreement with its interval, the figure with its scale bar and key,
 * and the research-use-only statement on every page.
 */

test.use({ serviceWorkers: 'block' });

const KI = 'tests/fixtures/pathology-ki67';
const RD = 'tests/fixtures/pathology-ki67-readers';
const file = (dir: string, name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${dir}/${name}`) });
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-readers-study.json', 'utf8')) as {
  salt: string;
  locked: { versions: { planSha256: string; lockSha256: string }[] };
};
const RUO = 'Research use only. Not for diagnostic use. Generated on this device by TAMIAS; nothing was sent anywhere.';

async function seed(page: Page, study: unknown) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/evaluate/study');
  await expect(page.getByRole('heading', { name: 'Product evaluation', level: 1 })).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, FIXTURE.salt] as const);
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
    [profile!, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [study], index: [] }] as const
  );
  await page.reload();
}

test('the PDF report holds the hashes, the readers’ agreement, the figure and the statement on every page', async ({ page }, info) => {
  test.setTimeout(120_000);
  let hasPoppler = true;
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
  } catch {
    hasPoppler = false;
  }
  await seed(page, FIXTURE.locked);

  // A view from Pathology, with the example tissue model's result on it.
  await page.evaluate(() => (location.hash = '#/review/pathology/open'));
  const panel = page.getByRole('complementary', { name: 'Pathology panel' });
  await panel.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('µm/px', { timeout: 30_000 });
  await panel.getByRole('tab', { name: 'Run' }).click();
  await panel.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect(panel.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: /^Add view to PDF report/ }).click();
  await expect(page.getByTestId('report-figure-note')).toContainText('Added.');

  // The locked study's results.
  await page.evaluate(() => (location.hash = '#/evaluate/study'));
  await page.getByRole('button', { name: 'Open results' }).click();
  await page.getByLabel('Load again: Slide list').setInputFiles(file(KI, 'slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(KI, 'reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file(KI, 'product-a.csv'));
  for (const n of [1, 2, 3]) await page.getByLabel(`Load again: Scores of Reader ${n}`).setInputFiles(file(RD, `reader-${n}.csv`));
  const report = page.getByTestId('report-pdf');
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report).toContainText('With 1 view from Pathology.');
  const interReader = (await page.locator('[data-result="readers"]').locator('[data-cell="interval"]').last().innerText()).trim();

  const done = page.waitForEvent('download');
  await report.getByRole('button', { name: 'PDF report' }).click();
  const d = await done;
  expect(d.suggestedFilename()).toMatch(new RegExp(`^tamias-evaluation-report__${FIXTURE.locked.versions[0]!.lockSha256.slice(0, 12)}__.*\\.pdf$`));
  const path = (await d.path())!;
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
  await expect(page.getByTestId('report-pdf-note')).toContainText('with 1 figure');
  if (!hasPoppler) {
    info.annotations.push({ type: 'skipped', description: 'poppler is not installed: the PDF text was not read back' });
    return;
  }
  const all = execFileSync('pdftotext', ['-raw', path, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
  for (const s of [FIXTURE.locked.versions[0]!.planSha256, FIXTURE.locked.versions[0]!.lockSha256, 'Audit chain head: record', 'Readers against the product', 'Figure 1.', 'Scale bar', 'tissue']) expect(all, s).toContain(s);
  expect(all).toContain(interReader.replace(/[−–]/g, '-').replace(/\s+/g, ' ').slice(0, 30));
  expect(all).not.toMatch(/\b(validated|approved|certified|pre-registered|proves|guarantees)\b/i);
  const pages = Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [path], { encoding: 'utf8' }))![1]);
  for (let i = 1; i <= pages; i++) {
    const one = execFileSync('pdftotext', ['-f', String(i), '-l', String(i), '-raw', path, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
    expect(one, `page ${i}`).toContain(RUO);
  }
});
