/**
 * Checks a person runs on the monitoring audit log from the Monitoring page:
 * a head hash written down earlier against the log in this browser, and an
 * exported NDJSON file (`auditLogToNdjson`) against its own hash chain and
 * header. Both use {@link verifyAuditLog}. Messages are for the user and
 * number records 1-based ({@link recordNumber}).
 */
import { parseAuditNdjson, recordNumber, verifyAuditLog, type AuditRecord } from './audit-log';
import { count } from '../ui/format';

/** Check a recorded head hash against the log. */
export async function checkAuditAnchor(log: readonly AuditRecord[], text: string): Promise<string> {
  const hash = text.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return 'Enter a 64-character SHA-256 hash.';
  const at = log.find((r) => r.hash === hash);
  if (!at) {
    return 'This hash is not in the log: the log was cut short or rewritten after it was recorded, or it belongs to another profile.';
  }
  const v = await verifyAuditLog(log, { anchor: { seq: at.seq, hash } });
  if (!v.ok) return `Record ${recordNumber(at.seq)} matches, but the chain is broken at record ${recordNumber(v.broken?.index ?? 0)}: ${v.broken?.message}.`;
  const added = log.length - 1 - at.seq;
  return `Matches record ${recordNumber(at.seq)}; the log up to it is unchanged${added > 0 ? ` and ${count(added, 'record')} ${added === 1 ? 'was' : 'were'} added since` : ''}.`;
}

export interface AuditFileCheck {
  ok: boolean;
  message: string;
  /** Sequence number of the first record that fails, when one does. */
  brokenSeq?: number | null;
  /** The head record's full SHA-256, when the file checks out, to compare with one recorded elsewhere. */
  headHash?: string;
}

/**
 * Verify an exported audit log file: every line parses, the hash chain is
 * intact from the genesis, the record count matches the header, and the last
 * record is the head the header names. Reports the first broken record.
 * Passing only says the file is internally consistent: a file cut short with
 * a rewritten header passes too, so the OK message asks the user to compare
 * the head hash with one recorded elsewhere.
 */
export async function verifyAuditFile(text: string): Promise<AuditFileCheck> {
  let parsed: ReturnType<typeof parseAuditNdjson>;
  try {
    parsed = parseAuditNdjson(text);
  } catch (e) {
    const lines = text.split('\n');
    const bad = lines.findIndex((l, i) => {
      if (i === 0 || !l.trim()) return false;
      try {
        JSON.parse(l);
        return false;
      } catch {
        return true;
      }
    });
    const msg = (e as Error).message;
    return { ok: false, message: bad > 0 && !/not a TAMIAS/.test(msg) ? `Line ${bad + 1} is not valid JSON.` : `This file is ${msg}.` };
  }
  const { header, records } = parsed;
  const v = await verifyAuditLog(records);
  if (!v.ok) {
    const seq = v.broken?.seq ?? null;
    return { ok: false, brokenSeq: seq, message: `Broken at record ${recordNumber(v.broken?.index ?? 0)}: ${v.broken?.message}.` };
  }
  if (typeof header.records !== 'number' || !Number.isInteger(header.records)) {
    return { ok: false, message: "The file header's record count is not a number." };
  }
  if (header.records !== records.length) {
    return {
      ok: false,
      message: `The file header says ${count(header.records, 'record')} but the file has ${records.length}: records were removed from the end or added after the export.`,
    };
  }
  const head = v.head;
  if (!head) return { ok: true, message: 'The file holds no records.' };
  if (!header.head) {
    return {
      ok: false,
      message: `The file header names no head record, but the file has ${count(records.length, 'record')}: the header was changed after the export.`,
    };
  }
  if (head.seq !== header.head.seq || head.hash !== header.head.hash) {
    return { ok: false, brokenSeq: head.seq, message: 'The last record is not the head named in the file header: the file was changed after the export.' };
  }
  return {
    ok: true,
    headHash: head.hash,
    message:
      `The file is internally consistent: ${count(records.length, 'record')}, hash chain intact, and record ${recordNumber(records.length - 1)} is the head the header names. ` +
      'Compare its hash (below) with a head hash you recorded elsewhere: a file cut short with a rewritten header also passes this check.',
  };
}
