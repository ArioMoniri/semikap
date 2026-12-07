import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_GENESIS,
  AUDIT_SCHEMA,
  appendAuditRecord,
  auditHead,
  auditLogToNdjson,
  canonicalJson,
  importFileAudit,
  parseAuditNdjson,
  verifyAuditLog,
  type AuditRecord,
} from '../src/lib/monitor/audit-log';

const clock = (start = Date.parse('2026-12-01T09:00:00Z')) => {
  let t = start;
  return () => new Date((t += 1000)).toISOString();
};

async function build(n: number): Promise<AuditRecord[]> {
  const now = clock();
  let log: AuditRecord[] = [];
  for (let i = 0; i < n; i++) {
    log = [...log, await appendAuditRecord(log, { kind: 'records.import', actor: 'Dr A', data: { count: i, source: `f${i}.csv` } }, { now: now() })];
  }
  return log;
}

describe('canonical JSON', () => {
  it('sorts keys at every depth and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' }, u: undefined })).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it('escapes strings as JSON does and keeps unicode', () => {
    expect(canonicalJson({ s: 'a"b\\c\n', k: 'Ünïcode' })).toBe('{"k":"Ünïcode","s":"a\\"b\\\\c\\n"}');
  });

  it('refuses numbers that JSON cannot carry', () => {
    expect(() => canonicalJson({ x: NaN })).toThrow(/finite/);
    expect(() => canonicalJson({ x: Infinity })).toThrow(/finite/);
  });
});

describe('hash chain', () => {
  it('links each record to the previous hash with a SHA-256 over prev + canonical JSON', async () => {
    const log = await build(3);
    expect(log.map((r) => r.seq)).toEqual([0, 1, 2]);
    expect(log[0]!.prev).toBe(AUDIT_GENESIS);
    expect(AUDIT_GENESIS).toMatch(/^0{64}$/);
    for (let i = 0; i < log.length; i++) {
      const { hash, ...body } = log[i]!;
      const expected = createHash('sha256')
        .update(body.prev + canonicalJson(body), 'utf8')
        .digest('hex');
      expect(hash).toBe(expected);
      if (i > 0) expect(body.prev).toBe(log[i - 1]!.hash);
    }
    expect(auditHead(log)).toEqual({ seq: 2, hash: log[2]!.hash });
    expect(auditHead([])).toBeNull();
  });

  it('keeps timestamps from going backwards when the clock does', async () => {
    const a = await appendAuditRecord([], { kind: 'export', actor: 'x', data: { file: 'a' } }, { now: '2026-12-01T10:00:00.000Z' });
    const b = await appendAuditRecord([a], { kind: 'export', actor: 'x', data: { file: 'b' } }, { now: '2026-12-01T09:00:00.000Z' });
    expect(b.ts).toBe('2026-12-01T10:00:00.000Z');
  });

  it('verifies an intact log', async () => {
    const log = await build(5);
    const v = await verifyAuditLog(log);
    expect(v).toMatchObject({ ok: true, length: 5, head: { seq: 4, hash: log[4]!.hash } });
    expect(v.broken).toBeUndefined();
    expect(await verifyAuditLog([])).toMatchObject({ ok: true, length: 0, head: null });
  });

  it('reports the first broken link when a record in the middle is edited', async () => {
    const log = await build(5);
    const edited = log.map((r) => ({ ...r, data: { ...r.data } }));
    (edited[2]!.data as { count: number }).count = 99;
    const v = await verifyAuditLog(edited);
    expect(v.ok).toBe(false);
    expect(v.broken).toMatchObject({ index: 2, seq: 2, reason: 'hash' });
  });

  it('reports a record whose hash was recomputed after an edit at the next link', async () => {
    const log = await build(4);
    const { hash: _old, ...body } = log[1]!;
    const forged = { ...body, data: { count: 42, source: 'forged.csv' } };
    const hash = createHash('sha256').update(forged.prev + canonicalJson(forged), 'utf8').digest('hex');
    const v = await verifyAuditLog([log[0]!, { ...forged, hash }, log[2]!, log[3]!]);
    expect(v.broken).toMatchObject({ index: 2, seq: 2, reason: 'prev' });
  });

  it('reports a deleted record in the middle', async () => {
    const log = await build(5);
    const v = await verifyAuditLog([log[0]!, log[1]!, log[3]!, log[4]!]);
    expect(v.broken).toMatchObject({ index: 2, seq: 3, reason: 'seq' });
  });

  it('reports a log that does not start at sequence 0', async () => {
    const log = await build(3);
    const v = await verifyAuditLog(log.slice(1));
    expect(v.broken).toMatchObject({ index: 0, reason: 'seq' });
  });

  it('reports a malformed record', async () => {
    const log = await build(2);
    const v = await verifyAuditLog([log[0]!, { ...log[1]!, hash: 'nothex' }]);
    expect(v.broken).toMatchObject({ index: 1, reason: 'format' });
  });

  it('cannot see a cut at the end without an anchor, but an anchored head catches it', async () => {
    const log = await build(5);
    const anchor = auditHead(log)!;
    const cut = log.slice(0, 3);
    expect((await verifyAuditLog(cut)).ok).toBe(true);
    const v = await verifyAuditLog(cut, { anchor });
    expect(v.ok).toBe(false);
    expect(v.broken).toMatchObject({ reason: 'anchor' });
    // An older anchor still matches a log that has grown since.
    expect((await verifyAuditLog(log, { anchor: { seq: 1, hash: log[1]!.hash } })).ok).toBe(true);
  });

  it('cannot see a fully rewritten chain without an anchor, but an anchored head catches it', async () => {
    const original = await build(3);
    const now = clock(Date.parse('2027-01-01T00:00:00Z'));
    let rewritten: AuditRecord[] = [];
    for (let i = 0; i < 3; i++) {
      rewritten = [...rewritten, await appendAuditRecord(rewritten, { kind: 'records.import', actor: 'Mallory', data: { count: i } }, { now: now() })];
    }
    expect((await verifyAuditLog(rewritten)).ok).toBe(true);
    const v = await verifyAuditLog(rewritten, { anchor: auditHead(original)! });
    expect(v.broken).toMatchObject({ index: 2, seq: 2, reason: 'anchor' });
  });
});

describe('export', () => {
  it('writes a header with the head hash and one record per line, and reads it back', async () => {
    const log = await build(3);
    const text = auditLogToNdjson(log, { profile: 'Dr A', exportedAt: '2026-12-07T12:00:00.000Z' });
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    const header = JSON.parse(lines[0]!);
    expect(header).toEqual({
      schema: AUDIT_SCHEMA,
      profile: 'Dr A',
      exportedAt: '2026-12-07T12:00:00.000Z',
      records: 3,
      head: { seq: 2, hash: log[2]!.hash },
      genesis: AUDIT_GENESIS,
      algorithm: 'SHA-256(prev + canonical JSON of the record without its hash)',
    });
    const back = parseAuditNdjson(text);
    expect(back.records).toEqual(log);
    expect(back.header.head).toEqual({ seq: 2, hash: log[2]!.hash });
    expect((await verifyAuditLog(back.records, { anchor: back.header.head! })).ok).toBe(true);
  });

  it('refuses a file that is not an audit export', () => {
    expect(() => parseAuditNdjson('{"schema":"tamias.monitor.v2"}\n')).toThrow(/not a TAMIAS audit log/);
    expect(() => parseAuditNdjson('')).toThrow(/not a TAMIAS audit log/);
  });

  it('a header whose head does not match the records fails verification against it', async () => {
    const log = await build(3);
    const text = auditLogToNdjson(log.slice(0, 2), { profile: 'p', exportedAt: '2026-12-07T12:00:00.000Z' }).replace(
      log[1]!.hash,
      log[2]!.hash,
    );
    const back = parseAuditNdjson(text);
    const v = await verifyAuditLog(back.records, { anchor: back.header.head! });
    expect(v.ok).toBe(false);
  });
});

describe('import events', () => {
  it('never puts the file name in the log, only a generic label and the hash of the bytes', async () => {
    const name = 'MRN123_ICH.csv';
    const bytes = new TextEncoder().encode('accession_number,ai_result\nabc,positive\n');
    const data = await importFileAudit(name, bytes);
    expect(data).toEqual({ source: 'CSV import', fileSha256: createHash('sha256').update(bytes).digest('hex') });
    const r = await appendAuditRecord([], { kind: 'records.import', actor: 'Dr A', data: { ...data, records: 1 } });
    const exported = auditLogToNdjson([r], { profile: 'Dr A' });
    expect(exported).not.toContain('MRN123');
    expect(exported).not.toContain(name);
  });

  it('labels by file type only', async () => {
    const b = new Uint8Array([1]);
    expect((await importFileAudit('a.ndjson', b)).source).toBe('NDJSON import');
    expect((await importFileAudit('a.JSONL', b)).source).toBe('NDJSON import');
    expect((await importFileAudit('a.json', b)).source).toBe('JSON import');
    expect((await importFileAudit('MRN9', b)).source).toBe('File import');
  });
});
