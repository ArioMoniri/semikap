import { describe, expect, it } from 'vitest';
import { crc32, zipStored } from '../src/lib/export/zip';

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
