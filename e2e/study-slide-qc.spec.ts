import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { QC_SLIDES, blurredSlide } from './fixtures/qc-blur';

/*
 * Evaluate › Product evaluation: a slide-QC product's flags against the QC
 * reference, on the blur test of the example slide (#288 E7).
 *
 * The slides are blurred copies of regions of the real example section
 * (examples/pathology/colon_he_cptac_coad.jpg, CPTAC-COAD via NCI IDC,
 * CC BY 4.0), made here by the declared method of e2e/fixtures/qc-blur.ts;
 * their blur flags are known by construction (tests/fixtures/pathology-qc).
 * A blurred copy opened in the viewer is the slide the locked study lists.
 * Then the study's files are loaded again on the results page, with the QC
 * reference and a made-up QC product's flags, and the "Slide QC" block and
 * the main endpoint with and without the flagged slides show what
 * tests/pathology.slide-qc.test.ts pins for the same salt.
 */
const DIR = 'tests/fixtures/pathology-qc';
const file = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${DIR}/${name}`) });
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-qc-study.json', 'utf8')) as { salt: string; locked: unknown };
interface Shown {
  value: string;
  interval: string;
  other: string | null;
  n: string;
}
const PINNED = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-qc.json', 'utf8')) as {
  slideQc: {
    heading: string;
    plan: string[];
    reference: string;
    products: { id: string; heading: string; levels: { level: string; heading: string; note: string; measures: { id: string; label: string; shown: Shown }[] }[] }[];
    main: { heading: string; note: string; views: { view: string; label: string; primary: boolean; slides: string; measure: { id: string; label: string; shown: Shown } | null }[] };
  };
  verdict: { headline: string };
  endpoint: string;
};

async function seed(page: Page, url: string) {
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).showOpenFilePicker;
  });
  await page.goto(url);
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
    [profile!, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [FIXTURE.locked], index: [] }] as const,
  );
}

async function expectMeasure(row: ReturnType<Page['locator']>, m: { label: string; shown: Shown }) {
  await expect(row.locator('[data-cell="value"]')).toHaveText(m.shown.value);
  await expect(row.locator('[data-cell="interval"]')).toHaveText(m.shown.interval);
  if (m.shown.other) await expect(row.locator('[data-cell="other"]')).toHaveText(m.shown.other);
  await expect(row.locator('[data-cell="n"]')).toHaveText(m.shown.n);
}

test('a blurred copy of the example slide is the slide the locked QC study lists', async ({ page }) => {
  await seed(page, '/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const spec = QC_SLIDES[0]!;
  expect(spec.blurred.length).toBeGreaterThan(0);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open slide/ }).click();
  await (await chooser).setFiles({ name: `${spec.slideId}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(blurredSlide(spec)) });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('1,280 × 768 px');
  await expect(page.getByTestId('locked-slide-check')).toHaveText('This file matches the slide list of a locked study.');
});

test('the Slide QC block: the QC product’s flags per tile and per slide, and the main endpoint with and without the flagged slides', async ({ page }) => {
  await seed(page, '/#/evaluate/study');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Product evaluation', level: 1 })).toBeVisible();
  const plan = page.getByTestId('plan-slide-qc');
  await expect(plan.locator('[data-field="Flag classes"] dd')).toHaveText('blur, fold');
  await expect(page.locator('[data-result]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open results' }).click();
  await page.getByLabel('Load again: Slide list').setInputFiles(file('slides.csv'));
  await page.getByLabel('Load again: Reference', { exact: true }).setInputFiles(file('reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a.csv'));
  await page.getByLabel('Load again: QC reference').setInputFiles(file('qc-reference.csv'));
  await page.getByLabel('Load again: QC flags of QC product Q').setInputFiles(file('qc-product-q.csv'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);

  const version = page.locator('[data-result="version"][data-version="1"]');
  const q = PINNED.slideQc;
  const block = version.locator('[data-result="slide-qc"]');
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(version.locator('[data-result="verdict"] p').first()).toHaveText(PINNED.endpoint);
  await expect(version.getByTestId('verdict-headline')).toHaveText(PINNED.verdict.headline);
  await expect(block.getByRole('heading', { level: 4 })).toHaveText(q.heading);
  await expect(block.locator('[data-result="qc-plan"] p')).toHaveText(q.plan);
  await expect(block.locator('[data-result="qc-reference"]')).toHaveText(q.reference);
  for (const p of q.products) {
    const pb = block.locator(`[data-result="qc-product"][data-product="${p.id}"]`);
    await expect(pb.getByRole('heading', { level: 5 })).toHaveText(p.heading);
    await expect(pb.locator('[data-result="qc-level"]')).toHaveCount(p.levels.length);
    for (const l of p.levels) {
      const lb = pb.locator(`[data-result="qc-level"][data-level="${l.level}"]`);
      await expect(lb.locator('[data-result="qc-level-note"]')).toHaveText(l.note);
      await expect(lb.locator('[data-result="measure"]')).toHaveCount(l.measures.length);
      for (const m of l.measures) await expectMeasure(lb.locator(`[data-measure="${m.id}"]`), m);
    }
  }

  // The main endpoint, side by side, the plan's primary named; above the products' results.
  const main = version.locator('[data-result="qc-main"]');
  await expect(main.getByRole('heading', { level: 4 })).toHaveText(q.main.heading);
  await expect(main.locator('[data-result="qc-main-note"]')).toHaveText(q.main.note);
  const views = main.locator('[data-result="qc-view"]');
  await expect(views).toHaveCount(q.main.views.length);
  for (const [i, v] of q.main.views.entries()) {
    await expect(views.nth(i)).toHaveAttribute('data-view', v.view);
    await expect(views.nth(i)).toHaveAttribute('data-primary', v.primary ? 'true' : 'false');
    await expect(views.nth(i).locator('[data-cell="slides"]')).toHaveText(v.slides);
    await expectMeasure(views.nth(i).locator('[data-result="measure"]'), v.measure!);
  }
  const order = await version.locator('[data-result="qc-main"], [data-result="product"], [data-result="slide-qc"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-result')));
  expect(order).toEqual(['qc-main', 'product', 'slide-qc']);
});
