/**
 * Deleting a profile from the profile menu (components/WorkspacePicker.tsx).
 * Asks in the app (lib/ui/ask.ts), not with `window.confirm`, which the
 * macOS desktop app answers with Cancel at once without showing it (#234).
 * Nothing is left or deleted before the answer.
 */

import { confirmCloseStudy } from '../ohif/session';
import { deleteProfileAndData } from '../state/profile-delete';
import { ask } from '../ui/ask';

/**
 * Ask, then delete the profile and its data from this computer. The active
 * profile asks first about the open study's segmentations, and `leave` runs
 * (the profile is left) before its data is deleted. Resolves to true once
 * deleted, false when the person kept it. A failing delete rejects.
 */
export async function deleteProfileWhenAsked(
  profile: { id: string; name: string },
  opts: { active: boolean; leave(): void }
): Promise<boolean> {
  if (opts.active && !(await confirmCloseStudy('Deleting the active profile'))) return false;
  const sure = await ask({
    id: 'delete-profile',
    title: `Delete the profile ${profile.name}?`,
    description:
      'Its recent files, model lists, foundation-model settings and saved results are removed from this computer, with the stored models no other profile uses. This cannot be undone.',
    confirmLabel: 'Delete profile',
  });
  if (!sure) return false;
  if (opts.active) opts.leave();
  await deleteProfileAndData(profile.id);
  return true;
}
