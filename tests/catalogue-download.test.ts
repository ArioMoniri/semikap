/**
 * Catalogue downloads check each file's size and SHA-256 against the catalogue's pin before
 * anything is kept or loaded (ported from v0.16.2's catalogue fetch, commits 1eb40a3 and
 * ee0f790; issue #192, slice S8).
 *
 * The network is a stand-in: the "files" are MADE UP bytes with pins computed here, served by
 * a fake fetch, so no test downloads a model.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { downloadCatalogueModel, fetchPinned } from '../src/lib/catalogue/download';
import type { CatalogueModel, PinnedFile } from '../src/lib/catalogue/models';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const pin = (path: string, b: Uint8Array): PinnedFile => ({ path, sha256: sha(b), bytes: b.byteLength });
const enc = (s: string) => new TextEncoder().encode(s);

/** A Response the way fetch gives one: a body in chunks, a final URL, headers. */
function response(body: Uint8Array, opts: { url?: string; status?: number; length?: number | null; chunk?: number } = {}): Response {
  const chunk = opts.chunk ?? 3;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < body.length; i += chunk) c.enqueue(body.slice(i, i + chunk));
      c.close();
    },
  });
  const headers = new Headers();
  const length = opts.length === undefined ? body.byteLength : opts.length;
  if (length !== null) headers.set('content-length', String(length));
  const r = new Response(stream, { status: opts.status ?? 200, headers });
  Object.defineProperty(r, 'url', { value: opts.url ?? 'https://huggingface.co/x' });
  return r;
}

const URL0 = 'https://huggingface.co/owner/repo/resolve/0123456789abcdef0123456789abcdef01234567/a.onnx';

describe('fetchPinned', () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  it('returns the bytes when size and SHA-256 match, without cookies, reporting progress', async () => {
    const fetchImpl = vi.fn(async () => response(bytes, { url: 'https://us.aws.cdn.hf.co/xet/abc' }));
    const seen: number[] = [];
    const got = await fetchPinned(URL0, pin('a.onnx', bytes), { fetchImpl, onProgress: (n) => seen.push(n) });
    expect(Array.from(got)).toEqual(Array.from(bytes));
    expect(fetchImpl).toHaveBeenCalledWith(URL0, expect.objectContaining({ credentials: 'omit' }));
    expect(seen.at(-1)).toBe(10);
  });

  it('refuses a file of another size before reading it, when the server says its size', async () => {
    const fetchImpl = async () => response(bytes, { length: 11 });
    await expect(fetchPinned(URL0, pin('a.onnx', bytes), { fetchImpl })).rejects.toThrow(/11 bytes, not the 10/);
  });

  it('stops reading a file that grows past its pinned size', async () => {
    const big = new Uint8Array(40);
    const fetchImpl = async () => response(big, { length: null });
    await expect(fetchPinned(URL0, pin('a.onnx', bytes), { fetchImpl })).rejects.toThrow(/more than the 10 bytes/);
  });

  it('refuses a file that is shorter than its pin', async () => {
    const fetchImpl = async () => response(bytes.slice(0, 7), { length: null });
    await expect(fetchPinned(URL0, pin('a.onnx', bytes), { fetchImpl })).rejects.toThrow(/7 bytes, not the 10/);
  });

  it('refuses a file of the right size whose SHA-256 differs', async () => {
    const other = new Uint8Array(10).fill(7);
    const fetchImpl = async () => response(other);
    await expect(fetchPinned(URL0, pin('a.onnx', bytes), { fetchImpl })).rejects.toThrow(/does not match its pinned SHA-256/);
  });

  it('refuses a redirect off the Hugging Face hosts, and an error status', async () => {
    await expect(fetchPinned(URL0, pin('a.onnx', bytes), { fetchImpl: async () => response(bytes, { url: 'https://example.org/a' }) })).rejects.toThrow(
      /example\.org, which is not a Hugging Face host/
    );
    await expect(fetchPinned(URL0, pin('a.onnx', bytes), { fetchImpl: async () => response(bytes, { status: 404 }) })).rejects.toThrow(/HTTP 404/);
  });

  it('refuses a URL that is not on huggingface.co before asking the network', async () => {
    const fetchImpl = vi.fn();
    await expect(fetchPinned('https://github.com/x/releases/download/a.onnx', pin('a.onnx', bytes), { fetchImpl })).rejects.toThrow(/huggingface\.co/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('downloadCatalogueModel', () => {
  const folds = [new Uint8Array([1, 1, 1, 1]), new Uint8Array([2, 2, 2, 2, 2]), new Uint8Array([3, 3, 3])];
  const manifestOf = (members: Array<{ id: string; sha256: string }>, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      name: 'Toy ensemble',
      version: '1.0.0',
      license: 'CC-BY-4.0',
      modality: 'CT',
      spacing: [1, 1, 1],
      orientation: 'RAS',
      normalization: { type: 'zscore_volume' },
      inference: { type: 'sliding_window', patch: [4, 4, 4], overlap: 0.5 },
      output: { type: 'segmentation', labels: { '0': 'background', '1': 'liver' } },
      ensemble: { members, aggregation: 'logit-mean', tta: 'mirror' },
      ...extra,
    });
  const memberPins = folds.map((b, i) => pin(`f${i}.onnx`, b));
  const goodManifest = enc(manifestOf(memberPins.map((p, i) => ({ id: `f${i}`, sha256: p.sha256 }))));

  function entry(manifest: Uint8Array): CatalogueModel {
    return {
      id: 'toy_ens',
      kind: 'ensemble',
      name: 'Toy',
      summary: 'Toy',
      repo: 'owner/repo',
      revision: '0123456789abcdef0123456789abcdef01234567',
      manifest: pin('toy.json', manifest),
      members: memberPins,
      aggregation: 'logit-mean',
      tta: 'mirror',
      runSha256: { mirror: sha(`${memberPins.map((p) => p.sha256).join('\n')}\ntta=mirror`), plain: sha(memberPins.map((p) => p.sha256).join('\n')) },
      license: 'CC-BY-4.0',
      citation: 'x',
      doi: 'x',
      sourceUrl: 'https://zenodo.org/records/1',
      codeUrl: 'https://github.com/x/y',
      intendedUse: 'x',
      limitations: 'Research use only.',
    };
  }

  const serve = (files: Record<string, Uint8Array>) =>
    vi.fn(async (url: string) => {
      const name = url.split('/').pop()!;
      return response(files[name]!);
    });

  it('fetches the manifest and every member, each checked, and keeps them in member order', async () => {
    const fetchImpl = serve({ 'toy.json': goodManifest, 'f0.onnx': folds[0]!, 'f1.onnx': folds[1]!, 'f2.onnx': folds[2]! });
    const progress: number[] = [];
    const dl = await downloadCatalogueModel(entry(goodManifest), { fetchImpl, cached: async () => null, onProgress: (p) => progress.push(p.loaded) });
    expect(dl.manifest.ensemble?.members.map((m) => m.id)).toEqual(['f0', 'f1', 'f2']);
    expect(dl.files.map((f) => Array.from(f))).toEqual(folds.map((f) => Array.from(f)));
    // The run's identity: the members' SHA-256 values with the TTA marker.
    expect(dl.hash).toBe(sha(`${memberPins.map((p) => p.sha256).join('\n')}\ntta=mirror`));
    expect(progress.at(-1)).toBe(goodManifest.byteLength + 12);
    expect(fetchImpl.mock.calls.map((c) => String(c[0]).split('/').pop())).toEqual(['toy.json', 'f0.onnx', 'f1.onnx', 'f2.onnx']);
  });

  it('uses a copy already in this browser for a member whose SHA-256 it has, and fetches the rest', async () => {
    const fetchImpl = serve({ 'toy.json': goodManifest, 'f0.onnx': folds[0]!, 'f2.onnx': folds[2]! });
    const cached = vi.fn(async (h: string) => (h === memberPins[1]!.sha256 ? folds[1]! : null));
    const dl = await downloadCatalogueModel(entry(goodManifest), { fetchImpl, cached });
    expect(dl.files.map((f) => f.byteLength)).toEqual([4, 5, 3]);
    expect(fetchImpl.mock.calls.map((c) => String(c[0]).split('/').pop())).toEqual(['toy.json', 'f0.onnx', 'f2.onnx']);
  });

  it('refuses a manifest whose members are not the pinned ones, before fetching any member', async () => {
    const swapped = enc(manifestOf([...memberPins].reverse().map((p, i) => ({ id: `f${i}`, sha256: p.sha256 }))));
    const fetchImpl = serve({ 'toy.json': swapped });
    await expect(downloadCatalogueModel(entry(swapped), { fetchImpl, cached: async () => null })).rejects.toThrow(/members are not the ones the catalogue pins/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refuses a manifest that is not the pinned file', async () => {
    const fetchImpl = serve({ 'toy.json': enc(manifestOf([])) });
    await expect(downloadCatalogueModel(entry(goodManifest), { fetchImpl, cached: async () => null })).rejects.toThrow(/catalogue pins|pinned SHA-256/);
  });

  it('a single model: its manifest SHA-256, when given, must be the pinned network', async () => {
    const net = new Uint8Array([5, 6, 7]);
    const m = enc(JSON.stringify({ ...JSON.parse(manifestOf([])), ensemble: undefined, sha256: sha(net) }));
    const single: CatalogueModel = { ...entry(m), kind: 'single', onnx: pin('net.onnx', net) } as unknown as CatalogueModel;
    const dl = await downloadCatalogueModel(single, { fetchImpl: serve({ 'toy.json': m, 'net.onnx': net }), cached: async () => null });
    expect(dl.hash).toBe(sha(net));
    expect(dl.files).toHaveLength(1);
    const wrong = enc(JSON.stringify({ ...JSON.parse(manifestOf([])), ensemble: undefined, sha256: sha('x') }));
    const bad = { ...single, manifest: pin('toy.json', wrong) } as CatalogueModel;
    await expect(downloadCatalogueModel(bad, { fetchImpl: serve({ 'toy.json': wrong, 'net.onnx': net }), cached: async () => null })).rejects.toThrow(
      /manifest names another network/
    );
  });
});
