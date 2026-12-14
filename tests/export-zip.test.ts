import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { crc32, readZip as readArchive, zipStored } from '../src/lib/export/zip';

const enc = new TextEncoder();

/** Minimal reader for the archives zipStored writes (stored entries only). */
function readZip(zip: Uint8Array): { name: string; data: Uint8Array; crc: number }[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // End of central directory record: last 22 bytes (no comment).
  const eocd = zip.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    expect(v.getUint16(local + 8, true)).toBe(0); // stored
    const dataStart = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    out.push({ name, crc, data: zip.subarray(dataStart, dataStart + size) });
    p += 46 + nameLen;
  }
  return out;
}

describe('zipStored', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(enc.encode('hello'))).toBe(0x3610a686);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it('writes a stored archive any unzip can read', () => {
    const files = [
      { name: 'CT_AVM/IM0001.dcm', data: enc.encode('first') },
      { name: 'CT_AVM/IM0002.dcm', data: new Uint8Array(70_000).fill(7) },
    ];
    const entries = readZip(zipStored(files, new Date(2026, 11, 7, 10, 30, 0)));
    expect(entries.map((e) => e.name)).toEqual(['CT_AVM/IM0001.dcm', 'CT_AVM/IM0002.dcm']);
    entries.forEach((e, i) => {
      expect(Array.from(e.data)).toEqual(Array.from(files[i]!.data));
      expect(e.crc).toBe(crc32(files[i]!.data));
    });
  });
});

/** A ZIP of deflated entries, as other tools write them (names may repeat). */
function zipDeflated(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const body = new Uint8Array(deflateRawSync(f.data));
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(14, crc32(f.data), true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const c = new Uint8Array(46 + name.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, crc32(f.data), true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    c.set(name, 46);
    parts.push(local, body);
    central.push(c);
    offset += local.length + body.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const x of [...parts, ...central, eocd]) {
    out.set(x, p);
    p += x.length;
  }
  return out;
}

describe('readZip (Check a bundle)', () => {
  it('reads stored and deflated entries', async () => {
    const stored = await readArchive(zipStored([{ name: 'a.txt', data: enc.encode('hello') }], new Date(2026, 0, 1)));
    expect(new TextDecoder().decode(stored.get('a.txt'))).toBe('hello');
    const deflated = await readArchive(zipDeflated([{ name: 'b.txt', data: enc.encode('hello '.repeat(100)) }]));
    expect(new TextDecoder().decode(deflated.get('b.txt'))).toBe('hello '.repeat(100));
  });

  it('refuses an entry that inflates past the cap (a ZIP bomb), stored or deflated', async () => {
    const bomb = zipDeflated([{ name: 'zeros.bin', data: new Uint8Array(2_000_000) }]);
    expect(bomb.length).toBeLessThan(10_000);
    await expect(readArchive(bomb, { maxEntryBytes: 1_000_000 })).rejects.toThrow(/too large/);
    await expect(readArchive(bomb, { maxEntryBytes: 3_000_000 })).resolves.toBeTruthy();
    const big = zipStored([{ name: 'big.bin', data: new Uint8Array(2_000) }], new Date(2026, 0, 1));
    await expect(readArchive(big, { maxEntryBytes: 1_000 })).rejects.toThrow(/too large/);
  });

  it('refuses a ZIP whose entries together inflate past the total cap', async () => {
    const many = zipDeflated(Array.from({ length: 4 }, (_, i) => ({ name: `z${i}.bin`, data: new Uint8Array(500_000) })));
    await expect(readArchive(many, { maxEntryBytes: 1_000_000, maxTotalBytes: 1_500_000 })).rejects.toThrow(/too large/);
    expect((await readArchive(many, { maxEntryBytes: 1_000_000, maxTotalBytes: 2_000_000 })).size).toBe(4);
  });

  it('refuses two entries with the same name', async () => {
    const twice = zipDeflated([
      { name: 'statistics.json', data: enc.encode('{"p":0.2}') },
      { name: 'statistics.json', data: enc.encode('{"p":0.0001}') },
    ]);
    await expect(readArchive(twice)).rejects.toThrow(/twice/);
  });
});
