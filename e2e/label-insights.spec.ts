import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { BANDS, NARROW_BANDS, readChestCt, slabCounts, type Band } from './real-label-volumes';

/**
 * "Labels in this set" (#134) on a comparison's Subgroups tab, under More
 * analysis. The results the main tests read are measured on a real CT
 * (examples/real/chest_ct.nii.gz, see e2e/real-label-volumes.ts): 13 slabs of
 * 3 axial slices are 13 cases, each label is a Hounsfield band, and two
 * "models" draw the bands moved by ±30 HU. Every expected figure is worked
 * out here from those voxel counts, never read back from the app.
 *
 * The bundled example results (e2e/comparison-page.spec.ts's comparison) are
 * scores only, made up and without volumes: the section shows their one label
 * and says the volumes are not stored.
 *
 * Conventions checked here (corrected after the review of PR 181): the count
 * is of the cases with a stored volume; the 10th to 90th percentile needs 10
 * cases with the label; an outlier is beyond Tukey's fences and also outside
 * half to twice the label's median.
 */

const PROFILE = 'local-default';
const SET = 'chest-ct-slabs';
const LIST_ID = 'll-e2e-bands';
const SLICES = 3;
const MODELS = [
  { name: 'Band model A', shift: 30 },
  { name: 'Band model B', shift: -30 },
];

const ct = readChestCt();

interface Seeded {
  records: object[];
  /** Per label value: per case id, reference and each model's volume in mL. */
  ref: Map<number, Map<string, number>>;
  pred: Map<string, Map<number, Map<string, number>>>;
  cases: string[];
}

function seed(bands: Band[]): Seeded {
  const caseId = (i: number) => `slab${String(i + 1).padStart(2, '0')}`;
  const ref = new Map<number, Map<string, number>>();
  const pred = new Map<string, Map<number, Map<string, number>>>();
  const records: object[] = [];
  let cases: string[] = [];
  for (const m of MODELS) {
    const slabs = slabCounts(ct, bands, SLICES, m.shift);
    cases = slabs.map((_, i) => caseId(i));
    const mine = new Map<number, Map<string, number>>();
    pred.set(m.name, mine);
    slabs.forEach((counts, i) => {
      const id = caseId(i);
      for (const c of counts) {
        if (!ref.has(c.label)) ref.set(c.label, new Map());
        ref.get(c.label)!.set(id, c.refVoxels * ct.voxelMl);
        if (!mine.has(c.label)) mine.set(c.label, new Map());
        mine.get(c.label)!.set(id, c.predVoxels * ct.voxelMl);
      }
      records.push({
        schema: 'tamias.benchmark.v1',
        id: `real-${bands.length}-${m.name}-${id}`,
        profileId: PROFILE,
        datasetName: SET,
        importId: `e2e-real-${bands.length}`,
        task: 'segmentation',
        labelListId: LIST_ID,
        model: { name: m.name, version: '1', sha256: '' },
        // The pseudonymous case key, as lib/agreement/case-key.ts makes it (HMAC under a profile salt).
        case: {
          caseId: id,
          imageName: 'chest_ct.nii.gz',
          caseKey: createHmac('sha256', 'e2e-salt').update(`case\u0000${id}`).digest('hex'),
        },
        runtime: { provider: 'wasm', inferMs: 10, totalMs: 10 },
        segmentation: counts.map((c) => {
          const fp = c.predVoxels - c.tp;
          const fn = c.refVoxels - c.tp;
          const sum = c.refVoxels + c.predVoxels;
          const dice = sum === 0 ? 1 : (2 * c.tp) / sum;
          return {
            label: c.label,
            dice,
            iou: sum === 0 ? 1 : c.tp / (c.tp + fp + fn),
            precision: c.predVoxels ? c.tp / c.predVoxels : 1,
            recall: c.refVoxels ? c.tp / c.refVoxels : 1,
            f1: dice,
            tp: c.tp,
            fp,
            fn,
            refVoxels: c.refVoxels,
            predVoxels: c.predVoxels,
            refVolumeMl: c.refVoxels * ct.voxelMl,
            predVolumeMl: c.predVoxels * ct.voxelMl,
            volumeDiffMl: (c.predVoxels - c.refVoxels) * ct.voxelMl,
            volumetricSimilarity: sum === 0 ? 1 : 1 - Math.abs(fn - fp) / (2 * c.tp + fp + fn),
            hd95Mm: NaN,
            assdMm: NaN,
          };
        }),
        createdAt: '2026-12-13T12:00:00Z',
        appVersion: 'e2e',
      });
    });
  }
  return { records, ref, pred, cases };
}

/* Statistics, worked out here on their own. */
function q7(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  const h = (s.length - 1) * p;
  const lo = Math.floor(h);
  return s[lo]! + (h - lo) * ((s[Math.min(s.length - 1, lo + 1)] ?? s[lo]!) - s[lo]!);
}
function stats(byCase: Map<string, number>) {
  const present = [...byCase].filter(([, v]) => v > 0);
  const vs = present.map(([, v]) => v);
  const [a, b] = [q7(vs, 0.25), q7(vs, 0.75)];
  const median = q7(vs, 0.5);
  const outliers =
    vs.length >= 4
      ? present
          .filter(([, v]) => v < a - 1.5 * (b - a) || v > b + 1.5 * (b - a))
          .filter(([, v]) => v < median / 2 || v > median * 2)
          .map(([id]) => id)
      : [];
  const spread = vs.length >= 10;
  return {
    present: vs.length,
    median,
    min: Math.min(...vs),
    max: Math.max(...vs),
    p10: spread ? q7(vs, 0.1) : NaN,
    p90: spread ? q7(vs, 0.9) : NaN,
    outliers,
  };
}
/** A number as the CSV writes it: whole, or to `digits` significant figures. */
const csvNum = (v: number, digits = 6) => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(digits))));
/** mL as the section writes it: 3 significant figures, whole numbers from 100. */
const ml = (v: number) => (v >= 100 ? v.toFixed(0) : v.toPrecision(3));

async function store(page: Page, data: Seeded, bands: Band[]) {
  await page.goto('/#/evaluate');
  await page.evaluate(
    async ({ records, list, listKey }) => {
      localStorage.setItem(listKey, JSON.stringify(list));
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('tamias-benchmarks', { create: true });
      const file = await dir.getFileHandle('runs__u_local-default.ndjson', { create: true });
      const w = await file.createWritable();
      await w.write(records.map((r) => JSON.stringify(r)).join('\n'));
      await w.close();
    },
    {
      records: data.records,
      listKey: `tamias.labellists.v1__u_${PROFILE}`,
      list: {
        schema: 'tamias.labellists.v1',
        activeId: null,
        annotationId: null,
        lists: [
          {
            id: LIST_ID,
            schema: {
              schema: 'tamias.labelschema.v1',
              name: 'CT bands',
              version: '1',
              labels: bands.map((b, i) => ({
                value: b.value,
                name: b.name,
                color: `#${(0x224488 + i * 0x101010).toString(16).slice(-6)}`,
              })),
            },
            order: bands.map((b) => b.value),
            addedAt: '2026-12-13T12:00:00Z',
            updatedAt: '2026-12-13T12:00:00Z',
          },
        ],
      },
    }
  );
  await page.reload();
}

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

/** Compare the two band models on the stored set, then open Subgroups › More analysis › Labels in this set. */
async function openSection(page: Page): Promise<Locator> {
  // The stored results, as a person saves them from the empty Comparisons page.
  await page.getByRole('button', { name: 'Save them as a comparison' }).click();
  const results = setup(page).getByRole('combobox', { name: 'Results to compare' });
  const option = results.locator('option', { hasText: SET });
  await expect(option).toHaveCount(1);
  await results.selectOption({ label: (await option.textContent())!.trim() });
  await setup(page)
    .getByRole('button', { name: /^Next: choose the models/ })
    .click();
  for (const m of MODELS)
    await setup(page)
      .getByRole('checkbox', { name: new RegExp(`^${m.name}`) })
      .check();
  await setup(page)
    .getByRole('button', { name: /^Next: review and run/ })
    .click();
  await setup(page)
    .getByRole('button', { name: /^Run comparison/ })
    .click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  return openFromSummary(page);
}

/**
 * Open a collapsible section and wait for it to finish opening. While it
 * grows, what is below its top is clipped: Playwright scrolls the clipped box
 * to reach a control there, the growing box scrolls back, and a click pressed
 * on the control is released somewhere else and lost.
 */
async function openFully(page: Page, trigger: Locator) {
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page
    .locator(`[id="${await trigger.getAttribute('aria-controls')}"]`)
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}

async function openFromSummary(page: Page): Promise<Locator> {
  await page
    .getByRole('tablist', { name: 'Comparison' })
    .getByRole('tab', { name: /^Subgroups/ })
    .click();
  await openFully(page, page.getByRole('button', { name: 'More analysis' }));
  const section = page.getByTestId('label-insights-comparison');
  await expect(section).toBeVisible();
  return section;
}

async function csvOf(page: Page, menu: Locator): Promise<{ name: string; lines: string[] }> {
  await menu.click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: 'Download data (CSV)' }).click(),
  ]);
  const text = readFileSync((await download.path())!, 'utf8').replace(/^\uFEFF/, '');
  return { name: download.suggestedFilename(), lines: text.trim().split(/\r?\n/) };
}

test("real CT volumes: one row per label, outliers named and ringed, a model's own volumes, tables and CSV", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const data = seed(BANDS);
  await store(page, data, BANDS);
  const section = await openSection(page);

  // Closed, with its one line: worked out from the voxel counts.
  const all = BANDS.map((b) => ({ band: b, ...stats(data.ref.get(b.value)!) }));
  const least = all.filter((s) => s.present > 0).reduce((a, b) => (b.present < a.present ? b : a));
  const outlierCases = new Set(all.flatMap((s) => s.outliers));
  expect(outlierCases.size).toBeGreaterThan(0);
  await expect(section.getByTestId('label-insights-summary')).toHaveText(
    `${BANDS.length} labels; ${least.band.name} is in ${least.present} of ${data.cases.length} cases; ${outlierCases.size} outlier case${outlierCases.size === 1 ? '' : 's'}`
  );
  await expect(section.getByRole('table', { name: 'Labels in this set' })).toHaveCount(0);
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));

  // One row per label, two models on each case counted once (13 cases, not 26).
  const table = section.getByRole('table', { name: 'Labels in this set' });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(BANDS.length);
  // Dense is in fewer than 10 cases: no 10th to 90th percentile for it.
  expect(all.find((s) => s.band.name === 'Dense')!.present).toBeLessThan(10);
  for (const [i, s] of all.entries()) {
    const row = rows.nth(i);
    await expect(row.getByRole('cell').nth(0)).toHaveText(s.band.name);
    await expect(row.getByRole('cell').nth(1)).toHaveText(
      `${s.present} of ${data.cases.length} (${Math.round((s.present / data.cases.length) * 100)}%)`
    );
    await expect(row.getByRole('cell').nth(2)).toHaveText(String(s.outliers.length));
    await expect(row.getByRole('cell').nth(3)).toHaveText(`${ml(s.median)} mL`);
    await expect(row.getByRole('cell').nth(4)).toHaveText(
      Number.isFinite(s.p10) ? `${ml(s.p10)} to ${ml(s.p90)} mL` : '–'
    );
  }

  // Outliers: named in text, with the rule, and one hollow ring each in the strip.
  const text = section.getByTestId('label-outliers');
  await expect(text).toContainText(
    'Outside 1.5 × IQR of the label’s volumes and outside half to twice its median:'
  );
  for (const s of all) for (const id of s.outliers) await expect(text).toContainText(id);
  const strip = section.getByRole('region', { name: 'Size by label' });
  const totalOutliers = all.reduce((n, s) => n + s.outliers.length, 0);
  await expect(strip.locator('[data-kind="ring"]')).toHaveCount(totalOutliers);
  await expect(strip.locator('[data-kind="dot"]')).toHaveCount(
    all.reduce((n, s) => n + s.present, 0) - totalOutliers
  );

  // Co-occurrence grid: the diagonal prints each label's case count.
  const grid = section.getByRole('region', { name: 'Labels that occur together' });
  await expect(grid.locator('svg[data-chart]')).toBeVisible();

  // Each view: a table and a CSV whose name carries no case or file name.
  const summaryCsv = await csvOf(
    page,
    section.getByRole('button', { name: 'More for Each label' })
  );
  expect(summaryCsv.name).toBe('labels-in-this-set.csv');
  expect(summaryCsv.lines).toHaveLength(BANDS.length + 1);
  expect(summaryCsv.lines[0]).toBe(
    'Label,Unit,Cases with results,Cases with no volume,Cases with a volume,Cases with the label,Share,Cases with the label but no mL,Median,10th percentile,90th percentile,Smallest,Largest,Outliers (outside 1.5 × IQR of the label’s volumes and outside half to twice its median)'
  );
  const n = data.cases.length;
  {
    const d = all.find((s) => s.band.name === 'Dense')!;
    expect(summaryCsv.lines[BANDS.findIndex((b) => b.name === 'Dense') + 1]).toBe(
      `Dense,mL,${n},0,${n},${d.present},${csvNum(d.present / n, 4)},0,${csvNum(d.median)},,,${csvNum(d.min)},${csvNum(d.max)},${d.outliers.join(' ')}`
    );
  }
  const stripCsv = await csvOf(page, strip.getByRole('button', { name: 'More for Size by label' }));
  expect(stripCsv.name).toBe('label-sizes-ml.csv');
  expect(stripCsv.lines).toHaveLength(all.reduce((n, s) => n + s.present, 0) + 1);
  const gridCsv = await csvOf(
    page,
    grid.getByRole('button', { name: 'More for Labels that occur together' })
  );
  expect(gridCsv.name).toBe('labels-together.csv');
  expect(gridCsv.lines).toHaveLength(BANDS.length * BANDS.length + 1);
  for (const name of [summaryCsv.name, stripCsv.name, gridCsv.name])
    expect(name).not.toMatch(/slab|chest|ct\.nii/);
  for (const [frame, label] of [
    [strip, 'Size by label'],
    [grid, 'Labels that occur together'],
  ] as const) {
    await frame.getByRole('button', { name: `More for ${label}` }).click();
    await page.getByRole('menuitem', { name: 'Show as table' }).click();
    await expect(frame.getByRole('region', { name: `${label}, as a table` })).toBeVisible();
  }
  // Diagonal = present count, as a row of the grid's table.
  const dense = all.find((s) => s.band.name === 'Dense')!;
  await expect(
    grid.getByRole('row', { name: `Dense Dense ${dense.present} ${dense.present} 1` })
  ).toHaveCount(1);
  // Off the diagonal, row-conditional: of Bone's cases, the share that also have Dense.
  const has = (name: string) =>
    new Set([...data.ref.get(BANDS.find((b) => b.name === name)!.value)!].filter(([, v]) => v > 0).map(([id]) => id));
  const [bone, dn] = [has('Bone'), has('Dense')];
  const both = [...bone].filter((id) => dn.has(id)).length;
  expect(both).toBeGreaterThan(0);
  expect(bone.size).toBeGreaterThan(both);
  await expect(
    grid.getByRole('row', {
      name: `Bone Dense ${bone.size} ${both} ${String(Number((both / bone.size).toFixed(3)))}`,
      exact: true,
    })
  ).toHaveCount(1);

  // A model's predicted volumes replace the reference's.
  await section
    .getByRole('combobox', { name: 'Volumes from' })
    .selectOption({ label: 'Band model A' });
  const a = BANDS.map((b) => ({ band: b, ...stats(data.pred.get('Band model A')!.get(b.value)!) }));
  expect(a.map((s) => ml(s.median))).not.toEqual(all.map((s) => ml(s.median)));
  for (const [i, s] of a.entries()) {
    await expect(rows.nth(i).getByRole('cell').nth(3)).toHaveText(
      s.present ? `${ml(s.median)} mL` : '–'
    );
  }
  await expect(section).toContainText('Volumes from Band model A’s predictions.');

  // Nothing about this section is kept.
  const keys = await page.evaluate(() =>
    Object.keys(localStorage).filter((k) => /label-?insight|labels-in/i.test(k))
  );
  expect(keys).toEqual([]);
  expect(errors).toEqual([]);
});

test('more than 12 labels: the ranked pairs replace the grid', async ({ page }) => {
  const data = seed(NARROW_BANDS);
  await store(page, data, NARROW_BANDS);
  const section = await openSection(page);
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));
  await expect(
    section.getByRole('table', { name: 'Labels in this set' }).locator('tbody tr')
  ).toHaveCount(13);
  const frame = section.getByRole('region', { name: 'Labels that occur together' });
  await expect(frame.getByTestId('label-pairs')).toBeVisible();
  await expect(frame).toContainText('13 labels are too many for a grid');
  const csv = await csvOf(
    page,
    frame.getByRole('button', { name: 'More for Labels that occur together' })
  );
  expect(csv.name).toBe('label-pairs.csv');
  // Every ordered pair of two labels that are each in some case: present × (present − 1).
  const inSome = NARROW_BANDS.filter((b) => [...data.ref.get(b.value)!.values()].some((v) => v > 0));
  const somewhere = inSome.length;
  expect(somewhere).toBeLessThan(13);
  expect(csv.lines).toHaveLength(somewhere * (somewhere - 1) + 1);
  // The first ranked pair, worked out here: share of the first label's cases, then the larger count, then label order.
  const sets = inSome.map(
    (b) => new Set([...data.ref.get(b.value)!].filter(([, v]) => v > 0).map(([id]) => id))
  );
  const pairs = inSome.flatMap((a, i) =>
    inSome.flatMap((b, j) => {
      if (i === j) return [];
      const together = [...sets[i]!].filter((id) => sets[j]!.has(id)).length;
      return [{ from: a.name, to: b.name, of: sets[i]!.size, both: together, i, j }];
    })
  );
  pairs.sort((x, y) => y.both / y.of - x.both / x.of || y.of - x.of || x.i - y.i || x.j - y.j);
  const top = pairs[0]!;
  expect(csv.lines[1]).toBe(`1,${top.from},${top.to},${top.of},${top.both},${csvNum(top.both / top.of, 4)}`);
  // A label in no case is a row with 0 of 13.
  const rows = section.getByRole('table', { name: 'Labels in this set' }).locator('tbody tr');
  await expect(rows.filter({ hasText: '0 of 13 (0%)' })).toHaveCount(13 - somewhere);
});

test('the bundled example results: one row per label, with no volumes stored', async ({ page }) => {
  await page.goto('/#/evaluate/new/review?example=segmentation');
  await setup(page)
    .getByRole('button', { name: /^Run comparison/ })
    .click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const section = await openFromSummary(page);
  await expect(section.getByTestId('label-insights-summary')).toHaveText(
    '1 label; no volumes stored'
  );
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));
  const rows = section.getByRole('table', { name: 'Labels in this set' }).locator('tbody tr');
  await expect(rows).toHaveCount(1);
  // Corrected convention: a case with no stored volume is left out of the count, so no "0 of 24".
  await expect(rows.first().getByRole('cell').nth(1)).toHaveText('–');
  await expect(section).toContainText(
    'None of the 24 cases has a stored volume (imported scores carry none), so there are no label counts or sizes.'
  );
  await expect(section.getByRole('region', { name: 'Size by label' })).toHaveCount(0);
});

test('results with no segmentation show the empty state', async ({ page }) => {
  await page.goto('/#/evaluate');
  await page.evaluate(async () => {
    const record = {
      schema: 'tamias.benchmark.v1',
      id: 'cls-only',
      profileId: 'local-default',
      datasetName: 'cls.csv',
      task: 'classification',
      model: { name: 'Classifier', version: '1', sha256: '' },
      case: { caseId: 'set', imageName: 'set' },
      runtime: { provider: 'wasm', inferMs: 10, totalMs: 10 },
      classification: { auroc: 0.8, auprc: 0.8, brier: 0.2, ece: 0.1, n: 10, positives: 5 },
      createdAt: '2026-12-13T12:00:00Z',
      appVersion: 'e2e',
    };
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('tamias-benchmarks', { create: true });
    const file = await dir.getFileHandle('runs__u_local-default.ndjson', { create: true });
    const w = await file.createWritable();
    await w.write(JSON.stringify(record));
    await w.close();
  });
  await page.goto('/#/evaluate/analysis');
  await page.reload();
  const section = page.getByTestId('label-insights-analysis');
  await expect(section.getByTestId('label-insights-summary')).toHaveText('No segmentation results');
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));
  await expect(section).toContainText(
    'These results have no segmentation scores. Label statistics need per-label volumes.'
  );
});

test('a label with no mL is drawn in voxels and says sizes may not compare', async ({ page }) => {
  // The real voxel counts, with Bone's mL left out (as results from a file without the voxel size).
  const data = seed(BANDS);
  for (const r of data.records as Array<{ segmentation: Array<Record<string, unknown>> }>)
    for (const s of r.segmentation)
      if (s.label === 5) {
        delete s.refVolumeMl;
        delete s.predVolumeMl;
      }
  await store(page, data, BANDS);
  const section = await openSection(page);
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));
  const bone = [...data.ref.get(5)!.values()].map((v) => Math.round(v / ct.voxelMl));
  const median = q7(bone, 0.5);
  const row = section.getByRole('table', { name: 'Labels in this set' }).locator('tbody tr').nth(4);
  await expect(row.getByRole('cell').nth(0)).toHaveText('Bone');
  await expect(row.getByRole('cell').nth(3)).toHaveText(`${Math.round(median).toLocaleString('en-US')} voxels`);
  await expect(section).toContainText(
    'Bone is in voxels: no case has a volume in mL. Voxel sizes may differ between cases; sizes are not comparable across cases with different spacing.'
  );
  await expect(section.getByRole('region', { name: 'Size by label, voxels' })).toBeVisible();
  await expect(section.getByRole('region', { name: 'Size by label, mL' })).toBeVisible();
});

test('Analysis first, then a comparison: two sections, each its own, only the one on screen works', async ({ page }) => {
  const data = seed(BANDS);
  await store(page, data, BANDS);
  await page.goto('/#/evaluate/analysis');
  await page.reload();
  const analysis = page.getByTestId('label-insights-analysis');
  // Pooled over every result set: the reference of the 13 slabs.
  await expect(analysis.getByTestId('label-insights-summary')).toContainText(`${BANDS.length} labels;`);
  await openFully(page, analysis.getByRole('button', { name: /^Labels in this set/ }));
  await expect(analysis).toContainText('pooled over every result set on this page (labels matched by name)');
  await page.goto('/#/evaluate');
  const section = await openSection(page);
  await expect(page.getByTestId('label-insights-comparison')).toHaveCount(1);
  await expect(section.getByTestId('label-insights-summary')).toContainText(`${BANDS.length} labels;`);
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));
  await expect(section.getByRole('table', { name: 'Labels in this set' })).toBeVisible();
  await expect(section).not.toContainText('pooled over');
  // Only the comparison's section is visible; a hidden Analysis page, if still mounted, has no second visible copy.
  await expect(page.locator('[data-testid^="label-insights-"][data-state]:visible')).toHaveCount(1);
});

test('the summary table says when it scrolls sideways, and the outliers column is in view', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  const data = seed(BANDS);
  await store(page, data, BANDS);
  const section = await openSection(page);
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));
  const region = section.getByRole('region', { name: 'Each label, table' });
  // At 768 px the table's box is narrower than the table: the hint says it scrolls.
  const wide = await region.evaluate((el) =>
    [el, el.firstElementChild!].some((b) => b.scrollWidth > b.clientWidth + 1)
  );
  expect(wide).toBe(true);
  await expect(section.getByTestId('label-table-scrolls')).toBeVisible();
  const head = section.getByRole('table', { name: 'Labels in this set' }).getByRole('columnheader', { name: 'Outliers' });
  const [box, cell] = [await region.boundingBox(), await head.boundingBox()];
  expect(cell!.x + cell!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
});

test('Labels in this set opens on the first click, even when More analysis is still opening on a slow machine', async ({
  page,
}) => {
  // A slow machine, made certain: More analysis takes 1.2 s to open, and the
  // frames move on between pressing and releasing the mouse (as they do when
  // CI is busy). A click aimed while the section is still opening lands on a
  // spot that has moved by the time the button is released, and is lost.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  await page.addInitScript(() => {
    document.addEventListener('pointerdown', () => document.getAnimations().forEach((a) => a.finish()), true);
  });
  const data = seed(BANDS);
  await store(page, data, BANDS);
  const section = await openSection(page);
  await openFully(page, section.getByRole('button', { name: /^Labels in this set/ }));
  await expect(section.getByRole('table', { name: 'Labels in this set' }).locator('tbody tr')).toHaveCount(BANDS.length);
});
