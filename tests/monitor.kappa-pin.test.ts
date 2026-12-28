/**
 * Monitor's agreement outputs, pinned to the byte before Cohen's and weighted
 * kappa moved from src/lib/monitor/concordance.ts to src/lib/stats/kappa.ts
 * (#288 E3). The digests are SHA-256 of the JSON of each output on
 * examples/monitoring/sample.ndjson, computed on the base (8be9ab8); the move
 * must leave every Monitor number as it was.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { concordanceSeries, monitorConcordance, ordinalAgreement } from '../src/lib/monitor/concordance';
import { buildMonitoringReport } from '../src/lib/monitor/report';
import { parseMonitorNdjson, type MonitorRecord } from '../src/lib/monitor/schema';

const RECORDS: MonitorRecord[] = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;
/** The same records with made-up grades 0..3 on both sides, so the ordinal path runs too. */
const GRADED: MonitorRecord[] = RECORDS.map((r, i) =>
  r.read ? { ...r, aiResult: { ...r.aiResult, ordinal: i % 4, ordinalLevels: 4 }, read: { ...r.read, ordinal: (i * 7 + (i % 3)) % 4 } } : r,
);
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

const PINS: [string, () => unknown, string][] = [
  ['concordance, read, failures as misses', () => monitorConcordance(RECORDS), '9ecf4e42bb7f17888dc257909c4f9b4fd2f751c656b1182a2759f70eb67bb6c7'],
  ['concordance, truth, failures left out', () => monitorConcordance(RECORDS, { reference: 'truth', failures: 'exclude' }), '00c50b12bcc59cda4e6951d4aa30df7ea57a134b346d7882b98cc4816208aa2d'],
  ['monthly series', () => concordanceSeries(RECORDS), 'aca782b64a7345be09b280d2ed3f27a69682d9e4a07b2ec445306445333cfec5'],
  ['weekly series, truth', () => concordanceSeries(RECORDS, { period: 'week', reference: 'truth' }), '07e83c486bcd3fb0cf98326748cee79aff02b1f068a11e834c1edef5cdd29412'],
  ['ordinal agreement', () => ordinalAgreement(GRADED), '716427fea14d3fcacc1eb795321af729ddc3dbf1590699f9b91b69a6f73b6f24'],
  ['the monitoring report', () => buildMonitoringReport(GRADED, { generatedAt: '2026-12-28T00:00:00Z', stratifyBy: 'modelName' }), '13954a653a348c60b9e676dacf5beb34117622ad40e71120534e2eca1be14627'],
];

describe('Monitor agreement outputs are unchanged by the kappa move (#288 E3)', () => {
  it('the fixture has records and graded pairs', () => {
    expect(RECORDS.length).toBeGreaterThan(20);
    expect(ordinalAgreement(GRADED).n).toBeGreaterThan(20);
  });
  for (const [name, f, pin] of PINS) it(name, () => expect(digest(f())).toBe(pin));
});
