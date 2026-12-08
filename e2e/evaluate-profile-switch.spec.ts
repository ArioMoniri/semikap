import { expect, test, type Page } from '@playwright/test';

/**
 * New comparison after a profile switch: the draft is per profile, and the
 * page and the address always show the same step.
 */

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

/** The step the page shows, and the step the address names. */
async function shownAndAddressed(page: Page): Promise<[string, string]> {
  const shown = (await setup(page).getByText(/^Step \d of 4$/).textContent()) ?? '';
  const step = new URL(page.url()).hash.match(/^#\/evaluate\/new\/([a-z]+)/)?.[1] ?? '';
  return [shown, step];
}

const STEP_NUMBER: Record<string, string> = { type: 'Step 1 of 4', cases: 'Step 2 of 4', models: 'Step 3 of 4', review: 'Step 4 of 4' };

async function expectAgree(page: Page) {
  await expect(async () => {
    const [shown, step] = await shownAndAddressed(page);
    expect(shown).toBe(STEP_NUMBER[step]);
  }).toPass({ timeout: 5000 });
}

test('after a profile switch, New comparison and its address agree, and a link with a kind opens that step', async ({ page }) => {
  const go = async (hash: string) => {
    if (new URL(page.url()).hash === hash) {
      await page.evaluate(() => void (window.location.hash = '#/home'));
      await expect(page).toHaveURL(/#\/home$/);
    }
    await page.evaluate((h) => void (window.location.hash = h), hash);
  };
  // A busy page: while __hashDelay is set, the app hears of an address change
  // that much later, as when its main thread is still busy with a profile
  // switch. The race this checks then happens every time.
  await page.addInitScript(() => {
    const w = window as unknown as { __hashDelay?: number };
    const add = window.addEventListener.bind(window);
    window.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
      if (type !== 'hashchange' || typeof fn !== 'function') return add(type, fn, opts);
      return add(type, (e: Event) => (w.__hashDelay ? setTimeout(() => fn(e), w.__hashDelay) : fn(e)), opts);
    }) as typeof window.addEventListener;
  });
  const hashDelay = (ms: number) => page.evaluate((d) => void ((window as unknown as { __hashDelay?: number }).__hashDelay = d), ms);
  await page.goto('/#/home');
  await go('#/evaluate/new/cases?kind=foundation');
  await expect(setup(page).getByText('Step 2 of 4')).toBeVisible();
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);

  // A new profile: its own (empty) draft, at a step the address names.
  await page.getByRole('button', { name: /^Profile: / }).click();
  const profiles = page.getByRole('dialog', { name: 'Profiles' });
  await profiles.getByLabel('New profile name').fill('Reader2');
  await hashDelay(1500);
  // A link opened at once, while the new profile's results are still read, is
  // honoured: the redirect for its empty draft must not replace it.
  await profiles.getByRole('button', { name: 'Create profile' }).evaluate((b: HTMLElement) => {
    b.click();
    window.location.hash = '#/evaluate/new/cases?kind=foundation';
  });
  await expect(page.getByRole('button', { name: 'Profile: Reader2' })).toBeVisible();
  await expect(setup(page).getByText('Step 2 of 4')).toBeVisible();
  await hashDelay(0);
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await expect(setup(page).getByRole('listitem').first()).toContainText('Foundation');
  await expectAgree(page);

  // A switch with nothing opened after it: the new profile's draft and the address agree.
  await page.getByRole('button', { name: /^Profile: / }).click();
  await profiles.getByLabel('New profile name').fill('Reader3');
  await profiles.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('button', { name: 'Profile: Reader3' })).toBeVisible();
  await expect(setup(page).getByText('Step 1 of 4')).toBeVisible();
  await expectAgree(page);

  // And back in Local, its draft (foundation, at Cases) with the address following.
  await page.getByRole('button', { name: /^Profile: / }).click();
  await profiles.getByRole('button', { name: 'Local', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Profile: Local' })).toBeVisible();
  await expectAgree(page);
  await go('#/evaluate/new/cases?kind=foundation');
  await expect(setup(page).getByText('Step 2 of 4')).toBeVisible();
  await expectAgree(page);
});

/** Every address seen over `ms` (sampled every 100 ms): a hidden Evaluate must not move it. */
async function addressesOver(page: Page, ms = 2000): Promise<string[]> {
  const seen = new Set<string>();
  for (let t = 0; t < ms; t += 100) {
    seen.add(new URL(page.url()).hash);
    await page.waitForTimeout(100);
  }
  return [...seen];
}

const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const libraryShown = (page: Page) => page.locator('main[data-view="library"]:not([hidden])');

test('after a reload, a hidden Evaluate leaves the address and the view, and then shows a step it can', async ({ page }) => {
  // The setup at step 3 on images: after a reload the files are gone, so step 3 cannot be shown.
  await page.goto('/#/evaluate/new/cases?kind=segmentation&source=images');
  await setup(page).getByRole('button', { name: 'Images', exact: true }).setInputFiles('examples/CT_AVM.nii.gz');
  await setup(page).getByRole('button', { name: 'Reference masks', exact: true }).setInputFiles('examples/CT_AVM.nii.gz');
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);

  await page.evaluate(() => void (window.location.hash = '#/library/models'));
  await expect(page).toHaveURL(/#\/library\/models$/);
  // Reading the profile's saved results and traces (browser storage) takes 1.5 s after the
  // reload, so Evaluate is left before its setup has checked the step: the check, and any
  // redirect, then happens while Evaluate is hidden.
  await page.addInitScript(() => {
    const getDirectory = StorageManager.prototype.getDirectory;
    StorageManager.prototype.getDirectory = function (this: StorageManager) {
      return new Promise<void>((done) => setTimeout(done, 1500)).then(() => getDirectory.call(this));
    };
  });
  await page.reload();
  await expect(libraryShown(page)).toBeVisible();
  await rail(page).getByRole('button', { name: 'Evaluate' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);
  await rail(page).getByRole('button', { name: 'Library' }).click();
  await expect(libraryShown(page)).toBeVisible();
  expect(await addressesOver(page, 3000)).toEqual(['#/library/models']);
  await expect(libraryShown(page)).toBeVisible();

  // Opened afterwards, Evaluate shows the step the draft can reach, and the address names it.
  await rail(page).getByRole('button', { name: 'Evaluate' }).click();
  await expect(setup(page).getByText('Step 2 of 4')).toBeVisible();
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
});

test('a profile switch with another view on screen leaves the address and the view, and Evaluate then shows a step it can', async ({ page }) => {
  await page.goto('/#/evaluate/new/cases?kind=foundation');
  await expect(setup(page).getByText('Step 2 of 4')).toBeVisible();
  // The link's choice is applied, then dropped from the address.
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await rail(page).getByRole('button', { name: 'Library' }).click();
  await expect(libraryShown(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/library\/models$/);

  // The new profile's draft is empty, so step 2 cannot be shown for it.
  await page.getByRole('button', { name: /^Profile: / }).click();
  const profiles = page.getByRole('dialog', { name: 'Profiles' });
  await profiles.getByLabel('New profile name').fill('Reader2');
  await profiles.getByRole('button', { name: 'Create profile' }).click();
  await expect(page.getByRole('button', { name: 'Profile: Reader2' })).toBeVisible();
  if (await profiles.isVisible()) await page.keyboard.press('Escape');
  expect(await addressesOver(page)).toEqual(['#/library/models']);
  await expect(libraryShown(page)).toBeVisible();

  await rail(page).getByRole('button', { name: 'Evaluate' }).click();
  await expect(setup(page).getByText('Step 1 of 4')).toBeVisible();
  await expect(page).toHaveURL(/#\/evaluate\/new\/type$/);
});
