import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { waitForViewer } from './fixtures/ohif';
import { EXAMPLE_CT } from './fixtures/example-ct';

/**
 * Review › Run keeps its inference worker, and the model's session, from one run to the
 * next (#162): a repeat run of the example model on the example CT starts no second worker
 * and gives the same result. The times and the memory of both runs are written to the test
 * output (the PR quotes them). Leaving Review ends the worker.
 */

const study = (page: Page) => page.getByRole('status', { name: 'Study' });
const finished = (page: Page) => page.getByText(/^Finished on (wasm|webgpu|webnn)/);

/**
 * Resident memory of this browser's renderer processes (the page, the viewer and the workers
 * run there), in MB, read from /proc on Linux; null elsewhere.
 */
async function rendererMb(browser: Browser): Promise<number | null> {
  if (process.platform !== 'linux') return null;
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = (await cdp.send('SystemInfo.getProcessInfo')) as { processInfo: Array<{ id: number; type: string }> };
    let kb = 0;
    for (const p of processInfo.filter((x) => x.type === 'renderer')) {
      const m = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p.id}/status`, 'utf8'));
      kb += m ? Number(m[1]) : 0;
    }
    return Math.round(kb / 1024);
  } catch {
    return null;
  } finally {
    await cdp.detach();
  }
}

test('a repeat run of the same model uses the same worker and gives the same result', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const workers: string[] = [];
  let closed = 0;
  page.on('worker', (w) => {
    if (!w.url().includes('inference.worker')) return;
    workers.push(w.url());
    w.on('close', () => closed++);
  });
  await page.goto('/#/radiology/model');
  await waitForViewer(page);
  const runSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Run', exact: true }) });
  await runSection.getByRole('button', { name: 'Try with example data' }).click();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled();

  const times: Array<{ wallMs: number; shown: string; rendererMb: number | null }> = [];
  const results: string[] = [];
  /** Inference workers started by the end of each run (ONNX Runtime's threads run the same script). */
  const started: number[] = [];
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now();
    await run.click();
    // A finished run opens Export.
    await expect(page.getByRole('tab', { name: 'Export', selected: true })).toBeVisible({ timeout: 120_000 });
    const wallMs = Date.now() - t0;
    const row = page.getByRole('row', { name: new RegExp(EXAMPLE_CT.model.label) });
    await expect(row).toContainText(EXAMPLE_CT.model.voxelsText);
    results.push((await row.textContent()) ?? '');
    await page.getByRole('tab', { name: 'Run' }).click();
    await expect(finished(page)).toBeVisible();
    started.push(workers.length);
    times.push({ wallMs, shown: (await finished(page).textContent()) ?? '', rendererMb: await rendererMb(browser) });
    await expect(run).toBeEnabled();
  }
  console.log(`[session-reuse] ${JSON.stringify(times)}`);
  // The second run started no worker: it loaded neither the runtime nor the model again.
  expect(started[0]).toBeGreaterThan(0);
  expect(started[1]).toBe(started[0]);
  expect(results[1]).toBe(results[0]);

  // Leaving Review ends the worker, and the memory it held.
  expect(closed).toBe(0);
  await page.goto('/#/home');
  await expect.poll(() => closed, { timeout: 30_000 }).toBe(workers.length);
});
