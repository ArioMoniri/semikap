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
import { validateOnnx } from '../src/lib/registry/onnx-validate';
import type { ModelManifest } from '../src/types';

const bytes = new Uint8Array(readFileSync('examples/threshold_seg.onnx'));
const hash = createHash('sha256').update(bytes).digest('hex');
const base = parseManifest(JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')));
const liver = (version: string, modality: ModelManifest['modality']): ModelManifest => ({ ...base, name: 'Liver', version, modality });

// The shared cache: one file, and the sidecar the last writer left (another profile's).
const sidecar = { manifest: liver('2.0', 'MR') };
vi.mock('../src/lib/fs/opfs', () => ({
  cacheModel: vi.fn(async () => undefined),
  cachePathologyModel: vi.fn(async () => true),
  deleteCachedModel: vi.fn(async () => undefined),
  loadCachedModelBytes: vi.fn(async (h: string) => (h === hash ? bytes : null)),
  loadCachedModel: vi.fn(async (h: string) => (h === hash ? { bytes, meta: { hash, name: sidecar.manifest.name, bytes: bytes.length, cachedAt: '', manifest: sidecar.manifest } } : null)),
  loadCachedPathologyModel: vi.fn(async () => null),
  sha256Hex: vi.fn(async () => hash),
}));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
});

const { loadTaskModel } = await import('../src/lib/registry/library-actions');
const { getEntry, listRegistry, registerModel } = await import('../src/lib/registry/registry');

describe('loading a Library model for Review', () => {
  beforeEach(() => mem.clear());

  it('uses the open profile’s manifest, whatever the shared sidecar says', async () => {
    registerModel('local', { hash, manifest: liver('1.0', 'CT'), validation: validateOnnx(bytes) });
    registerModel('reader2', { hash, manifest: liver('2.0', 'MR'), validation: validateOnnx(bytes) });
    const local = await loadTaskModel('local', hash);
    expect(local!.manifest).toMatchObject({ version: '1.0', modality: 'CT' });
    expect(local!.bytes).toBe(bytes);
    expect((await loadTaskModel('reader2', hash))!.manifest).toMatchObject({ version: '2.0', modality: 'MR' });
  });

  it('an entry from before entries kept manifests reads the sidecar once and keeps it', async () => {
    registerModel('local', { hash, manifest: liver('1.0', 'CT'), validation: validateOnnx(bytes) });
    const key = [...mem.keys()][0]!;
    mem.set(key, JSON.stringify(listRegistry('local').map(({ manifest: _m, ...e }) => e)));
    expect((await loadTaskModel('local', hash))!.manifest.version).toBe('2.0');
    expect(getEntry('local', hash)!.manifest!.version).toBe('2.0');
    sidecar.manifest = liver('3.0', 'CT');
    expect((await loadTaskModel('local', hash))!.manifest.version).toBe('2.0');
  });

  it('a file that is gone loads nothing', async () => {
    expect(await loadTaskModel('local', 'f'.repeat(64))).toBeNull();
  });
});
