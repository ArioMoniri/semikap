/**
 * Per-profile persistence of benchmark records in OPFS as append-only NDJSON,
 * mirroring the audit-log pattern. Each profile gets its own file so users
 * never see each other's runs.
 *
 * The NDJSON (de)serialization core is pure and unit-tested; the OPFS I/O is a
 * thin wrapper. Where OPFS is unavailable or refuses writes (a private window,
 * an insecure context) the records are kept in memory for the session.
 *
 * An append writes only the new lines (the browser still copies the file to
 * commit them, so its cost grows with the file); changes still take turns: within a tab
 * (a queue) and across the tabs of one browser (a Web Lock per file, where the
 * browser has Web Locks). After a change the other tabs are told which
 * profile's results changed (BroadcastChannel), so they read them again.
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
 * id on every read (and the same ids as when every append rewrote the file
 * with the ids made unique: making them unique again changes nothing). Pure.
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

/**
 * Parse NDJSON back to records, skipping blank/corrupt lines; ids are made
 * unique. A line cut short by a crash is never a record: no strict prefix of a
 * JSON object is valid JSON, so it fails to parse and is skipped. Pure.
 */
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

/**
 * The names of the models in an NDJSON results file, in file order, stopping
 * at the `atMost`-th distinct one: what Home's checklist needs, without
 * parsing every record (#160). Skips the lines `parseNdjson` skips. Pure.
 */
export function recordModelNames(text: string, atMost: number): string[] {
  const names: string[] = [];
  let at = 0;
  while (at < text.length && names.length < atMost) {
    const end = text.indexOf('\n', at);
    const line = text.slice(at, end < 0 ? text.length : end).trim();
    at = end < 0 ? text.length : end + 1;
    if (line.length === 0) continue;
    try {
      const obj = JSON.parse(line) as Partial<BenchmarkRecord> | null;
      const name = obj?.schema === 'tamias.benchmark.v1' ? obj.model?.name : undefined;
      if (typeof name === 'string' && !names.includes(name)) names.push(name);
    } catch {
      // skip corrupt line
    }
  }
  return names;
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

interface LockManagerLike {
  request<T>(name: string, cb: () => Promise<T>): Promise<T>;
}

function webLocks(): LockManagerLike | null {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManagerLike });
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
}

/** The channel tabs say on which profile's results changed. */
const CHANNEL = 'tamias-results';
/** This tab, so it does not take its own message for another tab's. */
const TAB = Math.random().toString(36).slice(2);

interface ChangedMessage {
  tab: string;
  profileId: string;
}

function openChannel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
}

/** Tell the other tabs that a profile's results changed. */
function announce(profileId: string): void {
  const ch = openChannel();
  if (!ch) return;
  try {
    ch.postMessage({ tab: TAB, profileId } satisfies ChangedMessage);
  } finally {
    ch.close();
  }
}

/** Call `cb` with the profile whenever another tab changes that profile's results. Returns a stop function. */
export function onRecordsChanged(cb: (profileId: string) => void): () => void {
  const ch = openChannel();
  if (!ch) return () => undefined;
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as Partial<ChangedMessage> | null;
    if (m && m.tab !== TAB && typeof m.profileId === 'string') cb(m.profileId);
  };
  return () => ch.close();
}

/**
 * Each change to a profile's file waits for the one before, in this tab (a
 * queue) and in every other tab (a Web Lock on the file), so two that
 * overlap (two files imported at once, or an import in each of two tabs) do
 * not both read the old file and the second write drop the first's records.
 * Without Web Locks the queue still orders this tab's changes.
 */
const queues = new Map<string, Promise<void>>();
function inTurn(profileId: string, change: () => Promise<void>): Promise<void> {
  const name = fileName(profileId);
  const locks = webLocks();
  const run = () => (locks ? locks.request(`tamias.results.${name}`, change) : change());
  const next = (queues.get(name) ?? Promise.resolve()).then(run, run);
  queues.set(name, next.catch(() => undefined));
  return next.then(() => announce(profileId));
}

/**
 * Append records to the end of the profile's file: the app writes only the
 * new lines and neither reads the file back nor parses it (issue #161:
 * rewriting it took 3.4 s at 50,000 records). The browser still copies the
 * file and swaps the copy in on close, so an append costs time in proportion
 * to the file's size (measured in Chromium's OPFS: one record into 5,000
 * records 22 ms, into 50,000 174 ms). The bytes are those a rewrite gave (one
 * record per line, no newline at the end). A last line a crash left unfinished
 * stays where it is, is skipped when the file is read, and the new records
 * start on a line of their own.
 */
export async function appendRecords(profileId: string, records: readonly BenchmarkRecord[]): Promise<void> {
  if (records.length === 0) return;
  await inTurn(profileId, () => store.append(fileName(profileId), serializeNdjson([...records])));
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

/** The first `atMost` distinct model names in a profile's results (see recordModelNames). */
export async function listRecordModelNames(profileId: string, atMost: number): Promise<string[]> {
  try {
    const dir = await store.dir();
    const handle = await dir.getFileHandle(fileName(profileId));
    return recordModelNames(await (await handle.getFile()).text(), atMost);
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
