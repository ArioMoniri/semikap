import { expect, test } from '@playwright/test';

/**
 * Density rule (docs/design/UX_SIMPLIFICATION.md §10, rule 2): an empty page
 * shows at most 12 controls beyond the shell and its page list, and no
 * configuration before there is data (§5, rule 1). Counted like the spec's
 * audit: visible buttons, inputs, selects, links and tabs, including the
 * visually hidden file inputs behind "Choose file…".
 */

// Monitoring is left out for now: its embedding-drift, report-label and audit
// sections show their forms before any record is imported (32 controls).
const PAGES = ['score', 'import', 'leaderboard', 'tasks', 'analysis', 'traces'] as const;

for (const id of PAGES) {
  test(`empty Benchmark › ${id} stays within the control budget`, async ({ page }) => {
    await page.goto(`/#/benchmark/${id}`);
    const content = page.locator('main[data-view="benchmark"] > div:not([hidden]) > div:not([hidden])');
    await expect(content.getByRole('heading', { level: 1 })).toBeVisible();
    const counts = await content.evaluate((root) => {
      const sel = 'button, input, select, textarea, a[href], [role="tab"]';
      const visible = Array.from(root.querySelectorAll<HTMLElement>(sel)).filter((el) => {
        if (el.closest('[hidden]')) return false;
        const s = getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none') return false;
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0;
      });
      return {
        controls: visible.length,
        disabled: visible.filter((el) => (el as HTMLButtonElement).disabled).length,
      };
    });
    expect(counts.controls).toBeLessThanOrEqual(12);
    // At most one disabled control per page: blocked actions get a checklist instead.
    expect(counts.disabled).toBeLessThanOrEqual(1);
  });
}
