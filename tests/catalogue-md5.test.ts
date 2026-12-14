/**
 * MD5, the checksum the IDC open-data bucket gives each object (its ETag), so
 * a catalogue dataset file is checked against it before it is kept (#192, S9).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { md5Hex } from '../src/lib/crypto/md5';

const enc = (s: string) => new TextEncoder().encode(s);

describe('md5Hex', () => {
  it.each([
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', '57edf4a22be3c955ac49da2e2107b67a'],
  ])('RFC 1321 vector %j', (text, hex) => {
    expect(md5Hex(enc(text))).toBe(hex);
  });

  it('every length around the 64-byte block and padding edges', () => {
    for (let n = 0; n < 200; n++) {
      const b = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
      expect(md5Hex(b)).toBe(createHash('md5').update(b).digest('hex'));
    }
  });

  it('a real example image, read as a whole and from a view into a larger buffer', () => {
    const file = new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz'));
    expect(md5Hex(file)).toBe(createHash('md5').update(file).digest('hex'));
    const padded = new Uint8Array(file.length + 10);
    padded.set(file, 5);
    expect(md5Hex(padded.subarray(5, 5 + file.length))).toBe(createHash('md5').update(file).digest('hex'));
  });
});
