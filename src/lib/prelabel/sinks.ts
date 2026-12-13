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

export interface PrelabelSink {
  /** Folder: files can be written again (the record is rewritten after each case). Zip: each name once. */
  readonly rewrites: boolean;
  write(name: string, data: Uint8Array | string): Promise<void>;
}

/** The part of a FileSystemDirectoryHandle a folder sink uses. */
export interface WritableDirectory {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{
    createWritable(): Promise<{ write(data: Uint8Array<ArrayBuffer>): Promise<void>; close(): Promise<void> }>;
  }>;
}

const enc = new TextEncoder();
const asBytes = (data: Uint8Array | string): Uint8Array<ArrayBuffer> =>
  typeof data === 'string' ? enc.encode(data) : (new Uint8Array(data) as Uint8Array<ArrayBuffer>);

/** Write into a folder: each file is created, or replaced. */
export function folderSink(dir: WritableDirectory): PrelabelSink {
  return {
    rewrites: true,
    async write(name, data) {
      const handle = await dir.getFileHandle(name, { create: true });
      const w = await handle.createWritable();
      try {
        await w.write(asBytes(data));
      } finally {
        await w.close();
      }
    },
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
