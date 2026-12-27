/**
 * The data checks of a study's import (#258 P2), kept per study in the
 * profile's data store so a reload keeps them: the files' hashes (what the
 * lock fingerprints) and the same-exams report (data-integrity counts only:
 * rows, exams, patients, reference counts, missing outputs; no score, call
 * or box count). No exam id, patient id or file name is stored: the report
 * names files by role and product, and rows by number.
 *
 * The imported rows themselves are not kept here.
 */
import type { SameExamsReport, StudyFileHash } from '../study/import';
import { profileScope } from '../workspace/profiles';
import { profileDataKV, updateKey, type AsyncKV } from './profile-data';

const KEY = 'tamias.data.study-checks.v1';

export interface StudyChecks {
  studyId: string;
  /** When the files were checked (ISO 8601 UTC). */
  checkedAt: string;
  files: StudyFileHash[];
  report: SameExamsReport;
}

type Stored = Record<string, StudyChecks>;

const keyOf = (profileId: string) => profileScope(profileId).key(KEY);

export async function loadStudyChecks(profileId: string, studyId: string, store: AsyncKV = profileDataKV()): Promise<StudyChecks | null> {
  const all = (await store.get(keyOf(profileId))) as Stored | null | undefined;
  return all?.[studyId] ?? null;
}

export async function saveStudyChecks(profileId: string, checks: StudyChecks, store: AsyncKV = profileDataKV()): Promise<void> {
  await updateKey(store, keyOf(profileId), (v) => ({ ...((v as Stored | null) ?? {}), [checks.studyId]: checks }));
}
