/**
 * Each profile's label lists (`lists.ts`), kept in the profile's own
 * localStorage namespace (`profileScope`), so profiles on one machine each
 * have their own and deleting a profile removes them (the suffix sweep in
 * `deleteProfileAndData`). `schema` is the active list's schema, or null
 * when no list is active and labels are used as each file names them.
 *
 * Two tabs can edit the lists: every change starts from the stored lists,
 * and a `storage` event from another tab reloads them.
 *
 * Before #94 a profile had one schema (`tamias.labelschema.active.v1`). The
 * first load moves it into the lists as the active list; the old entry is
 * left as it was and goes with the profile.
 *
 * The profile switch (`startProfileSwitchReset`) calls `showProfile` for the
 * active profile at start and on every change.
 */
import { create } from 'zustand';
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';
import { parseLabelSchema, type LabelSchema } from './schema';
import { activeList, emptyLists, migrateSchema, newListId, parseLabelLists, setActive, setAnnotation, type LabelList, type LabelListsRecord } from './lists';

const BASE_KEY = 'tamias.labellists.v1';
/** The single active schema kept before label lists. Read once, to migrate. */
const LEGACY_KEY = 'tamias.labelschema.active.v1';

/** The storage key of a profile's label lists. */
export const labelListsKey = (profileId: string) => profileScope(profileId).key(BASE_KEY);

function loadLegacySchema(profileId: string, kv: SyncKV): LabelSchema | null {
  try {
    const raw = kv.getItem(profileScope(profileId).key(LEGACY_KEY));
    return raw ? parseLabelSchema(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** A profile's label lists; the first load moves the old single schema in. */
export function loadLabelLists(profileId: string | null, kv: SyncKV = sessionKV()): LabelListsRecord {
  if (!profileId) return emptyLists();
  const raw = kv.getItem(labelListsKey(profileId));
  if (raw !== null) {
    try {
      const rec = parseLabelLists(JSON.parse(raw));
      if (rec) return rec;
    } catch {
      /* not JSON: start again from the old schema */
    }
  }
  const migrated = migrateSchema(loadLegacySchema(profileId, kv), { id: newListId(), at: new Date().toISOString() });
  // Nothing to move: write nothing, so a deleted profile leaves no key behind.
  if (migrated.lists.length) saveLabelLists(profileId, migrated, kv);
  return migrated;
}

export function saveLabelLists(profileId: string | null, rec: LabelListsRecord, kv: SyncKV = sessionKV()): void {
  if (!profileId) return;
  kv.setItem(labelListsKey(profileId), JSON.stringify(rec));
}

interface LabelSchemaState {
  /** The profile whose lists are shown. */
  profileId: string | null;
  record: LabelListsRecord;
  lists: LabelList[];
  /** The active list's schema (the one results are scored with); null when none is active. */
  schema: LabelSchema | null;
  /**
   * Change the lists (the functions in `lists.ts`) and save them. The change
   * is applied to the stored lists as they are now, so another tab's changes
   * are kept and values are never given out twice. Throws what the change throws.
   */
  update(fn: (rec: LabelListsRecord) => LabelListsRecord): void;
  /** Make a list active (scoring), or none. */
  setActive(id: string | null): void;
  /** Choose the list Review › Segment names new segments from, or none. Scoring is untouched. */
  setAnnotation(id: string | null): void;
  showProfile(profileId: string | null): void;
  /** Read the stored lists again (another tab changed them). */
  refresh(): void;
}

const view = (record: LabelListsRecord) => ({ record, lists: record.lists, schema: activeList(record)?.schema ?? null });

/** Where the browser reports changes other tabs make to localStorage. */
type StorageEventTarget = Pick<EventTarget, 'addEventListener'>;

const defaultTarget = (): StorageEventTarget | null => (typeof window === 'undefined' ? null : window);

/** A label-lists store; `target` is where `storage` events come from (null for none). */
export function createLabelSchemaStore(opts: { target?: StorageEventTarget | null } = {}) {
  const store = create<LabelSchemaState>((set, get) => ({
    profileId: null,
    ...view(emptyLists()),
    update(fn) {
      const profileId = get().profileId;
      const next = fn(profileId ? loadLabelLists(profileId) : get().record);
      saveLabelLists(profileId, next);
      set(view(next));
    },
    setActive(id) {
      get().update((rec) => setActive(rec, id));
    },
    setAnnotation(id) {
      get().update((rec) => setAnnotation(rec, id));
    },
    showProfile(profileId) {
      set({ profileId, ...view(loadLabelLists(profileId)) });
    },
    refresh() {
      const profileId = get().profileId;
      if (profileId) set(view(loadLabelLists(profileId)));
    },
  }));
  const target = opts.target === undefined ? defaultTarget() : opts.target;
  target?.addEventListener('storage', (e) => {
    const key = (e as Event & { key?: string | null }).key;
    const profileId = store.getState().profileId;
    // A null key means the whole storage was cleared.
    if (profileId && (key === null || key === undefined || key === labelListsKey(profileId))) store.getState().refresh();
  });
  return store;
}

export const useLabelSchemaStore = createLabelSchemaStore();

