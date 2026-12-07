import { describe, expect, it } from 'vitest';
import { getEntry, listRegistry, registerModel, entrySource } from '../src/lib/registry/registry';
import { listFoundationRegistry, listModels, registerFoundationModel } from '../src/lib/registry/catalog';
import { recommendedFoundationModels } from '../src/lib/registry/recommended';
import { registerLoadedFoundation, registerLoadedModel, studyRef } from '../src/lib/registry/sync';
import { parseFoundationManifest } from '../src/lib/foundation/manifest';
import type { KVStore } from '../src/lib/workspace/profiles';
import type { ModelManifest } from '../src/types';
import type { OnnxValidation } from '../src/lib/registry/onnx-validate';
import type { ModelRecord, VolumeRecord } from '../src/lib/state/store';
import type { LoadedFoundationModel } from '../src/lib/foundation/store';

function memStore(): KVStore {
  const m = new Map<string, string>();
  return {
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

const manifest = (name: string, license = 'Apache-2.0'): ModelManifest => ({
  name,
  version: '1.0.0',
  license,
  modality: 'CT',
  spacing: [1, 1, 1],
  orientation: 'RAS',
  normalization: { type: 'none' },
  inference: { type: 'whole' },
  output: { type: 'segmentation', labels: { 1: 'organ' } },
});

const validation: OnnxValidation = {
  ok: true,
  opsets: [{ domain: '', version: 13 }],
  inputs: ['input'],
  outputs: ['output'],
  inputTensors: [],
  outputTensors: [],
  opTypes: [],
  errors: [],
  warnings: [],
};

describe('registry source tag', () => {
  it('defaults to benchmark, keeps the first source on re-registration', () => {
    const s = memStore();
    registerModel('p', { hash: 'h1', manifest: manifest('A'), validation }, s);
    expect(getEntry('p', 'h1', s)!.source).toBe('benchmark');
    registerModel('p', { hash: 'h2', manifest: manifest('B'), validation, source: 'viewer' }, s);
    registerModel('p', { hash: 'h2', manifest: manifest('B'), validation, source: 'benchmark' }, s);
    expect(getEntry('p', 'h2', s)!.source).toBe('viewer');
  });

  it('reads entries written before the tag as benchmark', () => {
    const s = memStore();
    const e = registerModel('p', { hash: 'h1', manifest: manifest('A'), validation }, s);
    const { source: _drop, ...old } = e;
    expect(entrySource(old)).toBe('benchmark');
  });
});

describe('models loaded in the viewer join the profile registry', () => {
  // A one-node ONNX ModelProto is enough for validateOnnx to run.
  const bytes = new Uint8Array([0x08, 0x07]);
  const model = (hash: string, name: string): ModelRecord =>
    ({ source: { name: `${name}.onnx`, hint: '', bytes }, bytes, hash, manifest: manifest(name) }) as unknown as ModelRecord;

  it('registers once, with source viewer, in the active profile only', () => {
    const s = memStore();
    expect(registerLoadedModel('alice', model('hx', 'Liver'), s)?.source).toBe('viewer');
    expect(registerLoadedModel('alice', model('hx', 'Liver'), s)).toBeNull();
    expect(listRegistry('alice', s).map((e) => e.name)).toEqual(['Liver']);
    expect(listRegistry('bob', s)).toEqual([]);
  });

  it('a model added in Benchmark keeps its source when later loaded in the viewer', () => {
    const s = memStore();
    registerModel('p', { hash: 'hb', manifest: manifest('Spleen'), validation }, s);
    expect(registerLoadedModel('p', model('hb', 'Spleen'), s)).toBeNull();
    expect(getEntry('p', 'hb', s)!.source).toBe('benchmark');
  });
});

describe('recommendedFoundationModels', () => {
  const list = recommendedFoundationModels();

  it('includes the small, medical and VLM picks, each manifest valid', () => {
    const ids = list.map((m) => m.id);
    for (const id of ['dinov2-small', 'rad-dino', 'biomedclip-vision', 'smolvlm-256m']) expect(ids).toContain(id);
    for (const m of list) {
      expect(parseFoundationManifest(JSON.parse(JSON.stringify(m.manifest)))).toEqual(m.manifest);
      expect(m.sizeMb).toBeGreaterThan(0);
      expect(m.manifest.source?.hfRepo).toMatch(/^[\w.-]+\/[\w.-]+$/);
    }
  });

  it('carries licence tags from the licence gating rules', () => {
    const rad = list.find((m) => m.id === 'rad-dino')!;
    expect(rad.licenseTags).toEqual(['MIT', 'research only']);
    expect(rad.licenseAttention).toEqual([]);
    const ijepa = list.find((m) => m.id === 'ijepa-vith14')!;
    expect(ijepa.licenseAttention.map((w) => w.kind)).toEqual(['non-commercial']);
    expect(ijepa.licenseTags).toContain('non-commercial');
    expect(list.find((m) => m.id === 'smolvlm-256m')!.task).toBe('vlm');
    expect(list.every((m) => m.downloadable)).toBe(true);
  });

  it('returns copies', () => {
    recommendedFoundationModels()[0]!.note = 'changed';
    expect(recommendedFoundationModels()[0]!.note).not.toBe('changed');
  });
});

describe('listModels: one list with source tags', () => {
  const rad = recommendedFoundationModels().find((m) => m.id === 'rad-dino')!;

  it('segmentation, then foundation, then recommendations not yet loaded', () => {
    const s = memStore();
    registerModel('p', { hash: 'h1', manifest: manifest('Liver', 'CC-BY-NC-4.0'), validation }, s);
    registerModel('p', { hash: 'h2', manifest: manifest('Spleen'), validation, source: 'viewer' }, s);
    registerFoundationModel('p', { hash: 'f1', manifest: rad.manifest }, s);
    const rows = listModels('p', { store: s });
    expect(rows.slice(0, 3).map((r) => [r.name, r.source, r.task])).toEqual([
      ['Spleen', 'viewer', 'segmentation'],
      ['Liver', 'benchmark', 'segmentation'],
      ['RAD-DINO', 'foundation', 'embedding'],
    ]);
    expect(rows[1]!.licenseFlags).toEqual(['non-commercial']);
    expect(rows.filter((r) => r.batchReady).map((r) => r.key)).toEqual(['h2', 'h1']);
    const rec = rows.filter((r) => r.source === 'recommended');
    expect(rec.length).toBe(recommendedFoundationModels().length - 1); // RAD-DINO is already loaded
    expect(rec.find((r) => r.name === 'I-JEPA ViT-H/14')!.licenseFlags).toEqual(['non-commercial']);
    expect(listModels('p', { store: s, includeRecommended: false })).toHaveLength(3);
    expect(listModels('other', { store: s, includeRecommended: false })).toEqual([]);
  });

  it('foundation loads are recorded once per profile', () => {
    const s = memStore();
    const loaded = { id: 'x', manifest: rad.manifest, info: { sha256: 'f'.repeat(64), hashKind: 'sha256' }, label: '' } as unknown as LoadedFoundationModel;
    expect(registerLoadedFoundation('p', loaded, s)).toBe(true);
    expect(registerLoadedFoundation('p', loaded, s)).toBe(false);
    expect(listFoundationRegistry('p', s)).toHaveLength(1);
    expect(listFoundationRegistry('q', s)).toHaveLength(0);
  });
});

describe('studyRef', () => {
  const base = { name: 'Chest CT', source: null, sourceFormat: 'dicom', studyInstanceUID: '1.2.3', seriesInstanceUID: '1.2.3.4' };
  const at = new Date('2026-01-02T03:04:05Z');
  it('keeps IDC UIDs and only the name of a local file', () => {
    expect(studyRef({ ...base, origin: 'idc' } as unknown as VolumeRecord, at)).toEqual({
      origin: 'idc',
      name: 'Chest CT',
      studyInstanceUID: '1.2.3',
      seriesInstanceUID: '1.2.3.4',
      openedAt: '2026-01-02T03:04:05.000Z',
    });
    expect(studyRef({ ...base, name: 'scan.nii.gz', origin: 'local' } as unknown as VolumeRecord, at)).toEqual({
      origin: 'local',
      name: 'scan.nii.gz',
      openedAt: '2026-01-02T03:04:05.000Z',
    });
  });
});
