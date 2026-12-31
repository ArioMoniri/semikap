import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/*
 * A correction made in review makes a new reference version (#287 PV8).
 *
 * D2's locked slide study (e2e/fixtures/pathology-locked-study.json), whose
 * fixed control is SL-0009, opened on the real example section
 * (examples/pathology/colon_he_cptac_coad.jpg, CPTAC-COAD via NCI IDC,
 * CC BY 4.0), as e2e/study-review.spec.ts does. On the slide the reviewer
 * calls the control's reference wrong; back under the results, the
 * correction is saved as reference version 2.
 *
 * Checked: the stored study's locked versions are the same bytes before and
 * after; the audit chain ends with a `reference.versioned` record for
 * version 2, linked to the lock; the results digest on the page is the
 * same; the version is still listed after a reload; the downloaded file
 * gives SL-0009 the corrected reference and no file or product name.
 *
 * PV_SHOTS=<dir> also saves the section in the light and the dark theme.
 */

const D2 = 'tests/fixtures/pathology-eval';
const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const SLIDE = readFileSync('examples/pathology/colon_he_cptac_coad.jpg');
const LOCKED = JSON.parse(readFileSync('e2e/fixtures/pathology-locked-study.json', 'utf8')) as {
  salt: string;
  study: { versions: { lockSha256: string; data: { slides: { slideKey: string; sha256: string }[] } }[] };
};
const file = (name: string, mimeType = 'text/csv') => ({ name, mimeType, buffer: readFileSync(`${D2}/${name}`) });
const queue = (page: Page) => page.getByTestId('review-queue');
const items = (page: Page) => queue(page).getByTestId('queue-items').locator('button[data-item]');
const bar = (page: Page) => page.getByTestId('review-bar');
const versions = (page: Page) => page.getByTestId('reference-versions');
const go = (page: Page, hash: string) => page.evaluate((h) => (location.hash = h), hash);

/** The profile's stored studies, as IndexedDB holds them. */
async function stored(page: Page): Promise<{ studies: { versions: unknown[]; audit: { kind: string; data: Record<string, unknown> }[] }[] }> {
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  return page.evaluate(
    (key) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('tamias-profile-data', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction('kv').objectStore('kv').get(key);
          get.onsuccess = () => resolve(get.result);
          get.onerror = () => reject(get.error);
        };
      }),
    `tamias.data.studies.v1__u_${profile}`,
  ) as never;
}

async function loadFilesAgain(page: Page): Promise<void> {
  await page.getByLabel('Load again: Slide list').setInputFiles(file('slides.csv'));
  await page.getByLabel('Load again: Reference').setInputFiles(file('reference.csv'));
  await page.getByLabel('Load again: Scores of Product A').setInputFiles(file('product-a.csv'));
  await page.getByLabel('Load again: Scores of Product B').setInputFiles(file('product-b.tsv', 'text/tab-separated-values'));
  await expect(items(page)).toHaveCount(2);
}

async function seed(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript((t) => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
    localStorage.setItem('tamias-theme', t);
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await page.goto('/#/evaluate/study');
  await expect(page.getByTestId('study-cases').or(page.getByTestId('plan-versions'))).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, SALT] as const);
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
}

test('a correction in review is saved as reference version 2; the locked study does not change', async ({ page }) => {
  test.setTimeout(240_000);
  expect(LOCKED.salt).toBe(SALT);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await seed(page, 'dark');
  const lock = LOCKED.study.versions[0]!.lockSha256;
  const colonKey = LOCKED.study.versions[0]!.data.slides.find((x) => x.sha256 === createHash('sha256').update(SLIDE).digest('hex'))!.slideKey;
  const lockedBytes = JSON.stringify((await stored(page)).studies[0]!.versions);

  // The colon section, opened as SL-0009.
  await go(page, '#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open slide/ }).click();
  await (await chooser).setFiles({ name: 'SL-0009.jpg', mimeType: 'image/jpeg', buffer: SLIDE });
  await expect(page.getByTestId('locked-slide-check')).toHaveText('This file matches the slide list of a locked study.');

  // The results and the queue.
  await go(page, '#/evaluate/study');
  await page.getByRole('button', { name: 'Open results', exact: true }).click();
  await page.getByRole('button', { name: 'Open results anyway' }).click();
  await loadFilesAgain(page);
  const digest = await page.locator('[data-result="version"][data-version="1"]').getByTestId('v1-results-digest').innerText();
  await expect(versions(page).getByRole('list', { name: 'Reference versions' }).getByRole('listitem')).toHaveText([/^Version 1: the locked reference/]);
  await expect(versions(page).getByTestId('reference-pending')).toHaveText('No new corrections to save.');
  await expect(versions(page).getByRole('button', { name: /^Save as reference version/ })).toHaveCount(0);

  // On the slide: the control's reference is wrong.
  const ids = await items(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('data-item')!));
  const control = ids.indexOf(`unit:control:-:${colonKey}`);
  await items(page).nth(control).click();
  await queue(page).getByTestId('review-open').click();
  await expect(bar(page).getByTestId('review-bar-status')).toHaveAttribute('data-ok', 'true');
  await bar(page).getByRole('button', { name: '3. Cannot tell' }).click();
  await bar(page).getByRole('button', { name: '2. Reference wrong' }).click();
  await expect(bar(page).getByRole('button', { name: '2. Reference wrong' })).toHaveAttribute('aria-pressed', 'true');

  // Back under the results: one correction to save; saved as version 2.
  await go(page, '#/evaluate/study');
  await expect(versions(page).getByTestId('reference-pending')).toHaveText('Review now asks for 1 correction, not saved yet.');
  await versions(page).getByRole('button', { name: 'Save as reference version 2' }).click();
  await expect(versions(page).getByRole('status')).toHaveText('Saved as reference version 2. The locked reference did not change.');
  const list = versions(page).getByRole('list', { name: 'Reference versions' }).getByRole('listitem');
  await expect(list).toHaveText([/^Version 1: the locked reference/, /^Version 2: 1 correction, saved by .+ on \d{4}-\d\d-\d\d/]);
  await expect(versions(page).getByTestId('reference-pending')).toHaveText('No new corrections to save.');

  // The locked versions are the same bytes; the audit chain records version 2, linked to the lock; the digest is the same.
  const after = (await stored(page)).studies[0]!;
  expect(JSON.stringify(after.versions)).toBe(lockedBytes);
  const rec = after.audit[after.audit.length - 1]!;
  expect(rec.kind).toBe('reference.versioned');
  expect(rec.data).toMatchObject({ lockSha256: lock, number: 2, parentSha256: lock, corrections: [{ target: 'unit', unitId: expect.any(String), change: expect.any(String) }] });
  await expect(page.locator('[data-result="version"][data-version="1"]').getByTestId('v1-results-digest')).toHaveText(digest);

  // The file: SL-0009's reference corrected, the others as locked, no file or product name.
  const download = page.waitForEvent('download');
  await versions(page).getByRole('button', { name: 'Download reference version 2' }).click();
  const d = await download;
  expect(d.suggestedFilename()).toMatch(/^reference-v2-[0-9a-f]{12}\.json$/);
  const body = readFileSync(await d.path(), 'utf8');
  const json = JSON.parse(body) as { number: number; sha256: string; references: { unitId: string; positive: boolean | null }[]; corrections: { unitId: string; change: string }[] };
  expect(json.number).toBe(2);
  expect(json.sha256).toBe(rec.data.sha256);
  const corrected = json.corrections[0]!;
  const unit = json.references.find((r) => r.unitId === corrected.unitId)!;
  expect(unit.positive).toBe(corrected.change === 'negative-to-positive');
  expect(body).not.toMatch(/colon_he_cptac_coad|Product A|Product B|product-a|reference\.csv/);

  if (process.env.PV_SHOTS) {
    mkdirSync(process.env.PV_SHOTS, { recursive: true });
    await versions(page).scrollIntoViewIfNeeded();
    writeFileSync(join(process.env.PV_SHOTS, 'pv8-reference-versions-dark.png'), await queue(page).screenshot({ type: 'png' }));
  }

  // After a reload, with the files loaded again: version 2 is still listed, nothing new to save.
  await page.reload();
  await go(page, '#/evaluate/study');
  await expect(page.getByTestId('results-reload')).toBeVisible();
  await loadFilesAgain(page);
  await expect(versions(page).getByRole('list', { name: 'Reference versions' }).getByRole('listitem')).toHaveCount(2);
  await expect(versions(page).getByTestId('reference-pending')).toHaveText('No new corrections to save.');
  expect(errors).toEqual([]);
});

test('reference versions in the light theme', async ({ page }) => {
  test.skip(!process.env.PV_SHOTS, 'screenshots only');
  await seed(page, 'light');
  await page.getByRole('button', { name: 'Open results', exact: true }).click();
  await page.getByRole('button', { name: 'Open results anyway' }).click();
  await loadFilesAgain(page);
  await items(page).first().click();
  await versions(page).scrollIntoViewIfNeeded();
  writeFileSync(join(process.env.PV_SHOTS!, 'pv8-reference-versions-light.png'), await queue(page).screenshot({ type: 'png' }));
});
