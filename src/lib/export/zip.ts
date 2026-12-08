/**
 * Minimal ZIP writer (stored entries, no compression, no ZIP64) for
 * exporting a converted DICOM series as one file, and a reader for checking
 * a bundle (readZip). DICOM pixel data barely
 * compresses with deflate, so storing keeps it simple and fast.
 */
import type { Bytes } from '../../types';
import { readCentralDirectory, readEntryBytes } from '../stats/xlsx';

let table: Uint32Array | null = null;

export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export function zipStored(files: { name: string; data: Uint8Array }[], when: Date = new Date()): Bytes {
  const enc = new TextEncoder();
  const { time, date } = dosTime(when);
  const names = files.map((f) => enc.encode(f.name));
  const crcs = files.map((f) => crc32(f.data));
  const localSize = files.reduce((s, f, i) => s + 30 + names[i]!.length + f.data.length, 0);
  const centralSize = names.reduce((s, n) => s + 46 + n.length, 0);
  if (localSize + centralSize + 22 > 0xffffffff || files.length > 0xffff) throw new Error('Series too large for a ZIP file');
  const out = new Uint8Array(new ArrayBuffer(localSize + centralSize + 22));
  const v = new DataView(out.buffer);
  const offsets: number[] = [];
  let p = 0;
  files.forEach((f, i) => {
    offsets.push(p);
    v.setUint32(p, 0x04034b50, true);
    v.setUint16(p + 4, 20, true); // version needed
    v.setUint16(p + 6, 0x0800, true); // UTF-8 names
    v.setUint16(p + 8, 0, true); // stored
    v.setUint16(p + 10, time, true);
    v.setUint16(p + 12, date, true);
    v.setUint32(p + 14, crcs[i]!, true);
    v.setUint32(p + 18, f.data.length, true);
    v.setUint32(p + 22, f.data.length, true);
    v.setUint16(p + 26, names[i]!.length, true);
    v.setUint16(p + 28, 0, true);
    out.set(names[i]!, p + 30);
    out.set(f.data, p + 30 + names[i]!.length);
    p += 30 + names[i]!.length + f.data.length;
  });
  const central = p;
  files.forEach((f, i) => {
    v.setUint32(p, 0x02014b50, true);
    v.setUint16(p + 4, 20, true); // version made by
    v.setUint16(p + 6, 20, true); // version needed
    v.setUint16(p + 8, 0x0800, true);
    v.setUint16(p + 10, 0, true);
    v.setUint16(p + 12, time, true);
    v.setUint16(p + 14, date, true);
    v.setUint32(p + 16, crcs[i]!, true);
    v.setUint32(p + 20, f.data.length, true);
    v.setUint32(p + 24, f.data.length, true);
    v.setUint16(p + 28, names[i]!.length, true);
    // extra, comment, disk, internal attrs, external attrs = 0
    v.setUint32(p + 42, offsets[i]!, true);
    out.set(names[i]!, p + 46);
    p += 46 + names[i]!.length;
  });
  v.setUint32(p, 0x06054b50, true);
  v.setUint16(p + 8, files.length, true);
  v.setUint16(p + 10, files.length, true);
  v.setUint32(p + 12, p - central, true);
  v.setUint32(p + 16, central, true);
  return out as Bytes;
}

/** How much a ZIP may inflate to: per entry and in all (a bundle is a few MB). */
export interface ZipLimits {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

const MB = 1024 * 1024;

/**
 * Every file in a ZIP (stored or deflated entries), by name. Throws when it
 * is not a ZIP, names an entry twice, or inflates past the limits (50 MB an
 * entry, 200 MB in all, unless given).
 */
export async function readZip(zip: Uint8Array, limits: ZipLimits = {}): Promise<Map<string, Uint8Array>> {
  const { maxEntryBytes = 50 * MB, maxTotalBytes = 200 * MB } = limits;
  const out = new Map<string, Uint8Array>();
  let total = 0;
  for (const [name, e] of readCentralDirectory(zip, { unique: true })) {
    if (name.endsWith('/')) continue;
    const data = await readEntryBytes(zip, e, Math.min(maxEntryBytes, maxTotalBytes - total));
    total += data.length;
    out.set(name, data);
  }
  return out;
}
