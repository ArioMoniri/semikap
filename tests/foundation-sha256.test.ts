/**
 * Incremental SHA-256 for multi-GB model files: hashed chunk by chunk while streaming,
 * so no second full copy of the model is held in memory. Checked against node:crypto.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { Sha256, sha256OfBlob, sha256OfBytes } from '../src/lib/foundation/sha256';

const ref = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('incremental SHA-256', () => {
  it('matches the FIPS test vectors', () => {
    expect(new Sha256().digestHex()).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(new Sha256().update(new TextEncoder().encode('abc')).digestHex()).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('is independent of chunk boundaries', () => {
    const data = new Uint8Array(100_003);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 7)) & 255;
    const expected = ref(data);
    for (const step of [1, 7, 63, 64, 65, 4096, 100_003]) {
      const h = new Sha256();
      for (let o = 0; o < data.length; o += step) h.update(data.subarray(o, o + step));
      expect(h.digestHex(), `chunk ${step}`).toBe(expected);
    }
    expect(sha256OfBytes(data)).toBe(expected);
  });

  it('hashes a Blob by streaming it', async () => {
    const data = new Uint8Array(70_000).map((_, i) => i % 251);
    expect(await sha256OfBlob(new Blob([data]))).toBe(ref(data));
  });

  it('refuses updates after the digest', () => {
    const h = new Sha256();
    h.digestHex();
    expect(() => h.update(new Uint8Array(1))).toThrow(/finished/);
  });
});
