/**
 * Monitor settings changes not yet committed (#309). The Monitor panel logs a
 * settings change (limits, stop rules) as one `settings.change` audit record
 * and keeps the settings in the profile-data store; both are asynchronous
 * (IndexedDB), and a limit is only committed once typing stops. A reload or a
 * closed tab before then would lose the change and its record.
 *
 * So each change is kept at once in a synchronous scratch copy (`./scratch`),
 * a list in the order the changes were made, and committed from it:
 *
 * 1. the audit record, named by the change's id: a commit that runs again
 *    (the page went away before the copy was dropped) finds the record and
 *    adds no second one;
 * 2. the settings;
 * 3. the copy, up to this change, is dropped, but only once the audit log is
 *    in storage. While the log lives in memory only, the copy stays, so the
 *    next load writes the record.
 *
 * On load, the panel shows the last copied settings and commits every copied
 * change in order before it logs or raises anything else. The audit record
 * and the stored settings therefore always end up agreeing, with exactly one
 * record per change. A change that was undone before it was committed has
 * no copy and no record.
 *
 * Settings only (limits, dates, rule definitions); never patient data.
 */
import type { AuditEvent, AuditRecord } from '../monitor/audit-log';
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { readScratch, removeScratch, writeScratch } from './scratch';

const NAME = 'tamias.monitor-settings-scratch.v1';

export interface PendingSettingsChange {
  /** Names the change in its audit record (`data.changeId`), so it is logged once. */
  id: string;
  actor: string;
  /** The settings in force once the change is made, as `saveMonitorSettings` keeps them. */
  settings: Record<string, unknown>;
  /** What the audit record lists. */
  changes: Record<string, unknown>[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function isChange(v: unknown): v is PendingSettingsChange {
  return (
    isObject(v) &&
    typeof v.id === 'string' &&
    v.id !== '' &&
    typeof v.actor === 'string' &&
    isObject(v.settings) &&
    Array.isArray(v.changes) &&
    v.changes.length > 0 &&
    v.changes.every(isObject)
  );
}

/** The profile's uncommitted changes, oldest first. */
export function readPendingSettings(profileId: string, kv: SyncKV = sessionKV()): PendingSettingsChange[] {
  const v = readScratch(profileId, NAME, kv);
  return Array.isArray(v) ? v.filter(isChange) : [];
}

function writeAll(profileId: string, list: PendingSettingsChange[], kv: SyncKV): void {
  if (list.length === 0) removeScratch(profileId, NAME, kv);
  else writeScratch(profileId, NAME, list, kv);
}

/** Keep a change at once: a change with the same id is replaced in its place, a new one goes last. */
export function keepPendingSettings(profileId: string, change: PendingSettingsChange, kv: SyncKV = sessionKV()): void {
  const list = readPendingSettings(profileId, kv);
  const at = list.findIndex((c) => c.id === change.id);
  if (at >= 0) list[at] = change;
  else list.push(change);
  writeAll(profileId, list, kv);
}

/** Drop a change (undone before it was committed), or with `upTo` every change up to it. */
export function dropPendingSettings(profileId: string, id: string, kv: SyncKV = sessionKV(), opts: { upTo?: boolean } = {}): void {
  const list = readPendingSettings(profileId, kv);
  const at = list.findIndex((c) => c.id === id);
  if (at < 0) return;
  writeAll(profileId, opts.upTo ? list.slice(at + 1) : list.filter((c) => c.id !== id), kv);
}

/** Whether the log already has the record of change `id`. */
function settingsChangeLogged(log: readonly AuditRecord[], id: string): boolean {
  return log.some((r) => r.kind === 'settings.change' && r.data.changeId === id);
}

export interface CommitDeps {
  /** Append the events decided from the log as it stands inside the append. */
  append(events: (log: readonly AuditRecord[]) => readonly AuditEvent[]): Promise<void>;
  /** Keep the settings in the profile-data store; rejects if storage refuses. */
  save(settings: Record<string, unknown>): Promise<void>;
  /** False while the audit log lives in memory only. */
  persistent(): boolean;
}

/**
 * Log the change once, keep its settings, then drop its copy (and any older
 * one) if the log is in storage. Rejects, keeping the copy, if the settings
 * cannot be saved.
 */
export async function commitSettingsChange(profileId: string, change: PendingSettingsChange, deps: CommitDeps, kv: SyncKV = sessionKV()): Promise<void> {
  const event: AuditEvent = { kind: 'settings.change', actor: change.actor, data: { changes: change.changes, changeId: change.id } };
  await deps.append((log) => (settingsChangeLogged(log, change.id) ? [] : [event]));
  await deps.save(change.settings);
  if (deps.persistent()) dropPendingSettings(profileId, change.id, kv, { upTo: true });
}
