/**
 * #258 D2: a slide opened in the viewer is checked against the slide list of
 * a locked study. The slide is the real example section
 * (examples/pathology/colon_he_cptac_coad.jpg, CPTAC-COAD via NCI IDC, CC BY
 * 4.0). The study is the made-up pseudonymous one in
 * tests/fixtures/pathology-eval, locked with a known salt that the test
 * gives the profile, and written to the profile's study store as the app
 * stores it.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { wideGamutTestProfile } from './fixtures/icc';
import { realJpegTiledSlide } from './fixtures/real-jpeg-slide';

const SLIDE = readFileSync('examples/pathology/colon_he_cptac_coad.jpg');
/**
 * The locked study and the salt its pseudonyms were made with. Built by
 * tests/pathology.slide-study.test.ts from tests/fixtures/pathology-eval,
 * which checks this file is exactly that study.
 */
const FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-locked-study.json', 'utf8')) as { salt: string; study: unknown };
/**
 * The same made-up study, with the plan applying the slide's colour profile
 * (#286) and SL-0009 listed with the SHA-256 of the section as JPEG tiles
 * with an embedded profile (realJpegTiledSlide). Built by the same test file.
 */
const PROFILE_FIXTURE = JSON.parse(readFileSync('e2e/fixtures/pathology-locked-study-profile.json', 'utf8')) as { salt: string; study: unknown };

/** Open pathology, give the active profile a known salt, and store the locked study. */
async function seed(page: Page, fixture = FIXTURE) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(page.getByTestId('pathology-viewer')).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem('tamias.activeProfile.v1'));
  expect(profile).toBeTruthy();
  // The profile's salt is read each time a pseudonym is made, so the study's pseudonyms apply from now on.
  await page.evaluate(([id, salt]) => localStorage.setItem(`tamias.monitor.salt.v1__u_${id}`, salt), [profile!, fixture.salt] as const);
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
    [profile!, { schema: 'tamias.studies.v1', audit: 'tamias.audit.v1', studies: [fixture.study], index: [] }] as const,
  );
}

async function openLocal(page: Page, name: string) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open slide/ }).click();
  await (await chooser).setFiles({ name, mimeType: 'image/jpeg', buffer: SLIDE });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
}

test('a file opened under a listed slide id with another SHA-256 shows the mismatch message', async ({ page }) => {
  await seed(page);
  // SL-0001 is listed with the SHA-256 of a crop of this section, not of the section itself.
  await openLocal(page, 'SL-0001.jpg');
  await expect(page.getByRole('alert').filter({ hasText: 'not the slide the locked study was planned on' })).toBeVisible();
  await expect(page.getByTestId('locked-slide-check')).toHaveText(
    'This file is not the slide the locked study was planned on: its SHA-256 differs from the one in the study’s slide list. Check that you opened the right file.',
  );
});

test('the slide the study was locked on matches, and no mismatch is shown', async ({ page }) => {
  await seed(page);
  await openLocal(page, 'SL-0009.jpg');
  await expect(page.getByTestId('locked-slide-check')).toHaveText('This file matches the slide list of a locked study.');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test("a slide of a locked study opens with the colour-profile switch locked to the plan's setting (#286)", async ({ page }) => {
  await seed(page, PROFILE_FIXTURE);
  const tiled = Buffer.from(await realJpegTiledSlide({ iccProfile: wideGamutTestProfile() }));
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open slide/ }).click();
  await (await chooser).setFiles({ name: 'SL-0009.tif', mimeType: 'application/octet-stream', buffer: tiled });
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('2,560 × 1,024 px');
  await expect(page.getByTestId('locked-slide-check')).toHaveText('This file matches the slide list of a locked study.');
  // The plan applies the profile: the switch is on and cannot be turned off.
  const display = page.getByRole('group', { name: 'Slide display' });
  const profileSwitch = display.getByRole('switch', { name: /Apply the slide's colour profile/ });
  await expect(profileSwitch).toBeChecked();
  await expect(profileSwitch).toBeDisabled();
  await expect(display.getByTestId('colour-profile-note')).toHaveText('Set by the locked study plan.');
  await page.getByRole('button', { name: 'Show details' }).click();
  await expect(page.getByTestId('slide-colour-profile')).toContainText('applied');
  await expect(page.getByTestId('slide-colour-profile')).not.toContainText('not applied');
  // The sliders stay free.
  await expect(display.getByLabel('Brightness')).toBeEnabled();
});
