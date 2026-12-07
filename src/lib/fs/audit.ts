/**
 * Append-only local audit log in OPFS.
 *
 * Each record is a single JSON object on its own line (NDJSON). The log lives
 * at OPFS:/tamias-audit.log (in memory for the session where the browser
 * window allows no storage). It is not synced anywhere — the contents stay on
 * the user's disk inside the browser's storage area.
 *
 * Use cases:
 *  - Defensible record of what model was run on which file (by hash) at what
 *    time, with what backend
 *  - Light-weight forensic trail if a result is ever questioned
 *  - The audit log itself is exportable from the Settings panel
 */

import type { Bytes } from '../../types';
import { asBytes } from '../../types';
import { sessionStore, warnStorage } from './storage-probe';

const LOG_FILE = 'tamias-audit.log';

export interface AuditEntry {
  ts: string;
  /** What kind of event this is. Free-form so we can extend later. */
  kind: 'inference' | 'export' | 'model-cache' | 'model-cache-delete' | 'app-start' | 'app-error';
  /** Human-readable message; safe to render in UI. */
  message: string;
  /** Optional structured payload. Avoid putting PHI here. */
  details?: Record<string, unknown>;
}

/** The OPFS root, or memory for the session where OPFS is blocked (private window). */
const store = sessionStore(null);

async function readAll(): Promise<Bytes> {
  try {
    const dir = await store.dir();
    const fh = await dir.getFileHandle(LOG_FILE);
    const file = await fh.getFile();
    return asBytes(new Uint8Array(await file.arrayBuffer()));
  } catch {
    return asBytes(new Uint8Array());
  }
}

/**
 * Append one entry. Never rejects: the log records the work, it is not a
 * step of it, so a storage failure goes to the console and the work goes on.
 */
export async function appendAudit(entry: Omit<AuditEntry, 'ts'>): Promise<void> {
  const full: AuditEntry = { ts: new Date().toISOString(), ...entry };
  const line = new TextEncoder().encode(JSON.stringify(full) + '\n');
  try {
    // OPFS doesn't expose a native append, so we read-modify-write. The file is
    // small (one line per event), so the cost is negligible.
    const existing = await readAll();
    const next = new Uint8Array(existing.byteLength + line.byteLength);
    next.set(existing);
    next.set(line, existing.byteLength);
    await store.write(LOG_FILE, next);
  } catch (e) {
    warnStorage('Audit log', e);
  }
}

export async function readAuditLog(): Promise<AuditEntry[]> {
  const bytes = await readAll();
  const text = new TextDecoder().decode(bytes);
  const out: AuditEntry[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as AuditEntry);
    } catch {
      // skip malformed lines
    }
  }
  return out;
}

export async function clearAuditLog(): Promise<void> {
  const dir = await store.dir();
  await dir.removeEntry(LOG_FILE).catch(() => undefined);
}

export async function exportAuditLog(): Promise<Bytes> {
  return readAll();
}
