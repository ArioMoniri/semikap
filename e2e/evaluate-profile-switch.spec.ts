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
