import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation of an immunostain cell study (#288 E5): a
 * locked Ki-67 detection plan whose cells are positive, negative or
 * excluded. Its files load again (a changed cell file is refused), then the
 * results page shows a "By cell class" block: the plan's class rule in
 * words, the index agreement first (the plan's primary part, framed and
 * labelled primary), then the class agreement of the matched cells with its
 * table and the detection by class, labelled secondary. What the screen must
 * show is pinned in e2e/fixtures/study-results/pathology-ki67-cells.json by
 * tests/pathology.slide-cells.test.ts, from the same files and salt.
 *
 * No openly licensed set of Ki-67 slides with cell annotations exists, so the
 * study is made up: tests/fixtures/pathology-ki67-cells lists real public
 * images that ship with TAMIAS (their SHA-256, H&E images standing in for
 * the immunostained slides) with made-up cell points; see its README.
 */
const DIR = 'tests/fixtures/pathology-ki67-cells';
const csv = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${DIR}/${name}`) });
const geojson = (name: string, buffer: Buffer = readFileSync(`${DIR}/${name}`)) => ({ name, mimeType: 'application/geo+json', buffer });
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-cells-study.json', 'utf8')) as { salt: string; study: unknown };
type Shown = { label: string; value: string; interval: string; other: string | null; n: string; unit: string };
const PINNED = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-ki67-cells.json', 'utf8')) as {
  heading: string;
  plan: string[];
  failures: string;
  sections: { id: string; role: 'primary' | 'secondary'; heading: string; note: string; table?: { levels: string[]; counts: number[][]; caption: string } }[];
  measures: Record<string, Shown>;
};

/** Give the profile the fixture's salt and store the study, then load the page with it. */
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

test('a locked Ki-67 cell study: its cell files load again (a changed one is refused), then its results by cell class, the index agreement first', async ({ page }) => {
  await seed(page, FIXTURE.study);
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Slide list').setInputFiles(csv('slides.csv'));
  await page.getByLabel('Load again: Reference', { exact: true }).setInputFiles(csv('reference.csv'));
  await page.getByLabel('Load again: Reference cells').setInputFiles(geojson('reference-cells.geojson'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(csv('product-a.csv'));
  // One score changed in the product's cell file: refused by its content hash.
  const changed = Buffer.from(readFileSync(`${DIR}/product-a-cells.geojson`, 'utf8').replace('"score": 0.9', '"score": 0.91'));
  await page.getByLabel('Load again: Cells of Product A').setInputFiles(geojson('product-a-cells.geojson', changed));
  await expect(page.getByRole('alert').filter({ hasText: 'Cells of Product A: refused.' })).toContainText('This is not the file the plan was locked with');
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);
  await page.getByLabel('Load again: Cells of Product A').setInputFiles(geojson('product-a-cells.geojson'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);

  const version = page.locator('[data-result="version"][data-version="1"]');
  const block = version.locator('[data-result="cell-class"]');
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(block.getByRole('heading', { level: 4 })).toHaveText(PINNED.heading);
  await expect(block.locator('[data-result="cell-class-plan"] p')).toHaveText(PINNED.plan);
  await expect(block).toContainText(PINNED.failures);

  // The plan's primary part first, framed and labelled primary; the others labelled secondary.
  const sections = block.locator('[data-result="cell-class-section"]');
  await expect(sections).toHaveCount(PINNED.sections.length);
  for (const [i, sec] of PINNED.sections.entries()) {
    const el = sections.nth(i);
    await expect(el).toHaveAttribute('data-role', sec.role);
    await expect(el).toHaveAttribute('data-section', sec.id);
    await expect(el.getByRole('heading', { level: 5 }).first()).toHaveText(sec.heading);
    await expect(el).toContainText(sec.note);
    if (sec.table) {
      const t = el.getByRole('table', { name: sec.table.caption });
      await expect(t).toBeVisible();
      for (const [r, row] of sec.table.counts.entries()) for (const [c, v] of row.entries()) await expect(t.locator(`[data-cell="${r}-${c}"]`)).toHaveText(String(v));
    }
  }
  await expect(sections.first()).toHaveAttribute('data-role', 'primary');
  await expect(sections.first()).toHaveAttribute('data-section', 'cells-index');

  // Every number, with its n, unit and named interval, as the engine computed it.
  const rows = block.locator('[data-result="measure"]');
  await expect(rows).toHaveCount(Object.keys(PINNED.measures).length);
  for (const [id, m] of Object.entries(PINNED.measures)) {
    const row = block.locator(`[data-measure="${id}"]`);
    await expect(row, id).toHaveCount(1);
    await expect(row, `${id} unit`).toHaveAttribute('data-unit', m.unit);
    await expect(row.locator('[data-cell="value"]'), `${id} value`).toHaveText(m.value);
    await expect(row.locator('[data-cell="interval"]'), `${id} interval`).toHaveText(m.interval);
    await expect(row.locator('[data-cell="n"]'), `${id} n`).toHaveText(m.n);
    if (m.other === null) await expect(row.locator('[data-cell="other"]'), `${id} other`).toHaveCount(0);
    else await expect(row.locator('[data-cell="other"]'), `${id} other`).toHaveText(m.other);
  }

  const text = (await page.locator('main[data-view="evaluate"]').innerText()).toLowerCase();
  for (const banned of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) expect(text, banned).not.toContain(banned);
  // Slide ids of the files are never on screen.
  for (const id of ['sl-0501', 'sl-0509', 'p-51']) expect(text, id).not.toContain(id);
});
