import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

/**
 * #184: Evaluate › Analysis crashed ("Maximum call stack size exceeded") with a
 * large result set: the Bland-Altman scatter spread every point into
 * Math.min / Math.max. The bundled example results file is imported, then its
 * records are copied, in the page's own results file, to 50,000 records with
 * 4 labels each and a model and reference volume per label (an imported file
 * has no volumes; a run in the app has them). The page must show, the scatter
 * must draw, and the longest main-thread task is printed.
 */
const N = 50_000;

test('Analysis opens with 50,000 records of 4 labels and draws the volume scatter', async ({ page }) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Every long task of the page, from the start (buffered).
  await page.addInitScript(() => {
    const w = window as unknown as { __longTasks: number[] };
    w.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__longTasks.push(e.duration);
    }).observe({ type: 'longtask', buffered: true });
  });

  await page.goto('/#/evaluate/import');
  const csv = readFileSync('examples/results/segmentation-results.csv');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').filter({ visible: true }).setInputFiles({ name: 'results.csv', mimeType: 'text/csv', buffer: csv });
  await expect(page.getByText(/Imported 48 rows/).filter({ visible: true })).toBeVisible();

  const written = await page.evaluate(async (n) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('tamias-benchmarks');
    let handle: FileSystemFileHandle | null = null;
    for await (const [name, h] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
      if (/^runs__u_.+\.ndjson$/.test(name) && h.kind === 'file') handle = h as FileSystemFileHandle;
    }
    const lines = (await (await handle!.getFile()).text()).trim().split('\n');
    const first = JSON.parse(lines[0]!) as { id: string; case: { caseId: string }; segmentation: Record<string, unknown>[] };
    // A fixed stream of numbers, so every run draws the same page.
    let s = 1;
    const next = () => ((s = (s * 48271) % 2147483647) / 2147483647);
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const base = JSON.parse(lines[i % lines.length]!) as typeof first;
      const caseId = `${base.case.caseId}-${Math.floor(i / lines.length)}`;
      const seg0 = base.segmentation[0] ?? first.segmentation[0]!;
      const segmentation = [1, 2, 3, 4].map((label) => {
        const ref = 500 + Math.floor(next() * 20000);
        return { ...seg0, label, refVoxels: ref, predVoxels: Math.max(0, ref + Math.floor((next() - 0.5) * 3000)) };
      });
      out.push(JSON.stringify({ ...base, id: `${base.id}:x${i}`, case: { ...base.case, caseId }, segmentation }));
    }
    const w = await handle!.createWritable();
    await w.write(out.join('\n') + '\n');
    await w.close();
    return out.length;
  }, N);
  expect(written).toBe(N);

  // Opened fresh, so the longest task covers reading the 50,000 records and drawing the page.
  await page.goto('/#/evaluate/analysis');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Analysis and governance', level: 1 })).toBeVisible({ timeout: 120_000 });
  const figure = page.locator('figure').filter({ hasText: 'Volume agreement (Bland-Altman)' });
  await expect(figure).toBeVisible({ timeout: 120_000 });
  // Above 2,000 points the dots are drawn as paths of 500 (overlaps between paths still darken).
  const paths = figure.getByTestId('scatter-dots');
  const ds = await paths.evaluateAll((els) => els.map((e) => e.getAttribute('d') ?? ''));
  const dotCount = ds.reduce((n, d) => n + (d.match(/M/g)?.length ?? 0), 0);
  expect(ds.length).toBe(Math.ceil(dotCount / 500));
  expect(dotCount).toBeGreaterThan(2000);
  await figure.screenshot({ path: test.info().outputPath('bland-altman-50000.png') });

  const longest = await page.evaluate(() => Math.max(0, ...(window as unknown as { __longTasks: number[] }).__longTasks));
  console.log(`[#184] ${N} records x 4 labels: longest main-thread task while opening Analysis ${Math.round(longest)} ms; ${dotCount} dots drawn in ${ds.length} paths`);
  expect(errors).toEqual([]);
});
