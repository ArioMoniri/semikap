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
  it('says an untouched file is internally consistent, gives the full head hash, and asks for an outside comparison', async () => {
    const log = await build(4);
    const r = await verifyAuditFile(exportOf(log));
    expect(r.ok).toBe(true);
    expect(r.headHash).toBe(log[3]!.hash);
    expect(r.message).toBe(
      'The file is internally consistent: 4 records, hash chain intact, and record 4 is the head the header names. ' +
        'Compare its hash (below) with a head hash you recorded elsewhere: a file cut short with a rewritten header also passes this check.',
    );
    expect(r.message).not.toMatch(/^OK/);
  });

  it('fails when the header names no head but the file has records (last record removed, header edited)', async () => {
    const log = await build(4);
    const lines = exportOf(log).trimEnd().split('\n');
    const header = JSON.parse(lines[0]!) as Record<string, unknown>;
    const edited = [JSON.stringify({ ...header, records: 3, head: null }), ...lines.slice(1, 4)].join('\n');
    const r = await verifyAuditFile(edited);
    expect(r.ok).toBe(false);
    expect(r.message).toBe('The file header names no head record, but the file has 3 records: the header was changed after the export.');
    const noHead = { ...header, records: 3 };
    delete noHead.head;
    expect((await verifyAuditFile([JSON.stringify(noHead), ...lines.slice(1, 4)].join('\n'))).ok).toBe(false);
  });

  it('says when the header record count is not a number', async () => {
    const log = await build(4);
    const lines = exportOf(log).trimEnd().split('\n');
    const header = JSON.parse(lines[0]!) as Record<string, unknown>;
    const r = await verifyAuditFile([JSON.stringify({ ...header, records: '4' }), ...lines.slice(1)].join('\n'));
    expect(r.ok).toBe(false);
    expect(r.message).toBe('The file header\'s record count is not a number.');
  });

  it('names the first broken record when a record was edited', async () => {
    const log = await build(4);
    const lines = exportOf(log).trimEnd().split('\n');
    lines[3] = lines[3]!.replace('"count":2', '"count":20'); // record seq 2
    const r = await verifyAuditFile(lines.join('\n'));
    expect(r.ok).toBe(false);
    expect(r.brokenSeq).toBe(2);
    // 1-based, like "4 records": seq 2 is the third record. The record is named once.
    expect(r.message).toBe('Broken at record 3: it was changed after it was written (its hash does not match).');
  });

  it('catches a removed record and a file cut short at the end', async () => {
    const log = await build(4);
    const lines = exportOf(log).trimEnd().split('\n');
    const gap = await verifyAuditFile([lines[0], lines[1], lines[3], lines[4]].join('\n'));
    expect(gap.ok).toBe(false);
    // Record 1 is gone, so record 2 follows record 0: the first record out of place.
    expect(gap.brokenSeq).toBe(2);
    // The second record in the file carries seq 2 where seq 1 belongs.
    expect(gap.message).toBe('Broken at record 2: its sequence number is 2, expected 1: a record is missing or out of order.');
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
    expect(await checkAuditAnchor(log, log[2]!.hash)).toBe('Matches record 3; the log up to it is unchanged and 1 record was added since.');
    expect(await checkAuditAnchor(log, log[1]!.hash)).toBe('Matches record 2; the log up to it is unchanged and 2 records were added since.');
    expect(await checkAuditAnchor(log, log[3]!.hash)).toBe('Matches record 4; the log up to it is unchanged.');
    expect(await checkAuditAnchor(log, 'abc')).toBe('Enter a 64-character SHA-256 hash.');
  });
});
