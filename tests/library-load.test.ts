/**
 * Review's picker loads a Library model with the manifest of the open profile
 * (its registry entry), not the shared sidecar next to the cached file, which
 * another profile may have written (review of PR 13, HIGH-1). An older entry
 * reads the sidecar once and keeps it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseManifest } from '../src/lib/inference/manifest';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { validateOnnx } from '../src/lib/registry/onnx-validate';
import type { ModelManifest } from '../src/types';

const bytes = new Uint8Array(readFileSync('examples/threshold_seg.onnx'));
const hash = createHash('sha256').update(bytes).digest('hex');
const base = parseManifest(JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')));
const liver = (version: string, modality: ModelManifest['modality']): ModelManifest => ({ ...base, name: 'Liver', version, modality });

// The shared cache: one file, and the sidecar the last writer left (another profile's).
const sidecar = { manifest: liver('2.0', 'MR') };
const tissue = parsePathologyManifest(JSON.parse(readFileSync('examples/pathology/tissue_mask.json', 'utf8')));
const pathologySidecar = { manifest: tissue };
vi.mock('../src/lib/fs/opfs', () => ({
  cacheModel: vi.fn(async () => undefined),
  cachePathologyModel: vi.fn(async () => true),
  deleteCachedModel: vi.fn(async () => undefined),
  loadCachedModelBytes: vi.fn(async (h: string) => (h === hash ? bytes : null)),
  loadCachedModel: vi.fn(async (h: string) => (h === hash ? { bytes, meta: { hash, name: sidecar.manifest.name, bytes: bytes.length, cachedAt: '', manifest: sidecar.manifest } } : null)),
  loadCachedPathologyModel: vi.fn(async (h: string) => (h === hash ? { bytes, manifest: pathologySidecar.manifest } : null)),
  sha256Hex: vi.fn(async () => hash),
}));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
});

const { loadPathologyModel, loadTaskModel } = await import('../src/lib/registry/library-actions');
const { listPathologyRegistry, registerPathologyModel } = await import('../src/lib/registry/pathology-models');
const { getEntry, listRegistry, registerModel } = await import('../src/lib/registry/registry');

const loaded = async (profileId: string) => {
  const r = await loadTaskModel(profileId, hash);
  if (r.kind !== 'loaded') throw new Error(`expected a loaded model, got ${r.kind}`);
  return r.model;
};

/** The entry as written before entries kept their manifest. */
function dropManifest(profileId: string) {
  const key = [...mem.keys()].find((k) => k.includes(profileId)) ?? [...mem.keys()][0]!;
  mem.set(key, JSON.stringify(listRegistry(profileId).map(({ manifest: _m, ...e }) => e)));
}

describe('loading a Library model for Review', () => {
  beforeEach(() => {
    mem.clear();
    sidecar.manifest = liver('2.0', 'MR');
    pathologySidecar.manifest = tissue;
  });

  it('uses the open profile’s manifest, whatever the shared sidecar says', async () => {
    registerModel('local', { hash, manifest: liver('1.0', 'CT'), validation: validateOnnx(bytes) });
    registerModel('reader2', { hash, manifest: liver('2.0', 'MR'), validation: validateOnnx(bytes) });
    const local = await loaded('local');
    expect(local.manifest).toMatchObject({ version: '1.0', modality: 'CT' });
    expect(local.bytes).toBe(bytes);
    expect((await loaded('reader2')).manifest).toMatchObject({ version: '2.0', modality: 'MR' });
  });

  it('an older entry reads the sidecar once when it is this entry’s model, and keeps it', async () => {
    sidecar.manifest = { ...liver('1.0', 'CT'), license: 'from the sidecar' };
    registerModel('local', { hash, manifest: liver('1.0', 'CT'), validation: validateOnnx(bytes) });
    dropManifest('local');
    expect((await loaded('local')).manifest.license).toBe('from the sidecar');
    expect(getEntry('local', hash)!.manifest!.license).toBe('from the sidecar');
    sidecar.manifest = { ...liver('1.0', 'CT'), license: 'rewritten' };
    expect((await loaded('local')).manifest.license).toBe('from the sidecar');
  });

  it('an older entry whose sidecar is another model (another profile wrote it last) is not loaded: its settings must be confirmed', async () => {
    // Reader2 added the file as Liver 2.0 MR, then Local as Liver 1.0 CT; Local's entry is from before manifests were kept.
    registerModel('reader2', { hash, manifest: liver('2.0', 'MR'), validation: validateOnnx(bytes) });
    registerModel('local', { hash, manifest: liver('1.0', 'CT'), validation: validateOnnx(bytes) });
    dropManifest('local');
    for (const other of [liver('2.0', 'MR'), liver('1.0', 'MR'), liver('2.0', 'CT'), { ...liver('1.0', 'CT'), name: 'Spleen' }]) {
      sidecar.manifest = other;
      const r = await loadTaskModel('local', hash);
      expect(r.kind).toBe('confirm');
      if (r.kind !== 'confirm') return;
      // The model file, to add again; nothing of the other manifest.
      expect(r.file.name).toBe('Liver.onnx');
      expect(new Uint8Array(await r.file.arrayBuffer())).toEqual(bytes);
      expect(getEntry('local', hash)!.manifest).toBeUndefined();
    }
    expect(getEntry('reader2', hash)!.manifest).toMatchObject({ version: '2.0', modality: 'MR' });
  });

  it('a stored file this profile has no entry for asks for its settings too', async () => {
    registerModel('reader2', { hash, manifest: liver('2.0', 'MR'), validation: validateOnnx(bytes) });
    expect((await loadTaskModel('local', hash)).kind).toBe('confirm');
  });

  it('a file that is gone loads nothing', async () => {
    expect((await loadTaskModel('local', 'f'.repeat(64))).kind).toBe('missing');
  });

  it('a pathology entry from before manifests were kept uses the sidecar only when its name, version and task fit', async () => {
    registerPathologyModel('local', { hash, manifest: tissue, validation: validateOnnx(bytes) });
    const key = [...mem.keys()].find((k) => k.includes('pathology'))!;
    mem.set(key, JSON.stringify(listPathologyRegistry('local').map(({ manifest: _m, ...e }) => e)));
    pathologySidecar.manifest = { ...tissue, version: '9.9' };
    expect((await loadPathologyModel('local', hash)).kind).toBe('confirm');
    expect(listPathologyRegistry('local')[0]!.manifest).toBeUndefined();
    pathologySidecar.manifest = tissue;
    const r = await loadPathologyModel('local', hash);
    expect(r.kind === 'loaded' && r.model.manifest.version).toBe(tissue.version);
    expect(listPathologyRegistry('local')[0]!.manifest!.name).toBe(tissue.name);
  });
});
