/**
 * Origin Private File System cache for model bytes + sidecar manifests.
 *
 * - Lives on the user's disk inside the browser's storage area; the OS path is
 *   not exposed to the page, but reads/writes are fast and persist across
 *   sessions.
 * - Models are keyed by their SHA-256, so a re-pick of the same file is
 *   instant and we can verify integrity at retrieval time.
 * - We persist the manifest beside the bytes so the picker can offer a
 *   one-click "load from cache" without re-uploading the JSON either.
 * - The folder is shared by every profile on this browser, and two profiles
 *   can add the same file with different manifests. The sidecar keeps the
 *   first manifest stored and is never rewritten; each profile's own manifest
 *   lives in its registry entry (lib/registry/registry.ts), which is what runs.
 */

import type { Bytes, ModelManifest, PathologyManifest } from '../../types';
import { asBytes } from '../../types';
import { opfsDir, warnStorage, writeFileInto } from './storage-probe';

const ROOT_DIR = 'tamias-models';

/** The cache folder, or null where OPFS is blocked (then models are not cached). */
function root(): Promise<FileSystemDirectoryHandle | null> {
  return opfsDir(ROOT_DIR);
}

async function sha256Hex(bytes: Bytes): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface CachedModelMeta {
  hash: string;
  /** Display name from the manifest (or original file name as a fallback). */
  name: string;
  /** Size of the .onnx file in bytes. */
  bytes: number;
  /** ISO timestamp of last cache write. */
  cachedAt: string;
  /** The full manifest, parsed and validated when cached. */
  manifest: ModelManifest;
}

export async function cacheModel(
  bytes: Bytes,
  manifest: ModelManifest
): Promise<CachedModelMeta> {
  const hash = await sha256Hex(bytes);
  const dir = await root();
  const meta: CachedModelMeta = {
    hash,
    name: manifest.name,
    bytes: bytes.byteLength,
    cachedAt: new Date().toISOString(),
    manifest,
  };
  if (!dir) return meta;

  // Caching is optional: a refused write (quota, private window) leaves the
  // model loaded, just not cached. A sidecar already there is kept (see
  // above). Whether it is there is asked of the folder, not of this
  // session's copy: another tab may have removed the file since.
  const kept = await hasFile(dir, `${hash}.meta.json`);
  if (kept) metaCache.delete(hash); // read again when needed: it may be another tab's
  try {
    await writeFileInto(dir, `${hash}.onnx`, bytes);
    if (!kept) await writeFileInto(dir, `${hash}.meta.json`, JSON.stringify(meta, null, 2));
  } catch (e) {
    warnStorage('Model cache', e);
    await dir.removeEntry(`${hash}.onnx`).catch(() => undefined);
    if (!kept) await dir.removeEntry(`${hash}.meta.json`).catch(() => undefined);
    metaCache.delete(hash);
    return meta;
  }
  if (!kept) metaCache.set(hash, meta);
  return meta;
}

async function hasFile(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch {
    return false;
  }
}

/** Sidecars read in this session, by hash: they are never rewritten, so one read is enough. */
const metaCache = new Map<string, CachedModelMeta>();

async function readMeta(dir: FileSystemDirectoryHandle, hash: string): Promise<CachedModelMeta | null> {
  const known = metaCache.get(hash);
  if (known) return known;
  try {
    const meta = JSON.parse(await (await (await dir.getFileHandle(`${hash}.meta.json`)).getFile()).text()) as CachedModelMeta;
    metaCache.set(hash, meta);
    return meta;
  } catch {
    return null;
  }
}

/** A cached model file, checked against its hash; null when it is gone or damaged. */
export async function loadCachedModelBytes(hash: string): Promise<Bytes | null> {
  const dir = await root();
  if (!dir) return null;
  try {
    const file = await (await dir.getFileHandle(`${hash}.onnx`)).getFile();
    const bytes = asBytes(new Uint8Array(await file.arrayBuffer()));
    return (await sha256Hex(bytes)) === hash ? bytes : null;
  } catch {
    return null;
  }
}

export async function loadCachedModel(
  hash: string
): Promise<{ bytes: Bytes; meta: CachedModelMeta } | null> {
  const dir = await root();
  if (!dir) return null;
  try {
    const fh = await dir.getFileHandle(`${hash}.onnx`);
    const file = await fh.getFile();
    const bytes = asBytes(new Uint8Array(await file.arrayBuffer()));

    // Verify integrity — even though we keyed by hash, a corrupt OPFS or
    // partial write could leave a mismatched file. We refuse on mismatch.
    const actualHash = await sha256Hex(bytes);
    if (actualHash !== hash) {
      throw new Error(
        `Cached model integrity check failed: expected ${hash}, got ${actualHash}.`
      );
    }

    const meta = await readMeta(dir, hash);
    if (!meta) return null;
    return { bytes, meta };
  } catch {
    return null;
  }
}

export async function listCachedModels(): Promise<CachedModelMeta[]> {
  const dir = await root();
  if (!dir) return [];
  const out: CachedModelMeta[] = [];
  try {
    const iter = (
      dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
    ).entries();
    for await (const [name, handle] of iter) {
      if (handle.kind !== 'file' || !name.endsWith('.meta.json')) continue;
      // Read once per session (corrupt metadata is skipped).
      const meta = await readMeta(dir, name.slice(0, -'.meta.json'.length));
      if (meta) out.push(meta);
    }
  } catch (e) {
    warnStorage('Model cache', e);
  }
  // Newest first.
  out.sort((a, b) => (a.cachedAt < b.cachedAt ? 1 : -1));
  return out;
}

export async function deleteCachedModel(hash: string): Promise<void> {
  const dir = await root();
  if (!dir) return;
  await dir.removeEntry(`${hash}.onnx`).catch(() => undefined);
  await dir.removeEntry(`${hash}.meta.json`).catch(() => undefined);
  await dir.removeEntry(`${hash}${PATHOLOGY_META}`).catch(() => undefined);
  metaCache.delete(hash);
}

/**
 * Pathology patch models sit in the same folder, keyed the same way, with
 * their own sidecar (`<hash>.pathology.json`): `listCachedModels` reads only
 * `.meta.json`, so a pathology model never shows up as a radiology one.
 */
const PATHOLOGY_META = '.pathology.json';

/** Keep a pathology model and its manifest. False when the browser refused the write. */
export async function cachePathologyModel(bytes: Bytes, manifest: PathologyManifest): Promise<boolean> {
  const hash = await sha256Hex(bytes);
  const dir = await root();
  if (!dir) return false;
  // As for task models, a sidecar already there is kept: each profile's manifest is in its own index.
  const kept = await dir
    .getFileHandle(`${hash}${PATHOLOGY_META}`)
    .then(() => true)
    .catch(() => false);
  try {
    await writeFileInto(dir, `${hash}.onnx`, bytes);
    if (!kept) await writeFileInto(dir, `${hash}${PATHOLOGY_META}`, JSON.stringify({ hash, manifest }, null, 2));
    return true;
  } catch (e) {
    warnStorage('Model cache', e);
    if (!kept) await dir.removeEntry(`${hash}${PATHOLOGY_META}`).catch(() => undefined);
    return false;
  }
}

/** A kept pathology model, checked against its hash; null when it is gone or damaged. */
export async function loadCachedPathologyModel(
  hash: string
): Promise<{ bytes: Bytes; manifest: PathologyManifest } | null> {
  const dir = await root();
  if (!dir) return null;
  try {
    const file = await (await dir.getFileHandle(`${hash}.onnx`)).getFile();
    const bytes = asBytes(new Uint8Array(await file.arrayBuffer()));
    if ((await sha256Hex(bytes)) !== hash) return null;
    const meta = JSON.parse(await (await (await dir.getFileHandle(`${hash}${PATHOLOGY_META}`)).getFile()).text()) as {
      manifest: PathologyManifest;
    };
    return { bytes, manifest: meta.manifest };
  } catch {
    return null;
  }
}

export { sha256Hex };
