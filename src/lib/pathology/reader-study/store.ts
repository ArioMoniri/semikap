// Reader studies kept per profile in profile data (IndexedDB through
// `profileScope`): each design with its reads. Nothing leaves the device.

import { profileDataKV, updateKey, type AsyncKV } from '../../state/profile-data';
import { profileScope } from '../../workspace/profiles';
import { READER_STUDY_SCHEMA, type ReaderStudyDesign, type StudyRead } from './design';

export interface KeptReaderStudy {
  design: ReaderStudyDesign;
  reads: StudyRead[];
}

const KEY = 'tamias.data.reader-studies.v1';
const keyFor = (profileId: string) => profileScope(profileId).key(KEY);
const kv = (store?: AsyncKV) => store ?? profileDataKV();

const isKept = (v: unknown): v is KeptReaderStudy => {
  const k = v as Partial<KeptReaderStudy> | null;
  return !!k && !!k.design && k.design.schema === READER_STUDY_SCHEMA && Array.isArray(k.reads);
};

/** Fired on `globalThis` (detail: the profile id) after a study changes. */
export const READER_STUDY_EVENT = 'tamias:reader-studies';

export async function listReaderStudies(profileId: string, store?: AsyncKV): Promise<KeptReaderStudy[]> {
  const v = await kv(store).get(keyFor(profileId));
  return Array.isArray(v) ? v.filter(isKept) : [];
}

/** Change one study (by design id) in one transaction; `fn` returns the new study, or null to delete it. */
export async function updateReaderStudy(
  profileId: string,
  id: string,
  fn: (s: KeptReaderStudy | null) => KeptReaderStudy | null,
  store?: AsyncKV
): Promise<void> {
  let failure: unknown = null;
  await updateKey(kv(store), keyFor(profileId), (v) => {
    const list = Array.isArray(v) ? v.filter(isKept) : [];
    try {
      const next = fn(list.find((s) => s.design.id === id) ?? null);
      const rest = list.filter((s) => s.design.id !== id);
      return next ? [...rest, next] : rest;
    } catch (e) {
      failure = e;
      return v === null ? undefined : v;
    }
  });
  if (failure) throw failure;
  const g = globalThis as { dispatchEvent?: (e: Event) => boolean };
  if (typeof g.dispatchEvent === 'function' && typeof CustomEvent === 'function') g.dispatchEvent(new CustomEvent(READER_STUDY_EVENT, { detail: profileId }));
}
