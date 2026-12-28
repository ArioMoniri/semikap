import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation with a scored endpoint (#288 E1, E2): a
 * Ki-67 plan on a continuous scale (percent of positive tumour cells, IKWG
 * 2021 cut-offs 5 % and 30 %), its fields in words before and after the
 * lock, the import of its tables of scores against the locked scale, and its
 * results: agreement at the primary 30 % cut-off first, labelled primary,
 * then the 5 % cut-off and the continuous scale, labelled secondary. What the
 * screen must show is pinned in e2e/fixtures/study-results/pathology-ki67.json
 * by tests/pathology.slide-scored.test.ts, from the same files and salt.
 *
 * No openly licensed set of scored immunostained slides exists, so, as
 * issue #288 says, this runs on tables of scores and opens no slide:
 * tests/fixtures/pathology-ki67 holds made-up slide, reference and score
 * tables. The draft and the locked study are built and locked by
 * tests/pathology.slide-scored.test.ts with the same salt, which checks
 * e2e/fixtures/pathology-ki67-study.json is exactly them.
 */
const DIR = 'tests/fixtures/pathology-ki67';
const file = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${DIR}/${name}`) });
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-study.json', 'utf8')) as { salt: string; draft: unknown; locked: unknown };
type Shown = { label: string; value: string; interval: string; other: string | null; n: string; unit: string };
const PINNED = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-ki67.json', 'utf8')) as {
  verdict: { kind: string; headline: string };
  endpoint: string;
  heading: string;
  failures: string;
  sections: { id: string; role: 'primary' | 'secondary'; heading: string; note: string }[];
  measures: Record<string, Shown>;
};
/** Values in the score tables: none may ever be on screen. */
const VALUES = ['12.5', '29.5', '31%'];

const WORDS: [string, string][] = [
  ['Scored', 'Ki-67'],
  ['Antibody clone', 'MIB-1'],
  ['Platform', 'Automated stainer, laboratory protocol 4'],
  ['Tissue', 'Breast, invasive carcinoma, core biopsy'],
  ['Scoring method', 'Global: the whole region is scored'],
  ['Guideline', 'IKWG 2021'],
  ['Scale', 'Continuous: percent of positive tumour cells, 0 to 100%'],
  ['Cut-offs', '5%: 5% or less against above 5%; 30% (primary): 30% or more against below 30%'],
  ['Bland–Altman differences', 'Product − reference, in percentage points'],
  ['Scoring region', 'Whole slide'],
];

/** Give the profile the fixture's salt and store one study, then load the page with it. */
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

async function expectWords(page: Page) {
  const box = page.getByTestId('plan-scoring');
  await expect(box).toBeVisible();
  for (const [label, text] of WORDS) await expect(box.locator(`[data-field="${label}"] dd`), label).toHaveText(text);
}

async function expectNoValues(page: Page) {
  const text = await page.locator('main[data-view="evaluate"]').innerText();
  for (const v of VALUES) expect(text, v).not.toContain(v);
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);
}

test('before the lock, the plan form shows the Ki-67 scoring fields in words, with no threshold and no counts', async ({ page }) => {
  await seed(page, FIXTURE.draft);
  const plan = page.getByTestId('study-plan');
  await expect(plan.getByLabel('Title')).toHaveValue('Ki-67 in breast biopsies, local check');
  await expectWords(page);
  // The cut-offs are the operating points: there is no threshold to set.
  await expect(plan.getByLabel('Threshold for Product A')).toHaveCount(0);
  await expect(plan).toContainText('its cut-offs are the operating points: no threshold is set');
  await expect(page.getByTestId('lock-checklist')).not.toContainText('Set the threshold');
  await expect(page.locator('[data-result]')).toHaveCount(0);
  await expectNoValues(page);
});

test('a locked Ki-67 plan: its score tables load again on the locked scale (an off-scale table is refused), then its results: the primary cut-off first', async ({ page }) => {
  await seed(page, FIXTURE.locked);
  await expect(page.getByTestId('plan-versions').locator('li')).toHaveCount(1);
  await expectWords(page);
  await expect(page.locator('[data-result]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Slide list').setInputFiles(file('slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file('reference.csv'));
  // A word in row 4 and 140 % in row 6: refused by row, with the scale and without the values.
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a-out-of-scale.csv'));
  const refusal = page.getByRole('alert').filter({ hasText: 'Scores of Product A:' });
  await expect(refusal).toHaveText(
    'Scores of Product A: Score file: row 4: the score is not a number on the plan’s scale; row 6: the score is outside the plan’s scale. The scale is the percent of positive tumour cells, a number from 0 to 100. Leave the cell empty when the product gave no output. Nothing from this file was kept.',
  );
  await expect(refusal).not.toContainText('140');
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);

  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a.csv'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);
  const version = page.locator('[data-result="version"][data-version="1"]');
  const block = version.locator('[data-result="scored"]');
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('scored-not-computed')).toHaveCount(0);

  // The only verdict is the plan's primary endpoint, read at the primary cut-off (no target: none).
  await expect(version.getByTestId('verdict-headline')).toHaveText(PINNED.verdict.headline);
  await expect(version.locator('[data-result="verdict"]')).toHaveAttribute('data-verdict', PINNED.verdict.kind);
  await expect(version.locator('[data-result="verdict"]')).toContainText(PINNED.endpoint);
  await expect(version.getByTestId('v1-scope')).toContainText('8 slides; 7 with a usable reference, from 5 patients (3 at 30% or more and 4 below 30% by the reference); 1 left out with no usable reference.');
  await expect(block.getByRole('heading', { level: 4 })).toHaveText(PINNED.heading);
  await expect(block).toContainText(PINNED.failures);

  // Agreement at the primary cut-off first, labelled primary; the rest labelled secondary, in the plan's order.
  const sections = block.locator('[data-result="scored-section"]');
  await expect(sections).toHaveCount(PINNED.sections.length);
  for (const [i, sec] of PINNED.sections.entries()) {
    const el = sections.nth(i);
    await expect(el).toHaveAttribute('data-role', sec.role);
    await expect(el).toHaveAttribute('data-section', sec.id);
    await expect(el.getByRole('heading', { level: 5 }).first()).toHaveText(sec.heading);
    if (sec.note) await expect(el).toContainText(sec.note);
  }
  await expect(sections.first()).toHaveAttribute('data-role', 'primary');

  // Every number, part by part, with its n, unit and method, as the engine computed it.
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

  // The primary cut-off's 2 × 2 is a table, reference down and product across (UI test 2, finding 16).
  const tbl = sections.first().locator('[data-result="analysis"][data-role="primary"] [data-result="two-by-two"]');
  await expect(tbl).toHaveCount(1);
  await expect(tbl.locator('thead th')).toHaveText(['Reference \\ Product', '30% or more', 'below 30%']);
  await expect(tbl.locator('td')).toHaveText(['1', '2', '1', '3']);

  // The review queue holds the primary analysis's errors at the 30 % cut-off (UI test 2, finding 1):
  // SL-0104 and SL-0108 (no output) missed, SL-0103 a false alarm, and 1 of the 4 concordant slides as a control.
  const queue = page.getByTestId('review-queue');
  await expect(queue).toBeVisible();
  const items = queue.getByTestId('queue-items').locator('button[data-item]');
  await expect(items).toHaveCount(4);
  await expect(queue.getByTestId('queue-rule')).toContainText('Plus 1 of the 4 slides every product called right, as controls');
  const ids = await items.evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  expect(ids.filter((i) => i.startsWith('unit:miss:A:'))).toHaveLength(2);
  expect(ids.filter((i) => i.startsWith('unit:false-alarm:A:'))).toHaveLength(1);
  expect(ids.filter((i) => i.startsWith('unit:control:'))).toHaveLength(1);
  await expect(queue).not.toContainText('Nothing to review');

  // The score tables' own values are never on screen.
  const text = await page.locator('main[data-view="evaluate"]').innerText();
  for (const v of VALUES) expect(text, v).not.toContain(v);
  for (const banned of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) expect(text.toLowerCase(), banned).not.toContain(banned);

  await page.getByText(/^Audit chain \(/).click();
  const kinds = await page.getByRole('table', { name: 'Audit chain' }).locator('tr[data-kind]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-kind')));
  expect(kinds).toEqual(['plan.created', 'plan.locked', 'results.opened']);
});
