/**
 * Subgroup analysis. Fixture values: statsmodels 0.15.0
 * `proportion_confint(method="wilson")` (scratch ref_fixture.py); mean CI:
 * scipy t interval.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { monitorSubgroups, proportionSubgroups, subgroupKey } from '../src/lib/monitor/subgroups';
import { parseMonitorNdjson } from '../src/lib/monitor/schema';

const RECORDS = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

describe('monitorSubgroups on the fixture', () => {
  it('NPA by scanner model: the updated scanner is flagged below the overall estimate', () => {
    const t = monitorSubgroups(RECORDS, 'scannerModel', 'npa');
    expect(t.overall.estimate).toBeCloseTo(0.84, 12);
    expect(t.overall.n).toBe(150);
    const ge = t.rows.find((r) => r.key === 'Revolution CT')!;
    expect(ge.n).toBe(58);
    expect(ge.x).toBe(41);
    expect(ge.estimate).toBeCloseTo(0.7068965517241379, 12);
    expect(ge.low).toBeCloseTo(0.5798709910321587, 6);
    expect(ge.high).toBeCloseTo(0.808218172090378, 6);
    expect(ge.flag).toBe('below');
    const siemens = t.rows.find((r) => r.key === 'SOMATOM Force')!;
    expect(siemens.estimate).toBeCloseTo(0.9038461538461539, 12);
    expect(siemens.flag).toBeNull();
    const canon = t.rows.find((r) => r.key === 'Aquilion ONE')!;
    expect(canon.low).toBeCloseTo(0.8349612263085903, 6);
    expect(canon.flag).toBeNull();
    expect(t.flagged).toEqual(['Revolution CT']);
  });

  it('agreement by scanner model does not reach the flag threshold', () => {
    const t = monitorSubgroups(RECORDS, 'scannerModel', 'agreement');
    const ge = t.rows.find((r) => r.key === 'Revolution CT')!;
    expect(ge.estimate).toBeCloseTo(0.7391304347826086, 12);
    expect(ge.low).toBeCloseTo(0.6248942554937957, 6);
    expect(ge.flag).toBeNull();
  });

  it('suppresses subgroups below the minimum n and never flags them', () => {
    const t = monitorSubgroups(RECORDS, 'ageBand', 'ppa', { minN: 10 });
    for (const r of t.rows) {
      if (r.n < 10) {
        expect(r.suppressed).toBe(true);
        expect(Number.isNaN(r.estimate)).toBe(true);
        expect(r.flag).toBeNull();
      }
    }
    expect(t.rows.some((r) => r.suppressed)).toBe(true);
  });

  it('combines manufacturer and model into a scanner key', () => {
    expect(subgroupKey(RECORDS[0]!, 'scanner')).toBe('Siemens Healthineers SOMATOM Force');
    expect(subgroupKey({ ...RECORDS[0]!, scannerModel: undefined }, 'scannerModel')).toBe('unknown');
  });

  it('AI positive rate per subgroup uses every exam with a binary AI result', () => {
    const t = monitorSubgroups(RECORDS, 'site', 'aiPositiveRate');
    expect(t.overall.n).toBe(200);
  });
});

describe('generic subgroup helpers (any task)', () => {
  it('proportionSubgroups flags above and below', () => {
    const items = [
      ...Array.from({ length: 50 }, (_, i) => ({ g: 'a', ok: i < 48 })),
      ...Array.from({ length: 50 }, (_, i) => ({ g: 'b', ok: i < 10 })),
      ...Array.from({ length: 50 }, (_, i) => ({ g: 'c', ok: i < 30 })),
    ];
    const t = proportionSubgroups(items, (x) => x.g, { success: (x) => x.ok });
    expect(t.overall.estimate).toBeCloseTo(88 / 150, 12);
    expect(t.rows.map((r) => r.flag)).toEqual(['above', 'below', null]);
  });
});
