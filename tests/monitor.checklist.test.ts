import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECKLIST_NAMES, buildChecklist, checklistToJson } from '../src/lib/monitor/checklist';
import { buildMonitoringReport } from '../src/lib/monitor/report';
import { generateHtmlReport } from '../src/lib/benchmark/report';
import { parseMonitorNdjson } from '../src/lib/monitor/schema';
import { monitorDrift } from '../src/lib/monitor/drift';
import { count } from '../src/lib/ui/format';

const RECORDS = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

describe('buildChecklist', () => {
  const c = buildChecklist({ monitorRecords: RECORDS, reference: 'read', drift: monitorDrift(RECORDS) });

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

  it('describes de-identification as the parser enforces it', () => {
    const d = c.items.find((i) => i.id === 'CLAIM 2024:de-identification')!;
    expect(d.evidence).toMatch(/16-128 lowercase hex/);
    expect(d.evidence).toMatch(/per-profile random salt/);
    expect(d.evidence).toMatch(/cannot prove/);
  });

  it('uses the drift result and reference it is given, so it agrees with the report', () => {
    const custom = buildMonitoringReport(RECORDS, {
      generatedAt: 'now',
      reference: 'truth',
      stratifyBy: 'modelName',
      windows: { baseline: { to: '2024-03-01' } },
    });
    const alarms = custom.drift!.alarms.filter((a) => a.severity === 'alarm').length;
    const warnings = custom.drift!.alarms.filter((a) => a.severity === 'warning').length;
    const mon = custom.checklist.items.find((i) => i.id === 'TRIPOD+AI:model-updating')!;
    expect(mon.evidence).toContain(`Baseline ${custom.drift!.windows.baseline} exams`);
    expect(mon.evidence).toContain(`${count(alarms, 'alarm')}, ${count(warnings, 'warning')}`);
    expect(mon.evidence).not.toMatch(/\(s\)/);
    const cross = custom.checklist.items.find((i) => i.id === 'STARD-AI:cross-tabulation')!;
    const t = custom.concordance.table;
    expect(cross.evidence).toBe(`AI+/truth+ ${t.a}, AI+/truth- ${t.b}, AI-/truth+ ${t.c}, AI-/truth- ${t.d} (n = ${custom.concordance.n}).`);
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
    const empty = buildChecklist({ monitorRecords: [], reference: 'read', drift: null });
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
  const report = buildMonitoringReport(RECORDS, { generatedAt: '2026-12-07T00:00:00Z', stratifyBy: 'modelName' });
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

  it('names the alarm limits in the plain words Monitor uses, with the method in brackets (#157)', () => {
    expect(html).toMatch(/mix-shift limit \(PSI\) 0\.25/);
    expect(html).toMatch(/running-total limit \(CUSUM h\) \d/);
    expect(html).not.toContain('PSI alarm');
  });

  it('stays self-contained and escapes record text', () => {
    expect(html).not.toMatch(/<script|<link|https?:\/\//i);
    const evil = RECORDS.map((r, i) => (i === 0 ? { ...r, modelName: '<b>x</b>' } : r));
    const h2 = generateHtmlReport({
      profileName: 'Local',
      generatedAt: 'now',
      records: [],
      summary: [],
      monitoring: buildMonitoringReport(evil, { generatedAt: 'now', stratifyBy: 'modelName' }),
    });
    expect(h2).not.toContain('<b>x</b>');
    expect(h2).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('titles a monitoring-only export as a monitoring report and shows x/n per period', () => {
    expect(html).toContain('<title>TAMIAS Monitoring Report — Local</title>');
    const may = report.series.find((p) => p.period === '2024-05')!;
    expect(html).toContain(`${may.agreement.x}/${may.agreement.n}`);
  });

  it('reports weighted kappa when reads and AI outputs are graded', () => {
    expect(report.ordinal).toBeNull();
    expect(html).not.toContain('Weighted kappa');
    const graded = RECORDS.map((r, i) => ({
      ...r,
      aiResult: { ...r.aiResult, ordinal: i % 4, ordinalLevels: 4 },
      ...(r.read ? { read: { ...r.read, ordinal: (i + (i % 3 === 0 ? 1 : 0)) % 4 } } : {}),
    }));
    const m = buildMonitoringReport(graded, { generatedAt: 'now' });
    expect(m.ordinal!.n).toBe(194);
    expect(m.ordinal!.grades).toEqual([0, 1, 2, 3]);
    const h = generateHtmlReport({ profileName: 'Local', generatedAt: 'now', records: [], summary: [], monitoring: m });
    expect(h).toContain('Weighted kappa, linear (95% CI)');
    expect(h).toContain('Weighted kappa, quadratic (95% CI)');
  });

  it('keeps the benchmark-only report unchanged when there is no monitoring section', () => {
    const plain = generateHtmlReport({ profileName: 'Local', generatedAt: 'now', records: [], summary: [] });
    expect(plain).toContain('No summary rows.');
    expect(plain).not.toContain('Real-world monitoring');
    expect(plain).toContain('<title>TAMIAS Benchmark Report — Local</title>');
  });
});
