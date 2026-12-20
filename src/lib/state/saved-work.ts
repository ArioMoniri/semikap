/**
 * Masks kept on this device so a reload or a crash does not lose them (#152).
 *
 * While a study that the app can open again (an example, or a public archive
 * study) has masks that are not exported, they are written here as they
 * change (lib/ohif/work-autosave.ts). After a reload the app offers
 * "Restore your work" for them; Discard, or exporting everything, removes
 * the copy.
 *
 * Where: the origin private file system, folder `tamias-unsaved-work`, one
 * folder per profile named by a hash of the profile id. One study per
 * profile is kept. A copy this visit did not write (one an earlier visit
 * left, offered as "Restore your work") is never replaced or removed by new
 * work: `keepWork` answers `pending` and writes nothing until the reader
 * restores or discards it.
 * File names are hashes only (`<study key>.json` and its mask files), never
 * a file name, a study's text or its identifiers. Nothing leaves the device;
 * the files hold the masks, their segment names as the reader typed them,
 * where each segment came from (a model's name and version, edited or not),
 * and the reference the app already keeps to open the study again
 * (lib/state/profile-data.ts).
 */

import type { Vec3 } from '../ohif/geometry';
import type { SegmentOrigin } from '../ohif/seg-provenance';
import { opfsDir } from '../fs/storage-probe';

/** What opens the study again. Only studies the app can open by itself are kept. */
export type RestoreTarget =
  | { kind: 'example'; exampleId: string }
  | { kind: 'idc'; studyInstanceUID: string; seriesInstanceUID: string | null };

export interface SavedSegmentation {
  /** The segmentation's name in the viewer. */
  name: string;
  dims: Vec3;
  segments: { index: number; label: string }[];
  bits: 8 | 16;
  /** Its mask file, in the profile's folder. */
  file: string;
  encoding: 'gzip' | 'raw';
  /** Bytes of the file as written. */
  stored: number;
  /** SHA-256 of the voxels, checked when they are read back. */
  sha256: string;
  /** Where each segment came from when it was kept (absent: drawn by hand, or kept by an older version). */
  origins?: { index: number; origin: SegmentOrigin }[];
}

/** The image grid the masks were drawn on, checked before they are put back. */
export interface SavedGrid {
  /** mm per voxel along i, j, k. */
  spacing: Vec3;
  /** Row-major 3×3 direction cosines. */
  direction: number[];
}

export interface SavedWork {
  version: 1;
  /** Hash of the study's reference (`studyKey`). */
  studyKey: string;
  target: RestoreTarget;
  /** The study's name as the top bar showed it (shown on screen only). */
  name: string;
  savedAt: string;
  /** Absent in copies kept by an older version. */
  grid?: SavedGrid;
  segmentations: SavedSegmentation[];
}

interface SegmentationToKeepBase {
  name: string;
  dims: Vec3;
  segments: { index: number; label: string }[];
  origins?: { index: number; origin: SegmentOrigin }[];
}

/** A segmentation to keep: its voxels, or (unchanged since the last keep) the file kept then. */
export type SegmentationToKeep =
  | (SegmentationToKeepBase & { labels: Uint8Array | Uint16Array; reuse?: undefined })
  | (SegmentationToKeepBase & { reuse: SavedSegmentation; labels?: undefined });

export interface WorkToKeep {
  target: RestoreTarget;
  name: string;
  grid?: SavedGrid;
  segmentations: SegmentationToKeep[];
}

export interface SavedWorkOptions {
  /** The `tamias-unsaved-work` folder (tests); null as where OPFS is missing. Defaults to OPFS. */
  root?: FileSystemDirectoryHandle | null;
}

/**
 * What `keepWork` did:
 * - `kept`: written (`saved` is the description as written);
 * - `pending`: another copy is on the device that this visit did not write
 *   (an earlier visit's, still offered): nothing was written or removed;
 * - `too-large`: the masks are past the size limit; nothing was written;
 * - `stale`: a file to reuse is gone: read the masks again;
 * - `failed`: the device refused a write (full, for one); what this attempt
 *   wrote was removed, the copy before it stays;
 * - `no-storage`: no profile, or no private storage.
 */
export type KeepResult =
  | { status: 'kept'; saved: SavedWork }
  | { status: 'pending' | 'too-large' | 'stale' | 'failed' | 'no-storage' };

const DIR = 'tamias-unsaved-work';
/** Masks larger than this together (as voxels) are not kept. */
const MAX_KEPT_BYTES = 1024 * 2 ** 20;

async function sha256(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const buf = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The study's key: a hash of what opens it again, the same for the same study. */
export function studyKey(target: RestoreTarget): Promise<string> {
  const canonical =
    target.kind === 'example'
      ? ['example', target.exampleId]
      : ['idc', target.studyInstanceUID, target.seriesInstanceUID ?? ''];
  return sha256(JSON.stringify(canonical));
}

async function rootOf(opts: SavedWorkOptions): Promise<FileSystemDirectoryHandle | null> {
  return opts.root === undefined ? opfsDir(DIR) : opts.root;
}

async function profileFolderName(profileId: string): Promise<string> {
  return `p-${(await sha256(`profile\u0000${profileId}`)).slice(0, 24)}`;
}

/**
 * Run `fn` holding the profile's lock, where the browser has Web Locks, so
 * two windows of the app never write or remove the profile's copy at once.
 */
async function withProfileLock<T>(profileId: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManager }) | undefined)?.locks;
  if (!locks?.request) return fn();
  const name = `tamias-unsaved-work:${await profileFolderName(profileId)}`;
  return locks.request(name, () => fn()) as Promise<T>;
}

async function profileDir(profileId: string, opts: SavedWorkOptions, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  const root = await rootOf(opts);
  if (!root) return null;
  try {
    return await root.getDirectoryHandle(await profileFolderName(profileId), { create });
  } catch {
    return null;
  }
}

type Entries = { entries(): AsyncIterable<[string, FileSystemHandle]> };

async function namesIn(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, h] of (dir as unknown as Entries).entries()) if (h.kind === 'file') out.push(name);
  return out;
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: Uint8Array | string): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write((typeof data === 'string' ? new TextEncoder().encode(data) : data) as Uint8Array<ArrayBuffer>);
    await w.close();
  } catch (e) {
    await w.abort?.().catch(() => undefined);
    throw e;
  }
}

async function readFile(dir: FileSystemDirectoryHandle, name: string): Promise<File | null> {
  try {
    return await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

async function piped(data: Uint8Array, stream: GenericTransformStream): Promise<Uint8Array> {
  const out = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

const canGzip = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

function bytesOf(labels: Uint8Array | Uint16Array): Uint8Array {
  return new Uint8Array(labels.buffer, labels.byteOffset, labels.byteLength);
}

const voxelBytes = (s: SegmentationToKeep) =>
  s.labels ? s.labels.byteLength : s.reuse.dims[0] * s.reuse.dims[1] * s.reuse.dims[2] * (s.reuse.bits / 8);

/** Study keys of the descriptions in the folder. */
function keysOf(names: readonly string[]): string[] {
  return names.filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).map((n) => n.slice(0, -'.json'.length));
}

/**
 * Keep the masks of a study. `replaces` names the study whose copy this
 * visit wrote before (the same study, or the one it closed): that copy is
 * replaced. Any other copy on the device blocks the write (`pending`), so
 * an earlier visit's work is never lost to new work. The description is
 * written last, so a write cut short leaves the older copy (or none), never
 * a copy that points at missing masks. Segmentations given with `reuse`
 * keep the file kept for them before, without writing it again.
 */
export async function keepWork(
  profileId: string | null,
  work: WorkToKeep,
  opts: SavedWorkOptions & { maxBytes?: number; replaces?: string | null } = {}
): Promise<KeepResult> {
  if (!profileId) return { status: 'no-storage' };
  const dir = await profileDir(profileId, opts, true);
  if (!dir) return { status: 'no-storage' };
  return withProfileLock(profileId, async () => {
    const before = await namesIn(dir);
    // Another visit's copy that can still be restored: it stays, and nothing is written.
    for (const k of keysOf(before)) {
      if (k !== opts.replaces && (await completeCopy(dir, `${k}.json`))) return { status: 'pending' } as const;
    }
    const total = work.segmentations.reduce((n, s) => n + voxelBytes(s), 0);
    if (total > (opts.maxBytes ?? MAX_KEPT_BYTES)) {
      // This visit's older copy no longer matches the masks: it goes. No other copy is here (see above).
      if (opts.replaces) await removeStudy(dir, before, opts.replaces);
      return { status: 'too-large' } as const;
    }
    for (const s of work.segmentations) {
      if (!s.reuse) continue;
      const f = before.includes(s.reuse.file) ? await readFile(dir, s.reuse.file) : null;
      if (!f || f.size !== s.reuse.stored) return { status: 'stale' } as const;
    }
    const key = await studyKey(work.target);
    const gen = `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36)}`;
    const gzip = canGzip();
    const segmentations: SavedSegmentation[] = [];
    const written: string[] = [];
    try {
      for (const [i, s] of work.segmentations.entries()) {
        const common = {
          name: s.name,
          dims: [...s.dims] as Vec3,
          segments: s.segments.map((x) => ({ index: x.index, label: x.label })),
          ...(s.origins?.length ? { origins: s.origins.map((o) => ({ index: o.index, origin: o.origin })) } : {}),
        };
        if (s.reuse) {
          const { file, encoding, stored, sha256: hash, bits } = s.reuse;
          segmentations.push({ ...common, bits, file, encoding, stored, sha256: hash });
          continue;
        }
        const raw = bytesOf(s.labels);
        const data = gzip ? await piped(raw, new CompressionStream('gzip')) : raw;
        const file = `${key}-${gen}-${i}.bin`;
        written.push(file);
        await writeFile(dir, file, data);
        segmentations.push({
          ...common,
          bits: s.labels instanceof Uint16Array ? 16 : 8,
          file,
          encoding: gzip ? 'gzip' : 'raw',
          stored: data.byteLength,
          sha256: await sha256(raw),
        });
      }
      const saved: SavedWork = {
        version: 1,
        studyKey: key,
        target: work.target,
        name: work.name,
        savedAt: new Date().toISOString(),
        ...(work.grid ? { grid: { spacing: [...work.grid.spacing] as Vec3, direction: [...work.grid.direction] } } : {}),
        segmentations,
      };
      // The description replaces the older one in one write: written last.
      await writeFile(dir, `${key}.json`, JSON.stringify(saved));
      // The older copy, and this study's earlier masks.
      const keep = new Set([`${key}.json`, ...segmentations.map((s) => s.file)]);
      for (const name of await namesIn(dir)) if (!keep.has(name)) await dir.removeEntry(name).catch(() => undefined);
      return { status: 'kept', saved } as const;
    } catch {
      // Full, or refused: what this attempt wrote goes; the copy before it stays as it was.
      for (const name of written) await dir.removeEntry(name).catch(() => undefined);
      return { status: 'failed' } as const;
    }
  });
}

/** Remove one study's description and mask files from `names` (the folder's files). */
async function removeStudy(dir: FileSystemDirectoryHandle, names: readonly string[], key: string): Promise<void> {
  for (const name of names) if (name === `${key}.json` || name.startsWith(`${key}-`)) await dir.removeEntry(name).catch(() => undefined);
}

function validTarget(t: unknown): t is RestoreTarget {
  const x = t as Partial<Record<string, unknown>> | null;
  if (!x || typeof x !== 'object') return false;
  if (x.kind === 'example') return typeof x.exampleId === 'string';
  if (x.kind === 'idc') return typeof x.studyInstanceUID === 'string' && (x.seriesInstanceUID === null || typeof x.seriesInstanceUID === 'string');
  return false;
}

/** The description in `name`, when it is one of ours and all its mask files are there. */
async function completeCopy(dir: FileSystemDirectoryHandle, name: string): Promise<SavedWork | null> {
  let w: SavedWork;
  try {
    w = JSON.parse(await (await readFile(dir, name))!.text()) as SavedWork;
  } catch {
    return null; // not one of ours, or cut short
  }
  if (w?.version !== 1 || !validTarget(w.target) || !Array.isArray(w.segmentations) || w.segmentations.length === 0) return null;
  for (const s of w.segmentations) {
    const f = typeof s?.file === 'string' ? await readFile(dir, s.file) : null;
    if (!f || f.size !== s.stored) return null;
  }
  return w;
}

/** The profile's kept work, or null when there is none or its files are not all there. */
export async function savedWork(profileId: string | null, opts: SavedWorkOptions = {}): Promise<SavedWork | null> {
  if (!profileId) return null;
  const dir = await profileDir(profileId, opts, false);
  if (!dir) return null;
  let best: SavedWork | null = null;
  for (const name of await namesIn(dir)) {
    if (!name.endsWith('.json')) continue;
    const w = await completeCopy(dir, name);
    if (w && (!best || w.savedAt > best.savedAt)) best = w;
  }
  return best;
}

/** The voxels of a kept mask, checked against the hash written with them. */
export async function savedLabels(
  profileId: string,
  seg: SavedSegmentation,
  opts: SavedWorkOptions = {}
): Promise<Uint8Array | Uint16Array> {
  const dir = await profileDir(profileId, opts, false);
  const f = dir ? await readFile(dir, seg.file) : null;
  if (!f) throw new Error('The kept copy is no longer on this device.');
  const stored = new Uint8Array(await f.arrayBuffer());
  const raw = seg.encoding === 'gzip' ? await piped(stored, new DecompressionStream('gzip')) : stored;
  const n = seg.dims[0] * seg.dims[1] * seg.dims[2];
  if (raw.byteLength !== n * (seg.bits / 8) || (await sha256(raw)) !== seg.sha256) {
    throw new Error('The kept copy could not be read.');
  }
  // A copy on its own buffer, aligned for 16-bit labels.
  const own = raw.slice();
  return seg.bits === 16 ? new Uint16Array(own.buffer, 0, n) : own;
}

/**
 * Remove the profile's kept work: all of it, or only when it is of the study
 * `studyKey` names (that study's work was exported, or closed on purpose).
 * The profile's folder goes too once it is empty.
 */
export async function dropSavedWork(profileId: string | null, opts: SavedWorkOptions & { studyKey?: string } = {}): Promise<void> {
  if (!profileId) return;
  const root = await rootOf(opts);
  const dir = await profileDir(profileId, opts, false);
  if (!root || !dir) return;
  await withProfileLock(profileId, async () => {
    const names = await namesIn(dir);
    if (opts.studyKey !== undefined) {
      if (!names.includes(`${opts.studyKey}.json`)) return;
      await removeStudy(dir, names, opts.studyKey);
    } else {
      for (const name of names) await dir.removeEntry(name).catch(() => undefined);
    }
    // Not recursive: a file written meanwhile keeps the folder.
    await root.removeEntry(await profileFolderName(profileId)).catch(() => undefined);
  });
}

/** Bytes the profile's kept work takes on disk (Settings › Storage). */
export async function savedWorkBytes(profileId: string | null, opts: SavedWorkOptions = {}): Promise<number> {
  if (!profileId) return 0;
  const dir = await profileDir(profileId, opts, false);
  if (!dir) return 0;
  let n = 0;
  for (const name of await namesIn(dir)) n += (await readFile(dir, name))?.size ?? 0;
  return n;
}
