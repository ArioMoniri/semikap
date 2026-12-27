/**
 * Case-level reads for Readers vs AI (issue #98): a table imported on this
 * device, kept per profile with readers named "Reader 1, 2…" and case ids
 * as the profile's pseudonyms; the export never names a reader.
 */
import { describe, expect, it } from 'vitest';
import {
  deleteReads,
  exampleReads,
  guessColumns,
  keepUnchanged,
  listReads,
  normalizeRead,
  readsExportCsv,
  readsFromTable,
  readsLabel,
  saveReads,
} from '../src/lib/benchmark/reads';
import { readersVsAi } from '../src/lib/agreement/reader-band';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { clearProfileData, memoryKV } from '../src/lib/state/profile-data';
import type { Table } from '../src/lib/stats/table-import';

const SALT = 'd'.repeat(64);
const table = (header: string[], rows: string[][]): Table =>
  ({ header, rows, rowNumbers: rows.map((_, i) => i + 2), decimalComma: false }) as unknown as Table;

const sample = table(
  ['case', 'Dr Jane Smith', 'Dr Ali Kaya', 'R. Brown', 'AI (LungNet 2)', 'truth'],
  [
    ['MRN001', 'present', 'present', 'absent', 'present', 'present'],
    ['MRN002', 'absent', 'NA', 'absent', 'absent', 'absent'],
  ]
);

describe('reads', () => {
  it('guesses the AI and reference columns from the header', () => {
    expect(guessColumns(sample.header)).toEqual({ ai: 4, reference: 5 });
    expect(guessColumns(['case', 'r1', 'r2', 'model'])).toEqual({ ai: 3, reference: null });
    // No AI-like name: no guess (a reader's column must never become the AI); the person picks it.
    expect(guessColumns(['case', 'Dr Lee', 'Dr Kim', 'Dr Wong'])).toEqual({ ai: null, reference: null });
  });

  it('keeps readers as "Reader N", case ids as pseudonyms and blank or NA cells as not read', async () => {
    const t = await readsFromTable(sample, { ai: 4, reference: 5 }, SALT, '2026-12-08T10:00:00Z');
    expect(t.readers).toEqual(['Reader 1', 'Reader 2', 'Reader 3']);
    expect(t.cases).toEqual([await pseudonym(SALT, 'case', 'MRN001'), await pseudonym(SALT, 'case', 'MRN002')]);
    expect(t.values[1]).toEqual(['absent', null, 'absent']);
    // The AI is named "AI": a column header is never kept as its name.
    expect(t.ai).toEqual({ name: 'AI', values: ['present', 'absent'] });
    expect(t.reference).toEqual(['present', 'absent']);
    const text = JSON.stringify(t);
    for (const secret of ['Jane', 'Kaya', 'Brown', 'MRN001', 'LungNet']) expect(text).not.toContain(secret);
  });

  it('names the AI "AI" or what the person types, never a header; no AI column chosen is refused', async () => {
    const wong = table(['case', 'Dr Lee', 'Dr Kim', 'Dr Wong'], [['MRN1', 'a', 'a', 'b']]);
    await expect(readsFromTable(wong, { ai: null, reference: null }, SALT, 'now')).rejects.toThrow(/Choose the column with the AI/);
    const t = await readsFromTable(table(['case', 'Dr Lee', 'Dr Kim', 'Dr Wong', 'x'], [['MRN1', 'a', 'a', 'b', 'a']]), { ai: 3, reference: null }, SALT, 'now');
    expect(t.ai.name).toBe('AI');
    expect(JSON.stringify(t)).not.toContain('Wong');
    const named = await readsFromTable(sample, { ai: 4, reference: null, name: '  LungNet v2  ' }, SALT, 'now');
    expect(named.ai.name).toBe('LungNet v2');
  });

  it('normalises each read once: case, spaces, NA and numbers written two ways', () => {
    expect(['1', '1.0', ' 01 ', '1.00'].map(normalizeRead)).toEqual(['1', '1', '1', '1']);
    expect(['Present', ' PRESENT ', 'present'].map(normalizeRead)).toEqual(['present', 'present', 'present']);
    expect(['', ' ', 'NA', 'n/a', 'NaN', null].map(normalizeRead)).toEqual([null, null, null, null, null, null]);
  });

  it('keeps the reads normalised, also from a table kept before normalising', async () => {
    const t = await readsFromTable(table(['case', 'r1', 'r2', 'ai'], [['c1', '1.0', 'Yes ', '1']]), { ai: 3, reference: null }, SALT, 'now');
    expect(t.values[0]).toEqual(['1', 'yes']);
    expect(t.ai.values).toEqual(['1']);
    const kv = memoryKV();
    await saveReads('p1', { ...t, values: [['1.0', 'YES']], ai: { name: 'AI', values: ['01'] } }, kv);
    const [back] = await listReads('p1', kv);
    expect(back!.values).toEqual([['1', 'yes']]);
    expect(back!.ai.values).toEqual(['1']);
  });

  it('a table of reads can be deleted', async () => {
    const kv = memoryKV();
    const a = await readsFromTable(sample, { ai: 4, reference: null }, SALT, 'now');
    const b = await readsFromTable(sample, { ai: 4, reference: null }, SALT, 'now');
    await saveReads('p1', a, kv);
    await saveReads('p1', b, kv);
    await deleteReads('p1', a.id, kv);
    expect((await listReads('p1', kv)).map((x) => x.id)).toEqual([b.id]);
  });

  // #293: a re-read of the list (after any save) gives new objects. A table that did not change
  // must stay the same object, or a comparison open on it starts its interval again.
  it('a re-read keeps each table that did not change as the same object', async () => {
    const kv = memoryKV();
    const a = await readsFromTable(sample, { ai: 4, reference: null }, SALT, 'now');
    const b = await readsFromTable(sample, { ai: 4, reference: 5 }, SALT, 'now');
    await saveReads('p1', a, kv);
    const first = await listReads('p1', kv);
    await saveReads('p1', b, kv);
    const again = keepUnchanged(first, await listReads('p1', kv));
    expect(again[0]).toBe(first[0]);
    expect(again[1]).toEqual(b);
    // A table kept under the same id with other reads is a new object.
    await saveReads('p1', { ...a, values: a.values.map((row) => row.map((v) => (v === 'present' ? 'absent' : v))) }, kv);
    const changed = keepUnchanged(again, await listReads('p1', kv));
    expect(changed.find((t) => t.id === a.id)).not.toBe(first[0]);
    expect(changed.find((t) => t.id === b.id)).toBe(again[1]);
    expect(keepUnchanged(null, again)).toBe(again);
  });

  it('the example reads: made up, marked as an example, the same each time', async () => {
    const a = await exampleReads(SALT, '2026-12-08T10:00:00Z');
    const b = await exampleReads(SALT, '2026-12-08T10:00:00Z');
    expect(a.example).toBe(true);
    expect(a.readers).toEqual(['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4']);
    expect(a.cases).toHaveLength(40);
    expect(a.values).toEqual(b.values);
    expect(a.ai.name).toBe('Example AI');
    expect(a.reference).toBeNull();
    expect(readsLabel(a, new Date('2026-12-08T12:00:00Z'))).toMatch(/^Example: 40 cases, 4 readers/);
  });

  it('needs two reader columns besides the AI and the reference', async () => {
    await expect(readsFromTable(table(['case', 'r1', 'ai'], [['a', 'x', 'x']]), { ai: 2, reference: null }, SALT, 'now')).rejects.toThrow(
      /two reader columns/
    );
  });

  it('is kept per profile and goes with the profile', async () => {
    const kv = memoryKV();
    const t = await readsFromTable(sample, { ai: 4, reference: null }, SALT, '2026-12-08T10:00:00Z');
    await saveReads('p1', t, kv);
    expect((await listReads('p1', kv)).map((x) => x.id)).toEqual([t.id]);
    expect(await listReads('p2', kv)).toEqual([]);
    await clearProfileData('p1', kv);
    expect(await listReads('p1', kv)).toEqual([]);
  });

  it('exports names readers "Reader N" only', async () => {
    const t = await readsFromTable(sample, { ai: 4, reference: null }, SALT, '2026-12-08T10:00:00Z');
    const csv = readsExportCsv(t, readersVsAi({ readers: t.readers, values: t.values, ai: t.ai.values }));
    expect(csv).toContain('Reader 1');
    expect(csv.split('\n')[0]).toBe('who,agreement_with_reference_percent,ai_on_the_same_cases_percent,cases');
    expect(csv).toContain('\nAI,');
    for (const secret of ['Jane', 'Kaya', 'Brown', 'MRN', 'LungNet']) expect(csv).not.toContain(secret);
  });
});
