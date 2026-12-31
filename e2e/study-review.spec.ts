import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { ohifFrame, openShippedExample, viewportInk, waitForViewer } from './fixtures/ohif';

/*
 * Evaluate › Product evaluation, the review queue (#258 slice Q1).
 *
 * Radiology: D1's fixtures (e2e/fixtures/study-import: 24 pseudonymous exams
 * of 18 patients, two products), imported, planned at 0.5 for both products,
 * locked and opened through the page, as e2e/study-results.spec.ts does.
 * Hand counts (tests/review-queue.test.ts): Product 1 misses EX-01105 and
 * flags EX-01049 wrongly (both have no output, counted against it), Product
 * 2 flags five negative exams; 16 exams are concordant, so 2 are controls.
 *
 * Checked on screen: the queue holds exactly those 7 errors and 2 controls,
 * never a product's own name; blind first look hides the kind until it is
 * recorded; J and K move between items; a disposition is in the audit chain
 * and is still there after a reload (the files loaded again); and the locked
 * results digest is the same before and after reviewing.
 *
 * Opening an item (#258 slice Q2):
 * - Radiology, on the real chest CT that ships with the app
 *   (examples/real/chest_ct.nii.gz, CC BY 4.0), with box files that put D1's
 *   exams on its slices (e2e/fixtures/study-review: the lung boxes of
 *   tests/fixtures/geometry/boxes-chest-ct-px.csv, drawn from the image's own
 *   air, with the slice index z). The reference has both lungs on slice 21
 *   for EX-01105, Product 2 one lung box on slice 18, 21 or 24 for each exam
 *   it flags. The item opens at its slice (the viewport's image index), with
 *   V1's overlays only after the blind first look.
 * - Pathology, on the real example section (examples/pathology/
 *   colon_he_cptac_coad.jpg, CPTAC-COAD via NCI IDC, CC BY 4.0) opened as
 *   SL-0009, with D2's locked slide study (e2e/fixtures/pathology-locked-
 *   study.json, whose fixed control is SL-0009 and whose one miss is SL-0006).
 *   The study has no regions on its slides, so the control opens the whole
 *   slide, checked by the cursor readout at the viewer's centre after the view
 *   was zoomed into a corner; the V2 layers opened on the slide stay, checked
 *   by the readout under a Product 1 marker found by its colour. The miss is
 *   on another slide, and says so.
 */
const D1 = 'e2e/fixtures/study-import';
const file = (dir: string, name: string, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(`${dir}/${name}`) });
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
/** The page's pseudonym of an id (benchmark/export-privacy.ts): HMAC-SHA-256 of kind NUL value, under the profile's salt. */
const pseudonym = (kind: string, value: string) => `${kind}-${createHmac('sha256', SALT).update(`${kind}\u0000${value}`).digest('hex').slice(0, 16)}`;
/** Names typed for the products. Neither may be on screen in the queue. */
const NAMES = ['Vendor Alpha 2.1', 'Vendor Beta'];

async function useSalt(page: Page) {
  await page.goto('/#/evaluate/study');
  await expect(page.getByTestId('study-cases').or(page.getByTestId('plan-versions'))).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  expect(profile).toBeTruthy();
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, SALT] as const);
  await page.reload();
}

async function importRadiology(page: Page) {
  await page.getByTestId('study-cases').setInputFiles(file(D1, 'cases.csv'));
  await page.getByTestId('study-reference').setInputFiles(file(D1, 'reference.tsv', 'text/tab-separated-values'));
  // The products get vendor-like names, which the queue must never show.
  await page.getByLabel('Product 1 name').fill(NAMES[0]!);
  await page.getByLabel('Outputs of product 1').setInputFiles(file(D1, 'product-a.csv'));
  await page.getByRole('button', { name: 'Add a product' }).click();
  await page.getByLabel('Product 2 name').fill(NAMES[1]!);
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
  await plan.getByLabel('Sites').fill('site-a');
  for (const t of await plan.getByLabel(/^Threshold for /).all()) await t.fill('0.5');
  for (const v of await plan.getByLabel(/^Version of /).all()) if ((await v.inputValue()) === '') await v.fill('1.0');
  await page.getByRole('button', { name: 'Lock the plan' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Lock the analysis plan?' });
  await page.waitForTimeout(500);
  await dialog.getByRole('button', { name: 'Lock plan' }).click();
  await expect(page.getByTestId('plan-versions')).toBeVisible();
}

const queue = (page: Page) => page.getByTestId('review-queue');
const items = (page: Page) => queue(page).getByTestId('queue-items').locator('button[data-item]');
const current = (page: Page) => queue(page).getByTestId('queue-items').locator('button[aria-current="true"]');

test('radiology: the queue holds every miss and false alarm of the locked result and the fixed controls; J/K move; a disposition stays after a reload; no locked number changes', async ({ page }) => {
  await useSalt(page);
  await importRadiology(page);
  await planAndLock(page);
  // No queue before results are opened (it is a result component).
  await expect(queue(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Open results' }).click();
  const v1 = page.locator('[data-result="version"][data-version="1"]');
  await expect(v1).toBeVisible();
  const digest = await v1.getByTestId('v1-results-digest').innerText();
  expect(digest).toMatch(/^[0-9a-f]{64}$/);

  await expect(queue(page)).toBeVisible();
  await expect(items(page)).toHaveCount(9);
  await expect(queue(page).getByTestId('queue-rule')).toContainText('Plus 2 of the 16 exams every product called right, as controls');
  await expect(queue(page).getByTestId('queue-rule')).toContainText('Order: random, fixed by the lock hash. Not by score.');
  const ids = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  const units = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-unit')!));
  // Exactly the hand-counted errors, by their pseudonymous exam keys.
  const unitOf = (kind: string, p: string) => ids.filter((i) => i.startsWith(`unit:${kind}:${p}:`)).map((i) => i.split(':')[3]).sort();
  expect(unitOf('miss', 'A')).toEqual([pseudonym('case', 'EX-01105')]);
  expect(unitOf('false-alarm', 'A')).toEqual([pseudonym('case', 'EX-01049')]);
  expect(unitOf('false-alarm', 'B')).toEqual(['EX-01007', 'EX-01014', 'EX-01091', 'EX-01098', 'EX-01140'].map((e) => pseudonym('case', e)).sort());
  expect(unitOf('miss', 'B')).toEqual([]);
  expect(ids.filter((i) => i.startsWith('unit:control:'))).toHaveLength(2);
  expect(new Set(units).size).toBeLessThanOrEqual(9);

  // Blind first look: nothing says which item is an error or a control, or whose.
  await expect(items(page).filter({ hasText: /Product|Miss|False alarm|Control/ })).toHaveCount(0);
  const text = await queue(page).innerText();
  for (const n of NAMES) expect(text).not.toContain(n);

  // J and K move between items, from the keyboard.
  await items(page).first().click();
  await expect(current(page)).toHaveAttribute('data-index', '0');
  // The item in hand is marked apart from a hovered one, and still once the focus has left the list
  // (UI round 2 finding 5): a bar at 3:1 or more against the list, and more than colour (weight).
  await queue(page).getByRole('heading').first().click();
  await items(page).nth(2).hover();
  const mark = await queue(page).getByTestId('queue-items').evaluate((list) => {
    const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
    };
    const ratio = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    // The list's own colour: the first ancestor with an opaque fill.
    let bg: number[] = [0, 0, 0];
    for (let e: Element | null = list; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if ((c[3] ?? 1) >= 0.99) {
        bg = c;
        break;
      }
    }
    const of = (b: Element) => ({
      bar: getComputedStyle(b, '::before').backgroundColor,
      weight: getComputedStyle(b).fontWeight,
      fill: getComputedStyle(b).backgroundColor,
    });
    const bs = Array.from(list.querySelectorAll('button[data-item]'));
    const cur = bs.find((b) => b.getAttribute('aria-current') === 'true')!;
    const hovered = bs[2]!;
    return { cur: of(cur), hovered: of(hovered), next: of(bs[1]!), barRatio: ratio(parse(of(cur).bar), bg), focusInList: list.contains(document.activeElement) };
  });
  expect(mark.focusInList).toBe(false);
  expect(mark.barRatio, 'current item bar against the list').toBeGreaterThanOrEqual(3);
  expect(mark.cur.weight).toBe('500');
  expect(mark.next.weight).toBe('400');
  for (const other of [mark.hovered, mark.next]) {
    expect(other.bar, 'no bar on another item').toBe('rgba(0, 0, 0, 0)');
    expect(other.fill, 'a hovered item does not look current').not.toBe(mark.cur.fill);
  }
  // The blind first look switch is a 24 px row (finding 10).
  expect((await queue(page).getByText('Blind first look', { exact: true }).locator('xpath=ancestor::label').boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await items(page).first().click();
  await page.keyboard.press('j');
  await expect(current(page)).toHaveAttribute('data-index', '1');
  await page.keyboard.press('j');
  await expect(current(page)).toHaveAttribute('data-index', '2');
  await page.keyboard.press('k');
  await expect(current(page)).toHaveAttribute('data-index', '1');
  await expect(current(page)).toBeFocused();
  await page.keyboard.press('k');
  await page.keyboard.press('k');
  await expect(current(page)).toHaveAttribute('data-index', '0');

  // Pick Product 1's miss, record a first look (key 1), then a category (key 6: reference wrong).
  const miss = ids.findIndex((i) => i.startsWith('unit:miss:A:'));
  for (let k = 0; k < miss; k++) await page.keyboard.press('j');
  const panel = queue(page).getByTestId('review-item');
  await expect(panel).toHaveAttribute('data-item', ids[miss]!);
  await expect(panel).toHaveAttribute('data-shown', 'false');
  await expect(panel.getByTestId('review-item-facts')).toHaveText(`Exam ${pseudonym('case', 'EX-01105')}`);
  await page.keyboard.press('1');
  await expect(panel).toHaveAttribute('data-shown', 'true');
  await expect(panel.getByTestId('review-item-facts')).toHaveText(`Exam ${pseudonym('case', 'EX-01105')} · Miss: Product 1 · no output (counted against it)`);
  await expect(current(page)).toContainText('Product 1 · Miss');
  await page.keyboard.press('6');
  await expect(panel.getByTestId('review-item-status')).toHaveText(/^Recorded: Reference wrong \(no finding on review\), by /);
  await expect(panel.getByRole('button', { name: '6. Reference wrong (no finding on review)' })).toHaveAttribute('aria-pressed', 'true');
  const after = queue(page).getByTestId('after-review');
  await expect(after).toContainText('After review (secondary, not pre-specified)');
  await expect(after.locator('tr[data-row="1:miss"]')).toContainText('Reference wrong (no finding on review): 1');
  await expect(after.getByTestId('after-review-reference')).toHaveText(/^References called wrong: 1 positive to negative, 0 negative to positive\./);

  // The locked results are the same, to the last digit.
  await expect(v1.getByTestId('v1-results-digest')).toHaveText(digest);
  // The disposition is in the study's audit chain, after the results were opened.
  await page.getByText(/^Audit chain \(/).click();
  const kinds = await page.getByRole('table', { name: 'Audit chain' }).locator('tr[data-kind]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-kind')));
  expect(kinds).toEqual(['plan.created', 'plan.locked', 'results.opened', 'review.decided', 'review.decided']);

  // After a reload the rows are asked for again; the queue comes back in the same order, with the disposition.
  await page.reload();
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Case list').setInputFiles(file(D1, 'cases.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(D1, 'reference.tsv', 'text/tab-separated-values'));
  await page.getByLabel(`Load again: Outputs of ${NAMES[0]}`).setInputFiles(file(D1, 'product-a.csv'));
  await page.getByLabel(`Load again: Outputs of ${NAMES[1]}`).setInputFiles(file(D1, 'product-b.xlsx', XLSX));
  await expect(items(page)).toHaveCount(9);
  expect(await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!))).toEqual(ids);
  await items(page).nth(miss).click();
  await expect(panel).toHaveAttribute('data-shown', 'true');
  await expect(panel.getByTestId('review-item-status')).toHaveText(/^Recorded: Reference wrong \(no finding on review\), by /);
  await expect(items(page).nth(miss)).toContainText('reviewed');
  await expect(page.locator('[data-result="version"][data-version="1"]').getByTestId('v1-results-digest')).toHaveText(digest);
});

// ---------------------------------------------------------------------------
// Q2: opening an item in the viewer
// ---------------------------------------------------------------------------

const D1R = 'e2e/fixtures/study-review';
/** Slice (z) of each exam's boxes in e2e/fixtures/study-review. */
const SLICE: Record<string, number> = { 'EX-01105': 21, 'EX-01007': 18, 'EX-01014': 18, 'EX-01091': 24, 'EX-01098': 24, 'EX-01140': 21 };
const bar = (page: Page) => page.getByTestId('review-bar');
const go = (page: Page, hash: string) => page.evaluate((h) => (location.hash = h), hash);

async function shownImage(frame: Frame): Promise<number> {
  return frame.evaluate(() => {
    const s = (window as unknown as { services: any }).services; // eslint-disable-line @typescript-eslint/no-explicit-any
    return s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).getCurrentImageIdIndex() as number;
  });
}

async function overlayTools(frame: Frame): Promise<Record<string, string[]>> {
  return frame.evaluate(() => {
    const ct = (window as unknown as { cornerstoneTools: any }).cornerstoneTools; // eslint-disable-line @typescript-eslint/no-explicit-any
    const out: Record<string, string[]> = {};
    for (const a of ct.annotation.state.getAllAnnotations() as any[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
      const m = /^tamias-overlay-[^-]+-(.+)-\d+$/.exec(String(a.annotationUID));
      if (m) (out[m[1]!] ??= []).push(a.metadata.toolName as string);
    }
    return out;
  });
}

/**
 * Move in the viewer's review bar, with Next or Previous, to the first item whose id starts with
 * `prefix`. The queue's order is random by the lock hash, which changes with every lock, so the item
 * may be before or after the one in hand.
 */
async function barTo(page: Page, prefix: string): Promise<void> {
  const ids = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  const target = ids.findIndex((i) => i.startsWith(prefix));
  if (target < 0) throw new Error(`no item ${prefix}`);
  for (let n = 0; n < ids.length; n++) {
    const at = Number(await bar(page).getAttribute('data-index'));
    if (at === target) return;
    await bar(page).getByRole('button', { name: at < target ? 'Next (J)' : 'Previous (K)' }).click();
    await expect(bar(page)).toHaveAttribute('data-index', String(at < target ? at + 1 : at - 1));
    await expect(bar(page).getByTestId('review-bar-status')).toHaveAttribute('data-ok', /true|false/);
  }
  throw new Error(`did not reach ${prefix}`);
}

test('radiology: an item opens on the chest CT at its slice, with the reference and product boxes after the first look; J moves and opens; back to the queue keeps the item', async ({ page }) => {
  test.setTimeout(300_000);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await useSalt(page);
  // The exam's images: the shipped chest CT, open in Review › Radiology.
  await go(page, '#/radiology');
  await waitForViewer(page);
  await openShippedExample(page);
  const frame = await ohifFrame(page);
  await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);

  await go(page, '#/evaluate/study');
  await importRadiology(page);
  await page.getByRole('button', { name: 'Add reference boxes' }).click();
  await page.getByLabel('Reference boxes').setInputFiles(file(D1R, 'reference-boxes.csv'));
  await page.getByRole('button', { name: 'Add boxes for product 2' }).click();
  await page.getByLabel('Boxes of product 2').setInputFiles(file(D1R, 'product-b-boxes.csv'));
  const checks = page.getByTestId('same-exams-report').getByRole('table', { name: 'Checks per file' });
  await expect(checks.getByRole('row', { name: /^Reference boxes — 0 0 0$/ })).toBeVisible();
  await expect(checks.getByRole('row', { name: new RegExp(`^Boxes of ${NAMES[1]!.replace('.', '\\.')} — 0 0 0$`) })).toBeVisible();
  await planAndLock(page);
  await page.getByRole('button', { name: 'Open results' }).click();
  await expect(items(page)).toHaveCount(9);

  // Product 1's miss (EX-01105, both lungs in the reference on slice 21), still blind.
  const ids = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  const miss = ids.findIndex((i) => i.startsWith('unit:miss:A:'));
  await items(page).nth(miss).click();
  await queue(page).getByTestId('review-open').click();
  await expect(page.locator('main[data-view="radiology"]')).toBeVisible();
  await expect(bar(page)).toHaveAttribute('data-item', ids[miss]!);
  await expect(bar(page).getByTestId('review-bar-status')).toHaveText('Image 22. Its marks are shown after the first look.');
  await expect.poll(() => shownImage(frame)).toBe(SLICE['EX-01105']);
  // Previous and Next look alike, bordered, enabled or not; the way back is 24 px to hit (UI round 2 findings 9, 10).
  for (const name of ['Previous (K)', 'Next (J)']) {
    const b = bar(page).getByRole('button', { name });
    expect(await b.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth)), `${name} border`).toBeGreaterThanOrEqual(1);
    expect((await b.boundingBox())!.height, `${name} height`).toBeGreaterThanOrEqual(24);
  }
  expect((await bar(page).getByTestId('review-back').boundingBox())!.height).toBeGreaterThanOrEqual(24);
  expect(await overlayTools(frame)).toEqual({});

  // The first look, from the bar's keys: the item opens again, now with its marks, within a second.
  await bar(page).getByRole('button', { name: '1. Finding present' }).focus();
  await page.keyboard.press('1');
  await expect(bar(page).getByTestId('review-bar-status')).toHaveText('Image 22: 2 findings shown.');
  expect(Number(await bar(page).getByTestId('review-bar-status').getAttribute('data-ms'))).toBeLessThan(1000);
  expect(await shownImage(frame)).toBe(SLICE['EX-01105']);
  expect(await overlayTools(frame)).toEqual({ reference: ['RectangleROI', 'RectangleROI'] });
  const legend = await frame.locator('[data-tamias-overlay-legend] [data-layer]').allInnerTexts();
  expect(legend).toEqual(['Reference', 'Product 1', 'Product 2']);
  await expect(bar(page).getByTestId('review-bar-facts')).toHaveText(`Exam ${pseudonym('case', 'EX-01105')} · Miss: Product 1 · no output (counted against it)`);
  // A category from the bar.
  await page.keyboard.press('2');
  await expect(bar(page).getByRole('button', { name: '2. Subtle or borderline' })).toHaveAttribute('aria-pressed', 'true');

  // J opens the next item at once; then on to a false alarm of Product 2, which opens at its own slice.
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  // The order is random by the lock hash: the miss may be the last item, where J does nothing.
  const [there, back, next] = miss < ids.length - 1 ? ['j', 'k', miss + 1] : ['k', 'j', miss - 1];
  await page.keyboard.press(there);
  await expect(bar(page)).toHaveAttribute('data-index', String(next));
  await expect(bar(page).getByTestId('review-bar-status')).toHaveAttribute('data-ok', /true|false/);
  await page.keyboard.press(back);
  await expect(bar(page)).toHaveAttribute('data-index', String(miss));
  // To the last item (Next is then off), and from there to a false alarm of Product 2, wherever the
  // lock's random order put it (#327: CI's order had all of them before the miss).
  for (let k = miss; k < ids.length - 1; k++) await page.keyboard.press('j');
  await expect(bar(page)).toHaveAttribute('data-index', String(ids.length - 1));
  await expect(bar(page).getByRole('button', { name: 'Next (J)' })).toBeDisabled();
  await expect(bar(page).getByTestId('review-bar-status')).toHaveAttribute('data-ok', /true|false/);
  await barTo(page, 'unit:false-alarm:B:');
  // The first of them, which is before the last item: reached going back.
  const firstFa = ids.findIndex((i) => i.startsWith('unit:false-alarm:B:'));
  expect(firstFa).toBeLessThan(ids.length - 1);
  await expect(bar(page)).toHaveAttribute('data-index', String(firstFa));
  const fa = (await bar(page).getAttribute('data-item'))!;
  const exam = Object.keys(SLICE).find((e) => fa.endsWith(pseudonym('case', e)))!;
  await expect(bar(page).getByTestId('review-bar-status')).toHaveText(`Image ${SLICE[exam]! + 1}. Its marks are shown after the first look.`);
  await bar(page).getByRole('button', { name: '1. Finding present' }).click();
  await expect(bar(page).getByTestId('review-bar-status')).toHaveText(`Image ${SLICE[exam]! + 1}: 1 finding shown.`);
  await expect.poll(() => shownImage(frame)).toBe(SLICE[exam]);
  expect(await overlayTools(frame)).toEqual({ 'product-2': ['RectangleROI'] });
  await expect(bar(page).getByTestId('review-bar-facts')).toContainText('False alarm: Product 2 · score 0.5');
  for (const n of NAMES) {
    expect(await page.locator('body').innerText()).not.toContain(n);
    expect(await frame.locator('body').innerText()).not.toContain(n);
  }

  // A control: when it names no image, the bar says that the view stays where it was (UI round 2 finding 21).
  await barTo(page, 'unit:control:');
  await expect(bar(page).getByTestId('review-bar-status')).toHaveText(
    /^(Image \d+|This item has no image of its own; the view stays on the image it was on)\. (Its marks are shown after the first look|This exam has no boxes in the study)\.$/,
  );
  await barTo(page, 'unit:false-alarm:B:');
  await expect(bar(page)).toHaveAttribute('data-item', fa);

  // Back to the queue: the same item in hand, with what was recorded.
  const index = await bar(page).getAttribute('data-index');
  await bar(page).getByTestId('review-back').click();
  await expect(queue(page)).toBeVisible();
  await expect(current(page)).toHaveAttribute('data-index', index!);
  await expect(queue(page).getByTestId('review-item')).toHaveAttribute('data-item', fa);
  await expect(queue(page).getByTestId('review-item-status')).toContainText('First look recorded: Finding present');
  await items(page).nth(miss).click();
  await expect(queue(page).getByTestId('review-item-status')).toHaveText(/^Recorded: Subtle or borderline, by /);

  // Patient data stays on the device.
  const origin = new URL(page.url()).origin;
  expect(requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
});

const D2 = 'tests/fixtures/pathology-eval';
const SLIDE = readFileSync('examples/pathology/colon_he_cptac_coad.jpg');
const LOCKED = JSON.parse(readFileSync('e2e/fixtures/pathology-locked-study.json', 'utf8')) as {
  salt: string;
  study: { versions: { data: { slides: { slideKey: string; sha256: string }[] } }[] };
};
const PRODUCT_1_RGB = [0x7f, 0xb2, 0xff] as const;
type Pt = [number, number];

/** Centres of the clusters of one colour on the vector canvas, in page coordinates (as e2e/pathology-overlays.spec.ts). */
async function markers(page: Page, rgb: readonly [number, number, number]): Promise<Pt[]> {
  return page.evaluate((rgb) => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-vector-canvas"]');
    if (!c || c.width === 0) return [];
    const r = c.getBoundingClientRect();
    const sx = r.width / c.width;
    const sy = r.height / c.height;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const clusters: { x: number; y: number; n: number }[] = [];
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i + 3]! < 200) continue;
        if (Math.hypot(d[i]! - rgb[0], d[i + 1]! - rgb[1], d[i + 2]! - rgb[2]) > 40) continue;
        const hit = clusters.find((k) => Math.hypot(k.x / k.n - x, k.y / k.n - y) < 12);
        if (hit) {
          hit.x += x;
          hit.y += y;
          hit.n++;
        } else clusters.push({ x, y, n: 1 });
      }
    }
    return clusters.filter((k) => k.n >= 8).map((k) => [r.left + (k.x / k.n + 0.5) * sx, r.top + (k.y / k.n + 0.5) * sy] as [number, number]);
  }, rgb);
}

async function readout(page: Page, p: Pt): Promise<Pt> {
  await page.mouse.move(p[0], p[1]);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

test('pathology: the control on the colon slide opens it whole with the V2 layers; the miss on another slide says so; J/K; a disposition stays after a reload', async ({ page }) => {
  test.setTimeout(300_000);
  expect(LOCKED.salt).toBe(SALT);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).showOpenFilePicker;
  });
  await useSalt(page);
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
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
    [profile!, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [LOCKED.study], index: [] }] as const,
  );
  await page.reload();
  // The slide's key in the locked slide list, by the file's SHA-256 (the name is the made-up slide id).
  const sha = createHash('sha256').update(SLIDE).digest('hex');
  const colonKey = LOCKED.study.versions[0]!.data.slides.find((x) => x.sha256 === sha)!.slideKey;

  // The slide, and V2 layers opened on it by hand: G1's reference GeoJSON and four Product 1 points.
  await go(page, '#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open slide/ }).click();
  await (await chooser).setFiles({ name: 'SL-0009.jpg', mimeType: 'image/jpeg', buffer: SLIDE });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
  await expect(page.getByTestId('locked-slide-check')).toHaveText('This file matches the slide list of a locked study.');
  const overlays = page.getByRole('complementary', { name: 'Pathology panel' });
  for (const [button, path] of [
    ['Open reference', 'tests/fixtures/geometry/geojson-colon.geojson'],
    ['Add product', 'tests/fixtures/pathology/overlay-points-px.geojson'],
  ] as const) {
    await overlays.getByRole('radiogroup', { name: 'Coordinates in the file' }).getByRole('radio', { name: 'Pixels' }).click();
    const c = page.waitForEvent('filechooser');
    await overlays.getByRole('button', { name: button }).click();
    await (await c).setFiles({ name: 'layer.geojson', mimeType: 'application/geo+json', buffer: readFileSync(path) });
  }
  await expect(page.getByTestId('pathology-overlay-legend')).toContainText('Product 1');
  const p1 = (JSON.parse(readFileSync('tests/fixtures/pathology/overlay-points-px.geojson', 'utf8')) as { features: { geometry: { coordinates: Pt } }[] }).features.map((f) => f.geometry.coordinates);
  // Zoom into a corner, so opening the item has to move the view.
  const box = (await page.getByTestId('pathology-viewer').boundingBox())!;
  const centre: Pt = [box.x + box.width / 2, box.y + box.height / 2];
  for (let k = 0; k < 4; k++) await page.getByRole('button', { name: 'Zoom in' }).click();
  // Drag the slide towards the lower right, so another part of it is under the centre.
  await page.mouse.move(centre[0], centre[1]);
  await page.mouse.down();
  await page.mouse.move(centre[0] + 300, centre[1] + 150, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const zoomed = await readout(page, centre);
  expect(Math.hypot(zoomed[0] - 1280, zoomed[1] - 512)).toBeGreaterThan(50);

  // The results, from D2's files loaded again; the queue: SL-0009 as the fixed control, SL-0006 Product 1's miss.
  // The control is chosen by the lock hash; the fixture's lock time is the first that picks SL-0009
  // (tests/pathology.slide-study.test.ts, 'the e2e fixture'), so a plan change needs only a regenerated fixture.
  await go(page, '#/evaluate/study');
  // The fixture was locked under another TAMIAS version: opening its results records the change.
  await page.getByRole('button', { name: 'Open results', exact: true }).click();
  await expect(page.getByText('This plan was locked with TAMIAS 0.21.1')).toBeVisible();
  await page.getByRole('button', { name: 'Open results anyway' }).click();
  await page.getByLabel('Load again: Slide list').setInputFiles(file(D2, 'slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(D2, 'reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file(D2, 'product-a.csv'));
  await page.getByLabel('Load again: Scores of Product B').setInputFiles(file(D2, 'product-b.tsv', 'text/tab-separated-values'));
  await expect(items(page)).toHaveCount(2);
  const ids = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  // SL-0006's file is a 32 × 32 px crop of the section (tests/fixtures/pathology-eval/README.md).
  const crop = createHash('sha256').update(readFileSync('examples/foundation/images/colon_05.png')).digest('hex');
  const missKey = LOCKED.study.versions[0]!.data.slides.find((x) => x.sha256 === crop)!.slideKey;
  expect([...ids].sort()).toEqual([`unit:control:-:${colonKey}`, `unit:miss:A:${missKey}`].sort());
  const control = ids.indexOf(`unit:control:-:${colonKey}`);
  await items(page).nth(control).click();
  await queue(page).getByTestId('review-open').click();

  // Opened: the whole slide (the study has no region on it), the layers as they were.
  await expect(page.locator('main[data-view="pathology"]')).toBeVisible();
  await expect(bar(page).getByTestId('review-bar-status')).toHaveText('Whole slide: the study has no region for this item.');
  expect(Number(await bar(page).getByTestId('review-bar-status').getAttribute('data-ms'))).toBeLessThan(1000);
  await page.waitForTimeout(800);
  const at = await readout(page, centre);
  expect(Math.hypot(at[0] - zoomed[0], at[1] - zoomed[1])).toBeGreaterThan(50);
  // Fitted, the slide's centre is the viewer's centre: within a few level-0 pixels (one screen pixel is about 2.5).
  expect(Math.abs(at[0] - 1280)).toBeLessThanOrEqual(4);
  expect(Math.abs(at[1] - 512)).toBeLessThanOrEqual(4);
  await page.mouse.move(5, 5);
  await expect.poll(async () => (await markers(page, PRODUCT_1_RGB)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  const found = await markers(page, PRODUCT_1_RGB);
  const inside = found.filter((p) => p[0] > box.x + 60 && p[0] < box.x + box.width - 60 && p[1] > box.y + 160 && p[1] < box.y + box.height - 160);
  expect(inside.length).toBeGreaterThan(0);
  for (const p of inside) {
    const got = await readout(page, p);
    expect(Math.min(...p1.map((q) => Math.hypot(q[0] - got[0], q[1] - got[1]))), `readout ${got}`).toBeLessThanOrEqual(4);
  }
  await expect(page.getByTestId('pathology-overlay-legend')).toContainText('Reference');

  // J: the miss is on SL-0006, not the slide shown. K: back to the control.
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press(control === 0 ? 'j' : 'k');
  await expect(bar(page).getByTestId('review-bar-status')).toHaveAttribute('data-ok', 'false');
  await expect(bar(page).getByTestId('review-bar-status')).toContainText('The slide shown is not this item’s slide');
  await page.keyboard.press(control === 0 ? 'k' : 'j');
  await expect(bar(page)).toHaveAttribute('data-item', `unit:control:-:${colonKey}`);
  await expect(bar(page).getByTestId('review-bar-status')).toHaveAttribute('data-ok', 'true');

  // The slide shown brighter (#286): the decisions record it.
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  const display = page.getByRole('group', { name: 'Slide display' });
  await display.getByLabel('Brightness').evaluate((el) => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '0.1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(display.getByTestId('display-adjusted')).toHaveText('Brightness +10 %');

  // First look, then a category, from the bar.
  await bar(page).getByRole('button', { name: '3. Cannot tell' }).click();
  await expect(bar(page).getByTestId('review-bar-facts')).toContainText('Control: every product agrees with the reference');
  await bar(page).getByRole('button', { name: '1. Reference correct' }).click();
  await expect(bar(page).getByRole('button', { name: '1. Reference correct' })).toHaveAttribute('aria-pressed', 'true');

  // Both review.decided records in the study's audit chain carry the display settings in use.
  const decided = await page.evaluate(
    (id) =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('tamias-profile-data', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction('kv').objectStore('kv').get(`tamias.data.studies.v1__u_${id}`);
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            const v = get.result as { studies: { audit: { kind: string; data: Record<string, unknown> }[] }[] };
            resolve(v.studies[0]!.audit.filter((r) => r.kind === 'review.decided').map((r) => r.data));
          };
        };
      }),
    profile!,
  );
  expect(decided).toHaveLength(2);
  for (const [k, decision] of (['first-look', 'category'] as const).entries()) {
    expect(decided[k]).toMatchObject({
      itemId: `unit:control:-:${colonKey}`,
      decision,
      display: { colourProfile: 'none-in-file', brightness: 0.1, contrast: 1, gamma: 1 },
    });
  }

  // After a reload, with the files loaded again: the disposition is there.
  await page.reload();
  await go(page, '#/evaluate/study');
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await page.getByLabel('Load again: Slide list').setInputFiles(file(D2, 'slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file(D2, 'reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file(D2, 'product-a.csv'));
  await page.getByLabel('Load again: Scores of Product B').setInputFiles(file(D2, 'product-b.tsv', 'text/tab-separated-values'));
  await expect(items(page)).toHaveCount(2);
  await items(page).nth(control).click();
  await expect(queue(page).getByTestId('review-item-status')).toHaveText(/^Recorded: Reference correct, by /);
  await expect(queue(page).getByTestId('after-review').locator('tr[data-row="control:control"]')).toContainText('Reference correct: 1');

  const text = await page.locator('body').innerText();
  expect(text).not.toContain('colon_he_cptac_coad');
  const origin = new URL(page.url()).origin;
  expect(requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
});
