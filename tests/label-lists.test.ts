/**
 * Library › Label lists (#94): several label lists per profile, one active.
 * The migration from the single active schema comes first: nothing is lost,
 * label values and retired labels included.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

vi.mock('../src/lib/ohif/instance', () => ({
  ohifBridge: { clearViewer: () => undefined, isOpening: () => false },
}));
vi.mock('../src/lib/foundation/runtime', () => ({
  startedFoundationRuntime: () => ({ unload: async () => undefined }),
}));

const { setStorageEnv, sessionKV } = await import('../src/lib/fs/storage-probe');
const { createProfile, DEFAULT_PROFILE_ID, ensureLocalDefaultProfile, profileScope } = await import('../src/lib/workspace/profiles');
const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
const { findLabel, parseLabelSchema, retireLabel } = await import('../src/lib/labels/schema');
const lists = await import('../src/lib/labels/lists');
const { createLabelSchemaStore, labelListsKey, loadLabelLists, saveLabelLists, useLabelSchemaStore } = await import('../src/lib/labels/store');
const stamp = await import('../src/lib/labels/stamp');
const { memoryKV } = await import('../src/lib/state/profile-data');
const { useBenchmarkStore } = await import('../src/lib/state/benchmarkStore');
const { startProfileSwitchReset } = await import('../src/lib/state/profile-switch');
const { deleteProfileAndData } = await import('../src/lib/state/profile-delete');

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

const [organs, brain, avm] = [EXAMPLE_LABEL_SCHEMAS[0]!, EXAMPLE_LABEL_SCHEMAS[1]!, EXAMPLE_LABEL_SCHEMAS[2]!];
const OLD_KEY = 'tamias.labelschema.active.v1';
const oldKey = (profileId: string) => profileScope(profileId).key(OLD_KEY);
const AT = '2026-12-01T10:00:00.000Z';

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

describe('migration from the single active schema', () => {
  it('makes the stored schema the first list, active, with every label and value kept', () => {
    // A schema that was edited: a retired label and a renamed one.
    const edited = parseLabelSchema({
      ...retireLabel(organs, 2),
      labels: retireLabel(organs, 2).labels.map((l) => (l.value === 1 ? { ...l, name: 'Liver parenchyma', synonyms: ['liver', 'hepar'] } : l)),
    });
    ls.setItem(oldKey('p1'), JSON.stringify(edited));

    const rec = loadLabelLists('p1');
    expect(rec.lists).toHaveLength(1);
    const [list] = rec.lists;
    expect(rec.activeId).toBe(list!.id);
    expect(list!.schema).toEqual(edited);
    // Retired labels stay in the schema (their values stay reserved) but not in the order.
    expect(list!.schema.labels.find((l) => l.value === 2)?.retired).toBe(true);
    expect(list!.order).toEqual(edited.labels.filter((l) => !l.retired).map((l) => l.value));
    // The old entry is left as it was, and the next load gives the same list.
    expect(JSON.parse(ls.getItem(oldKey('p1'))!)).toEqual(edited);
    expect(loadLabelLists('p1')).toEqual(rec);
    expect(ls.getItem(labelListsKey('p1'))).not.toBeNull();
  });

  it('gives no lists when nothing was stored, or the stored schema no longer parses', () => {
    expect(loadLabelLists('p1')).toEqual({ schema: 'tamias.labellists.v1', activeId: null, annotationId: null, lists: [] });
    ls.setItem(oldKey('p2'), '{"schema":"other"}');
    expect(loadLabelLists('p2').lists).toEqual([]);
    expect(loadLabelLists(null).lists).toEqual([]);
  });

  it('does not migrate again once the lists exist, even when all are deleted', () => {
    ls.setItem(oldKey('p1'), JSON.stringify(organs));
    const rec = loadLabelLists('p1');
    saveLabelLists('p1', lists.deleteList(rec, rec.lists[0]!.id));
    expect(loadLabelLists('p1').lists).toEqual([]);
  });

  it('drops a stored list that no longer parses and keeps the others', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    rec = lists.addList(rec, brain, { id: 'b', at: AT });
    const raw = JSON.parse(JSON.stringify(rec));
    raw.lists[0].schema.labels[0].value = 0;
    ls.setItem(labelListsKey('p1'), JSON.stringify(raw));
    const back = loadLabelLists('p1');
    expect(back.lists.map((l) => l.id)).toEqual(['b']);
    expect(back.activeId).toBeNull();
  });
});

describe('label lists', () => {
  it('adds lists with unique names; the first one added becomes active', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    expect(rec.activeId).toBe('a');
    rec = lists.addList(rec, brain, { id: 'b', at: AT });
    expect(rec.activeId).toBe('a');
    expect(() => lists.addList(rec, { ...brain, name: 'brain TUMOUR (mri)' }, { id: 'c', at: AT })).toThrow(/already/);
    expect(lists.uniqueListName(rec, brain.name)).toBe('Brain tumour (MRI) 2');
    expect(lists.renameList(rec, 'b', '  Brain  ', AT).lists[1]!.schema.name).toBe('Brain');
    expect(() => lists.renameList(rec, 'b', organs.name.toUpperCase(), AT)).toThrow(/already/);
    expect(() => lists.renameList(rec, 'b', ' ', AT)).toThrow();
  });

  it('chooses the active list and clears it when that list is deleted', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    rec = lists.addList(rec, brain, { id: 'b', at: AT });
    rec = lists.setActive(rec, 'b');
    expect(lists.activeList(rec)?.schema.name).toBe(brain.name);
    expect(lists.setActive(rec, 'missing').activeId).toBe('b');
    rec = lists.deleteList(rec, 'b');
    expect(rec.activeId).toBeNull();
    expect(lists.activeList(rec)).toBeNull();
    expect(rec.lists.map((l) => l.id)).toEqual(['a']);
  });

  it('keeps the list Segment names segments with apart from the list results are scored with', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    // The first list is both, as before.
    expect([rec.activeId, rec.annotationId]).toEqual(['a', 'a']);
    rec = lists.addList(rec, brain, { id: 'b', at: AT });
    rec = lists.setAnnotation(rec, 'b');
    expect(lists.annotationList(rec)?.id).toBe('b');
    expect(lists.activeList(rec)?.id).toBe('a');
    rec = lists.setActive(rec, null);
    expect(rec.annotationId).toBe('b');
    rec = lists.setAnnotation(rec, null);
    expect(lists.annotationList(rec)).toBeNull();
    expect(lists.setAnnotation(rec, 'missing').annotationId).toBeNull();
    rec = lists.setAnnotation(rec, 'b');
    expect(lists.deleteList(rec, 'b').annotationId).toBeNull();
    // A stored record from before the split follows its active list; an explicit none stays none.
    const { annotationId: _, ...older } = lists.setActive(rec, 'a');
    expect(lists.parseLabelLists(older)?.annotationId).toBe('a');
    expect(lists.parseLabelLists({ ...older, annotationId: null })?.annotationId).toBeNull();
    expect(lists.parseLabelLists({ ...older, annotationId: 'gone' })?.annotationId).toBeNull();
  });

  it('edits labels in place, retires instead of deleting, and keeps the order', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    rec = lists.updateListLabel(rec, 'a', 3, { name: 'Kidney, right', color: '#123456', description: 'Include the hilum.' }, AT);
    rec = lists.moveLabel(rec, 'a', 3, -1, AT);
    rec = lists.moveLabel(rec, 'a', 3, -1, AT);
    rec = lists.moveLabel(rec, 'a', 3, -1, AT);
    rec = lists.moveLabel(rec, 'a', 3, -1, AT);
    const list = rec.lists[0]!;
    expect(lists.orderedLabels(list).map((l) => l.value)).toEqual([3, 1, 2, 4, 5, 6]);
    expect(lists.orderedLabels(list)[0]).toMatchObject({ name: 'Kidney, right', color: '#123456', description: 'Include the hilum.' });

    rec = lists.retireListLabel(rec, 'a', 1, AT);
    rec = lists.addListLabel(rec, 'a', 'Gallbladder', AT);
    const after = rec.lists[0]!;
    expect(lists.orderedLabels(after).map((l) => l.value)).toEqual([3, 2, 4, 5, 6, 7]);
    expect(after.schema.labels.find((l) => l.value === 1)).toMatchObject({ name: 'Liver', retired: true });
    expect(after.schema.labels).toHaveLength(7);
    // A name already in use, or a synonym of another label, is refused.
    expect(() => lists.addListLabel(rec, 'a', 'spleen', AT)).toThrow();
  });

  it('keeps a renamed label’s old name as a synonym, so files and segments named the old way still match', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    rec = lists.updateListLabel(rec, 'a', 1, { name: 'Hepatic' }, AT);
    const liver = () => rec.lists[0]!.schema.labels.find((l) => l.value === 1)!;
    expect(liver().name).toBe('Hepatic');
    expect(liver().synonyms).toEqual(['liver mask', 'hepar', 'Liver']);
    expect(findLabel(rec.lists[0]!.schema, 'liver')?.label.value).toBe(1);
    // Saving the same name again, or a name that is already a synonym, adds nothing twice.
    rec = lists.updateListLabel(rec, 'a', 1, { name: 'Hepatic', color: '#000000' }, AT);
    expect(liver().synonyms).toEqual(['liver mask', 'hepar', 'Liver']);
    // Renaming back makes the old name the name again, and keeps the other as a synonym.
    rec = lists.updateListLabel(rec, 'a', 1, { name: 'liver' }, AT);
    expect(liver().name).toBe('liver');
    expect(liver().synonyms).toEqual(['liver mask', 'hepar', 'Hepatic']);
  });

  it('restores a retired label to where it was in the order', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    const before = rec.lists[0]!.order;
    rec = lists.retireListLabel(rec, 'a', 3, AT);
    expect(rec.lists[0]!.order).not.toContain(3);
    // Another label moved meanwhile: that move is kept.
    rec = lists.moveLabel(rec, 'a', 6, -1, AT);
    rec = lists.restoreListLabel(rec, 'a', 3, AT, before.indexOf(3));
    expect(rec.lists[0]!.order).toEqual([1, 2, 3, 4, 6, 5]);
    expect(rec.lists[0]!.schema.labels.find((l) => l.value === 3)?.retired).toBeUndefined();
  });

  it('keeps values unique and never reuses one, over random adds, retires and moves', () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let run = 0; run < 25; run++) {
      let rec = lists.addList(lists.emptyLists(), EXAMPLE_LABEL_SCHEMAS[run % 4]!, { id: 'a', at: AT });
      const everUsed = new Set(rec.lists[0]!.schema.labels.map((l) => l.value));
      for (let step = 0; step < 40; step++) {
        const list = rec.lists[0]!;
        const shown = lists.orderedLabels(list);
        const op = rand(3);
        if (op === 0) {
          const before = list.schema.labels.length;
          rec = lists.addListLabel(rec, 'a', `Label ${run}-${step}`, AT);
          const added = rec.lists[0]!.schema.labels.at(-1)!;
          expect(rec.lists[0]!.schema.labels).toHaveLength(before + 1);
          expect(everUsed.has(added.value)).toBe(false);
          everUsed.add(added.value);
        } else if (op === 1 && shown.length) {
          rec = lists.retireListLabel(rec, 'a', shown[rand(shown.length)]!.value, AT);
        } else if (shown.length) {
          rec = lists.moveLabel(rec, 'a', shown[rand(shown.length)]!.value, rand(2) ? 1 : -1, AT);
        }
        const now = rec.lists[0]!;
        const values = now.schema.labels.map((l) => l.value);
        expect(new Set(values).size).toBe(values.length);
        expect(new Set(now.order).size).toBe(now.order.length);
        expect([...now.order].sort((x, y) => x - y)).toEqual(now.schema.labels.filter((l) => !l.retired).map((l) => l.value));
        for (const v of everUsed) expect(values).toContain(v);
      }
    }
  });

  it('names and colours a new segment from the first label in the list', () => {
    let rec = lists.addList(lists.emptyLists(), brain, { id: 'a', at: AT });
    rec = lists.moveLabel(rec, 'a', 3, -1, AT);
    const list = rec.lists[0]!;
    const first = lists.orderedLabels(list)[0]!;
    expect(lists.segmentLabel(list, null)).toEqual({ label: first.name, color: first.color, value: first.value });
    const oedema = list.schema.labels.find((l) => l.value === 2)!;
    expect(lists.segmentLabel(list, 2)).toEqual({ label: oedema.name, color: oedema.color, value: 2 });
    // A retired or unknown value falls back to the first label.
    expect(lists.segmentLabel(lists.retireListLabel(rec, 'a', 2, AT).lists[0]!, 2)).toEqual({ label: first.name, color: first.color, value: first.value });
    expect(lists.segmentLabel(lists.addList(lists.emptyLists(), { ...brain, labels: [] }, { id: 'e', at: AT }).lists[0]!, null)).toBeNull();
  });
});

describe('the label chosen in Review › Segment', () => {
  it('goes back to the first label when another list is chosen', () => {
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    rec = lists.addList(rec, brain, { id: 'b', at: AT });
    const chosen = { listId: 'a', value: 3 };
    expect(lists.chosenLabelValue(rec.lists[0]!, chosen)).toBe(3);
    // Brain tumour has a value 3 too; it is not the one chosen.
    expect(lists.chosenLabelValue(rec.lists[1]!, chosen)).toBeNull();
    expect(lists.segmentLabel(rec.lists[1]!, lists.chosenLabelValue(rec.lists[1]!, chosen))?.value).toBe(lists.orderedLabels(rec.lists[1]!)[0]!.value);
    expect(lists.chosenLabelValue(null, chosen)).toBeNull();
    expect(lists.chosenLabelValue(rec.lists[0]!, null)).toBeNull();
  });
});

describe('label lists per profile', () => {
  it('keeps each profile’s lists in its own namespace', async () => {
    ensureLocalDefaultProfile(ls);
    const other = await createProfile('Reader B', undefined, ls);
    saveLabelLists(DEFAULT_PROFILE_ID, lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT }));
    saveLabelLists(other.id, lists.addList(lists.emptyLists(), brain, { id: 'b', at: AT }));
    expect(loadLabelLists(DEFAULT_PROFILE_ID).lists.map((l) => l.schema.name)).toEqual([organs.name]);
    expect(loadLabelLists(other.id).lists.map((l) => l.schema.name)).toEqual([brain.name]);
    expect(labelListsKey(other.id).endsWith(`__u_${other.id}`)).toBe(true);
  });

  it('shows the active profile’s active list as the schema, and follows a switch', async () => {
    ensureLocalDefaultProfile(ls);
    const other = await createProfile('Reader B', undefined, ls);
    let rec = lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT });
    rec = lists.addList(rec, avm, { id: 'c', at: AT });
    saveLabelLists(DEFAULT_PROFILE_ID, rec);
    useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
    const off = startProfileSwitchReset();
    try {
      const store = useLabelSchemaStore.getState;
      expect(store().schema?.name).toBe(organs.name);
      store().setActive('c');
      expect(store().schema?.name).toBe(avm.name);
      expect(loadLabelLists(DEFAULT_PROFILE_ID).activeId).toBe('c');
      useBenchmarkStore.getState().setCurrentProfile(other.id);
      expect(store().schema).toBeNull();
      expect(store().lists).toEqual([]);
      store().update((r) => lists.addList(r, brain, { id: 'b', at: AT }));
      expect(store().schema?.name).toBe(brain.name);
      expect(loadLabelLists(other.id).lists.map((l) => l.id)).toEqual(['b']);
      useBenchmarkStore.getState().setCurrentProfile(DEFAULT_PROFILE_ID);
      expect(store().schema?.name).toBe(avm.name);
    } finally {
      off();
    }
  });

  it('removes a deleted profile’s lists and its old schema entry, and keeps the others', async () => {
    ensureLocalDefaultProfile(ls);
    const other = await createProfile('Reader B', undefined, ls);
    ls.setItem(oldKey(other.id), JSON.stringify(brain));
    loadLabelLists(other.id);
    saveLabelLists(DEFAULT_PROFILE_ID, lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT }));
    await deleteProfileAndData(other.id, {
      data: memoryKV(),
      listCachedModels: async () => [],
      deleteModelBytes: async () => undefined,
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });
    expect(sessionKV().keys().filter((k) => k.includes(other.id))).toEqual([]);
    expect(loadLabelLists(other.id).lists).toEqual([]);
    expect(loadLabelLists(DEFAULT_PROFILE_ID).lists.map((l) => l.schema.name)).toEqual([organs.name]);
  });
});

describe('label lists in two tabs', () => {
  it('reads the stored lists before each change, so labels added in two tabs both survive with their own values', () => {
    saveLabelLists('p1', lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT }));
    const one = createLabelSchemaStore({ target: null });
    const two = createLabelSchemaStore({ target: null });
    one.getState().showProfile('p1');
    two.getState().showProfile('p1');
    one.getState().update((r) => lists.addListLabel(r, 'a', 'Gallbladder', AT));
    two.getState().update((r) => lists.addListLabel(r, 'a', 'Adrenal', AT));
    const labels = loadLabelLists('p1').lists[0]!.schema.labels;
    const gall = labels.find((l) => l.name === 'Gallbladder');
    const adrenal = labels.find((l) => l.name === 'Adrenal');
    expect(gall).toBeDefined();
    expect(adrenal).toBeDefined();
    expect(gall!.value).not.toBe(adrenal!.value);
    expect(two.getState().record).toEqual(loadLabelLists('p1'));
  });

  it('shows a change made in another tab when the browser reports it', () => {
    const target = new EventTarget();
    saveLabelLists('p1', lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT }));
    const store = createLabelSchemaStore({ target });
    store.getState().showProfile('p1');
    const rec = lists.addList(loadLabelLists('p1'), brain, { id: 'b', at: AT });
    saveLabelLists('p1', lists.setActive(rec, 'b'));
    target.dispatchEvent(Object.assign(new Event('storage'), { key: 'something else' }));
    expect(store.getState().schema?.name).toBe(organs.name);
    target.dispatchEvent(Object.assign(new Event('storage'), { key: labelListsKey('p1') }));
    expect(store.getState().schema?.name).toBe(brain.name);
    expect(store.getState().lists).toHaveLength(2);
  });
});

describe('the label list a result was scored with', () => {
  const list = () => lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT }).lists[0]!;
  const rec = (labelList?: { labelListId: string | null; labelSchemaHash?: string }) =>
    ({ id: crypto.randomUUID(), ...(labelList ?? {}) }) as unknown as BenchmarkRecord;

  it('hashes values, names, synonyms and retired labels, and nothing else', () => {
    const base = stamp.labelListStamp(list());
    expect(base.labelListId).toBe('a');
    expect(base.labelSchemaHash).toMatch(/^[0-9a-f]{8}$/);
    expect(stamp.labelListStamp(null)).toEqual({ labelListId: null });
    const with_ = (fn: (r: ReturnType<typeof lists.emptyLists>) => ReturnType<typeof lists.emptyLists>) =>
      stamp.labelListStamp(fn(lists.addList(lists.emptyLists(), organs, { id: 'a', at: AT })).lists[0]!).labelSchemaHash;
    // Colour, guideline, order and the list's name do not change how labels are matched.
    expect(with_((r) => lists.updateListLabel(r, 'a', 1, { color: '#000000', description: 'x' }, AT))).toBe(base.labelSchemaHash);
    expect(with_((r) => lists.moveLabel(r, 'a', 2, -1, AT))).toBe(base.labelSchemaHash);
    expect(with_((r) => lists.renameList(r, 'a', 'Organs', AT))).toBe(base.labelSchemaHash);
    // Names, synonyms, retiring and new values do.
    const changed = [
      with_((r) => lists.updateListLabel(r, 'a', 1, { name: 'Hepatic' }, AT)),
      with_((r) => lists.updateListLabel(r, 'a', 1, { synonyms: ['hepar'] }, AT)),
      with_((r) => lists.retireListLabel(r, 'a', 1, AT)),
      with_((r) => lists.addListLabel(r, 'a', 'Gallbladder', AT)),
    ];
    for (const h of changed) expect(h).not.toBe(base.labelSchemaHash);
    expect(new Set(changed).size).toBe(changed.length);
  });

  it('notes results scored under another list, or under several, and not older results alone', () => {
    const now = stamp.labelListStamp(list());
    const same = rec(now);
    const other = rec({ labelListId: 'b', labelSchemaHash: 'deadbeef' });
    const edited = rec({ labelListId: 'a', labelSchemaHash: '00000000' });
    const none = rec({ labelListId: null });
    const older = rec();
    expect(stamp.scoredUnderOtherList([same, same, older], now)).toBe(false);
    expect(stamp.scoredUnderOtherList([older, older], now)).toBe(false);
    expect(stamp.scoredUnderOtherList([older], stamp.labelListStamp(null))).toBe(false);
    expect(stamp.scoredUnderOtherList([], now)).toBe(false);
    expect(stamp.scoredUnderOtherList([same, other], now)).toBe(true);
    expect(stamp.scoredUnderOtherList([same, edited], now)).toBe(true);
    expect(stamp.scoredUnderOtherList([same, none], now)).toBe(true);
    // All under one list, but not the one in use now.
    expect(stamp.scoredUnderOtherList([other, other, older], now)).toBe(true);
    expect(stamp.scoredUnderOtherList([none, older], stamp.labelListStamp(null))).toBe(false);
    expect(stamp.scoredUnderOtherList([same], stamp.labelListStamp(null))).toBe(true);
  });
});
