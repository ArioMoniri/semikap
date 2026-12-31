import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/*
 * The agreement map (#287 PV7) on the real example H&E section
 * (examples/pathology/colon_he_cptac_coad.jpg, CPTAC-COAD via NCI IDC,
 * CC BY 4.0), opened as SL-0509 of the locked Ki-67 cell study
 * (e2e/fixtures/pathology-ki67-cells-study.json; made-up cells on real public
 * images, see tests/fixtures/pathology-ki67-cells/README.md). A review item
 * on the slide opens; after the first look the map shows Product 1's cells
 * under the locked rule (centre within 8 µm, greedy by score, duplicates
 * ignored, operating point 0.2): 164 Agree, 9 False alarm and 6 Missed,
 * 2 duplicates and 3 below the operating point, the numbers
 * tests/pathology.agreement.test.ts gets from the result's own matching.
 * Each kind is drawn in its own colour; the reference and product layers are
 * hidden while the map is on and back after.
 *
 * PV_SHOTS=<dir> also saves the map in the light and the dark theme.
 */

test.use({ serviceWorkers: 'block' });

const DIR = 'tests/fixtures/pathology-ki67-cells';
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-ki67-cells-study.json', 'utf8')) as {
  salt: string;
  study: { versions: { data: { slides: { slideKey: string; sha256: string }[] } }[] };
};
const SLIDE = readFileSync('examples/pathology/colon_he_cptac_coad.jpg');
const csv = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(`${DIR}/${name}`) });
const geojson = (name: string) => ({ name, mimeType: 'application/geo+json', buffer: readFileSync(`${DIR}/${name}`) });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const queue = (page: Page) => page.getByTestId('review-queue');
const items = (page: Page) => queue(page).getByTestId('queue-items').locator('button[data-item]');
const bar = (page: Page) => page.getByTestId('review-bar');
const legend = (page: Page) => page.getByTestId('agreement-legend');
const go = (page: Page, hash: string) => page.evaluate((h) => (location.hash = h), hash);

const COLOURS = { agree: [0x00, 0x9e, 0x73], 'false-alarm': [0xe6, 0x9f, 0x00], missed: [0x56, 0xb4, 0xe9] } as const;

async function seed(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => {
    delete (window as unknown as Record<string, unknown>).showOpenFilePicker;
    localStorage.setItem('tamias-theme', t);
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1280, height: 860 });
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
    [profile!, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [FIXTURE.study], index: [] }] as const,
  );
  await page.reload();
}

/** Ink of a colour on the viewer's vector canvas. */
async function ink(page: Page, rgb: readonly number[]): Promise<number> {
  return page.evaluate((rgb) => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-vector-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 150 && Math.hypot(d[i]! - rgb[0]!, d[i + 1]! - rgb[1]!, d[i + 2]! - rgb[2]!) < 30) n++;
    return n;
  }, rgb);
}

async function openItemWithMap(page: Page, theme: 'light' | 'dark', fit = true) {
  await seed(page, theme);
  const sha = createHash('sha256').update(SLIDE).digest('hex');
  const key = FIXTURE.study.versions[0]!.data.slides.find((x) => x.sha256 === sha)!.slideKey;

  // The slide, by its made-up id.
  await go(page, '#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open slide/ }).click();
  await (await chooser).setFiles({ name: 'SL-0509.jpg', mimeType: 'image/jpeg', buffer: SLIDE });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
  // Before a review item is open, the panel says what the map needs.
  await expect(panel(page).getByText('Open a review item of a locked study on this slide')).toBeVisible();

  // The results, from the study's files loaded again.
  await go(page, '#/evaluate/study');
  await page.getByRole('button', { name: 'Open results', exact: true }).click();
  const anyway = page.getByRole('button', { name: 'Open results anyway' });
  await expect(page.getByTestId('results-reload').or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await page.getByLabel('Load again: Slide list').setInputFiles(csv('slides.csv'));
  await page.getByLabel('Load again: Reference', { exact: true }).setInputFiles(csv('reference.csv'));
  await page.getByLabel('Load again: Reference cells').setInputFiles(geojson('reference-cells.geojson'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(csv('product-a.csv'));
  await page.getByLabel('Load again: Cells of Product A').setInputFiles(geojson('product-a-cells.geojson'));
  await expect(page.getByTestId('results-reload')).toHaveCount(0);
  await expect(items(page).first()).toBeVisible({ timeout: 30_000 });

  // An item on the colon slide, opened, then its first look.
  const ids = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  const at = ids.findIndex((id) => id.includes(key));
  expect(at).toBeGreaterThanOrEqual(0);
  await items(page).nth(at).click();
  await queue(page).getByTestId('review-open').click();
  await expect(page.locator('main[data-view="pathology"]')).toBeVisible();
  await expect(bar(page).getByTestId('review-bar-status')).toHaveAttribute('data-ok', 'true');
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await expect(panel(page).getByText('Shown after the first look.')).toBeVisible();
  await bar(page).getByRole('button', { name: /^3\. / }).click();
  await expect(page.getByTestId('pathology-overlay-legend')).toContainText('Product 1');
  // The whole section, so every kind is on screen; the screenshots keep the item's region.
  if (fit) await page.getByRole('button', { name: 'Fit', exact: true }).click();

  // The map.
  await panel(page).getByRole('checkbox', { name: 'Show the agreement map' }).check();
  await expect(legend(page)).toBeVisible();
}

test('agreement map: the locked rule’s Agree, False alarm and Missed on the colon slide, each in its colour', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  test.setTimeout(240_000);
  await openItemWithMap(page, 'dark');
  await expect(legend(page).locator('[data-count="agree"]')).toHaveText('164');
  await expect(legend(page).locator('[data-count="false-alarm"]')).toHaveText('9');
  await expect(legend(page).locator('[data-count="missed"]')).toHaveText('6');
  await expect(legend(page)).toContainText('Not counted, as the plan says: 2 duplicates, 3 below the operating point.');
  // The reference and product outlines step aside while the map is on.
  const overlayLegend = page.getByTestId('pathology-overlay-legend');
  await expect(overlayLegend.getByRole('checkbox', { name: 'Reference' })).not.toBeChecked();
  await expect(overlayLegend.getByRole('checkbox', { name: 'Product 1' })).not.toBeChecked();
  await page.mouse.move(5, 5);
  for (const [kind, rgb] of Object.entries(COLOURS)) await expect.poll(() => ink(page, rgb), { message: kind, timeout: 20_000 }).toBeGreaterThan(20);

  // Off: the map goes, the outlines come back.
  await panel(page).getByRole('checkbox', { name: 'Show the agreement map' }).uncheck();
  await expect(legend(page)).toHaveCount(0);
  await expect(overlayLegend.getByRole('checkbox', { name: 'Reference' })).toBeChecked();
  await expect.poll(() => ink(page, COLOURS.agree)).toBe(0);
  const text = (await page.locator('body').innerText()).toLowerCase();
  for (const banned of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) expect(text, banned).not.toContain(banned);
  expect(errors).toEqual([]);
});

for (const theme of ['light', 'dark'] as const) {
  test(`agreement map in the ${theme} theme`, async ({ page }) => {
    test.skip(!process.env.PV_SHOTS, 'screenshots only');
    test.setTimeout(240_000);
    await openItemWithMap(page, theme, false);
    await page.mouse.move(5, 5);
    await expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-view', 'settled', { timeout: 30_000 });
    const dir = process.env.PV_SHOTS!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `pv7-agreement-${theme}.png`), await page.screenshot({ type: 'png' }));
  });
}
