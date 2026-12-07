import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * The crash log (src/lib/diagnostics/crash-log.ts): uncaught errors are kept,
 * scrubbed, under Settings > Crash reports, can be saved as JSON and cleared,
 * and a session that ended without closing is reported on the next start.
 */

async function openCrashReports(page: Page) {
  await page.keyboard.press('Alt+Shift+0');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Privacy and audit' }).click();
  return page.locator('#settings-privacy');
}

test('uncaught errors are kept scrubbed, saved as JSON and cleared', async ({ page }) => {
  await page.addInitScript(() => {
    // Save through a download, not the file system access picker.
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeVisible();

  await page.evaluate(() => {
    setTimeout(() => {
      throw new TypeError('Cannot read /Users/jane/Scans/DOE^JANE/ct_001.nii.gz (UID 1.2.840.113619.2.55.3.6046)');
    }, 0);
    void Promise.reject(new Error('IDC request for MRN 12345678 failed'));
  });

  const privacy = await openCrashReports(page);
  const list = privacy.getByRole('list', { name: 'Crash reports' });
  await expect(list.getByTestId('crash-entry')).toHaveCount(2);
  await expect(list).toContainText('Uncaught error');
  await expect(list).toContainText('TypeError: Cannot read ~/<path> (UID <uid>)');
  await expect(list).toContainText('Unhandled rejection');
  await expect(list).toContainText('IDC request for MRN <number> failed');
  await expect(list).not.toContainText(/jane|113619|12345678/i);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    privacy.getByRole('button', { name: 'Save report' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^tamias-crash-report-.*\.json$/);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8')) as {
    schema: string;
    entries: Array<{ source: string; message: string; route?: string }>;
    environment: { userAgent?: string };
  };
  expect(report.schema).toBe('tamias.crash-report.v1');
  expect(report.entries.map((e) => e.source).sort()).toEqual(['error', 'unhandled-rejection']);
  expect(report.environment.userAgent).toBeTruthy();
  expect(JSON.stringify(report)).not.toMatch(/jane|113619|12345678/i);

  await privacy.getByRole('button', { name: /^Clear$/ }).click();
  await expect(privacy.getByText('No crashes recorded.')).toBeVisible();
  await expect(privacy.getByRole('button', { name: 'Save report' })).toBeDisabled();
});

test('a session that ended without closing is reported on the next start', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    const now = Date.now();
    localStorage.setItem(
      'tamias-live-sessions',
      JSON.stringify({
        crashed: { startedAt: now - 600_000, lastBeat: now - 40_000, state: 'active', route: '/pathology', appVersion: 'test' },
      })
    );
  });
  await page.goto('/');
  await expect(page.getByText('TAMIAS closed unexpectedly last time.', { exact: false })).toBeVisible({ timeout: 10_000 });

  const privacy = await openCrashReports(page);
  const entry = privacy.getByRole('list', { name: 'Crash reports' }).getByTestId('crash-entry');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Closed unexpectedly');
  await expect(entry).toContainText('last screen /pathology');

  // A reload is a clean close: nothing new is reported.
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeVisible();
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('tamias-crash-log') ?? '{"entries":[]}').entries.length);
  expect(after).toBe(1);
});
