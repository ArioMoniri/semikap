/**
 * OPFS cache for foundation-model folders downloaded from Hugging Face. Layout:
 *
 *   tamias-foundation/<cache key>/<path inside the model folder>
 *
 * The key names the repo, revision and dtype so quantisations of one model are cached
 * side by side. Files listed with a SHA-256 in the manifest are verified on read with
 * the same digest helper as the segmentation model cache (../fs/opfs.ts).
 */

import { sha256Hex } from '../fs/opfs';
import { asBytes } from '../../types';
import type { FoundationManifest } from './manifest';

const ROOT = 'tamias-foundation';

async function root(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  const r = await navigator.storage.getDirectory();
  return r.getDirectoryHandle(ROOT, { create: true });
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

export async function writeCachedFile(key: string, path: string, data: Blob): Promise<void> {
  const loc = await dirFor(key, path, true);
  if (!loc) return;
  const fh = await loc.dir.getFileHandle(loc.name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}

export async function readCachedFile(key: string, path: string, sha256?: string): Promise<File | null> {
  try {
    const loc = await dirFor(key, path, false);
    if (!loc) return null;
    const file = await (await loc.dir.getFileHandle(loc.name)).getFile();
    if (sha256) {
      const h = await sha256Hex(asBytes(new Uint8Array(await file.arrayBuffer())));
      if (h !== sha256) return null;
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
