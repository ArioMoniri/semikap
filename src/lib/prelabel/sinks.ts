/**
 * Where a "Label a folder" run writes: a folder the user chose (File System
 * Access), or, where the browser cannot write to folders, one zip file.
 *
 * The zip is written per case: each case's files become a stored zip entry
 * (local header + data) wrapped in a Blob as soon as the case is done, so the
 * page holds one case's mask at a time; only the small central directory is
 * kept until the end. Blobs are the browser's to keep (large ones on disk in
 * Chromium). Nothing is uploaded.
 */
import { crc32 } from '../export/zip';
import { PRELABEL_SCHEMA } from './report';
import { isRecordName, nameKey, type FileDigest, type OutputFolderState } from './cases';

export interface PrelabelSink {
  /** Folder: files can be written again (the record is rewritten after each case). Zip: each name once. */
  readonly rewrites: boolean;
  write(name: string, data: Uint8Array | string): Promise<void>;
  /** Take a file of this run away again (a mask whose labels file could not be written). */
  remove?(name: string): Promise<void>;
  /** Files a failed write made (empty or cut short) that could not be removed again. */
  readonly leftBehind?: readonly string[];
}

/** The part of a FileSystemWritableFileStream a folder sink uses. */
interface Writable {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

/** The part of a FileSystemDirectoryHandle a folder sink uses. */
export interface WritableDirectory {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{
    createWritable(): Promise<Writable>;
    getFile?(): Promise<File>;
  }>;
  removeEntry?(name: string): Promise<void>;
  /** Top-level entries (a FileSystemDirectoryHandle's `values()`). */
  values?(): AsyncIterable<{ kind: string; name: string; getFile?(): Promise<File> }>;
}

/**
 * A write that failed, in plain words: the folder is read-only, the disk is
 * full, the browser no longer may write there, or the browser's own words.
 */
export function writeProblem(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  if (name === 'QuotaExceededError') return 'the disk or the browser’s storage is full';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'the browser is not allowed to write to that folder';
  if (name === 'NoModificationAllowedError' || name === 'InvalidModificationError') return 'the folder or the file is read-only';
  if (name === 'NotFoundError') return 'the folder is no longer there';
  const msg = ((e as Error)?.message ?? '').trim().replace(/\.$/, '');
  return msg ? `the folder did not take the file (${msg})` : 'the folder did not take the file';
}

const enc = new TextEncoder();
const asBytes = (data: Uint8Array | string): Uint8Array<ArrayBuffer> =>
  typeof data === 'string' ? enc.encode(data) : (new Uint8Array(data) as Uint8Array<ArrayBuffer>);

/** SHA-256 of bytes, as lower-case hex (Web Crypto: on this device). */
async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', asBytes(data));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The digest a record keeps for a file written with these bytes. */
export async function digestOf(name: string, data: Uint8Array | string): Promise<FileDigest> {
  const bytes = asBytes(data);
  return { name, sha256: await sha256Hex(bytes), bytes: bytes.byteLength };
}

const MASK = /\.seg\.nii\.gz$/i;
const LABELS = /\.seg\.labels\.json$/i;
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * What the output folder holds: every top-level name, and the files an
 * earlier run wrote there, unchanged since. A record of that run
 * (`prelabel.json`, or `prelabel-N.json` when that name was taken, with
 * schema tamias.prelabel.v1) is this tool's. A file it lists in `files` is
 * an earlier run's while its size and SHA-256 are still the ones listed;
 * a labels file only while its mask is one too (beside a person's mask it
 * describes the model's, not theirs). Times are not used: a correction saved
 * during a run, or copied in with an old time, is the person's. A record
 * without hashes (an earlier version) vouches for nothing.
 */
export async function outputFolderState(dir: WritableDirectory): Promise<OutputFolderState> {
  const existing = new Set<string>();
  const files = new Map<string, { name: string; get: () => Promise<File> }>();
  if (dir.values) {
    for await (const e of dir.values()) {
      existing.add(e.name);
      if (e.kind === 'file' && e.getFile) files.set(nameKey(e.name), { name: e.name, get: () => e.getFile!() });
    }
  }
  const records = new Set<string>();
  const listed = new Map<string, FileDigest[]>();
  for (const { name, get } of files.values()) {
    if (!isRecordName(name)) continue;
    try {
      const parsed = JSON.parse(await (await get()).text()) as { schema?: unknown; cases?: unknown; files?: unknown };
      if (parsed.schema !== PRELABEL_SCHEMA || !Array.isArray(parsed.cases)) continue;
      records.add(name);
      for (const f of Array.isArray(parsed.files) ? (parsed.files as Array<Partial<FileDigest> | null>) : []) {
        if (typeof f?.name !== 'string' || f.name.includes('/') || f.name.includes('\\')) continue;
        if (typeof f.sha256 !== 'string' || !HEX64.test(f.sha256) || typeof f.bytes !== 'number') continue;
        const k = nameKey(f.name);
        listed.set(k, [...(listed.get(k) ?? []), { name: f.name, sha256: f.sha256, bytes: f.bytes }]);
      }
    } catch {
      // Not a record of this tool: a person's own file.
    }
  }
  const digests = new Map<string, FileDigest>();
  for (const [k, wants] of listed) {
    const file = files.get(k);
    if (!file) continue;
    const f = await file.get().catch(() => null);
    if (!f || !wants.some((w) => w.bytes === f.size)) continue;
    const sha = await sha256Hex(new Uint8Array(await f.arrayBuffer())).catch(() => null);
    if (wants.some((w) => w.bytes === f.size && w.sha256 === sha)) digests.set(file.name, { name: file.name, sha256: sha!, bytes: f.size });
  }
  // A labels file is ours only beside a mask that is ours.
  for (const name of [...digests.keys()]) {
    if (!LABELS.test(name)) continue;
    const mask = nameKey(name.replace(LABELS, '.seg.nii.gz'));
    if (![...digests.keys()].some((n) => MASK.test(n) && nameKey(n) === mask)) digests.delete(name);
  }
  return { existing, ours: new Set([...records, ...digests.keys()]), digests };
}

/**
 * Write into a folder: each file is created, or replaced. A write that fails
 * leaves no file it made behind (getFileHandle({ create: true }) makes an
 * empty one at once): it is removed again, and named in `leftBehind` when
 * even that fails. A file that was there keeps its old bytes (the browser
 * writes to a copy and swaps it in on close).
 */
export function folderSink(dir: WritableDirectory): PrelabelSink {
  const leftBehind: string[] = [];
  return {
    rewrites: true,
    leftBehind,
    async write(name, data) {
      const existed = await dir.getFileHandle(name).then(
        () => true,
        () => false
      );
      try {
        const handle = await dir.getFileHandle(name, { create: true });
        const w = await handle.createWritable();
        try {
          await w.write(asBytes(data));
        } catch (e) {
          await w.abort?.().catch(() => {});
          throw e;
        }
        await w.close();
      } catch (e) {
        if (!existed) {
          const gone = await (dir.removeEntry?.(name).then(() => true) ?? Promise.resolve(false)).catch(() => false);
          if (!gone && (await dir.getFileHandle(name).then(() => true, () => false))) leftBehind.push(name);
        }
        throw e;
      }
    },
    ...(dir.removeEntry ? { remove: (name: string) => dir.removeEntry!(name) } : {}),
  };
}

interface Entry {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
}

const ZIP_LIMIT = 0xffffffff;

function dos(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** A zip built entry by entry (stored, UTF-8 names, no ZIP64: up to 4 GB and 65,535 files). */
export class ZipSink implements PrelabelSink {
  readonly rewrites = false;
  private parts: Blob[] = [];
  private entries: Entry[] = [];
  private offset = 0;
  private readonly when: { time: number; date: number };

  constructor(when: Date = new Date()) {
    this.when = dos(when);
  }

  /** Bytes written so far. */
  get size(): number {
    return this.offset;
  }

  async write(name: string, data: Uint8Array | string): Promise<void> {
    const bytes = asBytes(data);
    const nameBytes = enc.encode(name);
    if (this.entries.some((e) => e.name.length === nameBytes.length && e.name.every((b, i) => b === nameBytes[i]))) {
      throw new Error(`${name} is already in the zip.`);
    }
    if (this.offset + 30 + nameBytes.length + bytes.length > ZIP_LIMIT || this.entries.length >= 0xffff) {
      throw new Error('The zip file would pass 4 GB. Choose a folder to write to instead.');
    }
    const head = new Uint8Array(30 + nameBytes.length);
    const v = new DataView(head.buffer);
    const crc = crc32(bytes);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x0800, true);
    v.setUint16(8, 0, true);
    v.setUint16(10, this.when.time, true);
    v.setUint16(12, this.when.date, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, bytes.length, true);
    v.setUint32(22, bytes.length, true);
    v.setUint16(26, nameBytes.length, true);
    head.set(nameBytes, 30);
    this.parts.push(new Blob([head, bytes]));
    this.entries.push({ name: nameBytes, crc, size: bytes.length, offset: this.offset });
    this.offset += head.length + bytes.length;
  }

  /** The central directory and its end record after the entries: the finished zip. */
  finish(): Blob {
    const size = this.entries.reduce((s, e) => s + 46 + e.name.length, 0);
    const out = new Uint8Array(size + 22);
    const v = new DataView(out.buffer);
    let p = 0;
    for (const e of this.entries) {
      v.setUint32(p, 0x02014b50, true);
      v.setUint16(p + 4, 20, true);
      v.setUint16(p + 6, 20, true);
      v.setUint16(p + 8, 0x0800, true);
      v.setUint16(p + 10, 0, true);
      v.setUint16(p + 12, this.when.time, true);
      v.setUint16(p + 14, this.when.date, true);
      v.setUint32(p + 16, e.crc, true);
      v.setUint32(p + 20, e.size, true);
      v.setUint32(p + 24, e.size, true);
      v.setUint16(p + 28, e.name.length, true);
      v.setUint32(p + 42, e.offset, true);
      out.set(e.name, p + 46);
      p += 46 + e.name.length;
    }
    v.setUint32(p, 0x06054b50, true);
    v.setUint16(p + 8, this.entries.length, true);
    v.setUint16(p + 10, this.entries.length, true);
    v.setUint32(p + 12, size, true);
    v.setUint32(p + 16, this.offset, true);
    return new Blob([...this.parts, out], { type: 'application/zip' });
  }
}
