/**
 * Per-profile persistence of benchmark records in OPFS as append-only NDJSON,
 * mirroring the audit-log pattern. Each profile gets its own file so users
 * never see each other's runs.
 *
 * The NDJSON (de)serialization core is pure and unit-tested; the OPFS I/O is a
 * thin wrapper. Where OPFS is unavailable or refuses writes (a private window,
 * an insecure context) the records are kept in memory for the session.
 */

import { sessionStore } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';
import type { BenchmarkRecord } from './types';

const ROOT_DIR = 'tamias-benchmarks';

/** Serialize records to NDJSON (one JSON object per line). Pure. */
export function serializeNdjson(records: BenchmarkRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n');
}

/** Parse NDJSON back to records, skipping blank/corrupt lines. Pure. */
export function parseNdjson(text: string): BenchmarkRecord[] {
  const out: BenchmarkRecord[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && obj.schema === 'tamias.benchmark.v1') out.push(obj as BenchmarkRecord);
    } catch {
      // skip corrupt line
    }
  }
  return out;
}

/** OPFS folder, or memory for the session where OPFS is blocked (private window). */
const store = sessionStore(ROOT_DIR);

function fileName(profileId: string): string {
  return `${profileScope(profileId).key('runs')}.ndjson`;
}

/** Append one record to a profile's benchmark file. */
export async function appendRecord(profileId: string, record: BenchmarkRecord): Promise<void> {
  await appendRecords(profileId, [record]);
}

/** Append several records with one read and one rewrite of the profile's file. */
export async function appendRecords(profileId: string, records: readonly BenchmarkRecord[]): Promise<void> {
  if (records.length === 0) return;
  const existing = await listRecords(profileId);
  existing.push(...records);
  await store.write(fileName(profileId), serializeNdjson(existing));
}

/** List all records for a profile (newest last, as appended). */
export async function listRecords(profileId: string): Promise<BenchmarkRecord[]> {
  try {
    const dir = await store.dir();
    const handle = await dir.getFileHandle(fileName(profileId));
    const file = await handle.getFile();
    return parseNdjson(await file.text());
  } catch {
    return [];
  }
}

/** Delete all records for a profile. */
export async function clearRecords(profileId: string): Promise<void> {
  const dir = await store.dir();
  await dir.removeEntry(fileName(profileId)).catch(() => undefined);
}
