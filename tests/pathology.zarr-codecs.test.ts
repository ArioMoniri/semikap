/**
 * A5: the Blosc, LZ4 and Zstandard decoders that replace zarrita's
 * WebAssembly ones (which need 'unsafe-eval'). The Blosc frames in
 * tests/fixtures/pathology/blosc/ were written by numcodecs, zarr-python's
 * codec library, from real samples of the example section (CPTAC-COAD, CC BY
 * 4.0) as 16-bit integers, so shuffle and split streams are covered; each must
 * decode to exactly those samples (scripts/build_blosc_fixture.py).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bloscDecode, lz4Block, zstdFrameSize } from '../src/lib/pathology/tilesources/zarr-codecs';

const DIR = 'tests/fixtures/pathology/blosc';
const expected = JSON.parse(readFileSync(`${DIR}/expected.json`, 'utf8')) as { sha256: string; bytes: number };
const frame = (n: string) => new Uint8Array(readFileSync(`${DIR}/${n}.blosc`));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('Blosc', () => {
  it.each(['lz4-shuffle', 'lz4-small-blocks', 'zstd-shuffle', 'zlib-noshuffle', 'memcpy'])('%s decodes to exactly the samples numcodecs encoded', async (name) => {
    const out = await bloscDecode(frame(name));
    expect(out.length).toBe(expected.bytes);
    expect(sha(out)).toBe(expected.sha256);
  });

  it('refuses BloscLZ and bit shuffle by name', async () => {
    await expect(bloscDecode(frame('blosclz'))).rejects.toThrow(/BloscLZ is not read/);
    await expect(bloscDecode(frame('bitshuffle'))).rejects.toThrow(/bit shuffle is not read/);
    await expect(bloscDecode(new Uint8Array(8))).rejects.toThrow(/shorter than its header/);
  });
});

describe('LZ4 blocks and Zstandard frame sizes', () => {
  it('decodes literals and overlapping matches', () => {
    // "abcabcabcabc": 3 literals, then a match of 9 at offset 3 (token 0x35 = 3 literals, 5 + 4 = 9 match).
    const block = new Uint8Array([0x35, 97, 98, 99, 3, 0, 0x00]);
    expect(new TextDecoder().decode(lz4Block(block, 12))).toBe('abcabcabcabc');
    expect(() => lz4Block(new Uint8Array([0x10, 97, 9, 0]), 5)).toThrow(/bad match offset/);
  });

  it('reads the content size of a Zstandard frame header', () => {
    // A single-segment frame of 300 bytes: FHD 0x60 (single segment, 2-byte size: 300 - 256 = 44).
    expect(zstdFrameSize(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x60, 44, 0, 0, 0]))).toBe(300);
    expect(() => zstdFrameSize(new Uint8Array([1, 2, 3, 4, 5, 6]))).toThrow(/not a Zstandard frame/);
  });
});
