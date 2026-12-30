/**
 * Delete a profile with its data.
 *
 * A profile's data is everything kept in its namespace (`profileScope`):
 * localStorage keys (recent files, foundation settings and stored-model list,
 * model registry, cached-model list, adjudications, pseudonymisation salt),
 * IndexedDB entries (monitoring records, traces, last study and model), its
 * benchmark runs file, the masks kept for Restore your work (with their
 * folder), and the embeddings held in memory. Model bytes are
 * shared by hash between profiles; those only this profile used are removed,
 * those another profile still lists stay.
 *
 * The caller closes the study first when the profile is the active one (the
 * profile menu does, through the profile switch).
 */

import { clearRecords as clearBenchmarkRecords } from '../benchmark/store';
import { deleteCachedModel as deleteFoundationCopy } from '../foundation/cache';
import { storedOnlyBy } from '../foundation/profile-state';
import { useFoundationStore } from '../foundation/store';
import { deleteCachedModel as deleteModelBytes, listCachedModels } from '../fs/opfs';
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { deleteProfile, profileScope } from '../workspace/profiles';
import { modelsOnlyHeldBy } from './model-cache-index';
import { clearProfileData, type AsyncKV } from './profile-data';
import { dropSavedWork } from './saved-work';
import { migrateModelCache } from './profile-migration';

export interface DeleteProfileDeps {
  kv?: SyncKV;
  /** Profile data store (IndexedDB by default). */
  data?: AsyncKV;
  listCachedModels?(): Promise<readonly { hash: string }[]>;
  deleteModelBytes?(hash: string): Promise<void>;
  deleteFoundationCopy?(cacheKey: string): Promise<void>;
  clearRecords?(profileId: string): Promise<void>;
  /** The folder of kept unsaved masks (`tamias-unsaved-work`, OPFS by default). */
  savedWorkRoot?: FileSystemDirectoryHandle | null;
}

async function step(what: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    console.warn(`[TAMIAS] Deleting a profile: could not remove ${what}:`, e);
  }
}

export async function deleteProfileAndData(profileId: string, deps: DeleteProfileDeps = {}): Promise<void> {
  const kv = deps.kv ?? sessionKV();
  // Decide which shared bytes go while the profile's lists still exist.
  const cached = await (deps.listCachedModels ?? listCachedModels)().catch(() => []);
  // Models cached before per-profile lists are Local's, even when this profile loaded one too.
  await migrateModelCache(async () => cached, kv);
  const models = modelsOnlyHeldBy(profileId, cached, kv);
  const foundation = storedOnlyBy(profileId, kv);

  deleteProfile(profileId, kv);
  const suffix = profileScope(profileId).key('');
  for (const key of kv.keys()) if (key.endsWith(suffix)) kv.removeItem(key);
  useFoundationStore.getState().forgetProfile(profileId);

  await step('saved study, model and monitoring data', () => clearProfileData(profileId, deps.data));
  await step('kept unsaved masks', () => dropSavedWork(profileId, deps.savedWorkRoot !== undefined ? { root: deps.savedWorkRoot } : {}));
  await step('benchmark runs', () => (deps.clearRecords ?? clearBenchmarkRecords)(profileId));
  for (const hash of models) await step(`cached model ${hash}`, () => (deps.deleteModelBytes ?? deleteModelBytes)(hash));
  for (const key of foundation) await step(`stored model ${key}`, () => (deps.deleteFoundationCopy ?? deleteFoundationCopy)(key));
}
