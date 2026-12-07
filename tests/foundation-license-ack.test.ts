/**
 * The non-commercial licence gate on the Foundation model loader: a model whose licence
 * is non-commercial cannot be loaded by any path (Hugging Face download, local files,
 * stored copy) until the user acknowledges it; the acknowledgement is kept per profile
 * and per model and revision.
 */
import { describe, expect, it } from 'vitest';
import {
  licenseAckKey,
  licenseAckLabel,
  licenseGate,
  listLicenseAcks,
  setLicenseAck,
  type LoadPath,
} from '../src/lib/foundation/license-ack';
import type { FoundationManifest } from '../src/lib/foundation/manifest';
import { profileScope, type KVStore } from '../src/lib/workspace/profiles';
import { recommendedFoundationModels } from '../src/lib/registry/recommended';

const PATHS: LoadPath[] = ['hub', 'files', 'cache'];

function memoryStore(): KVStore & { keys(): string[] } {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

function manifest(over: { nonCommercial?: boolean; gated?: boolean; revision?: string; source?: boolean } = {}): FoundationManifest {
  return {
    schema: 'tamias.foundation.v1',
    task: 'embedding',
    runtime: 'ort',
    name: 'Encoder',
    version: '1',
    family: 'jepa',
    license: {
      spdx: over.nonCommercial ? 'CC-BY-NC-4.0' : 'Apache-2.0',
      name: over.nonCommercial ? 'CC BY-NC 4.0' : 'Apache-2.0',
      nonCommercial: over.nonCommercial ?? false,
      gated: over.gated ?? false,
      clinicalUse: 'research-only',
    },
    ...(over.source === false ? {} : { source: { hfRepo: 'org/encoder', revision: over.revision ?? 'abc' } }),
    output: { pool: 'mean', dim: 8, normalize: false },
  } as unknown as FoundationManifest;
}

describe('licenseGate', () => {
  it('allows every load path for a model without a non-commercial licence', () => {
    const g = licenseGate(manifest(), []);
    expect(g.needsAck).toBe(false);
    for (const p of PATHS) expect(g.allowed[p]).toBe(true);
  });

  it('blocks every load path for a non-commercial model until it is acknowledged', () => {
    const m = manifest({ nonCommercial: true });
    const g = licenseGate(m, []);
    expect(g.needsAck).toBe(true);
    expect(g.acknowledged).toBe(false);
    for (const p of PATHS) expect(g.allowed[p], p).toBe(false);
  });

  it('allows every load path once the model and revision are acknowledged', () => {
    const m = manifest({ nonCommercial: true });
    const g = licenseGate(m, [licenseAckKey(m)]);
    expect(g.acknowledged).toBe(true);
    for (const p of PATHS) expect(g.allowed[p], p).toBe(true);
  });

  it('asks again for a different revision of the same model', () => {
    const acked = [licenseAckKey(manifest({ nonCommercial: true, revision: 'abc' }))];
    const g = licenseGate(manifest({ nonCommercial: true, revision: 'def' }), acked);
    expect(g.acknowledged).toBe(false);
    for (const p of PATHS) expect(g.allowed[p], p).toBe(false);
  });

  it('keeps the Hugging Face download closed for a gated model', () => {
    const g = licenseGate(manifest({ gated: true }), []);
    expect(g.allowed).toEqual({ hub: false, files: true, cache: true });
  });

  it('identifies a model without a hub source by name and version', () => {
    expect(licenseAckKey(manifest({ source: false }))).toBe('Encoder@1');
    expect(licenseAckKey(manifest({ revision: 'abc' }))).toBe('org/encoder@abc');
  });

  it('names the licence in the acknowledgement', () => {
    expect(licenseAckLabel(manifest({ nonCommercial: true }).license)).toBe(
      'I will use this model only for non-commercial research (licence: CC-BY-NC-4.0)',
    );
  });

  it('gates the V-JEPA 2 ONNX mirror among the recommended models', () => {
    const v = recommendedFoundationModels().find((r) => r.id === 'vjepa2-vitl-encoder')!;
    expect(licenseGate(v.manifest, []).needsAck).toBe(true);
  });
});

describe('licence acknowledgements in storage', () => {
  it('are kept per profile under the profile prefix', () => {
    const store = memoryStore();
    const m = manifest({ nonCommercial: true });
    expect(listLicenseAcks('alice', store)).toEqual([]);
    setLicenseAck('alice', m, true, store);
    expect(setLicenseAck('alice', m, true, store)).toEqual([licenseAckKey(m)]); // idempotent
    expect(listLicenseAcks('alice', store)).toEqual([licenseAckKey(m)]);
    expect(listLicenseAcks('bob', store)).toEqual([]);
    expect(store.keys()).toEqual([profileScope('alice').key('tamias.foundation.license-ack.v1')]);
    expect(licenseGate(m, listLicenseAcks('alice', store)).allowed.files).toBe(true);
    expect(licenseGate(m, listLicenseAcks('bob', store)).allowed.files).toBe(false);
  });

  it('can be withdrawn, closing the model again', () => {
    const store = memoryStore();
    const m = manifest({ nonCommercial: true });
    const other = manifest({ nonCommercial: true, revision: 'def' });
    setLicenseAck('alice', m, true, store);
    setLicenseAck('alice', other, true, store);
    expect(setLicenseAck('alice', m, false, store)).toEqual([licenseAckKey(other)]);
    expect(licenseGate(m, listLicenseAcks('alice', store)).allowed.cache).toBe(false);
  });

  it('reads a damaged entry as no acknowledgements', () => {
    const store = memoryStore();
    store.setItem(profileScope('alice').key('tamias.foundation.license-ack.v1'), '{oops');
    expect(listLicenseAcks('alice', store)).toEqual([]);
    store.setItem(profileScope('alice').key('tamias.foundation.license-ack.v1'), '[1, "x@y"]');
    expect(listLicenseAcks('alice', store)).toEqual(['x@y']);
  });
});
