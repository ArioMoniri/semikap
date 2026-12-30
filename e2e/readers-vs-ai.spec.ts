import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

/*
 * Readers vs AI (#98): a table of case-level reads with four readers and an
 * AI column goes through the four steps of New comparison. The Summary places
 * the AI on the readers' range, and the export names readers "Reader N" only.
 */

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

/** Every value in the profile data store, as one string. */
async function profileDataDump(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('tamias-profile-data');
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('kv')) return resolve('');
          const tx = db.transaction('kv', 'readonly');
          const all = tx.objectStore('kv').getAll();
          const keys = tx.objectStore('kv').getAllKeys();
          tx.oncomplete = () => resolve(JSON.stringify({ keys: keys.result, values: all.result }));
          tx.onerror = () => reject(tx.error);
        };
      })
  );
}

/**
 * Says the reads were saved (as a save does), then waits until the page has read
 * the list of reads again and drawn what it read: its read of the reads' key has
 * returned and two frames have passed.
 */
async function readsReadAgain(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
          const req = get.call(this, query);
          if (!String(query).includes('tamias.data.reads')) return req;
          IDBObjectStore.prototype.get = get;
          req.addEventListener('success', () => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          return req;
        };
        globalThis.dispatchEvent(new CustomEvent('tamias:reads', { detail: 'local-default' }));
      })
  );
}

type HeldReads = typeof globalThis & { __holdReads?: boolean; __heldReads?: CustomEvent<string>[] };

/**
 * Holds the next "reads saved" event until releaseReadsEvent. The listener is added before the
 * page loads, so it runs before the page's own: a listener added later, even a capturing one,
 * runs after them on `window` and holds nothing.
 */
async function holdNextReadsEvent(page: Page): Promise<void> {
  await page.evaluate(() => {
    (globalThis as HeldReads).__holdReads = true;
  });
}

async function releaseReadsEvent(page: Page): Promise<void> {
  await page.evaluate(() => {
    const e = (globalThis as HeldReads).__heldReads?.shift();
    if (e) globalThis.dispatchEvent(new CustomEvent('tamias:reads', { detail: e.detail }));
  });
}

/** Watches `button` for `ms`: true if it stayed disabled all along. */
async function stillDisabledFor(button: Locator, ms: number): Promise<boolean> {
  return button.evaluate(
    (b, ms) =>
      new Promise<boolean>((resolve) => {
        const end = performance.now() + ms;
        const check = () => {
          if (!b.isConnected || !(b as HTMLButtonElement).disabled) return resolve(false);
          if (performance.now() >= end) return resolve(true);
          requestAnimationFrame(check);
        };
        check();
      }),
    ms
  );
}

/**
 * Twelve cases, four named readers and an AI. Reader 4 disagrees on three
 * cases and the AI on one, so the AI sits inside the readers' range.
 */
function readsCsv(): string {
  const truth = ['present', 'absent', 'present', 'present', 'absent', 'absent', 'present', 'absent', 'present', 'absent', 'present', 'absent'];
  const flip = (v: string) => (v === 'present' ? 'absent' : 'present');
  const rows = truth.map((t, i) => {
    const r1 = t;
    const r2 = i === 2 ? flip(t) : t;
    const r3 = i === 5 ? flip(t) : t;
    const r4 = i === 1 || i === 7 || i === 10 ? flip(t) : t;
    const ai = i === 4 ? flip(t) : t;
    return [`MRN-${1000 + i}`, r1, r2, r3, r4, ai].join(',');
  });
  return ['case,Dr Smith,Dr Jones,Dr Lee,Dr Patel,CAD-X', ...rows, ''].join('\n');
}

test('four readers and an AI column: set up in four steps, placed on the readers’ range, exported as Reader N', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/evaluate/new/type');

  // 1. Readers vs AI is available: a choice of its own, not among the types
  // listed under "Not available yet" (Detection is, for now). The old check, that
  // the page had no "Not available yet" at all, only passed when it ran before
  // the page was drawn.
  const readers = setup(page).getByRole('radio', { name: /^Readers vs AI/ });
  await expect(readers).toBeEnabled();
  const notYet = setup(page).getByText('Not available yet', { exact: true });
  await expect(notYet).toBeVisible();
  await expect(notYet.locator('..')).toContainText('Detection');
  await expect(notYet.locator('..')).not.toContainText('Readers vs AI');
  await readers.check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();

  // 2. A table of reads, from a local file.
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await setup(page).getByTestId('reads-file').setInputFiles({ name: 'reads.csv', mimeType: 'text/csv', buffer: Buffer.from(readsCsv()) });
  await expect(setup(page).getByRole('combobox', { name: "The AI's column" }).locator('option:checked')).toHaveText('CAD-X');
  await expect(setup(page)).toContainText('12 cases, 4 readers');
  // The AI's name is what is typed here; a column header is never kept.
  await setup(page).getByRole('textbox', { name: "The AI's name (optional)" }).fill('CAD-X');
  await setup(page).getByRole('button', { name: 'Add these reads' }).click();
  await expect(setup(page).getByRole('combobox', { name: 'Reads to compare' }).locator('option:checked')).toContainText('CAD-X');
  // The preview names readers by number only.
  await expect(setup(page)).toContainText('Reader 4');
  await expect(setup(page)).not.toContainText(/Smith|Jones|Patel|MRN-/);
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();

  // 3. The AI from the table.
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);
  await setup(page).getByRole('checkbox', { name: /^CAD-X/ }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();

  // 4. Review and run.
  await expect(setup(page).getByRole('textbox', { name: 'Name' })).toHaveValue('Readers vs CAD-X');
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();

  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'Readers vs CAD-X', exact: true });
  const summary = result.getByRole('region', { name: 'Summary', exact: true });
  await expect(summary.locator('[data-chip]')).toHaveText('Within the readers’ range');
  await expect(summary.getByTestId('readers-sentence')).toHaveText('The AI agrees with the reference within the range of the 4 readers.');
  await expect(summary.getByTestId('readers-range')).toHaveAttribute('aria-label', /CAD-X/);
  // The fixed line, with a Term on MRMC (its definition is in the DOM, shown on demand).
  await expect(summary.getByTestId('readers-mrmc')).toHaveText(/^These readers only\. This is not a multi-reader multi-case \(MRMC\).* analysis\.$/);
  // The reference line, with a Term on "the other readers’ majority" (its definition is in the DOM, shown on demand).
  const reference = summary.getByTestId('readers-reference');
  await expect(reference).toHaveText(
    /^Each reader is scored against the other readers’ majority.*, and the AI against that same majority on the same cases\. The AI’s dot is its mean agreement over those majorities, one per reader\.$/
  );
  const loo = reference.getByRole('button', { name: 'the other readers’ majority', exact: true });
  await expect(loo).toHaveAccessibleName('the other readers’ majority');
  // Read as the button's description, the definition explains the reference; it does not say the sentence again.
  await expect(loo).toHaveAccessibleDescription(/^Leave-one-out reference/);
  await expect(loo).not.toHaveAccessibleDescription(/Each reader is scored against the other readers’ majority/);
  // A screen reader reads the line once: the closed definition is out of the reading order, as MRMC's is.
  for (const line of [reference, summary.getByTestId('readers-mrmc')]) {
    await expect(line.getByRole('tooltip', { includeHidden: true })).toBeHidden();
    expect(await line.ariaSnapshot()).not.toContain('tooltip');
  }
  expect(await reference.ariaSnapshot()).toBe(
    [
      '- paragraph:',
      '  - text: Each reader is scored against',
      '  - button "the other readers’ majority"',
      '  - text: ", and the AI against that same majority on the same cases. The AI’s dot is its mean agreement over those majorities, one per reader."',
    ].join('\n')
  );
  await loo.focus();
  await expect(page.getByRole('tooltip')).toContainText('Leave-one-out reference');
  await expect(page.getByRole('tooltip')).toContainText('their own');
  await loo.blur();
  const table = result.getByRole('table', { name: 'Agreement with the reference' });
  await expect(table).toContainText('Reader 1');
  await expect(table.getByRole('columnheader', { name: 'CAD-X on the same cases' })).toBeVisible();

  // The export: Reader N, pseudonymous cases, no names.
  const download = page.waitForEvent('download');
  await result.getByRole('button', { name: 'Export (CSV)' }).click();
  const csv = readFileSync((await (await download).path())!, 'utf8');
  expect(csv).toContain('Reader 1');
  expect(csv).toContain('Reader 4');
  expect(csv).not.toMatch(/Smith|Jones|Lee|Patel|MRN-/);

  // Nothing kept on this device names a reader or a case.
  expect(await profileDataDump(page)).not.toMatch(/Smith|Jones|Dr Lee|Patel|MRN-/);
  expect(errors).toEqual([]);
});

test('a large table: "Working out the interval…" with progress and Cancel, then "Work it out" gives the result (#161)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const g = globalThis as HeldReads;
    g.__heldReads = [];
    globalThis.addEventListener(
      'tamias:reads',
      (e) => {
        if (!g.__holdReads) return;
        g.__holdReads = false;
        e.stopImmediatePropagation();
        g.__heldReads?.push(e as CustomEvent<string>);
      },
      { capture: true }
    );
  });
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();
  // 20,000 cases and four readers: the bootstrap takes long enough to see it working and cancel it.
  const rows = Array.from({ length: 20_000 }, (_, i) => {
    const t = i % 2 ? 'present' : 'absent';
    const flip = (on: boolean) => (on ? (t === 'present' ? 'absent' : 'present') : t);
    return [`c${i}`, t, flip(i % 7 === 0), flip(i % 11 === 0), flip(i % 13 === 0), flip(i % 9 === 0)].join(',');
  });
  const csv = ['case,R1,R2,R3,R4,AI', ...rows, ''].join('\n');
  await setup(page).getByTestId('reads-file').setInputFiles({ name: 'large.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(setup(page)).toContainText(/20,?000 cases, 4 readers/);
  // 20,000 rows take a while to save and read back: Next waits (disabled, saying why) until
  // the list of reads read back holds the new table, so a press is never lost to a list about
  // to change. The save's event (after which the page reads the list back) is held here, as a
  // busy CI runner can delay that read: Next must keep waiting until it is let through.
  await holdNextReadsEvent(page);
  await setup(page).getByRole('button', { name: 'Add these reads' }).click();
  const nextModels = setup(page).getByRole('button', { name: /^Next: choose the models/ });
  await expect(nextModels).toBeDisabled();
  await expect(setup(page)).toContainText('Adding the reads…');
  // The save is done and its event held: the page has not read the new table back yet.
  await expect.poll(() => page.evaluate(() => (globalThis as HeldReads).__heldReads?.length)).toBe(1);
  expect(await stillDisabledFor(nextModels, 1000)).toBe(true);
  await expect(setup(page)).toContainText('Adding the reads…');
  await releaseReadsEvent(page);
  await expect(nextModels).toBeEnabled();
  await nextModels.click();
  await setup(page).getByRole('checkbox', { name: /^AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();

  const working = page.getByTestId('readers-working');
  await expect(working.getByRole('status')).toHaveText('Working out the interval…');
  await expect(working.getByRole('progressbar', { name: 'Working out the interval' })).toBeVisible();
  // No number before the result.
  await expect(page.getByTestId('readers-sentence')).toHaveCount(0);
  await working.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(working.getByRole('status')).toHaveText('The interval was not worked out.');
  await expect(page.getByTestId('readers-sentence')).toHaveCount(0);
  // The list of reads is read again after any save (on CI, a late copy of the save's event
  // landed here, #293). The table did not change: the interval stays cancelled, and Work it out
  // stays where it was, instead of a new run starting under the pointer with its Cancel.
  await readsReadAgain(page);
  await expect(working.getByRole('status')).toHaveText('The interval was not worked out.');
  await working.getByRole('button', { name: 'Work it out', exact: true }).click();
  const summary = page.getByRole('region', { name: 'Summary', exact: true });
  await expect(summary.getByTestId('readers-sentence')).toBeVisible({ timeout: 60_000 });
  await expect(summary.locator('[data-chip]')).not.toBeEmpty();
  await expect(working).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('fewer than three readers or ten cases says so instead of placing the AI', async ({ page }) => {
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();
  const csv = ['case,R1,R2,R3,AI', 'a,yes,yes,no,yes', 'b,no,no,no,no', 'c,yes,no,yes,yes', ''].join('\n');
  await setup(page).getByTestId('reads-file').setInputFiles({ name: 'few.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await setup(page).getByRole('button', { name: 'Add these reads' }).click();
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  await setup(page).getByRole('checkbox', { name: /^AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  const summary = page.getByRole('region', { name: 'Summary', exact: true });
  await expect(summary.locator('[data-chip]')).toHaveText('Too few cases or readers');
  // Three readers on three cases: each reader's comparison has fewer than ten cases, and the sentence says which.
  await expect(summary.getByTestId('readers-sentence')).toHaveText('Reader 1 and 2 other readers have fewer than 10 cases with a reference.');
});

test('a table with no AI-like header: Next waits until the AI’s column is chosen, and no header becomes the AI’s name', async ({ page }) => {
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();
  const rows = Array.from({ length: 12 }, (_, i) => [`MRN-${2000 + i}`, 'yes', i % 4 ? 'yes' : 'no', 'yes', i % 3 ? 'yes' : 'no'].join(','));
  const csv = ['case,Dr Lee,Dr Kim,Dr Patel,Dr Wong', ...rows, ''].join('\n');
  await setup(page).getByTestId('reads-file').setInputFiles({ name: 'no-ai.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const aiColumn = setup(page).getByRole('combobox', { name: "The AI's column" });
  await expect(aiColumn.locator('option:checked')).toHaveText('Choose a column');
  const next = setup(page).getByRole('button', { name: /^Next: choose the models/ });
  await expect(next).toBeDisabled();
  await expect(setup(page)).toContainText("Choose the AI's column, then add the reads.");
  await aiColumn.selectOption({ label: 'Dr Wong' });
  await expect(setup(page)).not.toContainText("Choose the AI's column, then add the reads.");
  await setup(page).getByRole('button', { name: 'Add these reads' }).click();
  await expect(setup(page).getByRole('combobox', { name: 'Reads to compare' }).locator('option:checked')).toContainText(/^AI · 12 cases, 3 readers/);
  await expect(setup(page)).not.toContainText(/Wong|Patel|MRN-/);
  await next.click();
  await setup(page).getByRole('checkbox', { name: /^AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await expect(setup(page).getByRole('textbox', { name: 'Name' })).toHaveValue('Readers vs AI');
  expect(await profileDataDump(page)).not.toMatch(/Wong|Dr Lee|Patel|MRN-/);
});

test('the example reads: marked as made up, not clearly different from the readers, and a table of reads can be deleted', async ({ page }) => {
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();
  await setup(page).getByRole('button', { name: 'Use the example reads' }).click();
  const chosen = setup(page).getByRole('combobox', { name: 'Reads to compare' });
  await expect(chosen.locator('option:checked')).toContainText(/^Example AI · Example: 40 cases, 4 readers/);
  await expect(setup(page)).toContainText('These reads are made up and come with the app');
  await setup(page).getByRole('button', { name: /^Next: choose the models/ }).click();
  await setup(page).getByRole('checkbox', { name: /^Example AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: review and run/ }).click();
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  const summary = page.getByRole('region', { name: 'Summary', exact: true });
  await expect(summary.locator('[data-chip]')).toHaveText('Not clearly different from the readers');
  await expect(summary.getByTestId('readers-sentence')).toHaveText(
    'The AI is outside the 4 readers’ range, but its difference from them is not clear on these cases.'
  );
  await expect(summary).toContainText('Example: made-up reads');
  // Deleting the comparison keeps the reads (there is no Leaderboard for them).
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete this comparison?' });
  await expect(confirm).toContainText('The table of reads it was made from stays.');
  await expect(confirm).not.toContainText('Leaderboard');
  await confirm.getByRole('button', { name: 'Keep it' }).click();

  // Delete the table: the dialog says what happens to the comparison made from it.
  await page.goto('/#/evaluate/new/type');
  await setup(page).getByRole('radio', { name: /^Readers vs AI/ }).check();
  await setup(page).getByRole('button', { name: /^Next: choose the cases/ }).click();
  await setup(page).getByRole('button', { name: 'Delete these reads' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete these reads?' });
  await expect(dialog).toContainText('1 saved comparison made from them will say their reads are no longer kept.');
  await dialog.getByRole('button', { name: 'Delete reads' }).click();
  await expect(chosen).toBeHidden();
  await expect(setup(page).getByRole('button', { name: 'Use the example reads' })).toBeVisible();
});
