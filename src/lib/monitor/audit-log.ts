/**
 * Tamper-evident audit log for monitoring events — `tamias.audit.v1`.
 *
 * Every record carries a sequence number (0, 1, 2, ...), a timestamp, the
 * hash of the record before it (`prev`; 64 zeros for the first) and its own
 * hash:
 *
 *   hash = SHA-256( prev + canonicalJson(record without `hash`) )
 *
 * as lowercase hex, computed with WebCrypto. Changing, removing or reordering
 * a record in the middle breaks the chain at that point, and
 * {@link verifyAuditLog} reports the first broken link.
 *
 * What a local chain cannot do: someone who can write the browser's storage
 * can rewrite the whole chain from the edit onwards, or cut records off the
 * end, and the result verifies. To catch that, write the head hash down (or
 * sign it) somewhere else and pass it to {@link verifyAuditLog} as an anchor.
 *
 * Pure module: no DOM, no storage, no network.
 */

export const AUDIT_SCHEMA = 'tamias.audit.v1' as const;
/** Format version of each record. */
const AUDIT_RECORD_VERSION = 1;
/** `prev` of the first record. */
export const AUDIT_GENESIS = '0'.repeat(64);

export type AuditKind =
  /** Records were imported or built from benchmark runs (added, or replacing the previous set). */
  | 'records.import'
  /** The saved records were removed from the profile. */
  | 'records.clear'
  /** An alarm limit or analysis setting changed. */
  | 'settings.change'
  /** A drift or performance alarm fired; opens a stop-rule event. */
  | 'alarm.raised'
  /** A person recorded a decision on a stop-rule event. */
  | 'alarm.acknowledged'
  /** Embedding drift was run: encoder, set sizes and test results (no set names). */
  | 'embedding-drift.run'
  /** Something was exported (file name and what it was). */
  | 'export'
  // Locked-plan studies (#258, decision 1): each study keeps its own chain,
  // and the profile keeps an index chain of its studies (src/lib/plan/study.ts).
  /** A study was started, with its draft plan. */
  | 'plan.created'
  /** Version 1 of a study's plan was locked with its data fingerprint. */
  | 'plan.locked'
  /** Results of a locked version were computed for the first time. */
  | 'results.opened'
  /** A new locked version was added, with its reason. */
  | 'plan.amended'
  /** A new study that follows this one was started. */
  | 'study.superseded'
  /** A person decided a review-queue item. */
  | 'review.decided'
  /** Corrections from review were saved as a new reference version; the locked one stays (#287 PV8). */
  | 'reference.versioned'
  /** A study was set aside. It is kept and listed, never deleted. */
  | 'study.tombstoned';

/** What a caller appends. */
export interface AuditEvent {
  kind: AuditKind;
  /** Who did it: the local profile name. An alarm names the profile that was open when it fired. */
  actor: string;
  /** JSON data only: no undefined in arrays, finite numbers. Never patient identifiers. */
  data: Record<string, unknown>;
}

export interface AuditRecord extends AuditEvent {
  v: typeof AUDIT_RECORD_VERSION;
  seq: number;
  /** ISO 8601 UTC; never earlier than the previous record's. */
  ts: string;
  prev: string;
  hash: string;
}

export interface AuditHead {
  seq: number;
  hash: string;
}

export type BrokenReason = 'format' | 'seq' | 'prev' | 'time' | 'hash' | 'anchor';

export interface AuditVerification {
  ok: boolean;
  length: number;
  /** Last record of the log as given (null when empty). */
  head: AuditHead | null;
  /** The first broken link. */
  /**
   * The first failure. `index` is the record's 0-based position in the log;
   * show it to people 1-based ({@link recordNumber}). `message` does not name
   * the record, so the caller can say "record N: …" once.
   */
  broken?: { index: number; seq: number | null; reason: BrokenReason; message: string };
}

// ---------------------------------------------------------------------------
// Canonical JSON
// ---------------------------------------------------------------------------

/**
 * JSON with object keys sorted (by UTF-16 code units, as RFC 8785 does) at
 * every depth, no whitespace, and `undefined` properties left out. Numbers
 * must be finite. Strings and numbers are written as `JSON.stringify` writes
 * them, which matches RFC 8785 for the values this log holds.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError(`canonical JSON needs finite numbers, got ${value}`);
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
    }
    default:
      throw new TypeError(`canonical JSON cannot hold a ${typeof value}`);
  }
}

/** Lowercase hex SHA-256 of some bytes (WebCrypto). */
async function sha256HexBytes(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Lowercase hex SHA-256 of a string's UTF-8 bytes (WebCrypto). */
export function sha256Hex(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

/** What an import event records about the file it came from. */
export interface ImportFileAudit {
  /** A generic label from the file type ("CSV import"), never the file name. */
  source: string;
  /** SHA-256 of the file's bytes as read, before any pseudonymisation. */
  fileSha256: string;
}

/**
 * The audit data for an imported file. The file name is left out on purpose:
 * names like `MRN123_ICH.csv` carry identifiers, and the log is append-only,
 * so Forget could not take them back out. The hash still ties the event to
 * the exact file.
 */
export async function importFileAudit(fileName: string, bytes: Uint8Array<ArrayBuffer>): Promise<ImportFileAudit> {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase();
  const type = ext === 'ndjson' || ext === 'jsonl' ? 'NDJSON' : ext === 'json' ? 'JSON' : ext === 'csv' ? 'CSV' : 'File';
  return { source: `${type} import`, fileSha256: await sha256HexBytes(bytes) };
}

function hashOf(body: Omit<AuditRecord, 'hash'>): Promise<string> {
  return sha256Hex(body.prev + canonicalJson(body));
}

// ---------------------------------------------------------------------------
// Append
// ---------------------------------------------------------------------------

/**
 * How a record is numbered for people: 1-based, so the last of 4 records is
 * "record 4" (its `seq` field is 3).
 */
export const recordNumber = (index: number): number => index + 1;

/** The last record's sequence number and hash, or null for an empty log. */
export function auditHead(log: readonly AuditRecord[]): AuditHead | null {
  const last = log[log.length - 1];
  return last ? { seq: last.seq, hash: last.hash } : null;
}

/**
 * The record that follows `log` for `event`. Does not change `log`. The
 * timestamp is `now` (default: the clock), raised to the previous record's
 * when the clock has gone back, so timestamps never decrease.
 */
export async function appendAuditRecord(log: readonly AuditRecord[], event: AuditEvent, opts: { now?: string } = {}): Promise<AuditRecord> {
  const last = log[log.length - 1];
  let ts = opts.now ?? new Date().toISOString();
  if (last && Date.parse(ts) < Date.parse(last.ts)) ts = last.ts;
  const body: Omit<AuditRecord, 'hash'> = {
    v: AUDIT_RECORD_VERSION,
    seq: last ? last.seq + 1 : 0,
    ts,
    kind: event.kind,
    actor: event.actor,
    data: JSON.parse(canonicalJson(event.data)) as Record<string, unknown>,
    prev: last ? last.hash : AUDIT_GENESIS,
  };
  return { ...body, hash: await hashOf(body) };
}

// ---------------------------------------------------------------------------
// Verify
// ---------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/;

function formatProblem(r: unknown): string | null {
  if (!r || typeof r !== 'object') return 'not an object';
  const x = r as Partial<AuditRecord>;
  if (x.v !== AUDIT_RECORD_VERSION) return `unknown record version ${String(x.v)}`;
  if (!Number.isInteger(x.seq) || (x.seq as number) < 0) return 'seq is not a non-negative integer';
  if (typeof x.ts !== 'string' || Number.isNaN(Date.parse(x.ts))) return 'ts is not a date';
  if (typeof x.kind !== 'string' || typeof x.actor !== 'string') return 'kind or actor missing';
  if (!x.data || typeof x.data !== 'object' || Array.isArray(x.data)) return 'data is not an object';
  if (typeof x.prev !== 'string' || !HEX64.test(x.prev)) return 'prev is not a SHA-256 hex digest';
  if (typeof x.hash !== 'string' || !HEX64.test(x.hash)) return 'hash is not a SHA-256 hex digest';
  return null;
}

/**
 * Check every link of the chain and report the first one that is broken:
 * a malformed record, a sequence number that is not the previous + 1 (the
 * first must be 0), a `prev` that is not the previous record's hash, a
 * timestamp earlier than the previous one, or a hash that does not match the
 * record. With `anchor` (a head written down earlier), also check that the
 * record with that sequence number is still there with that hash; this is
 * what catches a log that was cut short or rewritten from start to end.
 */
export async function verifyAuditLog(log: readonly AuditRecord[], opts: { anchor?: AuditHead } = {}): Promise<AuditVerification> {
  const head = auditHead(log);
  const fail = (index: number, seq: number | null, reason: BrokenReason, message: string): AuditVerification => ({
    ok: false,
    length: log.length,
    head,
    broken: { index, seq, reason, message },
  });
  for (let i = 0; i < log.length; i++) {
    const r = log[i]!;
    const problem = formatProblem(r);
    if (problem) return fail(i, Number.isInteger(r?.seq) ? r.seq : null, 'format', problem);
    const before = i > 0 ? log[i - 1]! : null;
    const wantSeq = before ? before.seq + 1 : 0;
    if (r.seq !== wantSeq) {
      return fail(i, r.seq, 'seq', `its sequence number is ${r.seq}, expected ${wantSeq}: a record is missing or out of order`);
    }
    const wantPrev = before ? before.hash : AUDIT_GENESIS;
    if (r.prev !== wantPrev) return fail(i, r.seq, 'prev', 'it does not link to the record before it');
    if (before && Date.parse(r.ts) < Date.parse(before.ts)) return fail(i, r.seq, 'time', 'it is dated before the record before it');
    const { hash, ...body } = r;
    let computed: string;
    try {
      computed = await hashOf(body);
    } catch (e) {
      return fail(i, r.seq, 'format', (e as Error).message);
    }
    if (computed !== hash) return fail(i, r.seq, 'hash', 'it was changed after it was written (its hash does not match)');
  }
  const anchor = opts.anchor;
  if (anchor) {
    const at = log.findIndex((r) => r.seq === anchor.seq);
    if (at < 0) {
      return fail(log.length, anchor.seq, 'anchor', 'the log ends before the recorded head: records were removed from the end');
    }
    if (log[at]!.hash !== anchor.hash.toLowerCase()) {
      return fail(at, anchor.seq, 'anchor', 'it does not have the recorded head hash: the log was rewritten');
    }
  }
  return { ok: true, length: log.length, head };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface AuditExportHeader {
  schema: typeof AUDIT_SCHEMA;
  profile: string;
  exportedAt: string;
  records: number;
  head: AuditHead | null;
  genesis: string;
  algorithm: string;
}

const ALGORITHM = 'SHA-256(prev + canonical JSON of the record without its hash)';

/** NDJSON: a header line with the head hash, then one record per line. */
export function auditLogToNdjson(log: readonly AuditRecord[], meta: { profile: string; exportedAt?: string }): string {
  const header: AuditExportHeader = {
    schema: AUDIT_SCHEMA,
    profile: meta.profile,
    exportedAt: meta.exportedAt ?? new Date().toISOString(),
    records: log.length,
    head: auditHead(log),
    genesis: AUDIT_GENESIS,
    algorithm: ALGORITHM,
  };
  return [header, ...log].map((x) => JSON.stringify(x)).join('\n') + '\n';
}

/** Read an export back. Throws when the first line is not an audit-log header. */
export function parseAuditNdjson(text: string): { header: AuditExportHeader; records: AuditRecord[] } {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  let header: AuditExportHeader | null = null;
  try {
    const h = lines.length ? (JSON.parse(lines[0]!) as AuditExportHeader) : null;
    if (h && h.schema === AUDIT_SCHEMA) header = h;
  } catch {
    /* reported below */
  }
  if (!header) throw new Error('not a TAMIAS audit log export (first line must be a tamias.audit.v1 header)');
  return { header, records: lines.slice(1).map((l) => JSON.parse(l) as AuditRecord) };
}
