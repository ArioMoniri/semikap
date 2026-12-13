import { readFileSync } from 'node:fs';
import { expect, test, type Frame, type Locator, type Page } from '@playwright/test';
import { addModelInReview, example, openCtAvm, waitForViewer } from './fixtures/ohif';

/**
 * Shell helpers (#136): the measurements list in Review › Radiology ›
 * Details with its downloads, and the time left on a model run in the
 * status bar.
 */

/** A measurement as the viewer holds it; the list must show the same ones. */
interface ViewerMeasurement {
  toolName: string;
  label: string;
  /** The first line of the value the viewer draws next to the mark ("37.9 mm"). */
  primary: string;
}

async function viewerMeasurements(frame: Frame): Promise<ViewerMeasurement[]> {
  return frame.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    return w.services.measurementService.getMeasurements().map((m: Record<string, unknown>) => {
      const text = m.displayText as { primary?: string[] } | string[] | string | undefined;
      const primary = Array.isArray(text) ? text[0] : typeof text === 'string' ? text : text?.primary?.[0];
      return { toolName: String(m.toolName ?? ''), label: String(m.label ?? ''), primary: String(primary ?? '') };
    });
  });
}

async function pickTool(frame: Frame, toolName: string): Promise<void> {
  await frame.evaluate((name) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).commandsManager.runCommand('setToolActiveToolbar', { toolName: name });
  }, toolName);
}

/** The viewport canvas in page coordinates. */
async function viewport(page: Page, frame: Frame): Promise<{ x: number; y: number; w: number; h: number }> {
  const outer = (await page.locator('iframe[title="OHIF viewer"]').boundingBox())!;
  const inner = await frame.evaluate(() => {
    const c = Array.from(document.querySelectorAll('canvas')).find((x) => x.width > 64 && x.height > 64)!;
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  return { x: outer.x + inner.x, y: outer.y + inner.y, w: inner.w, h: inner.h };
}

/** Drag with the active tool, as a reader would. */
async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move(to[0], to[1], { steps: 6 });
  await page.mouse.up();
}

/**
 * Draw `count` short length measurements as a reader would: three to a slice,
 * well apart, then one slice on (marks of other slices are not in the way).
 */
async function drawLengths(page: Page, frame: Frame, count: number): Promise<void> {
  await pickTool(frame, 'Length');
  const v = await viewport(page, frame);
  const start = (await viewerMeasurements(frame)).length;
  const made = async () => (await viewerMeasurements(frame)).length - start;
  for (let slice = 0; slice < count && (await made()) < count; slice++) {
    for (const row of [0.22, 0.47, 0.72]) {
      const before = await made();
      if (before >= count) break;
      const x = v.x + v.w * 0.2;
      const y = v.y + v.h * row;
      await drag(page, [x, y], [x + 30 + slice, y + 2]);
      await expect.poll(made, { timeout: 10_000 }).toBe(before + 1);
    }
    await page.mouse.move(v.x + v.w / 2, v.y + v.h / 2);
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(150);
  }
  expect(await made()).toBe(count);
}

async function openDetails(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Show details' }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details).toBeVisible();
  return details;
}

const CONTROL_ROLES = ['button', 'link', 'textbox', 'searchbox', 'spinbutton', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'tab'] as const;

async function countControls(region: Locator): Promise<number> {
  let n = 0;
  for (const role of CONTROL_ROLES) n += await region.getByRole(role).count();
  return n;
}

async function downloadOf(page: Page, click: () => Promise<void>): Promise<{ name: string; bytes: Buffer }> {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
}

test.describe('measurements list (Review › Radiology › Details)', () => {
  test('lists a length measurement placed in the viewer, and downloads the same entries', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const requests: string[] = [];
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const details = await openDetails(page);
    // No study: no measurements row.
    await expect(details.getByRole('button', { name: /^Measurements/ })).toHaveCount(0);

    const frame = await openCtAvm(page);
    page.on('request', (r) => requests.push(r.url()));

    // None yet: the row says so and is closed; open, it holds one sentence and no buttons.
    const row = details.getByRole('button', { name: 'Measurements: 0' });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    const section = details.getByTestId('measurements');
    await expect(section.getByText('No measurements yet')).toHaveCount(0);
    expect(await countControls(details)).toBeLessThanOrEqual(12);
    await row.click();
    await expect(section.getByText('No measurements yet')).toBeVisible();
    await expect(section.getByText('Use the length, ellipse or rectangle tools in the viewer.')).toBeVisible();
    await expect(section.getByRole('button', { name: /Download|Copy|More/ })).toHaveCount(0);
    await expect(section.getByRole('table')).toHaveCount(0);
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'false');

    // Place one length measurement through the viewer.
    await drawLengths(page, frame, 1);
    const one = details.getByRole('button', { name: 'Measurements: 1' });
    await expect(one).toBeVisible();
    await expect(one).toHaveAttribute('aria-expanded', 'false');
    await expect(section.getByRole('table')).toHaveCount(0);

    // Opening it lists tool, label and value.
    await one.click();
    const table = section.getByRole('table', { name: 'Measurements' });
    await expect(table.getByRole('columnheader')).toHaveText(['#', 'Tool', 'Label', 'Value']);
    await expect(table.locator('tbody tr')).toHaveCount(1);
    const [m] = await viewerMeasurements(frame);
    expect(m!.toolName).toBe('Length');
    expect(m!.primary).toMatch(/^\d+(\.\d+)? mm$/);
    const cells = table.locator('tbody tr').first().getByRole('cell');
    await expect(cells.nth(1)).toHaveText('Length');
    await expect(cells.nth(2)).toHaveText('None');
    // The value is the viewer's own text. The bridge of this build cannot read it
    // (see the pull request, "Not done"): then the cell says so, and never shows a
    // garbled value.
    const valueText = (await cells.nth(3).innerText()).trim();
    expect(valueText === 'Not read' || valueText.includes(m!.primary), `value cell: ${valueText}`).toBe(true);
    await expect(section).not.toContainText('[object');
    if (valueText === 'Not read') {
      test.info().annotations.push({ type: 'bridge gap', description: 'listMeasurements() gave no value text; the list shows "Not read".' });
      await expect(section.getByRole('note')).toContainText('This list cannot read them yet');
    }

    // A label typed in the viewer shows in the list.
    await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc = (window as any).services.measurementService;
      const first = svc.getMeasurements()[0];
      svc.update(first.uid, { ...first, label: 'Lésion 1' }, true);
    });
    await expect(cells.nth(2)).toHaveText('Lésion 1');

    // Download (JSON): the same entries as the viewer's list, and nothing that names the study.
    const expected = await viewerMeasurements(frame);
    const json = await downloadOf(page, () => section.getByRole('button', { name: 'Download (JSON)' }).click());
    expect(json.name).toBe('measurements.json');
    const doc = JSON.parse(json.bytes.toString('utf8'));
    expect(doc.schema).toBe('tamias.measurements.v1');
    expect(doc.appVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(doc.measurements).toHaveLength(expected.length);
    expected.forEach((e, i) => {
      const got = doc.measurements[i];
      expect(Object.keys(got).sort()).toEqual(['label', 'number', 'tool', 'value']);
      expect(got.tool).toBe(e.toolName);
      expect(got.label).toBe(e.label);
      expect(got.value === null || String(got.value).includes(e.primary)).toBe(true);
    });
    const jsonText = json.bytes.toString('utf8');
    expect(jsonText).not.toMatch(/patient|accession|StudyInstanceUID|SeriesInstanceUID|SOPInstanceUID|CT_AVM|\d+\.\d+\.\d+\.\d+\.\d+/i);

    // Copy: tab-separated rows.
    await section.getByRole('button', { name: 'Copy' }).click();
    await expect(section.getByRole('button', { name: 'Copied' })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.split('\n')[0]).toBe('Tool\tLabel\tValue');
    expect(copied.split('\n')[1]).toMatch(/^Length\tLésion 1\t/);

    // More › spreadsheet file: CSV with a byte-order mark, accents intact.
    await section.getByRole('button', { name: 'More measurement actions' }).click();
    const csv = await downloadOf(page, () => page.getByRole('menuitem', { name: 'Download for spreadsheets (CSV)' }).click());
    expect(csv.name).toBe('measurements.csv');
    expect([...csv.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = csv.bytes.subarray(3).toString('utf8').trimEnd().split('\n');
    expect(lines[0]).toBe('number,tool,label,value,app_version');
    expect(lines[1]).toMatch(/^1,Length,Lésion 1,/);
    expect(lines).toHaveLength(2);

    // The open state is remembered for this profile.
    await page.getByRole('button', { name: 'Hide details' }).click();
    await page.getByRole('button', { name: 'Show details' }).click();
    await expect(details.getByRole('button', { name: 'Measurements: 1' })).toHaveAttribute('aria-expanded', 'true');

    // All removed in the viewer: back to the closed row, the sentence, and no buttons.
    await frame.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).services.measurementService.clearMeasurements();
    });
    const none = details.getByRole('button', { name: 'Measurements: 0' });
    await expect(none).toBeVisible();
    await expect(none).toHaveAttribute('aria-expanded', 'false');
    await none.click();
    await expect(section.getByText('No measurements yet')).toBeVisible();
    await expect(section.getByRole('button', { name: /Download|Copy|More/ })).toHaveCount(0);

    // Nothing was sent anywhere.
    expect(requests.filter((u) => !u.startsWith('http://127.0.0.1') && !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('30 measurements stay in a scrolling table, within the control budget', async ({ page }) => {
    await page.goto('/#/radiology');
    await waitForViewer(page);
    const details = await openDetails(page);
    const frame = await openCtAvm(page);
    await drawLengths(page, frame, 30);
    const row = details.getByRole('button', { name: 'Measurements: 30' });
    await expect(row).toBeVisible();
    await row.click();
    const section = details.getByTestId('measurements');
    await expect(section.getByRole('table').locator('tbody tr')).toHaveCount(30);
    // The table scrolls inside the panel: the sections after it stay within reach.
    const box = (await section.getByRole('table').locator('..').boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(300);
    await expect(details.getByRole('button', { name: 'Last run' })).toBeVisible();
    // Density rule (UX spec §10.2): at most 20 controls with data, whatever the count.
    expect(await countControls(details)).toBeLessThanOrEqual(20);
    // The last row is reachable.
    await section.getByRole('table').locator('tbody tr').last().scrollIntoViewIfNeeded();
    await expect(section.getByRole('table').locator('tbody tr').last().getByRole('cell').first()).toHaveText('30');
  });
});

test.describe('time left in the status bar', () => {
  test('a model run of many steps shows "about N min left", never a negative or absurd value', async ({ page }) => {
    // The shell's clock is under test control: each look at the status bar moves
    // Date.now() 30 s on, so a run of a few seconds reads as one of several minutes.
    await page.addInitScript(() => {
      const real = Date.now.bind(Date);
      const w = window as unknown as { __clockAhead: number };
      w.__clockAhead = 0;
      Date.now = () => real() + w.__clockAhead;
    });
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await openCtAvm(page);
    await page.getByRole('tab', { name: 'Run' }).click();
    // The example threshold model with a small patch: about 200 steps.
    const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8'));
    manifest.inference.patch = [48, 48, 48];
    manifest.inference.overlap = 0.5;
    await addModelInReview(page, [
      example('threshold_seg.onnx'),
      { name: 'threshold_seg.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
    ]);
    const status = page.getByRole('contentinfo', { name: 'Status' });
    await expect(status.getByTestId('time-left')).toHaveCount(0);
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();

    const GRAMMAR = /^ · (under a minute|about \d+ min|about \d+ h( 30 min)?|more than 12 h) left$/;
    const seen: string[] = [];
    const early: string[] = [];
    let ran = false;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const text = (await status.innerText()).replace(/\s+/g, ' ');
      const stage = /\binference\b( (\d+)%)?/.exec(text);
      if (stage) {
        ran = true;
        const left = await status.getByTestId('time-left').allInnerTexts();
        // Collapse whitespace differences of innerText; keep the separator.
        const shown = left.map((t) => ` ${t.trim()}`);
        for (const t of shown) {
          expect(t, text).toMatch(GRAMMAR);
          seen.push(t);
          if (Number(stage[2] ?? 0) < 10) early.push(`${stage[0]}${t}`);
        }
        expect(text).not.toMatch(/-\d/);
        await page.evaluate(() => {
          (window as unknown as { __clockAhead: number }).__clockAhead += 30_000;
        });
      } else if (ran) break;
      await page.waitForTimeout(80);
    }
    expect(ran, 'the run reported progress').toBe(true);
    // Nothing before 10 percent.
    expect(early).toEqual([]);
    // Minutes were shown, and the estimate came down as the run went on.
    const minutes = seen.map((t) => /about (\d+) min/.exec(t)).filter((m) => m !== null).map((m) => Number(m[1]));
    expect(minutes.length, seen.join('|')).toBeGreaterThan(0);
    expect(Math.max(...minutes)).toBeLessThan(60);
    expect(seen.at(-1)).toMatch(/under a minute|about [1-3] min/);
    // Once the run is over the status bar shows no estimate.
    await expect(status.getByTestId('time-left')).toHaveCount(0, { timeout: 60_000 });
    await expect(status).not.toContainText(' left');
  });
});
