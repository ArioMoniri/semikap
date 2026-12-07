import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECKLIST_NAMES, buildChecklist, checklistToJson } from '../src/lib/monitor/checklist';
import { buildMonitoringReport } from '../src/lib/monitor/report';
import { generateHtmlReport } from '../src/lib/benchmark/report';
import { parseMonitorNdjson } from '../src/lib/monitor/schema';

const RECORDS = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

describe('buildChecklist', () => {
  const c = buildChecklist({ monitorRecords: RECORDS });

  it('covers CLAIM 2024, STARD-AI and TRIPOD+AI with unique item ids', () => {
    expect(CHECKLIST_NAMES).toEqual(['CLAIM 2024', 'STARD-AI', 'TRIPOD+AI']);
    for (const name of CHECKLIST_NAMES) expect(c.items.some((i) => i.checklist === name)).toBe(true);
    const ids = c.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const i of c.items) {
      expect(['filled', 'partial', 'missing']).toContain(i.status);
      if (i.status === 'missing') expect(i.evidence).toBeNull();
      else expect(i.evidence).toMatch(/\S/);
    }
  });

  it('fills what the records can evidence, with numbers', () => {
    const flow = c.items.find((i) => i.id === 'STARD-AI:participant-flow')!;
    expect(flow.status).toBe('filled');
    expect(flow.evidence).toContain('200 exams');
    expect(flow.evidence).toContain('8 with an uncertain read');
    expect(flow.evidence).toContain('6 with no read yet');
    const acc = c.items.find((i) => i.id === 'STARD-AI:accuracy-estimates')!;
    expect(acc.evidence).toMatch(/Agreement 0\.801 \(95% CI 0\.738-0\.852\)/);
    const lag = c.items.find((i) => i.id === 'STARD-AI:test-reference-interval')!;
    expect(lag.evidence).toMatch(/median 1\.0 days/);
    const devices = c.items.find((i) => i.id === 'CLAIM 2024:acquisition')!;
    expect(devices.evidence).toContain('Revolution CT');
    expect(devices.evidence).toContain('revo_ct_23');
  });

  it('marks report-derived reference labels as partial, never filled', () => {
    const ref = c.items.find((i) => i.id === 'CLAIM 2024:reference-standard')!;
    expect(ref.status).toBe('partial');
    expect(ref.evidence).toMatch(/not ground truth/);
  });

  it('leaves governance items for the user to complete', () => {
    for (const id of ['CLAIM 2024:funding', 'TRIPOD+AI:ethics', 'STARD-AI:registration']) {
      const item = c.items.find((i) => i.id === id)!;
      expect(item.status).toBe('missing');
      expect(item.fillable).toBe('manual');
    }
  });

  it('with no records, auto items are missing too', () => {
    const empty = buildChecklist({ monitorRecords: [] });
    expect(empty.items.every((i) => i.status === 'missing')).toBe(true);
  });

  it('serialises to JSON with a numbering caveat and counts', () => {
    const json = JSON.parse(checklistToJson(c));
    expect(json.schema).toBe('tamias.checklist.v1');
    expect(json.note).toMatch(/not the checklist text/);
    expect(json.counts.filled + json.counts.partial + json.counts.missing).toBe(json.items.length);
  });
});

describe('monitoring section of the HTML report', () => {
  const report = buildMonitoringReport(RECORDS, { generatedAt: '2026-12-07T00:00:00Z', stratifyBy: 'scannerModel' });
  const html = generateHtmlReport({ profileName: 'Local', generatedAt: '2026-12-07', records: [], summary: [], monitoring: report });

  it('renders concordance, the period table, alarms, subgroups and the checklist', () => {
    expect(html).toContain('<h2>Real-world monitoring</h2>');
    expect(html).toContain('Agreement with radiologist read');
    expect(html).toContain('2024-05');
    expect(html).toContain('Drift alarms');
    expect(html).toContain('softwareVersion');
    expect(html).toContain('Revolution CT');
    expect(html).toContain('CLAIM 2024');
    expect(html).toContain('Reporting checklist');
    expect(html).toContain('concordance means agreement with the report, not clinical accuracy');
  });

  it('stays self-contained and escapes record text', () => {
    expect(html).not.toMatch(/<script|<link|https?:\/\//i);
    const evil = RECORDS.map((r, i) => (i === 0 ? { ...r, scannerModel: '<b>x</b>' } : r));
    const h2 = generateHtmlReport({
      profileName: 'Local',
      generatedAt: 'now',
      records: [],
      summary: [],
      monitoring: buildMonitoringReport(evil, { generatedAt: 'now', stratifyBy: 'scannerModel' }),
    });
    expect(h2).not.toContain('<b>x</b>');
    expect(h2).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('keeps the benchmark-only report unchanged when there is no monitoring section', () => {
    const plain = generateHtmlReport({ profileName: 'Local', generatedAt: 'now', records: [], summary: [] });
    expect(plain).toContain('No summary rows.');
    expect(plain).not.toContain('Real-world monitoring');
  });
});
