/**
 * The active label schema and the reader range belong to a profile: kept in
 * the profile's namespace, shown on a profile switch, and removed with the
 * profile. Reader names that reach a record are pseudonymous or typed, never
 * file names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/ohif/instance', () => ({
  ohifBridge: { clearViewer: () => undefined, isOpening: () => false },
}));
vi.mock('../src/lib/foundation/runtime', () => ({
  startedFoundationRuntime: () => ({ unload: async () => undefined }),
}));

const { setStorageEnv } = await import('../src/lib/fs/storage-probe');
const { createProfile, DEFAULT_PROFILE_ID, ensureLocalDefaultProfile } = await import('../src/lib/workspace/profiles');
const { labelListsKey, loadLabelLists, saveLabelLists, useLabelSchemaStore } = await import('../src/lib/labels/store');
const { activeList, addList, emptyLists } = await import('../src/lib/labels/lists');
const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
const { loadReaderCases, memoryKV, saveReaderCases } = await import('../src/lib/state/profile-data');
const { useBenchmarkStore } = await import('../src/lib/state/benchmarkStore');
const { startProfileSwitchReset } = await import('../src/lib/state/profile-switch');
const { deleteProfileAndData } = await import('../src/lib/state/profile-delete');
const { readerLabels } = await import('../src/lib/agreement/reader-names');
const { buildConsensus } = await import('../src/lib/consensus/fusion');
const { consensusRecord, maskSha256 } = await import('../src/lib/consensus/record');
const { readerBand } = await import('../src/lib/agreement/reader-band');
import type { ReaderCaseAgreement } from '../src/lib/agreement/reader-band';

function fakeLocalStorage() {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

const [organs, brain] = [EXAMPLE_LABEL_SCHEMAS[0]!, EXAMPLE_LABEL_SCHEMAS[1]!];
type Schema = (typeof EXAMPLE_LABEL_SCHEMAS)[number];
/** A profile's label lists: one list, active, or none. */
const saveLabelSchema = (profileId: string, schema: Schema | null) =>
  saveLabelLists(profileId, schema ? addList(emptyLists(), schema, { id: 'l1', at: '2026-12-01T00:00:00.000Z' }) : emptyLists());
const loadLabelSchema = (profileId: string | null) => activeList(loadLabelLists(profileId))?.schema ?? null;
const caseA: ReaderCaseAgreement = { caseId: 'case-00000000000000a1', readers: ['Reader 1', 'Reader 2'], pairDice: [{ a: 'Reader 1', b: 'Reader 2', value: 0.8 }] };
const caseB: ReaderCaseAgreement = { caseId: 'case-00000000000000b2', readers: ['Reader 1', 'Reader 2'], pairDice: [{ a: 'Reader 1', b: 'Reader 2', value: 0.7 }] };

let ls: ReturnType<typeof fakeLocalStorage>;
beforeEach(() => {
  ls = fakeLocalStorage();
  setStorageEnv({ localStorage: ls });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  setStorageEnv(null);
  vi.restoreAllMocks();
});

describe('label schema per profile', () => {
  it('keeps one schema per profile, in the profile namespace', async () => {
    ensureLocalDefaultProfile(ls);
    const other = await createProfile('Reader B', undefined, ls);
    saveLabelSchema(DEFAULT_PROFILE_ID, organs);
    saveLabelSchema(other.id, brain);
    expect(loadLabelSchema(DEFAULT_PROFILE_ID)?.name).toBe(organs.name);
    expect(loadLabelSchema(other.id)?.name).toBe(brain.name);
    expect(labelListsKey(other.id).endsWith(`__u_${other.id}`)).toBe(true);
    saveLabelSchema(other.id, null);
    expect(loadLabelSchema(other.id)).toBeNull();
    expect(loadLabelSchema(DEFAULT_PROFILE_ID)?.name).toBe(organs.name);
    expect(loadLabelSchema(null)).toBeNull();
  });

  it('shows the active profile’s schema and follows a switch; edits go to the shown profile', async () => {
    ensureLocalDefaultProfile(ls);
    const other = await createProfile('Reader B', undefined, ls);
    saveLabelSchema(DEFAULT_PROFILE_ID, organs);
    useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
    const off = startProfileSwitchReset();
    try {
      expect(useLabelSchemaStore.getState().schema?.name).toBe(organs.name);
      useBenchmarkStore.getState().setCurrentProfile(other.id);
      expect(useLabelSchemaStore.getState().schema).toBeNull();
      useLabelSchemaStore.getState().update((r) => addList(r, brain, { id: 'l2', at: '2026-12-01T00:00:00.000Z' }));
      expect(loadLabelSchema(other.id)?.name).toBe(brain.name);
      expect(loadLabelSchema(DEFAULT_PROFILE_ID)?.name).toBe(organs.name);
      useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
      expect(useLabelSchemaStore.getState().schema?.name).toBe(organs.name);
    } finally {
      off();
    }
  });
});

describe('reader range per profile', () => {
  it('saves and loads each profile’s reader cases, dropping malformed entries', async () => {
    const data = memoryKV();
    await saveReaderCases('p1', [caseA, caseB], data);
    await saveReaderCases('p2', [caseA], data);
    expect(await loadReaderCases('p1', data)).toEqual([caseA, caseB]);
    expect(await loadReaderCases('p2', data)).toEqual([caseA]);
    expect(readerBand(await loadReaderCases('p1', data))!.pairMeans[0]!.cases).toBe(2);
    await data.set(data.keys().find((k) => k.endsWith('__u_p2'))!, [caseA, { caseId: 3 }, null]);
    expect(await loadReaderCases('p2', data)).toEqual([caseA]);
    await saveReaderCases('p2', [], data);
    expect(await loadReaderCases('p2', data)).toEqual([]);
    expect(data.keys().some((k) => k.endsWith('__u_p2'))).toBe(false);
  });

  it('never writes or reads a case keyed on a file name', async () => {
    const data = memoryKV();
    const named: ReaderCaseAgreement = { ...caseA, caseId: 'MRN123456_DOE.nii.gz' };
    await saveReaderCases('p1', [named, caseB], data);
    const stored = JSON.stringify(await Promise.all(data.keys().map((k) => data.get(k))));
    expect(stored).not.toContain('MRN123456');
    expect(await loadReaderCases('p1', data)).toEqual([caseB]);
    await data.set(data.keys()[0]!, [named, caseB]);
    expect(await loadReaderCases('p1', data)).toEqual([caseB]);
  });

  it('is emptied on a profile switch, before the next profile’s range is read', () => {
    useBenchmarkStore.setState({ currentProfileId: 'p1', readerCases: [caseA] });
    useBenchmarkStore.getState().setCurrentProfile('p2');
    expect(useBenchmarkStore.getState().readerCases).toEqual([]);
  });
});

describe('deleting a profile', () => {
  it('removes its label schema and reader range and keeps the other profile’s', async () => {
    ensureLocalDefaultProfile(ls);
    const other = await createProfile('Reader B', undefined, ls);
    const data = memoryKV();
    saveLabelSchema(DEFAULT_PROFILE_ID, organs);
    saveLabelSchema(other.id, brain);
    await saveReaderCases(DEFAULT_PROFILE_ID, [caseA], data);
    await saveReaderCases(other.id, [caseB], data);

    await deleteProfileAndData(other.id, {
      data,
      listCachedModels: async () => [],
      deleteModelBytes: async () => undefined,
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });

    expect(loadLabelSchema(other.id)).toBeNull();
    expect(await loadReaderCases(other.id, data)).toEqual([]);
    expect([...ls.map.keys(), ...data.keys()].filter((k) => k.includes(other.id))).toEqual([]);
    expect(loadLabelSchema(DEFAULT_PROFILE_ID)?.name).toBe(organs.name);
    expect(await loadReaderCases(DEFAULT_PROFILE_ID, data)).toEqual([caseA]);
  });
});

describe('reader names', () => {
  it('are "Reader n" unless a name was typed, and always distinct', () => {
    expect(readerLabels([undefined, '', '  '])).toEqual(['Reader 1', 'Reader 2', 'Reader 3']);
    expect(readerLabels(['Dr A', undefined, 'Dr A'])).toEqual(['Dr A', 'Reader 2', 'Dr A (2)']);
    expect(readerLabels(['Reader 2', undefined])).toEqual(['Reader 2', 'Reader 2 (2)']);
  });

  it('keep file names out of the consensus record: masks are known by their SHA-256', async () => {
    const files = ['MRN123456_reader_smith.nii.gz', 'MRN123456_reader_jones.nii.gz', 'case-7_seg_lee.nrrd'];
    const masks = [
      Uint8Array.from([0, 1, 1, 0, 2, 2]),
      Uint8Array.from([0, 1, 1, 1, 2, 0]),
      Uint8Array.from([0, 1, 0, 0, 2, 2]),
    ];
    const names = readerLabels(files.map(() => undefined));
    const inputs = masks.map((mask, i) => ({ reader: names[i]!, mask }));
    const record = await consensusRecord(inputs, buildConsensus(inputs, 'staple'), { dims: [6, 1, 1], spacing: [1, 1, 1] });
    const json = JSON.stringify(record);
    for (const f of files) {
      expect(json).not.toContain(f);
      expect(json).not.toContain(f.replace(/\..*$/, ''));
    }
    expect(json).not.toMatch(/MRN|smith|jones|lee/i);
    expect(record.readers).toEqual(await Promise.all(masks.map(async (m, i) => ({ reader: `Reader ${i + 1}`, sha256: await maskSha256(m) }))));
  });
});
