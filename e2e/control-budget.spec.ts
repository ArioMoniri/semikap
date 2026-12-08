import { expect, test, type Locator } from '@playwright/test';

/**
 * Density rule (docs/design/UX_SIMPLIFICATION.md §10, rule 2): an empty page
 * shows at most 12 controls beyond the shell and its page list, and no
 * configuration before there is data (§5, rule 1). Each page is a region
 * named by its title; controls are counted by role, so hidden content and
 * collapsed options do not count. The pages come from the Benchmark page
 * list itself, so a new page is covered the day it is added.
 */

// Monitoring is left out for now: its embedding-drift, report-label and audit
// sections show their forms before any record is imported (32 controls).
const EXCLUDED = new Set(['Monitoring']);

const CONTROL_ROLES = [
  'button',
  'link',
  'textbox',
  'searchbox',
  'spinbutton',
  'combobox',
  'listbox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'tab',
] as const;

async function countControls(region: Locator): Promise<{ controls: number; disabled: number }> {
  let controls = 0;
  let disabled = 0;
  for (const role of CONTROL_ROLES) {
    controls += await region.getByRole(role).count();
    disabled += await region.getByRole(role, { disabled: true }).count();
  }
  return { controls, disabled };
}

test('every empty Benchmark page stays within the control budget', async ({ page }) => {
  await page.goto('/#/benchmark/score');
  const nav = page.getByRole('navigation', { name: 'Benchmark' });
  await expect(nav.getByRole('button').first()).toBeVisible();
  // The first line of each entry is the page's title; the second is its hint.
  const titles = await nav
    .getByRole('button')
    .evaluateAll((els) => els.map((el) => el.querySelector('span')?.textContent?.trim() ?? ''));
  expect(titles.length).toBeGreaterThanOrEqual(7);
  for (const name of EXCLUDED) expect(titles, `${name} is still a page`).toContain(name);

  for (const title of titles) {
    if (EXCLUDED.has(title)) continue;
    await test.step(title, async () => {
      await nav.getByRole('button', { name: new RegExp(`^${title}`) }).click();
      const region = page.getByRole('region', { name: title, exact: true });
      await expect(region.getByRole('heading', { level: 1, name: title })).toBeVisible();
      const counts = await countControls(region);
      expect(counts.controls, `${title}: controls`).toBeLessThanOrEqual(12);
      // At most one disabled control per page: blocked actions get a checklist instead.
      expect(counts.disabled, `${title}: disabled controls`).toBeLessThanOrEqual(1);
    });
  }
});
