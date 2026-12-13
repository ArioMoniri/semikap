/**
 * Label mapping for a model run: which of a model's output labels fill which
 * labels of the reader's active label list (Review › Run, the "Match labels"
 * sheet in components/library/LabelMappingSheet.tsx).
 *
 * A mapping has one row per label of the list. A row names the model labels
 * that fill it: one, several (they are merged into the list label) or none
 * (the label is left empty). A model label fills at most one list label; a
 * model label no row names is left out of the result.
 *
 * `suggestMapping` proposes the rows by name: the label's name, then its
 * synonyms (`findLabel`), then the same name with the side written another
 * way ("kidney_left" for "Left kidney"), then singular against plural, and
 * last a left or right model label for a list label that names no side.
 * Nothing fuzzy: a name either matches by one of these rules or it does not.
 *
 * The mapping the reader confirmed is kept per profile, per model (its file
 * hash) and per label list (its id) in the profile data store (IndexedDB)
 * under the profile's namespace, so deleting a profile removes it
 * (lib/state/profile-delete.ts → clearProfileData). It holds label values and
 * the model's label names only. `draftMapping` checks a saved mapping against
 * the list and the model as they are now, and says when it is out of date.
 *
 * Everything above the storage section is pure.
 */
import { profileDataKV, updateKey, type AsyncKV } from '../state/profile-data';
import { profileScope } from '../workspace/profiles';
import { orderedLabels, type LabelList } from './lists';
import { activeLabels, findLabel, normalizeLabelName, type LabelSchema, type SchemaLabel } from './schema';

/** A label a model writes: its value in the output mask and the name the model's settings give it. */
export interface ModelLabel {
  value: number;
  name: string;
}

/** A model's output labels by value, without the background (value 0). */
export function modelLabelsOf(labels: Readonly<Record<number, string>>): ModelLabel[] {
  return Object.entries(labels)
    .map(([k, name]) => ({ value: Number(k), name }))
    .filter((l) => Number.isInteger(l.value) && l.value > 0)
    .sort((a, b) => a.value - b.value);
}

/** The mapping sheet is for a model of two or more labels running under a label list that has labels. */
export function mappingApplies(labels: Readonly<Record<number, string>>, list: LabelList | null): list is LabelList {
  return !!list && activeLabels(list.schema).length > 0 && modelLabelsOf(labels).length >= 2;
}

/* -------------------------------- Matching ------------------------------- */

/** How a model label was matched to a list label. */
export type MatchRule = 'name' | 'synonym' | 'side' | 'plural';

type Side = 'left' | 'right';
const SIDE_WORDS: Readonly<Record<string, Side>> = { left: 'left', right: 'right' };
/** Short forms, read as a side only as the first or last word of a longer name. */
const SIDE_SHORT: Readonly<Record<string, Side>> = { l: 'left', lt: 'left', r: 'right', rt: 'right' };

/** The words of a name, with brackets and commas read as spaces. */
function words(name: string): string[] {
  return normalizeLabelName(name.replace(/[()[\]{},;:/]+/g, ' '))
    .split(' ')
    .filter(Boolean);
}

/** The side a name gives, and its other words. */
function splitSide(ws: readonly string[]): { side: Side | null; rest: string[] } {
  let at = ws.findIndex((w) => SIDE_WORDS[w] !== undefined);
  let side = at >= 0 ? SIDE_WORDS[ws[at]!]! : null;
  if (side === null && ws.length > 1) {
    const ends = [0, ws.length - 1];
    at = ends.find((i) => SIDE_SHORT[ws[i]!] !== undefined) ?? -1;
    side = at >= 0 ? SIDE_SHORT[ws[at]!]! : null;
  }
  return side === null ? { side, rest: [...ws] } : { side, rest: ws.filter((_, i) => i !== at) };
}

/** One word in the singular, by the common English endings (and Latin -ae). */
function singular(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (/(ch|sh|ss|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('ae')) return w.slice(0, -1);
  if (w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

interface NameKeys {
  side: Side | null;
  /** The side first, then the other words as written. */
  sided: string;
  /** The side first, then the other words in the singular. */
  plural: string;
  /** The other words in the singular, without the side. */
  bare: string;
}

function keysOf(name: string): NameKeys {
  const { side, rest } = splitSide(words(name));
  const bare = rest.map(singular).join(' ');
  return { side, sided: `${side ?? ''}|${rest.join(' ')}`, plural: `${side ?? ''}|${bare}`, bare };
}

/**
 * The active list label a model label fills, and by which rule: its name,
 * a synonym, the side written another way, singular against plural, or a
 * left or right model label for a list label that names no side.
 */
export function matchModelLabel(schema: LabelSchema, name: string): { label: SchemaLabel; how: MatchRule } | null {
  const exact = findLabel(schema, name);
  if (exact) return { label: exact.label, how: exact.how === 'synonym' ? 'synonym' : 'name' };
  const key = keysOf(name);
  if (!key.bare) return null;
  const named = activeLabels(schema).map((label) => ({ label, keys: [label.name, ...(label.synonyms ?? [])].map(keysOf) }));
  const first = (test: (k: NameKeys) => boolean) => named.find((n) => n.keys.some(test))?.label;
  const sided = key.side ? first((k) => k.sided === key.sided) : undefined;
  if (sided) return { label: sided, how: 'side' };
  const plural = first((k) => k.plural === key.plural);
  if (plural) return { label: plural, how: key.side ? 'side' : 'plural' };
  const pair = key.side ? first((k) => k.side === null && k.bare === key.bare) : undefined;
  return pair ? { label: pair, how: 'side' } : null;
}

/** One row of a mapping: the list label (by value) and the model labels (by value) that fill it. */
export interface MappingRow {
  to: number;
  /** Empty: the label is left empty. */
  from: number[];
}

export interface SuggestedRow extends MappingRow {
  /** The rule that matched; null when no model label matched this label. */
  how: MatchRule | null;
}

export interface MappingSuggestion {
  /** One row per active label of the list, in the list's order. */
  rows: SuggestedRow[];
  /** Model labels no row uses, by value. */
  unused: number[];
  /** Rows a model label matched, and all rows. */
  matched: number;
  total: number;
}

/** The mapping proposed for a model's labels (value → name) under a label list. */
export function suggestMapping(modelLabels: Readonly<Record<number, string>>, list: LabelList): MappingSuggestion {
  const hits = new Map<number, { from: number[]; how: MatchRule }>();
  const unused: number[] = [];
  for (const m of modelLabelsOf(modelLabels)) {
    const hit = matchModelLabel(list.schema, m.name);
    if (!hit) {
      unused.push(m.value);
      continue;
    }
    const row = hits.get(hit.label.value);
    if (row) row.from.push(m.value);
    else hits.set(hit.label.value, { from: [m.value], how: hit.how });
  }
  const rows = orderedLabels(list).map((l): SuggestedRow => {
    const hit = hits.get(l.value);
    return { to: l.value, from: hit?.from ?? [], how: hit?.how ?? null };
  });
  return { rows, unused, matched: rows.filter((r) => r.how !== null).length, total: rows.length };
}

/** "7 of 9 matched automatically". */
export function matchedText(s: { matched: number; total: number }): string {
  return `${s.matched} of ${s.total} matched automatically`;
}

/* --------------------------------- Editing -------------------------------- */

/**
 * The rows with one row's model labels set. A model label fills one list
 * label, so the labels given are taken out of every other row.
 */
export function setRowLabels<R extends MappingRow>(rows: readonly R[], to: number, from: readonly number[]): R[] {
  const next = [...new Set(from)];
  return rows.map((r) => (r.to === to ? { ...r, from: next } : { ...r, from: r.from.filter((v) => !next.includes(v)) }));
}

/** The model labels no row uses. */
export function unusedModelLabels(modelLabels: Readonly<Record<number, string>>, rows: readonly MappingRow[]): ModelLabel[] {
  const used = new Set(rows.flatMap((r) => r.from));
  return modelLabelsOf(modelLabels).filter((l) => !used.has(l.value));
}

/** True when two mappings fill every label from the same model labels. */
export function sameRows(a: readonly MappingRow[], b: readonly MappingRow[]): boolean {
  const key = (rows: readonly MappingRow[]) =>
    rows
      .filter((r) => r.from.length > 0)
      .map((r) => `${r.to}:${[...r.from].sort((x, y) => x - y).join(',')}`)
      .sort()
      .join(' ');
  return key(a) === key(b);
}

/** "4 labels filled, 2 left empty". */
export function describeRows(rows: readonly MappingRow[]): string {
  const filled = rows.filter((r) => r.from.length > 0).length;
  const empty = rows.length - filled;
  const n = (count: number) => `${count} ${count === 1 ? 'label' : 'labels'}`;
  return empty ? `${n(filled)} filled, ${empty} left empty` : `${n(filled)} filled`;
}

/* --------------------------------- Applying ------------------------------- */

/** A segment of the mapped output: a list label, with where it came from. */
export interface MappedSegment {
  /** The list label's value (the value in the mapped mask). */
  index: number;
  label: string;
  color: string;
  /** The list and label, so the export finds the label's codes after a rename. */
  labelListId: string;
  labelValue: number;
}

/** Model output that no list label took. */
export interface LeftOut {
  /** Value in the model's mask. */
  value: number;
  name: string;
  voxels: number;
}

/**
 * A model's mask under a mapping: every voxel of a model label takes the
 * value of the list label its row names, so labels merged into one row
 * become one segment. Segments are the list labels that have voxels, with
 * the list's names, values and colours. Model labels no row names, and rows
 * for a label no longer in the list, give nothing; `leftOut` counts them.
 */
export function applyMapping(
  mask: ArrayLike<number>,
  rows: readonly MappingRow[],
  list: LabelList,
  modelLabels: Readonly<Record<number, string>> = {}
): { labels: Uint8Array<ArrayBuffer>; segments: MappedSegment[]; leftOut: LeftOut[] } {
  const active = new Map(activeLabels(list.schema).map((l) => [l.value, l]));
  const target = new Map<number, number>();
  for (const r of rows) {
    if (!active.has(r.to)) continue;
    for (const v of r.from) if (v !== 0 && !target.has(v)) target.set(v, r.to);
  }
  const labels = new Uint8Array(mask.length);
  const filled = new Map<number, number>();
  const dropped = new Map<number, number>();
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i]!;
    if (v === 0) continue;
    const to = target.get(v);
    if (to === undefined) dropped.set(v, (dropped.get(v) ?? 0) + 1);
    else {
      labels[i] = to;
      filled.set(to, (filled.get(to) ?? 0) + 1);
    }
  }
  const segments = [...filled.keys()]
    .sort((a, b) => a - b)
    .map((value): MappedSegment => {
      const l = active.get(value)!;
      return { index: value, label: l.name, color: l.color, labelListId: list.id, labelValue: value };
    });
  const leftOut = [...dropped.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([value, voxels]): LeftOut => ({ value, name: modelLabels[value]?.trim() || `Label ${value}`, voxels }));
  return { labels, segments, leftOut };
}

/** One line after a run on what the mapping left out; '' when nothing was. */
export function leftOutText(leftOut: readonly LeftOut[]): string {
  if (leftOut.length === 0) return '';
  const names = leftOut.map((l) => l.name);
  const shown = names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  return `Left out, as mapped: ${shown}.`;
}

/* ------------------------- Saved mapping against now ---------------------- */

/** A mapping the reader confirmed, with the model's labels as they were then. */
export interface SavedMapping {
  rows: MappingRow[];
  /** The model's labels (value → name, no background) when it was saved. */
  model: Record<number, string>;
  savedAt: string;
}

export interface DraftRow extends SuggestedRow {
  /** No model label matched and none was chosen: shown first, with "No match". */
  noMatch: boolean;
  /** Since the mapping was saved: a label new to the list, or a row whose model labels changed. */
  mark?: 'new' | 'changed';
}

/** What the mapping sheet opens with. */
export interface MappingDraft {
  /** Marked rows first, then rows with no match, then the rest; the list's order within each. */
  rows: DraftRow[];
  matched: number;
  total: number;
  /** Model labels that filled a label no longer in the list, with that label's name. */
  orphans: Array<{ value: number; was: string }>;
  /** Model labels the saved mapping did not know. */
  newModelLabels: number[];
  /** There is a saved mapping for this model and list. */
  saved: boolean;
  /** The list or the model changed since it was saved, in a way the reader should check. */
  stale: boolean;
}

const sameName = (a: string | undefined, b: string | undefined) => normalizeLabelName(a ?? '') === normalizeLabelName(b ?? '');

/**
 * The rows for the sheet: the suggestion when nothing is saved, else the
 * saved rows checked against the list and the model as they are now.
 *
 * A saved mapping is out of date when a label it fills is no longer in the
 * list (its model labels would otherwise be dropped without a word), when
 * the model's labels are not the ones it was saved for, or when the list has
 * a new label and a model label is free to fill it.
 */
export function draftMapping(modelLabels: Readonly<Record<number, string>>, list: LabelList, saved: SavedMapping | null): MappingDraft {
  const suggestion = suggestMapping(modelLabels, list);
  const sheetOrder = (rows: DraftRow[]) => {
    const rank = (r: DraftRow) => (r.mark ? 0 : r.noMatch ? 1 : 2);
    return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
  };
  if (!saved) {
    const rows = suggestion.rows.map((r): DraftRow => ({ ...r, noMatch: r.how === null }));
    return { rows: sheetOrder(rows), matched: suggestion.matched, total: suggestion.total, orphans: [], newModelLabels: [], saved: false, stale: false };
  }

  const now = new Map(modelLabelsOf(modelLabels).map((l) => [l.value, l.name]));
  const renamed = new Set([...now].filter(([v, name]) => v in saved.model && !sameName(saved.model[v], name)).map(([v]) => v));
  const gone = Object.keys(saved.model).map(Number).filter((v) => !now.has(v));
  const newModelLabels = [...now.keys()].filter((v) => !(v in saved.model));
  const savedByTo = new Map(saved.rows.map((r) => [r.to, r]));
  const suggested = new Map(suggestion.rows.map((r) => [r.to, r]));
  const labels = orderedLabels(list);
  const listed = new Set(labels.map((l) => l.value));

  // Model labels a saved row still holds, and those free for a new label.
  const held = new Set(saved.rows.filter((r) => listed.has(r.to)).flatMap((r) => r.from).filter((v) => now.has(v)));
  const free = [...now.keys()].filter((v) => !held.has(v));
  const newLabels = labels.filter((l) => !savedByTo.has(l.value));
  const askAboutNew = newLabels.length > 0 && free.length > 0;

  const taken = new Set<number>();
  const rows = labels.map((l): DraftRow => {
    const was = savedByTo.get(l.value);
    const hint = suggested.get(l.value)!;
    if (!was) {
      const from = hint.from.filter((v) => free.includes(v));
      from.forEach((v) => taken.add(v));
      return { to: l.value, from, how: from.length ? hint.how : null, noMatch: askAboutNew && from.length === 0, ...(askAboutNew ? { mark: 'new' as const } : {}) };
    }
    const kept = was.from.filter((v) => now.has(v));
    // A label new to the model goes to the empty row its name matches.
    const added = kept.length === 0 ? hint.from.filter((v) => newModelLabels.includes(v)) : [];
    added.forEach((v) => taken.add(v));
    const from = [...kept, ...added];
    const changed = kept.length !== was.from.length || added.length > 0 || kept.some((v) => renamed.has(v));
    const asSuggested = from.length > 0 && from.length === hint.from.length && from.every((v) => hint.from.includes(v));
    return { to: l.value, from, how: asSuggested ? hint.how : null, noMatch: false, ...(changed ? { mark: 'changed' as const } : {}) };
  });

  const names = new Map(list.schema.labels.map((l) => [l.value, l.name]));
  const orphans = saved.rows
    .filter((r) => !listed.has(r.to))
    .flatMap((r) => r.from.filter((v) => now.has(v) && !taken.has(v)).map((value) => ({ value, was: names.get(r.to) ?? '' })))
    .sort((a, b) => a.value - b.value);
  const stale = orphans.length > 0 || askAboutNew || renamed.size > 0 || gone.length > 0 || newModelLabels.length > 0;
  return {
    rows: sheetOrder(rows),
    matched: rows.filter((r) => r.from.length > 0).length,
    total: rows.length,
    orphans,
    newModelLabels,
    saved: true,
    stale,
  };
}

/** The mapping's state in two words, for the options summary: "Mapping: saved". */
export function mappingStatus(d: Pick<MappingDraft, 'saved' | 'stale'>): 'not saved' | 'saved' | 'out of date' {
  if (!d.saved) return 'not saved';
  return d.stale ? 'out of date' : 'saved';
}

/* --------------------------------- Storage -------------------------------- */

const BASE_KEY = 'tamias.data.labelMappings.v1';
const STORE_ID = 'tamias.labelmappings.v1';
/** The newest mappings kept per profile; older ones go when this is passed. */
const MAX_KEPT = 200;

interface StoredMappings {
  schema: typeof STORE_ID;
  /** By `${modelId}|${listId}`. */
  entries: Record<string, SavedMapping>;
}

const keyFor = (profileId: string) => profileScope(profileId).key(BASE_KEY);
const entryKey = (modelId: string, listId: string) => `${modelId}|${listId}`;
const kv = (store?: AsyncKV) => store ?? profileDataKV();

const isValue = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

function isSavedMapping(v: unknown): v is SavedMapping {
  const m = v as Partial<SavedMapping> | null;
  return (
    !!m &&
    typeof m === 'object' &&
    Array.isArray(m.rows) &&
    m.rows.every((r) => !!r && isValue(r.to) && Array.isArray(r.from) && r.from.every(isValue)) &&
    !!m.model &&
    typeof m.model === 'object' &&
    Object.entries(m.model).every(([k, name]) => isValue(Number(k)) && typeof name === 'string') &&
    typeof m.savedAt === 'string'
  );
}

/** The stored mappings that are well formed; anything else reads as none. */
function readStored(raw: unknown): StoredMappings {
  const o = raw as Partial<StoredMappings> | null;
  const entries: Record<string, SavedMapping> = {};
  if (o && typeof o === 'object' && o.schema === STORE_ID && o.entries && typeof o.entries === 'object') {
    for (const [k, v] of Object.entries(o.entries)) if (isSavedMapping(v)) entries[k] = v;
  }
  return { schema: STORE_ID, entries };
}

/** The mapping saved for a model (its file hash) under a label list, or null. */
export async function loadMapping(profileId: string, modelId: string, listId: string, store?: AsyncKV): Promise<SavedMapping | null> {
  return readStored(await kv(store).get(keyFor(profileId))).entries[entryKey(modelId, listId)] ?? null;
}

/** Save the mapping the reader confirmed for a model under a label list. */
export async function saveMapping(
  profileId: string,
  modelId: string,
  listId: string,
  mapping: { rows: readonly MappingRow[]; model: Readonly<Record<number, string>> },
  store?: AsyncKV,
  at: string = new Date().toISOString()
): Promise<void> {
  const entry: SavedMapping = {
    rows: mapping.rows.map((r) => ({ to: r.to, from: [...r.from] })),
    model: Object.fromEntries(modelLabelsOf(mapping.model).map((l) => [l.value, l.name])),
    savedAt: at,
  };
  await updateKey(kv(store), keyFor(profileId), (raw) => {
    const stored = readStored(raw);
    stored.entries[entryKey(modelId, listId)] = entry;
    const newest = Object.entries(stored.entries).sort((a, b) => b[1].savedAt.localeCompare(a[1].savedAt));
    return { schema: STORE_ID, entries: Object.fromEntries(newest.slice(0, MAX_KEPT)) } satisfies StoredMappings;
  });
}

/** Forget the saved mapping, so the next run asks again. */
export async function forgetMapping(profileId: string, modelId: string, listId: string, store?: AsyncKV): Promise<void> {
  await updateKey(kv(store), keyFor(profileId), (raw) => {
    const stored = readStored(raw);
    delete stored.entries[entryKey(modelId, listId)];
    return Object.keys(stored.entries).length ? stored : undefined;
  });
}
