import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { addModelInReview, example, ohifFrame, openChestCt, waitForViewer } from './fixtures/ohif';

/**
 * Readers vs AI, step 2 > Reader masks. Every mask here is cut from the real
 * chest CT that ships with the app (examples/real/chest_ct.nii.gz: public,
 * de-identified, CC BY 4.0; examples/real/README.md), on its own grid: label 1
 * where the CT's value in HU is over a reader's cut-off, on the slices that
 * reader drew. The image is real; the masks are derived from it by this file,
 * with small, stated differences between readers, so every expected number
 * can be worked out here. The readers' masks are compared, fused with STAPLE,
 * used as the reference for a model, and the Leaderboard sets the model
 * against the readers on the same case. File names never show up in the
 * results or in IndexedDB.
 */

/** Every value in the profile data store, as one string. */
async function profileDataDump(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('tamias-profile-data');
        // Never create the database here: the app must create it with its store.
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('kv')) return resolve('');
          const tx = db.transaction('kv', 'readonly');
          const all = tx.objectStore('kv').getAll();
          const keys = tx.objectStore('kv').getAllKeys();
          tx.oncomplete = () => resolve(JSON.stringify({ keys: keys.result, values: all.result }));
          tx.onerror = () => reject(tx.error);
        };
      })
  );
}

/** The chest CT: its header, grid, and voxels in HU (int16, slope 1, intercept 0; checked here). */
const CT = (() => {
  const raw = gunzipSync(readFileSync('examples/real/chest_ct.nii.gz'));
  const header = Buffer.from(raw.subarray(0, 352));
  const dims = [header.readInt16LE(42), header.readInt16LE(44), header.readInt16LE(46)] as const;
  if (header.readInt16LE(70) !== 4 || header.readFloatLE(112) !== 1 || header.readFloatLE(116) !== 0) {
    throw new Error('examples/real/chest_ct.nii.gz is no longer int16 HU; update this spec.');
  }
  const offset = header.readFloatLE(108);
  const n = dims[0] * dims[1] * dims[2];
  const hu = new Int16Array(n);
  for (let i = 0; i < n; i++) hu[i] = raw.readInt16LE(offset + 2 * i);
  return { header, dims, hu };
})();

/** A reader's mask: label 1 where `cut(z)` gives a cut-off and the CT's value in HU is over it. */
function thresholdMask(cut: (z: number) => number | null): Uint8Array {
  const [nx, ny, nz] = CT.dims;
  const out = new Uint8Array(nx * ny * nz);
  for (let z = 0; z < nz; z++) {
    const c = cut(z);
    if (c === null) continue;
    for (let i = z * nx * ny; i < (z + 1) * nx * ny; i++) if (CT.hu[i]! > c) out[i] = 1;
  }
  return out;
}

/** A uint8 label NIfTI on the chest CT's grid and orientation. */
function niftiOf(mask: Uint8Array): Buffer {
  const header = Buffer.from(CT.header);
  header.writeInt16LE(2, 70); // uint8
  header.writeInt16LE(8, 72);
  header.writeFloatLE(352, 108); // vox_offset
  header.writeFloatLE(1, 112); // scl_slope
  header.writeFloatLE(0, 116); // scl_inter
  return gzipSync(Buffer.concat([header, Buffer.from(mask)]));
}

/*
 * Three readers of bone and contrast on file slices z 10 to 29:
 *   smith: over 150 HU on z 10 to 29;
 *   jones: over 200 HU on z 10 to 29 (stricter);
 *   lee:   over 150 HU on z 12 to 29 (starts two slices lower).
 */
const FILES = [
  { name: 'MRN123456_smith.nii.gz', mask: thresholdMask((z) => (z >= 10 && z < 30 ? 150 : null)) },
  { name: 'MRN123456_jones.nii.gz', mask: thresholdMask((z) => (z >= 10 && z < 30 ? 200 : null)) },
  { name: 'MRN123456_lee.nii.gz', mask: thresholdMask((z) => (z >= 12 && z < 30 ? 150 : null)) },
] as const;

test('readers are compared, fused with STAPLE and set against a model', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openChestCt(page);

  // A model result to score against the consensus later.
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect((await ohifFrame(page)).getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });

  // Reader masks are part of Readers vs AI's step 2 (#98); the open study stays open.
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await page.evaluate(() => (location.hash = '#/evaluate/new/cases?kind=readers'));
  await page.getByRole('button', { name: 'Reader masks on the open study' }).click();
  const readers = page.getByRole('region', { name: 'Readers of this case' });
  await readers.locator('input[type=file]').setInputFiles(
    FILES.map((f) => ({ name: f.name, mimeType: 'application/gzip', buffer: niftiOf(f.mask) })),
  );
  const chosen = readers.getByRole('list', { name: 'Chosen readers' });
  await expect(chosen.getByRole('listitem')).toHaveCount(3, { timeout: 60_000 });
  await expect(chosen.getByLabel('Name of reader 1')).toHaveAttribute('placeholder', 'Reader 1');
  await chosen.getByLabel('Name of reader 3').fill('Senior reader');
  await expect(readers).toContainText("Use a role, e.g. Senior reader, not a person's name.");

  await readers.getByRole('button', { name: 'Compare readers' }).click();
  await expect(readers.getByRole('status').filter({ hasText: 'mean pairwise Dice' })).toContainText('3 readers', { timeout: 60_000 });
  const agreement = page.getByRole('table', { name: 'Agreement between readers per label' });
  await expect(agreement).toContainText('Label 1');
  await expect(agreement.getByRole('row')).toHaveCount(2);
  await expect(readers.getByRole('status').filter({ hasText: 'mean pairwise Dice' })).toContainText('Added to the reader range for this case.');
  await expect(page.getByText(/^Reader range: 1 case, 3 reader pairs/)).toBeVisible();
  // The case is kept under an HMAC pseudonym, never the file name.
  await expect.poll(() => profileDataDump(page), { timeout: 10_000 }).toMatch(/case-[0-9a-f]{16}/);
  expect(await profileDataDump(page)).not.toContain('MRN123456');

  await readers.getByLabel('Consensus method').selectOption('staple');
  await readers.getByRole('button', { name: 'Build consensus' }).click();
  const consensus = page.getByRole('region', { name: 'Consensus', exact: true });
  await expect(consensus).toContainText('STAPLE of 3 readers', { timeout: 60_000 });
  await expect(consensus).toContainText(/fingerprint [0-9a-f]{12}/);
  const staple = consensus.getByRole('table', { name: 'STAPLE estimates per reader' });
  await expect(staple).toContainText('Reader 1');
  await expect(staple).toContainText('Reader 2');
  await expect(staple).toContainText('Senior reader');
  await expect(consensus).not.toContainText(/MRN|smith|jones|lee\b/i);

  await consensus.getByRole('button', { name: 'Use as reference' }).click();
  await expect(page.getByText(/^Consensus \(staple\) [0-9a-f]{12}$/)).toBeVisible();

  await page.getByLabel('Compute surface distances (HD95, ASSD). Slower on large volumes.').uncheck();
  await page.getByRole('button', { name: 'Score against reference' }).click();
  await expect(page.getByRole('table', { name: 'Scores per label' })).toBeVisible({ timeout: 60_000 });

  await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: /^Leaderboard/ }).click();
  const band = page.getByRole('region', { name: 'Against reader variability' });
  await expect(band).toContainText('Intensity-Threshold-Test 1.0.0');
  await expect(band).toContainText(/on the same case: mean Dice \d\.\d{3}/);
  await expect(band).toContainText(/range of reader-pair means \(\d\.\d{3} to \d\.\d{3}, mean \d\.\d{3}\)/);
  await expect(band).toContainText(/minus the readers' mean agreement is [+−-]?\d\.\d{3} \(one case: no interval\)/);
  await expect(band).toContainText('agreeing with it is easier than agreeing with one other reader');
  expect(await profileDataDump(page)).not.toContain('MRN123456');
});

/*
 * Agreement by slice (#132). Three readers' masks are cut from the chest CT's
 * own voxels at different cut-offs in HU (over 150, or over 300), so each
 * reader is a plausible, explainable outline of bone and contrast:
 *   Reader 1: over 150 HU on file slices z 15 to 26;
 *   Reader 2: over 150 HU on z 16 to 20, over 300 HU on z 21 to 26 (stricter);
 *   the third reader (named "Senior reader, neuroradiology"): over 150 HU on z 16 to 26.
 * So z 15 has one reader only, z 16 to 20 full agreement, z 21 to 26 partial
 * agreement, and every other slice nobody drew. Every number expected below
 * is worked out here from these masks with this file's own Dice, never read
 * from the app.
 *
 * Slice numbers are pinned to the viewer: for every slice number the chart
 * gives, the viewer's overlay at that position "I:<instance> (<n>/41)"
 * names the file slice (instance = z + 1), and the chart's row must be the
 * one worked out for that file slice.
 */
const SENIOR = 'Senior reader, neuroradiology';
const SLICE_READERS = [
  { name: 'MRN123456_a.nii.gz', label: 'Reader 1', mask: thresholdMask((z) => (z >= 15 && z < 27 ? 150 : null)) },
  { name: 'MRN123456_b.nii.gz', label: 'Reader 2', mask: thresholdMask((z) => (z >= 16 && z < 21 ? 150 : z >= 21 && z < 27 ? 300 : null)) },
  { name: 'MRN123456_c.nii.gz', label: SENIOR, mask: thresholdMask((z) => (z >= 16 && z < 27 ? 150 : null)) },
];

/** This file's own Dice: 2|A∩B| / (|A| + |B|) over a range of voxel indexes; null when neither drew. */
function dice(a: Uint8Array, b: Uint8Array, from: number, to: number): number | null {
  let na = 0;
  let nb = 0;
  let both = 0;
  for (let i = from; i < to; i++) {
    na += a[i]!;
    nb += b[i]!;
    both += a[i]! & b[i]!;
  }
  return na + nb === 0 ? null : (2 * both) / (na + nb);
}

interface Expected {
  z: number; // file slice, from 0
  drew: string[];
  lowest: number;
  pair: string;
  one: boolean;
}

/** The expected row of every file slice someone drew on. */
function expectedByFileSlice(): Map<number, Expected> {
  const [nx, ny, nz] = CT.dims;
  const plane = nx * ny;
  const rows = new Map<number, Expected>();
  for (let z = 0; z < nz; z++) {
    const drew = SLICE_READERS.filter((r) => r.mask.subarray(z * plane, (z + 1) * plane).some((v) => v)).map((r) => r.label);
    if (!drew.length) continue;
    let lowest = Infinity;
    let pair = '';
    for (let i = 0; i < SLICE_READERS.length; i++)
      for (let j = i + 1; j < SLICE_READERS.length; j++) {
        const d = dice(SLICE_READERS[i]!.mask, SLICE_READERS[j]!.mask, z * plane, (z + 1) * plane);
        if (d !== null && d < lowest) [lowest, pair] = [d, `${SLICE_READERS[i]!.label} and ${SLICE_READERS[j]!.label}`];
      }
    rows.set(z, { z, drew, lowest, pair, one: drew.length === 1 });
  }
  return rows;
}

/** Whole-volume Dice of each pair (one label, so the mean over labels is this). */
function pairDice(): Array<{ a: string; b: string; value: number }> {
  const out = [];
  for (let i = 0; i < SLICE_READERS.length; i++)
    for (let j = i + 1; j < SLICE_READERS.length; j++)
      out.push({ a: SLICE_READERS[i]!.label, b: SLICE_READERS[j]!.label, value: dice(SLICE_READERS[i]!.mask, SLICE_READERS[j]!.mask, 0, CT.hu.length)! });
  return out;
}

/** How the chart's table view prints a number: at most 3 decimals, trailing zeros dropped. */
const shown3 = (v: number) => String(Number(v.toFixed(3)));

/** The viewer overlay's "I:<InstanceNumber> (<position>/<count>)" at viewer position `k` (from 0), as e2e/label-volumes.spec.ts reads it. */
async function overlayAt(frame: Frame, k: number): Promise<string> {
  await frame.evaluate(async (k) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    await s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).setImageIdIndex(k);
  }, k);
  let text = '';
  await expect
    .poll(async () => {
      text = await frame.evaluate(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const s = (window as any).services;
        let el: Element | null = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).element;
        while (el && !/I:\d+ \(/.test(el.textContent ?? '')) el = el.parentElement;
        return (el?.textContent ?? '').match(/I:\d+ \(\d+\/\d+\)/)?.[0] ?? '';
      });
      return text;
    })
    .toMatch(new RegExp(`\\(${k + 1}/`));
  return text;
}

test('agreement by slice: which slices the readers differ on, and the reader-pair grid', async ({ page }) => {
  test.setTimeout(300_000);
  const expected = expectedByFileSlice();
  // The masks are what the comment above says they are.
  expect([...expected.keys()]).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26]);
  expect([...expected.values()].filter((r) => r.one).map((r) => r.z)).toEqual([15]);
  expect([...expected.values()].filter((r) => !r.one && r.lowest === 1).map((r) => r.z)).toEqual([16, 17, 18, 19, 20]);
  expect([...expected.values()].filter((r) => r.lowest > 0 && r.lowest < 1).map((r) => r.z)).toEqual([21, 22, 23, 24, 25, 26]);
  const pairs = pairDice();
  const mean = pairs.reduce((s, p) => s + p.value, 0) / pairs.length;

  // Further down a comparison is made to hang or to fail: while window.__metricsWorker holds a script, the metrics
  // worker is started from that script instead (a blob: worker, which the app's policy allows).
  await page.addInitScript(() => {
    const Real = window.Worker;
    const w = window as unknown as { __metricsWorker?: string; Worker: typeof Worker };
    w.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        const body = String(url).includes('metrics.worker') ? w.__metricsWorker : undefined;
        super(body ? URL.createObjectURL(new Blob([body], { type: 'text/javascript' })) : url, options);
      }
    } as typeof Worker;
  });
  const workerBody = (body: string | null) =>
    page.evaluate((b) => ((window as unknown as { __metricsWorker?: string }).__metricsWorker = b ?? undefined), body);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const frame = await openChestCt(page);
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await page.evaluate(() => (location.hash = '#/evaluate/new/cases?kind=readers'));
  await page.getByRole('button', { name: 'Reader masks on the open study' }).click();
  const readers = page.getByRole('region', { name: 'Readers of this case' });

  // Fewer than two reader masks: the section is one line of text that cannot be opened.
  const empty = page.getByTestId('slice-agreement-empty');
  await expect(empty).toHaveText('Agreement by slice: Add masks from at least two readers to see where they differ.');
  const file = (r: (typeof SLICE_READERS)[number]) => ({ name: r.name, mimeType: 'application/gzip', buffer: niftiOf(r.mask) });
  await readers.locator('input[type=file]').setInputFiles([file(SLICE_READERS[0]!)]);
  const chosen = readers.getByRole('list', { name: 'Chosen readers' });
  await expect(chosen.getByRole('listitem')).toHaveCount(1, { timeout: 60_000 });
  await expect(empty).toContainText('Add masks from at least two readers');
  const toggle = page.getByRole('button', { name: /^Agreement by slice/ });
  await expect(toggle).toHaveCount(0);
  await readers.locator('input[type=file]').setInputFiles(SLICE_READERS.slice(1).map(file));
  await expect(chosen.getByRole('listitem')).toHaveCount(3, { timeout: 60_000 });
  await chosen.getByLabel('Name of reader 3').fill(SENIOR);

  const compare = async () => {
    await readers.getByRole('button', { name: 'Compare readers' }).click();
    await expect(readers.getByRole('status').filter({ hasText: 'mean pairwise Dice' })).toContainText('3 readers', { timeout: 60_000 });
  };
  await compare();
  // The notice's mean pairwise Dice is the mean the strip draws its dashed line at.
  await expect(readers.getByRole('status').filter({ hasText: 'mean pairwise Dice' })).toContainText(`mean pairwise Dice ${mean.toFixed(3)}`);

  // Closed by default.
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // The table view: one row per drawn slice.
  const stripFrame = page.getByTestId('chart-frame').filter({ has: page.getByRole('heading', { name: 'Lowest Dice by slice' }) });
  await stripFrame.getByRole('button', { name: 'More for Lowest Dice by slice' }).click();
  await page.getByRole('menuitem', { name: 'Show as table', exact: true }).click();
  const table = stripFrame.getByRole('region', { name: 'Lowest Dice by slice, as a table' });
  await expect(table.locator('tbody tr')).toHaveCount(expected.size);
  const got = await table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent ?? '')));
  const shownSlices = got.map((r) => Number(r[0]));
  const rowText = (e: Expected, n: number) => [String(n), e.drew.join('; '), shown3(e.lowest), e.pair, e.one ? 'one reader only' : ''];
  const summary = (await toggle.textContent()) ?? '';
  const [, from, to] = summary.match(/lowest on slices (\d+) to (\d+)/) ?? [];
  expect(from && to, summary).toBeTruthy();

  // The CSV through the chart frame: the same rows, every number in full, no file name.
  await stripFrame.getByRole('button', { name: 'More for Lowest Dice by slice' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download data (CSV)', exact: true }).click()]);
  expect(dl.suggestedFilename()).toBe('reader-agreement-by-slice.csv');
  const csv = readFileSync(await dl.path(), 'utf8').replace(/^\uFEFF/, '');
  expect(csv).not.toMatch(/MRN|\.nii/);
  const lines = csv.trim().split(/\r?\n/);
  expect(lines[0]).toBe('Slice,Readers who drew,Lowest Dice,Pair,Note');
  const csvRows = lines.slice(1).map((l) => [...l.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1]!.replace(/^"|"$/g, '')).slice(0, 5));
  expect(csvRows.map((r) => [r[0], r[1], r[3], r[4]])).toEqual(got.map((r) => [r[0], r[1], r[3], r[4]]));

  // Back to the chart: one bar per drawn slice, the one-reader slice a dot that names its reader.
  await stripFrame.getByRole('button', { name: 'More for Lowest Dice by slice' }).click();
  await page.getByRole('menuitem', { name: 'Show as chart', exact: true }).click();
  const strip = stripFrame.locator('svg[data-chart]').first();
  await expect(strip.locator('[data-kind="solid"]')).toHaveCount([...expected.values()].filter((r) => !r.one).length);
  const dot = strip.locator('[data-kind="dot"]');
  await expect(dot).toHaveCount(1);
  await dot.focus();
  await expect(stripFrame.getByTestId('chart-tip')).toContainText('one reader only (Reader 1)');
  await expect(stripFrame.locator('[data-chart-key] text')).toContainText(['Lowest Dice', 'One reader only']);
  await expect(stripFrame).toContainText("Slice numbers are the viewer's position (n of 41), axial.");
  await expect(stripFrame).toContainText('dashed line: the mean pairwise Dice of the whole volume, as reported above');

  // The pair grid prints each pair's whole-volume Dice (pairMacro over the one label) in its cells, and names every reader in full.
  const gridFrame = page.getByTestId('chart-frame').filter({ has: page.getByRole('heading', { name: 'Agreement between readers' }) });
  const gridTexts = await gridFrame.locator('svg[data-chart] text').allTextContents();
  for (const p of pairs) expect(gridTexts.filter((t) => t === p.value.toFixed(2)).length).toBeGreaterThanOrEqual(2);
  for (const r of SLICE_READERS) expect(gridTexts.filter((t) => t === r.label).length, r.label).toBeGreaterThanOrEqual(1);
  expect(gridTexts.filter((t) => t.includes('…'))).toEqual([]);
  await gridFrame.getByRole('button', { name: 'More for Agreement between readers' }).click();
  const [gridCsv] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download data (CSV)', exact: true }).click()]);
  const gridLines = readFileSync(await gridCsv.path(), 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  // The diagonal has no value: an empty field, not a dash.
  expect(gridLines.filter((l) => l.startsWith('Reader 1,Reader 1,'))).toEqual(['Reader 1,Reader 1,']);
  expect(gridLines.join('\n')).not.toContain('–');
  await gridFrame.getByRole('button', { name: 'More for Agreement between readers' }).click();
  await page.getByRole('menuitem', { name: 'Show as table', exact: true }).click();
  const gridRows = await gridFrame
    .getByRole('region', { name: 'Agreement between readers, as a table' })
    .locator('tbody tr')
    .evaluateAll((trs) => trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent ?? '')));
  for (const p of pairs) {
    expect(gridRows).toContainEqual([p.a, p.b, shown3(p.value)]);
    expect(gridRows).toContainEqual([p.b, p.a, shown3(p.value)]);
  }
  // The file names are shown in the list of chosen readers only, never in this section.
  await expect(page.getByTestId('slice-agreement')).not.toContainText(/MRN|\.nii/);

  // Old results never stay on screen. A comparison that is cancelled:
  const perLabel = page.getByRole('table', { name: 'Agreement between readers per label' });
  await workerBody('self.onmessage = () => {};');
  await readers.getByRole('button', { name: 'Compare readers' }).click();
  await expect(toggle).toHaveCount(0);
  await expect(perLabel).toHaveCount(0);
  await readers.getByRole('button', { name: 'Cancel' }).click();
  await expect(readers.getByRole('status').filter({ hasText: 'Cancelled' })).toBeVisible();
  await expect(empty).toHaveText('Agreement by slice: Compare readers to see it.');
  await expect(perLabel).toHaveCount(0);
  await workerBody(null);
  // A comparison whose worker fails:
  await compare();
  await expect(toggle).toBeVisible();
  await workerBody("throw new Error('stopped for the test');");
  await readers.getByRole('button', { name: 'Compare readers' }).click();
  await expect(readers.getByText(/The worker stopped/)).toBeVisible({ timeout: 30_000 });
  await expect(empty).toHaveText('Agreement by slice: Compare readers to see it.');
  await expect(perLabel).toHaveCount(0);
  await workerBody(null);
  // Readers removed down to one:
  await compare();
  await expect(toggle).toBeVisible();
  await chosen.getByRole('button', { name: `Remove ${SENIOR}` }).click();
  await expect(empty).toHaveText('Agreement by slice: Compare readers to see it.');
  await expect(perLabel).toHaveCount(0);
  await chosen.getByRole('button', { name: 'Remove Reader 2' }).click();
  await expect(empty).toHaveText('Agreement by slice: Add masks from at least two readers to see where they differ.');

  // Pinned to the viewer: chart slice n is the viewer's position n; its instance number names the file slice.
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Review' }).click();
  const fileSliceAt = new Map<number, number>();
  for (const n of new Set([...shownSlices, Number(from), Number(to)])) {
    const overlay = await overlayAt(frame, n - 1);
    const m = overlay.match(/^I:(\d+) \((\d+)\/41\)$/);
    expect(m, overlay).not.toBeNull();
    expect(Number(m![2])).toBe(n);
    fileSliceAt.set(n, Number(m![1]) - 1);
  }
  // Every chart row is the row worked out for the file slice the viewer shows at that position, and every drawn file slice is there.
  for (const n of shownSlices) expect(expected.has(fileSliceAt.get(n)!), `chart slice ${n} is file slice ${fileSliceAt.get(n)}`).toBe(true);
  expect(got).toEqual(shownSlices.map((n) => rowText(expected.get(fileSliceAt.get(n)!)!, n)));
  expect(shownSlices.map((n) => fileSliceAt.get(n)).sort((a, b) => a! - b!)).toEqual([...expected.keys()]);
  csvRows.forEach((r, i) => expect(Number(r[2])).toBeCloseTo(expected.get(fileSliceAt.get(shownSlices[i]!)!)!.lowest, 12));
  // The lowest range is the stricter reader's six file slices, z 21 to 26: they are all under the mean, the others are not.
  const zs = [fileSliceAt.get(Number(from))!, fileSliceAt.get(Number(to))!].sort((a, b) => a - b);
  expect(zs).toEqual([21, 26]);
  expect(Math.abs(Number(to) - Number(from))).toBe(5);
  for (const z of [21, 22, 23, 24, 25, 26]) expect(expected.get(z)!.lowest).toBeLessThan(mean);
  for (const z of [16, 17, 18, 19, 20]) expect(expected.get(z)!.lowest).toBeGreaterThan(mean);
});
