/**
 * Loaded-model bookkeeping shared by the foundation panels: labels, record references and
 * whether two loads share an embedding space (same model, other checkpoint or dtype).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseFoundationManifest, type FoundationManifest } from '../src/lib/foundation/manifest';
import { modelLabel, modelRef, newModelId, sameEmbeddingSpace, useFoundationStore } from '../src/lib/foundation/store';

const load = (f: string): FoundationManifest =>
  parseFoundationManifest(JSON.parse(readFileSync(new URL(`../examples/foundation/${f}`, import.meta.url), 'utf8')));

const a = load('toy_encoder.json');
const a8 = load('toy_encoder_int8.json');
const b = load('toy_encoder_b.json');

describe('foundation model store', () => {
  it('labels models with version and dtype', () => {
    expect(modelLabel(a)).toBe('Toy encoder A 1.0.0 (fp32)');
    // A version that already names the dtype does not repeat it (no "q8 (q8)").
    expect(modelLabel(a8)).toBe('Toy encoder A 1.0.0-int8');
    expect(modelLabel({ ...a, version: 'q8', dtype: 'q8' } as FoundationManifest)).toBe('Toy encoder A q8');
  });

  it('a quantisation shares the embedding space of its model; another model does not', () => {
    expect(sameEmbeddingSpace(a, a8)).toBe(true);
    expect(sameEmbeddingSpace(a, b)).toBe(false);
    const hubA = { ...a, source: { hfRepo: 'org/Model' } } as FoundationManifest;
    const hubB = { ...b, source: { hfRepo: 'org/model' } } as FoundationManifest;
    expect(sameEmbeddingSpace(hubA, hubB)).toBe(true);
  });

  it('record references carry hash, runtime, provider and dtype', () => {
    const info = { id: 'x', runtime: 'ort' as const, provider: 'wasm', attempted: ['wasm'], loadMs: 1, sha256: 'f'.repeat(64) };
    expect(modelRef({ id: 'x', manifest: a8, info, label: modelLabel(a8) })).toEqual({
      name: 'Toy encoder A',
      version: '1.0.0-int8',
      sha256: 'f'.repeat(64),
      runtime: 'ort',
      provider: 'wasm',
      dtype: 'int8',
    });
  });

  it('keeps one entry per worker key', () => {
    const id1 = newModelId(a);
    const id2 = newModelId(a);
    expect(id1).not.toBe(id2);
    const info = { id: id1, runtime: 'ort' as const, provider: 'wasm', attempted: ['wasm'], loadMs: 1, sha256: '0'.repeat(64) };
    const s = useFoundationStore.getState();
    s.add({ id: id1, manifest: a, info, label: 'A' });
    s.add({ id: id1, manifest: a, info, label: 'A again' });
    s.add({ id: id2, manifest: a, info: { ...info, id: id2 }, label: 'A second' });
    expect(useFoundationStore.getState().models.map((m) => m.label)).toEqual(['A again', 'A second']);
    useFoundationStore.getState().remove(id1);
    expect(useFoundationStore.getState().models.map((m) => m.id)).toEqual([id2]);
  });
});
