// De-identification of the derived files an export writes (#378): images and
// JSON made from a slide. They are made by the app from the slide's pixels
// and a neutral name, so they should carry nothing about the person already;
// this is the second safeguard, applied to every file just before it is saved.
//
//   - PNG: text, time and EXIF chunks (tEXt, zTXt, iTXt, tIME, eXIf) are dropped.
//   - JPEG: APP1 to APP13 and APP15 (EXIF, XMP, IPTC and vendor blocks) and
//     comments are dropped; JFIF (APP0), ICC profile (APP2) and Adobe colour
//     (APP14) stay.
//   - JSON: keys that can carry a person's details are dropped wherever they
//     are (`IDENTIFYING_KEYS`).

import { crc32 } from '../../export/zip';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'tIME', 'eXIf']);

export function isPng(b: Uint8Array): boolean {
  return b.length >= 8 && PNG_SIG.every((v, i) => b[i] === v);
}

export function isJpeg(b: Uint8Array): boolean {
  return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

/** The PNG without its text, time and EXIF chunks. A broken file is returned unchanged in length checks' favour: cut at the break. */
export function scrubPng(b: Uint8Array): Uint8Array {
  if (!isPng(b)) return b;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let o = 8;
  while (o + 12 <= b.length) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(b[o + 4]!, b[o + 5]!, b[o + 6]!, b[o + 7]!);
    const end = o + 12 + len;
    if (end > b.length) break;
    if (!PNG_DROP.has(type)) parts.push(b.subarray(o, end));
    o = end;
    if (type === 'IEND') break;
  }
  return concat(parts);
}

/** The JPEG without metadata segments (see the file comment). */
export function scrubJpeg(b: Uint8Array): Uint8Array {
  if (!isJpeg(b)) return b;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) break;
    const marker = b[o + 1]!;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) {
      parts.push(b.subarray(o, o + 2));
      o += 2;
      continue;
    }
    const len = (b[o + 2]! << 8) | b[o + 3]!;
    const end = o + 2 + len;
    if (end > b.length) break;
    const app = marker >= 0xe0 && marker <= 0xef ? marker - 0xe0 : -1;
    const drop = marker === 0xfe || (app >= 1 && app !== 2 && app !== 14);
    if (!drop) parts.push(b.subarray(o, end));
    o = end;
    if (marker === 0xda) {
      // Start of scan: the entropy-coded data and everything after it are copied as they are.
      parts.push(b.subarray(o));
      return concat(parts);
    }
  }
  parts.push(b.subarray(o));
  return concat(parts);
}

/** Keys dropped from exported JSON wherever they appear (compared without case, spaces, dashes or underscores). */
const IDENTIFYING_KEYS = [
  'patientName',
  'patientId',
  'patientBirthDate',
  'birthDate',
  'patientSex',
  'patientAge',
  'accessionNumber',
  'barcode',
  'labelText',
  'containerIdentifier',
  'specimenIdentifier',
  'medicalRecordNumber',
  'mrn',
  'originalFileName',
  'sourceFileName',
  'filePath',
  'operator',
  'institution',
  'referringPhysician',
];
const KEYS = new Set(IDENTIFYING_KEYS.map((k) => norm(k)));

function norm(k: string): string {
  return k.toLowerCase().replace(/[\s_-]/g, '');
}

/** A copy of a JSON value without identifying keys, and the keys dropped. */
export function scrubJson(v: unknown, dropped: Set<string> = new Set()): { value: unknown; dropped: string[] } {
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(x as Record<string, unknown>)) {
        if (KEYS.has(norm(k))) {
          dropped.add(k);
          continue;
        }
        out[k] = walk(val);
      }
      return out;
    }
    return x;
  };
  return { value: walk(v), dropped: [...dropped].sort() };
}

/** Any derived file by its content: PNG and JPEG metadata dropped, JSON keys dropped; other bytes unchanged. */
export function scrubDerived(bytes: Uint8Array, name: string): Uint8Array {
  if (isPng(bytes)) return scrubPng(bytes);
  if (isJpeg(bytes)) return scrubJpeg(bytes);
  if (/\.json$/i.test(name)) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      const { value, dropped } = scrubJson(parsed);
      if (!dropped.length) return bytes;
      return new TextEncoder().encode(JSON.stringify(value, null, 2));
    } catch {
      return bytes;
    }
  }
  return bytes;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** A PNG chunk (for tests and writers): length, type, data, CRC. */
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
