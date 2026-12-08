/**
 * The active label schema of each profile, kept in the profile's own
 * localStorage namespace (`profileScope`), so profiles on one machine each
 * have their own and deleting a profile removes it (the suffix sweep in
 * `deleteProfileAndData`). One schema at a time; null means labels are used
 * as each file names them.
 *
 * The profile switch (`startProfileSwitchReset`) calls `showProfile` for the
 * active profile at start and on every change.
 */
import { create } from 'zustand';
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';
import { parseLabelSchema, type LabelSchema } from './schema';

const BASE_KEY = 'tamias.labelschema.active.v1';

/** The storage key of a profile's active schema. */
export const labelSchemaKey = (profileId: string) => profileScope(profileId).key(BASE_KEY);

/** A profile's active schema; null when none is set or the stored one no longer parses. */
export function loadLabelSchema(profileId: string | null, kv: SyncKV = sessionKV()): LabelSchema | null {
  if (!profileId) return null;
  try {
    const raw = kv.getItem(labelSchemaKey(profileId));
    return raw ? parseLabelSchema(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Set or clear a profile's active schema. */
export function saveLabelSchema(profileId: string | null, schema: LabelSchema | null, kv: SyncKV = sessionKV()): void {
  if (!profileId) return;
  if (schema) kv.setItem(labelSchemaKey(profileId), JSON.stringify(schema));
  else kv.removeItem(labelSchemaKey(profileId));
}

interface LabelSchemaState {
  /** The profile whose schema is shown. */
  profileId: string | null;
  schema: LabelSchema | null;
  setSchema(schema: LabelSchema | null): void;
  showProfile(profileId: string | null): void;
}

export const useLabelSchemaStore = create<LabelSchemaState>((set, get) => ({
  profileId: null,
  schema: null,
  setSchema(schema) {
    saveLabelSchema(get().profileId, schema);
    set({ schema });
  },
  showProfile(profileId) {
    set({ profileId, schema: loadLabelSchema(profileId) });
  },
}));
