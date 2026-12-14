import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateHtmlReport } from '../src/lib/benchmark/report';
import { appendAuditRecord, type AuditRecord } from '../src/lib/monitor/audit-log';
import { buildMonitoringReport } from '../src/lib/monitor/report';
import { parseMonitorNdjson } from '../src/lib/monitor/schema';
import { alarmRaisedEvents, decisionEvent, stopRuleTriggers, stopRulesFromLog } from '../src/lib/monitor/stop-rules';

const RECORDS = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

describe('monitoring report thresholds', () => {
  it('passes alarm limits through to the drift result', () => {
    const def = buildMonitoringReport(RECORDS, { generatedAt: 'now', stratifyBy: 'modelName' });
    const strict = buildMonitoringReport(RECORDS, {
      generatedAt: 'now',
      stratifyBy: 'modelName',
      params: { cusumH: 50, psiAlarm: 5, alpha: 1e-12 },
    });
    expect(strict.drift!.parameters).toMatchObject({ cusumH: 50, psiAlarm: 5, alpha: 1e-12 });
    const n = (r: typeof def) => r.drift!.alarms.filter((a) => a.severity === 'alarm').length;
    expect(n(strict)).toBeLessThan(n(def));
  });
});

describe('stop rules and audit head in the HTML report', () => {
  it('lists each stop-rule event with its decision and prints the audit head hash', async () => {
    const report = buildMonitoringReport(RECORDS, { generatedAt: 'now', stratifyBy: 'modelName' });
    const triggers = stopRuleTriggers(RECORDS, report.drift!).slice(0, 2);
    let log: AuditRecord[] = [];
    for (const e of alarmRaisedEvents([], triggers, 'Dr <A>')) log = [...log, await appendAuditRecord(log, e)];
    const [first] = stopRulesFromLog(log);
    log = [...log, await appendAuditRecord(log, decisionEvent(first!, { decision: 'pause', reason: 'Checked <b>20</b> cases.', decidedBy: 'Dr <A>' }))];
    const head = { seq: log[log.length - 1]!.seq, hash: log[log.length - 1]!.hash };
    const html = generateHtmlReport({
      profileName: 'Local',
      generatedAt: 'now',
      records: [],
      summary: [],
      monitoring: { ...report, stopRules: stopRulesFromLog(log), auditHead: head },
    });
    expect(html).toContain('<h3>Stop-rule decisions</h3>');
    expect(html).toContain('Pause the model');
    expect(html).toContain('Checked &lt;b&gt;20&lt;/b&gt; cases.');
    expect(html).toContain('Dr &lt;A&gt;');
    expect(html).toContain('Waiting for a decision');
    expect(html).toContain(head.hash);
    expect(html).toContain('ich-triage 3.1.0');
    // The report keeps each built-in method's technical name beside its plain title.
    for (const t of triggers) expect(html).toContain(`method: ${t.ruleLabel}`);
  });

  it('says when no stop rule has fired and leaves the section out when no log was passed', () => {
    const report = buildMonitoringReport(RECORDS, { generatedAt: 'now' });
    const withLog = generateHtmlReport({ profileName: 'L', generatedAt: 'now', records: [], summary: [], monitoring: { ...report, stopRules: [], auditHead: null } });
    expect(withLog).toContain('No stop rule has fired.');
    const without = generateHtmlReport({ profileName: 'L', generatedAt: 'now', records: [], summary: [], monitoring: report });
    expect(without).not.toContain('Stop-rule decisions');
  });
});
