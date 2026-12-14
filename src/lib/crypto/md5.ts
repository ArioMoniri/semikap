/**
 * MD5 (RFC 1321), for one purpose: the NCI Imaging Data Commons open-data
 * bucket gives each object its MD5 as its checksum (the S3 ETag), and Web
 * Crypto has no MD5, so a catalogue dataset file is checked against that
 * checksum here before it is kept (src/lib/catalogue/idc-files.ts). Not used
 * for anything that needs a secure hash: the listing those checksums come
 * from is itself pinned by SHA-256.
 */

const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

/** MD5 of the bytes, as 32 lower-case hex digits. */
export function md5Hex(bytes: Uint8Array): string {
  const n = bytes.length;
  // Message, a 0x80 byte, zeros to 56 mod 64, then the bit length (64-bit little-endian).
  const total = (((n + 8) >> 6) + 1) << 6;
  const tail = new Uint8Array(total - (n & ~63));
  tail.set(bytes.subarray(n & ~63));
  tail[n & 63] = 0x80;
  const tv = new DataView(tail.buffer);
  tv.setUint32(tail.length - 8, (n * 8) >>> 0, true);
  tv.setUint32(tail.length - 4, Math.floor(n / 2 ** 29), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);
  const full = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const block = (view: DataView, off: number) => {
    for (let j = 0; j < 16; j++) m[j] = view.getUint32(off + 4 * j, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const s = S[(i >> 4) * 4 + (i & 3)]!;
      const x = (a + f + K[i]! + m[g]!) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  };
  for (let off = 0; off + 64 <= n; off += 64) block(full, off);
  for (let off = 0; off < tail.length; off += 64) block(tv, off);

  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((w, i) => out.setUint32(4 * i, w, true));
  return Array.from(new Uint8Array(out.buffer), (x) => x.toString(16).padStart(2, '0')).join('');
}
