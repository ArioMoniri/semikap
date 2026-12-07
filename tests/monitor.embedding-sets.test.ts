/**
 * Saved embedding sets: the local registry of reference windows for embedding
 * drift. Kept per profile, vectors only (no file names), and compared only with
 * sets from the same model.
 */
import { describe, expect, it } from 'vitest';
import { comparableSets, embeddingSet, embeddingSetName, type EmbeddingSet } from '../src/lib/monitor/embedding-sets';
import { clearEmbeddingSet, loadEmbeddingSets, memoryKV, saveEmbeddingSet } from '../src/lib/state/profile-data';

const model = { label: 'Toy encoder 1 (fp32)', name: 'Toy encoder', version: '1', sha256: 'a'.repeat(64) };

function set(n: number, d: number, over: Partial<EmbeddingSet> = {}): EmbeddingSet {
  return embeddingSet({ name: `set ${n}`, source: 'folder', model, data: new Float32Array(n * d).fill(0.5), n, d, createdAt: '2026-12-07T00:00:00Z', ...over });
}

describe('embedding sets', () => {
  it('names a set "Reference" or "Current" unless the user types a name', () => {
    expect(embeddingSetName('', 'reference')).toBe('Reference');
    expect(embeddingSetName('   ', 'current')).toBe('Current');
    expect(embeddingSetName('  Site A,  2026 Q3 ', 'reference')).toBe('Site A, 2026 Q3');
  });

  it('builds a set with a key and checks the vector count', () => {
    const s = set(3, 4);
    expect(s.key).toMatch(/^emb-/);
    expect(s.data).toHaveLength(12);
    expect(() => embeddingSet({ name: 'x', source: 'folder', model, data: new Float32Array(5), n: 2, d: 3 })).toThrow(/2 × 3/);
  });

  it('compares only sets from the same model and width', () => {
    expect(comparableSets(set(3, 4), set(5, 4))).toBeNull();
    expect(comparableSets(set(3, 4), set(3, 5))).toMatch(/width/);
    expect(comparableSets(set(3, 4), set(3, 4, { model: { ...model, sha256: 'b'.repeat(64) } }))).toMatch(/different model/);
    const noHash = { label: 'Other 2', name: 'Other', version: '2' };
    expect(comparableSets(set(3, 4), set(3, 4, { model: noHash }))).toMatch(/different model/);
    const sameNoHash = { label: 'Toy encoder 1 (fp32)', name: 'Toy encoder', version: '1' };
    expect(comparableSets(set(3, 4, { model: sameNoHash }), set(3, 4, { model: sameNoHash }))).toBeNull();
  });

  it('are saved per profile and can be removed', async () => {
    const kv = memoryKV();
    const a = set(3, 4, { name: 'January' });
    await saveEmbeddingSet('p1', a, kv);
    await saveEmbeddingSet('p1', set(2, 4, { name: 'February' }), kv);
    expect((await loadEmbeddingSets('p1', kv)).map((s) => s.name)).toEqual(['January', 'February']);
    expect(await loadEmbeddingSets('p2', kv)).toEqual([]);
    const back = (await loadEmbeddingSets('p1', kv))[0]!;
    expect(back.data).toBeInstanceOf(Float32Array);
    expect(Array.from(back.data)).toEqual(Array.from(a.data));
    // Saving under an existing key replaces that entry.
    await saveEmbeddingSet('p1', { ...a, name: 'January (renamed)' }, kv);
    expect((await loadEmbeddingSets('p1', kv)).map((s) => s.name)).toEqual(['January (renamed)', 'February']);
    await clearEmbeddingSet('p1', a.key, kv);
    expect((await loadEmbeddingSets('p1', kv)).map((s) => s.name)).toEqual(['February']);
  });

  it('drops malformed saved entries', async () => {
    const kv = memoryKV();
    await saveEmbeddingSet('p1', set(2, 2), kv);
    const keys = kv.keys();
    await kv.set(keys[0]!, [{ key: 'bad', name: 'bad', n: 2, d: 2, data: [1, 2] }, ...((await kv.get(keys[0]!)) as unknown[])]);
    expect((await loadEmbeddingSets('p1', kv)).map((s) => s.key)).not.toContain('bad');
  });
});
