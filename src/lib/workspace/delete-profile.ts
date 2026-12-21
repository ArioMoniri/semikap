/**
 * Deleting a profile from the profile menu (components/WorkspacePicker.tsx).
 * Asks in the app (lib/ui/ask.ts), not with `window.confirm`, which the
 * macOS desktop app answers with Cancel at once without showing it (#234).
 * One question, also for the active profile with an open study: two in a
 * row let a double-click answer both (#234 review). Nothing is left or
 * deleted before the answer.
 */

import { deleteProfileAndData } from '../state/profile-delete';
import { useAppStore } from '../state/store';
import { ask } from '../ui/ask';

/**
 * Ask, then delete the profile and its data from this computer. For the
 * active profile the question also says the open study's segmentations are
 * closed, and `leave` runs (the profile is left, closing the study) before
 * its data is deleted. Resolves to true once deleted, false when the person
 * kept it. A failing delete rejects.
 */
export async function deleteProfileWhenAsked(
  profile: { id: string; name: string },
  opts: { active: boolean; leave(): void }
): Promise<boolean> {
  const n = opts.active ? useAppStore.getState().segmentations.length : 0;
  const study = n === 0 ? '' : ` The open study has ${n} segmentation${n === 1 ? '; it is' : 's; they are'} closed.`;
  const sure = await ask({
    id: 'delete-profile',
    title: `Delete the profile ${profile.name}?`,
    description: `Its recent files, model lists, foundation-model settings and saved results are removed from this computer, with the stored models no other profile uses. This cannot be undone.${study}`,
    confirmLabel: 'Delete profile',
  });
  if (!sure) return false;
  if (opts.active) opts.leave();
  await deleteProfileAndData(profile.id);
  return true;
}
