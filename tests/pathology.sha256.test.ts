import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Streamed } from '../src/lib/pathology/sha256';

describe('sha256Streamed', () => {
  it.each([0, 1, 55, 56, 63, 64, 65, 1000, 200_001])(
    'matches node:crypto for %i bytes across chunk boundaries',
    async (n) => {
      const bytes = new Uint8Array(n);
      for (let i = 0; i < n; i++) bytes[i] = (i * 31 + 7) & 0xff;
      const want = createHash('sha256').update(bytes).digest('hex');
      expect(await sha256Streamed(bytes, { chunkSize: 4096 })).toBe(want);
    }
  );

  it('reports progress and can be cancelled', async () => {
    const bytes = new Uint8Array(10_000);
    const seen: number[] = [];
    expect(await sha256Streamed(bytes, { chunkSize: 4096, onProgress: (d) => seen.push(d) })).toBe(
      createHash('sha256').update(bytes).digest('hex')
    );
    expect(seen).toEqual([4096, 8192, 10_000]);
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(sha256Streamed(bytes, { signal: ctrl.signal })).rejects.toThrow(/abort/i);
  });
});
