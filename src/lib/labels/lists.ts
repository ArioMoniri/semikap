/**
 * A profile's label lists (`tamias.labellists.v1`): several label schemas.
 * Two of them are in use, possibly the same one:
 *  - the active list (Library's "Use this list") is the schema Run, Export
 *    and Evaluate match labels against (`useLabelSchemaStore.schema`);
 *  - the annotation list (chosen in Review › Segment) names and colours new
 *    segments, and changes nothing else.
 *
 * Each list keeps a display order of its active labels; the schema itself
 * stays sorted by value, as `parseLabelSchema` gives it. Labels are retired,
 * never deleted, so a value is never given to another label. Pure.
 */
import {
  LabelSchemaError,
  activeLabels,
  addLabel,
  nextLabelColor,
  normalizeLabelName,
  parseLabelSchema,
  updateLabel,
  type LabelSchema,
  type SchemaLabel,
} from './schema';

export const LABEL_LISTS_ID = 'tamias.labellists.v1';

export interface LabelList {
  id: string;
  /** The list's labels; its name is the list's name. */
  schema: LabelSchema;
  /** Values of the active labels, in the order they are shown and offered. */
  order: number[];
  addedAt: string;
  updatedAt: string;
}

export interface LabelListsRecord {
  schema: typeof LABEL_LISTS_ID;
  /** The list results are scored with. */
  activeId: string | null;
  /** The list new segments are named from. Records stored before it existed follow `activeId`. */
  annotationId: string | null;
  lists: LabelList[];
}

export const emptyLists = (): LabelListsRecord => ({ schema: LABEL_LISTS_ID, activeId: null, annotationId: null, lists: [] });

/** A new list id. */
export function newListId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `ll-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const nameKey = (s: string) => s.trim().toLowerCase();

/** The order kept in step with the schema: retired and unknown values out, new active labels at the end. */
function syncOrder(schema: LabelSchema, order: readonly number[]): number[] {
  const active = activeLabels(schema).map((l) => l.value);
  const kept = [...new Set(order)].filter((v) => active.includes(v));
  return [...kept, ...active.filter((v) => !kept.includes(v))];
}

/** A list's active labels, in its order. */
export function orderedLabels(list: LabelList): SchemaLabel[] {
  const byValue = new Map(list.schema.labels.map((l) => [l.value, l]));
  return syncOrder(list.schema, list.order).map((v) => byValue.get(v)!);
}

/** Where a list is used: Review names new segments from the annotation list, Evaluate scores with the active one. */
export function usedBy(active: boolean, annotating: boolean): string {
  if (active && annotating) return 'Review and Evaluate';
  if (active) return 'Evaluate';
  if (annotating) return 'Review';
  return 'Not in use';
}

export function activeList(rec: LabelListsRecord): LabelList | null {
  return rec.lists.find((l) => l.id === rec.activeId) ?? null;
}

export function annotationList(rec: LabelListsRecord): LabelList | null {
  return rec.lists.find((l) => l.id === rec.annotationId) ?? null;
}

function nameTaken(rec: LabelListsRecord, name: string, except?: string): boolean {
  return rec.lists.some((l) => l.id !== except && nameKey(l.schema.name) === nameKey(name));
}

/** `name`, or `name 2`, `name 3`… when another list has it. */
export function uniqueListName(rec: LabelListsRecord, name: string): string {
  const base = name.trim();
  if (!nameTaken(rec, base)) return base;
  for (let n = 2; ; n++) if (!nameTaken(rec, `${base} ${n}`)) return `${base} ${n}`;
}

function checkName(rec: LabelListsRecord, name: string, except?: string): string {
  const clean = name.trim();
  if (!clean) throw new LabelSchemaError('Type a name for the list.');
  if (clean.length > 80) throw new LabelSchemaError('Keep the name under 80 characters.');
  if (nameTaken(rec, clean, except)) throw new LabelSchemaError(`A list named "${clean}" already exists.`);
  return clean;
}

/**
 * Add a list. The first list, or any list while none is active, becomes
 * active; the same for the annotation list.
 */
export function addList(rec: LabelListsRecord, schema: LabelSchema, opts: { id: string; at: string }): LabelListsRecord {
  const name = checkName(rec, schema.name);
  const parsed = parseLabelSchema({ ...schema, name });
  const list: LabelList = { id: opts.id, schema: parsed, order: syncOrder(parsed, []), addedAt: opts.at, updatedAt: opts.at };
  return { ...rec, activeId: rec.activeId ?? list.id, annotationId: rec.annotationId ?? list.id, lists: [...rec.lists, list] };
}

function edit(rec: LabelListsRecord, id: string, at: string, fn: (list: LabelList) => { schema: LabelSchema; order?: number[] }): LabelListsRecord {
  return {
    ...rec,
    lists: rec.lists.map((l) => {
      if (l.id !== id) return l;
      const next = fn(l);
      return { ...l, schema: next.schema, order: syncOrder(next.schema, next.order ?? l.order), updatedAt: at };
    }),
  };
}

export function renameList(rec: LabelListsRecord, id: string, name: string, at: string): LabelListsRecord {
  const clean = checkName(rec, name, id);
  return edit(rec, id, at, (l) => ({ schema: { ...l.schema, name: clean } }));
}

/** Add a label at the end of the list, with the next unused value and colour. */
export function addListLabel(rec: LabelListsRecord, id: string, name: string, at: string): LabelListsRecord {
  return edit(rec, id, at, (l) => ({ schema: addLabel(l.schema, { name: name.trim(), color: nextLabelColor(l.schema) }) }));
}

export function updateListLabel(
  rec: LabelListsRecord,
  id: string,
  value: number,
  patch: Partial<Pick<SchemaLabel, 'name' | 'color' | 'description' | 'synonyms'>>,
  at: string
): LabelListsRecord {
  return edit(rec, id, at, (l) => ({ schema: updateLabel(l.schema, value, withOldName(l.schema, value, patch)) }));
}

/**
 * A rename keeps the old name as a synonym (unless it already is one), so
 * files and segments named the old way still match; the new name leaves the
 * synonyms, so renaming back is clean.
 */
function withOldName(schema: LabelSchema, value: number, patch: Partial<Pick<SchemaLabel, 'synonyms' | 'name'>>): typeof patch {
  const old = schema.labels.find((l) => l.value === value);
  const name = patch.name?.trim();
  if (!old || name === undefined || normalizeLabelName(name) === normalizeLabelName(old.name)) return patch;
  const key = normalizeLabelName(name);
  const synonyms = (patch.synonyms ?? old.synonyms ?? []).filter((x) => normalizeLabelName(x) !== key);
  if (!synonyms.some((x) => normalizeLabelName(x) === normalizeLabelName(old.name))) synonyms.push(old.name);
  return { ...patch, synonyms };
}

/** Retire a label: it leaves the list's order, and its value stays reserved. */
export function retireListLabel(rec: LabelListsRecord, id: string, value: number, at: string): LabelListsRecord {
  return edit(rec, id, at, (l) => ({ schema: updateLabel(l.schema, value, { retired: true }) }));
}

/** Bring a retired label back, at `index` in the order (where it was before it was retired) when given, else at the end. */
export function restoreListLabel(rec: LabelListsRecord, id: string, value: number, at: string, index?: number): LabelListsRecord {
  return edit(rec, id, at, (l) => {
    const schema = parseLabelSchema({ ...l.schema, labels: l.schema.labels.map((x) => (x.value === value ? { ...x, retired: false } : x)) });
    const order = syncOrder(l.schema, l.order);
    order.splice(index ?? order.length, 0, value);
    return { schema, order };
  });
}

/** Move a label one place up (-1) or down (+1); nothing at either end. */
export function moveLabel(rec: LabelListsRecord, id: string, value: number, delta: -1 | 1, at: string): LabelListsRecord {
  return edit(rec, id, at, (l) => {
    const order = syncOrder(l.schema, l.order);
    const i = order.indexOf(value);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return { schema: l.schema, order };
    [order[i], order[j]] = [order[j]!, order[i]!];
    return { schema: l.schema, order };
  });
}

export function deleteList(rec: LabelListsRecord, id: string): LabelListsRecord {
  return {
    ...rec,
    activeId: rec.activeId === id ? null : rec.activeId,
    annotationId: rec.annotationId === id ? null : rec.annotationId,
    lists: rec.lists.filter((l) => l.id !== id),
  };
}

/** Make a list the active one, or none; an unknown id changes nothing. */
export function setActive(rec: LabelListsRecord, id: string | null): LabelListsRecord {
  if (id !== null && !rec.lists.some((l) => l.id === id)) return rec;
  return { ...rec, activeId: id };
}

/** Choose the list new segments are named from, or none; an unknown id changes nothing. Scoring is untouched. */
export function setAnnotation(rec: LabelListsRecord, id: string | null): LabelListsRecord {
  if (id !== null && !rec.lists.some((l) => l.id === id)) return rec;
  return { ...rec, annotationId: id };
}

/**
 * The name and colour a new segment takes: the chosen label, or the first
 * label in the list's order when none is chosen (or it was retired). Null
 * for a list with no labels.
 */
export function segmentLabel(list: LabelList, value: number | null): { label: string; color: string; value: number } | null {
  const labels = orderedLabels(list);
  const l = labels.find((x) => x.value === value) ?? labels[0];
  return l ? { label: l.name, color: l.color, value: l.value } : null;
}

/** The label chosen in a list: only while that list is the one shown, so switching lists starts again from its first label. */
export function chosenLabelValue(list: LabelList | null, chosen: { listId: string; value: number } | null): number | null {
  return list && chosen && chosen.listId === list.id ? chosen.value : null;
}

/** A stored record, leniently: a list that no longer parses is dropped, the rest kept. */
export function parseLabelLists(raw: unknown): LabelListsRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Partial<LabelListsRecord>;
  if (o.schema !== LABEL_LISTS_ID || !Array.isArray(o.lists)) return null;
  const lists: LabelList[] = [];
  for (const item of o.lists as unknown[]) {
    try {
      const l = item as LabelList;
      if (typeof l.id !== 'string' || lists.some((x) => x.id === l.id)) continue;
      const schema = parseLabelSchema(l.schema);
      const order = Array.isArray(l.order) ? l.order.filter((v): v is number => typeof v === 'number') : [];
      const at = typeof l.addedAt === 'string' ? l.addedAt : '';
      lists.push({ id: l.id, schema, order: syncOrder(schema, order), addedAt: at, updatedAt: typeof l.updatedAt === 'string' ? l.updatedAt : at });
    } catch {
      /* dropped */
    }
  }
  const known = (v: unknown) => (typeof v === 'string' && lists.some((l) => l.id === v) ? v : null);
  const activeId = known(o.activeId);
  // Before the annotation list existed, the active list named segments too.
  const annotationId = 'annotationId' in o ? known(o.annotationId) : activeId;
  return { schema: LABEL_LISTS_ID, activeId, annotationId, lists };
}

/** The lists for a profile that had one active schema: that schema, as the active list. */
export function migrateSchema(schema: LabelSchema | null, opts: { id: string; at: string }): LabelListsRecord {
  if (!schema) return emptyLists();
  // Kept exactly as stored, name included.
  const list: LabelList = { id: opts.id, schema, order: syncOrder(schema, []), addedAt: opts.at, updatedAt: opts.at };
  return { schema: LABEL_LISTS_ID, activeId: list.id, annotationId: list.id, lists: [list] };
}
