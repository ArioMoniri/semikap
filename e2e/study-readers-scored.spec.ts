import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation: readers against the product on a scored
 * endpoint (#288 E4). A Ki-67 plan declares three readers and Lin's CCC as
 * its pre-specified comparison; the slide list, the reference, Product A's
 * scores and each reader's scores are loaded again on the results page, and
 * the "Readers against the product" section shows the primary comparison at
 * the 30 % cut-off first, then the pre-specified CCC comparison, each reader,
 * and agreement between the readers, every number with its n, unit and
 * method, and no p-value.
 *
 * Made-up tables only (tests/fixtures/pathology-ki67 and
 * tests/fixtures/pathology-ki67-readers); no slide is opened. The locked
 * study and the section the screen must show are pinned by
 * tests/pathology.slide-readers.test.ts with the same salt.
 */
const KI = 'tests/fixtures/pathology-ki67';
const RD = 'tests/fixtures/pathology-ki67-readers';
const file = (dir: string, name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${dir}/${name}`) });
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-readers-study.json', 'utf8')) as { salt: string; locked: unknown };
type Shown = { value: string; interval: string; other: string | null; n: string; unit: string };
type Measure = { id: string; label: string; shown: Shown };
const PINNED = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-ki67-readers.json', 'utf8')) as {
  readers: { heading: string; note: string; comparisons: { role: string; title: string; measures: Measure[] }[]; readers: Measure[]; interReader: Measure };
};

async function seed(page: Page, study: unknown) {
  await page.goto('/#/evaluate/study');
  await expect(page.getByRole('heading', { name: 'Product evaluation', level: 1 })).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  expect(profile).toBeTruthy();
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
    [profile!, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [study], index: [] }] as const,
  );
  await page.reload();
}

async function expectMeasure(scope: ReturnType<Page['locator']>, m: Measure) {
  const row = scope.locator(`[data-measure="${m.id}"]`);
  await expect(row, m.id).toHaveCount(1);
  await expect(row, `${m.id} unit`).toHaveAttribute('data-unit', m.shown.unit);
  await expect(row.locator('[data-cell="value"]'), `${m.id} value`).toHaveText(m.shown.value);
  await expect(row.locator('[data-cell="interval"]'), `${m.id} interval`).toHaveText(m.shown.interval);
  await expect(row.locator('[data-cell="n"]'), `${m.id} n`).toHaveText(m.shown.n);
  if (m.shown.other === null) await expect(row.locator('[data-cell="other"]')).toHaveCount(0);
  else await expect(row.locator('[data-cell="other"]'), `${m.id} other`).toHaveText(m.shown.other);
}

test('a locked Ki-67 plan with three readers: the readers section, the primary comparison first, every number as the engine computed it, no p-value', async ({ page }) => {
  await seed(page, FIXTURE.locked);
  await expect(page.getByTestId('plan-scoring').locator('[data-field="Readers"] dd')).toHaveText(
    'Reader 1, Reader 2, Reader 3. Pre-specified comparison: the product’s Lin’s CCC minus the readers’ mean Lin’s CCC, on the slides every reader and the product scored',
  );
  await page.getByRole('button', { name: 'Open results' }).click();
  await page.getByLabel('Load again: Slide list').setInputFiles(file(KI, 'slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(KI, 'reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file(KI, 'product-a.csv'));
  for (const n of [1, 2, 3]) await page.getByLabel(`Load again: Scores of Reader ${n}`).setInputFiles(file(RD, `reader-${n}.csv`));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);

  const version = page.locator('[data-result="version"][data-version="1"]');
  const section = version.locator('[data-result="readers"]');
  await expect(section).toBeVisible({ timeout: 30_000 });
  const r = PINNED.readers;
  await expect(section.getByRole('heading', { level: 4 })).toHaveText(r.heading);
  await expect(section).toContainText(r.note);
  const blocks = section.locator('[data-result="readers-comparison"]');
  await expect(blocks).toHaveCount(r.comparisons.length);
  for (const [i, c] of r.comparisons.entries()) {
    await expect(blocks.nth(i)).toHaveAttribute('data-role', c.role);
    await expect(blocks.nth(i).getByRole('heading', { level: 5 })).toHaveText(c.title);
    for (const m of c.measures) await expectMeasure(blocks.nth(i), m);
  }
  await expect(blocks.first()).toHaveAttribute('data-role', 'primary');
  for (const m of r.readers) await expectMeasure(section.locator('[data-result="readers-each"]'), m);
  await expectMeasure(section.locator('[data-result="readers-between"]'), r.interReader);
  // After the product's own scored results.
  const order = await version.locator('[data-result="scored"], [data-result="readers"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-result')));
  expect(order).toEqual(['scored', 'readers']);
  const text = (await section.innerText()).toLowerCase();
  expect(text).not.toMatch(/p-value|p = |p < /);
});
