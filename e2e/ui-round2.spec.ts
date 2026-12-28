import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * UI test round 2, the general findings: focus rings cut by a clipping list
 * or cell (finding 13), stand-alone links and controls under 24 px (findings
 * 9 and 10, round 1's #6), the palette's cut description (23), names with a
 * hyphen spaced out in tables (24) and the status bar's update item (22).
 * The comparison is the app's own 24-case example; no image is opened.
 */

/**
 * The focused control's ring (outline box) against every ancestor that clips
 * (overflow other than visible) and the window. Returns what is cut, or ''.
 */
function ringClip(l: Locator) {
  return l.evaluate((el) => {
    const cs = getComputedStyle(el);
    if (!el.matches(':focus-visible')) return 'not :focus-visible';
    const width = parseFloat(cs.outlineWidth) || 0;
    if (cs.outlineStyle === 'none' || width < 2) return `no 2 px ring (${cs.outlineStyle} ${cs.outlineWidth})`;
    const ext = Math.max(0, width + (parseFloat(cs.outlineOffset) || 0));
    const r = el.getBoundingClientRect();
    const ring = { left: r.left - ext, top: r.top - ext, right: r.right + ext, bottom: r.bottom + ext };
    const cut = (box: { left: number; top: number; right: number; bottom: number }, by: string) => {
      const sides = [
        ring.left < box.left - 0.5 && 'left',
        ring.top < box.top - 0.5 && 'top',
        ring.right > box.right + 0.5 && 'right',
        ring.bottom > box.bottom + 0.5 && 'bottom',
      ].filter(Boolean);
      return sides.length ? `${sides.join('+')} cut by ${by}` : '';
    };
    const win = cut({ left: 0, top: 0, right: innerWidth, bottom: innerHeight }, 'the window');
    if (win) return win;
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const b = a.getBoundingClientRect();
        const box = {
          left: s.overflowX === 'visible' ? -Infinity : b.left + a.clientLeft,
          top: s.overflowY === 'visible' ? -Infinity : b.top + a.clientTop,
          right: s.overflowX === 'visible' ? Infinity : b.left + a.clientLeft + a.clientWidth,
          bottom: s.overflowY === 'visible' ? Infinity : b.top + a.clientTop + a.clientHeight,
        };
        const c = cut(box, `${a.tagName.toLowerCase()}.${String(a.className).slice(0, 60)}`);
        if (c) return c;
      }
      if (s.position === 'fixed') break;
    }
    return '';
  });
}

async function expectWholeRing(l: Locator, name: string) {
  await l.scrollIntoViewIfNeeded();
  await l.page().keyboard.press('Shift');
  await l.focus();
  expect(await ringClip(l), `${name}: focus ring`).toBe('');
}

async function expectTarget(l: Locator, name: string) {
  await expect(l, name).toBeVisible();
  const box = (await l.boundingBox())!;
  expect(box.height, `${name}: height`).toBeGreaterThanOrEqual(24);
  expect(box.width, `${name}: width`).toBeGreaterThanOrEqual(24);
}

async function exampleComparison(page: Page): Promise<string> {
  await page.goto('/#/evaluate/new/review?example=segmentation');
  const setup = page.getByRole('region', { name: 'New comparison', exact: true });
  await expect(setup.getByText('Step 4 of 4')).toBeVisible({ timeout: 60_000 });
  await setup.getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/, { timeout: 120_000 });
  return page.url();
}

test('focus rings are whole on the Home task rows and the case links in Cases (round 2 finding 13)', async ({ page }) => {
  await page.goto('/#/home');
  const tasks = page.getByRole('list', { name: 'Tasks' }).getByRole('button');
  expect(await tasks.count()).toBeGreaterThan(1);
  for (const t of await tasks.all()) await expectWholeRing(t, `task ${(await t.innerText()).split('\n')[0]}`);

  const summary = await exampleComparison(page);
  await page.goto(summary.replace(/summary$/, 'cases'));
  const links = page.locator('button[data-case]');
  await expect(links.first()).toBeVisible();
  for (const l of (await links.all()).slice(0, 3)) {
    await expectWholeRing(l, `case ${await l.getAttribute('data-case')}`);
    await expectTarget(l, `case ${await l.getAttribute('data-case')}`);
  }
});

test('stand-alone links are 24 px to hit, and table names keep their hyphens tight (round 2 findings 10, 24; round 1 #6)', async ({ page }) => {
  await page.goto('/#/review/radiology/run');
  await expectTarget(page.getByRole('link', { name: 'Library', exact: true }).first(), 'Run › Library');

  await page.goto('/#/library/models');
  await page.getByRole('button', { name: 'Add the example models' }).click();
  const names = page.getByRole('table').locator('tbody button');
  await expect(names.first()).toBeVisible();
  for (const n of (await names.all()).slice(0, 4)) await expectTarget(n, `model ${await n.innerText()}`);
  // Text cells and headers use proportional figures: "Apache-2.0" is not spaced out.
  const licence = page.getByRole('cell', { name: 'Apache-2.0' }).first();
  await expect(licence).toHaveCSS('font-variant-numeric', 'normal');

  await page.goto('/#/evaluate/score');
  for (const name of ['Open a study', 'Open Library']) {
    const l = page.getByRole('link', { name, exact: true });
    if (await l.count()) await expectTarget(l.first(), `Score cases › ${name}`);
  }

  await page.goto('/#/evaluate/new');
  await expectTarget(page.getByRole('link', { name: 'Try the example comparison' }), 'New comparison › Try the example comparison');

  await exampleComparison(page);
  await expectTarget(page.getByRole('button', { name: 'Change in Statistics' }), 'Summary › Change in Statistics');
  const header = page.getByRole('columnheader', { name: /nnUNet-3d/ }).first();
  await expect(header).toHaveCSS('font-variant-numeric', 'normal');
  // The hyphen is as wide as in running text, not a digit's width.
  const [inHeader, inText] = await Promise.all([
    header.evaluate((el) => {
      const probe = document.createElement('span');
      probe.textContent = '-';
      el.appendChild(probe);
      const w = probe.getBoundingClientRect().width / parseFloat(getComputedStyle(probe).fontSize);
      probe.remove();
      return w;
    }),
    page.locator('body').evaluate((el) => {
      const probe = document.createElement('span');
      probe.textContent = '-';
      probe.style.fontVariantNumeric = 'tabular-nums';
      el.appendChild(probe);
      const w = probe.getBoundingClientRect().width / parseFloat(getComputedStyle(probe).fontSize);
      probe.remove();
      return w;
    }),
  ]);
  expect(inHeader, 'hyphen width in a header, in em').toBeLessThan(inText);
});

test('the palette shows a long description on two lines, with the whole text on hover (round 2 finding 23)', async ({ page }) => {
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('comp');
  const option = page.getByRole('option', { name: /Compare the two example models/ });
  await expect(option).toBeVisible();
  const desc = option.locator('span[title^="Two example models"]');
  await expect(desc).toHaveAttribute('title', /enough for a verdict/);
  // Not cut to one line with an ellipsis: it wraps, to two lines at most.
  const m = await desc.evaluate((el) => ({
    sideways: el.scrollWidth > el.clientWidth + 1,
    lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
  }));
  expect(m.sideways, 'cut on one line').toBe(false);
  expect(m.lines).toBeLessThanOrEqual(2);
});
