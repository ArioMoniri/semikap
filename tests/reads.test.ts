/**
 * Case-level reads for Readers vs AI (issue #98): a table imported on this
 * device, kept per profile with readers named "Reader 1, 2…" and case ids
 * as the profile's pseudonyms; the export never names a reader.
 */
import { describe, expect, it } from 'vitest';
import { guessColumns, listReads, readsExportCsv, readsFromTable, saveReads } from '../src/lib/benchmark/reads';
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
    // No AI-like name: the last column.
    expect(guessColumns(['case', 'r1', 'r2', 'r3', 'x'])).toEqual({ ai: 4, reference: null });
  });

  it('keeps readers as "Reader N", case ids as pseudonyms and blank or NA cells as not read', async () => {
    const t = await readsFromTable(sample, { ai: 4, reference: 5 }, SALT, '2026-12-08T10:00:00Z');
    expect(t.readers).toEqual(['Reader 1', 'Reader 2', 'Reader 3']);
    expect(t.cases).toEqual([await pseudonym(SALT, 'case', 'MRN001'), await pseudonym(SALT, 'case', 'MRN002')]);
    expect(t.values[1]).toEqual(['absent', null, 'absent']);
    expect(t.ai).toEqual({ name: 'AI (LungNet 2)', values: ['present', 'absent'] });
    expect(t.reference).toEqual(['present', 'absent']);
    const text = JSON.stringify(t);
    for (const secret of ['Jane', 'Kaya', 'Brown', 'MRN001']) expect(text).not.toContain(secret);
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
    expect(csv).toContain('AI (LungNet 2)');
    for (const secret of ['Jane', 'Kaya', 'Brown', 'MRN']) expect(csv).not.toContain(secret);
  });
});
