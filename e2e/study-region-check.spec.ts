import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation: did scoring stay inside the locked scoring
 * region? (#288 E6) A Ki-67 plan locks the annotated region "Invasive
 * tumour"; its files are loaded again on the results page with the region
 * file and the reference's and Product A's positions, and the "Scoring
 * region" check above the scored results shows that Product A scored two
 * items outside the region on one slide, reported as a deviation, while the
 * primary result is computed as planned.
 *
 * As issue #288 says, no openly licensed scored slide set exists: this runs on
 * made-up tables and annotations (tests/fixtures/pathology-ki67-region) and
 * opens no slide. The studies and the check the screen must show are pinned
 * by tests/pathology.slide-region.test.ts with the same salt.
 */
const DIR = 'tests/fixtures/pathology-ki67-region';
const file = (name: string, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(`${DIR}/${name}`) });
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-region-study.json', 'utf8')) as { salt: string; locked: unknown };
const PINNED = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-ki67-region.json', 'utf8')) as {
  regionCheck: { heading: string; rule: string; allInside: boolean; sources: { name: string; status: string; line: string; rows: { slideKey: string; items: string; inside: string; outside: string; distance: string }[] }[] };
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

test('a locked Ki-67 plan with an annotated region: the region check names the slide where Product A scored outside, and the primary result is computed as planned', async ({ page }) => {
  await seed(page, FIXTURE.locked);
  const box = page.getByTestId('plan-scoring');
  await expect(box.locator('[data-field="Scoring outside the region"] dd')).toHaveText(
    'No scored item may lie outside the region on a slide; a slide past that is reported as a deviation, and the results are computed as planned (the default: the plan states no rule).',
  );
  await expect(page.locator('[data-result]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open results' }).click();
  await page.getByLabel('Load again: Slide list').setInputFiles(file('slides.csv'));
  await page.getByLabel('Load again: Reference', { exact: true }).setInputFiles(file('reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a.csv'));
  await page.getByLabel('Load again: Scoring region').setInputFiles(file('region.geojson', 'application/geo+json'));
  await page.getByLabel('Load again: Reference positions').setInputFiles(file('reference-positions.geojson', 'application/geo+json'));
  await page.getByLabel('Load again: Positions of Product A').setInputFiles(file('product-a-positions.geojson', 'application/geo+json'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);

  const version = page.locator('[data-result="version"][data-version="1"]');
  const check = version.locator('[data-result="region-check"]');
  await expect(check).toBeVisible({ timeout: 30_000 });
  const rc = PINNED.regionCheck;
  await expect(check.getByRole('heading', { level: 4 })).toHaveText(rc.heading);
  await expect(check).toHaveAttribute('data-all-inside', 'false');
  await expect(check).toContainText(rc.rule);
  const sources = check.locator('[data-result="region-source"]');
  await expect(sources).toHaveCount(rc.sources.length);
  for (const [i, s] of rc.sources.entries()) {
    await expect(sources.nth(i)).toHaveAttribute('data-status', s.status);
    await expect(sources.nth(i).locator('p')).toHaveText(s.line);
    const rows = sources.nth(i).locator('tbody tr');
    await expect(rows).toHaveCount(s.rows.length);
    for (const [j, r] of s.rows.entries()) await expect(rows.nth(j).locator('td')).toHaveText([r.slideKey, r.items, r.inside, r.outside, r.distance]);
  }
  // The check sits above the scored results, and the primary cut-off is still computed on every slide.
  const scored = version.locator('[data-result="scored"]');
  await expect(scored).toBeVisible();
  const order = await version.locator('[data-result="region-check"], [data-result="scored"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-result')));
  expect(order).toEqual(['region-check', 'scored']);
  await expect(scored.locator('[data-measure="A:cutoff-1:intention-to-diagnose:overall-agreement"] [data-cell="n"]')).toHaveText('4 of 7 slides with a reference score');
});
