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

/**
 * Make every record id unique, in file order. Records written before ids were
 * made unique could share one (`imported:<model>:<case>` from two files, or
 * `batch:<model>:<case>:<provider>` from two runs): those are different
 * results, so none is dropped. The first keeps its id and each later one gets
 * `<id>~2`, `<id>~3`… The file is append-only, so the same record gets the same
 * id on every read, and once the file is next rewritten the ids are stored. Pure.
 */
export function withUniqueIds(records: readonly BenchmarkRecord[]): BenchmarkRecord[] {
  const seen = new Set<string>();
  return records.map((r) => {
    if (!seen.has(r.id)) {
      seen.add(r.id);
      return r;
    }
    let n = 2;
    while (seen.has(`${r.id}~${n}`)) n++;
    const id = `${r.id}~${n}`;
    seen.add(id);
    return { ...r, id };
  });
}

/** Parse NDJSON back to records, skipping blank/corrupt lines; ids are made unique. Pure. */
export function parseNdjson(text: string): BenchmarkRecord[] {
  return withUniqueIds(parseLines(text));
}

function parseLines(text: string): BenchmarkRecord[] {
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

/**
 * Each change to a profile's file waits for the one before, so two that
 * overlap (two files imported at once) do not both read the old file and the
 * second write drop the first's records.
 */
const queues = new Map<string, Promise<void>>();
function inTurn(profileId: string, change: () => Promise<void>): Promise<void> {
  const name = fileName(profileId);
  const next = (queues.get(name) ?? Promise.resolve()).then(change, change);
  queues.set(name, next.catch(() => undefined));
  return next;
}

/** Append several records with one read and one rewrite of the profile's file. */
export async function appendRecords(profileId: string, records: readonly BenchmarkRecord[]): Promise<void> {
  if (records.length === 0) return;
  await inTurn(profileId, async () => {
    const existing = await listRecords(profileId);
    existing.push(...records);
    await store.write(fileName(profileId), serializeNdjson(existing));
  });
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
  await inTurn(profileId, async () => {
    const dir = await store.dir();
    await dir.removeEntry(fileName(profileId)).catch(() => undefined);
  });
}
