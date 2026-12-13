import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { addModelInReview, example, ohifFrame, openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * Readers vs AI, step 2 > Reader masks: three readers' masks (synthetic NIfTI files on the
 * CT_AVM grid, written by the test) are compared, fused with STAPLE, used as
 * the reference for a model, and the Leaderboard sets the model against the
 * readers on the same case. File names never show up in the results or in
 * IndexedDB.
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

/** A uint8 label mask with CT_AVM's header (grid and orientation): a box of label 1. */
function readerMask(box: { x: [number, number]; y: [number, number]; z: [number, number] }): Buffer {
  const ct = gunzipSync(readFileSync('examples/CT_AVM.nii.gz'));
  const header = Buffer.from(ct.subarray(0, 352));
  const [nx, ny, nz] = [header.readInt16LE(42), header.readInt16LE(44), header.readInt16LE(46)];
  header.writeInt16LE(2, 70); // uint8
  header.writeInt16LE(8, 72);
  header.writeFloatLE(1, 112); // scl_slope
  header.writeFloatLE(0, 116); // scl_inter
  const data = Buffer.alloc(nx * ny * nz);
  for (let z = box.z[0]; z < box.z[1]; z++)
    for (let y = box.y[0]; y < box.y[1]; y++) for (let x = box.x[0]; x < box.x[1]; x++) data[x + nx * (y + ny * z)] = 1;
  return gzipSync(Buffer.concat([header, data]));
}

const FILES = [
  { name: 'MRN123456_smith.nii.gz', box: { x: [100, 150], y: [100, 150], z: [60, 90] } },
  { name: 'MRN123456_jones.nii.gz', box: { x: [103, 153], y: [100, 150], z: [60, 90] } },
  { name: 'MRN123456_lee.nii.gz', box: { x: [100, 148], y: [104, 150], z: [62, 90] } },
] as const;

test('readers are compared, fused with STAPLE and set against a model', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);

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
    FILES.map((f) => ({ name: f.name, mimeType: 'application/gzip', buffer: readerMask(f.box as never) })),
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
 * Agreement by slice (#132). Three readers' masks are cut from the real CT's
 * own voxels at different brightness cut-offs (raw value over 120, or over
 * 160, on the CT_AVM grid), so each reader is a plausible, explainable
 * outline of the bright vessels and bone:
 *   Reader 1: over 120 on file slices z 60 to 71;
 *   Reader 2: over 120 on z 61 to 65, over 160 on z 66 to 71 (stricter);
 *   Reader 3: over 120 on z 61 to 71.
 * So z 60 has one reader only, z 61 to 65 full agreement, z 66 to 71 partial
 * agreement, and every other slice nobody drew. Every number expected below
 * is worked out here from these masks with this file's own Dice, never read
 * from the app.
 *
 * The app numbers slices along its own grid for the series. Whether that
 * grid runs the same way as the file's z axis is the viewer's business (it
 * may change), so the expected rows are worked out for both directions and
 * the app must match one of them throughout.
 */
const CT = (() => {
  const raw = gunzipSync(readFileSync('examples/CT_AVM.nii.gz'));
  const header = Buffer.from(raw.subarray(0, 352));
  const dims = [header.readInt16LE(42), header.readInt16LE(44), header.readInt16LE(46)] as const;
  const offset = header.readFloatLE(108);
  return { header, dims, voxels: raw.subarray(offset, offset + dims[0] * dims[1] * dims[2]) };
})();

/** A reader's mask: label 1 where `cut(z)` gives a cut-off and the CT's raw value is over it. */
function thresholdMask(cut: (z: number) => number | null): Uint8Array {
  const [nx, ny, nz] = CT.dims;
  const out = new Uint8Array(nx * ny * nz);
  for (let z = 0; z < nz; z++) {
    const c = cut(z);
    if (c === null) continue;
    for (let i = z * nx * ny; i < (z + 1) * nx * ny; i++) if (CT.voxels[i]! > c) out[i] = 1;
  }
  return out;
}

function niftiOf(mask: Uint8Array): Buffer {
  const header = Buffer.from(CT.header);
  header.writeInt16LE(2, 70); // uint8
  header.writeInt16LE(8, 72);
  header.writeFloatLE(352, 108); // vox_offset
  header.writeFloatLE(1, 112); // scl_slope
  header.writeFloatLE(0, 116); // scl_inter
  return gzipSync(Buffer.concat([header, Buffer.from(mask)]));
}

const SLICE_READERS = [
  { name: 'MRN123456_a.nii.gz', label: 'Reader 1', mask: thresholdMask((z) => (z >= 60 && z < 72 ? 120 : null)) },
  { name: 'MRN123456_b.nii.gz', label: 'Reader 2', mask: thresholdMask((z) => (z >= 61 && z < 66 ? 120 : z >= 66 && z < 72 ? 160 : null)) },
  { name: 'MRN123456_c.nii.gz', label: 'Reader 3', mask: thresholdMask((z) => (z >= 61 && z < 72 ? 120 : null)) },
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
  slice: number; // from 1, as the app prints it
  drew: string[];
  lowest: number;
  pair: string;
  one: boolean;
}

/** The expected rows, by file slice z, with slice numbers for the app's grid running with z (`flip` false) or against it. */
function expectedSlices(flip: boolean): Expected[] {
  const [nx, ny, nz] = CT.dims;
  const plane = nx * ny;
  const rows: Expected[] = [];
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
    rows.push({ slice: (flip ? nz - 1 - z : z) + 1, drew, lowest, pair, one: drew.length === 1 });
  }
  return rows.sort((a, b) => a.slice - b.slice);
}

/** Whole-volume Dice of each pair (one label, so the mean over labels is this). */
function pairDice(): Array<{ a: string; b: string; value: number }> {
  const out = [];
  for (let i = 0; i < SLICE_READERS.length; i++)
    for (let j = i + 1; j < SLICE_READERS.length; j++)
      out.push({ a: SLICE_READERS[i]!.label, b: SLICE_READERS[j]!.label, value: dice(SLICE_READERS[i]!.mask, SLICE_READERS[j]!.mask, 0, CT.voxels.length)! });
  return out;
}

/** How the chart's table view prints a number: at most 3 decimals, trailing zeros dropped. */
const shown3 = (v: number) => String(Number(v.toFixed(3)));

test('agreement by slice: which slices the readers differ on, and the reader-pair grid', async ({ page }) => {
  test.setTimeout(240_000);
  const z = expectedSlices(false);
  // The masks are what the comment above says they are.
  expect(z.map((r) => r.slice - 1)).toEqual([60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71]);
  expect(z.filter((r) => r.one).map((r) => r.slice - 1)).toEqual([60]);
  expect(z.filter((r) => !r.one && r.lowest === 1).map((r) => r.slice - 1)).toEqual([61, 62, 63, 64, 65]);
  expect(z.filter((r) => r.lowest > 0 && r.lowest < 1)).toHaveLength(6);
  const pairs = pairDice();
  const mean = pairs.reduce((s, p) => s + p.value, 0) / pairs.length;

  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);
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
  await expect(page.getByRole('button', { name: /^Agreement by slice/ })).toHaveCount(0);
  await readers.locator('input[type=file]').setInputFiles(SLICE_READERS.slice(1).map(file));
  await expect(chosen.getByRole('listitem')).toHaveCount(3, { timeout: 60_000 });

  await readers.getByRole('button', { name: 'Compare readers' }).click();
  await expect(readers.getByRole('status').filter({ hasText: 'mean pairwise Dice' })).toContainText('3 readers', { timeout: 60_000 });

  // Closed by default; the row names the slices with the lowest agreement.
  const toggle = page.getByRole('button', { name: /^Agreement by slice/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // The table view: one row per drawn slice. Which direction the app's slice numbers run is read off once, then held to.
  const stripFrame = page.getByTestId('chart-frame').filter({ has: page.getByRole('heading', { name: 'Lowest Dice by slice' }) });
  await stripFrame.getByRole('button', { name: 'More for Lowest Dice by slice' }).click();
  await page.getByRole('menuitem', { name: 'Show as table', exact: true }).click();
  const table = stripFrame.getByRole('region', { name: 'Lowest Dice by slice, as a table' });
  await expect(table.locator('tbody tr')).toHaveCount(z.length);
  const got = await table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent ?? '')));
  const asRows = (rows: Expected[]) => rows.map((r) => [String(r.slice), r.drew.join(', '), shown3(r.lowest), r.pair, r.one ? 'one reader only' : '']);
  const flipped = got[0]![0] !== String(z[0]!.slice);
  const want = expectedSlices(flipped);
  expect(got).toEqual(asRows(want));

  // The lowest run: the worst slice drawn by two or more readers, widened while its neighbours stay under the whole-volume mean.
  const scored = want.filter((r) => !r.one);
  const worst = scored.reduce((w, r) => (r.lowest < w.lowest ? r : w));
  expect(worst.lowest).toBeLessThan(mean);
  let [from, to] = [worst.slice, worst.slice];
  const at = (s: number) => scored.find((r) => r.slice === s);
  while (at(from - 1) && at(from - 1)!.lowest < mean) from--;
  while (at(to + 1) && at(to + 1)!.lowest < mean) to++;
  // That is the stricter reader's six slices.
  expect(to - from).toBe(5);
  await expect(toggle).toContainText(`lowest on slices ${from} to ${to}`);

  // The CSV through the chart frame: the same rows, every number in full, no file name.
  await stripFrame.getByRole('button', { name: 'More for Lowest Dice by slice' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download data (CSV)', exact: true }).click()]);
  expect(dl.suggestedFilename()).toBe('reader-agreement-by-slice.csv');
  const csv = readFileSync(await dl.path(), 'utf8').replace(/^\uFEFF/, '');
  expect(csv).not.toMatch(/MRN|\.nii/);
  const lines = csv.trim().split(/\r?\n/);
  expect(lines[0]).toBe('Slice,Readers who drew,Lowest Dice,Pair,Note');
  const csvRows = lines.slice(1).map((l) => [...l.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1]!.replace(/^"|"$/g, '')).slice(0, 5));
  expect(csvRows.map((r) => [r[0], r[1], r[3], r[4]])).toEqual(want.map((r) => [String(r.slice), r.drew.join(', '), r.pair, r.one ? 'one reader only' : '']));
  csvRows.forEach((r, i) => expect(Number(r[2])).toBeCloseTo(want[i]!.lowest, 12));

  // Back to the chart: one bar per drawn slice, the one-reader slice a dot with its words.
  await stripFrame.getByRole('button', { name: 'More for Lowest Dice by slice' }).click();
  await page.getByRole('menuitem', { name: 'Show as chart', exact: true }).click();
  const strip = stripFrame.locator('svg[data-chart]').first();
  await expect(strip.locator('[data-kind="solid"]')).toHaveCount(want.filter((r) => !r.one).length);
  const dot = strip.locator('[data-kind="dot"]');
  await expect(dot).toHaveCount(1);
  await dot.focus();
  await expect(stripFrame.getByTestId('chart-tip')).toContainText('one reader only');
  await expect(stripFrame.getByTestId('chart-tip')).toContainText(`Slice ${want.find((r) => r.one)!.slice}`);
  await expect(stripFrame.locator('[data-chart-key] text')).toContainText(['Lowest Dice', 'One reader only']);
  await expect(stripFrame).toContainText("along the series grid's slice axis (axial)");

  // The pair grid prints each pair's whole-volume Dice (pairMacro over the one label) in its cells.
  const gridFrame = page.getByTestId('chart-frame').filter({ has: page.getByRole('heading', { name: 'Agreement between readers' }) });
  const cellTexts = await gridFrame.locator('svg[data-chart] text').allTextContents();
  for (const p of pairs) expect(cellTexts.filter((t) => t === p.value.toFixed(2)).length).toBeGreaterThanOrEqual(2);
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
});
