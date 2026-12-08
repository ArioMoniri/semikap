import { describe, expect, it } from 'vitest';
import {
  comparisonModelHashes,
  definitionMatchesLock,
  parseBenchmarkDefinition,
  lockDefinition,
  type BenchmarkDefinition,
} from '../src/lib/benchmark/definition';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

function validRaw(): Record<string, unknown> {
  return {
    schema: 'tamias.benchmarkdef.v1',
    id: 'def-1',
    name: 'Liver Vessel Bench',
    version: '1.0.0',
    task: 'segmentation',
    datasetName: 'hepatic-vessels',
    modelHashes: ['abc123', 'def456'],
    metricConfig: { surface: true },
    locked: false,
    createdAt: '2026-07-12T00:00:00.000Z',
  };
}

describe('parseBenchmarkDefinition', () => {
  it('parses a valid definition and copies arrays', () => {
    const raw = validRaw();
    const def = parseBenchmarkDefinition(raw);
    expect(def).toEqual({
      schema: 'tamias.benchmarkdef.v1',
      id: 'def-1',
      name: 'Liver Vessel Bench',
      version: '1.0.0',
      task: 'segmentation',
      datasetName: 'hepatic-vessels',
      modelHashes: ['abc123', 'def456'],
      metricConfig: { surface: true },
      locked: false,
      createdAt: '2026-07-12T00:00:00.000Z',
    });
    // Defensive copy: mutating source array does not affect parsed result.
    (raw['modelHashes'] as string[]).push('zzz');
    expect(def.modelHashes).toEqual(['abc123', 'def456']);
  });

  it('accepts the classification task', () => {
    const raw = validRaw();
    raw['task'] = 'classification';
    expect(parseBenchmarkDefinition(raw).task).toBe('classification');
  });

  it('rejects a non-object', () => {
    expect(() => parseBenchmarkDefinition(null)).toThrow(/must be an object/);
    expect(() => parseBenchmarkDefinition([1, 2])).toThrow(/must be an object/);
  });

  it('rejects a bad schema', () => {
    const raw = validRaw();
    raw['schema'] = 'tamias.benchmarkdef.v2';
    expect(() => parseBenchmarkDefinition(raw)).toThrow(/schema/);
  });

  it('rejects an unknown task', () => {
    const raw = validRaw();
    raw['task'] = 'detection';
    expect(() => parseBenchmarkDefinition(raw)).toThrow(/task/);
  });

  it('rejects empty modelHashes', () => {
    const raw = validRaw();
    raw['modelHashes'] = [];
    expect(() => parseBenchmarkDefinition(raw)).toThrow(/non-empty/);
  });

  it('rejects non-string modelHashes entries', () => {
    const raw = validRaw();
    raw['modelHashes'] = ['ok', 42];
    expect(() => parseBenchmarkDefinition(raw)).toThrow(/modelHashes\[1\]/);
  });

  it('rejects a non-boolean metricConfig.surface', () => {
    const raw = validRaw();
    raw['metricConfig'] = { surface: 'yes' };
    expect(() => parseBenchmarkDefinition(raw)).toThrow(/surface/);
  });

  it('rejects a non-boolean locked', () => {
    const raw = validRaw();
    raw['locked'] = 'false';
    expect(() => parseBenchmarkDefinition(raw)).toThrow(/locked/);
  });

  it('rejects a missing string field', () => {
    const raw = validRaw();
    delete raw['name'];
    expect(() => parseBenchmarkDefinition(raw)).toThrow(/name must be a string/);
  });
});

describe('lockDefinition', () => {
  it('sets locked true without mutating the input', () => {
    const def: BenchmarkDefinition = parseBenchmarkDefinition(validRaw());
    expect(def.locked).toBe(false);
    const locked = lockDefinition(def);
    expect(locked.locked).toBe(true);
    expect(locked).not.toBe(def);
    // Input unchanged.
    expect(def.locked).toBe(false);
  });

  it('preserves all other fields', () => {
    const def = parseBenchmarkDefinition(validRaw());
    const locked = lockDefinition(def);
    expect({ ...locked, locked: false }).toEqual(def);
  });
});

describe('lockDefinition with a reference-set lock', () => {
  const lock = {
    schema: 'tamias.datasetlock.v2' as const,
    datasetName: 'hepatic-vessels',
    task: 'segmentation' as const,
    caseCount: 12,
    caseListSha256: 'c'.repeat(64),
    labelsSha256: 'l'.repeat(64),
    fingerprint: 'f'.repeat(64),
    lockedAt: '2026-12-07T00:00:00Z',
  };

  it('binds the lock, survives a JSON round trip and matches only that lock', () => {
    const def = lockDefinition(parseBenchmarkDefinition(validRaw()), lock);
    expect(def.referenceLock).toEqual({
      schema: 'tamias.datasetlock.v2',
      datasetName: 'hepatic-vessels',
      caseCount: 12,
      fingerprint: 'f'.repeat(64),
      caseListSha256: 'c'.repeat(64),
      labelsSha256: 'l'.repeat(64),
    });
    const back = parseBenchmarkDefinition(JSON.parse(JSON.stringify(def)));
    expect(back).toEqual(def);
    expect(definitionMatchesLock(back, lock)).toBe(true);
    expect(definitionMatchesLock(back, { ...lock, fingerprint: '0'.repeat(64) })).toBe(false);
    expect(definitionMatchesLock(parseBenchmarkDefinition(validRaw()), lock)).toBe(false);
  });

  it('rejects a malformed bound lock', () => {
    expect(() => parseBenchmarkDefinition({ ...validRaw(), referenceLock: { schema: 'x' } })).toThrow(/referenceLock/);
  });
});

describe('comparisonModelHashes', () => {
  const rec = (name: string, sha256: string) =>
    ({ model: { name, version: 'imported', sha256 }, case: { caseId: 'c1' } }) as unknown as BenchmarkRecord;
  it("names only the comparison's models: the weights hash, or name@version for imported results", () => {
    const records = [rec('A', 'aaa'), rec('B', ''), rec('C', 'ccc')];
    expect(comparisonModelHashes([{ id: 'A@imported' }, { id: 'B@imported' }], records)).toEqual(['aaa', 'B@imported']);
  });
});
