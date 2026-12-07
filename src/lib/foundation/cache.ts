/**
 * OPFS cache for foundation-model folders downloaded from Hugging Face. Layout:
 *
 *   tamias-foundation/<cache key>/<path inside the model folder>
 *
 * The key names the repo, revision and dtype so quantisations of one model are cached
 * side by side. Files listed with a SHA-256 in the manifest are verified on read; the
 * hash streams over the file, so a multi-GB model is never copied into memory to check it.
 *
 * The bytes are shared by every profile; which stored models a profile may use is kept
 * per profile (./profile-state.ts).
 */

import { sha256OfBlob } from './sha256';
import type { FoundationManifest } from './manifest';
import { opfsDir, warnStorage } from '../fs/storage-probe';

const ROOT = 'tamias-foundation';

/** The cache folder, or null where OPFS is blocked (then downloads stay in memory). */
function root(): Promise<FileSystemDirectoryHandle | null> {
  return opfsDir(ROOT);
}

export function cacheKey(m: FoundationManifest): string {
  const base = m.source ? `${m.source.hfRepo}@${m.source.revision ?? 'main'}` : `${m.name}@${m.version}`;
  const dtype = 'dtype' in m && m.dtype ? (typeof m.dtype === 'string' ? m.dtype : JSON.stringify(m.dtype)) : '';
  return `${base}${dtype ? `#${dtype}` : ''}`.replace(/[^\w.@#-]+/g, '_');
}

async function dirFor(key: string, path: string, create: boolean): Promise<{ dir: FileSystemDirectoryHandle; name: string } | null> {
  const r = await root();
  if (!r) return null;
  let dir = await r.getDirectoryHandle(key, { create });
  const parts = path.split('/');
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create });
  return { dir, name: parts[parts.length - 1]! };
}

export interface CacheWriter {
  write(chunk: Uint8Array): Promise<void>;
  /** Commit the file. */
  close(): Promise<void>;
  /** Discard what was written (the previous file, if any, is kept). */
  abort(): Promise<void>;
}

/** A streaming writer for one cached file, or null when OPFS is unavailable. */
export async function openCachedFile(key: string, path: string): Promise<CacheWriter | null> {
  let w: FileSystemWritableFileStream;
  try {
    const loc = await dirFor(key, path, true);
    if (!loc) return null;
    const fh = await loc.dir.getFileHandle(loc.name, { create: true });
    w = await fh.createWritable();
  } catch (e) {
    // The download goes on in memory, uncached.
    warnStorage('Foundation model cache', e);
    return null;
  }
  return {
    write: (chunk) => w.write(chunk as BufferSource),
    close: () => w.close(),
    abort: () => w.abort().catch(() => undefined),
  };
}

/** Remove one cached file (e.g. after a hash mismatch). */
export async function deleteCachedFile(key: string, path: string): Promise<void> {
  try {
    const loc = await dirFor(key, path, false);
    await loc?.dir.removeEntry(loc.name);
  } catch {
    /* already gone */
  }
}

export async function readCachedFile(key: string, path: string, sha256?: string): Promise<File | null> {
  try {
    const loc = await dirFor(key, path, false);
    if (!loc) return null;
    const file = await (await loc.dir.getFileHandle(loc.name)).getFile();
    if (sha256) {
      if ((await sha256OfBlob(file)) !== sha256) return null;
    }
    return file;
  } catch {
    return null;
  }
}

/** Remove one cached model folder. */
export async function deleteCachedModel(key: string): Promise<void> {
  const r = await root();
  await r?.removeEntry(key, { recursive: true }).catch(() => undefined);
}

/** Keys of the stored model folders; null when the cache cannot be read (no OPFS). */
export async function listCachedModelKeys(): Promise<string[] | null> {
  const r = await root();
  if (!r) return null;
  const keys: string[] = [];
  try {
    for await (const [name, handle] of (r as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (handle.kind === 'directory') keys.push(name);
    }
  } catch (e) {
    warnStorage('Foundation model cache', e);
    return null;
  }
  return keys;
}
