/**
 * Label mapping for a model run (#128): which of the model's labels fill
 * which labels of the reader's list. The suggestion rules, the mask it
 * produces, the saved mapping per model and list, and what happens when the
 * list or the model changed since it was saved.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { LabelList } from '../src/lib/labels/lists';
import type { MappingRow } from '../src/lib/labels/mapping';

vi.mock('../src/lib/ohif/instance', () => ({
  ohifBridge: { clearViewer: () => undefined, isOpening: () => false },
}));
vi.mock('../src/lib/foundation/runtime', () => ({
  startedFoundationRuntime: () => ({ unload: async () => undefined }),
}));

const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
const { parseLabelSchema, schemaSegments } = await import('../src/lib/labels/schema');
const lists = await import('../src/lib/labels/lists');
const { clearProfileData, memoryKV } = await import('../src/lib/state/profile-data');
const { deleteProfileAndData } = await import('../src/lib/state/profile-delete');
const { profileScope } = await import('../src/lib/workspace/profiles');
const {
  applyMapping,
  browseChoice,
  commitChoice,
  draftMapping,
  forgetMapping,
  leftOutText,
  loadMapping,
  mappingApplies,
  mappingStatus,
  matchCaption,
  matchModelLabel,
  matchedText,
  modelLabelName,
  modelLabelsOf,
  movedText,
  namedRows,
  saveMapping,
  setRowLabels,
  suggestMapping,
  unusedModelLabels,
} = await import('../src/lib/labels/mapping');

const AT = '2026-12-13T09:00:00.000Z';
const organs = EXAMPLE_LABEL_SCHEMAS[0]!;

/** A label list from a schema (the list `addList` makes). */
function listOf(schema: unknown, id = 'll-000000000001'): LabelList {
  const rec = lists.addList(lists.emptyLists(), parseLabelSchema(schema), { id, at: AT });
  return rec.lists[0]!;
}

const organList = listOf(organs);
const plain = (names: string[]) =>
  listOf({
    schema: 'tamias.labelschema.v1',
    name: 'Test list',
    labels: names.map((name, i) => ({ value: i + 1, name, color: '#0072b2' })),
  });

const row = (rows: readonly MappingRow[], to: number) => rows.find((r) => r.to === to)!;

describe('suggestMapping', () => {
  it('matches by exact name, whatever the case, underscores or accents', () => {
    const s = suggestMapping({ 0: 'background', 1: 'LIVER', 2: 'spleen' }, organList);
    expect(row(s.rows, 1)).toMatchObject({ from: [1], how: 'name' });
    expect(row(s.rows, 2)).toMatchObject({ from: [2], how: 'name' });
    expect(matchModelLabel(plain(['Hépatic vein']).schema, 'hepatic_vein')?.how).toBe('name');
  });

  it('matches by a synonym of the list label', () => {
    const s = suggestMapping({ 1: 'hepar', 2: 'liver vessels' }, organList);
    expect(row(s.rows, 1)).toMatchObject({ from: [1], how: 'synonym' });
    expect(row(s.rows, 6)).toMatchObject({ from: [2], how: 'synonym' });
  });

  it('pairs left and right whatever the word order or abbreviation', () => {
    const list = plain(['Left kidney', 'Right kidney', 'Left adrenal gland']);
    const s = suggestMapping({ 1: 'kidney_left', 2: 'Kidney (R)', 3: 'adrenal_gland_lt', 4: 'rt_lung' }, list);
    expect(row(s.rows, 1)).toMatchObject({ from: [1], how: 'side' });
    expect(row(s.rows, 2)).toMatchObject({ from: [2], how: 'side' });
    expect(row(s.rows, 3)).toMatchObject({ from: [3], how: 'side' });
    expect(s.unused).toEqual([4]);
    // The side has to agree: a left label never fills a right one.
    expect(matchModelLabel(plain(['Right kidney']).schema, 'kidney_left')).toBeNull();
    // A lone letter inside a name is not a side.
    expect(matchModelLabel(plain(['Left kidney']).schema, 'kidney l 2')).toBeNull();
  });

  it('puts the left and the right model label into one list label that names no side', () => {
    const s = suggestMapping({ 1: 'kidney_left', 2: 'kidney_right', 3: 'lung_left' }, plain(['Kidneys', 'Lung']));
    expect(row(s.rows, 1)).toMatchObject({ from: [1, 2], how: 'side' });
    expect(row(s.rows, 2)).toMatchObject({ from: [3], how: 'side' });
    // A list that names the sides keeps them apart.
    const sided = suggestMapping({ 1: 'kidney_left', 2: 'kidney_right' }, plain(['Left kidney', 'Right kidney', 'Kidney']));
    expect(sided.rows.map((r) => r.from)).toEqual([[1], [2], []]);
  });

  it('handles simple plurals in either direction', () => {
    const list = plain(['Hepatic vessels', 'Kidney', 'Vertebra', 'Artery']);
    const s = suggestMapping({ 1: 'hepatic_vessel', 2: 'kidneys', 3: 'vertebrae', 4: 'arteries' }, list);
    expect(s.rows.map((r) => [r.from, r.how])).toEqual([
      [[1], 'plural'],
      [[2], 'plural'],
      [[3], 'plural'],
      [[4], 'plural'],
    ]);
    // Words that only end in s are not cut short into each other.
    expect(matchModelLabel(plain(['Pelvis']).schema, 'pelvi')).toBeNull();
    expect(matchModelLabel(plain(['Plexus']).schema, 'plexu')).toBeNull();
  });

  it('leaves a list label without a model label unmatched, and lists the model labels nobody uses', () => {
    const s = suggestMapping({ 0: 'background', 1: 'liver', 2: 'bone', 3: 'aorta' }, organList);
    expect(s.matched).toBe(1);
    expect(s.total).toBe(6);
    expect(s.rows.filter((r) => r.how === null).map((r) => r.to)).toEqual([2, 3, 4, 5, 6]);
    expect(s.rows.every((r) => r.how !== null || r.from.length === 0)).toBe(true);
    expect(s.unused).toEqual([2, 3]);
    expect(matchedText(s)).toBe('1 of 6 matched automatically');
  });

  it('gives one row per active label, in the order of the list, and never uses the background or a retired label', () => {
    let rec = lists.addList(lists.emptyLists(), parseLabelSchema(organs), { id: 'll-1', at: AT });
    rec = lists.moveLabel(rec, 'll-1', 2, -1, AT); // Spleen first
    rec = lists.retireListLabel(rec, 'll-1', 5, AT); // Pancreas retired
    const s = suggestMapping({ 0: 'liver', 1: 'liver', 2: 'pancreas' }, rec.lists[0]!);
    expect(s.rows.map((r) => r.to)).toEqual([2, 1, 3, 4, 6]);
    expect(row(s.rows, 1).from).toEqual([1]);
    expect(s.unused).toEqual([2]);
    expect(modelLabelsOf({ 0: 'background', 2: 'b', 1: 'a' })).toEqual([
      { value: 1, name: 'a' },
      { value: 2, name: 'b' },
    ]);
  });

  it('is asked for only with a label list and a model of two or more labels', () => {
    expect(mappingApplies({ 0: 'background', 1: 'a', 2: 'b' }, organList)).toBe(true);
    expect(mappingApplies({ 0: 'background', 1: 'a', 2: 'b' }, null)).toBe(false);
    expect(mappingApplies({ 0: 'background', 1: 'bright_voxels' }, organList)).toBe(false);
    expect(mappingApplies({ 0: 'background', 1: 'a', 2: 'b' }, listOf({ schema: 'tamias.labelschema.v1', name: 'Empty', labels: [] }))).toBe(false);
  });
});

describe('applyMapping', () => {
  //                       0  1  2  3  4  5  6  7  8  9
  const mask = Uint8Array.of(0, 1, 1, 2, 3, 3, 3, 4, 0, 2);
  const names = { 0: 'background', 1: 'liver', 2: 'spleen', 3: 'bone', 4: 'aorta' };
  const count = (a: ArrayLike<number>, v: number) => Array.from(a).filter((x) => x === v).length;

  it('two model labels chosen for one list label give one segment with the union of their voxels', () => {
    const rows: MappingRow[] = [
      { to: 1, from: [1, 3] },
      { to: 2, from: [2] },
    ];
    const out = applyMapping(mask, rows, organList, names);
    expect(count(out.labels, 1)).toBe(count(mask, 1) + count(mask, 3));
    expect(count(out.labels, 1)).toBe(5);
    expect(out.segments.filter((s) => s.index === 1)).toHaveLength(1);
    expect(out.segments.map((s) => s.label)).toEqual(['Liver', 'Spleen']);
    expect(Array.from(out.labels)).toEqual([0, 1, 1, 2, 1, 1, 1, 0, 0, 2]);
  });

  it('a row left empty gives no segment, and model labels nobody uses are absent from the output', () => {
    const rows: MappingRow[] = [
      { to: 1, from: [1] },
      { to: 2, from: [] },
      { to: 5, from: [] },
    ];
    const out = applyMapping(mask, rows, organList, names);
    expect(out.segments.map((s) => s.label)).toEqual(['Liver']);
    expect(new Set(out.labels)).toEqual(new Set([0, 1]));
    expect(out.leftOut).toEqual([
      { value: 2, name: 'spleen', voxels: 2 },
      { value: 3, name: 'bone', voxels: 3 },
      { value: 4, name: 'aorta', voxels: 1 },
    ]);
    expect(leftOutText(out.leftOut)).toBe('Left out, as mapped: spleen, bone, aorta.');
    expect(leftOutText([])).toBe('');
  });

  it("segments carry the list's names, values, colours and the label they came from", () => {
    const out = applyMapping(mask, [{ to: 6, from: [4] }, { to: 3, from: [2] }], organList, names);
    expect(out.segments).toEqual([
      { index: 3, label: 'Right kidney', color: '#009e73', labelListId: organList.id, labelValue: 3 },
      { index: 6, label: 'Hepatic vessels', color: organs.labels[5]!.color, labelListId: organList.id, labelValue: 6 },
    ]);
    expect(count(out.labels, 6)).toBe(1);
    expect(count(out.labels, 3)).toBe(2);
  });

  it('gives what schemaSegments gives today when every label matches by name', () => {
    const exact = { 0: 'background', 1: 'spleen', 2: 'liver', 3: 'pancreas', 4: 'left kidney' };
    const s = suggestMapping(exact, organList);
    const out = applyMapping(mask, s.rows, organList, exact);
    const today = schemaSegments(mask, exact, organList.schema, {});
    expect(Array.from(out.labels)).toEqual(Array.from(today.labels));
    expect(out.segments.map(({ index, label, color }) => ({ index, label, color }))).toEqual(today.segments);
    expect(out.leftOut).toEqual([]);
  });

  it('a value the model does not name, or a row for a label no longer in the list, is left out and reported', () => {
    const retired = lists.retireListLabel(lists.addList(lists.emptyLists(), parseLabelSchema(organs), { id: 'll-1', at: AT }), 'll-1', 2, AT).lists[0]!;
    const out = applyMapping(Uint8Array.of(1, 2, 9), [{ to: 1, from: [1] }, { to: 2, from: [2] }], retired, { 1: 'liver', 2: 'spleen' });
    expect(Array.from(out.labels)).toEqual([1, 0, 0]);
    expect(out.leftOut).toEqual([
      { value: 2, name: 'spleen', voxels: 1 },
      { value: 9, name: 'Label 9', voxels: 1 },
    ]);
  });
});

describe('editing the rows', () => {
  const rows: MappingRow[] = [
    { to: 1, from: [1] },
    { to: 2, from: [2] },
    { to: 3, from: [] },
  ];

  it('a model label fills one list label: choosing it for another takes it from the first', () => {
    expect(setRowLabels(rows, 3, [2])).toEqual([
      { to: 1, from: [1] },
      { to: 2, from: [] },
      { to: 3, from: [2] },
    ]);
  });

  it('merges several model labels into one row, without repeats, and empties a row', () => {
    expect(row(setRowLabels(rows, 1, [1, 2, 2, 4]), 1).from).toEqual([1, 2, 4]);
    expect(row(setRowLabels(rows, 1, [1, 2]), 2).from).toEqual([]);
    expect(row(setRowLabels(rows, 1, []), 1).from).toEqual([]);
  });

  it('lists the model labels no row uses', () => {
    expect(unusedModelLabels({ 0: 'bg', 1: 'a', 2: 'b', 3: 'c' }, rows)).toEqual([{ value: 3, name: 'c' }]);
  });
});

describe('the saved mapping', () => {
  const model = { 0: 'background', 1: 'liver', 2: 'spleen', 3: 'bone' };
  const rows: MappingRow[] = [
    { to: 1, from: [1, 3] },
    { to: 2, from: [] },
  ];

  it('is kept per model and per label list, and read back as saved', async () => {
    const kv = memoryKV();
    expect(await loadMapping('p1', 'model-a', 'll-1', kv)).toBeNull();
    await saveMapping('p1', 'model-a', 'll-1', { rows, model }, kv, AT);
    await saveMapping('p1', 'model-b', 'll-1', { rows: [{ to: 1, from: [2] }], model }, kv, AT);
    await saveMapping('p1', 'model-a', 'll-2', { rows: [{ to: 1, from: [] }], model }, kv, AT);
    expect(await loadMapping('p1', 'model-a', 'll-1', kv)).toEqual({ rows, model: { 1: 'liver', 2: 'spleen', 3: 'bone' }, savedAt: AT });
    expect((await loadMapping('p1', 'model-b', 'll-1', kv))!.rows).toEqual([{ to: 1, from: [2] }]);
    expect((await loadMapping('p1', 'model-a', 'll-2', kv))!.rows).toEqual([{ to: 1, from: [] }]);
    // Saving again replaces it.
    await saveMapping('p1', 'model-a', 'll-1', { rows: [{ to: 1, from: [1] }], model }, kv, AT);
    expect((await loadMapping('p1', 'model-a', 'll-1', kv))!.rows).toEqual([{ to: 1, from: [1] }]);
    await forgetMapping('p1', 'model-a', 'll-1', kv);
    expect(await loadMapping('p1', 'model-a', 'll-1', kv)).toBeNull();
    expect(await loadMapping('p1', 'model-b', 'll-1', kv)).not.toBeNull();
  });

  it('belongs to one profile and goes when the profile is deleted', async () => {
    const kv = memoryKV();
    await saveMapping('p1', 'model-a', 'll-1', { rows, model }, kv, AT);
    await saveMapping('p2', 'model-a', 'll-1', { rows, model }, kv, AT);
    expect(kv.keys().every((k) => k.endsWith(profileScope('p1').key('')) || k.endsWith(profileScope('p2').key('')))).toBe(true);
    await clearProfileData('p1', kv);
    expect(await loadMapping('p1', 'model-a', 'll-1', kv)).toBeNull();
    expect(await loadMapping('p2', 'model-a', 'll-1', kv)).not.toBeNull();
    const local = new Map<string, string>();
    await deleteProfileAndData('p2', {
      kv: { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => void local.set(k, v), removeItem: (k) => void local.delete(k), keys: () => [...local.keys()], persists: () => true },
      data: kv,
      listCachedModels: async () => [],
      deleteModelBytes: async () => undefined,
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });
    expect(await loadMapping('p2', 'model-a', 'll-1', kv)).toBeNull();
    expect(kv.size).toBe(0);
  });

  it('a stored value that is not a mapping is read as none', async () => {
    const kv = memoryKV();
    await kv.set(profileScope('p1').key('tamias.data.labelMappings.v1'), { schema: 'tamias.labelmappings.v1', entries: { 'model-a|ll-1': { rows: 'x' } } });
    expect(await loadMapping('p1', 'model-a', 'll-1', kv)).toBeNull();
    await kv.set(profileScope('p1').key('tamias.data.labelMappings.v1'), 'nonsense');
    expect(await loadMapping('p1', 'model-a', 'll-1', kv)).toBeNull();
    // And saving over it works.
    await saveMapping('p1', 'model-a', 'll-1', { rows, model }, kv, AT);
    expect(await loadMapping('p1', 'model-a', 'll-1', kv)).not.toBeNull();
  });
});

describe('draftMapping: what the sheet opens with', () => {
  const model = { 0: 'background', 1: 'liver', 2: 'spleen', 3: 'kidneys', 4: 'bone' };
  const fresh = () => lists.addList(lists.emptyLists(), parseLabelSchema(organs), { id: 'll-1', at: AT });
  /** A mapping as the sheet saves it: each row with the names of its list label and model labels then. */
  const savedFor = (rows: MappingRow[], m: Record<number, string>, list: LabelList = fresh().lists[0]!) => ({
    rows: namedRows(rows, m, list),
    model: Object.fromEntries(modelLabelsOf(m).map((l) => [l.value, l.name])),
    savedAt: AT,
  });
  const six = (fill: Record<number, number[]>): MappingRow[] => [1, 2, 3, 4, 5, 6].map((to) => ({ to, from: fill[to] ?? [] }));

  it('without a saved mapping: the suggestion, with the unmatched rows first', () => {
    const d = draftMapping(model, fresh().lists[0]!, null);
    expect(d.saved).toBe(false);
    expect(d.stale).toBe(false);
    expect(d.rows.map((r) => [r.to, r.noMatch])).toEqual([
      [3, true],
      [4, true],
      [5, true],
      [6, true],
      [1, false],
      [2, false],
    ]);
    expect(matchedText(d)).toBe('2 of 6 matched automatically');
    expect(mappingStatus(d)).toBe('not saved');
  });

  it('with a saved mapping: the saved rows, in the order of the list, and nothing to ask', () => {
    const saved = savedFor(six({ 1: [1, 4], 3: [3] }), model);
    const d = draftMapping(model, fresh().lists[0]!, saved);
    expect(d.saved).toBe(true);
    expect(d.stale).toBe(false);
    expect(d.rows.map((r) => [r.to, r.from])).toEqual([
      [1, [1, 4]],
      [2, []],
      [3, [3]],
      [4, []],
      [5, []],
      [6, []],
    ]);
    // A row the reader left empty is their choice, not a missing match.
    expect(d.rows.every((r) => !r.noMatch && !r.mark)).toBe(true);
    expect(mappingStatus(d)).toBe('saved');
  });

  it('is out of date when a label it fills was retired: its model labels are listed, not dropped', () => {
    const saved = savedFor(six({ 1: [1], 2: [2], 3: [3] }), model);
    const rec = lists.retireListLabel(fresh(), 'll-1', 3, AT);
    const d = draftMapping(model, rec.lists[0]!, saved);
    expect(d.stale).toBe(true);
    expect(mappingStatus(d)).toBe('out of date');
    expect(d.rows.map((r) => r.to)).toEqual([1, 2, 4, 5, 6]);
    expect(d.orphans).toEqual([{ value: 3, was: 'Right kidney' }]);
    // The other rows are as saved.
    expect(row(d.rows, 1).from).toEqual([1]);
  });

  it('is out of date when the list has a new label and a model label is free to fill it; the new row is marked', () => {
    const saved = savedFor(six({ 1: [1], 2: [2] }), model);
    const rec = lists.addListLabel(fresh(), 'll-1', 'Bone', AT);
    const d = draftMapping(model, rec.lists[0]!, saved);
    expect(d.stale).toBe(true);
    // Marked rows come first.
    expect(d.rows[0]).toMatchObject({ to: 7, from: [4], mark: 'new', how: 'name' });
    expect(row(d.rows, 1)).toMatchObject({ from: [1] });
    expect(row(d.rows, 1).mark).toBeUndefined();
  });

  it('stays as saved when a new list label has no free model label to take', () => {
    const two = { 0: 'background', 1: 'liver', 2: 'spleen' };
    const saved = savedFor(six({ 1: [1], 2: [2] }), two);
    const rec = lists.addListLabel(fresh(), 'll-1', 'Bone', AT);
    const d = draftMapping(two, rec.lists[0]!, saved);
    expect(d.stale).toBe(false);
    expect(row(d.rows, 7)).toMatchObject({ from: [], noMatch: false });
  });

  it('a list label renamed in place makes it out of date: the row is marked and says what it was (M2)', () => {
    const two = { 0: 'background', 1: 'liver', 2: 'spleen' };
    const saved = savedFor(six({ 1: [1], 2: [2] }), two);
    const renamed = lists.updateListLabel(fresh(), 'll-1', 1, { name: 'Kidney' }, AT);
    const d = draftMapping(two, renamed.lists[0]!, saved);
    expect(d.stale).toBe(true);
    expect(mappingStatus(d)).toBe('out of date');
    // Shown first, marked, with the name it had; the reader sees it before it is applied.
    expect(d.rows[0]).toMatchObject({ to: 1, from: [1], mark: 'renamed', was: 'Liver' });
    expect(row(d.rows, 2).mark).toBeUndefined();
  });

  it('follows model label names, not numbers: labels reordered in the model fill the same list labels (H1)', () => {
    // The test model's labels (examples/label-mapping/vessel_bands.json), then the same names in another order.
    const avm = listOf(EXAMPLE_LABEL_SCHEMAS.find((s) => s.name === 'Brain AVM (CT angiography)')!);
    const before = { 0: 'background', 1: 'small_vessels', 2: 'veins', 3: 'arteries', 4: 'nidus', 5: 'bleed' };
    const vessels = avm.schema.labels.find((l) => l.name === 'Vessels')!.value;
    const nidus = avm.schema.labels.find((l) => l.name === 'AVM nidus')!.value;
    const haem = avm.schema.labels.find((l) => l.name === 'Haemorrhage')!.value;
    const saved = savedFor(
      [
        { to: vessels, from: [3, 2] },
        { to: nidus, from: [4] },
        { to: haem, from: [5] },
      ],
      before,
      avm
    );
    const after = { 0: 'background', 1: 'small_vessels', 2: 'nidus', 3: 'bleed', 4: 'veins', 5: 'arteries' };
    const d = draftMapping(after, avm, saved);
    expect(d.stale).toBe(true);
    expect(row(d.rows, vessels)).toMatchObject({ from: [5, 4], mark: 'changed' });
    expect(row(d.rows, nidus)).toMatchObject({ from: [2], mark: 'changed' });
    expect(row(d.rows, haem)).toMatchObject({ from: [3], mark: 'changed' });
    expect(d.newModelLabels).toEqual([]);
    // Applied, each list label gets the voxels of the names it was given.
    const mask = Uint8Array.of(1, 2, 3, 4, 5);
    expect(Array.from(applyMapping(mask, d.rows, avm, after).labels)).toEqual([0, nidus, haem, vessels, vessels]);
  });

  it('a model label renamed or removed is dropped from its row, the row is marked, and nothing else fills it (H1)', () => {
    const saved = savedFor(six({ 1: [1, 3], 2: [2] }), model);
    // "kidneys" renamed: the value is still there under another name.
    const renamed = draftMapping({ 0: 'background', 1: 'liver', 2: 'spleen', 3: 'renal', 4: 'bone' }, fresh().lists[0]!, saved);
    expect(renamed.stale).toBe(true);
    expect(row(renamed.rows, 1)).toMatchObject({ from: [1], mark: 'changed', lost: ['kidneys'] });
    expect(renamed.newModelLabels).toEqual([3]);
    // "spleen" removed, and its value now names something else that would match another row.
    const removed = draftMapping({ 0: 'background', 1: 'liver', 2: 'pancreas', 3: 'kidneys' }, fresh().lists[0]!, saved);
    expect(row(removed.rows, 2)).toMatchObject({ from: [], mark: 'changed', lost: ['spleen'] });
    // Spleen's row is not pre-filled by number: value 2 is "pancreas" now, new to the model, and goes by its name to Pancreas.
    expect(row(removed.rows, 5)).toMatchObject({ from: [2], mark: 'changed' });
    expect(removed.newModelLabels).toEqual([2]);
    expect(row(removed.rows, 1)).toMatchObject({ from: [1, 3] });
    expect(row(removed.rows, 1).mark).toBeUndefined();
    // A label more.
    const more = draftMapping({ ...model, 5: 'pancreas' }, fresh().lists[0]!, saved);
    expect(more.stale).toBe(true);
    expect(more.newModelLabels).toEqual([5]);
  });

  it('a mapping stored without names (before names were kept) is out of date and suggested again by name, never applied', async () => {
    const kv = memoryKV();
    // Written by hand as the first version stored it: values only in the rows.
    await kv.set(profileScope('p1').key('tamias.data.labelMappings.v1'), {
      schema: 'tamias.labelmappings.v1',
      entries: {
        'model-a|ll-1': { rows: [{ to: 1, from: [2] }, { to: 2, from: [1] }], model: { 1: 'liver', 2: 'spleen', 3: 'kidneys', 4: 'bone' }, savedAt: AT },
      },
    });
    const old = await loadMapping('p1', 'model-a', 'll-1', kv);
    expect(old).not.toBeNull();
    const d = draftMapping(model, fresh().lists[0]!, old);
    expect(d.saved).toBe(true);
    expect(d.stale).toBe(true);
    expect(d.resuggested).toBe(true);
    expect(mappingStatus(d)).toBe('out of date');
    // The rows are the suggestion by name, not the stored numbers.
    expect(row(d.rows, 1).from).toEqual([1]);
    expect(row(d.rows, 2).from).toEqual([2]);
    expect(d.rows.map((r) => [r.to, r.from])).toEqual(draftMapping(model, fresh().lists[0]!, null).rows.map((r) => [r.to, r.from]));
  });

  it('saves the names with the values, and reads them back', async () => {
    const kv = memoryKV();
    const rows = namedRows(six({ 1: [1, 3] }), model, fresh().lists[0]!);
    expect(row(rows, 1)).toEqual({ to: 1, from: [1, 3], toName: 'Liver', fromNames: ['liver', 'kidneys'] });
    await saveMapping('p1', 'model-a', 'll-1', { rows, model }, kv, AT);
    const back = await loadMapping('p1', 'model-a', 'll-1', kv);
    expect(row(back!.rows, 1)).toEqual({ to: 1, from: [1, 3], toName: 'Liver', fromNames: ['liver', 'kidneys'] });
    expect(draftMapping(model, fresh().lists[0]!, back).stale).toBe(false);
  });
});

describe('browsing a select with the arrow keys (H2)', () => {
  // Rows of the example list under the test model: Vessels empty, AVM nidus <- nidus (4), Haemorrhage <- bleed (5).
  const start: MappingRow[] = [
    { to: 1, from: [] },
    { to: 2, from: [4] },
    { to: 3, from: [5] },
  ];
  const others = (rows: readonly MappingRow[]) => rows.filter((r) => r.to !== 1);

  it('five down and two up on one row leave every other row exactly as it was', () => {
    // What the closed select gives on each press: Leave empty, small_vessels, veins, arteries, nidus, bleed.
    const presses: Array<number | null> = [1, 2, 3, 4, 5, 4, 3];
    let rows = start;
    let held = null as ReturnType<typeof browseChoice>['held'];
    for (const value of presses) {
      const r = browseChoice(rows, { to: 1, index: 0, value });
      rows = r.rows;
      held = r.held;
      expect(others(rows)).toEqual(others(start));
    }
    expect(held).toBeNull();
    expect(row(rows, 1).from).toEqual([3]);
  });

  it('a label another row uses is held while the reader is on it, and moves only when the choice is made', () => {
    const r = browseChoice(start, { to: 1, index: 0, value: 4 });
    expect(r.rows).toEqual(start);
    expect(r.held).toEqual({ to: 1, index: 0, value: 4, from: 2 });
    const done = commitChoice(r.rows, r.held!);
    expect(done.rows).toEqual([
      { to: 1, from: [4] },
      { to: 2, from: [] },
      { to: 3, from: [5] },
    ]);
    expect(done.moved).toEqual({ value: 4, from: 2, to: 1 });
    expect(movedText('nidus', 'AVM nidus', 'Vessels')).toBe('nidus moved from AVM nidus to Vessels.');
  });

  it('a held label for the next chooser of a row joins the row when made, and "Leave empty" empties only that row', () => {
    const rows: MappingRow[] = [
      { to: 1, from: [3] },
      { to: 2, from: [4] },
    ];
    const r = browseChoice(rows, { to: 1, index: 1, value: 4 });
    expect(r.rows).toEqual(rows);
    expect(commitChoice(r.rows, r.held!).rows).toEqual([
      { to: 1, from: [3, 4] },
      { to: 2, from: [] },
    ]);
    // A free label for the next chooser joins at once.
    expect(browseChoice(rows, { to: 1, index: 1, value: 2 }).rows[0]).toEqual({ to: 1, from: [3, 2] });
    expect(browseChoice(rows, { to: 1, index: 0, value: null }).rows).toEqual([
      { to: 1, from: [] },
      { to: 2, from: [4] },
    ]);
  });
});

describe('words in the sheet', () => {
  it('a model label with no name is shown as "Label n" (L2)', () => {
    expect(modelLabelName({ 1: '', 2: '  ', 3: 'veins' }, 1)).toBe('Label 1');
    expect(modelLabelName({ 1: '', 2: '  ', 3: 'veins' }, 2)).toBe('Label 2');
    expect(modelLabelName({ 1: '', 2: '  ', 3: 'veins' }, 3)).toBe('veins');
    expect(modelLabelName({}, 9)).toBe('Label 9');
  });

  it('says which side filled a list label that names no side (L4)', () => {
    const list = plain(['Femur', 'Kidney', 'Left lung']);
    const s = suggestMapping({ 1: 'femur_left', 2: 'kidney_left', 3: 'kidney_right', 4: 'lung_left', 5: 'lung_right' }, list);
    expect(matchCaption(row(s.rows, 1))).toBe('Matched by side: left only');
    expect(matchCaption(row(s.rows, 2))).toBe('Matched by side: left and right');
    expect(matchCaption(row(s.rows, 3))).toBe('Matched by name and side');
    expect(matchCaption({ how: 'synonym' })).toBe('Matched by another name');
    expect(matchCaption({ how: 'plural' })).toBe('Matched as singular or plural');
    expect(matchCaption({ how: 'name' })).toBe('');
    expect(matchCaption({ how: null })).toBe('');
  });
});

describe('the test model and its words', () => {
  it('the manifest says it is for tests only, and examples/README.md lists it (L3)', () => {
    const manifest = JSON.parse(readFileSync('examples/label-mapping/vessel_bands.json', 'utf8')) as { description?: string };
    expect(manifest.description).toMatch(/test only, not a clinical model/i);
    const readme = readFileSync('examples/README.md', 'utf8');
    expect(readme).toContain('label-mapping/vessel_bands.onnx');
    expect(readme).toContain('label-mapping/vessel_bands.json');
  });

  it('the build script does not give the example CT a licence it does not have (M3)', () => {
    const script = readFileSync('scripts/build_vessel_bands_onnx.py', 'utf8');
    expect(script).not.toMatch(/CC-BY-SA|CC BY-SA/);
    expect(script).toMatch(/licence is not stated/);
  });
});
