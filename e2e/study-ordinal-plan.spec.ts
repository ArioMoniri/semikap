import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation with an ordinal scored endpoint (#288 E3): a
 * HER2 plan (0, 1+, 2+, 3+; ASCO/CAP 2018 cut-offs 1+ and 3+; quadratic
 * weighted kappa), its fields in words before the lock, its tables of grades
 * loaded again on the locked levels, and its results: agreement at the
 * primary 1+ cut-off first, labelled primary, then the 3+ cut-off and the
 * confusion table with weighted and unweighted kappa, labelled secondary.
 *
 * No openly licensed set of scored HER2 slides was found, so, as issue #288
 * says, this runs on tables of grades and opens no slide:
 * tests/fixtures/pathology-her2. The studies and the page the screen must show
 * are pinned by tests/pathology.slide-ordinal.test.ts with the same salt
 * (e2e/fixtures/pathology-her2-study.json, e2e/fixtures/study-results/pathology-her2.json).
 */
const DIR = 'tests/fixtures/pathology-her2';
const file = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${DIR}/${name}`) });
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-her2-study.json', 'utf8')) as { salt: string; draft: unknown; locked: unknown };
type Shown = { label: string; value: string; interval: string; other: string | null; n: string; unit: string };
const PINNED = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-her2.json', 'utf8')) as {
  verdict: { kind: string; headline: string };
  endpoint: string;
  scope: string;
  heading: string;
  failures: string;
  sections: { id: string; role: 'primary' | 'secondary'; heading: string; note: string; table?: { levels: string[]; counts: number[][]; caption: string } }[];
  measures: Record<string, Shown>;
};

const WORDS: [string, string][] = [
  ['Scored', 'HER2'],
  ['Antibody clone', '4B5'],
  ['Guideline', 'ASCO/CAP 2018'],
  ['Scale', 'Ordinal, lowest to highest: 0, 1+, 2+, 3+'],
  ['Cut-offs', '1+ (primary): 0 against 1+ or higher; 3+: 2+ or lower against 3+'],
  ['Weighted kappa', 'Quadratic weights: a disagreement of d levels out of k counts (d / (k − 1))²; unweighted kappa beside it'],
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

test('before the lock, the HER2 plan shows its levels, cut-offs and kappa weights in words, and nothing blocks the lock but the data', async ({ page }) => {
  await seed(page, FIXTURE.draft);
  await expectWords(page);
  await expect(page.getByTestId('study-plan').getByLabel('Threshold for Product A')).toHaveCount(0);
  // The scored endpoint is set in the form (#258): the levels, the cut-offs, the primary one and the weights.
  const form = page.getByTestId('plan-scoring-form');
  await expect(form.getByRole('textbox', { name: /^Levels, lowest first/ })).toHaveValue('0, 1+, 2+, 3+');
  await expect(form.getByRole('checkbox', { name: '1+' })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: '2+' })).not.toBeChecked();
  await expect(form.getByRole('checkbox', { name: '3+' })).toBeChecked();
  await expect(form.getByRole('combobox', { name: 'Primary cut-off' })).toHaveValue('0');
  await expect(form.getByRole('combobox', { name: 'Kappa weights' })).toHaveValue('quadratic');
  await expect(page.getByTestId('lock-checklist')).not.toContainText('ordinal');
  await expect(page.locator('[data-result]')).toHaveCount(0);
});

test('a locked HER2 plan: its grade tables load again on the locked levels (a level off the scale is refused), then its results, the primary cut-off first', async ({ page }) => {
  await seed(page, FIXTURE.locked);
  await expectWords(page);
  await expect(page.locator('[data-result]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Slide list').setInputFiles(file('slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file('reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a-off-scale.csv'));
  const refusal = page.getByRole('alert').filter({ hasText: 'Scores of Product A:' });
  await expect(refusal).toHaveText(
    'Scores of Product A: Score file: row 4: the score is not one of the plan’s levels. The levels are 0, 1+, 2+, 3+. Leave the cell empty when the product gave no output. Nothing from this file was kept.',
  );
  await expect(refusal).not.toContainText('4+');
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);

  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a.csv'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);
  const version = page.locator('[data-result="version"][data-version="1"]');
  const block = version.locator('[data-result="scored"]');
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('scored-not-computed')).toHaveCount(0);

  // The only verdict is the plan's primary endpoint at the primary cut-off (no target: none).
  await expect(version.getByTestId('verdict-headline')).toHaveText(PINNED.verdict.headline);
  await expect(version.locator('[data-result="verdict"]')).toHaveAttribute('data-verdict', PINNED.verdict.kind);
  await expect(version.locator('[data-result="verdict"]')).toContainText(PINNED.endpoint);
  await expect(version.getByTestId('v1-scope')).toContainText(PINNED.scope);
  await expect(block.getByRole('heading', { level: 4 })).toHaveText(PINNED.heading);
  await expect(block).toContainText(PINNED.failures);

  const sections = block.locator('[data-result="scored-section"]');
  await expect(sections).toHaveCount(PINNED.sections.length);
  for (const [i, sec] of PINNED.sections.entries()) {
    const el = sections.nth(i);
    await expect(el).toHaveAttribute('data-role', sec.role);
    await expect(el).toHaveAttribute('data-section', sec.id);
    await expect(el.getByRole('heading', { level: 5 }).first()).toHaveText(sec.heading);
    if (sec.note) await expect(el).toContainText(sec.note);
    if (sec.table) {
      // The confusion table: the reference's grade down, the product's across, every level.
      const t = el.locator('[data-result="confusion"]');
      await expect(t).toHaveAttribute('aria-label', sec.table.caption);
      await expect(t.locator('thead th')).toHaveText(['Reference \\ Product', ...sec.table.levels]);
      for (const [r, row] of sec.table.counts.entries())
        for (const [c, v] of row.entries()) await expect(t.locator(`[data-cell="${r}-${c}"]`), `${r}-${c}`).toHaveText(String(v));
    }
  }
  await expect(sections.first()).toHaveAttribute('data-role', 'primary');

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

  await page.getByText(/^Audit chain \(/).click();
  const kinds = await page.getByRole('table', { name: 'Audit chain' }).locator('tr[data-kind]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-kind')));
  expect(kinds).toEqual(['plan.created', 'plan.locked', 'results.opened']);
});
