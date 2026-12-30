/**
 * Is the slide just opened the one a locked study was planned on? (#258
 * slice D2; pathology feature report §2, strict review T1.)
 *
 * A locked study's data fingerprint lists each slide's pseudonymous key and
 * SHA-256 from the slide list. When a slide opens, its SHA-256 is computed in
 * the background; this compares it with every locked study of the profile:
 * - the slide's key is the pseudonym of its file name without the extension,
 *   which is the slide list's slide id when files are named by it
 *   (`SL-0001.svs`). The name is used for the pseudonym only, in memory;
 * - a slide whose key is in a study with another SHA-256 is a mismatch: it is
 *   not the file the study was locked with;
 * - a slide whose SHA-256 is in a study under any key is a match.
 * A slide that is in no locked study gives null, and nothing is shown.
 */
import { checkSlideSha256 } from '../../plan/fingerprint';
import type { Study } from '../../plan/study';
import { studyStore } from '../../state/study-store';
import { profileSalt } from '../../workspace/profiles';
import { slidePseudonym } from './ids';

export interface OpenedSlideCheck {
  result: 'match' | 'mismatch';
  /** How many locked studies the result applies to. */
  studies: number;
  /**
   * The colour profile setting of the matching studies' plans (#286), which
   * the slide view then uses and locks. Null on a mismatch, or when the
   * matching studies do not agree.
   */
  colourProfile: 'applied' | 'not-applied' | null;
}

/** The file name without its folder and extension. */
export function slideIdOfFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.[A-Za-z0-9]+$/, '').trim().normalize('NFC');
}

/**
 * Compare an opened slide with the locked studies. A mismatch with any study
 * wins over a match with another. Studies that were set aside are skipped.
 */
export async function checkOpenedSlide(studies: readonly Study[], slide: { name: string; sha256: string }, salt: string): Promise<OpenedSlideCheck | null> {
  const id = slideIdOfFileName(slide.name);
  const key = id ? await slidePseudonym(salt, 'slide', id) : null;
  const sha = slide.sha256.toLowerCase();
  let mismatch = 0;
  let match = 0;
  const settings = new Set<'applied' | 'not-applied'>();
  for (const s of studies) {
    if (s.tombstone) continue;
    const head = s.versions[s.versions.length - 1];
    if (!head?.data.slides) continue;
    const byKey = key ? checkSlideSha256(head.data, key, sha) : 'not-in-manifest';
    if (byKey === 'mismatch') mismatch++;
    else if (byKey === 'match' || head.data.slides.some((x) => x.sha256 === sha)) {
      match++;
      if (head.plan.slideDisplay) settings.add(head.plan.slideDisplay.colourProfile);
    }
  }
  if (mismatch > 0) return { result: 'mismatch', studies: mismatch, colourProfile: null };
  const colourProfile = settings.size === 1 ? [...settings][0]! : null;
  if (match > 0) return { result: 'match', studies: match, colourProfile };
  return null;
}

/** The words shown for a check, or null when nothing is shown. */
export function openedSlideText(c: OpenedSlideCheck | null): string | null {
  if (!c) return null;
  if (c.result === 'mismatch') {
    return 'This file is not the slide the locked study was planned on: its SHA-256 differs from the one in the study’s slide list. Check that you opened the right file.';
  }
  return 'This file matches the slide list of a locked study.';
}

/**
 * Check an opened slide against the locked studies of a profile. Null when
 * the profile has none that list the slide, or its studies cannot be read
 * (the viewer then shows nothing; the study pages report storage problems).
 */
export async function checkAgainstProfileStudies(profileId: string, slide: { name: string; sha256: string }): Promise<OpenedSlideCheck | null> {
  let studies: Study[];
  try {
    studies = await studyStore().list(profileId);
  } catch {
    return null;
  }
  if (!studies.some((s) => s.versions.length > 0)) return null;
  return checkOpenedSlide(studies, slide, profileSalt(profileId));
}
