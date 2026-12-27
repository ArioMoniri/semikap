/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Monitor › Overview leads with sensitivity and specificity against the
 * reference (PPA, NPA), each with its Wilson 95% CI and n; overall agreement
 * comes second, labelled as such; failed AI outputs are counted (#263).
 */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MonitorOverview } from '../src/components/MonitorOverview';
import { monitorOverview } from '../src/lib/monitor/alert-rules';
import { monitorConcordance } from '../src/lib/monitor/concordance';
import { parseMonitorNdjson, type MonitorRecord } from '../src/lib/monitor/schema';

const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('Monitor overview headline', () => {
  it('holds PPA, NPA and overall agreement for the latest 30 days, and the failed count', () => {
    const [m] = monitorOverview({ records: sample, entries: [], driftAlarms: [], reference: 'read' });
    const last = sample.map((r) => Date.parse(r.examDate)).reduce((a, b) => Math.max(a, b));
    const window = sample.filter((r) => Date.parse(r.examDate) > last - 30 * 86_400_000);
    const c = monitorConcordance(window);
    expect(m!.last30.ppa).toEqual(c.ppa);
    expect(m!.last30.npa).toEqual(c.npa);
    expect(m!.last30.agreement).toEqual(c.agreement);
    expect(m!.last30.failed).toBe(0);
  });

  it('shows sensitivity and specificity first, then overall agreement', () => {
    const models = monitorOverview({ records: sample, entries: [], driftAlarms: [], reference: 'read' });
    const html = renderToStaticMarkup(<MonitorOverview models={models} reference="read" onAlerts={() => {}} onAgreement={() => {}} />);
    const t = text(html);
    const sens = t.indexOf('Sensitivity vs read (PPA, 95% CI)');
    const spec = t.indexOf('Specificity vs read (NPA, 95% CI)');
    const overall = t.indexOf('Overall agreement (95% CI)');
    expect(sens).toBeGreaterThan(-1);
    expect(spec).toBeGreaterThan(sens);
    expect(overall).toBeGreaterThan(spec);
    expect(t).not.toContain('95% range');
    const p = models[0]!.last30.ppa;
    expect(t).toContain(`${p.estimate.toFixed(3)} (${p.low.toFixed(3)}–${p.high.toFixed(3)}), ${p.x} of ${p.n} read-positive exams`);
    expect(t).toContain('Failed AI outputs|none');
  });

  it('counts failed AI outputs as misses and says so', () => {
    const failed: MonitorRecord[] = sample.map((r, i) => (i % 25 === 0 ? { ...r, aiResult: { ...r.aiResult, result: 'failed' } } : r));
    const models = monitorOverview({ records: failed, entries: [], driftAlarms: [], reference: 'read' });
    expect(models[0]!.last30.failed).toBeGreaterThan(0);
    const html = renderToStaticMarkup(<MonitorOverview models={models} reference="truth" onAlerts={() => {}} onAgreement={() => {}} />);
    expect(text(html)).toContain(`${models[0]!.last30.failed}, counted as negative (a miss if positive)`);
    expect(text(html)).toContain('Sensitivity vs truth (PPA, 95% CI)');
  });
});
