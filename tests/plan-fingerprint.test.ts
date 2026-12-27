/**
 * The data fingerprint (#258 P1; strict review T1; pathology review T1).
 *
 * Pinned hashes come from tests/fixtures/plan/fingerprint_reference.py, an
 * independent Python (hashlib, csv, unicodedata) implementation of the rules:
 *   python3 -I tests/fixtures/plan/fingerprint_reference.py
 * The files are examples/results/classification-results.csv (the repo's
 * example results table) and tests/fixtures/plan/tricky.csv (a tiny table
 * with the Unicode and number cases T1 lists).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDataFingerprint,
  cellValue,
  checkSlideSha256,
  contentText,
  dataSha256,
  fingerprintFile,
  sameContent,
  tableContent,
  type FileFingerprint,
} from '../src/lib/plan/fingerprint';
import { fingerprintFiles } from '../src/lib/plan/fingerprint-runner';
import { canonicalV2 } from '../src/lib/plan/canonical';

const root = join(__dirname, '..');
const classification = readFileSync(join(root, 'examples/results/classification-results.csv'));
const tricky = readFileSync(join(root, 'tests/fixtures/plan/tricky.csv'));
const blob = (b: Uint8Array | string) => new Blob([b]);

/** From fingerprint_reference.py. */
const REF = {
  classification: {
    bytes: '7edd5cc1a8a396c0e1b2b238a1e3ecc658ce61b17b486f964b1888f8c47dbf60',
    content: 'a7bafdb22966db1ef69a6d982c2cf20c188ab27bb00dc49c4892cfbf12d81aa3',
    size: 2117,
  },
  tricky: {
    bytes: '3857440c8e8a824742a78d206cba42ac09a41afabe1108f8b39c2c5b60dfd3b0',
    content: 'b3460b9da0e12d94c0df6c22f9970fa51cf2f8527e075a53f9822ef09a8f3a31',
    size: 158,
  },
  dataSha256: '0adce7652b333a74c29e53b84fc85182b3ff39a24d525ad167ace56dc0fedbc1',
};

const csvOf = async (text: string | Uint8Array) => fingerprintFile({ role: 'cases', productId: null, format: 'csv', file: blob(text) });

describe('file hashes match the Python reference', () => {
  it('the example results table', async () => {
    const f = await csvOf(classification);
    expect(f).toEqual({ role: 'cases', productId: null, format: 'csv', size: REF.classification.size, bytesSha256: REF.classification.bytes, contentSha256: REF.classification.content });
  });

  it('the Unicode and number cases (NFC, astral sort by code point, number forms)', async () => {
    const f = await csvOf(tricky);
    expect([f.bytesSha256, f.contentSha256, f.size]).toEqual([REF.tricky.bytes, REF.tricky.content, REF.tricky.size]);
  });

  it('the data fingerprint of a small cohort', async () => {
    const [cases, ref, out] = await fingerprintFiles([
      { role: 'output', productId: 'A', format: 'csv', file: blob(classification) },
      { role: 'reference', productId: null, format: 'csv', file: blob(classification) },
      { role: 'cases', productId: null, format: 'csv', file: blob(tricky) },
    ]).then((xs) => [xs[2]!, xs[1]!, xs[0]!]);
    expect(await dataSha256(buildDataFingerprint([out!, ref!, cases!]))).toBe(REF.dataSha256);
  });
});

describe('T1: what changes the byte hash and what changes the content hash', () => {
  const text = classification.toString('utf8');
  const [header, ...rows] = text.trimEnd().split('\n');

  it('rows shuffled: byte hash differs, content hash equal', async () => {
    const shuffled = [header, ...[...rows].reverse()].join('\n') + '\n';
    const f = await csvOf(shuffled);
    expect(f.bytesSha256).not.toBe(REF.classification.bytes);
    expect(f.contentSha256).toBe(REF.classification.content);
  });

  it('CRLF line ends and a byte-order mark: byte hash differs, content hash equal', async () => {
    const f = await csvOf('\ufeff' + text.replace(/\n/g, '\r\n'));
    expect(f.bytesSha256).not.toBe(REF.classification.bytes);
    expect(f.contentSha256).toBe(REF.classification.content);
  });

  it('columns reordered: content hash equal', async () => {
    const swap = (l: string) => {
      const c = l.split(',');
      return [c[4], c[0], c[1], c[2], c[3]].join(',');
    };
    const f = await csvOf([header!, ...rows].map(swap).join('\n'));
    expect(f.contentSha256).toBe(REF.classification.content);
  });

  it('"é" as one code point or as e + combining accent: same content hash (NFC)', async () => {
    const a = await csvOf('id,v\n\u00e9,1\n');
    const b = await csvOf('id,v\ne\u0301,1\n');
    expect(a.bytesSha256).not.toBe(b.bytesSha256);
    expect(a.contentSha256).toBe(b.contentSha256);
  });

  it('0.1 written as 0.10 or 1e-1: same content hash; 007 and 7 stay different', async () => {
    const a = await csvOf('id,v\nx,0.1\n');
    expect((await csvOf('id,v\nx,0.10\n')).contentSha256).toBe(a.contentSha256);
    expect((await csvOf('id,v\nx,1e-1\n')).contentSha256).toBe(a.contentSha256);
    expect((await csvOf('id,v\n007,1\n')).contentSha256).not.toBe((await csvOf('id,v\n7,1\n')).contentSha256);
    expect([cellValue('007'), cellValue('7'), cellValue('.5'), cellValue('-0'), cellValue('123456789012345678901'), cellValue('  ')]).toEqual([
      '007',
      7,
      '.5',
      0,
      '123456789012345678901',
      null,
    ]);
  });

  it('one changed value changes both hashes', async () => {
    const f = await csvOf(text.replace('cxr001,P001,0,0.131', 'cxr001,P001,1,0.131'));
    expect(f.bytesSha256).not.toBe(REF.classification.bytes);
    expect(f.contentSha256).not.toBe(REF.classification.content);
  });

  it('rows sort by code point, as Python sorts them (not by UTF-16 unit)', () => {
    const t = tableContent('id\n\uff5a\n\u{1f600}\n', ',');
    expect(t.rows.map((r) => r.id)).toEqual(['\uff5a', '\u{1f600}']);
  });

  it('refuses a table it cannot read the same way twice', () => {
    expect(() => tableContent('', ',')).toThrow(/empty/);
    expect(() => tableContent('a,a\n1,2\n', ',')).toThrow(/twice/);
    expect(() => tableContent('a,b\n1,2,3\n', ',')).toThrow(/Line 2 has more cells/);
  });

  it('JSON content is canonical: key order and whitespace do not count', () => {
    expect(contentText('{"b": [1, 2], "a": "x"}', 'json')).toBe(contentText('\ufeff{"a":"x","b":[1,2]}', 'json'));
    expect(() => contentText('{', 'json')).toThrow(/not valid JSON/);
  });

  it('a file with no content form hashes its bytes for both', async () => {
    const f = await fingerprintFile({ role: 'cases', productId: null, format: 'bytes', file: blob(new Uint8Array([1, 2, 3])) });
    expect(f.contentSha256).toBe(f.bytesSha256);
  });
});

describe('the manifest', () => {
  const ff = (role: FileFingerprint['role'], c: string, productId: string | null = null, content = c): FileFingerprint => ({
    role,
    productId,
    format: 'csv',
    size: 1,
    bytesSha256: c.repeat(64),
    contentSha256: content.repeat(64),
  });

  it('is independent of input order, and holds no file names', async () => {
    const a = buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b'), ff('output', 'c', 'A')]);
    const b = buildDataFingerprint([ff('output', 'c', 'A'), ff('cases', 'a'), ff('reference', 'b')]);
    expect(await dataSha256(a)).toBe(await dataSha256(b));
    expect(canonicalV2(a)).not.toMatch(/\.csv|name/i);
  });

  it('sameContent ignores byte-only differences', () => {
    const a = buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b')]);
    expect(sameContent(a, buildDataFingerprint([ff('cases', 'x', null, 'a'), ff('reference', 'b')]))).toBe(true);
    expect(sameContent(a, buildDataFingerprint([ff('cases', 'a', null, 'x'), ff('reference', 'b')]))).toBe(false);
  });

  it('needs cases and reference files, and outputs need their product', async () => {
    expect(() => buildDataFingerprint([ff('cases', 'a')])).toThrow(/reference/);
    await expect(fingerprintFile({ role: 'output', productId: null, format: 'csv', file: blob('a\n1\n') })).rejects.toThrow(/product/);
  });

  it('pathology: the slide manifest and its slideSha256 column are locked; slide bytes are checked when a slide opens', async () => {
    const sha = 'ab'.repeat(32);
    const fp = buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b'), ff('slide-manifest', 'd')], [
      { slideKey: 's_2', size: 10, sha256: sha.toUpperCase() },
      { slideKey: 's_1', size: null, sha256: 'cd'.repeat(32) },
    ]);
    expect(fp.slideBytes).toBe('manifest-hashes');
    expect(fp.slides!.map((s) => s.slideKey)).toEqual(['s_1', 's_2']);
    expect(checkSlideSha256(fp, 's_2', sha)).toBe('match');
    expect(checkSlideSha256(fp, 's_2', 'ee'.repeat(32))).toBe('mismatch');
    expect(checkSlideSha256(fp, 's_9', sha)).toBe('not-in-manifest');
    expect(checkSlideSha256(buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b')]), 's_1', sha)).toBe('no-slides');
    // A slide hash changed in the manifest changes the data fingerprint.
    const other = buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b'), ff('slide-manifest', 'd')], [
      { slideKey: 's_2', size: 10, sha256: 'ef'.repeat(32) },
      { slideKey: 's_1', size: null, sha256: 'cd'.repeat(32) },
    ]);
    expect(await dataSha256(other)).not.toBe(await dataSha256(fp));
    expect(() => buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b'), ff('slide-manifest', 'd')], [{ slideKey: 'x', size: null, sha256: 'nope' }])).toThrow(/slideSha256/);
    expect(() => buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b')], [])).toThrow(/slide manifest/);
  });
});

describe('the fingerprint runner', () => {
  it('uses the worker when one starts, and reports progress', async () => {
    const sent: unknown[] = [];
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const fake = {
      addEventListener: (t: string, fn: (e: unknown) => void) => (listeners[t] ??= []).push(fn),
      terminate: () => undefined,
      postMessage: async (m: unknown) => {
        sent.push(m);
        const files = [await fingerprintFile((m as Parameters<typeof fingerprintFile>[0][])[0]!)];
        listeners.message!.forEach((fn) => fn({ data: { type: 'progress', done: 1, total: 1 } }));
        listeners.message!.forEach((fn) => fn({ data: { type: 'done', files } }));
      },
    } as unknown as Worker;
    const progress: number[] = [];
    const out = await fingerprintFiles([{ role: 'cases', productId: null, format: 'csv', file: blob(classification) }], { makeWorker: () => fake, onProgress: (d) => progress.push(d) });
    expect(sent).toHaveLength(1);
    expect(progress).toEqual([1]);
    expect(out[0]!.contentSha256).toBe(REF.classification.content);
  });

  it('hashes in the page when no worker starts, and can be cancelled', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(fingerprintFiles([{ role: 'cases', productId: null, format: 'csv', file: blob(classification) }], { makeWorker: () => null, signal: ctrl.signal })).rejects.toThrow(/cancelled/);
  });
});
