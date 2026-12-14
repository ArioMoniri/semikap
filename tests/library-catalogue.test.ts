/**
 * Library keeps a catalogue model (issue #192, slice S8): a single network as any added
 * model; an ensemble as one Library entry, under the run identity the export workflow
 * published, whose members are kept in the shared model cache by their own SHA-256. Review
 * loads the members back in order; removing the ensemble deletes member files no other model
 * of the profile (or another profile) uses.
 *
 * The member networks are the small fixtures tests/fixtures/onnx/ens_fold0..2.onnx (random,
 * untrained weights); the browser storage is an in-memory stand-in.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadedCatalogueModel } from '../src/lib/catalogue/download';
import type { CatalogueModel } from '../src/lib/catalogue/models';
import { parseManifest } from '../src/lib/inference/manifest';
import type { Bytes } from '../src/types';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const folds = [0, 1, 2].map((i) => new Uint8Array(readFileSync(`tests/fixtures/onnx/ens_fold${i}.onnx`)) as Bytes);
const foldSha = folds.map(sha);

const files = new Map<string, Bytes>();
const deleted: string[] = [];
/** Files browser storage refuses to keep (a full quota): cacheModel returns as it does then, without the file. */
const refused = new Set<string>();
vi.mock('../src/lib/fs/opfs', () => ({
  cacheModel: vi.fn(async (b: Bytes) => {
    if (!refused.has(sha(b))) files.set(sha(b), b);
    return { hash: sha(b) };
  }),
  cachePathologyModel: vi.fn(async () => true),
  deleteCachedModel: vi.fn(async (h: string) => {
    deleted.push(h);
    files.delete(h);
  }),
  loadCachedModelBytes: vi.fn(async (h: string) => files.get(h) ?? null),
  loadCachedModel: vi.fn(async () => null),
  loadCachedPathologyModel: vi.fn(async () => null),
  sha256Hex: vi.fn(async (b: Uint8Array) => sha(b)),
}));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
});

const { addCatalogueModel, loadTaskModel, removeLibraryModel } = await import('../src/lib/registry/library-actions');
const { getEntry } = await import('../src/lib/registry/registry');
const { profileModelHashes } = await import('../src/lib/state/model-cache-index');
const { libraryModels, librarySizes, unlistedCachedModels } = await import('../src/lib/registry/library');
const { listRegistry } = await import('../src/lib/registry/registry');

const base = {
  name: 'Toy fold ensemble',
  version: '1.0.0',
  license: 'CC-BY-4.0',
  modality: 'CT',
  spacing: [1, 1, 1],
  orientation: 'RAS',
  normalization: { type: 'zscore_volume' },
  inference: { type: 'sliding_window', patch: [16, 16, 8], overlap: 0.5 },
  output: { type: 'segmentation', labels: { '0': 'background', '1': 'a', '2': 'b' } },
};
const digest = sha(`${foldSha.join('\n')}\ntta=mirror`);
const ensembleManifest = parseManifest({
  ...base,
  ensemble: { members: foldSha.map((s, i) => ({ id: `fold${i}`, sha256: s })), aggregation: 'logit-mean', tta: 'mirror' },
});
const entryOf = (kind: 'single' | 'ensemble'): CatalogueModel =>
  ({
    id: kind === 'single' ? 'toy_f0' : 'toy_ens',
    kind,
    name: 'Toy',
    summary: '',
    repo: 'owner/repo',
    revision: '0'.repeat(40),
    manifest: { path: 'toy.json', sha256: '0'.repeat(64), bytes: 1 },
    onnx: { path: 'f0.onnx', sha256: foldSha[0], bytes: folds[0]!.byteLength },
    members: folds.map((b, i) => ({ path: `f${i}.onnx`, sha256: foldSha[i], bytes: b.byteLength })),
    aggregation: 'logit-mean',
    tta: 'mirror',
    runSha256: { mirror: digest, plain: sha(foldSha.join('\n')) },
    license: 'CC-BY-4.0',
    citation: 'A citation.',
    doi: '10.0/x',
    sourceUrl: 'https://zenodo.org/records/1',
    codeUrl: 'https://github.com/x/y',
    intendedUse: 'Research.',
    limitations: 'Research use only.',
  }) as CatalogueModel;

const ensemble: DownloadedCatalogueModel = { entry: entryOf('ensemble'), manifest: ensembleManifest, files: folds, hash: digest };
const single: DownloadedCatalogueModel = { entry: entryOf('single'), manifest: parseManifest(base), files: [folds[0]!], hash: foldSha[0]! };

const row = (profileId: string, key: string) => libraryModels({ registry: listRegistry(profileId) }).find((m) => m.key === key)!;

describe('catalogue models in Library', () => {
  beforeEach(() => {
    mem.clear();
    files.clear();
    deleted.length = 0;
    refused.clear();
  });

  it('an ensemble is one entry under its run identity, its members kept by their own SHA-256', async () => {
    expect(await addCatalogueModel('local', ensemble)).toBe(digest);
    const e = getEntry('local', digest)!;
    expect(e.manifest?.ensemble?.members.map((m) => m.sha256)).toEqual(foldSha);
    expect(e.sourceUrl).toBe('https://zenodo.org/records/1');
    expect(e.limitations).toBe('Research use only.');
    expect(e.validation.ok).toBe(true);
    expect([...files.keys()].sort()).toEqual([...foldSha].sort());
    for (const s of foldSha) expect(profileModelHashes('local')).toContain(s);
    for (const s of foldSha) expect(getEntry('local', s)).toBeNull();
  });

  it('Review loads the members back in manifest order', async () => {
    await addCatalogueModel('local', ensemble);
    const r = await loadTaskModel('local', digest);
    expect(r.kind).toBe('loaded');
    if (r.kind !== 'loaded') return;
    expect(r.model.hash).toBe(digest);
    expect(r.model.members?.map(sha)).toEqual(foldSha);
    expect(sha(r.model.bytes)).toBe(foldSha[0]);
    expect(r.model.manifest.ensemble?.tta).toBe('mirror');
  });

  it('a member missing from browser storage makes the ensemble missing, not a partial run', async () => {
    await addCatalogueModel('local', ensemble);
    files.delete(foldSha[2]!);
    expect((await loadTaskModel('local', digest)).kind).toBe('missing');
  });

  it('removing the ensemble deletes its members, except one the profile still uses as a model of its own', async () => {
    await addCatalogueModel('local', single);
    await addCatalogueModel('local', ensemble);
    await removeLibraryModel('local', row('local', digest));
    expect(getEntry('local', digest)).toBeNull();
    expect(deleted.sort()).toEqual([foldSha[1], foldSha[2]].sort());
    expect(files.has(foldSha[0]!)).toBe(true);
    expect((await loadTaskModel('local', foldSha[0]!)).kind).toBe('loaded');
  });

  it('removing the single model keeps the file an ensemble of the profile still needs', async () => {
    await addCatalogueModel('local', single);
    await addCatalogueModel('local', ensemble);
    await removeLibraryModel('local', row('local', foldSha[0]!));
    expect(deleted).toEqual([]);
    expect((await loadTaskModel('local', digest)).kind).toBe('loaded');
  });

  it('removing the ensemble in one profile keeps the members another profile uses', async () => {
    mem.set('tamias.profiles.v1', JSON.stringify([{ id: 'local', name: 'Local' }, { id: 'reader2', name: 'Reader 2' }]));
    await addCatalogueModel('local', ensemble);
    await addCatalogueModel('reader2', ensemble);
    await removeLibraryModel('local', row('local', digest));
    expect(deleted).toEqual([]);
    expect((await loadTaskModel('reader2', digest)).kind).toBe('loaded');
  });

  it('member files are not offered again as models of their own (the old "Cached models" migration)', async () => {
    await addCatalogueModel('local', ensemble);
    const cached = foldSha.map((hash) => ({ hash, name: 'member', cachedAt: '', manifest: parseManifest(base) }));
    expect(unlistedCachedModels('local', cached)).toEqual([]);
  });

  it('Library shows an ensemble’s size as its members’ sizes, when every member is kept', async () => {
    await addCatalogueModel('local', ensemble);
    const cached = folds.map((b) => ({ hash: sha(b), bytes: b.byteLength }));
    const total = folds.reduce((n, b) => n + b.byteLength, 0);
    expect(librarySizes(listRegistry('local'), cached).get(digest)).toBe(total);
    expect(librarySizes(listRegistry('local'), cached.slice(1)).has(digest)).toBe(false);
    expect(librarySizes(listRegistry('local'), cached).get(foldSha[1]!)).toBe(folds[1]!.byteLength);
  });

  it('a single catalogue network is added as any model, with its notes', async () => {
    expect(await addCatalogueModel('local', single)).toBe(foldSha[0]);
    const e = getEntry('local', foldSha[0]!)!;
    expect(e.manifest?.ensemble).toBeUndefined();
    expect(e.intendedUse).toBe('Research.');
    const r = await loadTaskModel('local', foldSha[0]!);
    expect(r.kind === 'loaded' && r.model.members).toBeUndefined();
  });

  it('the ONNX check runs on every member: one that fails is on the Library card', async () => {
    const broken = [folds[0]!, new TextEncoder().encode('this is not an ONNX model') as Bytes, folds[2]!];
    const shas = broken.map(sha);
    const dg = sha(`${shas.join('\n')}\ntta=mirror`);
    const manifest = parseManifest({
      ...base,
      ensemble: { members: shas.map((s, i) => ({ id: `fold${i}`, sha256: s })), aggregation: 'logit-mean', tta: 'mirror' },
    });
    await addCatalogueModel('local', { entry: entryOf('ensemble'), manifest, files: broken, hash: dg });
    const v = getEntry('local', dg)!.validation;
    // Member 1 alone passes: the card says "Problems found" for member 2's.
    expect(v.ok).toBe(false);
    expect(v.errorCount).toBeGreaterThan(0);
    expect(row('local', dg).check).toBe('failed');
  });

  it('members with other inputs or outputs than member 1 are a problem on the card', async () => {
    const other = new Uint8Array(readFileSync('examples/threshold_seg.onnx')) as Bytes;
    const mixed = [folds[0]!, other];
    const shas = mixed.map(sha);
    const dg = sha(`${shas.join('\n')}\ntta=mirror`);
    const manifest = parseManifest({
      ...base,
      ensemble: { members: shas.map((s, i) => ({ id: `fold${i}`, sha256: s })), aggregation: 'logit-mean', tta: 'mirror' },
    });
    await addCatalogueModel('local', { entry: entryOf('ensemble'), manifest, files: mixed, hash: dg });
    const v = getEntry('local', dg)!.validation;
    expect(v).toMatchObject({ ok: false, errorCount: 1 });
  });

  it('a member browser storage will not keep: nothing is added, and the members kept for it are removed again', async () => {
    refused.add(foldSha[1]!);
    await expect(addCatalogueModel('local', ensemble)).rejects.toThrow(
      'This browser could not keep all the models of this ensemble (its storage may be full), so it was not added.'
    );
    expect(getEntry('local', digest)).toBeNull();
    expect([...files.keys()]).toEqual([]);
    for (const s of foldSha) expect(profileModelHashes('local')).not.toContain(s);
  });

  it('cleaning up after a refused member keeps a file the profile already used', async () => {
    await addCatalogueModel('local', single);
    refused.add(foldSha[2]!);
    await expect(addCatalogueModel('local', ensemble)).rejects.toThrow(/could not keep all the models/);
    expect(getEntry('local', digest)).toBeNull();
    expect([...files.keys()]).toEqual([foldSha[0]]);
    expect(profileModelHashes('local')).toContain(foldSha[0]);
    expect((await loadTaskModel('local', foldSha[0]!)).kind).toBe('loaded');
  });
});
