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
 * profile is kept: new work on another study replaces the older copy.
 * File names are hashes only (`<study key>.json` and its mask files), never
 * a file name, a study's text or its identifiers. Nothing leaves the device;
 * the files hold the masks and the reference the app already keeps to open
 * the study again (lib/state/profile-data.ts).
 */

import type { Vec3 } from '../ohif/geometry';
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
}

export interface SavedWork {
  version: 1;
  /** Hash of the study's reference (`studyKey`). */
  studyKey: string;
  target: RestoreTarget;
  /** The study's name as the top bar showed it (shown on screen only). */
  name: string;
  savedAt: string;
  segmentations: SavedSegmentation[];
}

export interface WorkToKeep {
  target: RestoreTarget;
  name: string;
  segmentations: { name: string; dims: Vec3; segments: { index: number; label: string }[]; labels: Uint8Array | Uint16Array }[];
}

export interface SavedWorkOptions {
  /** The `tamias-unsaved-work` folder (tests); null as where OPFS is missing. Defaults to OPFS. */
  root?: FileSystemDirectoryHandle | null;
}

const DIR = 'tamias-unsaved-work';
/** Masks larger than this together (as voxels) are not kept. */
export const MAX_KEPT_BYTES = 1024 * 2 ** 20;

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

/**
 * Keep the masks of a study, replacing what the profile kept before. The
 * description is written last, so a write cut short leaves the older copy
 * (or none), never a copy that points at missing masks.
 */
export async function keepWork(
  profileId: string | null,
  work: WorkToKeep,
  opts: SavedWorkOptions & { maxBytes?: number } = {}
): Promise<'kept' | 'too-large' | 'no-storage'> {
  if (!profileId) return 'no-storage';
  const total = work.segmentations.reduce((n, s) => n + s.labels.byteLength, 0);
  if (total > (opts.maxBytes ?? MAX_KEPT_BYTES)) {
    await dropSavedWork(profileId, opts);
    return 'too-large';
  }
  const dir = await profileDir(profileId, opts, true);
  if (!dir) return 'no-storage';
  const key = await studyKey(work.target);
  const gen = `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36)}`;
  const gzip = canGzip();
  const segmentations: SavedSegmentation[] = [];
  for (const [i, s] of work.segmentations.entries()) {
    const raw = bytesOf(s.labels);
    const data = gzip ? await piped(raw, new CompressionStream('gzip')) : raw;
    const file = `${key}-${gen}-${i}.bin`;
    await writeFile(dir, file, data);
    segmentations.push({
      name: s.name,
      dims: [...s.dims] as Vec3,
      segments: s.segments.map((x) => ({ index: x.index, label: x.label })),
      bits: s.labels instanceof Uint16Array ? 16 : 8,
      file,
      encoding: gzip ? 'gzip' : 'raw',
      stored: data.byteLength,
      sha256: await sha256(raw),
    });
  }
  const saved: SavedWork = { version: 1, studyKey: key, target: work.target, name: work.name, savedAt: new Date().toISOString(), segmentations };
  await writeFile(dir, `${key}.json`, JSON.stringify(saved));
  // The older copy, and this study's earlier masks.
  const keep = new Set([`${key}.json`, ...segmentations.map((s) => s.file)]);
  for (const name of await namesIn(dir)) if (!keep.has(name)) await dir.removeEntry(name).catch(() => undefined);
  return 'kept';
}

function validTarget(t: unknown): t is RestoreTarget {
  const x = t as Partial<Record<string, unknown>> | null;
  if (!x || typeof x !== 'object') return false;
  if (x.kind === 'example') return typeof x.exampleId === 'string';
  if (x.kind === 'idc') return typeof x.studyInstanceUID === 'string' && (x.seriesInstanceUID === null || typeof x.seriesInstanceUID === 'string');
  return false;
}

/** The profile's kept work, or null when there is none or its files are not all there. */
export async function savedWork(profileId: string | null, opts: SavedWorkOptions = {}): Promise<SavedWork | null> {
  if (!profileId) return null;
  const dir = await profileDir(profileId, opts, false);
  if (!dir) return null;
  let best: SavedWork | null = null;
  for (const name of await namesIn(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const w = JSON.parse(await (await readFile(dir, name))!.text()) as SavedWork;
      if (w?.version !== 1 || !validTarget(w.target) || !Array.isArray(w.segmentations) || w.segmentations.length === 0) continue;
      if (!best || w.savedAt > best.savedAt) best = w;
    } catch {
      /* not one of ours, or cut short */
    }
  }
  if (!best) return null;
  for (const s of best.segmentations) {
    const f = await readFile(dir, s.file);
    if (!f || f.size !== s.stored) return null;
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
 */
export async function dropSavedWork(profileId: string | null, opts: SavedWorkOptions & { studyKey?: string } = {}): Promise<void> {
  if (!profileId) return;
  const dir = await profileDir(profileId, opts, false);
  if (!dir) return;
  const names = await namesIn(dir);
  if (opts.studyKey !== undefined && !names.includes(`${opts.studyKey}.json`)) return;
  for (const name of names) await dir.removeEntry(name).catch(() => undefined);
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
