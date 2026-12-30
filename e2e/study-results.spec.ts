import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

/*
 * Evaluate › Product evaluation, the results page (#258 slice S3).
 *
 * Radiology: D1's fixtures (e2e/fixtures/study-import: 24 pseudonymous CT
 * exams of 18 patients, two products), imported, planned, locked and opened
 * through the page. Pathology: D2's fixtures (tests/fixtures/pathology-eval:
 * nine made-up slides over real public images), as a locked study in the
 * profile's store, its files loaded again on the results page.
 *
 * What the screen must show is pinned in e2e/fixtures/study-results by
 * tests/results-page.test.ts, which runs the results engine on the same files
 * with the same salt and plan: the numbers on screen are the engine's output.
 * The radiology plan declares the pre-specified subgroup (#258 S4): site-b
 * against site-a, sensitivity, a 10-point margin, at least 4 per group; and
 * the site case-mix standardisation (#258 S5): specificity over care setting,
 * to the pooled case mix, site-a minus site-b with the Mantel-Haenszel
 * cross-check; and two declared prevalences (#288 E10), 2% and 8%, at which
 * PPV and NPV are given beside the study's own.
 */
const D1 = 'e2e/fixtures/study-import';
const D2 = 'tests/fixtures/pathology-eval';
const file = (dir: string, name: string, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(`${dir}/${name}`) });
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const REASON = 'The protocol names 0.40 as the operating point, not 0.50.';
/** Scores in the product files: none of them may be on screen before the lock. */
const SCORES = ['0.797', '0.426', '0.12', '0.01'];

type Pinned = {
  verdict: { kind: string; headline: string; detail: string | null };
  subgroup: { heading: string; verdict: { kind: string; headline: string; detail: string | null; note: string | null }; rule: string[] } | null;
  caseMix: { heading: string; caution: string; plan: string[]; notes: string[][] } | null;
  predictive?: { id: string; heading: string; studyNote: string; declaredHeading: string; declaredNote: string; sources: string[] }[];
  measures: Record<string, { label: string; value: string; interval: string; other: string | null; n: string }>;
};
const RADIOLOGY = JSON.parse(readFileSync('e2e/fixtures/study-results/radiology.json', 'utf8')) as Pinned;
const PATHOLOGY = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology.json', 'utf8')) as Pinned;
const PATHOLOGY_STUDY = JSON.parse(readFileSync('e2e/fixtures/study-results/pathology-study.json', 'utf8')) as { salt: string; study: unknown };

/** Give the active profile the salt the pinned results were made with. */
async function useSalt(page: Page) {
  await page.goto('/#/evaluate/study');
  await expect(page.getByTestId('study-cases').or(page.getByTestId('plan-versions'))).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  expect(profile).toBeTruthy();
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, SALT] as const);
  return profile!;
}

async function expectNoResults(page: Page) {
  await expect(page.locator('[data-result]')).toHaveCount(0);
  const text = await page.locator('main[data-view="evaluate"]').innerText();
  for (const s of [...SCORES, '%']) expect(text, s).not.toContain(s);
}

/** Every pinned number of one version, part by part, and its verdict. */
async function expectPinned(version: Locator, pinned: Pinned) {
  await expect(version.getByTestId('verdict-headline')).toHaveText(pinned.verdict.headline);
  const sg = version.locator('[data-result="subgroup"]');
  if (pinned.subgroup === null) await expect(sg).toHaveCount(0);
  else {
    await expect(sg.getByRole('heading', { level: 4 })).toHaveText(pinned.subgroup.heading);
    await expect(sg.locator('[data-result="subgroup-verdict"]')).toHaveAttribute('data-verdict', pinned.subgroup.verdict.kind);
    await expect(sg.getByTestId('subgroup-verdict-headline')).toHaveText(pinned.subgroup.verdict.headline);
    if (pinned.subgroup.verdict.detail) await expect(sg.locator('[data-result="subgroup-verdict"]')).toContainText(pinned.subgroup.verdict.detail);
    for (const line of pinned.subgroup.rule) await expect(sg.locator('[data-result="subgroup-rule"]')).toContainText(line);
  }
  const cm = version.locator('[data-result="casemix"]');
  if (pinned.caseMix === null) await expect(cm).toHaveCount(0);
  else {
    await expect(cm.getByRole('heading', { level: 4 })).toHaveText(pinned.caseMix.heading);
    await expect(cm.locator('[data-result="casemix-caution"]')).toHaveText(pinned.caseMix.caution);
    for (const line of pinned.caseMix.plan) await expect(cm.locator('[data-result="casemix-plan"]')).toContainText(line);
    // The stratum rows come before the standardised values (medical review P6).
    const ids = await cm.locator('[data-result="analysis"]').first().locator('[data-measure]').evaluateAll((els) => els.map((e) => e.getAttribute('data-measure')!));
    expect(ids.findIndex((x) => x.includes(':standardised'))).toBeGreaterThan(ids.findLastIndex((x) => x.includes(':stratum:')));
    const notes = cm.locator('[data-result="casemix-notes"]');
    await expect(notes).toHaveCount(pinned.caseMix.notes.filter((n) => n.length > 0).length);
    for (const n of pinned.caseMix.notes.flat()) await expect(cm).toContainText(n);
  }
  // PPV and NPV at the plan's declared prevalences (#288 E10): under the study's own, labelled secondary, said to come from the plan.
  const pv = version.locator('[data-result="predictive"]');
  await expect(pv).toHaveCount(pinned.predictive?.length ?? 0);
  for (const p of pinned.predictive ?? []) {
    const block = version.locator(`[data-predictive="${p.id}"]`);
    await expect(block.getByRole('heading', { name: p.heading, exact: true })).toBeVisible();
    await expect(block.locator('[data-result="predictive-study-note"]')).toHaveText(p.studyNote);
    const declared = block.locator('[data-result="predictive-declared"]');
    await expect(declared).toHaveAttribute('data-role', 'secondary');
    await expect(declared.getByRole('heading', { name: p.declaredHeading })).toBeVisible();
    await expect(declared.locator('[data-result="predictive-declared-note"]')).toHaveText(p.declaredNote);
    await expect(declared.locator('[data-result="predictive-sources"] li')).toHaveText(p.sources);
    // The study's own PPV and NPV come first, the declared rows after them.
    const ids = await block.locator('[data-measure]').evaluateAll((els) => els.map((e) => e.getAttribute('data-measure')!));
    expect(ids.slice(0, 2)).toEqual([`${p.id}:ppv`, `${p.id}:npv`]);
    expect(ids.slice(2).every((x) => x.includes(':declared-'))).toBe(true);
  }
  for (const [id, m] of Object.entries(pinned.measures)) {
    const row = version.locator(`[data-measure="${id}"]`);
    await expect(row, id).toHaveCount(1);
    await expect(row.locator('[data-cell="value"]'), `${id} value`).toHaveText(m.value);
    await expect(row.locator('[data-cell="interval"]'), `${id} interval`).toHaveText(m.interval);
    await expect(row.locator('[data-cell="n"]'), `${id} n`).toHaveText(m.n);
    if (m.other === null) await expect(row.locator('[data-cell="other"]'), `${id} other`).toHaveCount(0);
    else await expect(row.locator('[data-cell="other"]'), `${id} other`).toHaveText(m.other);
  }
}

async function importRadiology(page: Page) {
  await page.getByTestId('study-cases').setInputFiles(file(D1, 'cases.csv'));
  await page.getByTestId('study-reference').setInputFiles(file(D1, 'reference.tsv', 'text/tab-separated-values'));
  await page.getByLabel('Outputs of product 1').setInputFiles(file(D1, 'product-a.csv'));
  await page.getByRole('button', { name: 'Add a product' }).click();
  await page.getByLabel('Outputs of product 2').setInputFiles(file(D1, 'product-b.xlsx', XLSX));
  await expect(page.getByTestId('same-exams-report')).toBeVisible();
  await expect(page.getByTestId('same-exams-report').getByRole('table', { name: 'Outputs per product' }).locator('tbody tr')).toHaveCount(2);
}

async function planAndLock(page: Page) {
  await page.getByRole('button', { name: 'Start the analysis plan' }).click();
  const plan = page.getByTestId('study-plan');
  await plan.getByLabel('Title').fill('Head CT triage, local check');
  await plan.getByLabel('Intended use').fill('Flag non-contrast head CT with suspected haemorrhage for priority reading.');
  await plan.getByLabel('Population').fill('Adults seen in the emergency department');
  await plan.getByLabel('Sites').fill('site-a, site-b');
  await plan.getByLabel('Threshold for Product A').fill('0.5');
  await plan.getByLabel('Threshold for Product B').fill('0.5');
  const versionB = plan.getByLabel('Version of Product B');
  if ((await versionB.inputValue()) === '') await versionB.fill('1.0');
  await plan.getByLabel('Target in percent (optional)').fill('80');
  await plan.getByRole('button', { name: 'More plan settings' }).click();
  await plan.getByLabel('Paired comparison').selectOption({ label: 'Product A with Product B' });
  await plan.getByLabel('Also report the AUC').check();
  // The one pre-specified subgroup, with its fixed rule in words before the lock (no numbers).
  await plan.getByLabel('Pre-specified subgroup').selectOption('site');
  await plan.getByLabel('Group A (comparison)').selectOption('site-a');
  await plan.getByLabel('Group B (subgroup)').selectOption('site-b');
  await plan.getByLabel('Margin in percentage points').fill('10');
  await plan.getByLabel('Fewest per group').fill('4');
  await expect(plan.getByTestId('plan-subgroup-rule')).toContainText('Sensitivity of Product A in site = site-b (group B) compared with site = site-a (group A)');
  await expect(plan.getByTestId('plan-subgroup-rule')).toContainText('1. Not enough data, if either group has fewer than 4 reference-positive exams.');
  // The site case-mix standardisation, declared in advance and shown in words before the lock (no numbers).
  await plan.getByLabel('Site case mix: site column').selectOption('site');
  await plan.getByLabel('Case-mix column').selectOption('careSetting');
  await plan.getByLabel('Case-mix measure').selectOption('specificity');
  await expect(plan.getByLabel('Standard case mix')).toHaveValue('pooled');
  await expect(plan.getByLabel('Compare two sites (site A minus site B)')).toBeChecked();
  await plan.getByLabel(/^Site A/).selectOption('site-a');
  await plan.getByLabel(/^Site B/).selectOption('site-b');
  await expect(plan.getByLabel('Mantel-Haenszel cross-check (Sato variance)')).toBeChecked();
  await expect(plan.getByTestId('plan-casemix-text')).toContainText(RADIOLOGY.caseMix!.plan[0]!);
  await expect(plan.getByTestId('plan-casemix-text')).toContainText('Compared: site = site-a minus site = site-b, with the Mantel-Haenszel risk difference (Sato variance) as a cross-check');
  // Two declared prevalences (#288 E10): PPV and NPV are also given at each, as secondary results.
  const prevalences = [
    ['outpatient', '2', 'Department audit of 2025 head CT reports'],
    ['emergency department', '8', 'Published emergency department cohort cited in the protocol'],
  ];
  for (const [i, [label, value, source]] of prevalences.entries()) {
    await plan.getByRole('button', { name: 'Add a declared prevalence' }).click();
    await plan.getByLabel(`Prevalence ${i + 1}: label`).fill(label!);
    await plan.getByLabel(`Prevalence ${i + 1} in percent`).fill(value!);
    await plan.getByLabel(`Prevalence ${i + 1}: source`).fill(source!);
  }
  await expect(page.getByTestId('lock-checklist')).toHaveCount(0);
  await expectNoResults(page);
  await page.getByRole('button', { name: 'Lock the plan' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Lock the analysis plan?' });
  await page.waitForTimeout(500);
  await dialog.getByRole('button', { name: 'Lock plan' }).click();
  await expect(page.getByTestId('plan-versions')).toBeVisible();
}

test('radiology: import to rendered results, equal to the engine; an amendment after opening gets its red banner; a changed file is refused after a reload', async ({ page }) => {
  await useSalt(page);
  await page.reload();
  await importRadiology(page);
  await expectNoResults(page);
  await planAndLock(page);
  // Locked, not opened: still no result in the page.
  await expectNoResults(page);

  await page.getByRole('button', { name: 'Open results' }).click();
  const v1 = page.locator('[data-result="version"][data-version="1"]');
  await expect(v1).toBeVisible();
  await expectPinned(v1, RADIOLOGY);
  await expect(v1.getByTestId('v1-scope')).toContainText('Adults seen in the emergency department, at site-a, site-b. 24 exams; 23 with a usable reference, from 17 patients');
  await expect(v1.getByTestId('v1-scope')).toContainText('Plan version 1 of 1');
  // The intention-to-diagnose analysis is primary; exclusion is the labelled sensitivity analysis.
  const a = v1.locator('[data-result="product"][data-product="A"]');
  await expect(a.locator('[data-result="analysis"]').first()).toHaveAttribute('data-rule', 'intention-to-diagnose');
  await expect(a.locator('[data-result="analysis"][data-role="sensitivity-analysis"] h5')).toHaveText('Sensitivity analysis: exams with no output left out');
  // Results text uses proportional figures, so a hyphen is as tight as in running text: "reference-positive",
  // "Mid-p", never "reference - positive" (UI re-check N1). Measured: a hyphen in the cell against a tabular one.
  const prose = v1.locator('[data-result="measure"] [data-cells="prose"]').filter({ hasText: 'reference-positive' }).first();
  await expect(prose).toHaveCSS('font-variant-numeric', 'normal');
  const [inCell, tabular] = await prose.evaluate((el) => {
    const width = (style: string) => {
      const probe = document.createElement('span');
      probe.textContent = '-';
      probe.style.fontVariantNumeric = style;
      el.appendChild(probe);
      const w = probe.getBoundingClientRect().width;
      probe.remove();
      return w;
    };
    const probe = document.createElement('span');
    probe.textContent = '-';
    el.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return [w, width('tabular-nums')];
  });
  expect(inCell, 'hyphen width in results text').toBeLessThan(tabular);
  await expect(v1.getByText(/reference - positive|Mid - p/)).toHaveCount(0);

  // Its 2 × 2 is a table, reference down and the product's call across (UI test 2, finding 16): 7 found, 1 missed, 1 false alarm.
  const tbl = a.locator('[data-result="analysis"][data-role="primary"] [data-result="two-by-two"]');
  await expect(tbl.locator('caption')).toHaveText('Exams by reference and product call: reference down, product across');
  await expect(tbl.locator('td').nth(0)).toHaveText('7');
  await expect(tbl.locator('td').nth(1)).toHaveText('1');
  await expect(tbl.locator('td').nth(2)).toHaveText('1');
  // Hashes with copy buttons.
  await expect(v1.getByTestId('v1-lock-hash')).toHaveText(await page.getByTestId('lock-sha').innerText());
  await expect(v1.getByTestId('v1-results-digest')).toHaveText(/^[0-9a-f]{64}$/);
  await expect(v1.getByRole('button', { name: 'Copy results digest' })).toBeVisible();
  // A refused clipboard says so, and how to copy by hand (UI test 2, finding 17).
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) } });
  });
  await v1.getByRole('button', { name: 'Copy results digest' }).click();
  await expect(v1.getByTestId('v1-results-digest-copy-status')).toHaveText('Could not copy: the browser refused the clipboard. Select the hash and copy it by hand.');
  await expect(v1.getByRole('button', { name: 'Copy results digest' })).toHaveText('Copy');

  // Amend after results were seen.
  await page.getByRole('button', { name: 'Amend the plan' }).click();
  const amend = page.getByTestId('plan-amendment');
  await amend.getByLabel('Threshold for Product A').fill('0.4');
  await amend.getByLabel('Reason for the amendment').fill(REASON);
  await amend.getByRole('button', { name: 'Save amendment' }).click();
  await expect(amend).toHaveCount(0);
  const versions = page.locator('[data-result="version"]');
  await expect(versions).toHaveCount(2);
  await expect(versions.first()).toHaveAttribute('data-version', '1');
  await expect(versions.first()).toHaveAttribute('data-primary', 'true');
  await expectPinned(versions.first(), RADIOLOGY);
  const v2 = page.locator('[data-result="version"][data-version="2"]');
  await expect(page.getByTestId('amendment-banners')).toContainText(`Amendment 1, made after results were seen: ${REASON}`);
  await expect(v2.locator('[data-result="version-banner"]')).toContainText(`Amendment 1, made after results were seen: ${REASON}`);
  await expect(v2.getByTestId('verdict-headline')).toHaveText('No verdict: secondary analysis, plan amended after results were seen');
  await expect(v2.getByTestId('subgroup-verdict-headline')).toHaveText('No verdict: secondary analysis, plan amended after results were seen');
  await expect(v2.getByTestId('v2-scope')).toContainText('Plan version 2 of 2');
  // Opening version 2 is in the audit chain too.
  await page.getByText(/^Audit chain \(/).click();
  const kinds = await page.getByRole('table', { name: 'Audit chain' }).locator('tr[data-kind]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-kind')));
  expect(kinds).toEqual(['plan.created', 'plan.locked', 'results.opened', 'plan.amended', 'results.opened']);

  // Text fits at 1024 and 1440 px, in both themes: nothing in the results is wider than its box.
  for (const width of [1024, 1440]) {
    for (const theme of ['dark', 'light'] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((t) => document.documentElement.classList.toggle('light', t === 'light'), theme);
      const wide = await page.locator('[data-testid="study-results"]').evaluate((root) =>
        [root, ...Array.from(root.querySelectorAll('[data-result], [data-cell]'))].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.getAttribute('data-result') ?? el.getAttribute('data-cell')),
      );
      expect(wide, `${width} px, ${theme}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width} px, ${theme}: page`).toBe(true);
      if (process.env.SHOTS) {
        await page.getByTestId('study-results').scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.SHOTS}/results-${width}-${theme}.png`, fullPage: true });
        await page.locator('[data-result="pair"]').first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.SHOTS}/pair-${width}-${theme}.png` });
        await page.locator('[data-result="version"][data-version="2"]').scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${process.env.SHOTS}/amended-${width}-${theme}.png` });
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => document.documentElement.classList.remove('light'));

  // After a reload the study is kept, the rows are not: the page asks for the same files.
  await page.reload();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);
  await expect(page.getByTestId('amendment-banners')).toContainText(REASON);
  const changed = readFileSync(`${D1}/product-a.csv`, 'utf8').replace('EX-01000,0.797', 'EX-01000,0.297');
  expect(changed).not.toBe(readFileSync(`${D1}/product-a.csv`, 'utf8'));
  await page.getByLabel('Load again: Outputs of Product A').setInputFiles({ name: 'product-a.csv', mimeType: 'text/csv', buffer: Buffer.from(changed) });
  await expect(page.getByRole('alert').filter({ hasText: 'Outputs of Product A: refused.' })).toContainText('This is not the file the plan was locked with');
  if (process.env.SHOTS) {
    await page.getByRole('alert').filter({ hasText: 'Outputs of Product A: refused.' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOTS}/reload-refused-1440-dark.png` });
  }
  await page.getByLabel('Load again: Case list').setInputFiles(file(D1, 'cases.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(D1, 'reference.tsv', 'text/tab-separated-values'));
  await page.getByLabel('Load again: Outputs of Product B').setInputFiles(file(D1, 'product-b.xlsx', XLSX));
  // Still refused as a whole while one file is the wrong one.
  await expect(page.locator('[data-result="measure"]')).toHaveCount(0);
  await page.getByLabel('Load again: Outputs of Product A').setInputFiles(file(D1, 'product-a.csv'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);
  await expectPinned(page.locator('[data-result="version"][data-version="1"]'), RADIOLOGY);
});

test('pathology: a locked slide study (aggregated to patients) shows the engine’s results once its files are loaded again', async ({ page }) => {
  const profile = await useSalt(page);
  expect(PATHOLOGY_STUDY.salt).toBe(SALT);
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
    [profile, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [PATHOLOGY_STUDY.study], index: [] }] as const,
  );
  await page.reload();
  await expect(page.getByTestId('plan-versions')).toBeVisible();
  await expect(page.locator('[data-result]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Slide list').setInputFiles(file(D2, 'slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(D2, 'reference.csv'));
  // Product B's file given as Product A's: refused, by name.
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file(D2, 'product-b.tsv', 'text/tab-separated-values'));
  await expect(page.getByRole('alert').filter({ hasText: 'Scores of Product A: refused.' })).toBeVisible();
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file(D2, 'product-a.csv'));
  await page.getByLabel('Load again: Scores of Product B').setInputFiles(file(D2, 'product-b.tsv', 'text/tab-separated-values'));
  const v1 = page.locator('[data-result="version"][data-version="1"]');
  await expect(v1).toBeVisible();
  await expectPinned(v1, PATHOLOGY);
  await expect(v1.getByTestId('v1-scope')).toContainText('9 slides combined into 6 patients by the highest slide score; 5 with a usable reference');
  for (const m of await v1.locator('[data-result="measure"]').all()) await expect(m).toHaveAttribute('data-unit', 'patient');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pathology-1440-dark.png`, fullPage: true });
});
