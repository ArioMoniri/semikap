import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/*
 * The results page computes off the main thread (S3 follow-up): the results
 * engine runs in the results worker, with a bar per bootstrap, Cancel, a clean
 * start after a reload, and the page as a fallback with a note.
 *
 * The large study is generated here from D1's fixtures (e2e/fixtures/
 * study-import: 24 pseudonymous, made-up CT exams of 18 patients): every
 * row copied COPIES times under new pseudonymous ids, so 3 000 exams of
 * 2 250 patients, with the plan's bootstrap at B = 20 000. No real patient
 * data, no images: the results page reads tables only.
 *
 * Long tasks are recorded with a PerformanceObserver from the first script on
 * the page. The computation runs between the marks `tamias:results-start` and
 * `tamias:results-end` (lib/results/results-runner.ts); a build without the
 * marks (the in-page engine) is measured from the click on "Open results" to
 * the first result on screen. CPU_THROTTLE=4 slows the page's CPU fourfold.
 */
const D1 = 'e2e/fixtures/study-import';
const COPIES = 125;
const B = 20_000;
const THROTTLE = Number(process.env.CPU_THROTTLE ?? 1);

type Table = { name: string; mimeType: string; buffer: Buffer };

/** D1's cases, reference and Product A's outputs, each row copied `copies` times under new ids. */
function largeStudy(copies: number): { cases: Table; reference: Table; output: Table } {
  const lines = (f: string) => readFileSync(`${D1}/${f}`, 'utf8').trim().split(/\r?\n/);
  const grow = (f: string, sep: string, ids: number[]) => {
    const [head, ...rows] = lines(f);
    const out = [head!];
    for (let k = 0; k < copies; k++) {
      const tag = String(k).padStart(3, '0');
      for (const row of rows) {
        const cells = row.split(sep);
        for (const i of ids) cells[i] = `${cells[i]}-${tag}`;
        out.push(cells.join(sep));
      }
    }
    return Buffer.from(`${out.join('\n')}\n`);
  };
  return {
    cases: { name: 'cases.csv', mimeType: 'text/csv', buffer: grow('cases.csv', ',', [0, 1]) },
    reference: { name: 'reference.tsv', mimeType: 'text/tab-separated-values', buffer: grow('reference.tsv', '\t', [0]) },
    output: { name: 'product-a.csv', mimeType: 'text/csv', buffer: grow('product-a.csv', ',', [0]) },
  };
}

const small = () => largeStudy(1);

declare global {
  interface Window {
    __resultsLongTasks: { start: number; duration: number }[];
    __bootstrapSeen: { text: string; value: string | null; max: string | null }[];
  }
}

/** From the first script: every long task, and what the bootstrap line said while it was on screen. */
async function record(page: Page, opts: { noWorker?: boolean } = {}) {
  await page.addInitScript((noWorker) => {
    if (noWorker || sessionStorage.getItem('e2e.noWorker') === '1') Object.defineProperty(window, 'Worker', { value: undefined, configurable: true });
    window.__resultsLongTasks = [];
    window.__bootstrapSeen = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__resultsLongTasks.push({ start: e.startTime, duration: e.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // No long-task timing: the test below then sees none and says so.
    }
    new MutationObserver(() => {
      const line = document.querySelector('[data-testid="results-bootstrap"]');
      const bar = document.querySelector('[data-testid="results-progress"] progress');
      if (line && window.__bootstrapSeen.length < 50) window.__bootstrapSeen.push({ text: line.textContent ?? '', value: bar?.getAttribute('value') ?? null, max: bar?.getAttribute('max') ?? null });
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, opts.noWorker ?? false);
}

async function importStudy(page: Page, t: { cases: Table; reference: Table; output: Table }) {
  await page.goto('/#/evaluate/study');
  await page.getByTestId('study-cases').setInputFiles(t.cases);
  await page.getByTestId('study-reference').setInputFiles(t.reference);
  await page.getByLabel('Outputs of product 1').setInputFiles(t.output);
  await expect(page.getByTestId('same-exams-report')).toBeVisible({ timeout: 120_000 });
}

async function planAndLock(page: Page, resamples: number) {
  await page.getByRole('button', { name: 'Start the analysis plan' }).click();
  const plan = page.getByTestId('study-plan');
  await plan.getByLabel('Title').fill('Head CT triage, large made-up study');
  await plan.getByLabel('Intended use').fill('Flag non-contrast head CT with suspected haemorrhage for priority reading.');
  await plan.getByLabel('Population').fill('Adults seen in the emergency department');
  await plan.getByLabel('Sites').fill('site-a, site-b');
  await plan.getByLabel('Threshold for Product A').fill('0.5');
  await plan.getByRole('button', { name: 'More plan settings' }).click();
  await plan.getByLabel('Bootstrap resamples').fill(String(resamples));
  await page.getByRole('button', { name: 'Lock the plan' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Lock the analysis plan?' });
  const confirm = dialog.getByRole('button', { name: 'Lock plan' });
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true');
  await confirm.click();
  await expect(page.getByTestId('plan-versions')).toBeVisible();
}

async function reloadFiles(page: Page, t: { cases: Table; reference: Table; output: Table }) {
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Case list').setInputFiles(t.cases);
  await page.getByLabel('Load again: Reference').setInputFiles(t.reference);
  await page.getByLabel('Load again: Outputs of Product A').setInputFiles(t.output);
}

const v1 = (page: Page) => page.locator('[data-result="version"][data-version="1"]');
const digestOf = (page: Page) => v1(page).getByTestId('v1-results-digest').innerText();

test('a large study (3 000 exams, B = 20 000): no main-thread task of 50 ms or more while the results are computed', async ({ page }) => {
  test.setTimeout(900_000);
  await record(page);
  const big = largeStudy(COPIES);
  await importStudy(page, big);
  await planAndLock(page, B);
  if (THROTTLE > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  }
  const t0 = await page.evaluate(() => performance.now());
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(v1(page).locator('[data-result="measure"]').first()).toBeVisible({ timeout: 840_000 });
  const t1 = await page.evaluate(() => performance.now());
  const marks = await page.evaluate(() => {
    const at = (n: string) => performance.getEntriesByName(n, 'mark').at(-1)?.startTime ?? null;
    return { start: at('tamias:results-start'), end: at('tamias:results-end') };
  });
  const from = marks.start ?? t0;
  const to = marks.end ?? t1;
  const all = await page.evaluate(() => window.__resultsLongTasks);
  const during = all.filter((e) => e.start + e.duration > from && e.start < to);
  const long = during.filter((e) => e.duration >= 50).map((e) => `${Math.round(e.duration)} ms at ${Math.round(e.start - from)} ms`);
  console.log(
    `throttle ${THROTTLE}x; computation ${Math.round(to - from)} ms (${marks.start === null ? 'click to first result: no marks' : 'between the marks'}); ` +
      `long tasks in it: ${long.length ? long.join(', ') : 'none'}; long tasks on the page in all: ${all.length}`,
  );
  expect(long, 'main-thread tasks of 50 ms or more during the computation').toEqual([]);

  // While it ran, the bar was determinate and said which draw it was at.
  const seen = await page.evaluate(() => window.__bootstrapSeen);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.some((s) => /^Bootstrap [\d\u00a0]+ of 20\u00a0000 \(interval \d+\)$/.test(s.text))).toBe(true);
  expect(seen.every((s) => s.max === String(B) && s.value !== null)).toBe(true);
  await expect(v1(page).getByTestId('v1-scope')).toContainText('3,000 exams');
  await expect(page.getByTestId('results-in-page')).toHaveCount(0);
});

test('Cancel stops the run and shows no result; computing again gives the results', async ({ page }) => {
  test.setTimeout(600_000);
  await record(page);
  const big = largeStudy(COPIES);
  await importStudy(page, big);
  await planAndLock(page, B);
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(page.getByTestId('results-bootstrap')).toHaveText(/^Bootstrap [\d\s]+ of 20\s000 \(interval \d+\)$/);
  await expect(page.getByTestId('results-progress').locator('progress')).toHaveAttribute('max', String(B));
  await page.getByTestId('results-progress').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('results-cancelled')).toContainText('Stopped. No results are shown.');
  await expect(page.getByTestId('results-progress')).toHaveCount(0);
  // Nothing arrives later from the stopped run.
  await page.waitForTimeout(3_000);
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);
  await expect(page.locator('[data-result="verdict"], [data-testid="verdict-headline"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Compute the results' }).click();
  await expect(page.getByTestId('results-progress')).toBeVisible();
  await expect(v1(page).locator('[data-result="measure"]').first()).toBeVisible({ timeout: 540_000 });
  await expect(page.getByTestId('results-cancelled')).toHaveCount(0);
});

test('a reload while the results are computed starts over cleanly: the files are asked for again, then the same digest', async ({ page }) => {
  test.setTimeout(900_000);
  await record(page);
  const big = largeStudy(COPIES);
  await importStudy(page, big);
  await planAndLock(page, B);
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(v1(page).locator('[data-result="measure"]').first()).toBeVisible({ timeout: 420_000 });
  const first = await digestOf(page);

  await page.reload();
  await reloadFiles(page, big);
  await expect(page.getByTestId('results-bootstrap')).toBeVisible({ timeout: 120_000 });
  // Mid-run.
  await page.reload();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await expect(page.getByTestId('results-progress')).toHaveCount(0);
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);
  await reloadFiles(page, big);
  await expect(v1(page).locator('[data-result="measure"]').first()).toBeVisible({ timeout: 420_000 });
  expect(await digestOf(page)).toBe(first);
});

test('without workers the results are computed in the page, with a note, and equal the worker’s to the digest', async ({ page }) => {
  await record(page);
  const t = small();
  await importStudy(page, t);
  await planAndLock(page, 2000);
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(v1(page).locator('[data-result="measure"]').first()).toBeVisible();
  await expect(page.getByTestId('results-in-page')).toHaveCount(0);
  const inWorker = await digestOf(page);

  await page.evaluate(() => sessionStorage.setItem('e2e.noWorker', '1'));
  await page.reload();
  expect(await page.evaluate(() => typeof Worker)).toBe('undefined');
  await reloadFiles(page, t);
  await expect(page.getByTestId('results-in-page')).toHaveText(/computed in the page/);
  await expect(v1(page).locator('[data-result="measure"]').first()).toBeVisible();
  expect(await digestOf(page)).toBe(inWorker);
});
