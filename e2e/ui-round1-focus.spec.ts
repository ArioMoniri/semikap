import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * UI test round 1 (#270), the part about the frame: segmented controls and
 * clipped focus rings. Checked the way the tester found them, at 1024 and
 * 1440 px. No image is opened: these controls are on screen before one is.
 * The comparison is the app's own 24-case example table.
 */

type Theme = 'dark' | 'light';

async function useTheme(page: Page, theme: Theme) {
  await page.addInitScript((t) => window.localStorage.setItem('tamias-theme', t), theme);
}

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
    let fixed = cs.position === 'fixed';
    for (let a = el.parentElement; a && !fixed; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const b = a.getBoundingClientRect();
        // The padding box clips: inside the borders, and only along the axis that clips.
        const box = {
          left: s.overflowX === 'visible' ? -Infinity : b.left + a.clientLeft,
          top: s.overflowY === 'visible' ? -Infinity : b.top + a.clientTop,
          right: s.overflowX === 'visible' ? Infinity : b.left + a.clientLeft + a.clientWidth,
          bottom: s.overflowY === 'visible' ? Infinity : b.top + a.clientTop + a.clientHeight,
        };
        const c = cut(box, `${a.tagName.toLowerCase()}.${String(a.className).slice(0, 60)}`);
        if (c) return c;
      }
      fixed = s.position === 'fixed';
    }
    return '';
  });
}

/** Focus as the keyboard does (no pointer has been used), then check the ring. */
async function expectWholeRing(l: Locator, name: string) {
  await l.scrollIntoViewIfNeeded();
  // A key press first, so the browser draws the ring as it does for Tab after a click.
  await l.page().keyboard.press('Shift');
  await l.focus();
  expect(await ringClip(l), `${name}: focus ring`).toBe('');
}

/** WCAG contrast of two computed colours, alpha composited over `under`. */
function contrastOf(page: Page, a: string, b: string) {
  return page.evaluate(
    ([fg, bg]) => {
      const parse = (c: string) => {
        const m = c.match(/[\d.]+/g)!.map(Number);
        return { r: m[0]!, g: m[1]!, b: m[2]!, a: m[3] ?? 1 };
      };
      const B = parse(bg);
      const F = parse(fg);
      const over = (x: number, y: number) => x * F.a + y * (1 - F.a);
      const lum = (r: number, g: number, bb: number) => {
        const f = (v: number) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bb);
      };
      const l1 = lum(over(F.r, B.r), over(F.g, B.g), over(F.b, B.b));
      const l2 = lum(B.r, B.g, B.b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    },
    [a, b] as const,
  );
}

/**
 * A segmented control: each segment 24 px high or more, and the selected one
 * set off from the track at 3:1 (WCAG 1.4.11) by its fill or its border. The
 * unselected ones have neither, so the selected state is the only one marked.
 */
async function expectSegmented(page: Page, group: Locator, name: string) {
  await expect(group).toBeVisible();
  // Colours are read once the selection's colour transition has ended.
  await group.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const segs = group.getByRole('radio');
  const n = await segs.count();
  expect(n, name).toBeGreaterThan(1);
  const track = await group.evaluate((el) => getComputedStyle(el).backgroundColor);
  for (let i = 0; i < n; i++) {
    const s = segs.nth(i);
    const box = (await s.boundingBox())!;
    expect(box.height, `${name}: segment ${i + 1} height`).toBeGreaterThanOrEqual(24);
    expect(box.width, `${name}: segment ${i + 1} width`).toBeGreaterThanOrEqual(24);
    const { bg, border, borderWidth, checked } = await s.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        bg: cs.backgroundColor,
        border: cs.borderTopColor,
        borderWidth: parseFloat(cs.borderTopWidth) || 0,
        checked: el.getAttribute('aria-checked') === 'true',
      };
    });
    const fill = await contrastOf(page, bg, track);
    const edge = borderWidth > 0 ? await contrastOf(page, border, track) : 1;
    if (checked) {
      expect(Math.max(fill, edge), `${name}: selected segment against the track`).toBeGreaterThanOrEqual(3);
    } else {
      expect(Math.max(fill, edge), `${name}: unselected segment ${i + 1} is drawn like the track`).toBeLessThan(1.5);
    }
  }
}

const statisticsHeaders = ['Overlap (Dice)', 'Boundary error (HD95, mm)', 'Mean boundary error (ASSD, mm)'];

for (const width of [1024, 1440]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: width === 1024 ? 700 : 900 } });

    for (const theme of ['dark', 'light'] as const) {
      test(`segmented controls are 24 px high and the selected segment is 3:1 against the track, ${theme} (#270 finding 3)`, async ({ page }) => {
        await useTheme(page, theme);
        await page.goto('/#/review/radiology/open');
        const rad = page.getByRole('radiogroup', { name: 'Data source' });
        await expectSegmented(page, rad, 'Radiology data source');
        await rad.getByRole('radio', { name: 'Examples' }).click();
        await expectSegmented(page, rad, 'Radiology data source, Examples');

        await page.goto('/#/review/pathology/open');
        const path = page.getByRole('radiogroup', { name: 'Slide source' });
        await expectSegmented(page, path, 'Pathology slide source');

        await page.goto('/#/settings');
        await expectSegmented(page, page.getByRole('radiogroup', { name: 'Colour theme' }), 'Settings theme');
      });
    }

    test('both viewers draw the source control the same way (#270 finding 3)', async ({ page }) => {
      const measure = async (url: string, name: string) => {
        await page.goto(url);
        const g = page.getByRole('radiogroup', { name });
        await expect(g).toBeVisible();
        return g.evaluate((el) => {
          const panel = el.parentElement!.getBoundingClientRect();
          const r = el.getBoundingClientRect();
          const seg = el.querySelector('[role="radio"]')!.getBoundingClientRect();
          const pad = parseFloat(getComputedStyle(el.parentElement!).paddingLeft) + parseFloat(getComputedStyle(el.parentElement!).paddingRight);
          // The room each segment has beyond its label: the same share for every segment.
          const spare = Array.from(el.querySelectorAll('[role="radio"]')).map((b) => {
            const range = document.createRange();
            range.selectNodeContents(b);
            return b.getBoundingClientRect().width - range.getBoundingClientRect().width;
          });
          return {
            fills: Math.abs(r.width - (panel.width - pad)) < 1,
            height: r.height,
            segment: seg.height,
            evenSpare: Math.max(...spare) - Math.min(...spare) < 1.5,
          };
        });
      };
      const rad = await measure('/#/review/radiology/open', 'Data source');
      const path = await measure('/#/review/pathology/open', 'Slide source');
      expect(rad.fills, 'radiology control fills the row').toBe(true);
      expect(path.fills, 'pathology control fills the row').toBe(true);
      expect(rad.evenSpare, 'radiology segments share the spare room alike').toBe(true);
      expect(path.evenSpare, 'pathology segments share the spare room alike').toBe(true);
      expect(path.height).toBe(rad.height);
      expect(path.segment).toBe(rad.segment);
    });

    test('focus rings are whole: rail, step tabs, Manage downloads (#270 finding 7)', async ({ page }) => {
      await page.goto('/#/review/radiology/open');
      const rail = page.getByRole('navigation', { name: 'Workspaces' });
      for (const b of await rail.getByRole('button').all()) {
        await expectWholeRing(b, `rail ${await b.getAttribute('aria-label')}`);
      }
      for (const [viewer, label] of [
        ['radiology', 'Radiology steps'],
        ['pathology', 'Pathology steps'],
      ] as const) {
        await page.goto(`/#/review/${viewer}/open`);
        const tabs = page.getByRole('tablist', { name: label });
        await expect(tabs).toBeVisible();
        for (const t of await tabs.getByRole('tab').all()) {
          await expectWholeRing(t, `${viewer} tab ${await t.innerText()}`);
          const box = (await t.boundingBox())!;
          expect(box.width, `${viewer} tab ${await t.innerText()} width`).toBeGreaterThanOrEqual(24);
          expect(box.height, `${viewer} tab ${await t.innerText()} height`).toBeGreaterThanOrEqual(24);
        }
      }
      await page.goto('/#/review/radiology/open');
      await page.getByRole('radiogroup', { name: 'Data source' }).getByRole('radio', { name: 'Examples' }).click();
      const manage = page.getByRole('button', { name: /^Manage downloads/ });
      await expectWholeRing(manage, 'Manage downloads');
      // The top bar's Home button: 24 px high (finding 7 of the report).
      const logo = page.getByRole('button', { name: 'TAMIAS Home' });
      expect((await logo.boundingBox())!.height).toBeGreaterThanOrEqual(24);
      await expectWholeRing(logo, 'TAMIAS Home');
    });

    test('focus rings are whole: Statistics measure headers (#270 finding 7)', async ({ page }) => {
      await page.goto('/#/evaluate/new/review?example=segmentation');
      const setup = page.getByRole('region', { name: 'New comparison', exact: true });
      await expect(setup.getByText('Step 4 of 4')).toBeVisible({ timeout: 60_000 });
      await setup.getByRole('button', { name: /^Run comparison/ }).click();
      await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/, { timeout: 120_000 });
      await page.goto(page.url().replace(/summary$/, 'statistics'));
      for (const name of statisticsHeaders) {
        const header = page.getByRole('columnheader').getByRole('button', { name, exact: true }).first();
        await expect(header).toBeVisible();
        await expectWholeRing(header, `Statistics header ${name}`);
        await page.keyboard.press('Escape');
      }
    });
  });
}

/** A token's colour as the browser computes it (`--accent-fill` → rgb(47, 111, 214)). */
const tokenColour = (page: Page, name: string) =>
  page.evaluate((n) => `rgb(${getComputedStyle(document.documentElement).getPropertyValue(n).trim().split(/\s+/).join(', ')})`, name);

test.describe('the rest of the round 1 findings (#270)', () => {
  test('IDC at 1024 px: the panel heading stays on one line (report finding 14)', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await page.goto('/#/review/radiology/open');
    await page.getByRole('radiogroup', { name: 'Data source' }).getByRole('radio', { name: /IDC/ }).click();
    const heading = page.getByRole('heading', { name: 'Search the public archive (IDC)' });
    await expect(heading).toBeVisible();
    const lines = await heading.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
    });
    expect(lines).toBe(1);
    await expect(page.getByText('Image proxy checked when you search')).toBeVisible();
  });

  test('Monitor: the empty state has one primary action; Built in is plain text; disclosures use the chevron (report findings 15, 16)', async ({ page }) => {
    await page.goto('/#/monitor');
    const panel = page.getByTestId('monitoring-panel');
    const importButton = panel.getByRole('button', { name: 'Import exam records…' });
    await expect(importButton).toBeVisible();
    expect(await importButton.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await tokenColour(page, '--accent-fill'));

    await panel.getByRole('button', { name: 'Use the sample records' }).click();
    await expect(panel).toContainText('200 exams');
    await page.evaluate(() => (location.hash = '#/monitor/agreement'));
    const summary = panel.locator('summary', { hasText: 'Discordant exams' }).first();
    await expect(summary).toBeVisible();
    const marker = await summary.evaluate((el) => ({
      list: getComputedStyle(el).listStyleType,
      before: getComputedStyle(el, '::before').content,
    }));
    expect(marker.list, 'no browser triangle').toBe('none');
    expect(marker.before, 'a chevron is drawn').not.toBe('none');

    await page.evaluate(() => (location.hash = '#/monitor/alerts'));
    const builtIn = panel.getByText('Built in', { exact: true }).first();
    await expect(builtIn).toBeVisible();
    expect(await builtIn.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth) || 0)).toBe(0);
  });

  test('New comparison: an unchosen radio is drawn empty, not as a grey disc (report finding 18)', async ({ page }) => {
    await page.goto('/#/evaluate/new');
    const radio = page.getByRole('radio', { name: /^Segmentation/ });
    await expect(radio).toBeVisible();
    const look = await radio.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { appearance: cs.appearance, bg: cs.backgroundColor, image: cs.backgroundImage, border: cs.borderTopColor };
    });
    expect(look.appearance).toBe('none');
    expect(look.bg).toBe('rgba(0, 0, 0, 0)');
    expect(look.image).toBe('none');
    expect(look.border).toBe(await tokenColour(page, '--border-control'));
  });

  test('palette: workspace shortcuts are key chips (report finding 20)', async ({ page }) => {
    await page.goto('/#/home');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const field = palette.getByRole('combobox', { name: 'Search or run a command' });
    await expect(async () => {
      if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
      await expect(field).toBeFocused({ timeout: 1000 });
    }).toPass();
    await field.fill('comp');
    const chips = palette.getByRole('option').locator('kbd', { hasText: /Shift/ });
    await expect(chips.first()).toBeVisible();
  });

  test('the verdict card has one border, and opening the same example again does not ask to replace it (report findings 17, 19)', async ({ page }) => {
    await page.goto('/#/evaluate/new/review?example=segmentation');
    const setup = page.getByRole('region', { name: 'New comparison', exact: true });
    await expect(setup.getByText('Step 4 of 4')).toBeVisible({ timeout: 60_000 });
    // The same example again, from Home's link: nothing to replace, so no question.
    await page.evaluate(() => (location.hash = '#/home'));
    await page.getByTestId('home-example-compare').click();
    await expect(setup.getByText('Step 4 of 4')).toBeVisible({ timeout: 60_000 });
    const run = setup.getByRole('button', { name: /^Run comparison/ });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    // And the same address typed again, after a reload.
    await page.goto('/#/evaluate/new/review?example=segmentation');
    await expect(run).toBeEnabled({ timeout: 60_000 });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await setup.getByRole('button', { name: /^Run comparison/ }).click();
    await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/, { timeout: 120_000 });
    const table = page.getByTestId('comparison-answer').getByRole('table', { name: 'Headline measures' });
    const sides = await table.evaluate((el) => {
      const cs = getComputedStyle(el.parentElement!);
      return [cs.borderLeftWidth, cs.borderRightWidth, cs.borderBottomWidth];
    });
    expect(sides, 'no border of its own inside the bordered card').toEqual(['0px', '0px', '0px']);
  });
});
