/** Cautions on Monitor › Agreement: readers who saw the AI, and truth on a subset (#263). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agreementCautions } from '../src/lib/monitor/agreement-notes';
import { parseMonitorNdjson } from '../src/lib/monitor/schema';

const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

describe('agreementCautions', () => {
  it('warns when readers saw the AI result, with the count', () => {
    const withRead = sample.filter((r) => r.read);
    const shown = withRead.filter((r) => r.aiShownToReader === true).length;
    const unknown = withRead.filter((r) => r.aiShownToReader === undefined).length;
    expect(shown).toBeGreaterThan(0);
    expect(agreementCautions(sample, 'read')).toEqual([
      `Readers saw the AI result before reading for ${shown} of ${withRead.length} exams (${Math.round((100 * shown) / withRead.length)}%); not recorded for ${unknown}. Agreement with their reads may be higher than the AI's accuracy.`,
    ]);
  });

  it('says nothing about readers when none saw the AI result', () => {
    const blind = sample.map((r) => ({ ...r, aiShownToReader: false }));
    expect(agreementCautions(blind, 'read')).toEqual([]);
  });

  it('warns when adjudicated truth covers only some exams', () => {
    const withTruth = sample.filter((r) => r.truth).length;
    expect(withTruth).toBeLessThan(sample.length);
    const [note] = agreementCautions(sample, 'truth');
    expect(note).toBe(
      `Adjudicated truth exists for ${withTruth} of ${sample.length} exams. If these exams were chosen (for example, only the discordant ones), agreement on them is biased and does not describe all exams.`,
    );
    const all = sample.map((r) => ({ ...r, truth: { result: 'negative' as const, source: 'adjudication' as const } }));
    expect(agreementCautions(all, 'truth')).toEqual([]);
  });
});
