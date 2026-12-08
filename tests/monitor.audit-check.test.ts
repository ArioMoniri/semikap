import { describe, expect, it } from 'vitest';
import { appendAuditRecord, auditLogToNdjson, type AuditRecord } from '../src/lib/monitor/audit-log';
import { checkAuditAnchor, verifyAuditFile } from '../src/lib/monitor/audit-check';

async function build(n: number): Promise<AuditRecord[]> {
  let t = Date.parse('2026-12-01T09:00:00Z');
  let log: AuditRecord[] = [];
  for (let i = 0; i < n; i++) {
    log = [...log, await appendAuditRecord(log, { kind: 'records.import', actor: 'Dr A', data: { count: i } }, { now: new Date((t += 1000)).toISOString() })];
  }
  return log;
}
const exportOf = (log: AuditRecord[]) => auditLogToNdjson(log, { profile: 'Dr A', exportedAt: '2026-12-07T12:00:00.000Z' });

describe('verify an exported audit log file', () => {
  it('reports OK with the record count and head for an untouched file', async () => {
    const log = await build(4);
    const r = await verifyAuditFile(exportOf(log));
    expect(r.ok).toBe(true);
    expect(r.message).toBe(`OK: 4 records, hash chain intact, head record 3 matches the file header (SHA-256 ${log[3]!.hash.slice(0, 16)}…).`);
  });

  it('names the first broken record when a record was edited', async () => {
    const log = await build(4);
    const lines = exportOf(log).trimEnd().split('\n');
    lines[3] = lines[3]!.replace('"count":2', '"count":20'); // record seq 2
    const r = await verifyAuditFile(lines.join('\n'));
    expect(r.ok).toBe(false);
    expect(r.brokenSeq).toBe(2);
    expect(r.message).toMatch(/^Broken at record 2: record 2 was changed after it was written/);
  });

  it('catches a removed record and a file cut short at the end', async () => {
    const log = await build(4);
    const lines = exportOf(log).trimEnd().split('\n');
    const gap = await verifyAuditFile([lines[0], lines[1], lines[3], lines[4]].join('\n'));
    expect(gap.ok).toBe(false);
    // Record 1 is gone, so record 2 follows record 0: the first record out of place.
    expect(gap.brokenSeq).toBe(2);
    expect(gap.message).toMatch(/^Broken at record 2: .*missing or out of order/);
    const cut = await verifyAuditFile(lines.slice(0, 3).join('\n'));
    expect(cut.ok).toBe(false);
    expect(cut.message).toMatch(/header says 4 records but the file has 2/);
  });

  it('refuses a file that is not an audit export, or a line that is not JSON', async () => {
    expect((await verifyAuditFile('caseId,model\n')).message).toMatch(/not a TAMIAS audit log export/);
    const lines = exportOf(await build(2)).trimEnd().split('\n');
    lines[2] = '{not json';
    const r = await verifyAuditFile(lines.join('\n'));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/^Line 3 is not valid JSON/);
  });
});

describe('check against a recorded head', () => {
  it('says "1 record was added since", and "2 records were"', async () => {
    const log = await build(4);
    expect(await checkAuditAnchor(log, log[2]!.hash)).toBe('Matches record 2; the log up to it is unchanged and 1 record was added since.');
    expect(await checkAuditAnchor(log, log[1]!.hash)).toBe('Matches record 1; the log up to it is unchanged and 2 records were added since.');
    expect(await checkAuditAnchor(log, log[3]!.hash)).toBe('Matches record 3; the log up to it is unchanged.');
    expect(await checkAuditAnchor(log, 'abc')).toBe('Enter a 64-character SHA-256 hash.');
  });
});
